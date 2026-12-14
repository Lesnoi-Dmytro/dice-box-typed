import type JoltTypes from 'jolt-physics/wasm'
import { lerp } from '../helpers'
import type { DiceBoxConfig, DiceBoxPhysicsOptions } from '../types'
import type { MeshData, PhysicsCommand, PhysicsDie, PhysicsEvent, PhysicsPortCommand, PhysicsPortEvent } from './world.types'

type Vec3 = [number, number, number]

interface DieBody {
	id: number
	body: JoltTypes.Body
	colliderKey: string
	// ms left before a die that is still moving is forced to stop
	timeout: number
	mass: number
	value?: number
	asleep?: boolean
}

interface Collider extends MeshData {
	shape: JoltTypes.Shape
	inertiaBoxSize: Vec3
}

type PhysicsConfig = DiceBoxConfig & Required<DiceBoxPhysicsOptions> & {
	startPosition: Vec3
}

const LAYER_STATIC = 0
const LAYER_MOVING = 1

// same fixed step loop as Bullet's stepSimulation(delta, 2, 1 / 90), which the dice were tuned with:
// time beyond MAX_SUB_STEPS steps is dropped, so the simulation slows down instead of skipping ahead on slow frames
const FIXED_TIME_STEP = 1 / 90
const MAX_SUB_STEPS = 2

// Bullet's convex hull collision margin, used to compute inertia the way Bullet did
const BULLET_MARGIN = 0.04

let bodies: DieBody[] = []
let sleepingBodies: DieBody[] = []
const colliders: Record<string, Collider> = {}
// collision events report these ids: the die id, or a string for the box walls
const bodyIds = new Map<number, number | string>()
let Jolt: typeof JoltTypes
let jolt: JoltTypes.JoltInterface
let physicsSystem: JoltTypes.PhysicsSystem
let bodyInterface: JoltTypes.BodyInterface
// reused for every call that takes a vector, so nothing is allocated per frame
let tmpVec3: JoltTypes.Vec3
let tmpRVec3: JoltTypes.RVec3
let tmpQuat: JoltTypes.Quat
let worldWorkerPort: MessagePort
let width = 150
let height = 150
let aspect = 1
let stopLoop = false
let localTime = 0

const defaultOptions: Required<DiceBoxPhysicsOptions> = {
	size: 9.5,
	startingHeight: 8,
	spinForce: 6,
	throwForce: 5,
	gravity: 1,
	mass: 1,
	friction: .8,
	restitution: .1,
	linearDamping: .5,
	angularDamping: .4,
	settleTimeout: 5000,
	// TODO: toss: "center", "edge", "allEdges"
}

// set by init, which is always the first message
let config: PhysicsConfig

let diceBufferView: Float32Array<ArrayBuffer>

const post = (message: PhysicsEvent) => self.postMessage(message)
const postToWorld = (message: PhysicsPortEvent, transfer: Transferable[] = []) => worldWorkerPort.postMessage(message, transfer)

self.onmessage = (e: MessageEvent<PhysicsCommand>) => {
	switch (e.data.action) {
		case "init":
			init(e.data).then(
				() => post({ action: "init-complete" }),
				(error: Error) => post({ action: "init-failed", message: error.message }),
			)
			break
		case "clearDice":
			clearDice()
			break
		case "removeDie":
			removeDie(e.data.id)
			break;
		case "resize":
			width = e.data.width
			height = e.data.height
			aspect = width / height
			addBoxToWorld(config.size, config.startingHeight + 10)
			break
		case "updateConfig":
			updateConfig(e.data.options)
			break
		case "connect":
			worldWorkerPort = e.ports[0]
			worldWorkerPort.onmessage = (e: MessageEvent<PhysicsPortCommand>) => {
				switch (e.data.action) {
					case "initBuffer":
						diceBufferView = new Float32Array(e.data.diceBuffer)
						diceBufferView[0] = -1
						break;
					case "loadModels":
						loadModels(e.data.options)
						break;
					case "addDie": {
						if(e.data.options.newStartPoint){
							setStartPosition()
						}
						const newDie = addDie(e.data.options)
						if (newDie.value === undefined) {
							rollDie(newDie)
						}
						break;
					}
					case "removeDie":
						removeDie(e.data.id)
						break;
					case "stopSimulation":
						stopLoop = true
						break;
					case "resumeSimulation":
						if(e.data.newStartPoint){
							setStartPosition()
						}
						stopLoop = false
						loop()
						break;
					case "stepSimulation":
						diceBufferView = new Float32Array(e.data.diceBuffer)
						loop()
						break;
					default:
						console.error("action not found in physics worker from worldOffscreen worker:", (e.data as { action: string }).action)
				}
			}
			break
		default:
			console.error("action not found in physics worker:", (e.data as { action: string }).action)
	}
}


const computeGravity = (gravity = defaultOptions.gravity, mass = defaultOptions.mass) => {
	// make gravity a little bit stronger for heavy objects, so they seem heavier
	return gravity === 0 ? 0 : gravity + mass / 3
}

const computeMass = (mass = defaultOptions.mass) => {
	// high values in mass are pretty ineffective, but whole intigers make better config values, so we shave down the value
	// also prevents mass from ever being zero
	return 1 + mass / 3
}

const computeSpin = (spin = defaultOptions.spinForce, spinScale = 40) => {
	// scale down the actual spin value from a nice intiger in config to a fractional value
	return spin/spinScale
}

const computeThrowForce = (throwForce = defaultOptions.throwForce, mass = defaultOptions.mass, scale: number) => {
	return throwForce / 2 / mass * (1 + scale / 6)
}

const computeStartingHeight = (height = defaultOptions.startingHeight) => {
	// ensure minimum startingHeight of 1
	return height < 1 ? 1 : height
}

// The config values keep the meaning they had with Bullet, so existing settings behave the same:
// - Bullet multiplies the friction and restitution of two touching bodies, Jolt combines them with sqrt(f1 * f2)
//   and max(r1, r2). Every body uses the same values, so squaring them gives Bullet's combined result.
// - Bullet damps velocity by (1 - damping) ^ dt, Jolt by 1 - damping * dt, which matches for -ln(1 - damping).
const toJoltFriction = (friction: number) => friction * friction
const toJoltRestitution = (restitution: number) => restitution * restitution
const toJoltDamping = (damping: number) => -Math.log(1 - Math.min(Math.max(damping, 0), .999))


const init = async (data: Extract<PhysicsCommand, { action: 'init' }>) => {
	width = data.width
	height = data.height
	aspect = width / height

	config = {...defaultOptions, ...data.options, startPosition: [0, 0, 0]}
	config.gravity = computeGravity(config.gravity, config.mass)
	config.mass = computeMass(config.mass)
	config.spinForce = computeSpin(config.spinForce)
	config.throwForce = computeThrowForce(config.throwForce,config.mass,config.scale)
	config.startingHeight = computeStartingHeight(config.startingHeight)

	const { default: initJolt }: { default: typeof JoltTypes } = await import(/* @vite-ignore */ data.joltLoaderUrl).catch((error: Error) => {
		throw new Error(`Unable to load the physics engine from '${data.joltLoaderUrl}': ${error.message}`)
	})
	// the app's bundler renames the .wasm, so the loader can't find it by its default name next to itself
	Jolt = await initJolt({ locateFile: () => data.joltWasmUrl })

	tmpVec3 = new Jolt.Vec3(0, 0, 0)
	tmpRVec3 = new Jolt.RVec3(0, 0, 0)
	tmpQuat = new Jolt.Quat(0, 0, 0, 1)

	setupPhysicsWorld()
	setStartPosition()
	addBoxToWorld(config.size, config.startingHeight + 10)
}

const updateConfig = (options: DiceBoxConfig) => {
	const prevScale = config.scale
	config = {...config, ...options}
	if(options.mass){
		config.mass = computeMass(config.mass)
	}
	if(options.mass || options.gravity) {
		config.gravity = computeGravity(config.gravity, config.mass)
	}

	if(options.spinForce) {
		config.spinForce = computeSpin(config.spinForce)
	}
	if(options.throwForce || options.mass || options.scale){
		config.throwForce = computeThrowForce(config.throwForce, config.mass, config.scale)
	}
	if(options.startingHeight) {
		config.startingHeight = computeStartingHeight(config.startingHeight)
	}

	addBoxToWorld(config.size, config.startingHeight + 10)
	physicsSystem.SetGravity(setVec3(0, -9.81 * config.gravity, 0))
	if (config.scale !== prevScale) {
		rescaleColliders()
	}
}

// shapes can't be rescaled in place, so the hulls are rebuilt and swapped into the dice that use them
const rescaleColliders = () => {
	const oldShapes = new Map<Collider, JoltTypes.Shape>()
	// the d100 collider can be the same object as the d10 one
	for (const collider of new Set(Object.values(colliders))) {
		oldShapes.set(collider, collider.shape)
		Object.assign(collider, createConvexHull(collider))
	}
	for (const die of [...bodies, ...sleepingBodies]) {
		bodyInterface.SetShape(die.body.GetID(), colliders[die.colliderKey].shape, false, Jolt.EActivation_DontActivate)
	}
	oldShapes.forEach(shape => shape.Release())
}

// turn our model data into convex hull items for the physics world
const loadModels = ({colliders: modelData, meshName}: { colliders: MeshData[], meshName: string }) => {
	let has_d100 = false
	let has_d10 = false

	modelData.forEach((model) => {
		colliders[meshName + '_' + model.name] = {...model, ...createConvexHull(model)}
		if (!has_d10) {
			has_d10 = model.id === "d10_collider"
		}
		if (!has_d100) {
			has_d100 = model.id === "d100_collider"
		}
	})
	if (!has_d100 && has_d10) {
		colliders[`${meshName}_d100_collider`] = colliders[`${meshName}_d10_collider`]
	}
}

const setVec3 = (x: number, y: number, z: number) => {
	tmpVec3.Set(x, y, z)
	return tmpVec3
}

const setRVec3 = (x: number, y: number, z: number) => {
	tmpRVec3.Set(x, y, z)
	return tmpRVec3
}

const setQuat = (x: number, y: number, z: number, w: number) => {
	const length = Math.hypot(x, y, z, w) || 1
	tmpQuat.Set(x / length, y / length, z / length, w / length)
	return tmpQuat
}

const setStartPosition = () => {
	let size = config.size
	let edgeOffset = .5
	let xMin = size * aspect / 2 - edgeOffset
	let xMax = size * aspect / -2 + edgeOffset
	let yMin = size / 2 - edgeOffset
	let yMax = size / -2 + edgeOffset
	let xEnvelope = lerp(xMin, xMax, Math.random())
	let yEnvelope = lerp(yMin, yMax, Math.random())
	let tossFromTop = Math.round(Math.random())
	let tossFromLeft = Math.round(Math.random())
	let tossX = Math.round(Math.random())

	config.startPosition = [
		// tossing on x axis then z should be locked to top or bottom
		// not tossing on x axis then x should be locked to the left or right
		tossX ? xEnvelope : tossFromLeft ? xMax : xMin,
		config.startingHeight,
		tossX ? tossFromTop ? yMax : yMin : yEnvelope
	]
}

const createConvexHull = (mesh: MeshData) => {
	const settings = new Jolt.ConvexHullShapeSettings()
	const [sx, sy, sz] = mesh.scaling.map(s => s * config.scale)
	const min: Vec3 = [Infinity, Infinity, Infinity]
	const max: Vec3 = [-Infinity, -Infinity, -Infinity]

	for (let i = 0; i < mesh.positions.length; i+=3) {
		const point: Vec3 = [mesh.positions[i] * sx, mesh.positions[i+1] * sy, mesh.positions[i+2] * sz]
		settings.mPoints.push_back(setVec3(...point))
		point.forEach((v, axis) => {
			min[axis] = Math.min(min[axis], v)
			max[axis] = Math.max(max[axis], v)
		})
	}

	const shape = settings.Create().Get()
	// keep the shape after its settings are destroyed - dice bodies add their own references
	shape.AddRef()
	Jolt.destroy(settings)

	// Bullet estimated the inertia of a hull as a box around it, with the collision margin added twice
	// (its bounds include the margin and the estimate adds it again). Keeping that keeps the dice spinning the same.
	const inertiaBoxSize = min.map((v, axis) => max[axis] - v + 4 * BULLET_MARGIN) as Vec3

	return { shape, inertiaBoxSize }
}

interface RigidBodyParams {
	mass: number
	inertiaBoxSize: Vec3
	pos: Vec3
	quat?: [number, number, number, number]
}

const createRigidBody = (shape: JoltTypes.Shape, { mass, inertiaBoxSize, pos, quat }: RigidBodyParams) => {
	const [qx, qy, qz, qw] = quat ?? [
		lerp(-1.5, 1.5, Math.random()),
		lerp(-1.5, 1.5, Math.random()),
		lerp(-1.5, 1.5, Math.random()),
		-1
	]

	const settings = new Jolt.BodyCreationSettings(shape, setRVec3(...pos), setQuat(qx, qy, qz, qw), Jolt.EMotionType_Dynamic, LAYER_MOVING)
	settings.mFriction = toJoltFriction(config.friction)
	settings.mRestitution = toJoltRestitution(config.restitution)
	settings.mLinearDamping = toJoltDamping(config.linearDamping)
	settings.mAngularDamping = toJoltDamping(config.angularDamping)
	settings.mAllowSleeping = false
	settings.mOverrideMassProperties = Jolt.EOverrideMassProperties_MassAndInertiaProvided
	settings.mMassPropertiesOverride.SetMassAndInertiaOfSolidBox(setVec3(...inertiaBoxSize), 1)
	settings.mMassPropertiesOverride.ScaleToMass(mass)

	const body = bodyInterface.CreateBody(settings)
	Jolt.destroy(settings)
	bodyInterface.AddBody(body.GetID(), Jolt.EActivation_Activate)
	return body
}

const destroyBody = (body: JoltTypes.Body) => {
	const id = body.GetID()
	bodyIds.delete(id.GetIndexAndSequenceNumber())
	bodyInterface.RemoveBody(id)
	bodyInterface.DestroyBody(id)
}

// cache for box parts so it can be removed after a new one has been made
let boxParts: JoltTypes.Body[] = []

const addBoxPart = (id: string, origin: Vec3, halfExtents: Vec3) => {
	const shape = new Jolt.BoxShape(setVec3(...halfExtents))
	const settings = new Jolt.BodyCreationSettings(shape, setRVec3(...origin), setQuat(0, 0, 0, 1), Jolt.EMotionType_Static, LAYER_STATIC)
	settings.mFriction = toJoltFriction(config.friction)
	settings.mRestitution = toJoltRestitution(config.restitution)
	const body = bodyInterface.CreateBody(settings)
	Jolt.destroy(settings)
	bodyInterface.AddBody(body.GetID(), Jolt.EActivation_DontActivate)
	bodyIds.set(body.GetID().GetIndexAndSequenceNumber(), id)
	return body
}

const addBoxToWorld = (size: number, height: number) => {
	const tempParts = [
		addBoxPart('box_bottom', [0, -.5, 0], [size * aspect, 1, size]),
		addBoxPart('box_top', [0, height - .5, 0], [size * aspect, 1, size]),
		addBoxPart('box_wall_north', [0, 0, (size/-2) - .5], [size * aspect, height, 1]),
		addBoxPart('box_wall_south', [0, 0, (size/2) + .5], [size * aspect, height, 1]),
		addBoxPart('box_wall_east', [(size * aspect / -2) - .5, 0, 0], [1, height, size]),
		addBoxPart('box_wall_west', [(size * aspect / 2) + .5, 0, 0], [1, height, size]),
	]

	boxParts.forEach(destroyBody)
	boxParts = tempParts
}

const addDie = ({ sides, id, meshName, pos, quat, value }: PhysicsDie) => {
	const dieType = Number.isInteger(sides) ? `d${sides}` : sides
	const colliderKey = `${meshName}_${dieType}_collider`
	const collider = colliders[colliderKey]
	const colliderMass = collider?.physicsMass || .1
	const mass = colliderMass * config.mass * config.scale // feature? mass should go up with scale, but it throws off the throwForce and spinForce scaling
	// TODO: incorporate colliders physicsFriction and physicsRestitution settings

	const body = createRigidBody(collider.shape, {
		mass,
		inertiaBoxSize: collider.inertiaBoxSize,
		pos: !pos ? config.startPosition : [pos.x, pos.y, pos.z],
		quat: !quat ? undefined : [quat.x, quat.y, quat.z, quat.w],
	})
	bodyIds.set(body.GetID().GetIndexAndSequenceNumber(), id)

	const newDie: DieBody = {
		id,
		body,
		colliderKey,
		timeout: pos && quat ? 50 : config.settleTimeout,
		mass,
		value,
	}
	bodies.push(newDie)

	return newDie
}

const rollDie = ({ body, mass }: DieBody) => {
	// lerp picks a random number between two values
	body.SetLinearVelocity(setVec3(
		lerp(-config.startPosition[0] * .5, -config.startPosition[0] * config.throwForce, Math.random()),
		lerp(-config.startPosition[1], -config.startPosition[1] * 2, Math.random()), // limit the y force to 2
		lerp(-config.startPosition[2] * .5, -config.startPosition[2] * config.throwForce, Math.random()),
	))

	const flippy = Math.random() > .5 ? 1 : -1 // random positive or negative number
	const spinny = lerp(config.spinForce * .5, config.spinForce, Math.random())

	// attempting to create an envelope for the force influence based on scale and mass
	// linear scale was no good - this creates a nice power curve
	const scale = Math.abs(config.scale - 1) + config.scale * config.scale * (mass/config.mass) * .75

	// the impulse is applied at an offset from the center of mass, which makes the die spin
	const center = body.GetCenterOfMassPosition()
	const point = setRVec3(center.GetX() + scale, center.GetY() + scale, center.GetZ() + scale)
	body.AddImpulse(setVec3(
		spinny * flippy,
		spinny * -flippy, // flip the flippy to avoid gimble lock
		spinny * flippy
	), point)
}

const removeDie = (id: number) => {
	sleepingBodies = sleepingBodies.filter((die) => {
		let match = die.id === id
		if(match){
			destroyBody(die.body)
		}
		return !match
	})
}

const clearDice = () => {
	if(diceBufferView.byteLength){
		diceBufferView.fill(0)
	}
	stopLoop = true
	bodies.forEach(die => destroyBody(die.body))
	sleepingBodies.forEach(die => destroyBody(die.body))
	bodies = []
	sleepingBodies = []
}

// collisions found during the current update, reported once it's done
const collisions = new Map<string, PhysicsEvent & { action: 'collision' }>()

// Reports how hard two bodies hit: the relative velocity along the contact normal, once per contact point.
// Called during the physics step, when the velocities are still the ones from before the bodies collided.
const recordCollision = (body1Pointer: number, body2Pointer: number, manifoldPointer: number) => {
	const manifold = Jolt.wrapPointer(manifoldPointer, Jolt.ContactManifold)
	if (manifold.mPenetrationDepth <= 0) {
		return
	}
	const body1 = Jolt.wrapPointer(body1Pointer, Jolt.Body)
	const body2 = Jolt.wrapPointer(body2Pointer, Jolt.Body)
	// returned vectors are temporary - read them before the next call
	const v1 = body1.GetLinearVelocity()
	const v1x = v1.GetX(), v1y = v1.GetY(), v1z = v1.GetZ()
	const v2 = body2.GetLinearVelocity()
	const normal = manifold.mWorldSpaceNormal
	const relativeSpeed = normal.GetX() * (v1x - v2.GetX()) + normal.GetY() * (v1y - v2.GetY()) + normal.GetZ() * (v1z - v2.GetZ())
	const force = Math.abs(relativeSpeed) * manifold.mRelativeContactPointsOn1.size()

	const body0Id = bodyIds.get(body1.GetID().GetIndexAndSequenceNumber()) ?? -1
	const body1Id = bodyIds.get(body2.GetID().GetIndexAndSequenceNumber()) ?? -1
	collisions.set(`${body0Id}|${body1Id}`, { action: 'collision', body0Id, body1Id, force })
}

const setupPhysicsWorld = () => {
	const settings = new Jolt.JoltSettings()
	// moving dice collide with everything, the box and the dice that stopped don't collide with each other
	const objectFilter = new Jolt.ObjectLayerPairFilterTable(2)
	objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING)
	objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING)
	const broadPhaseLayers = new Jolt.BroadPhaseLayerInterfaceTable(2, 2)
	broadPhaseLayers.MapObjectToBroadPhaseLayer(LAYER_STATIC, new Jolt.BroadPhaseLayer(LAYER_STATIC))
	broadPhaseLayers.MapObjectToBroadPhaseLayer(LAYER_MOVING, new Jolt.BroadPhaseLayer(LAYER_MOVING))
	settings.mObjectLayerPairFilter = objectFilter
	settings.mBroadPhaseLayerInterface = broadPhaseLayers
	settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(broadPhaseLayers, 2, objectFilter, 2)

	jolt = new Jolt.JoltInterface(settings)
	Jolt.destroy(settings)
	physicsSystem = jolt.GetPhysicsSystem()
	bodyInterface = physicsSystem.GetBodyInterface()
	physicsSystem.SetGravity(setVec3(0, -9.81 * config.gravity, 0))

	const contactListener = new Jolt.ContactListenerJS()
	contactListener.OnContactValidate = () => Jolt.ValidateResult_AcceptAllContactsForThisBodyPair
	contactListener.OnContactAdded = recordCollision
	contactListener.OnContactPersisted = recordCollision
	contactListener.OnContactRemoved = () => {}
	physicsSystem.SetContactListener(contactListener)
}

const stepSimulation = (deltaTime: number) => {
	localTime += deltaTime
	const steps = Math.floor(localTime / FIXED_TIME_STEP)
	localTime -= steps * FIXED_TIME_STEP
	for (let i = 0; i < Math.min(steps, MAX_SUB_STEPS); i++) {
		jolt.Step(FIXED_TIME_STEP, 1)
	}
}

// a die that stopped moving becomes static: it no longer moves, but other dice still collide with it
const freezeDie = ({ body }: DieBody) => {
	const id = body.GetID()
	bodyInterface.SetLinearVelocity(id, setVec3(0, 0, 0))
	bodyInterface.SetAngularVelocity(id, setVec3(0, 0, 0))
	bodyInterface.SetMotionType(id, Jolt.EMotionType_Static, Jolt.EActivation_DontActivate)
	bodyInterface.SetObjectLayer(id, LAYER_STATIC)
}

const update = (delta: number) => {
	stepSimulation(delta / 1000)

	diceBufferView[0] = bodies.length

	collisions.forEach(collision => {
		if (collision.force > 0) {
			post(collision)
		}
	})
	collisions.clear()

	// looping backwards since bodies are removed as they are put to sleep
	for (let i = bodies.length - 1; i >= 0; i--) {
		const die = bodies[i]
		const speed = die.body.GetLinearVelocity().Length()
		const tilt = die.body.GetAngularVelocity().Length()

		if(speed < .01 && tilt < .005 || die.timeout < 0) {
			// flag the second param for this body so it can be processed in World, first param will be the roll.id
			diceBufferView[(i*8) + 1] = die.id
			diceBufferView[(i*8) + 2] = -1
			die.asleep = true
			freezeDie(die)
			sleepingBodies.push(bodies.splice(i,1)[0])
			continue
		}
		// tick down the movement timeout on this die
		die.timeout -= delta

		const p = die.body.GetPosition()
		let j = i*8 + 1
		diceBufferView[j] = die.id
		diceBufferView[j+1] = p.GetX()
		diceBufferView[j+2] = p.GetY()
		diceBufferView[j+3] = p.GetZ()
		const q = die.body.GetRotation()
		diceBufferView[j+4] = q.GetX()
		diceBufferView[j+5] = q.GetY()
		diceBufferView[j+6] = q.GetZ()
		diceBufferView[j+7] = q.GetW()
	}
}

let last = new Date().getTime()
const loop = () => {
	let now = new Date().getTime()
	const delta = now - last
	last = now

	if(!stopLoop && diceBufferView.byteLength) {
		update(delta)
		postToWorld({
			action: 'updates',
			diceBuffer: diceBufferView.buffer
		}, [diceBufferView.buffer])
	}
}

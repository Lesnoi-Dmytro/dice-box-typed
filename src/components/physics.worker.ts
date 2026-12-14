import AmmoJS, { type Ammo as AmmoTypes } from "../ammo/ammo.wasm.es.js"
import { lerp } from '../helpers'
import type { DiceBoxConfig, DiceBoxPhysicsOptions } from '../types'
import type { MeshData, PhysicsCommand, PhysicsDie, PhysicsEvent, PhysicsPortCommand, PhysicsPortEvent } from './world.types'

// Firefox limitation: https://github.com/vitejs/vite/issues/4586

type Vec3 = [number, number, number]

interface PhysicsBody extends AmmoTypes.btRigidBody {
	id: number | string
}

interface DieBody extends PhysicsBody {
	id: number
	// ms left before a die that is still moving is forced to stop
	timeout: number
	mass: number
	value?: number
	asleep?: boolean
}

interface Collider extends MeshData {
	convexHull: AmmoTypes.btConvexHullShape
}

type PhysicsConfig = DiceBoxConfig & Required<DiceBoxPhysicsOptions> & {
	startPosition: Vec3
}

// there's probably a better place for these variables
let bodies: DieBody[] = []
let sleepingBodies: DieBody[] = []
const colliders: Record<string, Collider> = {}
let physicsWorld: AmmoTypes.btDiscreteDynamicsWorld
let Ammo: typeof AmmoTypes
let worldWorkerPort: MessagePort
let tmpBtTrans: AmmoTypes.btTransform
let sharedVector3: AmmoTypes.btVector3
let width = 150
let height = 150
let aspect = 1
let stopLoop = false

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

let emptyVector: AmmoTypes.btVector3
let diceBufferView: Float32Array<ArrayBuffer>

const post = (message: PhysicsEvent) => self.postMessage(message)
const postToWorld = (message: PhysicsPortEvent, transfer: Transferable[] = []) => worldWorkerPort.postMessage(message, transfer)

self.onmessage = (e: MessageEvent<PhysicsCommand>) => {
	switch (e.data.action) {
		case "init":
			init(e.data).then(()=>{
				post({
					action:"init-complete"
				})
			})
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



// runs when the worker loads to set up the Ammo physics world and load our colliders
// loaded colliders will be cached and added to the world in a later post message
const init = async (data: { width: number, height: number, options: DiceBoxConfig }) => {
	width = data.width
	height = data.height
	aspect = width / height

	config = {...defaultOptions, ...data.options, startPosition: [0, 0, 0]}
	config.gravity = computeGravity(config.gravity, config.mass)
	config.mass = computeMass(config.mass)
	config.spinForce = computeSpin(config.spinForce)
	config.throwForce = computeThrowForce(config.throwForce,config.mass,config.scale)
	config.startingHeight = computeStartingHeight(config.startingHeight)

	Ammo = await new AmmoJS({
		locateFile: () => `${config.origin + config.assetPath}ammo/ammo.wasm.wasm`
	})

	tmpBtTrans = new Ammo.btTransform()
	sharedVector3 = new Ammo.btVector3(0, 0, 0)
	emptyVector = setVector3(0,0,0)

	setStartPosition()

	physicsWorld = setupPhysicsWorld()

	addBoxToWorld(config.size, config.startingHeight + 10)
}

const updateConfig = (options: DiceBoxConfig) => {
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

	removeBoxFromWorld()
	addBoxToWorld(config.size, config.startingHeight + 10)
	physicsWorld.setGravity(setVector3(0, -9.81 * config.gravity, 0))
	Object.values(colliders).map((collider) => {
		collider.convexHull.setLocalScaling(setVector3(collider.scaling[0] * config.scale, collider.scaling[1] * config.scale, collider.scaling[2] * config.scale))
	})
}

// turn our model data into convex hull items for the physics world
const loadModels = ({colliders: modelData, meshName}: { colliders: MeshData[], meshName: string }) => {
	let has_d100 = false
	let has_d10 = false

	modelData.forEach((model) => {
		colliders[meshName + '_' + model.name] = {...model, convexHull: createConvexHull(model)}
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

const setVector3 = (x: number, y: number, z: number) => {
	sharedVector3.setValue(x,y,z)
	return sharedVector3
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
	const convexMesh = new Ammo.btConvexHullShape()

	let count = mesh.positions.length

	for (let i = 0; i < count; i+=3) {
		let v = setVector3(mesh.positions[i], mesh.positions[i+1], mesh.positions[i+2])
		convexMesh.addPoint(v, true)
	}

	convexMesh.setLocalScaling(setVector3(mesh.scaling[0] * config.scale, mesh.scaling[1] * config.scale, mesh.scaling[2] * config.scale))

	return convexMesh
}

interface RigidBodyParams {
	mass?: number
	collisionFlags?: number
	pos?: Vec3
	quat?: [number, number, number, number]
	friction?: number
	restitution?: number
}

const createRigidBody = (collisionShape: AmmoTypes.btCollisionShape, params: RigidBodyParams) => {
	const {
		mass = .1,
		collisionFlags = 0,
		pos = [0,0,0],
		quat = [
			lerp(-1.5, 1.5, Math.random()),
			lerp(-1.5, 1.5, Math.random()),
			lerp(-1.5, 1.5, Math.random()),
			-1
		],
		friction = config.friction,
		restitution = config.restitution
	} = params

	// apply position and rotation
	const transform = new Ammo.btTransform()
	transform.setIdentity()
	transform.setOrigin(setVector3(pos[0], pos[1], pos[2]))
	transform.setRotation(
		new Ammo.btQuaternion(quat[0], quat[1], quat[2], quat[3])
	)

	// create the rigid body
	const motionState = new Ammo.btDefaultMotionState(transform)
	const localInertia = setVector3(0, 0, 0)
	if (mass > 0) collisionShape.calculateLocalInertia(mass, localInertia)
	const rbInfo = new Ammo.btRigidBodyConstructionInfo(
		mass,
		motionState,
		collisionShape,
		localInertia
	)
	const rigidBody = new Ammo.btRigidBody(rbInfo)

	// rigid body properties
	if (mass > 0) rigidBody.setActivationState(4) // Disable deactivation
	rigidBody.setCollisionFlags(collisionFlags)
	rigidBody.setFriction(friction)
	rigidBody.setRestitution(restitution)
	rigidBody.setDamping(config.linearDamping, config.angularDamping)

	return rigidBody
}

// cache for box parts so it can be removed after a new one has been made
let boxParts: PhysicsBody[] = []

const addBoxPart = (id: string, origin: Vec3, halfExtents: Vec3) => {
	const transform = new Ammo.btTransform()
	transform.setIdentity()
	transform.setOrigin(setVector3(...origin))
	const shape = new Ammo.btBoxShape(setVector3(...halfExtents))
	const motionState = new Ammo.btDefaultMotionState(transform)
	const info = new Ammo.btRigidBodyConstructionInfo(0, motionState, shape, setVector3(0, 0, 0))
	const body = Object.assign(new Ammo.btRigidBody(info), { id })
	body.setFriction(config.friction)
	body.setRestitution(config.restitution)
	physicsWorld.addRigidBody(body)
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

	if(boxParts.length){
		removeBoxFromWorld()
	}
	boxParts = tempParts
}

const removeBoxFromWorld = () => {
	boxParts.forEach(part => physicsWorld.removeRigidBody(part))
}

const addDie = ({ sides, id, meshName, pos, quat, value }: PhysicsDie) => {
	const dieType = Number.isInteger(sides) ? `d${sides}` : sides
	const comboKey = `${meshName}_${dieType}_collider`
	const colliderMass = colliders[comboKey]?.physicsMass || .1
	const mass = colliderMass * config.mass * config.scale // feature? mass should go up with scale, but it throws off the throwForce and spinForce scaling
	// TODO: incorporate colliders physicsFriction and physicsRestitution settings

	const body = createRigidBody(colliders[comboKey].convexHull, {
		mass,
		pos: !pos ? config.startPosition : [pos.x, pos.y, pos.z],
		quat: !quat ? undefined : [quat.x, quat.y, quat.z, quat.w],
	})
	const newDie: DieBody = Object.assign(body, {
		id,
		timeout: pos && quat ? 50 : config.settleTimeout,
		mass,
		value,
	})

	physicsWorld.addRigidBody(newDie)
	bodies.push(newDie)

	return newDie
}

const rollDie = (die: DieBody) => {
	// lerp picks a random number between two values
	die.setLinearVelocity(setVector3(
		lerp(-config.startPosition[0] * .5, -config.startPosition[0] * config.throwForce, Math.random()),
		lerp(-config.startPosition[1], -config.startPosition[1] * 2, Math.random()), // limit the y force to 2
		lerp(-config.startPosition[2] * .5, -config.startPosition[2] * config.throwForce, Math.random()),
	))

	const flippy = Math.random() > .5 ? 1 : -1 // random positive or negative number
	const spinny = lerp(config.spinForce * .5, config.spinForce, Math.random())
	const force = new Ammo.btVector3(
		spinny * flippy,
		spinny * -flippy, // flip the flippy to avoid gimble lock
		spinny * flippy
	)

	// attempting to create an envelope for the force influence based on scale and mass
	// linear scale was no good - this creates a nice power curve
	const scale = Math.abs(config.scale - 1) + config.scale * config.scale * (die.mass/config.mass) * .75

	die.applyImpulse(force, setVector3(scale, scale, scale))
}

const removeDie = (id: number) => {
	sleepingBodies = sleepingBodies.filter((die) => {
		let match = die.id === id
		if(match){
			physicsWorld.removeRigidBody(die)
		}
		return !match
	})
}

const clearDice = () => {
	if(diceBufferView.byteLength){
		diceBufferView.fill(0)
	}
	stopLoop = true
	bodies.forEach(body => physicsWorld.removeRigidBody(body))
	sleepingBodies.forEach(body => physicsWorld.removeRigidBody(body))
	bodies = []
	sleepingBodies = []
}


const setupPhysicsWorld = () => {
	const collisionConfiguration = new Ammo.btDefaultCollisionConfiguration()
	const broadphase = new Ammo.btDbvtBroadphase()
	const solver = new Ammo.btSequentialImpulseConstraintSolver()
	const dispatcher = new Ammo.btCollisionDispatcher(collisionConfiguration)
	const World = new Ammo.btDiscreteDynamicsWorld(
		dispatcher,
		broadphase,
		solver,
		collisionConfiguration
	)
	World.setGravity(setVector3(0, -9.81 * config.gravity, 0))

	return World
}

const update = (delta: number) => {
	// step world
	const deltaTime = delta / 1000

	physicsWorld.stepSimulation(deltaTime, 2, 1 / 90) // higher number = slow motion

	diceBufferView[0] = bodies.length

	// Detect collisions
	const numManifolds = physicsWorld.getDispatcher().getNumManifolds();
	for (let i = 0; i < numManifolds; i++) {
		const contactManifold = physicsWorld.getDispatcher().getManifoldByIndexInternal(i);
		const body0 = Ammo.castObject(contactManifold.getBody0(), Ammo.btRigidBody) as PhysicsBody;
		const body1 = Ammo.castObject(contactManifold.getBody1(), Ammo.btRigidBody) as PhysicsBody;

		let totalForce = 0;

		// Calculate collision force
		const numContacts = contactManifold.getNumContacts();
		for (let j = 0; j < numContacts; j++) {
			const contactPoint = contactManifold.getContactPoint(j);

			// Check if the contact point indicates collision (penetration depth)
			if (contactPoint.getDistance() < 0) {
				// Relative velocity of the two bodies at the contact point
				const normal = contactPoint.get_m_normalWorldOnB();

				const velocity0 = body0.getLinearVelocity();
				const velocity1 = body1.getLinearVelocity();

				const relativeVelocity = new Ammo.btVector3();
				relativeVelocity.setValue(
					velocity0.x() - velocity1.x(),
					velocity0.y() - velocity1.y(),
					velocity0.z() - velocity1.z()
				);

				// Calculate the force (F = m * a) based on velocity and collision normal
				const collisionForce = normal.dot(relativeVelocity);
				totalForce += Math.abs(collisionForce);
			}
		}

		if (totalForce > 0) {
			post({
				action: "collision",
				body0Id: body0.id,
				body1Id: body1.id,
				force: totalForce
			});
		}
	}

	// looping backwards since bodies are removed as they are put to sleep
	for (let i = bodies.length - 1; i >= 0; i--) {
		const rb = bodies[i]
		const speed = rb.getLinearVelocity().length()
		const tilt = rb.getAngularVelocity().length()

		if(speed < .01 && tilt < .005 || rb.timeout < 0) {
			// flag the second param for this body so it can be processed in World, first param will be the roll.id
			diceBufferView[(i*8) + 1] = rb.id
			diceBufferView[(i*8) + 2] = -1
			rb.asleep = true
			rb.setMassProps(0)
			rb.forceActivationState(3)
			// zero out anything left
			rb.setLinearVelocity(emptyVector)
			rb.setAngularVelocity(emptyVector)
			sleepingBodies.push(bodies.splice(i,1)[0])
			continue
		}
		// tick down the movement timeout on this die
		rb.timeout -= delta
		const ms = rb.getMotionState()
		if (ms) {
			ms.getWorldTransform(tmpBtTrans)
			let p = tmpBtTrans.getOrigin()
			let q = tmpBtTrans.getRotation()
			let j = i*8 + 1

			diceBufferView[j] = rb.id
			diceBufferView[j+1] = p.x()
			diceBufferView[j+2] = p.y()
			diceBufferView[j+3] = p.z()
			diceBufferView[j+4] = q.x()
			diceBufferView[j+5] = q.y()
			diceBufferView[j+6] = q.z()
			diceBufferView[j+7] = q.w()
		}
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

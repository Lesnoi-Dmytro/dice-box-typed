import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Engine } from '@babylonjs/core/Engines/engine.pure'
import type { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh'
import type { Scene } from '@babylonjs/core/scene'
import Container from './Container'
import Dice, { type DieMetadata } from './Dice'
import ThemeLoader from './ThemeLoader'
import { toXYZ, toXYZW } from '../helpers'
import { createCamera } from './world/camera'
import { createEngine } from './world/engine'
import { createLights, type Lights } from './world/lights'
import { createScene } from './world/scene'
import type { DiceBoxConfig, DiceBoxTheme, DieType } from '../types'
import type {
	DiceWorld,
	DieData,
	PhysicsPortCommand,
	PhysicsPortEvent,
	RollResult,
	WorldDie,
	WorldOptions
} from './world.types'

export interface WorldOnscreenOptions extends WorldOptions {
	canvas: HTMLCanvasElement | OffscreenCanvas
	width: number
	height: number
	onThemeLoaded?: (theme: { id: string }) => void
	onRollResult?: (result: RollResult) => void
	onRollComplete?: () => void
	onDieRemoved?: (rollId: number | string) => void
}

// a rendered Dice, or a die added by addNonDie that only has a value
interface CachedDie {
	id: number
	value: number
	asleep: boolean
	config: { sides: number | DieType, rollId: number | string }
	mesh?: InstancedMesh
	d10Instance?: Dice
	dieParent?: Dice
	rawValue?: number
}

const noop = () => {}

class WorldOnscreen implements DiceWorld {
	config: DiceBoxConfig
	#dieCache: Record<string, CachedDie> = {}
	#count = 0
	#sleeperCount = 0
	#dieRollTimer: ReturnType<typeof setTimeout>[] = []
	#canvas: HTMLCanvasElement | OffscreenCanvas
	#engine: Engine
	#scene: Scene
	#lights: Lights
	#container: Container
	#themeLoader: ThemeLoader
	#physicsWorkerPort?: MessagePort
	#loadedMeshes = new Set<string>()
	diceBufferView = new Float32Array(8000)
	onInitComplete: () => void
	onThemeLoaded: (theme: { id: string }) => void
	onRollResult: (result: RollResult) => void
	onRollComplete: () => void
	onDieRemoved: (rollId: number | string) => void

	constructor(options: WorldOnscreenOptions){
		this.onInitComplete = options.onInitComplete
		this.onThemeLoaded = options.onThemeLoaded || noop
		this.onRollResult = options.onRollResult || noop
		this.onRollComplete = options.onRollComplete || noop
		this.onDieRemoved = options.onDieRemoved || noop

		this.#canvas = options.canvas
		this.#canvas.width = options.width
		this.#canvas.height = options.height

		this.config = options.options

		this.#engine = createEngine(this.#canvas)
		this.#scene = createScene({engine: this.#engine})
		createCamera({scene: this.#scene})
		this.#lights = this.#createLights()

		// create the box that provides surfaces for shadows to render on
		this.#container = new Container({
			enableShadows: this.config.enableShadows,
			aspect: this.#canvas.width / this.#canvas.height,
			scene: this.#scene
		})

		this.#themeLoader = new ThemeLoader({scene: this.#scene})

		this.onInitComplete()
	}

	#createLights() {
		return createLights({
			enableShadows: this.config.enableShadows,
			shadowTransparency: this.config.shadowTransparency,
			intensity: this.config.lightIntensity,
			scene: this.#scene
		})
	}

	#postToPhysics(message: PhysicsPortCommand, transfer: Transferable[] = []) {
		this.#physicsWorkerPort?.postMessage(message, transfer)
	}

	connect(port: MessagePort){
		this.#physicsWorkerPort = port

		this.#postToPhysics({
			action: "initBuffer",
			diceBuffer: this.diceBufferView.buffer
		}, [this.diceBufferView.buffer])

		this.#physicsWorkerPort.onmessage = (e: MessageEvent<PhysicsPortEvent>) => {
			switch (e.data.action) {
				case "updates": // dice status/position updates from physics worker
					this.updatesFromPhysics(e.data.diceBuffer)
					break;

				default:
					console.error("action from physicsWorker not found in offscreen worker")
					break;
			}
		}
	}

	updateConfig(options: DiceBoxConfig){
		const prevConfig = this.config
		this.config = options
		if(prevConfig.enableShadows !== this.config.enableShadows) {
			this.#lights.directional.dispose()
			this.#lights.hemispheric.dispose()
			this.#lights = this.#createLights()
		}
		if(prevConfig.scale !== this.config.scale) {
			Object.values(this.#dieCache).forEach(({mesh}) => {
				if(mesh){
					const {x = 1,y = 1,z = 1} = (mesh.metadata as DieMetadata | null)?.baseScale ?? {}
					mesh.scaling = new Vector3(
						this.config.scale * x,
						this.config.scale * y,
						this.config.scale * z
					)
				}
			})
		}
		if(prevConfig.shadowTransparency !== this.config.shadowTransparency && this.#lights.shadowGenerator) {
			this.#lights.shadowGenerator.darkness = this.config.shadowTransparency
		}
		if(prevConfig.lightIntensity !== this.config.lightIntensity) {
			this.#lights.directional.intensity = .65 * this.config.lightIntensity
			this.#lights.hemispheric.intensity = .4 * this.config.lightIntensity
		}
	}

	// all this does is start the render engine.
	render(newStartPoint: boolean) {
		this.#engine.runRenderLoop(this.renderLoop.bind(this))
		this.#postToPhysics({
			action: "resumeSimulation",
			newStartPoint
		})
	}

	renderLoop() {
		// if no dice are awake then stop the render loop and save some CPU power
		if(this.#sleeperCount && this.#sleeperCount === Object.keys(this.#dieCache).length) {
			this.#engine.stopRenderLoop()

			this.#postToPhysics({
				action: "stopSimulation",
			})

			this.onRollComplete()
		}
		else {
			this.#scene.render() // not the same as this.render()
		}
	}

	async loadTheme({ theme, basePath, material, meshFilePath, meshName }: DiceBoxTheme) {
		// load the textures and create the materials needed for this theme
		await this.#themeLoader.load({theme, basePath, material})

		// Load the 3D meshes declared by the theme and return the collider mesh data to be passed on to the physics worker
		// don't load same models twice
		if(!this.#loadedMeshes.has(meshName)){
			this.#loadedMeshes.add(meshName)
			const colliders = await Dice.loadModels({meshFilePath, meshName}, this.#scene)

			if(!colliders){
				throw new Error("No colliders returned from the 3D mesh file. Low poly colliders are expected to be in the same file as the high poly dice and the mesh name contains the word 'collider'")
			}

			this.#postToPhysics({
				action: "loadModels",
				options: {
					colliders,
					meshName
				}
			})
		}

		this.onThemeLoaded({id: theme})
	}

	clear() {
		if(!Object.keys(this.#dieCache).length && !this.#sleeperCount) {
			return
		}
		if(this.diceBufferView.byteLength){
			this.diceBufferView.fill(0)
		}
		this.#dieRollTimer.forEach(timer=>clearTimeout(timer))
		// stop anything that's currently rendering
		this.#engine.stopRenderLoop()
		Object.values(this.#dieCache).forEach(die => die.mesh?.dispose())

		this.#dieCache = {}
		this.#count = 0
		this.#sleeperCount = 0

		// step the animation forward
		this.#scene.render()
	}

	add(options: WorldDie) {
		Dice.loadDie(options, this.#scene)
		// space out adding the dice so they don't lump together too much
		this.#dieRollTimer.push(setTimeout(() => {
			this.#add(options)
		}, this.#count++ * this.config.delay))
	}

	addNonDie(die: DieData){
		if(this.#engine.activeRenderLoops.length === 0) {
			this.render(false)
		}
		const {id, value = 0, ...config} = die
		const newDie: CachedDie = {
			id,
			value,
			asleep: false,
			config
		}
		this.#dieCache[id] = newDie

		// double timeout to ensure any real dice have a chance to queue up and rollResults isn't triggered right away
		setTimeout(()=>{
			this.#dieRollTimer.push(setTimeout(() => {
				this.handleAsleep(newDie)
			}, this.#count++ * this.config.delay))
		}, 10)
	}

	#add(options: WorldDie) {
		if(this.#engine.activeRenderLoops.length === 0) {
			this.render(options.newStartPoint)
		}
		const diceOptions = {
			...options,
			scale: this.config.scale,
			lights: this.#lights,
		}

		const newDie = new Dice(diceOptions, this.#scene)
		this.#dieCache[newDie.id] = newDie
		if (options.pos) {
			const { x, y, z } = options.pos;
			newDie.mesh.position = new Vector3(x, y, z);
		}
		if (options.quat) {
			const { x, y, z, w } = options.quat;
			newDie.mesh.rotationQuaternion = new Quaternion(x, y, z, w);
		}

		// tell the physics engine to roll this die type - which is a low poly collider
		this.#postToPhysics({
			action: "addDie",
			options: {
				id: newDie.id,
				sides: options.sides,
				meshName: options.meshName,
				value: options.value,
				pos: options.pos,
				quat: options.quat,
				newStartPoint: options.newStartPoint,
			}
		})

		// for d100's we need to add an additional d10 and pair it up with the d100 just created
		if(options.sides === 100 && options.data !== 'single') {
			// spread the options in order to pass a matching theme
			const d10Options = {...diceOptions, dieType: 'd10', sides: 10, id: newDie.id + 10000}
			Dice.loadDie(d10Options, this.#scene)
			const d10Instance = new Dice(d10Options, this.#scene)
			// identify the parent of this d10 so we can calculate the roll result later
			d10Instance.dieParent = newDie
			newDie.d10Instance = d10Instance

			if (options.childPos) {
				const { x, y, z } = options.childPos;
				d10Instance.mesh.position = new Vector3(x, y, z);
			}
			if (options.childQuat) {
				const { x, y, z, w } = options.childQuat;
				d10Instance.mesh.rotationQuaternion = new Quaternion(x, y, z, w);
			}

			// add the d10 to the cache and ask the physics worker for a collider
			this.#dieCache[d10Instance.id] = d10Instance
			this.#postToPhysics({
				action: "addDie",
				options: {
					id: d10Instance.id,
					sides: 10,
					meshName: options.meshName,
					value: options.value,
					pos: options.childPos,
					quat: options.childQuat,
				}
			})
		}
	}

	remove(data: { id: number, rollId: number | string }) {
		// TODO: test this with exploding dice
		const dieData = this.#dieCache[data.id]

		// check if this is d100 and remove associated d10 first
		if(dieData.d10Instance){
			const d10Id = dieData.d10Instance.id
			if(this.#dieCache[d10Id].mesh){
				this.#dieCache[d10Id].mesh.dispose()

				// remove d10 physics body just for d100 items
				this.#postToPhysics({
					action: "removeDie",
					id: d10Id
				})
			}
			delete this.#dieCache[d10Id]
			this.#sleeperCount--
		}

		dieData.mesh?.dispose()
		delete this.#dieCache[data.id]
		this.#sleeperCount--

		// step the animation forward
		this.#scene.render()

		this.onDieRemoved(data.rollId)
	}

	// the physics worker sends die poses as a flat array of numbers for quick and easy transfer:
	// [count, id, px, py, pz, qx, qy, qz, qw, id, ...], with px = -1 for dice that went to sleep
	updatesFromPhysics(buffer: ArrayBuffer) {
		this.diceBufferView = new Float32Array(buffer)
		let bufferIndex = 1

		for (let i = 0, len = this.diceBufferView[0]; i < len; i++) {
			if(!Object.keys(this.#dieCache).length){
				continue
			}
			const die = this.#dieCache[`${this.diceBufferView[bufferIndex]}`]
			if(!die) {
				console.log("Error: die not available in scene to animate")
				break
			}
			if(this.diceBufferView[bufferIndex + 1] === -1) {
				this.handleAsleep(die)
			} else {
				const px = this.diceBufferView[bufferIndex + 1]
				const py = this.diceBufferView[bufferIndex + 2]
				const pz = this.diceBufferView[bufferIndex + 3]
				const qx = this.diceBufferView[bufferIndex + 4]
				const qy = this.diceBufferView[bufferIndex + 5]
				const qz = this.diceBufferView[bufferIndex + 6]
				const qw = this.diceBufferView[bufferIndex + 7]

				die.mesh?.position.set(px, py, pz)
				die.mesh?.rotationQuaternion?.set(qx, qy, qz, qw)
			}

			bufferIndex = bufferIndex + 8
		}

		// transfer the buffer back to physics worker
		requestAnimationFrame(()=>{
			this.#postToPhysics({
				action: "stepSimulation",
				diceBuffer: this.diceBufferView.buffer
			}, [this.diceBufferView.buffer])
		})
	}

	async handleAsleep(die: CachedDie){
		die.asleep = true

		if(die instanceof Dice) {
			await Dice.getRollResult(die, this.#scene)
		}

		if(die.d10Instance || die.dieParent) {
			// if one of the pair is asleep and the other isn't then it falls through without getting the roll result
			// otherwise both dice in the d100 are asleep and ready to calc their roll result
			if(die.d10Instance?.asleep || die.dieParent?.asleep) {
				const d100 = die.dieParent ?? die
				const d10 = die.d10Instance ?? die
				if(d100.rawValue){
					// this die is being processed again for some reason, probably a physics iteration that woke it before it was immobilized
					d100.value = d100.rawValue
				}
				d100.rawValue = d100.value

				d100.value = d100.value + d10.value

				this.onRollResult({
					rollId: d100.config.rollId,
					value : d100.value,
					pos: toXYZ(d100.mesh?.position),
					quat: toXYZW(d100.mesh?.rotationQuaternion),
					childPos: toXYZ(d10.mesh?.position),
					childQuat: toXYZW(d10.mesh?.rotationQuaternion),
				})
			}
		} else {
			// turn 0's on a d10 into a 10
			if(die.config.sides === 10 && die.value === 0) {
				die.value = 10
			}
			this.onRollResult({
				rollId: die.config.rollId,
				value: die.value,
				pos: toXYZ(die.mesh?.position),
				quat: toXYZW(die.mesh?.rotationQuaternion),
			})
		}
		this.#sleeperCount++
	}

	resize(options: { width: number, height: number }) {
		const width = this.#canvas.width = options.width
		const height = this.#canvas.height = options.height
		this.#container.create({aspect: width / height})
		this.#engine.resize()
	}
}

export default WorldOnscreen

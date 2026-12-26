// no-inline keeps them as files next to the bundle, referenced through new URL(..., import.meta.url),
// which the consuming app's bundler picks up and copies into its own build
import joltLoaderUrl from 'jolt-physics/wasm?url&no-inline'
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url&no-inline'
import physicsWorker from './components/physics.worker?worker&inline'
import { createCanvas } from './components/world/canvas'
import type { DiceWorld, DieData, PhysicsCommand, PhysicsEvent } from './components/world.types'
import { createAsyncQueue, D10_ID_OFFSET, debounce, hexToRGB, Random, webgl_support } from './helpers'
import type {
	DiceBoxCallbacks,
	DiceBoxConfig,
	DiceBoxOptions,
	DiceBoxTheme,
	DiceRoll,
	DiceRollResult,
	DiceRollResults,
	DiceRollWithValue,
	RemoveOptions,
	RerollOptions,
	RollNotation,
	RollOptions,
} from './types'

const defaultOptions: DiceBoxConfig = {
	id: `dice-canvas-${Date.now()}`,
	container: null,
	enableShadows: true,
	shadowTransparency: .8,
	lightIntensity: 1,
	delay: 10,
	scale: 5,
	theme: 'default',
	preloadThemes: [],
	externalThemes: {},
	themeColor: '#2e8555',
	offscreen: true,
	assetPath: '/assets/dice-box/',
	origin: typeof window !== "undefined" ? window.location.origin : "",
	suspendSimulation: false
}

const noop = () => {}

interface ParsedRoll extends DiceRoll {
	qty: number
	modifier: number
}

// a roll group is the parsed roll request that created it, extended with its dice
interface RollGroup extends ParsedRoll {
	id: number
	rolls: Record<string, DieData>
	value?: number
}

type ThemeConfigFile = Omit<DiceBoxTheme, 'theme' | 'basePath' | 'meshFilePath' | 'meshName'>

const toPublicDie = ({ collectionId, removeCollectionId, id, meshName, ...die }: DieData) => die as DiceRollResult

// the dice added or removed by one method call - its promise resolves once all of them are done
class Collection<T> {
	completedRolls = 0
	readonly promise: Promise<DiceRollResult[]>
	#resolve!: (results: DiceRollResult[]) => void

	constructor(
		readonly id: number,
		readonly rolls: T[] = [],
		readonly options: RollOptions = {},
	) {
		this.promise = new Promise(resolve => {
			this.#resolve = resolve
		})
	}

	resolve(results: DiceRollResult[]) {
		this.#resolve(results)
	}
}

class DiceBox {
	config: DiceBoxConfig
	isVisible = false

	onCollision: DiceBoxCallbacks['onCollision']
	onBeforeRoll: DiceBoxCallbacks['onBeforeRoll']
	onDieComplete: DiceBoxCallbacks['onDieComplete']
	onRollComplete: DiceBoxCallbacks['onRollComplete']
	onRemoveComplete: DiceBoxCallbacks['onRemoveComplete']
	onThemeConfigLoaded: DiceBoxCallbacks['onThemeConfigLoaded']
	onThemeLoaded: DiceBoxCallbacks['onThemeLoaded']

	// only created when WebGL is supported
	#canvas?: HTMLCanvasElement
	#rollCollections: Record<number, Collection<DieData>> = {}
	#removeCollections: Record<number, Collection<DiceRollResult>> = {}
	#groups: Record<string, RollGroup> = {}
	#dice: Record<string, DieData> = {}
	#themes: Record<string, DiceBoxTheme | undefined> = {}
	#collectionIndex = 0
	#groupIndex = 0
	#rollIndex = 0
	#dieIndex = 0
	#idIndex = 0
	#diceWorld?: DiceWorld
	#diceWorldPromise?: Promise<void>
	#physics?: Worker
	#dicePhysicsPromise?: Promise<void>
	// themes load one at a time, so a theme requested twice is only fetched once
	#loadThemeQueue = createAsyncQueue<DiceBoxTheme | undefined>()

	constructor(options: DiceBoxOptions = {}) {
		// support the deprecated (container, options) signature
		if (arguments.length === 2 && typeof arguments[0] === 'string' && typeof arguments[1] === 'object') {
			console.warn(`You are using the old API. Dicebox constructor accepts a config object as it's only argument. Please read the v1.1.0 docs at https://fantasticdice.games/docs/usage/config`)
			options = arguments[1]
			options.container = arguments[0]
		}

		if (typeof options !== 'object') {
			throw new Error('Config options should be an object. Config reference: https://fantasticdice.games/docs/usage/config#configuration-options')
		}
		const { onCollision, onBeforeRoll, onDieComplete, onRollComplete, onRemoveComplete, onThemeConfigLoaded, onThemeLoaded, ...boxOptions } = options

		this.config = { ...defaultOptions, ...boxOptions }

		this.onBeforeRoll = onBeforeRoll || noop
		this.onDieComplete = onDieComplete || noop
		this.onRollComplete = onRollComplete || noop
		this.onRemoveComplete = onRemoveComplete || noop
		this.onThemeLoaded = onThemeLoaded || noop
		this.onThemeConfigLoaded = onThemeConfigLoaded || noop
		this.onCollision = onCollision || noop

		if (webgl_support()) {
			this.#canvas = createCanvas({
				selector: this.config.container,
				id: this.config.id
			})
			this.isVisible = true
		}
	}

	get #world(): DiceWorld {
		if (!this.#diceWorld) {
			throw new Error('DiceBox is not initialized. Call init() first.')
		}
		return this.#diceWorld
	}

	async #loadWorld() {
		let onInitComplete = noop
		this.#diceWorldPromise = new Promise(resolve => {
			onInitComplete = resolve
		})

		const canvas = this.#canvas
		if (!canvas) {
			console.warn('This browser does not support WebGL which is required for 3D rendering. Falling back to random number generator')
			const WorldNone = await import('./components/world.none').then(module => module.default)
			this.#diceWorld = new WorldNone({
				options: this.config,
				onInitComplete
			})
		}
		else if ("OffscreenCanvas" in window && "transferControlToOffscreen" in canvas && this.config.offscreen) {
			// WorldOffscreen only forwards all method calls to the offscreen canvas worker
			const WorldOffscreen = await import('./components/world.offscreen').then(module => module.default)
			this.#diceWorld = new WorldOffscreen({
				canvas,
				options: this.config,
				onInitComplete
			})
		} else {
			if (this.config.offscreen) {
				console.warn("This browser does not support OffscreenCanvas. Using standard canvas fallback.")
				this.config.offscreen = false
			}
			const WorldOnscreen = await import('./components/world.onscreen').then(module => module.default)
			this.#diceWorld = new WorldOnscreen({
				canvas,
				width: canvas.clientWidth,
				height: canvas.clientHeight,
				options: this.config,
				onInitComplete
			})
		}
	}

	#loadPhysics(canvas: HTMLCanvasElement) {
		this.#physics = new physicsWorker()
		let onInitComplete = noop
		let onInitFailed: (error: Error) => void = noop
		this.#dicePhysicsPromise = new Promise((resolve, reject) => {
			onInitComplete = resolve
			onInitFailed = reject
		})
		this.#physics.onmessage = (e: MessageEvent<PhysicsEvent>) => {
			switch (e.data.action) {
				case "init-complete":
					onInitComplete()
					break
				case "init-failed":
					onInitFailed(new Error(e.data.message))
					break
				case "collision":
					this.onCollision(this.#toPublicBodyId(e.data.body0Id), this.#toPublicBodyId(e.data.body1Id), e.data.force)
					break
			}
		}
		this.#postToPhysics({
			action: "init",
			width: canvas.clientWidth,
			height: canvas.clientHeight,
			options: this.config,
			joltLoaderUrl,
			joltWasmUrl,
		})
	}

	// walls already have public string ids
	#toPublicBodyId(bodyId: number | string): number | string {
		if (typeof bodyId === 'string') return bodyId
		const die = Object.values(this.#dice).find(({ id }) => id === bodyId || id + D10_ID_OFFSET === bodyId)
		return die?.dieId ?? -1
	}

	#postToPhysics(message: PhysicsCommand, transfer: Transferable[] = []) {
		this.#physics?.postMessage(message, transfer)
	}

	// the dice world and the physics worker exchange die updates directly through a message channel
	#connectWorld() {
		const channel = new MessageChannel()
		this.#world.connect?.(channel.port1)
		this.#postToPhysics({ action: "connect" }, [channel.port2])
	}

	#resizeWorld() {
		const canvas = this.#canvas
		if (!canvas) return

		const resizeWorkers = () => {
			this.#world.resize({ width: canvas.clientWidth, height: canvas.clientHeight })
			this.#postToPhysics({ action: "resize", width: canvas.clientWidth, height: canvas.clientHeight })
		}
		window.addEventListener("resize", debounce(resizeWorkers))
	}

	async init(): Promise<this> {
		// physics loads in parallel with the world
		if (this.#canvas) {
			this.#loadPhysics(this.#canvas)
		} else {
			this.#dicePhysicsPromise = Promise.resolve()
		}
		await this.#loadWorld()
		this.#resizeWorld()

		const world = this.#world
		world.onRollResult = (result) => {
			const die = this.#dice[result.rollId]
			const group = this.#groups[die.groupId]
			const collection = this.#rollCollections[die.collectionId]

			// the group, the collection and this.#dice share the same die objects, so this updates all of them
			const groupDie = group.rolls[die.rollId]
			groupDie.value = result.value
			if (result.pos && result.quat) {
				groupDie.pos = result.pos
				groupDie.quat = result.quat

				if (result.childPos && result.childQuat) {
					groupDie.childPos = result.childPos
					groupDie.childQuat = result.childQuat
				}
			}

			collection.completedRolls++
			if (collection.completedRolls === collection.rolls.length) {
				collection.resolve(collection.rolls.map(toPublicDie))
			}

			this.onDieComplete(toPublicDie(die))
		}
		world.onRollComplete = () => {
			this.onRollComplete(this.getRollResults())
		}

		world.onDieRemoved = (rollId) => {
			const die = this.#dice[rollId]
			const collection = die.removeCollectionId !== undefined ? this.#removeCollections[die.removeCollectionId] : undefined
			if (!collection) return
			collection.completedRolls++

			delete this.#dice[die.rollId]

			const group = this.#groups[die.groupId]
			delete group.rolls[die.rollId]

			const groupData = this.#parseGroup(die.groupId)
			group.value = groupData.value
			group.qty = groupData.rollsArray.length

			if (collection.completedRolls === collection.rolls.length) {
				collection.resolve(collection.rolls.map(({ id, ...rest }: DiceRollResult & { id?: number }) => rest))
			}
			this.onRemoveComplete(toPublicDie(die))
		}

		await Promise.all([this.#diceWorldPromise, this.#dicePhysicsPromise])

		if (this.#physics) {
			this.#connectWorld()
		}

		await this.#loadThemeQueue.push(() => this.loadTheme(this.config.theme))

		this.config.preloadThemes.forEach(async (theme) => {
			await this.#loadThemeQueue.push(() => this.loadTheme(theme))
		})

		//TODO: this should probably return a promise
		return this
	}

	async #getThemeConfig(theme: string): Promise<DiceBoxTheme> {
		let basePath = `${this.config.origin}${this.config.assetPath}themes/${theme}`

		if (this.config.externalThemes[theme]) {
			basePath = this.config.externalThemes[theme]
		}

		const themeData: ThemeConfigFile | void = await fetch(`${basePath}/theme.config.json`).then(resp => {
			if (resp.ok) {
				const contentType = resp.headers.get("content-type")
				if (contentType && contentType.indexOf("application/json") !== -1) {
					return resp.json()
				}
				else if (resp.type && resp.type === 'basic') {
					return resp.json()
				}
				else {
					throw new Error(`Incorrect contentType: ${contentType}. Expected "application/json" or "basic"`)
				}
			} else {
				throw new Error(`Unable to fetch config file for theme: '${theme}'. Request rejected with status ${resp.status}: ${resp.statusText}`)
			}
		}).catch(error => console.error(error))

		if (!themeData) {
			throw new Error("No theme config data to work with.")
		}

		let meshName = 'default'
		let meshFilePath = `${this.config.origin}${this.config.assetPath}themes/default/default.json`

		if (themeData.meshFile !== undefined) {
			meshName = themeData.meshFile.replace(/(.*)\..{2,4}$/, '$1')
			meshFilePath = `${basePath}/${themeData.meshFile}`
		}

		if (themeData.diceAvailable === undefined) {
			throw new Error('A theme must indicate which dice are available by defining "diceAvailable".')
		}

		// If a theme extends another theme then its diceAvailable are added to the diceExtended of the extended theme,
		// which can then roll those dice as if they were part of its own theme.
		// Example: diceOfRolling-fate extends diceOfRolling. You can now roll 3dfate with the theme: 'diceOfRolling'
		if (themeData.extends !== undefined) {
			const target = await this.loadTheme(themeData.extends).catch(error => console.error(error))
			if (!target) {
				throw new Error(`Unable to load the theme '${themeData.extends}' extended by '${theme}'.`)
			}

			if (target.extends !== undefined) {
				throw new Error('Cannot extend a theme that extends another theme.')
			}

			const newDice: Record<string, string> = {}
			themeData.diceAvailable.forEach(die => {
				newDice[die] = themeData.systemName as string
			})
			target.diceExtended = { ...target.diceExtended, ...newDice }
			this.config.theme = themeData.extends
		}

		return Object.assign(themeData, {
			basePath,
			meshFilePath,
			meshName,
			theme,
		})
	}

	async loadTheme(theme: string): Promise<DiceBoxTheme | undefined> {
		const cached = this.#themes[theme]
		if (cached) {
			return cached
		}

		const themeConfig = this.#themes[theme] = await this.#getThemeConfig(theme).catch(error => {
			console.error(error)
			return undefined
		})

		if (!themeConfig) return
		this.onThemeConfigLoaded(themeConfig)

		await this.#world.loadTheme(themeConfig).catch(error => console.error(error))

		this.onThemeLoaded(themeConfig)

		return themeConfig
	}

	#getLoadedTheme(theme: string): DiceBoxTheme {
		const themeData = this.#themes[theme]
		if (!themeData) {
			throw new Error(`The theme '${theme}' is not loaded.`)
		}
		return themeData
	}

	// TODO: use getter and setter
	async updateConfig(options: Partial<DiceBoxConfig>): Promise<this> {
		const newConfig = { ...this.config, ...options }

		this.config = newConfig

		if (newConfig.theme) {
			const loadedThemes = await this.#loadThemeQueue.push(() => this.loadTheme(newConfig.theme))
			// the queue resolves with the results of every task it ran - this theme's is the last one
			const themeData = loadedThemes.at(-1)
			if (themeData?.extends !== undefined) {
				this.config.theme = themeData.extends
			}
		}

		this.#world.updateConfig(newConfig)
		this.#postToPhysics({
			action: 'updateConfig',
			options: newConfig
		})

		return this
	}

	clear(): this {
		this.#collectionIndex = 0
		this.#groupIndex = 0
		this.#rollIndex = 0
		this.#dieIndex = 0
		this.#idIndex = 0
		this.#rollCollections = {}
		this.#removeCollections = {}
		this.#groups = {}
		this.#dice = {}
		this.#world.clear()
		this.#postToPhysics({ action: "clearDice" })

		return this
	}

	hide(className?: string): this {
		const canvas = this.#canvas
		if (canvas) {
			if (className) {
				canvas.dataset.hideClass = className
				canvas.classList.add(className)
			} else {
				canvas.style.display = 'none'
			}
		}

		this.isVisible = false

		return this
	}

	show(): this {
		const canvas = this.#canvas
		if (canvas) {
			const hideClass = canvas.dataset.hideClass
			if (hideClass) {
				delete canvas.dataset.hideClass
				canvas.classList.remove(hideClass)
			} else {
				canvas.style.display = 'block'
			}
		}
		this.isVisible = true
		this.#resizeWorld()

		return this
	}

	/** Clears the box and recreates previous results: dice with a saved pose are placed without rolling */
	showResults(notation: DiceRollWithValue[], options: RollOptions = {}): Promise<DiceRollResult[]> {
		this.clear()
		return this.#addRoll(notation, options)
	}

	// TODO: pass data with roll - such as roll name. Passed back at the end in the results
	roll(notation: RollNotation, options: RollOptions = {}): Promise<DiceRollResult[]> {
		this.clear()
		return this.#addRoll(notation, options)
	}

	add(notation: RollNotation, options: RollOptions = {}): Promise<DiceRollResult[]> {
		return this.#addRoll(notation, options)
	}

	#addRoll(notation: RollNotation, { theme = this.config.theme, themeColor = this.config.themeColor, newStartPoint = true }: RollOptions) {
		const collectionId = this.#collectionIndex++
		const collection = this.#rollCollections[collectionId] = new Collection<DieData>(collectionId, [], { theme, themeColor, newStartPoint })

		this.#makeRoll(this.#createNotationArray(notation), collectionId)

		return collection.promise
	}

	/** Rolls the dice again in the same groups, optionally removing the old ones. The new results keep the dieId of the old ones. */
	reroll(notation: DiceRollResult | DiceRollResult[], { remove = false, hide = false, newStartPoint = true }: RerollOptions = {}): Promise<DiceRollResult[]> {
		// TODO: add hide if you want to keep the die result for an external parser
		const rollArray = Array.isArray(notation) ? notation : [notation]

		if (remove === true) {
			this.remove(rollArray, { hide })
		}

		const cleanNotation = rollArray.map(({ value, ...rest }) => rest)
		return this.add(cleanNotation, { newStartPoint })
	}

	remove(notation: DiceRollResult | DiceRollResult[], { hide = false }: RemoveOptions = {}): Promise<DiceRollResult[]> {
		const rollArray = Array.isArray(notation) ? notation : [notation]

		const collectionId = this.#collectionIndex++
		const collection = this.#removeCollections[collectionId] = new Collection(collectionId, rollArray)

		rollArray.forEach(die => {
			const cachedDie = this.#dice[die.rollId]
			cachedDie.removeCollectionId = collectionId
			// rollId is only passed so the world can pass it back to onDieRemoved
			const id = cachedDie.id
			this.#world.remove({ id, rollId: die.rollId })
			this.#postToPhysics({ action: "removeDie", id })
		})

		return collection.promise
	}

	async #makeRoll(parsedNotation: ParsedRoll[], collectionId: number) {
		this.onBeforeRoll(parsedNotation)

		const collection = this.#rollCollections[collectionId]
		let newStartPoint = collection.options.newStartPoint ?? true

		parsedNotation.forEach(async notation => {
			if (!notation.sides) {
				throw new Error("Improper dice notation or unable to parse notation")
			}
			let theme = notation.theme || collection.options.theme || this.config.theme
			const themeColor = notation.themeColor || collection.options.themeColor || this.config.themeColor
			const rolls: Record<string, DieData> = {}
			const hasGroupId = notation.groupId !== undefined
			let index = this.#groupIndex

			await this.#loadThemeQueue.push(() => this.loadTheme(theme))

			let themeData = this.#getLoadedTheme(theme)
			let meshName = themeData.meshName
			let diceAvailable = themeData.diceAvailable
			const diceExtended = themeData.diceExtended || {}
			let materialType = themeData.material?.type

			const diceExtra = Object.keys(diceExtended)

			if (diceExtra.includes(String(notation.sides))) {
				theme = diceExtended[String(notation.sides)]
				this.#loadThemeQueue.push(() => this.loadTheme(theme))
				themeData = this.#getLoadedTheme(theme)
				meshName = themeData.meshName
				diceAvailable = themeData.diceAvailable
				materialType = themeData.material?.type
			}

			let colorSuffix = ''

			if (materialType === "color") {
				const color = hexToRGB(themeColor)
				// perceived brightness - light colors get dark numbers
				colorSuffix = ((color.r * 0.299 + color.g * 0.587 + color.b * 0.114) > 175) ? '_dark' : '_light'
			}

			// TODO: should I validate that added dice are only joining groups of the same "sides" value - e.g.: d6's can only be added to groups when sides: 6? Probably.
			for (let i = 0, len = notation.qty; i < len; i++) {
				const rollId = notation.rollId !== undefined ? notation.rollId : this.#rollIndex++
				const dieId = notation.dieId !== undefined && i === 0 ? notation.dieId : this.#dieIndex++
				const id = this.#idIndex++
				index = notation.groupId !== undefined ? notation.groupId : this.#groupIndex

				// model names use die types such as 'd20', while results use numeric sides for standard dice
				const dieType = Number.isInteger(notation.sides) ? `d${notation.sides}` : String(notation.sides)
				if (typeof notation.sides === 'string' && /^d[1-9]{1}[0-9]{0,1}0?$/.test(notation.sides)) {
					notation.sides = parseInt(notation.sides.replace('d', ''))
				}

				const roll: DieData = {
					sides: notation.sides,
					data: notation.data,
					value: notation.value,
					dieType,
					groupId: index,
					collectionId: collection.id,
					rollId,
					dieId,
					id,
					theme,
					themeColor,
					meshName,
				}
				if (notation.pos && notation.quat) {
					roll.pos = notation.pos
					roll.quat = notation.quat
					if (notation.childPos && notation.childQuat) {
						roll.childPos = notation.childPos
						roll.childQuat = notation.childQuat
					}
				}

				rolls[rollId] = roll
				this.#dice[rollId] = roll
				collection.rolls.push(roll)

				const isAvailable = diceAvailable.includes(dieType) || diceExtra.includes(dieType)
				// TODO: eliminate the 'd' for more flexible naming such as 'fate' - ensure numbers are strings
				if (roll.sides === 'fate' && (!isAvailable || !this.#canvas)) {
					console.warn(`fate die unavailable in '${theme}' theme. Using fallback.`)
					if (!roll.value) {
						roll.value = Random.range(-1, 1)
					}
					this.#world.addNonDie(roll)
				} else if (this.config.suspendSimulation || !isAvailable || !this.#canvas) {
					const warning =
						!this.#canvas
							? `This browser does not support webGL. Using random number fallback.`
							: this.config.suspendSimulation
								? "3D simulation suspended. Using fallback."
								: `${roll.sides} die unavailable in '${theme}' theme. Using fallback.`
					console.warn(warning)
					if (!roll.value) {
						const max = typeof roll.sides === 'number' ? roll.sides : parseInt(roll.sides.replace(/\D/g, ''))
						roll.value = Random.range(1, max)
					}
					this.#world.addNonDie(roll)
				} else {
					const extendedTheme = diceExtra.includes(dieType) ? this.#themes[diceExtended[dieType]] : undefined
					this.#world.add({
						...roll,
						newStartPoint,
						theme: extendedTheme?.systemName || theme,
						meshName: extendedTheme?.meshName || meshName,
						colorSuffix
					})
				}

				// only the first die of a roll starts from a new point
				newStartPoint = false
			}

			if (hasGroupId) {
				Object.assign(this.#groups[index].rolls, rolls)
			} else {
				this.#groups[index] = Object.assign(notation, { rolls, id: index })
				++this.#groupIndex
			}
		})
	}

	#createNotationArray(input: RollNotation): ParsedRoll[] {
		const notation = Array.isArray(input) ? input : [input]

		const incrementId = (key: number | string) => {
			const splitKey: (string | number)[] = key.toString().split(".")
			if (splitKey[1]) {
				splitKey[1] = parseInt(String(splitKey[1])) + 1
			} else {
				splitKey[1] = 1
			}
			return splitKey[0] + "." + splitKey[1]
		}

		const verifyObject = (roll: DiceRoll): ParsedRoll => {
			// rollIds are keys in this.#dice, so a rollId that is already used gets a '.1' suffix (or the next one)
			if (roll.rollId !== undefined && Object.hasOwn(this.#dice, roll.rollId)) {
				roll.rollId = incrementId(roll.rollId)
			}
			// keep generated dieIds clear of the provided ones, including numeric strings such as '3'
			const numericDieId = Number(roll.dieId)
			if (Number.isInteger(numericDieId)) {
				this.#dieIndex = Math.max(this.#dieIndex, numericDieId + 1)
			}
			if (!Object.hasOwn(roll, 'sides')) {
				throw new Error("Roll notation is missing sides")
			}
			if (roll.sides === '100') {
				roll.sides = 100
				roll.data = 'single'
			}
			// the roll object becomes the roll group, so it is updated in place
			return Object.assign(roll, { qty: roll.qty ?? 1, modifier: roll.modifier ?? 0 })
		}

		return notation.map(roll => typeof roll === 'string' ? this.#parse(roll) : verifyObject(roll))
	}

	// parses dice notation such as 2d10+3, based on https://github.com/ChapelR/dice-notation
	#parse(notation: string): ParsedRoll {
		const diceNotation = /(\d+)([dD]{1}\d+)(.*)$/i
		const percentNotation = /(\d+)[dD](00|%)(.*)$/i
		const fudgeNotation = /(\d+)[dD](f+[ate]*)(.*)$/i
		const customNotation = /(\d+)[dD]([\d\w]+)([+-]{0,1}\d+)?/i
		const modifier = /([+-])(\d+)/
		const cleanNotation = notation.trim().replace(/\s+/g, '')
		const validNumber = (n: string, err: string) => {
			const number = Number(n)
			if (Number.isNaN(number) || !Number.isInteger(number) || number < 1) {
				throw new Error(err)
			}
			return number
		}

		// percentNotation must be matched before diceNotation
		const roll = cleanNotation.match(percentNotation) || cleanNotation.match(diceNotation) || cleanNotation.match(fudgeNotation) || cleanNotation.match(customNotation)

		let mod = 0
		const msg = 'Invalid notation: ' + notation + ''

		if (!roll || !roll.length || roll.length < 3) {
			throw new Error(msg)
		}
		const modParts = roll[3]?.match(modifier)
		if (modParts) {
			let basicMod = validNumber(modParts[2], msg)
			if (modParts[1].trim() === '-') {
				basicMod *= -1
			}
			mod = basicMod
		}

		const returnObj: ParsedRoll = {
			qty: validNumber(roll[1], msg),
			modifier: mod,
			sides: roll[2],
		}

		if (cleanNotation.match(percentNotation)) {
			returnObj.sides = 'd100'
			returnObj.data = 'single'
		} else if (cleanNotation.match(fudgeNotation)) {
			returnObj.sides = 'fate'
		}

		return returnObj
	}

	#parseGroup(groupId: number | string) {
		const rollGroup = this.#groups[groupId]
		const rollsArray = Object.values(rollGroup.rolls).map(toPublicDie)
		// dice that are still rolling have no value yet
		let value = rollsArray.reduce((val, roll) => {
			const rollVal = roll.value === undefined || isNaN(roll.value) ? 0 : roll.value
			return val + rollVal
		}, 0)
		value += rollGroup.modifier ? rollGroup.modifier : 0
		return { value, rollsArray }
	}

	/** Dice that are still rolling have no value yet */
	getRollResults(): DiceRollResults[] {
		return Object.entries(this.#groups).map(([key, group]) => {
			const { value, rollsArray } = this.#parseGroup(key)
			// rerolls and removals change the quantity
			group.value = value
			group.qty = rollsArray.length
			return { ...group, value, rolls: rollsArray }
		})
	}
}

export default DiceBox

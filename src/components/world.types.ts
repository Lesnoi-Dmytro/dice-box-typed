import type { DiceBoxConfig, DiceBoxTheme, DiePose, DieType } from '../types'

export interface DieData extends DiePose {
	sides: number | DieType
	dieType: DieType
	groupId: number
	collectionId: number
	rollId: number | string
	dieId: number | string
	/** internal id used by the dice world and the physics worker, never exposed to consumers */
	id: number
	theme: string
	themeColor: string
	meshName: string
	value?: number
	data?: string
	/** the remove() call this die is being removed by */
	removeCollectionId?: number
}

export interface WorldDie extends DieData {
	newStartPoint: boolean
	/** '_light' or '_dark' for themes with a 'color' material, '' otherwise */
	colorSuffix: string
}

export interface RollResult extends DiePose {
	rollId: number | string
	value: number
}

export interface WorldOptions {
	options: DiceBoxConfig
	onInitComplete: () => void
}

/** Renders the dice: in an OffscreenCanvas worker, on the main thread, or not at all when WebGL is unsupported */
export interface DiceWorld {
	connect?(port: MessagePort): void
	resize(size: { width: number, height: number }): void
	loadTheme(theme: DiceBoxTheme): Promise<unknown>
	updateConfig(config: DiceBoxConfig): void
	clear(): void
	add(die: WorldDie): void
	/** adds a die that isn't simulated - its value is generated instead */
	addNonDie(die: DieData): void
	remove(die: { id: number, rollId: number | string }): void
	onRollResult: (result: RollResult) => void
	onRollComplete: () => void
	onDieRemoved: (rollId: number | string) => void
}

/** a mesh as stored in a .babylon mesh file - only the fields the physics worker reads */
export interface MeshData {
	name: string
	id: string
	positions: number[]
	scaling: [number, number, number]
	physicsMass?: number
	physicsImpostor?: unknown
}

export interface PhysicsDie extends Pick<DiePose, 'pos' | 'quat'> {
	id: number
	sides: number | DieType
	meshName: string
	/** a die with a value is placed at pos/quat instead of being thrown */
	value?: number
	newStartPoint?: boolean
}

// main thread <-> physics worker
export type PhysicsCommand =
	| { action: 'init', width: number, height: number, options: DiceBoxConfig, joltLoaderUrl: string, joltWasmUrl: string }
	| { action: 'connect' }
	| { action: 'resize', width: number, height: number }
	| { action: 'updateConfig', options: DiceBoxConfig }
	| { action: 'clearDice' }
	| { action: 'removeDie', id: number }

export type PhysicsEvent =
	| { action: 'init-complete' }
	| { action: 'init-failed', message: string }
	| { action: 'collision', body0Id: number | string, body1Id: number | string, force: number }

// dice world <-> physics worker, through the MessageChannel set up by the 'connect' commands.
// The dice buffer is transferred back and forth: the physics worker writes die poses into it,
// the world reads them and returns it to request the next step.
export type PhysicsPortCommand =
	| { action: 'initBuffer', diceBuffer: ArrayBuffer }
	| { action: 'loadModels', options: { colliders: MeshData[], meshName: string } }
	| { action: 'addDie', options: PhysicsDie }
	| { action: 'removeDie', id: number }
	| { action: 'stopSimulation' }
	| { action: 'resumeSimulation', newStartPoint: boolean }
	| { action: 'stepSimulation', diceBuffer: ArrayBuffer }

export type PhysicsPortEvent = { action: 'updates', diceBuffer: ArrayBuffer }

// main thread <-> offscreen canvas worker
export type OffscreenCommand =
	| { action: 'init', canvas: OffscreenCanvas, width: number, height: number, options: DiceBoxConfig }
	| { action: 'connect', port: MessagePort }
	| { action: 'updateConfig', options: DiceBoxConfig }
	| { action: 'resize', options: { width: number, height: number } }
	| { action: 'loadTheme', options: DiceBoxTheme }
	| { action: 'clearDice' }
	| { action: 'addDie', options: WorldDie }
	| { action: 'addNonDie', options: DieData }
	| { action: 'removeDie', options: { id: number, rollId: number | string } }

export type OffscreenEvent =
	| { action: 'init-complete' }
	| { action: 'connect-complete' }
	| { action: 'theme-loaded', id: string }
	| { action: 'roll-result', die: RollResult }
	| { action: 'roll-complete' }
	| { action: 'die-removed', rollId: number | string }

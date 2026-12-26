export interface Vector3Like {
	x: number
	y: number
	z: number
}

export interface QuaternionLike extends Vector3Like {
	w: number
}

// Themes can define their own die types, so any string is accepted. `string & {}` keeps the known
// types as editor suggestions instead of collapsing the union into plain `string`.
export type DieType = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20' | 'd100' | 'fate' | (string & {})

export interface DiePose {
	pos?: Vector3Like
	quat?: QuaternionLike
	/** the d10 of a d100 roll */
	childPos?: Vector3Like
	/** the d10 of a d100 roll */
	childQuat?: QuaternionLike
}

export interface DiceRoll extends DiePose {
	sides: number | DieType
	qty?: number
	modifier?: number
	theme?: string
	themeColor?: string
	/** adds the dice to an existing roll group */
	groupId?: number
	rollId?: number | string
	/** marks this roll as a reroll of an existing die - only applies to the first die when qty > 1 */
	dieId?: number | string
	/** a predefined result, used by showResults */
	value?: number
	/** 'single' marks a d100 rolled as one die instead of a d100 + d10 pair */
	data?: string
}

export type DiceRollWithValue = DiceRoll & { value: number }

export type RollNotation = string | DiceRoll | (string | DiceRoll)[]

export interface RollOptions {
	theme?: string
	themeColor?: string
	newStartPoint?: boolean
}

export interface RerollOptions {
	remove?: boolean
	hide?: boolean
	newStartPoint?: boolean
}

export interface RemoveOptions {
	hide?: boolean
}

export interface DiceRollResult extends DiePose {
	groupId: number
	/** unique per roll - rerolled dice can get a string id derived from the original, such as '3.1' */
	rollId: number | string
	/** identifies the die itself, so it stays the same when the die is rerolled */
	dieId: number | string
	sides: number | DieType
	dieType: DieType
	theme: string
	themeColor: string
	value: number
	/** 'single' marks a d100 rolled as one die instead of a d100 + d10 pair */
	data?: string
}

export interface DiceRollResults {
	id: number
	qty: number
	sides: number | DieType
	modifier: number
	value: number
	rolls: DiceRollResult[]
	theme?: string
	themeColor?: string
	data?: string
}

export interface DiceBoxTheme {
	theme: string
	basePath: string
	meshFilePath: string
	meshName: string
	diceAvailable: DieType[]
	/** dice added by themes that extend this one, mapped to the extending theme's systemName */
	diceExtended?: Record<string, string>
	extends?: string
	name?: string
	systemName?: string
	author?: string
	version?: number
	meshFile?: string
	material?: ThemeMaterial
}

export interface ThemeMaterial {
	/** 'color' themes are tinted with themeColor and use light or dark numbers to match */
	type: 'color' | 'standard'
	/** 'color' themes use { light, dark } */
	diffuseTexture?: string | { light: string, dark: string }
	diffuseLevel?: number
	bumpTexture?: string
	bumpLevel?: number
	specularTexture?: string
	specularPower?: number
}

export interface DiceBoxConfig extends DiceBoxPhysicsOptions {
	/** an existing canvas with this id is reused */
	id: string
	/** query selector of the element to add the canvas to - defaults to document.body */
	container: string | null
	/** URL path of the folder with the 'themes' folder */
	assetPath: string
	origin: string
	enableShadows: boolean
	shadowTransparency: number
	lightIntensity: number
	/** ms between dice being added - 0 causes stuttering and physics popping */
	delay: number
	scale: number
	theme: string
	preloadThemes: string[]
	/** theme systemNames mapped to the URL of a theme folder outside assetPath */
	externalThemes: Record<string, string>
	themeColor: string
	/** falls back to the main thread when the browser doesn't support OffscreenCanvas */
	offscreen: boolean
	suspendSimulation: boolean
}

export interface DiceBoxPhysicsOptions {
	gravity?: number
	mass?: number
	friction?: number
	restitution?: number
	linearDamping?: number
	angularDamping?: number
	spinForce?: number
	throwForce?: number
	startingHeight?: number
	/** ms after which a die that is still moving is forced to stop */
	settleTimeout?: number
	size?: number
}

export interface DiceBoxCallbacks {
	/** walls of the box have string ids such as 'box_bottom', dice have their dieId (-1 if already removed) */
	onCollision: (body0Id: number | string, body1Id: number | string, force: number) => void
	onBeforeRoll: (notation: DiceRoll[]) => void
	onDieComplete: (die: DiceRollResult) => void
	onRollComplete: (results: DiceRollResults[]) => void
	onRemoveComplete: (die: DiceRollResult) => void
	onThemeConfigLoaded: (theme: DiceBoxTheme) => void
	onThemeLoaded: (theme: DiceBoxTheme) => void
}

export interface DiceBoxOptions extends Partial<DiceBoxConfig>, Partial<DiceBoxCallbacks> {}

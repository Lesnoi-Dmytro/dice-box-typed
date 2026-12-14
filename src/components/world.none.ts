import type { DiceBoxConfig } from '../types'
import type { DiceWorld, DieData, RollResult, WorldOptions } from './world.types'

interface NonDie {
	id: number
	value: number
	config: Omit<DieData, 'id' | 'value'>
}

const noop = () => {}

// used when WebGL is unavailable: every die gets a generated value, nothing is rendered or simulated
class WorldNone implements DiceWorld {
	config: DiceBoxConfig
	#dieCache: Record<string, NonDie> = {}
	#count = 0
	#sleeperCount = 0
	#dieRollTimer: ReturnType<typeof setTimeout>[] = []
	#rollCompleteTimer?: ReturnType<typeof setTimeout>
	onRollResult: (result: RollResult) => void = noop
	onRollComplete: () => void = noop
	onDieRemoved: (rollId: number | string) => void = noop

	constructor(options: WorldOptions){
		this.config = options.options
		options.onInitComplete()
	}

	resize(){}

	loadTheme(){
		return Promise.resolve()
	}

	updateConfig(options: DiceBoxConfig){
		Object.assign(this.config, options)
	}

	addNonDie(die: DieData){
		clearTimeout(this.#rollCompleteTimer)
		const {id, value = 0, ...config} = die
		const newDie = {
			id,
			value,
			config
		}
		this.#dieCache[id] = newDie

		this.#dieRollTimer.push(setTimeout(() => {
			this.#handleAsleep(newDie)
		}, this.#count++ * this.config.delay))

		// since we don't have a render loop, we'll set an internal timer
		this.#rollCompleteTimer = setTimeout(() => {
			this.onRollComplete()
		}, 500)
	}

	add(die: DieData){
		this.addNonDie(die)
	}

	remove(data: { id: number, rollId: number | string }){
		delete this.#dieCache[data.id]
		this.#sleeperCount--

		this.onDieRemoved(data.rollId)
	}

	clear(){
		if(!Object.keys(this.#dieCache).length && !this.#sleeperCount) {
			return
		}

		this.#dieRollTimer.forEach(timer=>clearTimeout(timer))

		this.#dieCache = {}
		this.#count = 0
		this.#sleeperCount = 0
	}

	#handleAsleep(die: NonDie){
		// turn 0's on a d10 into a 10
		if(die.config.sides === 10 && die.value === 0) {
			die.value = 10
		}
		this.onRollResult({
			rollId: die.config.rollId,
			value: die.value,
		})
		this.#sleeperCount++
	}
}

export default WorldNone

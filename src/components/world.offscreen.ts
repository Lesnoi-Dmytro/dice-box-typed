import worldWorker from './offscreenCanvas.worker?worker&inline'
import type { DiceBoxConfig, DiceBoxTheme } from '../types'
import type { DiceWorld, DieData, OffscreenCommand, OffscreenEvent, RollResult, WorldDie, WorldOptions } from './world.types'

export interface WorldOffscreenOptions extends WorldOptions {
	canvas: HTMLCanvasElement
}

const noop = () => {}

// forwards all calls to WorldOnscreen running in the offscreen canvas worker
class WorldOffScreen implements DiceWorld {
	pendingThemePromises: Record<string, (id: string) => void> = {}
	#offscreenWorker: Worker
	onRollResult: (result: RollResult) => void = noop
	onRollComplete: () => void = noop
	onDieRemoved: (rollId: number | string) => void = noop

	constructor({ canvas, options, onInitComplete }: WorldOffscreenOptions){
		const offscreenCanvas = canvas.transferControlToOffscreen()

		this.#offscreenWorker = new worldWorker()
		this.#offscreenWorker.onmessage = (e: MessageEvent<OffscreenEvent>) => {
			switch( e.data.action ) {
				case "init-complete":
					onInitComplete()
					break;
				case "connect-complete":
					break;
				case "theme-loaded":
					if(e.data.id){
						this.pendingThemePromises[e.data.id](e.data.id)
					}
					break;
				case 'roll-result':
					this.onRollResult(e.data.die)
					break;
				case 'roll-complete':
					this.onRollComplete()
					break;
				case 'die-removed':
					this.onDieRemoved(e.data.rollId)
					break;
			}
		}

		this.#postToWorker({
			action: "init",
			canvas: offscreenCanvas,
			width: canvas.clientWidth,
			height: canvas.clientHeight,
			options,
		}, [offscreenCanvas])
	}

	#postToWorker(message: OffscreenCommand, transfer: Transferable[] = []) {
		this.#offscreenWorker.postMessage(message, transfer)
	}

	connect(port: MessagePort){
		this.#postToWorker({
			action : "connect",
			port
		},[ port ])
	}

	updateConfig(options: DiceBoxConfig){
		this.#postToWorker({action: "updateConfig", options});
	}

	resize(options: { width: number, height: number }){
		this.#postToWorker({action: "resize", options});
	}

	async loadTheme(options: DiceBoxTheme) {
		// prevent multiple requests of the same theme
		return new Promise<unknown>((resolve) => {
			if(Object.keys(this.pendingThemePromises).includes(options.theme)) {
				return resolve(undefined)
			}

			this.pendingThemePromises[options.theme] = resolve
			this.#postToWorker({action: "loadTheme", options})
		})
	}

	clear(){
		this.#postToWorker({action: "clearDice"})
	}

	add(options: WorldDie){
		this.#postToWorker({action: "addDie", options})
	}

	addNonDie(options: DieData){
		this.#postToWorker({action: "addNonDie", options})
	}

	remove(options: { id: number, rollId: number | string }){
		this.#postToWorker({action: "removeDie", options})
	}
}

export default WorldOffScreen

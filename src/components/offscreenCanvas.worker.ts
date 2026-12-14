import WorldOnscreen from './world.onscreen'
import type { OffscreenCommand, OffscreenEvent } from './world.types'

let world: WorldOnscreen | undefined

const post = (message: OffscreenEvent) => self.postMessage(message)

// these are messages sent to this worker from WorldOffscreen
self.onmessage = async (e: MessageEvent<OffscreenCommand>) => {
	const data = e.data
	if (data.action === "init") {
		world = new WorldOnscreen({
			...data,
			onInitComplete: () => post({action: "init-complete"}),
			onThemeLoaded: ({id}) => post({action: "theme-loaded", id}),
			onRollResult: (die) => post({action: "roll-result", die}),
			onRollComplete: () => post({action: "roll-complete"}),
			onDieRemoved: (rollId) => post({action: "die-removed", rollId}),
		})
		return
	}
	if (!world) {
		console.error(`offscreen worker received '${data.action}' before 'init'`)
		return
	}

	switch( data.action ) {
		case "addDie":
			world.add(data.options)
			break
		case "addNonDie":
			world.addNonDie(data.options)
			break
		case "loadTheme":
			await world.loadTheme(data.options).catch(error => console.error(error))
			break
		case "clearDice":
			world.clear()
			break
		case "removeDie":
			world.remove(data.options)
			break
		case "resize":
			world.resize(data.options)
			break
		case "updateConfig":
			world.updateConfig(data.options)
			break
		case "connect": // the port connects this worker to the physics worker
			world.connect(data.port)
			post({action: "connect-complete"})
			break
		default:
			console.error("action not found in offscreen worker")
	}
}

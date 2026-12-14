import { Color3 } from '@babylonjs/core/Maths/math.color'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { ShadowOnlyMaterial } from '@babylonjs/materials/shadowOnly/shadowOnlyMaterial'
import type { Material } from '@babylonjs/core/Materials/material'
import type { Scene } from '@babylonjs/core/scene'

interface ContainerOptions {
	aspect: number
	enableDebugging: boolean
	enableShadows: boolean
	scene: Scene
}

const defaultOptions = {
	aspect: 300 / 150,
	enableDebugging: false,
	enableShadows: true,
}

class Container{
	size = 9.5
	config: ContainerOptions
	box?: TransformNode

	constructor(options: Partial<ContainerOptions> & { scene: Scene }){
		this.config = {...defaultOptions, ...options}
		this.create()
	}

	create(options?: Partial<ContainerOptions>){
		// remove any previously existing boxes
		this.destroy()
		// extend config with options on create
		Object.assign(this.config,options)
		const { aspect, enableDebugging, enableShadows, scene } = this.config
		const wallHeight = 30

		this.box = new TransformNode("diceBox", scene);
		let boxMaterial: Material

		if(enableDebugging) {
			const debugMaterial = new StandardMaterial("diceBox_material", scene)
			debugMaterial.alpha = .7
			debugMaterial.diffuseColor = new Color3(1, 1, 0);
			boxMaterial = debugMaterial
		} else {
			boxMaterial = new ShadowOnlyMaterial('shadowOnly', scene)
			boxMaterial.alpha = enableShadows? 1 : 0
		}

		// Bottom of the Box
		const ground = CreateBox("ground",{
			width: this.size * 2,
			height: 1,
			depth: this.size * 2
		}, scene)
		ground.scaling = new Vector3(aspect, 1, 1)
		ground.material = boxMaterial
		ground.receiveShadows = true
		ground.setParent(this.box)

		if(enableDebugging) {
			// North Wall
			const wallTop = CreateBox("wallTop",{
				width: this.size,
				height: wallHeight,
				depth: 1
			}, scene)
			wallTop.position.y = wallHeight / 2
			wallTop.position.z = this.size / -2
			wallTop.scaling = new Vector3(aspect, 1, 1)
			wallTop.material = boxMaterial
			wallTop.setParent(this.box)

			// Right Wall
			const wallRight = CreateBox("wallRight",{
				width: 1,
				height: wallHeight,
				depth: this.size
			}, scene)
			wallRight.position.x = this.size * aspect / 2
			wallRight.position.y = wallHeight / 2
			wallRight.material = boxMaterial
			wallRight.setParent(this.box)

			// South Wall
			const wallBottom = CreateBox("wallBottom",{
				width: this.size,
				height: wallHeight,
				depth: 1
			}, scene)
			wallBottom.position.y = wallHeight / 2
			wallBottom.position.z = this.size / 2
			wallBottom.scaling = new Vector3(aspect, 1, 1)
			wallBottom.material = boxMaterial
			wallBottom.setParent(this.box)

			// Left Wall
			const wallLeft = CreateBox("wallLeft",{
				width: 1,
				height: wallHeight,
				depth: this.size
			}, scene)
			wallLeft.position.x = this.size * aspect / -2
			wallLeft.position.y = wallHeight / 2
			wallLeft.material = boxMaterial
			wallLeft.setParent(this.box)
		}
	}

	destroy(){
		this.box?.dispose()
	}
}

export default Container

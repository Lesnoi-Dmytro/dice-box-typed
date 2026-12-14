import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent'

interface LightOptions {
  enableShadows: boolean
  shadowTransparency: number
  intensity: number
  scene: Scene
}

export interface Lights {
  directional: DirectionalLight
  hemispheric: HemisphericLight
  shadowGenerator?: ShadowGenerator
}

function createLights({ enableShadows, shadowTransparency, intensity, scene }: LightOptions): Lights {
  const d_light = new DirectionalLight("DirectionalLight", new Vector3(-0.3, -1, 0.4), scene)
  d_light.position = new Vector3(-50,65,-50)
  d_light.intensity = .65 * intensity

  const h_light = new HemisphericLight("HemisphericLight", new Vector3(1, 1, 0), scene)
  h_light.intensity = .4 * intensity

  let shadowGenerator: ShadowGenerator | undefined
  if(enableShadows){
    d_light.shadowMinZ = 1
    d_light.shadowMaxZ = 70
    shadowGenerator = new ShadowGenerator(2048, d_light);
    shadowGenerator.useCloseExponentialShadowMap = true; // best
    shadowGenerator.darkness = shadowTransparency
  }

  return { directional: d_light, hemispheric: h_light, shadowGenerator }
}

export { createLights }

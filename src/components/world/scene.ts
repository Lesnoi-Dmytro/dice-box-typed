import { Color4 } from '@babylonjs/core/Maths/math.color'
import { Scene } from '@babylonjs/core/scene'
import { SceneOptimizer, SceneOptimizerOptions } from '@babylonjs/core/Misc/sceneOptimizer'
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine'

// maps the collider face hit by a ray to the value shown on the die, per die type
export type ColliderFaceMap = Record<string, Record<string, number>>

export interface ThemeMeshData {
  colliderFaceMap: ColliderFaceMap
  d4FaceDown: boolean
}

declare module '@babylonjs/core/scene' {
  interface Scene {
    // keyed by theme meshName
    themeData: Record<string, ThemeMeshData>
  }
}

function createScene({ engine }: { engine: AbstractEngine }) {
  const scene = new Scene(engine)

  scene.clearColor = new Color4(0,0,0,0);

  scene.pointerMovePredicate = () => false;
  scene.pointerDownPredicate = () => false;
  scene.pointerUpPredicate = () => false;
  scene.clearCachedVertexData();
  scene.themeData = {}

  const optimizationSettings = SceneOptimizerOptions.LowDegradationAllowed()
  optimizationSettings.optimizations = optimizationSettings.optimizations.splice(1)
  optimizationSettings.targetFrameRate = 60

  SceneOptimizer.OptimizeAsync(scene,optimizationSettings)

  return scene
}

export { createScene }

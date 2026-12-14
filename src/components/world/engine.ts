// Use the side-effect free Engine and register only the engine extensions the dice box needs.
// The default '@babylonjs/core/Engines/engine' entry registers every extension, including all built-in
// texture loaders (DDS, KTX/KTX2, Basis, ENV, HDR, TGA, EXR, IES), which PNG/JPG themes never use.
import { Engine } from '@babylonjs/core/Engines/engine.pure'
import '@babylonjs/core/Engines/Extensions/engine.alpha'
import '@babylonjs/core/Engines/Extensions/engine.dynamicBuffer' // per-instance theme colors
import '@babylonjs/core/Engines/Extensions/engine.rawTexture' // engine.emptyTexture
import '@babylonjs/core/Engines/Extensions/engine.renderTarget' // shadow map
import '@babylonjs/core/Engines/Extensions/engine.renderTargetTexture' // shadow map
import '@babylonjs/core/Engines/Extensions/engine.uniformBuffer'
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.dom'
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.loadFile'
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.renderPass'
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.states'
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.stencil'
import '@babylonjs/core/Engines/AbstractEngine/abstractEngine.texture'
import '@babylonjs/core/Engines/thinEngine.lazyClear' // used when binding the shadow map render target
import '@babylonjs/core/Engines/thinEngine.scissor'

function createEngine(canvas: HTMLCanvasElement | OffscreenCanvas) {
  return new Engine(canvas, true, {
    preserveDrawingBuffer: true,
    stencil: true,
  })
}

export { createEngine }

import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { CustomMaterial } from '@babylonjs/materials/custom/customMaterial';
import { SerializationHelper } from '@babylonjs/core/Misc/decorators.serialization'
import type { Scene } from '@babylonjs/core/scene'
import type { ThemeMaterial } from '../types'

// CustomMaterial doesn't override clone(), so StandardMaterial.clone() would return a plain StandardMaterial
// without the custom shader code. This mirrors StandardMaterial.clone() but keeps the CustomMaterial type.
class DiceMaterial extends CustomMaterial {
  override clone(name: string, cloneTexturesOnlyOnce = true, rootUrl = ''): DiceMaterial {
    const result = SerializationHelper.Clone(() => new DiceMaterial(name, this.getScene()), this, { cloneTexturesOnlyOnce })

    result.name = name
    result.id = name
    this.stencil.copyTo(result.stencil)
    this._clonePlugins(result, rootUrl)

    // the custom shader parts and attributes are not serializable properties, so copy them over
    Object.assign(result.CustomParts, this.CustomParts)
    if (this._customAttributes) {
      result._customAttributes = [...this._customAttributes]
    }

    return result
  }
}

interface ThemeFiles {
  theme: string
  basePath: string
}

class ThemeLoader {
  scene: Scene

  constructor(options: { scene: Scene }) {
    this.scene = options.scene
  }

  async loadStandardMaterial(options: ThemeFiles, matParams: ThemeMaterial) {
    //TODO: apply more matParams
    const diceMaterial = new StandardMaterial(options.theme, this.scene);

    if(matParams.diffuseTexture){
      const file = typeof matParams.diffuseTexture === 'string' ? matParams.diffuseTexture : matParams.diffuseTexture.light
      diceMaterial.diffuseTexture = await this.getTexture(file, options, matParams.diffuseLevel)
    }
    if(matParams.bumpTexture){
      diceMaterial.bumpTexture = await this.getTexture(matParams.bumpTexture, options, matParams.bumpLevel)
    }
    if(matParams.specularTexture){
      diceMaterial.specularTexture = await this.getTexture(matParams.specularTexture, options)
    }

    diceMaterial.allowShaderHotSwapping = false
  }

  // this will create two materials - one with light text and one with dark text, the underlying color can be changed by color instance buffers
  async loadColorMaterial(options: ThemeFiles, matParams: ThemeMaterial) {
    const { theme } = options
    const diffuseTexture = typeof matParams.diffuseTexture === 'object' ? matParams.diffuseTexture : undefined
    // create the custom color material with white/light numbers
    const diceMatLight = new DiceMaterial(theme+'_light',this.scene)
    if(diffuseTexture?.light){
      diceMatLight.diffuseTexture = await this.getTexture(diffuseTexture.light, options, matParams.diffuseLevel)
    }
    if(matParams.bumpTexture){
      diceMatLight.bumpTexture = await this.getTexture(matParams.bumpTexture, options, matParams.bumpLevel)
    }
    if(matParams.specularTexture){
      diceMatLight.specularTexture = await this.getTexture(matParams.specularTexture, options)
    }

    diceMatLight.allowShaderHotSwapping = false

    // the magic that allows for the material color to be changed on instances
    diceMatLight.Vertex_Definitions(`
      attribute vec3 customColor;
      varying vec3 vColor;
    `)
    .Vertex_MainEnd(`
      vColor = customColor;
    `)
    .Fragment_Definitions(`
      varying vec3 vColor;
    `)
    .Fragment_Custom_Diffuse(`
      baseColor.rgb = mix(vColor.rgb, baseColor.rgb, baseColor.a);
    `)

    diceMatLight.AddAttribute('customColor')

    // create the custom color material with black/dark numbers
    const diceMatDark = diceMatLight.clone(theme+'_dark')
    if(diffuseTexture?.dark){
      diceMatDark.diffuseTexture = await this.getTexture(diffuseTexture.dark, options, matParams.diffuseLevel)
    }
  }

  // specularPower from the theme config is not applied: it used to be set on the specular texture,
  // which has no effect, and applying it to the material changes how existing themes look
  async getTexture(file: string, { basePath, theme }: ThemeFiles, level?: number) {
    const texture = await this.importTextureAsync(`${basePath}/${file}`, theme)
    if(texture && level) {
      texture.level = level
    }
    return texture ?? null
  }

  async importTextureAsync(url: string, theme: string) {
    return new Promise<Texture>((resolve, reject) => {
      const [, path, fileName] = url.match(/^(.*\/)(.*)$/) ?? ['', '', url]
      const texture: Texture = new Texture(
        url,
        this.scene,
        undefined, // noMipmapOrOptions
        true, // invertY
        undefined, // samplingMode
        () => resolve(texture),
        () => reject(`Unable to load texture '${fileName}' for theme: '${theme}'. Check that your assetPath is configured correctly and that the files exist at path: '${path}'`)
      )
    }).catch(error => console.error(error))
  }

  async load({ material, ...options }: ThemeFiles & { material?: ThemeMaterial }){
    if(material?.type === "color") {
      await this.loadColorMaterial(options, material)
    }
    else if (material?.type === "standard") {
      await this.loadStandardMaterial(options, material)
    }
    //TODO: more material options
    else {
      console.error(`Material type: ${material?.type} not supported`)
    }
  }
}

export default ThemeLoader

import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { CustomMaterial } from '@babylonjs/materials/custom/customMaterial';
import { SerializationHelper } from '@babylonjs/core/Misc/decorators.serialization'
import { deepCopy } from '../helpers'

// this is a monkey patch for cloning CustomMaterial in BabylonJS
// CustomMaterial doesn't override clone(), so StandardMaterial.clone() would return a plain StandardMaterial
// without the custom shader code. This mirrors StandardMaterial.clone() but keeps the CustomMaterial type.
CustomMaterial.prototype.clone = function (name, cloneTexturesOnlyOnce = true, rootUrl = '') {
  const result = SerializationHelper.Clone(() => new CustomMaterial(name, this.getScene()), this, { cloneTexturesOnlyOnce })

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

class ThemeLoader {
  loadedThemes = {}
  themeData = {}
  constructor(options) {
    this.scene = options.scene
  }

  async loadStandardMaterial(options) {
    const {theme, material: matParams} = options
    //TODO: apply more matParams
    const diceMaterial = new StandardMaterial(theme, this.scene);

    // TODO: make these methods reusable getDiffuseTexture(matParams, material)
    if(matParams.diffuseTexture){
      diceMaterial.diffuseTexture = await this.getTexture('diffuse', options)
    }
    if(matParams.bumpTexture){
      diceMaterial.bumpTexture = await this.getTexture('bump', options)
    }
    if(matParams.specularTexture){
      diceMaterial.specularTexture = await this.getTexture('specular', options)
    }

    diceMaterial.allowShaderHotSwapping = false

    // other fun params for the future
    // diceMaterial.useAlphaFromDiffuseTexture
    // diceMaterial.useEmissiveAsIllumination
    // diceMaterial.opacityTexture
    // diceMaterial.emissiveTexture
    // diceMaterial.ambientTexture
    // diceMaterial.reflectionTexture
    // diceMaterial.refractionTexture
    // diceMaterial.lightmapTexture

  }

  // this will create two materials - one with light text and one with dark text, the underlying color can be changed by color instance buffers
  async loadColorMaterial(options) {
    const {theme, material: matParams} = options
    // create the custom color material with white/light numbers
    const diceMatLight = new CustomMaterial(theme+'_light',this.scene)
    // Other fun params for the future
    // diceMatLight.useEmissiveAsIllumination = true
    // diceMatLight.useAlphaFromDiffuseTexture = true
    // diceMatLight.ambientColor = Color3.White()
    // diceMatLight.ambientTexture = diceTexture
    // diceMatLight.emissiveTexture = diceTexture
    // diceMatLight.opacityTexture = diceTexture
    const opts = deepCopy(options)
    if(matParams.diffuseTexture && matParams.diffuseTexture.light){
      opts.material.diffuseTexture = options.material.diffuseTexture.light
      diceMatLight.diffuseTexture = await this.getTexture('diffuse', opts)
    }
    if(matParams.bumpTexture){
      diceMatLight.bumpTexture = await this.getTexture('bump', options)
    }
    if(matParams.specularTexture){
      diceMatLight.specularTexture = await this.getTexture('specular', options)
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
    if(matParams.diffuseTexture && matParams.diffuseTexture.dark){
      opts.material.diffuseTexture = options.material.diffuseTexture.dark
      diceMatDark.diffuseTexture = await this.getTexture('diffuse', opts)
    }
  }

  async getTexture(type, options){
    const {basePath, material: matParams, theme} = options
    let texture
    const level = type + 'Level'
    const textureKey = type + 'Texture'
    // const power = type + 'Power'
    try {        
      switch (type) {
        case "diffuse":
          texture = await this.importTextureAsync(`${basePath}/${matParams[textureKey]}`, theme)
          if(matParams[level]) {
            texture.level = matParams[level]
          }
          break;
        case "bump":
          texture = await this.importTextureAsync(`${basePath}/${matParams[textureKey]}`, theme)
          if(matParams[level]) {
            texture.level = matParams[level]
          }
          break;
        case "specular":    
            texture = await this.importTextureAsync(`${basePath}/${matParams[textureKey]}`, theme)
            if(matParams.specularPower){
              texture.specularPower = matParams.specularPower
            }
          break;
      
        default:
          throw new Error(`Texture type: ${type} is not supported`)
      }
    } catch (error) {
      console.error(error)
    }
    return texture
  }

  async importTextureAsync(url,theme) {
    return new Promise((resolve, reject) => {
      let fileName = url.match(/^(.*\/)(.*)$/)
      let texture = new Texture(
          url, // url: Nullable<string>
          this.scene, // sceneOrEngine: Nullable<Scene | ThinEngine>
          undefined, // noMipmapOrOptions?: boolean | ITextureCreationOptions
          true, // invertY?: boolean
          undefined, // samplingMode?: number
          () => resolve(texture), // onLoad?: Nullable<() => void>
          () => reject(`Unable to load texture '${fileName[2]}' for theme: '${theme}'. Check that your assetPath is configured correctly and that the files exist at path: '${fileName[1]}'`) // onError?: Nullable<(message?: string
        )
    }).catch(error => console.error(error))
  }

  async load(options){
    const { material } = options

    if(material.type === "color") {
      await this.loadColorMaterial(options)
    } 
    else if (material.type === "standard") {
      await this.loadStandardMaterial(options)
    } 
    //TODO: more material options
    // else if (material.type === "semiTransparent") {
    //   await this.loadSemiTransparentMaterial(options)
    // }
    else {
      console.error(`Material type: ${material.type} not supported`)
    }
  }
}


export default ThemeLoader

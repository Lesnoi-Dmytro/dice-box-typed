import { Ray } from "@babylonjs/core/Culling/ray";
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import '@babylonjs/core/Meshes/instancedMesh';
import type { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { importMeshes } from '../helpers/babylonFileLoader';
import { deepCopy } from '../helpers';
import type { DieType } from '../types';
import type { MeshData, WorldDie } from './world.types';
import type { Lights } from './world/lights';
import type { ColliderFaceMap } from './world/scene';

export interface DiceOptions extends WorldDie {
  scale: number
  lights: Lights
}

interface ModelFile {
  meshes: MeshData[]
  colliderFaceMap?: ColliderFaceMap
}

export interface DieMetadata {
  baseScale: Vector3
}

function getMesh(scene: Scene, name: string) {
  const mesh = scene.getMeshByName(name) as Mesh | null
  if (!mesh) {
    throw new Error(`Mesh '${name}' not found`)
  }
  return mesh
}

// TODO: this would probably be better as a factory pattern
class Dice {
  value = 0
  asleep = false
  config: DiceOptions
  id: number
  sides: number | DieType
  dieType: DieType
  scene: Scene
  mesh!: InstancedMesh
  // a d100 is rolled as a d100 + d10 pair
  d10Instance?: Dice
  dieParent?: Dice
  // the d100's own value, before the d10 was added
  rawValue?: number

  constructor(options: DiceOptions, scene: Scene) {
    this.config = options
    this.id = options.id
    this.sides = options.sides
    this.dieType = options.dieType
    this.scene = scene
    this.createInstance()
  }

  createInstance() {
    // piece together the name of the die we want to instance
    const targetDieName = `${this.config.meshName}_${this.dieType}_${this.config.theme}${this.config.colorSuffix}`
    // create a new unique name for this instance
    const instanceName = `${targetDieName}-instance-${this.id}`

    const targetDie = getMesh(this.scene, targetDieName)
    const dieInstance = targetDie.createInstance(instanceName)

    if(this.config.colorSuffix.length > 0){
      dieInstance.instancedBuffers.customColor = Color3.FromHexString(this.config.themeColor)
    }

    dieInstance.metadata = targetDie.metadata

    // start the instance under the floor, out of camera view
    dieInstance.position.y = -100
    dieInstance.scaling = new Vector3(
      dieInstance.scaling.x * this.config.scale,
      dieInstance.scaling.y * this.config.scale,
      dieInstance.scaling.z * this.config.scale
    )

    this.config.lights.shadowGenerator?.addShadowCaster(dieInstance)

    this.mesh = dieInstance
  }

  // creates the mesh for this die type, theme and color, which dice are then instanced from
  // TODO: add themeOptions for colored materials, must ensure theme and themeOptions are unique somehow
  static loadDie({ dieType, theme, meshName, colorSuffix }: WorldDie, scene: Scene) {
    const dieMeshName = meshName + '_' + dieType
    const dieMaterialName = dieMeshName + '_' + theme + colorSuffix
    const die = (scene.getMeshByName(dieMaterialName) as Mesh | null) ?? getMesh(scene, dieMeshName).clone(dieMaterialName)

    if(!die.material) {
      die.material = scene.getMaterialByName(theme + colorSuffix)
      if(colorSuffix.length > 0){
        die.registerInstancedBuffer("customColor", 3)
      }
    }
  }

  // load all the dice models and return the colliders for the physics worker
  static async loadModels({ meshFilePath, meshName, d4FaceDown = true }: { meshFilePath: string, meshName: string, d4FaceDown?: boolean }, scene: Scene) {
    let has_d100 = false
    let has_d10 = false

    //TODO: cache model files so it won't have to be fetched by other themes using the same models
    // using fetch to get modelData so we can pull out data unrelated to mesh importing
    const modelData: ModelFile | void = await fetch(`${meshFilePath}`).then(resp => {
      if(resp.ok) {
        const contentType = resp.headers.get("content-type")
        if (contentType && contentType.indexOf("application/json") !== -1) {
          return resp.json()
        }
        else if (resp.type && resp.type === 'basic') {
          return resp.json()
        }
        else {
          throw new Error(`Incorrect contentType: ${contentType}. Expected "application/json" or "basic"`)
        }
      } else {
        throw new Error(`Unable to load 3D mesh file: '${meshFilePath}'. Request rejected with status ${resp.status}: ${resp.statusText}`)
      }
    }).catch(error => console.error(error))

    if(!modelData){
      return
    }

    try {
      const meshes = importMeshes(modelData, scene)
      meshes.forEach(model => {
        if(model.name === "__root__") {
          model.dispose()
        }
        // shrink the colliders
        if( model.name.includes("collider")) {
          model.scaling = new Vector3(
            model.scaling.x * .9,
            model.scaling.y * .9,
            model.scaling.z * .9
          )
        }
        // check if d100 is available as a mesh - otherwise we'll clone a d10
        if (!has_d100) {
          has_d100 = model.name === "d100"
        }
        if (!has_d10) {
          has_d10 = model.name === "d10"
        }
        model.setEnabled(false)
        model.freezeNormals()
        model.freezeWorldMatrix()
        model.isPickable = false
        model.doNotSyncBoundingInfo = true
        // prefix all the meshes names from this file with the file name so we can find them later e.g.: 'default-dice_d10' and 'default-dice_d10_collider'
        model.name = meshName + '_' + model.name
        const metadata: DieMetadata = {
          baseScale: model.scaling
        }
        model.metadata = metadata
      })
      if(!has_d100 && has_d10) {
        getMesh(scene, meshName + '_d10').clone(meshName + '_d100')
        getMesh(scene, meshName + '_d10_collider').clone(meshName + '_d100_collider')
        if(modelData.colliderFaceMap) {
          const d100FaceMap = modelData.colliderFaceMap['d100'] = deepCopy(modelData.colliderFaceMap['d10'])
          Object.values(d100FaceMap).forEach((val,i) => {
            d100FaceMap[i] = val * (val === 10 ? 0 : 10)
          })
        }
      }
      // save colliderFaceMap to scene - couldn't find a better place to stash this
      if(!modelData.colliderFaceMap){
        throw new Error(`'colliderFaceMap' data not found in ${meshFilePath}. Without the colliderFaceMap data dice values can not be resolved.`)
      }
      scene.themeData[meshName] = {
        colliderFaceMap: modelData.colliderFaceMap,
        d4FaceDown
      }
    } catch (error) {
      console.error(error)
    }
    // TODO: return any physics settings as well
    return modelData.meshes.filter(model => model.name.includes("collider"))
  }

  static ray = new Ray(Vector3.Zero(), Vector3.Zero(), 1)
  static vector3 = Vector3.Zero()

  static setVector3(x: number, y: number, z: number) {
    return Dice.vector3.set(x,y,z)
  }

  // casts a ray through the die's collider to find the face pointing up (down for d4s with numbers at the bottom)
  static async getRollResult(die: Dice, scene: Scene) {
    try {
      const meshName = die.config.meshName
      const { colliderFaceMap, d4FaceDown } = scene.themeData[meshName]
      const faceValues = colliderFaceMap[die.dieType]

      if(!faceValues){
        throw new Error(`No colliderFaceMap data for ${die.dieType}`)
      }

      const dieHitbox = getMesh(scene, `${meshName}_${die.dieType}_collider`).createInstance(`${meshName}_${die.dieType}-hitbox-${die.id}`)
      dieHitbox.isPickable = true
      dieHitbox.isVisible = true
      dieHitbox.setEnabled(true)
      dieHitbox.position = die.mesh.position
      dieHitbox.rotationQuaternion = die.mesh.rotationQuaternion

      let vector = Dice.setVector3(0, 1, 0)
      if(die.dieType === 'd4' && d4FaceDown) {
        vector = Dice.setVector3(0, -1, 0)
      }

      Dice.ray.direction = vector
      Dice.ray.origin = die.mesh.position

      const picked = scene.pickWithRay(Dice.ray)

      dieHitbox.dispose()

      const value = picked ? faceValues[picked.faceId] : undefined
      if(value === undefined){
        // log error, but allow result processing to continue
        console.error(`colliderFaceMap Error: No value found for ${die.dieType} mesh face ${picked?.faceId}`)
      }
      die.value = value ?? 0
    } catch(error) {
      console.error("Error getting roll result:", error)
    }
    return die.value
  }
}

export default Dice

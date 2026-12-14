import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";

export interface ParsedMeshFile {
    meshes?: { physicsImpostor?: unknown }[];
}

/**
 * Pared down version of Babylon's .babylon file loader (@babylonjs/core/Loading/Plugins/babylonFileLoader)
 * that only creates the meshes this module needs from an already parsed .babylon (JSON) mesh file.
 * Calling Mesh.Parse directly avoids bundling the SceneLoader and makes the import synchronous.
 * Physics impostors are ignored because physics are simulated in the physics worker.
 */
export function importMeshes(parsedData: ParsedMeshFile, scene: Scene, rootUrl = ""): Mesh[] {
    const meshes = (parsedData.meshes ?? []).map(({ physicsImpostor, ...parsedMesh }) => Mesh.Parse(parsedMesh, scene, rootUrl));

    for (const mesh of meshes) {
        if (mesh._waitingParentId) {
            mesh.parent = scene.getLastEntryById(mesh._waitingParentId);
            mesh._waitingParentId = null;
        }
    }
    for (const mesh of meshes) {
        mesh.computeWorldMatrix(true);
    }

    return meshes;
}

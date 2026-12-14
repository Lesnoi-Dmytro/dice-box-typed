import { Mesh } from "@babylonjs/core/Meshes/mesh";

/**
 * Pared down version of Babylon's .babylon file loader (@babylonjs/core/Loading/Plugins/babylonFileLoader)
 * that only creates the meshes this module needs from an already parsed .babylon (JSON) mesh file.
 * Calling Mesh.Parse directly avoids bundling the SceneLoader and makes the import synchronous.
 * Physics impostors are ignored because physics are simulated in the physics worker.
 * @param {object} parsedData - the parsed contents of a .babylon mesh file
 * @param {import("@babylonjs/core/scene").Scene} scene - the scene to add the meshes to
 * @param {string} [rootUrl] - root URL for delay loaded geometry
 * @returns {Mesh[]} the created meshes
 */
export function importMeshes(parsedData, scene, rootUrl = "") {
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

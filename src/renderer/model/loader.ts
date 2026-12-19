import {
    Axis,
    Color4,
    type Material,
    type Mesh,
    MeshBuilder,
    MultiMaterial,
    type Scene,
    Space,
    StandardMaterial,
    SubMesh,
    Texture,
    Vector3,
    Vector4
} from '@babylonjs/core';
import deepmerge from 'deepmerge';

import type { Block } from '@enginehub/schematicjs';

import type { ResourceLoader } from '../../resource/resourceLoader.ts';
import { TRANSPARENT_BLOCKS } from '../utils.ts';
import {
    AMBIENT_LIGHT,
    DEG2RAD,
    LAVA_COLOR,
    TINT_COLOR,
    WATER_COLOR
} from './constants.ts';
import { loadModel } from './parser.ts';
import type { BlockModelOption, ModelLoader, Vector } from './types.ts';
import { POSSIBLE_FACES } from './types.ts';
import {
    getBlockModelData,
    getModelOption,
    normalizeModelCoordinate,
    resolveTexture,
    stripMinecraftNamespace
} from './utils.ts';

export function getModelLoader(resourceLoader: ResourceLoader): ModelLoader {
    const materialCache = new Map<string, Material>();
    const modelCache = new Map<string, Mesh[]>();

    const clearCache = () => {
        materialCache.clear();
        modelCache.clear();
    };

    async function getTextureMaterial(
        tex: string,
        scene: Scene,
        rotation?: number,
        transparent = false
    ): Promise<Material | undefined> {
        // Normalise values for better caching.
        if (rotation === 0) {
            rotation = undefined;
        }

        const cacheKey = `${tex}_rot=${rotation}`;

        // TODO - Determine if there's a better way to handle this other than manually caching.
        const cached = materialCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        tex = stripMinecraftNamespace(tex);
        const blob = await resourceLoader.getResourceBlob(
            `textures/${tex}.png`
        );
        if (blob === undefined) {
            console.log(tex);
            return undefined;
        }

        const texture = new Texture(
            blob,
            scene,
            false,
            true,
            Texture.NEAREST_NEAREST_MIPNEAREST
        );
        texture.hasAlpha = transparent;
        texture.isBlocking = false;

        if (rotation) {
            texture.wAng = rotation * DEG2RAD;
        }

        const mat = new StandardMaterial(cacheKey, scene);
        mat.diffuseTexture = texture;
        mat.useAlphaFromDiffuseTexture = transparent;
        mat.ambientColor = AMBIENT_LIGHT;
        mat.disableDepthWrite = transparent;

        materialCache.set(cacheKey, mat);
        return mat;
    }

    const getModel = async (
        data: BlockModelOption,
        block: Block,
        scene: Scene
    ) => {
        const cachedGroup = modelCache.get(data.name);
        if (cachedGroup) {
            const instanceNamePrefix = `${data.name}-`;
            return cachedGroup.map((mesh, i) =>
                mesh.createInstance(instanceNamePrefix + i)
            );
        }

        const group: Mesh[] = [];
        for (
            let modelIndex = 0;
            modelIndex < data.holders.length;
            modelIndex++
        ) {
            const modelHolder = data.holders[modelIndex];
            const model = await loadModel(modelHolder.model, resourceLoader);

            if (block.type === 'water' || block.type === 'lava') {
                // These blocks are not rendered via models, so handle specially.
                if (!model.textures?.particle) {
                    throw new Error(
                        `Missing particle texture in model ${modelHolder.model}`
                    );
                }
                model.textures['all'] = model.textures.particle;
                const temporaryModel = deepmerge(
                    await loadModel('block/cube_all', resourceLoader),
                    model
                );
                model.textures = temporaryModel.textures;
                model.elements = temporaryModel.elements;
            }

            if (model.elements) {
                for (const element of model.elements) {
                    if (
                        !element.faces ||
                        Object.keys(element.faces).length === 0
                    ) {
                        continue;
                    }

                    // Rewrite bottom to down for weird MC quirk.
                    if (element.faces['bottom']) {
                        element.faces['down'] = element.faces['bottom'];
                    }

                    // Normalize to/from to local coords.
                    element.from = element.from.map(
                        normalizeModelCoordinate
                    ) as Vector;
                    element.to = element.to.map(
                        normalizeModelCoordinate
                    ) as Vector;
                    if (element.rotation) {
                        element.rotation.origin = element.rotation.origin.map(
                            normalizeModelCoordinate
                        ) as Vector;
                    }

                    const elementSize = [
                        element.to[0] - element.from[0],
                        element.to[1] - element.from[1],
                        element.to[2] - element.from[2]
                    ];

                    const colours: Color4[] = [];
                    const uvs: Vector4[] = [];
                    let hasColor = false;
                    const subMaterials: (Material | undefined)[] = [];

                    for (const face of POSSIBLE_FACES) {
                        const faceData = element.faces[face];
                        if (!faceData) {
                            subMaterials.push(undefined);
                            colours.push(new Color4(1, 1, 1, 1));
                            uvs.push(new Vector4(0, 0, 1, 1));
                            continue;
                        }
                        const tex = resolveTexture(
                            faceData.texture,
                            model,
                            modelHolder.model
                        );

                        subMaterials.push(
                            await getTextureMaterial(
                                tex,
                                scene,
                                faceData.rotation,
                                TRANSPARENT_BLOCKS.has(block.type) ||
                                    faceData.texture.includes('overlay')
                            )
                        );

                        let color: Color4;
                        if (faceData.tintindex !== undefined) {
                            color = TINT_COLOR;
                            hasColor = true;
                        } else if (tex.startsWith('block/water_')) {
                            color = WATER_COLOR;
                            hasColor = true;
                        } else if (tex.startsWith('block/lava_')) {
                            color = LAVA_COLOR;
                            hasColor = true;
                        } else {
                            color = new Color4(1, 1, 1, 1);
                        }
                        colours.push(color);

                        if (!faceData.uv) {
                            faceData.uv = [0, 0, 16, 16];
                        }
                        faceData.uv = faceData.uv.map(u => u / 16) as [
                            number,
                            number,
                            number,
                            number
                        ];
                        uvs.push(new Vector4(...faceData.uv));
                    }

                    const box = MeshBuilder.CreateBox(
                        `${data.name}-${modelIndex}`,
                        {
                            width: elementSize[0] || 0.001,
                            height: elementSize[1] || 0.001,
                            depth: elementSize[2] || 0.001,
                            wrap: true,
                            faceColors: hasColor ? colours : undefined,
                            updatable: false,
                            faceUV: uvs
                        },
                        scene
                    );
                    box.doNotSyncBoundingInfo = true;

                    const subMeshes = [];
                    const verticesCount = box.getTotalVertices();
                    for (let i = 0; i < POSSIBLE_FACES.length; i++) {
                        if (!subMaterials[i]) {
                            continue;
                        }
                        // Only create the submesh if it has a material.
                        const subMesh = new SubMesh(
                            subMeshes.length,
                            i,
                            verticesCount,
                            i * 6,
                            6,
                            box,
                            undefined,
                            true,
                            false
                        );
                        subMeshes.push(subMesh);
                    }
                    box.subMeshes = subMeshes;
                    // Remove the undefined ones.
                    const materials = subMaterials.filter(
                        mat => mat !== undefined
                    );

                    // If we're a list of the same material, just use that.
                    if (materials.length > 1) {
                        const testMaterial = materials[0];
                        let allMatch = true;
                        for (let i = 1; i < materials.length; i++) {
                            if (materials[i] !== testMaterial) {
                                allMatch = false;
                                break;
                            }
                        }
                        if (allMatch) {
                            materials.splice(1);
                        }
                    }

                    let material: Material;
                    if (materials.length > 1) {
                        const multiMaterial = new MultiMaterial(
                            `${data.name}-${modelIndex}`,
                            scene
                        );
                        multiMaterial.subMaterials = materials;
                        material = multiMaterial;
                    } else if (materials.length === 1) {
                        material = materials[0];
                    } else {
                        continue;
                    }

                    box.material = material;

                    if (element.rotation) {
                        box.setPivotPoint(
                            new Vector3(
                                element.rotation.origin[0],
                                element.rotation.origin[1],
                                element.rotation.origin[2]
                            ),
                            Space.WORLD
                        );

                        switch (element.rotation.axis) {
                            case 'y':
                                box.rotate(
                                    Axis.Y,
                                    element.rotation.angle * -DEG2RAD,
                                    Space.WORLD
                                );
                                break;
                            case 'x':
                                box.rotate(
                                    Axis.X,
                                    element.rotation.angle * DEG2RAD,
                                    Space.WORLD
                                );
                                break;
                            case 'z':
                                box.rotate(
                                    Axis.Z,
                                    element.rotation.angle * DEG2RAD,
                                    Space.WORLD
                                );
                                break;
                        }

                        box.setPivotPoint(new Vector3(0, 0, 0));
                    }

                    if (modelHolder.x) {
                        box.rotate(
                            Axis.X,
                            -DEG2RAD * modelHolder.x,
                            Space.WORLD
                        );
                    }
                    if (modelHolder.y) {
                        box.rotate(
                            Axis.Y,
                            -DEG2RAD * modelHolder.y,
                            Space.WORLD
                        );
                    }

                    box.translate(Axis.X, element.from[0] + elementSize[0] / 2)
                        .translate(Axis.Y, element.from[1] + elementSize[1] / 2)
                        .translate(
                            Axis.Z,
                            element.from[2] + elementSize[2] / 2
                        );

                    group.push(box);
                }
            }
        }

        // We cannot merge these meshes as we lose independent face colours.
        for (const mesh of group) {
            mesh.setEnabled(false);
            mesh.isVisible = false;
        }
        modelCache.set(data.name, group);

        const instanceNamePrefix = `${data.name}-`;
        return group.map((mesh, i) =>
            mesh.createInstance(instanceNamePrefix + i)
        );
    };

    return {
        clearCache,
        getBlockModelData,
        getModelOption,
        getModel
    };
}

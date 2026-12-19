import {
    Axis,
    type AbstractMesh,
    type Color4,
    DynamicTexture,
    Material,
    type Mesh,
    MeshBuilder,
    MultiMaterial,
    type Scene,
    StandardMaterial,
    SubMesh,
    Texture,
    Vector3,
    Vector4
} from '@babylonjs/core';
import deepmerge from 'deepmerge';

import type { Block } from '@enginehub/schematicjs';

import type { ResourceLoader } from '../../resource/resourceLoader.ts';
import type { TextureFiltering } from '../types.ts';
import {
    AMBIENT_LIGHT,
    DEG2RAD,
    LAVA_COLOR,
    TINT_COLOR,
    WATER_COLOR,
    WHITE_COLOR
} from './constants.ts';
import { applyUvLock, getElementRescale, rotateCullFace } from './geometry.ts';
import { createModelOcclusionResolver } from './occlusion.ts';
import { loadModel } from './parser.ts';
import {
    getTextureAlphaMode,
    loadTextureImage,
    type TextureAlphaMode
} from './texture.ts';
import {
    drawTextureAnimationFrame,
    getAnimationAlphaMode,
    parseTextureAnimation,
    type TextureAnimation
} from './textureAnimation.ts';
import type {
    BiomeTintColors,
    BlockModelOption,
    ModelFace,
    ModelLoader,
    ResolvedTexture,
    Vector
} from './types.ts';
import { POSSIBLE_FACES } from './types.ts';
import {
    getBlockModelData,
    getDefaultModelFaceUV,
    getNamespacedResourcePath,
    getModelOption,
    normalizeResourceLocation,
    normalizeModelCoordinate,
    parseResourceLocation,
    resolveTexture
} from './utils.ts';

const DEFAULT_BIOME_TINT_COLORS = {
    grass: TINT_COLOR,
    foliage: TINT_COLOR,
    dryFoliage: WHITE_COLOR,
    water: WATER_COLOR
};

function getModelTintKey(
    colors: BiomeTintColors,
    tintTypes: ReadonlySet<keyof BiomeTintColors>
): string {
    return [...tintTypes]
        .map(type => colors[type])
        .flatMap(color => [color.r, color.g, color.b, color.a])
        .join(',');
}

function usesDryFoliageTint(blockType: string, texture: string): boolean {
    const blockPath = parseResourceLocation(blockType).path;
    const texturePath = parseResourceLocation(texture).path;
    return [blockPath, texturePath].some(
        path => path.includes('leaf_litter') || path.includes('dry_foliage')
    );
}

function usesFoliageTint(blockType: string, texture: string): boolean {
    const blockPath = parseResourceLocation(blockType).path;
    const texturePath = parseResourceLocation(texture).path;
    return [blockPath, texturePath].some(
        path =>
            path.includes('leaves') ||
            path.includes('foliage') ||
            path.includes('vine')
    );
}

function needsAlphaBlending(mesh: Mesh): boolean {
    if (mesh.material instanceof MultiMaterial) {
        return mesh.material.subMaterials.some(material =>
            material?.needAlphaBlendingForMesh(mesh)
        );
    }

    return mesh.material?.needAlphaBlendingForMesh(mesh) ?? false;
}

function coalesceSubMeshes(mesh: Mesh): void {
    const indices = mesh.getIndices();
    if (!indices) {
        throw new Error(`Missing indices while coalescing ${mesh.name}`);
    }

    const groups = new Map<
        Material,
        { indices: number[]; verticesStart: number; verticesEnd: number }
    >();
    for (const subMesh of mesh.subMeshes) {
        const material = subMesh.getMaterial();
        if (!material) {
            throw new Error(`Missing submesh material in ${mesh.name}`);
        }

        let group = groups.get(material);
        const verticesEnd = subMesh.verticesStart + subMesh.verticesCount;
        if (!group) {
            group = {
                indices: [],
                verticesStart: subMesh.verticesStart,
                verticesEnd
            };
            groups.set(material, group);
        }
        group.verticesStart = Math.min(
            group.verticesStart,
            subMesh.verticesStart
        );
        group.verticesEnd = Math.max(group.verticesEnd, verticesEnd);
        for (
            let i = subMesh.indexStart;
            i < subMesh.indexStart + subMesh.indexCount;
            i++
        ) {
            group.indices.push(indices[i]);
        }
    }
    if (groups.size === mesh.subMeshes.length) {
        return;
    }

    mesh.setIndices([...groups.values()].flatMap(group => group.indices));
    mesh.releaseSubMeshes();
    if (mesh.material instanceof MultiMaterial) {
        mesh.material.subMaterials = [...groups.keys()];
    }

    let indexStart = 0;
    let materialIndex = 0;
    for (const group of groups.values()) {
        new SubMesh(
            materialIndex++,
            group.verticesStart,
            group.verticesEnd - group.verticesStart,
            indexStart,
            group.indices.length,
            mesh
        );
        indexStart += group.indices.length;
    }
}

function createRenderableMesh(mesh: Mesh, name: string): AbstractMesh {
    if (!needsAlphaBlending(mesh)) {
        return mesh.createInstance(name);
    }

    // Transparent instances can only be sorted against instances of their source mesh.
    const clone = mesh.clone(name);
    clone.setEnabled(true);
    clone.isVisible = true;
    clone.doNotSyncBoundingInfo = false;
    return clone;
}

export function getModelLoader(
    resourceLoader: ResourceLoader,
    textureFiltering: TextureFiltering = 'nearest',
    animatedTextures = true
): ModelLoader {
    const materialCache = new Map<string, Promise<Material | undefined>>();
    const textureAlphaCache = new Map<string, Promise<TextureAlphaMode>>();
    const modelCache = new Map<string, Mesh[]>();
    const modelTintCache = new Map<string, Set<keyof BiomeTintColors>>();
    const textureSamplingMode =
        textureFiltering === 'linear'
            ? Texture.TRILINEAR_SAMPLINGMODE
            : Texture.NEAREST_NEAREST_MIPNEAREST;

    const clearCache = () => {
        materialCache.clear();
        textureAlphaCache.clear();
        modelCache.clear();
        modelTintCache.clear();
        occlusionResolver.clearCache();
    };

    function getCachedTextureAlphaMode(url: string) {
        const cached = textureAlphaCache.get(url);
        if (cached) {
            return cached;
        }

        const alphaModePromise = getTextureAlphaMode(url);
        textureAlphaCache.set(url, alphaModePromise);
        alphaModePromise.catch(() => {
            if (textureAlphaCache.get(url) === alphaModePromise) {
                textureAlphaCache.delete(url);
            }
        });
        return alphaModePromise;
    }

    const occlusionResolver = createModelOcclusionResolver(
        resourceLoader,
        getCachedTextureAlphaMode
    );

    async function getTextureMaterial(
        resolvedTexture: ResolvedTexture,
        scene: Scene,
        rotation?: number,
        shade = true
    ): Promise<Material | undefined> {
        // Normalise values for better caching.
        if (rotation === 0) {
            rotation = undefined;
        }

        const tex = normalizeResourceLocation(resolvedTexture.texture);
        const cacheKey = `${tex}_rot=${rotation}_shade=${shade}_forceTranslucent=${resolvedTexture.forceTranslucent}`;

        // TODO - Determine if there's a better way to handle this other than manually caching.
        const cached = materialCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        const materialPromise = (async () => {
            const blob = await resourceLoader.getResourceBlob(
                getNamespacedResourcePath('textures', tex, '.png')
            );
            if (blob === undefined) {
                console.log(tex);
                return undefined;
            }

            let textureImage: ImageBitmap | undefined;
            let animation: TextureAnimation | undefined;
            let animationContext: CanvasRenderingContext2D | undefined;
            try {
                const animationMetadata =
                    await resourceLoader.getResourceString(
                        getNamespacedResourcePath(
                            'textures',
                            tex,
                            '.png.mcmeta'
                        )
                    );
                let alphaMode: TextureAlphaMode;
                let texture: Texture;
                let animatedTexture: DynamicTexture | undefined;

                if (animationMetadata !== undefined) {
                    textureImage = await loadTextureImage(blob);
                    animation = parseTextureAnimation(
                        animationMetadata,
                        textureImage.width,
                        textureImage.height
                    );
                }

                if (animation && textureImage) {
                    alphaMode = getAnimationAlphaMode(
                        textureImage,
                        animation,
                        animatedTextures
                    );
                    const canvas = document.createElement('canvas');
                    canvas.width = animation.width;
                    canvas.height = animation.height;
                    const context = canvas.getContext('2d');
                    if (!context) {
                        throw new Error(
                            `Unable to create a canvas for animated texture ${tex}`
                        );
                    }
                    animationContext = context;
                    drawTextureAnimationFrame(
                        context,
                        textureImage,
                        animation,
                        0
                    );
                    const generateMipMaps = alphaMode !== 'cutout';
                    animatedTexture = new DynamicTexture(
                        cacheKey,
                        canvas,
                        scene,
                        generateMipMaps,
                        textureSamplingMode,
                        undefined,
                        true
                    );
                    animatedTexture.update(true);
                    texture = animatedTexture;
                } else {
                    textureImage?.close();
                    textureImage = undefined;
                    alphaMode = await getCachedTextureAlphaMode(blob);
                    const noMipMaps = alphaMode === 'cutout';
                    texture = new Texture(
                        blob,
                        scene,
                        noMipMaps,
                        true,
                        textureSamplingMode
                    );
                }

                if (resolvedTexture.forceTranslucent) {
                    alphaMode = 'blend';
                }
                const hasAlpha = alphaMode !== 'opaque';
                const hasAlphaBlending = alphaMode === 'blend';
                texture.hasAlpha = hasAlpha;
                texture.isBlocking = false;
                if (alphaMode === 'cutout') {
                    // MSAA can sample outside a face's UV edge and wrap opaque pixels onto its transparent border.
                    texture.wrapU = Texture.CLAMP_ADDRESSMODE;
                    texture.wrapV = Texture.CLAMP_ADDRESSMODE;
                }

                if (rotation) {
                    texture.wAng = rotation * DEG2RAD;
                }

                const mat = new StandardMaterial(cacheKey, scene);
                mat.diffuseTexture = texture;
                mat.useAlphaFromDiffuseTexture = hasAlpha;
                mat.ambientColor = AMBIENT_LIGHT;
                mat.disableLighting = !shade;
                if (!shade) {
                    // Keep unshaded faces bright after removing directional light.
                    mat.emissiveColor.copyFrom(AMBIENT_LIGHT);
                }
                mat.transparencyMode = hasAlphaBlending
                    ? Material.MATERIAL_ALPHABLEND
                    : hasAlpha
                      ? Material.MATERIAL_ALPHATEST
                      : Material.MATERIAL_OPAQUE;
                mat.disableDepthWrite = hasAlphaBlending;

                if (
                    animatedTexture &&
                    textureImage &&
                    animation &&
                    animationContext &&
                    animatedTextures &&
                    animation.frames.length > 1
                ) {
                    const image = textureImage;
                    const dynamicTexture = animatedTexture;
                    const textureAnimation = animation;
                    const context = animationContext;
                    let frameIndex = 0;
                    let elapsed = 0;
                    const observer = scene.onBeforeRenderObservable.add(() => {
                        elapsed += Math.max(
                            scene.getEngine().getDeltaTime(),
                            0
                        );
                        let frameChanged = false;
                        while (
                            elapsed >=
                            textureAnimation.frames[frameIndex].time * 50
                        ) {
                            elapsed -=
                                textureAnimation.frames[frameIndex].time * 50;
                            frameIndex =
                                (frameIndex + 1) %
                                textureAnimation.frames.length;
                            frameChanged = true;
                        }

                        if (!frameChanged && !textureAnimation.interpolate) {
                            return;
                        }

                        const nextFrameIndex =
                            (frameIndex + 1) % textureAnimation.frames.length;
                        drawTextureAnimationFrame(
                            context,
                            image,
                            textureAnimation,
                            frameIndex,
                            textureAnimation.interpolate
                                ? nextFrameIndex
                                : undefined,
                            textureAnimation.interpolate
                                ? elapsed /
                                      (textureAnimation.frames[frameIndex]
                                          .time *
                                          50)
                                : 0
                        );
                        dynamicTexture.update(true);
                    });
                    scene.onDisposeObservable.addOnce(() => {
                        scene.onBeforeRenderObservable.remove(observer);
                        image.close();
                    });
                    textureImage = undefined;
                }

                return mat;
            } finally {
                textureImage?.close();
            }
        })();

        materialCache.set(cacheKey, materialPromise);
        try {
            return await materialPromise;
        } catch (error) {
            if (materialCache.get(cacheKey) === materialPromise) {
                materialCache.delete(cacheKey);
            }
            throw error;
        }
    }

    const getModel = async (
        data: BlockModelOption,
        block: Block,
        scene: Scene,
        occludedFaces: ReadonlySet<ModelFace> = new Set(),
        biomeTintColors = DEFAULT_BIOME_TINT_COLORS
    ) => {
        const occlusionKey = POSSIBLE_FACES.map(face =>
            occludedFaces.has(face) ? '1' : '0'
        ).join('');
        const modelKey = `${data.name}|${occlusionKey}`;
        const tintTypes =
            modelTintCache.get(modelKey) ?? new Set<keyof BiomeTintColors>();
        const tintKey = getModelTintKey(biomeTintColors, tintTypes);
        const modelCacheKey = `${modelKey}|${tintKey}`;
        const cachedGroup = modelCache.get(modelCacheKey);
        if (cachedGroup) {
            const instanceNamePrefix = `${data.name}-`;
            return cachedGroup.map((mesh, i) =>
                createRenderableMesh(mesh, instanceNamePrefix + i)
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

            const blockLocation = parseResourceLocation(block.type);
            if (
                blockLocation.namespace === 'minecraft' &&
                (blockLocation.path === 'water' ||
                    blockLocation.path === 'lava')
            ) {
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
                    const faces = element.faces;
                    const modelFrom = element.from;
                    const modelTo = element.to;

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

                    const resolvedFaces = await Promise.all(
                        POSSIBLE_FACES.map(async face => {
                            const faceData = faces[face];
                            if (!faceData) {
                                return {
                                    faceData,
                                    tex: undefined,
                                    material: undefined
                                };
                            }
                            if (
                                faceData.cullface &&
                                (!element.rotation ||
                                    element.rotation.angle === 0)
                            ) {
                                const cullFace = rotateCullFace(
                                    faceData.cullface,
                                    modelHolder
                                );
                                if (cullFace && occludedFaces.has(cullFace)) {
                                    return {
                                        faceData,
                                        tex: undefined,
                                        material: undefined
                                    };
                                }
                            }
                            const resolvedTexture = resolveTexture(
                                faceData.texture,
                                model,
                                modelHolder.model
                            );

                            return {
                                faceData,
                                tex: resolvedTexture.texture,
                                material: await getTextureMaterial(
                                    resolvedTexture,
                                    scene,
                                    faceData.rotation,
                                    element.shade !== false
                                )
                            };
                        })
                    );

                    let hasColor = false;
                    const colours = resolvedFaces.map(({ faceData, tex }) => {
                        if (!faceData || tex === undefined) {
                            return WHITE_COLOR;
                        }
                        let color: Color4;
                        const location = normalizeResourceLocation(tex);
                        if (location.startsWith('minecraft:block/water_')) {
                            color = biomeTintColors.water;
                            tintTypes.add('water');
                            hasColor = true;
                        } else if (
                            location.startsWith('minecraft:block/lava_')
                        ) {
                            color = LAVA_COLOR;
                            hasColor = true;
                        } else if (faceData.tintindex !== undefined) {
                            if (usesDryFoliageTint(block.type, tex)) {
                                color = biomeTintColors.dryFoliage;
                                tintTypes.add('dryFoliage');
                            } else if (usesFoliageTint(block.type, tex)) {
                                color = biomeTintColors.foliage;
                                tintTypes.add('foliage');
                            } else {
                                color = biomeTintColors.grass;
                                tintTypes.add('grass');
                            }

                            hasColor = true;
                        } else {
                            color = WHITE_COLOR;
                        }
                        return color;
                    });

                    // Minecraft and Babylon orient box-face UV axes differently.
                    const uvs = POSSIBLE_FACES.map(face => {
                        const [u1, v1, u2, v2] = faces[face]?.uv ?? [
                            ...getDefaultModelFaceUV(face, modelFrom, modelTo)
                        ];
                        const sideFace =
                            face === 'south' ||
                            face === 'north' ||
                            face === 'east' ||
                            face === 'west';
                        const topOrBottomFace =
                            face === 'up' || face === 'down';
                        return new Vector4(
                            (sideFace ? u2 : u1) / 16,
                            1 - (topOrBottomFace ? v1 : v2) / 16,
                            (sideFace ? u1 : u2) / 16,
                            1 - (topOrBottomFace ? v2 : v1) / 16
                        );
                    });
                    const subMaterials = resolvedFaces.map(
                        ({ material }) => material
                    );
                    if (!subMaterials.some(Boolean)) {
                        continue;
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
                    for (let i = 0; i < POSSIBLE_FACES.length; i++) {
                        if (!subMaterials[i]) {
                            continue;
                        }
                        // Only create the submesh if it has a material.
                        const subMesh = new SubMesh(
                            subMeshes.length,
                            i * 4,
                            4,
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
                    if (box.subMeshes.length > 1 && !needsAlphaBlending(box)) {
                        coalesceSubMeshes(box);
                    }
                    box.position.set(
                        (element.from[0] + element.to[0]) / 2,
                        (element.from[1] + element.to[1]) / 2,
                        (element.from[2] + element.to[2]) / 2
                    );

                    if (element.rotation) {
                        const origin = new Vector3(...element.rotation.origin);
                        const rescaleAngle = element.rotation.angle;
                        if (element.rotation.rescale && rescaleAngle !== 0) {
                            const scale = getElementRescale(
                                element.rotation.axis,
                                rescaleAngle
                            );
                            const relativePosition =
                                box.position.subtract(origin);
                            relativePosition.multiplyInPlace(scale);
                            box.position.copyFrom(origin.add(relativePosition));
                            box.scaling.copyFrom(scale);
                        }

                        const axis =
                            element.rotation.axis === 'x'
                                ? Axis.X
                                : element.rotation.axis === 'y'
                                  ? Axis.Y
                                  : Axis.Z;
                        const angle =
                            element.rotation.angle *
                            (element.rotation.axis === 'y'
                                ? -DEG2RAD
                                : DEG2RAD);
                        box.rotateAround(origin, axis, angle);
                    }

                    if (
                        modelHolder.uvlock &&
                        (modelHolder.x || modelHolder.y)
                    ) {
                        applyUvLock(box, modelHolder);
                    }

                    if (modelHolder.x) {
                        box.rotateAround(
                            Vector3.Zero(),
                            Axis.X,
                            -DEG2RAD * modelHolder.x
                        );
                    }
                    if (modelHolder.y) {
                        box.rotateAround(
                            Vector3.Zero(),
                            Axis.Y,
                            -DEG2RAD * modelHolder.y
                        );
                    }

                    group.push(box);
                }
            }
        }

        // We cannot merge these meshes as we lose independent face colours.
        for (const mesh of group) {
            mesh.setEnabled(false);
            mesh.isVisible = false;
        }
        modelTintCache.set(modelKey, tintTypes);
        modelCache.set(
            `${modelKey}|${getModelTintKey(biomeTintColors, tintTypes)}`,
            group
        );

        const instanceNamePrefix = `${data.name}-`;
        return group.map((mesh, i) =>
            createRenderableMesh(mesh, instanceNamePrefix + i)
        );
    };

    return {
        clearCache,
        getBlockModelData,
        getModelOption,
        getOccludingFaces: occlusionResolver.getOccludingFaces,
        getModel
    };
}

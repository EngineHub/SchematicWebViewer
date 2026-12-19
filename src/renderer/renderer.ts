import {
    ArcRotateCamera,
    Color3,
    Color4,
    Engine,
    HemisphericLight,
    Scene,
    ScenePerformancePriority,
    SSAO2RenderingPipeline,
    TransformNode,
    Vector3
} from '@babylonjs/core';

import type { Schematic } from '@enginehub/schematicjs';
import { loadSchematic } from '@enginehub/schematicjs';

import {
    getClientJarUrlDefault,
    getResourceLoader
} from '../resource/resourceLoader.ts';
import { createBiomeTintResolver } from './model/biomeTint.ts';
import { getModelLoader } from './model/loader.ts';
import { clearModelCache, loadBlockStateDefinition } from './model/parser.ts';
import type { BlockModelData, ModelFace } from './model/types.ts';
import { POSSIBLE_FACES } from './model/types.ts';
import { normalizeResourceLocation } from './model/utils.ts';
import { addArrowToScene, addBarsToScene } from './shapes.ts';
import type { SchematicRenderOptions, SchematicHandles } from './types.ts';
import {
    blockKey,
    faceToFacingVector,
    INVISIBLE_BLOCKS,
    NON_OCCLUDING_BLOCKS,
    parseNbt
} from './utils.ts';

const OPPOSITE_FACE: Record<ModelFace, ModelFace> = {
    south: 'north',
    north: 'south',
    east: 'west',
    west: 'east',
    up: 'down',
    down: 'up'
};

const RESOURCE_PREPARATION_CONCURRENCY = 8;

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    mapper: (item: T) => Promise<R>
): Promise<R[]> {
    const results: R[] = [];
    let nextIndex = 0;
    let failed = false;
    let failure: unknown;

    const worker = async () => {
        while (!failed) {
            const index = nextIndex++;
            if (index >= items.length) {
                return;
            }

            try {
                results[index] = await mapper(items[index]);
            } catch (error) {
                failed = true;
                failure = error;
            }
        }
    };

    await Promise.all(
        Array.from({ length: Math.min(concurrency, items.length) }, () =>
            worker()
        )
    );
    if (failed) {
        throw failure;
    }

    return results;
}

/**
 * Decode a Base64-encoded, gzip-compressed schematic and create its renderer.
 */
export async function createRendererAndLoad(
    canvas: HTMLCanvasElement,
    schematic: string,
    options: SchematicRenderOptions = {}
): Promise<SchematicHandles> {
    return createRenderer(canvas, loadSchematic(parseNbt(schematic)), options);
}

/**
 * Create a renderer for an already loaded SchematicJS schematic.
 */
export async function createRenderer(
    canvas: HTMLCanvasElement,
    loadedSchematic: Schematic,
    {
        corsBypassUrl,
        getClientJarUrl = getClientJarUrlDefault,
        resourcePacks,
        size,
        orbit = true,
        orbitSpeed = 0.02,
        renderArrow = false,
        renderBars = false,
        graphics: {
            antiAliasing = false,
            ambientOcclusion = false,
            textureFiltering = 'nearest',
            animatedTextures = true
        } = {},
        backgroundColor = 0xffffff,
        debug = false,
        disableAutoRender = false
    }: SchematicRenderOptions = {}
): Promise<SchematicHandles> {
    const engine = new Engine(canvas, antiAliasing, {
        alpha: backgroundColor === 'transparent',
        powerPreference: 'high-performance'
    });
    try {
        if (size) {
            engine.setSize(size.width, size.height);
        }

        const scene = new Scene(engine, {
            useGeometryUniqueIdsMap: true,
            useClonedMeshMap: true
        });
        const schematicTransform = new TransformNode(
            'schematic-coordinate-transform',
            scene
        );
        // Flip the X axis so model orientation and positions match Minecraft's world coordinates.
        schematicTransform.scaling.x = -1;
        scene.performancePriority = ScenePerformancePriority.Intermediate;
        scene.renderingManager.maintainStateBetweenFrames = true;

        scene.ambientColor = new Color3(0.5, 0.5, 0.5);
        if (backgroundColor !== 'transparent') {
            const hex = backgroundColor.toString(16).padStart(6, '0');
            scene.clearColor = Color4.FromHexString(`#${hex}FF`);
        } else {
            scene.clearColor = new Color4(0, 0, 0, 0);
        }

        let hasDestroyed = false;

        const camera = new ArcRotateCamera(
            'camera',
            -Math.PI / 2,
            Math.PI / 2.5,
            10,
            new Vector3(0, 0, 0),
            scene
        );
        camera.wheelPrecision = 50;

        const ambientOcclusionPipeline =
            ambientOcclusion && SSAO2RenderingPipeline.IsSupported
                ? new SSAO2RenderingPipeline(
                      'ambient-occlusion',
                      scene,
                      { ssaoRatio: 0.5, blurRatio: 0.5 },
                      [camera]
                  )
                : undefined;
        if (ambientOcclusionPipeline) {
            ambientOcclusionPipeline.radius = 1;
        }

        const light = new HemisphericLight(
            'light1',
            new Vector3(1, 1, 0),
            scene
        );
        light.specular = new Color3(0, 0, 0);

        const render = () => {
            if (hasDestroyed) {
                return;
            }

            scene.render();
        };

        const {
            width: worldWidth,
            height: worldHeight,
            length: worldLength
        } = loadedSchematic;

        const cameraOffset =
            Math.max(worldWidth, worldLength, worldHeight) / 2 + 1;
        camera.radius = cameraOffset * 3;

        const resourceLoader = await getResourceLoader([
            ...(resourcePacks ?? []),
            await getClientJarUrl({
                dataVersion: loadedSchematic.dataVersion,
                corsBypassUrl
            })
        ]);
        scene.onDisposeObservable.addOnce(() => resourceLoader.dispose());
        const modelLoader = getModelLoader(
            resourceLoader,
            textureFiltering,
            animatedTextures
        );
        const biomeTintResolver = createBiomeTintResolver(resourceLoader);

        const blockModelLookup: Map<string, BlockModelData> = new Map();
        const blockTypes = [
            ...new Map(
                loadedSchematic.blockTypes
                    .filter(
                        block =>
                            !INVISIBLE_BLOCKS.has(
                                normalizeResourceLocation(block.type)
                            )
                    )
                    .map(block => [
                        normalizeResourceLocation(block.type),
                        block.type
                    ])
            ).entries()
        ];
        const blockStateEntries = await mapWithConcurrency(
            blockTypes,
            RESOURCE_PREPARATION_CONCURRENCY,
            async ([normalizedType, blockType]) =>
                [
                    normalizedType,
                    await loadBlockStateDefinition(blockType, resourceLoader)
                ] as const
        );
        const blockStateLookup = new Map(blockStateEntries);

        for (const block of loadedSchematic.blockTypes) {
            const blockState = blockStateLookup.get(
                normalizeResourceLocation(block.type)
            );
            if (!blockState) {
                continue;
            }

            const blockModelData = modelLoader.getBlockModelData(
                block,
                blockState
            );
            if (!blockModelData.models.length) {
                console.log(blockState);
                continue;
            }
            blockModelLookup.set(blockKey(block), blockModelData);
        }

        const occlusionEntries = await mapWithConcurrency(
            [...new Set(blockModelLookup.values())],
            RESOURCE_PREPARATION_CONCURRENCY,
            async modelData =>
                [
                    modelData,
                    await modelLoader.getOccludingFaces(modelData)
                ] as const
        );
        const occlusionByModel = new Map(occlusionEntries);

        const worldXBase = -worldWidth / 2 + 0.5;
        const worldYBase = -worldHeight / 2 + 0.5;
        const worldZBase = -worldLength / 2 + 0.5;

        const neighborPos = { x: 0, y: 0, z: 0 };

        scene.blockMaterialDirtyMechanism = true;
        for (const pos of loadedSchematic) {
            const { x, y, z } = pos;
            const block = loadedSchematic.getBlock(pos);

            if (
                !block ||
                INVISIBLE_BLOCKS.has(normalizeResourceLocation(block.type))
            ) {
                continue;
            }

            const modelData = blockModelLookup.get(blockKey(block));
            if (!modelData) {
                continue;
            }

            let anyVisible = false;
            const occludedFaces = new Set<ModelFace>();
            const isWater =
                normalizeResourceLocation(block.type) === 'minecraft:water';

            for (const face of POSSIBLE_FACES) {
                const faceOffset = faceToFacingVector(face);
                neighborPos.x = x + faceOffset[0];
                neighborPos.y = y + faceOffset[1];
                neighborPos.z = z + faceOffset[2];
                const offBlock = loadedSchematic.getBlock(neighborPos);
                const offBlockNormalized = offBlock
                    ? normalizeResourceLocation(offBlock.type)
                    : null;

                if (
                    isWater &&
                    offBlock &&
                    offBlockNormalized === 'minecraft:water'
                ) {
                    occludedFaces.add(face);
                    continue;
                }

                if (
                    !offBlock ||
                    NON_OCCLUDING_BLOCKS.has(offBlockNormalized!)
                ) {
                    anyVisible = true;
                    continue;
                }

                const neighborModelData = blockModelLookup.get(
                    blockKey(offBlock)
                );
                if (!neighborModelData) {
                    anyVisible = true;
                    continue;
                }

                const neighborOccludingFaces =
                    occlusionByModel.get(neighborModelData);
                if (!neighborOccludingFaces) {
                    anyVisible = true;
                    continue;
                }
                if (neighborOccludingFaces.has(OPPOSITE_FACE[face])) {
                    occludedFaces.add(face);
                } else {
                    anyVisible = true;
                }
            }

            if (!anyVisible) {
                continue;
            }

            const option = modelLoader.getModelOption(modelData);
            const biomeTintColors = await biomeTintResolver.getTintColors(
                loadedSchematic.getBiome(pos)
            );

            const meshes = await modelLoader.getModel(
                option,
                block,
                scene,
                occludedFaces,
                biomeTintColors
            );
            for (const mesh of meshes) {
                if (!mesh) {
                    continue;
                }

                mesh.parent = schematicTransform;
                mesh.position.x += worldXBase + x;
                mesh.position.y += worldYBase + y;
                mesh.position.z += worldZBase + z;
                mesh.freezeWorldMatrix();
            }
        }
        scene.blockMaterialDirtyMechanism = false;

        if (renderArrow) {
            addArrowToScene(scene, cameraOffset, schematicTransform);
        }
        if (renderBars) {
            addBarsToScene(
                scene,
                cameraOffset,
                worldWidth,
                worldHeight,
                worldLength,
                schematicTransform
            );
        }

        scene.createOrUpdateSelectionOctree();
        scene.freezeMaterials();
        if (debug) {
            await scene.debugLayer.show();
        }
        blockModelLookup.clear();
        clearModelCache(resourceLoader);
        resourceLoader.clearCache();
        modelLoader.clearCache();

        camera.attachControl(false, true);

        if (orbit) {
            scene.registerBeforeRender(() => {
                camera.alpha +=
                    (orbitSpeed * Math.max(engine.getDeltaTime(), 0) * 60) /
                    1000;
            });
        }

        if (!disableAutoRender) {
            engine.runRenderLoop(render);
        }

        return {
            setSize(width: number, height: number): void {
                engine.setSize(width, height);
            },
            destroy() {
                hasDestroyed = true;
                engine.stopRenderLoop(render);
                ambientOcclusionPipeline?.dispose(true);
                scene.dispose();
                engine.dispose();
            },
            render,
            getEngine(): Engine {
                return engine;
            }
        };
    } catch (error) {
        engine.dispose();
        throw error;
    }
}

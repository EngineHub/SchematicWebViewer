import type { ResourceLoader } from '../../resource/resourceLoader.ts';
import { rotateCullFace, rotateModelPoint } from './geometry.ts';
import { loadModel } from './parser.ts';
import { getTextureAlphaMode, type TextureAlphaMode } from './texture.ts';
import type {
    BlockModelData,
    BlockModelOption,
    ModelFace,
    Vector
} from './types.ts';
import { POSSIBLE_FACES } from './types.ts';
import { getNamespacedResourcePath, resolveTexture } from './utils.ts';

type FaceCoverage = Record<ModelFace, Uint8Array>;
type TextureAlphaModeReader = (url: string) => Promise<TextureAlphaMode>;
type Axis = 0 | 1 | 2;

const FACE_GEOMETRY: Record<
    ModelFace,
    { axis: Axis; side: 'from' | 'to'; planeAxes: [Axis, Axis] }
> = {
    north: { axis: 2, side: 'from', planeAxes: [0, 1] },
    south: { axis: 2, side: 'to', planeAxes: [0, 1] },
    east: { axis: 0, side: 'to', planeAxes: [2, 1] },
    west: { axis: 0, side: 'from', planeAxes: [2, 1] },
    up: { axis: 1, side: 'to', planeAxes: [0, 2] },
    down: { axis: 1, side: 'from', planeAxes: [0, 2] }
};

function createEmptyCoverage(): FaceCoverage {
    return Object.fromEntries(
        POSSIBLE_FACES.map(face => [face, new Uint8Array(16 * 16)])
    ) as FaceCoverage;
}

function getFaceCorners(from: Vector, to: Vector, face: ModelFace): Vector[] {
    const { axis, side, planeAxes } = FACE_GEOMETRY[face];
    const point: Vector = [0, 0, 0];
    point[axis] = side === 'from' ? from[axis] : to[axis];

    return [
        [from[planeAxes[0]], from[planeAxes[1]]],
        [from[planeAxes[0]], to[planeAxes[1]]],
        [to[planeAxes[0]], from[planeAxes[1]]],
        [to[planeAxes[0]], to[planeAxes[1]]]
    ].map(([u, v]) => {
        const corner: Vector = [...point];
        corner[planeAxes[0]] = u;
        corner[planeAxes[1]] = v;
        return corner;
    });
}

function addFaceRectangle(
    coverage: Uint8Array,
    points: Vector[],
    planeAxes: [Axis, Axis]
): void {
    const uValues = points.map(point => point[planeAxes[0]]);
    const vValues = points.map(point => point[planeAxes[1]]);
    const minU = Math.max(0, Math.min(...uValues));
    const maxU = Math.min(16, Math.max(...uValues));
    const minV = Math.max(0, Math.min(...vValues));
    const maxV = Math.min(16, Math.max(...vValues));
    const epsilon = 1e-6;

    // Only credit whole model-space cells; partial coverage stays visible.
    for (let v = 0; v < 16; v++) {
        for (let u = 0; u < 16; u++) {
            if (
                minU <= u + epsilon &&
                maxU >= u + 1 - epsilon &&
                minV <= v + epsilon &&
                maxV >= v + 1 - epsilon
            ) {
                coverage[v * 16 + u] = 1;
            }
        }
    }
}

async function getHolderCoverage(
    holder: BlockModelOption['holders'][number],
    resourceLoader: ResourceLoader,
    readTextureAlphaMode: TextureAlphaModeReader
): Promise<FaceCoverage> {
    const coverage = createEmptyCoverage();
    const model = await loadModel(holder.model, resourceLoader);
    if (!model.elements) {
        return coverage;
    }

    for (const element of model.elements) {
        if (element.rotation && element.rotation.angle !== 0) {
            // Rotated element faces need polygon clipping; don't guess occlusion.
            continue;
        }

        for (const face of POSSIBLE_FACES) {
            const faceData =
                element.faces?.[face] ??
                (face === 'down' ? element.faces?.bottom : undefined);
            if (!faceData) {
                continue;
            }

            const worldFace = rotateCullFace(face, holder);
            if (!worldFace) {
                continue;
            }

            const resolvedTexture = resolveTexture(
                faceData.texture,
                model,
                holder.model
            );
            if (resolvedTexture.forceTranslucent) {
                continue;
            }
            const textureUrl = await resourceLoader.getResourceBlob(
                getNamespacedResourcePath(
                    'textures',
                    resolvedTexture.texture,
                    '.png'
                )
            );
            if (
                !textureUrl ||
                (await readTextureAlphaMode(textureUrl)) !== 'opaque'
            ) {
                continue;
            }

            const points = getFaceCorners(element.from, element.to, face).map(
                point => rotateModelPoint(point, holder)
            );
            const geometry = FACE_GEOMETRY[worldFace];
            const planePosition = geometry.side === 'from' ? 0 : 16;
            if (
                !points.every(
                    point =>
                        Math.abs(point[geometry.axis] - planePosition) < 1e-6
                )
            ) {
                continue;
            }

            addFaceRectangle(coverage[worldFace], points, geometry.planeAxes);
        }
    }

    return coverage;
}

export function createModelOcclusionResolver(
    resourceLoader: ResourceLoader,
    readTextureAlphaMode: TextureAlphaModeReader = getTextureAlphaMode
) {
    const cache = new Map<BlockModelData, Promise<ReadonlySet<ModelFace>>>();

    async function getOccludingFaces(
        data: BlockModelData
    ): Promise<ReadonlySet<ModelFace>> {
        const cached = cache.get(data);
        if (cached) {
            return cached;
        }

        const result = (async () => {
            const blockCoverage = createEmptyCoverage();
            for (const modelPart of data.models) {
                // Every multipart part is present, but weighted choices are alternatives.
                const optionCoverage = await Promise.all(
                    modelPart.options.map(option =>
                        getHolderCoverage(
                            option.holder,
                            resourceLoader,
                            readTextureAlphaMode
                        )
                    )
                );
                if (!optionCoverage.length) {
                    continue;
                }

                for (const face of POSSIBLE_FACES) {
                    const guaranteedCoverage = blockCoverage[face];
                    for (
                        let pixel = 0;
                        pixel < guaranteedCoverage.length;
                        pixel++
                    ) {
                        if (
                            optionCoverage.every(
                                coverage => coverage[face][pixel] === 1
                            )
                        ) {
                            guaranteedCoverage[pixel] = 1;
                        }
                    }
                }
            }

            return new Set(
                POSSIBLE_FACES.filter(face =>
                    blockCoverage[face].every(pixel => pixel === 1)
                )
            );
        })();

        cache.set(data, result);
        result.catch(() => {
            if (cache.get(data) === result) {
                cache.delete(data);
            }
        });
        return result;
    }

    return {
        clearCache: () => cache.clear(),
        getOccludingFaces
    };
}

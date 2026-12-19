import { VertexBuffer, type Mesh, Vector3 } from '@babylonjs/core';

import { faceToFacingVector } from '../utils.ts';
import { DEG2RAD } from './constants.ts';
import type { BlockModelOption, Faces, ModelFace, Vector } from './types.ts';
import { POSSIBLE_FACES } from './types.ts';

// Minecraft's local U/V axes for each model face, expressed in block space.
const FACE_UV_BASIS: Record<ModelFace, { u: Vector; v: Vector }> = {
    south: { u: [1, 0, 0], v: [0, 1, 0] },
    north: { u: [-1, 0, 0], v: [0, 1, 0] },
    east: { u: [0, 0, -1], v: [0, 1, 0] },
    west: { u: [0, 0, 1], v: [0, 1, 0] },
    up: { u: [1, 0, 0], v: [0, 0, -1] },
    down: { u: [1, 0, 0], v: [0, 0, 1] }
};

function rotateBlockStateVector(
    vector: Vector,
    modelHolder: BlockModelOption['holders'][number]
): Vector {
    let [x, y, z] = vector;
    if (modelHolder.x) {
        const angle = -DEG2RAD * modelHolder.x;
        const rotatedY = y * Math.cos(angle) - z * Math.sin(angle);
        z = y * Math.sin(angle) + z * Math.cos(angle);
        y = rotatedY;
    }
    if (modelHolder.y) {
        const angle = -DEG2RAD * modelHolder.y;
        const rotatedX = x * Math.cos(angle) + z * Math.sin(angle);
        z = -x * Math.sin(angle) + z * Math.cos(angle);
        x = rotatedX;
    }
    return [x, y, z];
}

export function rotateModelPoint(
    point: Vector,
    modelHolder: BlockModelOption['holders'][number]
): Vector {
    const rotated = rotateBlockStateVector(
        [point[0] / 16 - 0.5, point[1] / 16 - 0.5, point[2] / 16 - 0.5],
        modelHolder
    );
    return [
        (rotated[0] + 0.5) * 16,
        (rotated[1] + 0.5) * 16,
        (rotated[2] + 0.5) * 16
    ];
}

function dot(left: Vector, right: Vector): number {
    return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function getUvLockTransform(
    face: ModelFace,
    modelHolder: BlockModelOption['holders'][number]
): [number, number, number, number] {
    const basis = FACE_UV_BASIS[face];
    const transformedNormal = rotateBlockStateVector(
        faceToFacingVector(face),
        modelHolder
    );
    const transformedU = rotateBlockStateVector(basis.u, modelHolder);
    const transformedV = rotateBlockStateVector(basis.v, modelHolder);
    const rotatedFace = POSSIBLE_FACES.find(candidate => {
        const [x, y, z] = faceToFacingVector(candidate);
        return (
            Math.abs(x - transformedNormal[0]) < 1e-6 &&
            Math.abs(y - transformedNormal[1]) < 1e-6 &&
            Math.abs(z - transformedNormal[2]) < 1e-6
        );
    });
    if (!rotatedFace) {
        throw new Error(
            `Cannot apply uvlock to non-cardinal blockstate rotation for face ${face}`
        );
    }

    const rotatedBasis = FACE_UV_BASIS[rotatedFace];
    // applyUvLock uses the inverse of this face transform for the UVs.
    return [
        dot(rotatedBasis.u, transformedU),
        dot(rotatedBasis.u, transformedV),
        dot(rotatedBasis.v, transformedU),
        dot(rotatedBasis.v, transformedV)
    ];
}

export function applyUvLock(
    mesh: Mesh,
    modelHolder: BlockModelOption['holders'][number]
): void {
    const uvData = mesh.getVerticesData(VertexBuffer.UVKind);
    if (!uvData) {
        throw new Error(
            `Missing UV data while applying uvlock to ${mesh.name}`
        );
    }

    const lockedUvs = Float32Array.from(uvData);
    for (let faceIndex = 0; faceIndex < POSSIBLE_FACES.length; faceIndex++) {
        const [uu, uv, vu, vv] = getUvLockTransform(
            POSSIBLE_FACES[faceIndex],
            modelHolder
        );
        for (
            let vertexIndex = faceIndex * 4;
            vertexIndex < faceIndex * 4 + 4;
            vertexIndex++
        ) {
            const offset = vertexIndex * 2;
            const u = lockedUvs[offset] - 0.5;
            // Babylon's V coordinate is inverted relative to Minecraft's.
            const v = 0.5 - lockedUvs[offset + 1];
            lockedUvs[offset] = 0.5 + uu * u + vu * v;
            lockedUvs[offset + 1] = 0.5 - (0.5 + uv * u + vv * v);
        }
    }

    mesh.setVerticesData(VertexBuffer.UVKind, lockedUvs, false, 2);
}

export function getElementRescale(
    axis: 'x' | 'y' | 'z',
    angle: number
): Vector3 {
    const radians = angle * DEG2RAD;
    const factor =
        1 / Math.max(Math.abs(Math.cos(radians)), Math.abs(Math.sin(radians)));
    switch (axis) {
        case 'x':
            return new Vector3(1, factor, factor);
        case 'y':
            return new Vector3(factor, 1, factor);
        case 'z':
            return new Vector3(factor, factor, 1);
    }
}

export function rotateCullFace(
    face: Faces,
    modelHolder: BlockModelOption['holders'][number]
): ModelFace | undefined {
    const [x, y, z] = rotateBlockStateVector(
        faceToFacingVector(face),
        modelHolder
    );

    return POSSIBLE_FACES.find(candidate => {
        const [candidateX, candidateY, candidateZ] =
            faceToFacingVector(candidate);
        return (
            Math.abs(x - candidateX) < 1e-6 &&
            Math.abs(y - candidateY) < 1e-6 &&
            Math.abs(z - candidateZ) < 1e-6
        );
    });
}

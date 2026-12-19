import { unzip } from 'gzip-js';

import type { TagMap } from '@enginehub/nbt-ts';
import { decode } from '@enginehub/nbt-ts';
import type { Block } from '@enginehub/schematicjs';

import type { Faces, Vector } from './model/types.ts';
import { normalizeResourceLocation } from './model/utils.ts';
import NonOccludingBlocks from './nonOccluding.json';

const FACE_TO_FACING_VECTOR: Record<Faces, Vector> = {
    up: [0, 1, 0],
    down: [0, -1, 0],
    bottom: [0, -1, 0],
    north: [0, 0, -1],
    south: [0, 0, 1],
    east: [1, 0, 0],
    west: [-1, 0, 0]
};

export function faceToFacingVector(face: Faces): Vector {
    const vec = FACE_TO_FACING_VECTOR[face];
    if (!vec) {
        throw new Error(`Unknown face: ${face}`);
    }
    return vec;
}

export const INVISIBLE_BLOCKS = new Set(
    ['air', 'cave_air', 'void_air', 'structure_void', 'barrier', 'light'].map(
        normalizeResourceLocation
    )
);

export const NON_OCCLUDING_BLOCKS = new Set([
    ...INVISIBLE_BLOCKS,
    ...NonOccludingBlocks.map(normalizeResourceLocation)
]);

export function blockKey(block: Block): string {
    const type = normalizeResourceLocation(block.type);
    const props = block.properties ?? {};
    const keys = Object.keys(props);
    if (keys.length === 0) {
        return type;
    }

    keys.sort();
    let out = type + '[';
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (i > 0) {
            out += ',';
        }
        out += key + '=' + String(props[key]);
    }
    out += ']';
    return out;
}

export function parseNbt(nbt: string): TagMap {
    const buff = Buffer.from(nbt, 'base64');
    const deflated = Buffer.from(unzip(buff));
    const data = decode(deflated, {
        unnamed: false,
        useMaps: true
    });
    return data.value as TagMap;
}

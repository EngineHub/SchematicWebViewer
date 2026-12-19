import type { Block } from '@enginehub/schematicjs';

import type {
    BlockModel,
    BlockModelData,
    BlockModelOption,
    ResolvedTexture,
    BlockStateDefinitionCondition,
    BlockStateDefinition,
    BlockStateModelHolder,
    ModelFace,
    Vector
} from './types.ts';

export function normalizeModelCoordinate(input: number): number {
    return input / 16 - 0.5;
}

export function getDefaultModelFaceUV(
    face: ModelFace,
    from: Vector,
    to: Vector
): [number, number, number, number] {
    const [fromX, fromY, fromZ] = from;
    const [toX, toY, toZ] = to;

    switch (face) {
        case 'down':
            return [fromX, 16 - toZ, toX, 16 - fromZ];
        case 'up':
            return [fromX, fromZ, toX, toZ];
        case 'north':
            return [16 - toX, 16 - toY, 16 - fromX, 16 - fromY];
        case 'south':
            return [fromX, 16 - toY, toX, 16 - fromY];
        case 'west':
            return [fromZ, 16 - toY, toZ, 16 - fromY];
        case 'east':
            return [16 - toZ, 16 - toY, 16 - fromZ, 16 - fromY];
    }
}

export function parseResourceLocation(ref: string): {
    namespace: string;
    path: string;
} {
    const namespaceSeparator = ref.indexOf(':');
    if (namespaceSeparator === -1) {
        return { namespace: 'minecraft', path: ref };
    }

    return {
        namespace: ref.slice(0, namespaceSeparator),
        path: ref.slice(namespaceSeparator + 1)
    };
}

export function normalizeResourceLocation(ref: string): string {
    const { namespace, path } = parseResourceLocation(ref);
    return `${namespace}:${path}`;
}

export function getNamespacedResourcePath(
    directory: string,
    ref: string,
    extension: string
): string {
    const { namespace, path } = parseResourceLocation(ref);
    return `${namespace}:${directory}/${path}${extension}`;
}

export function resolveTexture(
    ref: unknown,
    model: BlockModel,
    modelRef: string
): ResolvedTexture {
    while (typeof ref === 'string' && ref.startsWith('#')) {
        const texture = model.textures?.[ref.substring(1)];
        if (texture === undefined) {
            throw new Error(
                `Missing texture reference ${ref} in model ${modelRef}`
            );
        }
        ref = texture;
    }

    if (typeof ref === 'string') {
        return { texture: ref, forceTranslucent: false };
    }

    if (
        typeof ref !== 'object' ||
        ref === null ||
        !('sprite' in ref) ||
        typeof ref.sprite !== 'string'
    ) {
        throw new Error(
            `Invalid texture reference in model ${modelRef}: expected a string or an object with a string sprite`
        );
    }

    const forceTranslucent =
        'force_translucent' in ref ? ref.force_translucent : undefined;

    return {
        texture: ref.sprite,
        forceTranslucent: forceTranslucent === true
    };
}

function createWeightedModels(
    model: BlockStateModelHolder | BlockStateModelHolder[]
): BlockModelData['models'][number]['options'] {
    if (Array.isArray(model)) {
        return model.map(m => ({ holder: m, weight: m.weight ?? 1 }));
    }
    return [{ holder: model, weight: 1 }];
}

function doesFilterPass(
    block: Block,
    filter: BlockStateDefinitionCondition
): boolean {
    for (const [property, value] of Object.entries(filter)) {
        if (property === 'OR') {
            if (
                !Array.isArray(value) ||
                !value.some(condition => doesFilterPass(block, condition))
            ) {
                return false;
            }
        } else if (property === 'AND') {
            if (
                !Array.isArray(value) ||
                !value.every(condition => doesFilterPass(block, condition))
            ) {
                return false;
            }
        } else if (
            typeof value !== 'string' ||
            !value.split('|').includes(block.properties[property])
        ) {
            return false;
        }
    }
    return true;
}

export function getBlockModelData(
    block: Block,
    blockState: BlockStateDefinition
): BlockModelData {
    const models: BlockModelData['models'] = [];

    const validVariantProperties = blockState.variants
        ? new Set(
              Object.keys(blockState.variants)[0]
                  .split(',')
                  .map(a => a.split('=')[0])
          )
        : new Set(Object.keys(block.properties));
    const variantName = Object.keys(block.properties)
        .sort()
        .reduce<string[]>((a, b) => {
            if (!validVariantProperties.has(b)) {
                return a;
            }
            a.push(`${b}=${block.properties[b]}`);
            return a;
        }, [])
        .join(',');

    if (blockState.variants?.['']) {
        models.push({
            options: createWeightedModels(blockState.variants[''])
        });
    } else if (blockState.variants) {
        models.push({
            options: createWeightedModels(blockState.variants[variantName])
        });
    } else if (blockState.multipart) {
        for (const part of blockState.multipart) {
            if (part.when && !doesFilterPass(block, part.when)) {
                continue;
            }

            models.push({ options: createWeightedModels(part.apply) });
        }
    }

    const name =
        variantName.length > 0 ? `${block.type}[${variantName}]` : block.type;

    return { models, name };
}

function weightedRandomIndex(
    options: BlockModelData['models'][number]['options']
): number {
    let totalWeight = 0;
    for (let i = 0; i < options.length; i++) {
        totalWeight += options[i].weight;
    }

    let random = Math.random() * totalWeight;
    for (let i = 0; i < options.length; i++) {
        random -= options[i].weight;
        if (random < 0) {
            return i;
        }
    }

    return options.length - 1;
}

export function getModelOption(data: BlockModelData): BlockModelOption {
    let name = data.name;
    const holders = [];
    for (const model of data.models) {
        const index = weightedRandomIndex(model.options);
        holders.push(model.options[index].holder);
        name = `${name}-${index}`;
    }

    return { name, holders };
}

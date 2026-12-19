import type { Block } from '@enginehub/schematicjs';

import type {
    BlockModel,
    BlockModelData,
    BlockModelOption,
    BlockStateDefinition,
    BlockStateDefinitionVariant,
    BlockStateModelHolder
} from './types.ts';

export function normalizeModelCoordinate(input: number): number {
    return input / 16 - 0.5;
}

export function stripMinecraftNamespace(ref: string): string {
    return ref.startsWith('minecraft:')
        ? ref.substring('minecraft:'.length)
        : ref;
}

export function resolveTexture(
    ref: string,
    model: BlockModel,
    modelRef: string
): string {
    while (ref.startsWith('#')) {
        const texture = model.textures?.[ref.substring(1)];
        if (texture === undefined) {
            throw new Error(
                `Missing texture reference ${ref} in model ${modelRef}`
            );
        }
        ref = texture;
    }

    return ref;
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
    filter: BlockStateDefinitionVariant<string>
): boolean {
    for (const property of Object.keys(filter)) {
        if (block.properties[property] !== filter[property]) {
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
            if (part.when) {
                // Check filters
                if (part.when.OR) {
                    let anyPassed = false;
                    for (const test of part.when.OR) {
                        if (doesFilterPass(block, test)) {
                            anyPassed = true;
                            break;
                        }
                    }
                    if (!anyPassed) {
                        continue;
                    }
                } else {
                    if (!doesFilterPass(block, part.when)) {
                        continue;
                    }
                }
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

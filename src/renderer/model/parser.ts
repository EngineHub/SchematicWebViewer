import deepmerge from 'deepmerge';

import type { ResourceLoader } from '../../resource/resourceLoader.ts';
import type { BlockModel, BlockStateDefinition } from './types.ts';
import { getNamespacedResourcePath } from './utils.ts';

export async function loadBlockStateDefinition(
    block: string,
    resourceLoader: ResourceLoader
): Promise<BlockStateDefinition> {
    const resource = getNamespacedResourcePath('blockstates', block, '.json');
    const contents = await resourceLoader.getResourceString(resource);
    if (contents === undefined) {
        throw new Error(`Missing blockstate resource: ${resource}`);
    }
    return JSON.parse(contents) as BlockStateDefinition;
}

export async function loadModel(
    modelRef: string,
    resourceLoader: ResourceLoader
): Promise<BlockModel> {
    const resource = getNamespacedResourcePath('models', modelRef, '.json');
    const contents = await resourceLoader.getResourceString(resource);
    if (contents === undefined) {
        throw new Error(`Missing model resource: ${resource}`);
    }
    let model = JSON.parse(contents) as BlockModel;

    if (model.parent) {
        const parent = await loadModel(model.parent, resourceLoader);
        if (model['elements'] && parent['elements']) {
            delete parent['elements'];
        }
        model = deepmerge(parent, model);
        delete model.parent;
    }

    return model;
}

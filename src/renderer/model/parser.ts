import deepmerge from 'deepmerge';

import type { ResourceLoader } from '../../resource/resourceLoader.ts';
import type { BlockModel, BlockStateDefinition } from './types.ts';
import { getNamespacedResourcePath } from './utils.ts';

const modelCacheByResourceLoader = new WeakMap<
    ResourceLoader,
    Map<string, Promise<BlockModel>>
>();

export function clearModelCache(resourceLoader: ResourceLoader): void {
    modelCacheByResourceLoader.get(resourceLoader)?.clear();
}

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
    let cache = modelCacheByResourceLoader.get(resourceLoader);
    if (!cache) {
        cache = new Map();
        modelCacheByResourceLoader.set(resourceLoader, cache);
    }

    const getCachedModel = (resourceName: string): Promise<BlockModel> => {
        const modelResource = getNamespacedResourcePath(
            'models',
            resourceName,
            '.json'
        );
        const cached = cache.get(modelResource);
        if (cached) {
            return cached;
        }

        const result = (async () => {
            const contents =
                await resourceLoader.getResourceString(modelResource);
            if (contents === undefined) {
                throw new Error(`Missing model resource: ${modelResource}`);
            }

            let model = JSON.parse(contents) as BlockModel;
            if (model.parent) {
                const parent = await getCachedModel(model.parent);
                const parentModel = { ...parent };
                if (model.elements && parentModel.elements) {
                    delete parentModel.elements;
                }
                model = deepmerge(parentModel, model);
                delete model.parent;
            }

            return model;
        })();
        cache.set(modelResource, result);
        result.catch(() => {
            if (cache.get(modelResource) === result) {
                cache.delete(modelResource);
            }
        });
        return result;
    };

    // Callers may normalize and edit models while building meshes.
    return deepmerge(await getCachedModel(modelRef), {});
}

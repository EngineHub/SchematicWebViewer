import JSZip from 'jszip';

import type { GetClientJarUrlProps } from '../renderer/types.ts';

const CASSETTE_DECK_URL = `https://services.enginehub.org/cassette-deck/minecraft-versions/find?dataVersion=`;
const URL_1_13 =
    'https://launcher.mojang.com/v1/objects/c0b970952cdd279912da384cdbfc0c26e6c6090b/client.jar';

export async function getClientJarUrlDefault({
    dataVersion,
    corsBypassUrl
}: GetClientJarUrlProps): Promise<string> {
    if (corsBypassUrl === undefined) {
        throw new Error('corsBypassUrl is required');
    }

    const versionManifestFile = await (
        await fetch(`${corsBypassUrl}${CASSETTE_DECK_URL}${dataVersion}`)
    ).json();

    return `${corsBypassUrl}${
        versionManifestFile?.[0]?.clientJarUrl ?? URL_1_13
    }`;
}

export interface ResourceLoader {
    getResourceBlob: (name: string) => Promise<string | undefined>;
    getResourceString: (name: string) => Promise<string | undefined>;
    getDataString: (name: string) => Promise<string | undefined>;
    clearCache: () => void;
    dispose: () => void;
}

async function loadZip(jarUrl: string | string[]) {
    if (Array.isArray(jarUrl)) {
        return await Promise.all(
            jarUrl.map(async url => {
                const zipFile = await (await fetch(url)).blob();
                const zip = await JSZip.loadAsync(zipFile);

                return zip;
            })
        );
    } else {
        const zipFile = await (await fetch(jarUrl)).blob();
        const zip = await JSZip.loadAsync(zipFile);

        return zip;
    }
}

function getNamespacedPath(root: 'assets' | 'data', name: string): string {
    const namespaceSeparator = name.indexOf(':');
    if (namespaceSeparator === -1) {
        return `${root}/minecraft/${name}`;
    }

    return `${root}/${name.slice(0, namespaceSeparator)}/${name.slice(namespaceSeparator + 1)}`;
}

export async function getResourceLoader(
    jarUrl: string | string[]
): Promise<ResourceLoader> {
    const zip = await loadZip(jarUrl);

    const stringCache = new Map<string, Promise<string | undefined>>();
    const dataStringCache = new Map<string, Promise<string | undefined>>();
    const blobCache = new Map<string, Promise<string | undefined>>();
    const objectUrls = new Set<string>();
    let isDisposed = false;

    const getResourceBlob = (name: string) => {
        const cached = blobCache.get(name);
        if (cached) {
            return cached;
        }

        const result = (async () => {
            let data: Blob | undefined;
            if (Array.isArray(zip)) {
                for (const zipFile of zip) {
                    data = await zipFile
                        .file(getNamespacedPath('assets', name))
                        ?.async('blob');
                    if (data) {
                        break;
                    }
                }
            } else {
                data = await zip
                    .file(getNamespacedPath('assets', name))
                    ?.async('blob');
            }
            if (!data) {
                return undefined;
            }
            if (isDisposed) {
                throw new Error('Cannot create a resource URL after disposal');
            }
            const url = URL.createObjectURL(data);
            objectUrls.add(url);
            return url;
        })();
        blobCache.set(name, result);
        result.catch(() => {
            if (blobCache.get(name) === result) {
                blobCache.delete(name);
            }
        });
        return result;
    };

    const getResourceString = (name: string) => {
        const cached = stringCache.get(name);
        if (cached) {
            return cached;
        }

        const result = (async () => {
            let data: string | undefined;
            if (Array.isArray(zip)) {
                for (const zipFile of zip) {
                    data = await zipFile
                        .file(getNamespacedPath('assets', name))
                        ?.async('string');
                    if (data) {
                        break;
                    }
                }
            } else {
                data = await zip
                    .file(getNamespacedPath('assets', name))
                    ?.async('string');
            }
            return data;
        })();
        stringCache.set(name, result);
        result.catch(() => {
            if (stringCache.get(name) === result) {
                stringCache.delete(name);
            }
        });
        return result;
    };

    const getDataString = (name: string) => {
        const cached = dataStringCache.get(name);
        if (cached) {
            return cached;
        }

        const result = (async () => {
            let data: string | undefined;
            if (Array.isArray(zip)) {
                for (const zipFile of zip) {
                    data = await zipFile
                        .file(getNamespacedPath('data', name))
                        ?.async('string');
                    if (data) {
                        break;
                    }
                }
            } else {
                data = await zip
                    .file(getNamespacedPath('data', name))
                    ?.async('string');
            }
            return data;
        })();
        dataStringCache.set(name, result);
        result.catch(() => {
            if (dataStringCache.get(name) === result) {
                dataStringCache.delete(name);
            }
        });
        return result;
    };

    const clearCache = () => {
        stringCache.clear();
        dataStringCache.clear();
        blobCache.clear();
    };

    const dispose = () => {
        isDisposed = true;
        for (const url of objectUrls) {
            URL.revokeObjectURL(url);
        }
        objectUrls.clear();
        clearCache();
    };

    return {
        getResourceBlob,
        getResourceString,
        getDataString,
        clearCache,
        dispose
    };
}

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

    const stringCache = new Map<string, string | undefined>();
    const dataStringCache = new Map<string, string | undefined>();
    const blobCache = new Map<string, string | undefined>();

    const getResourceBlob = async (name: string) => {
        if (blobCache.has(name)) {
            return blobCache.get(name);
        } else {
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
                blobCache.set(name, undefined);
                return undefined;
            }
            const url = URL.createObjectURL(data);
            blobCache.set(name, url);
            return url;
        }
    };

    const getResourceString = async (name: string) => {
        if (stringCache.has(name)) {
            return stringCache.get(name);
        } else {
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
            stringCache.set(name, data);
            return data;
        }
    };

    const getDataString = async (name: string) => {
        if (dataStringCache.has(name)) {
            return dataStringCache.get(name);
        }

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
        dataStringCache.set(name, data);
        return data;
    };

    const clearCache = () => {
        stringCache.clear();
        dataStringCache.clear();
        blobCache.clear();
    };

    return {
        getResourceBlob,
        getResourceString,
        getDataString,
        clearCache
    };
}

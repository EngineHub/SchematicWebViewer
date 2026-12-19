import { Color4 } from '@babylonjs/core';

import type { Biome } from '@enginehub/schematicjs';

import type { ResourceLoader } from '../../resource/resourceLoader.ts';
import { TINT_COLOR, WATER_COLOR, WHITE_COLOR } from './constants.ts';
import { loadTextureImage } from './texture.ts';
import type { BiomeTintColors } from './types.ts';
import {
    getNamespacedResourcePath,
    normalizeResourceLocation
} from './utils.ts';

interface ColorMap {
    width: number;
    height: number;
    data: Uint8ClampedArray;
}

type GrassColorModifier = (color: Color4) => Color4;

function colorFromRgb(r: number, g: number, b: number): Color4 {
    return new Color4(r / 255, g / 255, b / 255, 1);
}

function colorFromRgbValue(value: unknown): Color4 | undefined {
    if (
        Array.isArray(value) &&
        value.length === 3 &&
        value.every(
            component =>
                typeof component === 'number' &&
                Number.isFinite(component) &&
                component >= 0 &&
                component <= 1
        )
    ) {
        return new Color4(value[0], value[1], value[2], 1);
    }

    let packedRgb: number;
    if (typeof value === 'string') {
        if (!/^#[0-9a-f]{6}$/i.test(value)) {
            return undefined;
        }
        packedRgb = Number.parseInt(value.slice(1), 16);
    } else if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 0xffffff
    ) {
        packedRgb = value;
    } else {
        return undefined;
    }

    return colorFromRgb(
        (packedRgb >> 16) & 0xff,
        (packedRgb >> 8) & 0xff,
        packedRgb & 0xff
    );
}

const GRASS_COLOR_MODIFIERS: Readonly<Record<string, GrassColorModifier>> = {
    none: color => color.clone(),
    dark_forest: color =>
        colorFromRgb(
            Math.floor((color.r * 255) / 2),
            Math.floor((color.g * 255) / 2),
            Math.floor((color.b * 255) / 2)
        ),
    swamp: () => colorFromRgb(0x6a, 0x70, 0x39)
};

function sampleColorMap(
    colorMap: ColorMap | undefined,
    temperature: number,
    downfall: number
): Color4 | undefined {
    if (!colorMap || !colorMap.width || !colorMap.height) {
        return undefined;
    }

    const clampedTemperature = Math.max(0, Math.min(1, temperature));
    const humidity = Math.max(0, Math.min(1, downfall)) * clampedTemperature;
    const x = Math.floor((1 - clampedTemperature) * (colorMap.width - 1));
    const y = Math.floor((1 - humidity) * (colorMap.height - 1));
    const offset = (y * colorMap.width + x) * 4;

    return colorFromRgb(
        colorMap.data[offset],
        colorMap.data[offset + 1],
        colorMap.data[offset + 2]
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createBiomeTintResolver(resourceLoader: ResourceLoader) {
    const biomeCache = new Map<string, Promise<BiomeTintColors>>();
    const colorMapCache = new Map<string, Promise<ColorMap | undefined>>();

    function getFallbackTintColors(): BiomeTintColors {
        return {
            grass: TINT_COLOR.clone(),
            foliage: TINT_COLOR.clone(),
            dryFoliage: WHITE_COLOR.clone(),
            water: WATER_COLOR.clone()
        };
    }

    function getColorMap(name: string): Promise<ColorMap | undefined> {
        const cached = colorMapCache.get(name);
        if (cached) {
            return cached;
        }

        const result = (async () => {
            const textureUrl = await resourceLoader.getResourceBlob(
                getNamespacedResourcePath('textures/colormap', name, '.png')
            );
            if (!textureUrl) {
                return undefined;
            }

            const image = await loadTextureImage(textureUrl);
            try {
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const context = canvas.getContext('2d', {
                    willReadFrequently: true
                });
                if (!context) {
                    throw new Error(
                        `Unable to create a canvas for the ${name} biome colormap`
                    );
                }

                context.drawImage(image, 0, 0);
                const { width, height, data } = context.getImageData(
                    0,
                    0,
                    image.width,
                    image.height
                );
                return { width, height, data };
            } finally {
                image.close();
            }
        })();

        colorMapCache.set(name, result);
        result.catch(() => {
            if (colorMapCache.get(name) === result) {
                colorMapCache.delete(name);
            }
        });
        return result;
    }

    async function loadBiomeTintColors(
        biomeId: string
    ): Promise<BiomeTintColors> {
        const definitionPath = getNamespacedResourcePath(
            'worldgen/biome',
            biomeId,
            '.json'
        );
        const contents = await resourceLoader.getDataString(definitionPath);
        if (contents === undefined) {
            return getFallbackTintColors();
        }

        const parsed: unknown = JSON.parse(contents);
        if (!isRecord(parsed)) {
            throw new Error(
                `Biome definition ${definitionPath} must be an object`
            );
        }
        const effects = isRecord(parsed.effects) ? parsed.effects : {};
        const temperature =
            typeof parsed.temperature === 'number' ? parsed.temperature : 0.8;
        const downfall =
            typeof parsed.downfall === 'number' ? parsed.downfall : 0.4;

        const explicitGrass = colorFromRgbValue(effects.grass_color);
        const explicitFoliage = colorFromRgbValue(effects.foliage_color);
        const explicitDryFoliage = colorFromRgbValue(effects.dry_foliage_color);
        const [grassMap, foliageMap, dryFoliageMap] = await Promise.all([
            explicitGrass ? undefined : getColorMap('grass'),
            explicitFoliage ? undefined : getColorMap('foliage'),
            explicitDryFoliage ? undefined : getColorMap('dry_foliage')
        ]);

        const baseGrass =
            explicitGrass ??
            sampleColorMap(grassMap, temperature, downfall) ??
            TINT_COLOR.clone();
        const grassColorModifier =
            typeof effects.grass_color_modifier === 'string'
                ? GRASS_COLOR_MODIFIERS[effects.grass_color_modifier]
                : undefined;

        return {
            grass: grassColorModifier?.(baseGrass) ?? baseGrass,
            foliage:
                explicitFoliage ??
                sampleColorMap(foliageMap, temperature, downfall) ??
                TINT_COLOR.clone(),
            dryFoliage:
                explicitDryFoliage ??
                sampleColorMap(dryFoliageMap, temperature, downfall) ??
                WHITE_COLOR.clone(),
            water: colorFromRgbValue(effects.water_color) ?? WATER_COLOR.clone()
        };
    }

    return {
        getTintColors(biome: Biome | undefined): Promise<BiomeTintColors> {
            if (!biome) {
                return Promise.resolve(getFallbackTintColors());
            }

            const biomeId = normalizeResourceLocation(biome.type);
            const cached = biomeCache.get(biomeId);
            if (cached) {
                return cached;
            }

            const result = loadBiomeTintColors(biomeId);
            biomeCache.set(biomeId, result);
            result.catch(() => {
                if (biomeCache.get(biomeId) === result) {
                    biomeCache.delete(biomeId);
                }
            });

            return result;
        }
    };
}

export type TextureAlphaMode = 'opaque' | 'cutout' | 'blend';

export async function loadTextureImage(url: string): Promise<ImageBitmap> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(
            `Failed to read texture image: ${response.status} ${response.statusText}`
        );
    }

    return createImageBitmap(await response.blob());
}

/**
 * Determine the alpha mode of the image. This refers to whether it's opaque (no transparency),
 * cutout (some alpha=0 pixels), or blend (some alpha values between 0 and 255).
 *
 * @param imageData The image data to inspect.
 * @param current The currently set alpha mode.
 * @returns The determined alpha mode of the image.
 */
export function getImageDataAlphaMode(
    imageData: ImageData,
    current: TextureAlphaMode
): TextureAlphaMode {
    if (current === 'blend') {
        return current;
    }

    let hasTransparentPixels = current !== 'opaque';
    for (let i = 3; i < imageData.data.length; i += 4) {
        const alpha = imageData.data[i];
        if (alpha !== 0 && alpha !== 255) {
            return 'blend';
        }
        if (alpha === 0) {
            hasTransparentPixels = true;
        }
    }

    return hasTransparentPixels ? 'cutout' : 'opaque';
}

export async function getTextureAlphaMode(
    url: string
): Promise<TextureAlphaMode> {
    const image = await loadTextureImage(url);
    try {
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d', {
            willReadFrequently: true
        });
        if (!context) {
            throw new Error(
                'Unable to create a canvas context for texture alpha inspection'
            );
        }

        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, image.width, image.height);
        return getImageDataAlphaMode(pixels, 'opaque');
    } finally {
        image.close();
    }
}

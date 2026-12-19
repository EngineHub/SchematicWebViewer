import { getImageDataAlphaMode, type TextureAlphaMode } from './texture.ts';

export interface TextureAnimationFrame {
    index: number;
    time: number;
}

export interface TextureAnimation {
    width: number;
    height: number;
    frames: TextureAnimationFrame[];
    interpolate: boolean;
}

export function parseTextureAnimation(
    contents: string,
    imageWidth: number,
    imageHeight: number
): TextureAnimation | undefined {
    const metadata: unknown = JSON.parse(contents);
    if (typeof metadata !== 'object' || metadata === null) {
        throw new Error('Texture metadata must be an object');
    }
    const animationMetadata = (metadata as { animation?: unknown }).animation;
    if (animationMetadata === undefined) {
        return undefined;
    }
    if (
        typeof animationMetadata !== 'object' ||
        animationMetadata === null ||
        Array.isArray(animationMetadata)
    ) {
        throw new Error('Texture animation metadata must be an object');
    }

    const animation = animationMetadata as Record<string, unknown>;
    const frameWidth = animation.width ?? imageWidth;
    const frameHeight = animation.height ?? frameWidth;
    if (
        typeof frameWidth !== 'number' ||
        !Number.isInteger(frameWidth) ||
        frameWidth <= 0 ||
        typeof frameHeight !== 'number' ||
        !Number.isInteger(frameHeight) ||
        frameHeight <= 0 ||
        imageWidth % frameWidth !== 0 ||
        imageHeight % frameHeight !== 0
    ) {
        throw new Error(
            `Invalid texture animation frame size for ${imageWidth}x${imageHeight} image`
        );
    }

    const defaultTime = animation.frametime ?? 1;
    if (
        typeof defaultTime !== 'number' ||
        !Number.isInteger(defaultTime) ||
        defaultTime <= 0
    ) {
        throw new Error(
            'Texture animation frametime must be a positive integer'
        );
    }

    const frameCount = (imageWidth / frameWidth) * (imageHeight / frameHeight);
    const frames = animation.frames;
    let parsedFrames: TextureAnimationFrame[];
    if (frames === undefined) {
        parsedFrames = Array.from({ length: frameCount }, (_, index) => ({
            index,
            time: defaultTime
        }));
    } else {
        if (!Array.isArray(frames) || frames.length === 0) {
            throw new Error(
                'Texture animation frames must be a non-empty array'
            );
        }
        parsedFrames = frames.map(frame => {
            let index: unknown;
            let time: unknown = defaultTime;
            if (typeof frame === 'number') {
                index = frame;
            } else if (
                typeof frame === 'object' &&
                frame !== null &&
                !Array.isArray(frame)
            ) {
                const frameObject = frame as Record<string, unknown>;
                index = frameObject.index;
                time = frameObject.time ?? defaultTime;
            }

            if (
                typeof index !== 'number' ||
                !Number.isInteger(index) ||
                index < 0 ||
                index >= frameCount ||
                typeof time !== 'number' ||
                !Number.isInteger(time) ||
                time <= 0
            ) {
                throw new Error('Invalid texture animation frame entry');
            }
            return { index, time };
        });
    }

    if (
        animation.interpolate !== undefined &&
        typeof animation.interpolate !== 'boolean'
    ) {
        throw new Error('Texture animation interpolate must be a boolean');
    }

    return {
        width: frameWidth,
        height: frameHeight,
        frames: parsedFrames,
        interpolate: animation.interpolate === true
    };
}

function getFrameRectangle(
    image: ImageBitmap,
    animation: TextureAnimation,
    frameIndex: number
): [number, number, number, number] {
    const columns = image.width / animation.width;
    return [
        (frameIndex % columns) * animation.width,
        Math.floor(frameIndex / columns) * animation.height,
        animation.width,
        animation.height
    ];
}

export function getAnimationAlphaMode(
    image: ImageBitmap,
    animation: TextureAnimation,
    includeAllFrames: boolean
): TextureAlphaMode {
    const canvas = document.createElement('canvas');
    canvas.width = animation.width;
    canvas.height = animation.height;
    const context = canvas.getContext('2d', {
        willReadFrequently: true
    });
    if (!context) {
        throw new Error(
            'Unable to create a canvas context for texture alpha inspection'
        );
    }

    const frameIndices = includeAllFrames
        ? [...new Set(animation.frames.map(frame => frame.index))]
        : [animation.frames[0].index];
    let alphaMode: TextureAlphaMode = 'opaque';
    let firstFramePixels: Uint8ClampedArray | undefined;
    for (const frameIndex of frameIndices) {
        const [x, y, width, height] = getFrameRectangle(
            image,
            animation,
            frameIndex
        );
        context.clearRect(0, 0, width, height);
        context.drawImage(image, x, y, width, height, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height);
        alphaMode = getImageDataAlphaMode(pixels, alphaMode);
        if (alphaMode === 'blend') {
            return alphaMode;
        }
        if (includeAllFrames && animation.interpolate) {
            if (firstFramePixels) {
                for (let pixel = 3; pixel < pixels.data.length; pixel += 4) {
                    if (firstFramePixels[pixel] !== pixels.data[pixel]) {
                        return 'blend';
                    }
                }
            } else {
                firstFramePixels = pixels.data;
            }
        }
    }
    return alphaMode;
}

export function drawTextureAnimationFrame(
    context: CanvasRenderingContext2D,
    image: ImageBitmap,
    animation: TextureAnimation,
    frameIndex: number,
    nextFrameIndex?: number,
    interpolation = 0
): void {
    const [x, y, width, height] = getFrameRectangle(
        image,
        animation,
        animation.frames[frameIndex].index
    );
    context.clearRect(0, 0, width, height);

    if (nextFrameIndex !== undefined && interpolation > 0) {
        const [nextX, nextY] = getFrameRectangle(
            image,
            animation,
            animation.frames[nextFrameIndex].index
        );
        context.globalCompositeOperation = 'copy';
        context.globalAlpha = 1 - interpolation;
        context.drawImage(image, x, y, width, height, 0, 0, width, height);
        context.globalCompositeOperation = 'lighter';
        context.globalAlpha = interpolation;
        context.drawImage(
            image,
            nextX,
            nextY,
            width,
            height,
            0,
            0,
            width,
            height
        );
        context.globalCompositeOperation = 'source-over';
        context.globalAlpha = 1;
        return;
    }

    context.globalCompositeOperation = 'copy';
    context.drawImage(image, x, y, width, height, 0, 0, width, height);
    context.globalCompositeOperation = 'source-over';
}

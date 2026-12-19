# SchematicWebViewer

[![npm version](https://img.shields.io/npm/v/@enginehub/schematicwebviewer)](https://npmjs.com/package/@enginehub/schematicwebviewer)

An NPM package to facilitate importing and viewing of modern Minecraft schematics.

Based on a ThreeJS library of the same name by [cpdt](https://github.com/cpdt).

## Usage

This library requires a **complete** Minecraft resource pack in order to function. This means a resource pack that include **all** models, blockstates, and textures. As most resource packs only include what they have changed, they do not fit this criteria. Luckily, the Minecraft client jar file is formatted in the same way as a resource pack.

To use this on your site, create a canvas element in your HTML that is able to be queried in the JavaScript.

```html
<canvas id="schematicRenderer" width="500" height="500"></canvas>
```

```javascript
import { createRendererAndLoad } from '@enginehub/schematicwebviewer';

const renderer = await createRendererAndLoad(
    document.querySelector('#schematicRenderer'),
    SCHEMATIC_FILE,
    {
        size: { width: 500, height: 500 },
        renderArrow: false,
        renderBars: false,
        corsBypassUrl: 'https://url-to-cors-anywhere/'
    }
);
// Update the renderer size (typically done dynamically for responsive layouts)
renderer.setSize(800, 600);
// When the renderer is no longer needed:
renderer.destroy();
```

The `create*` functions takes a few options. The first argument is the canvas element to render to.

The second argument takes the schematic file, which can either be in an already loaded form, or a gzipped base64 string.

### Rendering an already-loaded schematic

Use `createRenderer(canvas, schematic, options)` to render a `Schematic` object
already loaded or created with [SchematicJS](https://github.com/EngineHub/SchematicJS).
The object is used directly, without encoding, compression, or NBT parsing.

```javascript
import { createRenderer } from '@enginehub/schematicwebviewer';

const renderer = await createRenderer(canvas, schematic, {
    corsBypassUrl: 'https://url-to-cors-anywhere/'
});
```

### Loading an encoded schematic

Use `createRendererAndLoad(canvas, base64, options)` to decode a Base64-encoded,
gzip-compressed schematic file and render it. The schematic format must be
supported by SchematicJS. Decoding and loading errors reject the returned promise.

### Options

The final argument is an options object that allows configuring various settings about how the schematic is rendered. The following properties are on the object,

```typescript
interface SchematicRenderOptions {
    /**
     * The size of the rendering surface
     */
    size?: { width: number; height: number };
    /**
     * A url of a cors-anywhere instance to allow access to MC server jars. Required by the default `getClientJarUrl` function
     */
    corsBypassUrl?: string;
    /**
     * A function that returns the url of the client jar to use. Defaults to using the EngineHub Cassette Deck service
     */
    getClientJarUrl?: (props: GetClientJarUrlProps) => Promise<string>;
    /**
     * A list of resource pack URLs in priority order. Mod jars can also be provided to include mod content.
     */
    resourcePacks?: string[];
    /**
     * Whether a grid should be rendered
     */
    renderBars?: boolean;
    /**
     * Whether an arrow to show direction should be rendered
     */
    renderArrow?: boolean;
    /**
     * Whether the view should automatically rotate when not being dragged by the user
     */
    orbit?: boolean;
    /**
     * The speed at which the view should orbit (default: 0.02)
     */
    orbitSpeed?: number;
    /**
     * Graphical settings that affect the long-term renderer, not just creation of the scene.
     */
    graphics?: {
        /**
         * Whether antialiasing should be enabled
         */
        antiAliasing?: boolean;
        /**
         * Whether screen-space ambient occlusion (SSAO) should be enabled. This has a performance cost.
         */
        ambientOcclusion?: boolean;
        /**
         * Texture filtering mode. Nearest neighbor preserves pixel art, and is the default. Linear blends and might be better for highres texture packs.
         */
        textureFiltering?: 'nearest' | 'linear';
        /**
         * Whether animated textures should play their animations. Shows first frame when disabled.
         */
        animatedTextures?: boolean;
    };
    /**
     * Background color of the canvas (default: 0xffffff), or if it should be transparent
     */
    backgroundColor?: number | 'transparent';
    /**
     * Whether to enable further debug information
     */
    debug?: boolean;
    /**
     * Only update the view when {@link SchematicHandles#render} is called. This is useful if you want to control the rendering yourself
     */
    disableAutoRender?: boolean;
}
```

### Notes on Cors-Anywhere

Due to the way this works, it must have access to a Minecraft jar file. As redistribution of this file would be a breach of the license, and Mojang uses CORS on their download site, a cors-anywhere instance must be used to allow access to these jar files.

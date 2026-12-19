import { readFile, writeFile } from 'node:fs/promises';

/**
 * This script takes in a WorldEdit blocks.version.json file and outputs the non-occluding block list.
 */
async function doTheFilter() {
    const data = JSON.parse(
        await readFile(new URL('blocks.json', import.meta.url))
    );

    const nonOccluding = data
        .filter(
            bl =>
                bl.material.fullCube === false ||
                bl.material.opaque === false ||
                bl.id.includes('_stair')
        )
        .map(bl => bl.id.replace('minecraft:', ''));
    // MC has renamed this to short_grass; it's common enough to special case for old schematics.
    nonOccluding.push('grass');
    // This has renamed to 'dirt_path'
    nonOccluding.push('grass_path');

    await writeFile(
        new URL('../src/renderer/nonOccluding.json', import.meta.url),
        JSON.stringify(nonOccluding)
    );
}

doTheFilter().catch(console.error);

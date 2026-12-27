import { toolRegistry } from '../registry.js';
import { tool as listDocTree } from './list-doc-tree.js';
import { tool as listDailynote } from './list-dailynote.js';
import { tool as getBlockInfo } from './get-block-info.js';
import { tool as getBlockContent } from './get-block-content.js';
import { tool as bruteEdit } from './brute-edit.js';
import { tool as locateBlock } from './locate-block.js';
import { tool as checkpointDoc } from './checkpoint-doc.js';
import { tool as searchBacklinks } from './search-backlinks.js';
import { tool as updateBlock } from './update-block.js';
import { tool as patch } from './patch.js';
import { tool as insertAsset } from './insert-asset.js';
import { tool as getAsset } from './get-asset.js';

const tools = [
    listDocTree,
    listDailynote,
    getBlockInfo,
    getBlockContent,
    bruteEdit,
    locateBlock,
    checkpointDoc,
    searchBacklinks,
    updateBlock,
    patch,
    insertAsset,
    getAsset
];
for (const tool of tools) {
    toolRegistry.register(tool);
}

export { tools };

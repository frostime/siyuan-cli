import type { ToolSchema } from '@/shared/schema.js';
import { posix, win32 } from 'node:path';
import { isRecord } from '@/shared/output.js';
import {
    assertOutFileWritable,
    writeDownloadedFile
} from '@/shared/download-output.js';
import type { DownloadResult } from '@/shared/client.js';

/**
 * Normalize an asset path to the `assets/<name>` form. Accepts the shapes
 * asset paths appear in documents, retaining the `?box=<id>` notebook selector.
 * Returns null for anything outside the
 * assets root (notebook paths, parent traversal, absolute paths, drive letters).
 */
export function normalizeAssetPath(raw: string): string | null {
    let p = raw.trim().replace(/\\/g, '/');
    const queryStart = p.indexOf('?');
    const query = queryStart >= 0 ? new URLSearchParams(p.slice(queryStart + 1)) : undefined;
    const box = query?.get('box');
    if (box && !/^\d{14}-[0-9a-z]{7}$/.test(box)) return null;
    if (queryStart >= 0) p = p.slice(0, queryStart);
    if (p.startsWith('/')) p = p.slice(1);
    if (p === '' || /^[a-zA-Z]:/.test(p)) return null;
    const segments = p.split('/');
    if (segments[0] !== 'assets') return null;
    if (segments.length < 2 || segments.some((s) => s === '' || s === '.' || s === '..')) {
        return null;
    }
    return segments.join('/') + (box ? `?box=${box}` : '');
}

/** Compare paths on the kernel host; never open a remote absolute path locally. */
export function assetWorkspacePath(workspaceDir: string, absoluteAssetPath: string): string {
    const paths = /^[a-z]:[\\/]|^\\\\/i.test(workspaceDir) ? win32 : posix;
    if (!paths.isAbsolute(workspaceDir) || !paths.isAbsolute(absoluteAssetPath)) throw new Error('Kernel asset resolution must return absolute paths.');
    const relative = paths.relative(workspaceDir, absoluteAssetPath).replace(/\\/g, '/');
    const parts = relative.split('/');
    const inAssets = parts[0] === 'data' && (parts[1] === 'assets' || /^\d{14}-[0-9a-z]{7}$/.test(parts[1] ?? '') && parts.slice(2, -1).includes('assets'));
    if (!inAssets || parts.includes('..') || paths.isAbsolute(relative)) throw new Error('Resolved asset is outside ordinary workspace asset directories; encrypted assets are not supported.');
    return relative;
}

export const tool: ToolSchema = {
    id: 'get-asset',
    summary: 'Download a workspace asset to a local file',
    description: 'Resolves global, notebook and document-local assets through the kernel. Text prints to stdout by default. Plain assets/... paths read data/assets/... directly; ?box= and non-global asset paths require system.getWorkspaceInfo on a writable kernel. Resolution can hydrate cloud placeholders, including during dry-run; dry-run skips the final file transfer. Encrypted notebook assets are not accessible through this tool.',
    tags: ['read'],    operation: 'read',

    classification: {
        action: 'read',
        domain: 'storage',
        cardinality: 'single'
    },
    input: {
        type: 'object',
        required: ['assetPath'],
        additionalProperties: false,
        properties: {
            assetPath: {
                type: 'string',
                description:
                    'Document asset path, e.g. assets/foo.png. A trailing ?box=<notebook-id> is retained for kernel resolution.'
            },
            outFile: {
                type: 'string',
                description:
                    'Save output to this file (overwrite requires --yes); without it, binary content goes to a temp file'
            }
        }
    },
    cli: {
        guideline: 'For other workspace files, use siyuan-cli api file.getFile with a workspace-relative path (e.g. data/...).',
        examples: [
            {
                command:
                    'siyuan-cli tool get-asset --assetPath assets/foo-20240922152051-7dpjfpv.png',
                description: 'Binary asset → temp file, path and sha256 printed'
            },
            {
                command:
                    'siyuan-cli tool get-asset --assetPath assets/foo-20240922152051-7dpjfpv.png --outFile ./foo.png',
                description: 'Save the asset to a local path (overwrite requires --yes)'
            },
            {
                command:
                    'siyuan-cli tool get-asset --assetPath assets/note.md --dry-run',
                description: 'Preview resolved path without transferring'
            }
        ]
    },
    run: async (ctx, input) => {
        const { assetPath: rawAssetPath, outFile } = input as {
            assetPath: string;
            outFile?: string;
        };

        if (typeof rawAssetPath !== 'string' || rawAssetPath === '') {
            throw new Error('--assetPath must be a non-empty asset path.');
        }
        const assetPath = normalizeAssetPath(rawAssetPath);
        if (assetPath === null) {
            throw new Error(
                `--assetPath must be an asset path starting with assets/ ` +
                    `(e.g. "assets/foo.png"); got: ${rawAssetPath}`
            );
        }

        if (outFile !== undefined) {
            assertOutFileWritable(outFile, ctx.args.yes === true);
        }

        let kernelPath: string;
        let result: unknown;
        if (!assetPath.includes('?')) {
            const directPath = `data/${assetPath}`;
            try {
                result = await ctx.callEndpoint('file.getFile', { path: directPath });
                kernelPath = directPath;
            } catch (error) {
                const isFileNotFound =
                    isRecord(error) &&
                    error['errorType'] === 'KERNEL_ERROR' &&
                    ((isRecord(error['details']) && error['details']['kernelCode'] === 404) ||
                        /no such file|not found|does not exist/i.test(
                            typeof error['message'] === 'string' ? error['message'] : ''
                        ));
                if (!isFileNotFound) throw error;
                const absolutePath = await ctx.callEndpoint<string>('asset.resolveAssetPath', { path: assetPath });
                const workspaceDir = ctx.workspaceDir ?? (await ctx.callEndpoint<{ workspaceDir: string }>('system.getWorkspaceInfo', {})).workspaceDir;
                kernelPath = assetWorkspacePath(workspaceDir, absolutePath);
                result = await ctx.callEndpoint('file.getFile', { path: kernelPath });
            }
        } else {
            const absolutePath = await ctx.callEndpoint<string>('asset.resolveAssetPath', { path: assetPath });
            const workspaceDir = ctx.workspaceDir ?? (await ctx.callEndpoint<{ workspaceDir: string }>('system.getWorkspaceInfo', {})).workspaceDir;
            kernelPath = assetWorkspacePath(workspaceDir, absolutePath);
            result = await ctx.callEndpoint('file.getFile', { path: kernelPath });
        }

        if (isRecord(result) && result['dryRun'] === true) {
            return {
                content:
                    `[dry-run] Would fetch ${assetPath} ` +
                    `${outFile ? `and save to ${outFile}` : '(output routed by content type)'}.`,
                details: {
                    dryRun: true,
                    assetPath,
                    kernelPath,
                    outFile: outFile ?? null
                }
            };
        }

        const output = await writeDownloadedFile({
            download: result as DownloadResult,
            fileName: assetPath.split('?')[0]!,
            kernelPath,
            outFile,
            jsonMode: ctx.args.print === 'json'
        });
        return { content: output.compact, details: output.data };
    }
};

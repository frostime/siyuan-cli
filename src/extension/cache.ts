import {
    existsSync,
    readFileSync,
    statSync,
    writeFileSync
} from 'node:fs';
import { basename } from 'pathe';
import type {
    CliBehavior,
    AuthoredEndpointClassification,
    EndpointSchema,
    FormatStrategy,
    JSONSchema,
    JSONSchemaProperty,
    PayloadTargetSpec,
    ToolClassification,
    ToolSchema,
    ToolTag
} from '../shared/schema.js';

export const CACHE_VERSION = 2;

export interface SchemaCacheEnvelope<T> {
    _version: number;
    _meta: {
        sourceFile: string;
        cachedAt: string;
    };
    data: T;
}

export interface ToolSchemaCache {
    id: string;
    summary: string;
    description?: string;
    tags?: ToolTag[];
    operation?: ToolSchema['operation'];
    classification?: ToolClassification;
    guard?: { payloadTargets?: PayloadTargetSpec[] };
    input: JSONSchema;
    output?: JSONSchemaProperty;
    cli?: CliBehavior;
}

export interface EndpointSchemaCache {
    endpoint: string;
    summary: string;
    description?: string;
    payload: JSONSchema;
    operation?: EndpointSchema['operation'];
    globalRead?: boolean;
    classification?: AuthoredEndpointClassification;
    minKernelVersion?: string;
    guard?: {
        payloadTargets?: PayloadTargetSpec[];
        response?: {
            itemsAt: string;
            fieldMap: Record<string, string>;
        };
    };
    cli?: CliBehavior;
    formatStrategy?: FormatStrategy;
    multipart?: { fileFields: string[] };
}

export type CacheStatus = 'cached' | 'stale' | 'uncached' | 'incompatible';

export interface ReadSchemaCacheResult<T> {
    status: CacheStatus;
    cachePath: string;
    envelope?: SchemaCacheEnvelope<T>;
    data?: T;
    error?: string;
}

export function getSchemaCachePath(source: string): string {
    return source.replace(/\.(ts|mjs)$/i, '.schema.json');
}

export function extractToolCacheData(tool: ToolSchema): ToolSchemaCache {
    return {
        id: tool.id,
        summary: tool.summary,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.tags ? { tags: [...tool.tags] } : {}),
        ...(tool.operation ? { operation: tool.operation } : {}),
        ...(tool.classification ? { classification: tool.classification } : {}),
        ...(tool.guard?.payloadTargets ? { guard: { payloadTargets: tool.guard.payloadTargets } } : {}),
        input: tool.input,
        ...(tool.output ? { output: tool.output } : {}),
        ...(tool.cli ? { cli: tool.cli } : {})
    };
}

export function extractEndpointCacheData(
    schema: EndpointSchema
): EndpointSchemaCache {
    return {
        endpoint: schema.endpoint,
        summary: schema.summary,
        ...(schema.description ? { description: schema.description } : {}),
        payload: schema.payload,
        ...(schema.operation ? { operation: schema.operation } : {}),
        ...(schema.globalRead ? { globalRead: schema.globalRead } : {}),
        ...(schema.classification ? { classification: schema.classification } : {}),
        ...(schema.minKernelVersion
            ? { minKernelVersion: schema.minKernelVersion }
            : {}),
        ...(schema.guard
            ? {
                  guard: {
                      ...(schema.guard.payloadTargets
                          ? { payloadTargets: schema.guard.payloadTargets }
                          : {}),
                      ...(schema.guard.response
                          ? {
                                response: {
                                    itemsAt: schema.guard.response.itemsAt,
                                    fieldMap: Object.fromEntries(
                                        Object.entries(
                                            schema.guard.response.fieldMap
                                        ).filter(([, value]) => Boolean(value))
                                    ) as Record<string, string>
                                }
                            }
                          : {})
                  }
              }
            : {}),
        ...(schema.cli ? { cli: schema.cli } : {}),
        ...(schema.formatStrategy
            ? { formatStrategy: schema.formatStrategy }
            : {}),
        ...(schema.multipart ? { multipart: schema.multipart } : {})
    };
}

export function writeSchemaCache(
    source: string,
    schema: ToolSchema | EndpointSchema
): string | undefined {
    const cachePath = getSchemaCachePath(source);
    try {
        const data = 'run' in schema
            ? extractToolCacheData(schema)
            : extractEndpointCacheData(schema);
        const envelope: SchemaCacheEnvelope<typeof data> = {
            _version: CACHE_VERSION,
            _meta: {
                sourceFile: basename(source),
                cachedAt: new Date().toISOString()
            },
            data
        };
        writeFileSync(cachePath, JSON.stringify(envelope, null, 2), 'utf-8');
        return cachePath;
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
            `[ext] Failed to write cache for "${source}": ${message}`
        );
        return undefined;
    }
}

function isEndpointCache(data: unknown): data is EndpointSchemaCache {
    return (
        typeof data === 'object' &&
        data !== null &&
        'endpoint' in data &&
        'classification' in data
    );
}

function hasNormalizedClassification(data: EndpointSchemaCache): boolean {
    const classification = data.classification as unknown as Record<string, unknown>;
    return (
        typeof classification === 'object' &&
        classification !== null &&
        typeof classification['action'] === 'string' &&
        typeof classification['domain'] === 'string'
    );
}

export function readSchemaCache<T>(source: string): ReadSchemaCacheResult<T> {
    const cachePath = getSchemaCachePath(source);
    if (!existsSync(cachePath)) {
        return { status: 'uncached', cachePath };
    }

    let envelope: SchemaCacheEnvelope<T>;
    try {
        envelope = JSON.parse(readFileSync(cachePath, 'utf-8')) as SchemaCacheEnvelope<T>;
    } catch {
        return { status: 'uncached', cachePath };
    }

    if (isEndpointCache(envelope.data) && !hasNormalizedClassification(envelope.data)) {
        return {
            status: 'incompatible',
            cachePath,
            envelope,
            error: 'Extension schema cache is incompatible with the current classification model. Run `siyuan-cli extension cache` to regenerate it.'
        };
    }

    let status: CacheStatus = 'cached';
    if (envelope._version !== CACHE_VERSION) {
        status = 'stale';
    } else {
        try {
            const sourceMtime = statSync(source).mtimeMs;
            const cacheMtime = statSync(cachePath).mtimeMs;
            if (sourceMtime > cacheMtime) {
                status = 'stale';
            }
        } catch {
            status = 'stale';
        }
    }

    return {
        status,
        cachePath,
        envelope,
        data: envelope.data
    };
}

export function buildToolSchemaFromCache(cache: ToolSchemaCache): ToolSchema {
    return {
        id: cache.id,
        summary: cache.summary,
        ...(cache.description ? { description: cache.description } : {}),
        ...(cache.tags ? { tags: cache.tags } : {}),
        ...(cache.classification ? { classification: cache.classification } : {}),
        ...(cache.guard ? { guard: cache.guard } : {}),
        input: cache.input,
        ...(cache.output ? { output: cache.output } : {}),
        ...(cache.cli ? { cli: cache.cli } : {}),
        async run() {
            throw new Error(
                `Tool extension "${cache.id}" was registered from cache only.`
            );
        }
    } as ToolSchema;
}

export function buildEndpointSchemaFromCache(
    cache: EndpointSchemaCache
): EndpointSchema {
    return {
        endpoint: cache.endpoint,
        summary: cache.summary,
        ...(cache.description ? { description: cache.description } : {}),
        payload: cache.payload,
        ...(cache.operation ? { operation: cache.operation } : {}),
        ...(cache.globalRead ? { globalRead: cache.globalRead } : {}),
        ...(cache.classification ? { classification: cache.classification } : {}),
        ...(cache.minKernelVersion
            ? { minKernelVersion: cache.minKernelVersion }
            : {}),
        ...(cache.guard ? { guard: cache.guard } : {}),
        ...(cache.cli ? { cli: cache.cli } : {}),
        ...(cache.formatStrategy
            ? { formatStrategy: cache.formatStrategy }
            : {}),
        ...(cache.multipart ? { multipart: cache.multipart } : {})
    };
}

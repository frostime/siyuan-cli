import { isRecord } from '@/shared/output.js';
import { BlockNotFoundError } from '@/shared/permission.js';
import type { PermissionEngineLike, ResponseFilterContext } from '@/shared/schema.js';

type ErrorItemRef = { id?: string; path?: string; notebook?: string };

/**
 * Filter error-payload items by read permission without letting a permission
 * lookup failure replace the original kernel error. IDs that cannot be
 * resolved (for example from an encrypted notebook database or a lagging SQL
 * index) are treated as not provably visible and omitted.
 */
async function filterVisibleItems<T>(
    items: T[],
    engine: PermissionEngineLike,
    context: ResponseFilterContext,
    extract: (item: T) => ErrorItemRef
): Promise<{ kept: T[]; removed: number }> {
    if (items.length === 0) return { kept: [], removed: 0 };
    try {
        const { kept, removed } = await engine.filterItems(items, extract, context.caller, 'read');
        return { kept, removed };
    } catch (error) {
        if (!(error instanceof BlockNotFoundError)) {
            return { kept: [], removed: items.length };
        }
        const missing = new Set(error.ids);
        const resolvable = items.filter(item => {
            const ref = extract(item);
            return !(ref.id && !ref.notebook && !ref.path && missing.has(ref.id));
        });
        if (resolvable.length === 0) return { kept: [], removed: items.length };
        try {
            const { kept } = await engine.filterItems(resolvable, extract, context.caller, 'read');
            return { kept, removed: items.length - kept.length };
        } catch {
            return { kept: [], removed: items.length };
        }
    }
}

/** Only documented failure fields are exposed, and candidate documents remain read-filtered. */
export async function filterDocumentError(data: unknown, engine: PermissionEngineLike, context: ResponseFilterContext): Promise<unknown> {
    if (!isRecord(data)) return undefined;
    const result: Record<string, unknown> = {};
    if (typeof data.reason === 'string') result.reason = data.reason;
    for (const key of ['cleanIDs', 'unsupportedIDs'] as const) {
        if (!Array.isArray(data[key])) continue;
        const ids = data[key].filter((id): id is string => typeof id === 'string');
        const { kept } = await filterVisibleItems(ids, engine, context, id => ({ id }));
        result[key] = kept;
    }
    if (typeof data.notebook === 'string' && isRecord(data.ambiguity)) {
        const ambiguity = data.ambiguity;
        const candidates = Array.isArray(ambiguity.candidates) ? ambiguity.candidates.filter(isRecord) : [];
        const { kept, removed } = await filterVisibleItems(candidates, engine, context, candidate => ({
            id: typeof candidate.id === 'string' ? candidate.id : undefined,
            path: typeof candidate.path === 'string' ? candidate.path : undefined,
            notebook: typeof candidate.notebook === 'string' ? candidate.notebook : data.notebook as string
        }));
        const visible = kept.map(candidate => {
            const out: Record<string, unknown> = {};
            for (const key of ['id', 'notebook', 'parentID', 'path', 'revision', 'displayPath']) {
                if (typeof candidate[key] === 'string' || candidate[key] === null) out[key] = candidate[key];
            }
            if (isRecord(candidate.title)) out.title = {
                format: candidate.title.format, text: candidate.title.text, empty: candidate.title.empty
            };
            return out;
        });
        const safeAmbiguity: Record<string, unknown> = { candidates: visible };
        for (const key of ['index', 'title', 'parentID', 'time', 'targetRevision', 'candidatesTruncated']) {
            const value = ambiguity[key];
            if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) safeAmbiguity[key] = value;
        }
        if (removed) {
            safeAmbiguity.candidatesFiltered = true;
            context.emitWarning?.({ warning: 'CONTENT_FILTERED', removed });
        }
        result.notebook = data.notebook;
        result.ambiguity = safeAmbiguity;
    }
    return Object.keys(result).length ? result : undefined;
}

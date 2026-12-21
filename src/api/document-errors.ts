import { isRecord } from '@/shared/output.js';
import type { PermissionEngineLike, ResponseFilterContext } from '@/shared/schema.js';

/** Only documented failure fields are exposed, and candidate documents remain read-filtered. */
export async function filterDocumentError(data: unknown, engine: PermissionEngineLike, context: ResponseFilterContext): Promise<unknown> {
    if (!isRecord(data)) return undefined;
    const result: Record<string, unknown> = {};
    if (typeof data.reason === 'string') result.reason = data.reason;
    for (const key of ['cleanIDs', 'unsupportedIDs'] as const) {
        if (!Array.isArray(data[key])) continue;
        const ids = data[key].filter((id): id is string => typeof id === 'string');
        const { kept } = await engine.filterItems(ids, id => ({ id }), context.caller, 'read');
        result[key] = kept;
    }
    if (typeof data.notebook === 'string' && isRecord(data.ambiguity)) {
        const ambiguity = data.ambiguity;
        const candidates = Array.isArray(ambiguity.candidates) ? ambiguity.candidates.filter(isRecord) : [];
        const { kept, removed } = await engine.filterItems(candidates, candidate => ({
            id: typeof candidate.id === 'string' ? candidate.id : undefined,
            path: typeof candidate.path === 'string' ? candidate.path : undefined,
            notebook: typeof candidate.notebook === 'string' ? candidate.notebook : data.notebook as string
        }), context.caller, 'read');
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

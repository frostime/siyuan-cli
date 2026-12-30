/**
 * Shared types for the declarative `tool patch` engine.
 */
import type { OperationKind, PlannedEndpointCall } from '@/shared/schema.js';

export type PatchVerb =
    | 'text'
    | 'set'
    | 'set-container'
    | 'replace'
    | 'before'
    | 'after'
    | 'prepend'
    | 'append'
    | 'delete';

export type PatchFormatHint = 'md' | 'textmark';

export interface ParsedTextOp {
    index: number;
    verb: 'text';
    targetId?: string;
    format?: PatchFormatHint;
    oldText: string;
    newText: string;
    line: number;
}

export interface ParsedSetOp {
    index: number;
    verb: 'set' | 'set-container';
    targetId: string;
    format?: PatchFormatHint;
    content: string;
    line: number;
}

export interface ParsedInsertOp {
    index: number;
    verb: 'before' | 'after' | 'prepend' | 'append';
    targetId: string;
    content: string;
    line: number;
}

export interface ParsedReplaceOp {
    index: number;
    verb: 'replace';
    startId: string;
    endId: string;
    content: string;
    line: number;
}

export interface ParsedDeleteOp {
    index: number;
    verb: 'delete';
    targetId: string;
    line: number;
}

export type ParsedPatchOp =
    | ParsedTextOp
    | ParsedSetOp
    | ParsedReplaceOp
    | ParsedInsertOp
    | ParsedDeleteOp;

export interface PatchIssue {
    opIndex: number;
    verb: PatchVerb | 'parse';
    code: string;
    message: string;
    targetId?: string;
    hint?: string;
    /** Inline textmark source when REQUIRES_TEXTMARK triggers on a small block (<= 2KB). */
    textmarkSource?: string;
    /** Candidate matches when unaddressed `text` is ambiguous. */
    candidates?: Array<{ id: string; type: string; snippet: string; context?: string }>;
}

export interface BlockFingerprint {
    id: string;
    type: string;
    parentId: string;
    previousId: string;
    nextId: string;
    /** Omitted only for document root (`type='d'`), where structural child order is tracked instead. */
    contentHash?: string;
    attrsHash: string;
    /** Physical children & descendants hash recorded for containers/deletes/doc root. */
    descendantIdsHash?: string;
    /** Inbound refs hash for delete / set-container subtrees to detect refs added before confirm. */
    inboundRefHash?: string;
}

export interface ResolvedUpdateOp {
    kind: 'update';
    opIndices: number[];
    targetId: string;
    targetType: string;
    isContainer: boolean;
    writeMode: 'md' | 'textmark';
    /** Pre-write body (in writeMode, trailing block IAL stripped) for post-write delta verification. */
    oldBody: string;
    /** Exact Markdown/textmark string to write via `block.batchUpdateBlock`. */
    newData: string;
    /** Preserved block-level attributes to restore via `attr.batchSetBlockAttrs`. */
    preservedAttrs: Record<string, string>;
    /** Preview diff lines (compact human summary). */
    preview: {
        oldSnippet: string;
        newSnippet: string;
        context?: string;
        replacements?: Array<{ oldText: string; newText: string }>;
        warning?: string;
    };
    /** Whether target was an empty paragraph before update. */
    wasEmptyParagraph: boolean;
}

export interface ResolvedInsertOp {
    kind: 'insert';
    opIndex: number;
    verb: 'before' | 'after' | 'prepend' | 'append';
    targetId: string;
    targetType: string;
    parentId: string;
    parentType: string;
    /** Direct physical children of `parentId` before write (used to verify insert even without returned IDs). */
    preInsertParentChildren: string[];
    data: string;
    preview: {
        locationSummary: string;
        contentSnippet: string;
    };
}

export interface ResolvedDeleteOp {
    kind: 'delete';
    opIndex: number;
    targetId: string;
    targetType: string;
    parentId: string;
    descendantCount: number;
    preview: {
        summary: string;
    };
}

export interface ResolvedReplaceOp {
    kind: 'replace';
    opIndex: number;
    startId: string;
    endId: string;
    parentId: string;
    parentType: string;
    /** Contiguous direct physical sibling IDs [startId..endId] in order. */
    replacedIds: string[];
    /** Total blocks removed (direct siblings + all physical descendants). */
    totalRemovedCount: number;
    /** Direct physical children of `parentId` before write. */
    preInsertParentChildren: string[];
    data: string;
    preview: {
        locationSummary: string;
        rangeSummary: string;
        contentSnippet: string;
        warning: string;
    };
}

export type ResolvedPatchAction =
    | ResolvedUpdateOp
    | ResolvedInsertOp
    | ResolvedDeleteOp
    | ResolvedReplaceOp;

export type PlanRiskFlag =
    | 'has-delete'
    | 'has-set-container'
    | 'has-replace'
    | 'has-structural-writes';

export type PlanStatus =
    | 'ready'
    | 'executing'
    | 'applied'
    | 'failed'
    | 'stale'
    | 'rejected';

export interface StoredEditPlan {
    schemaVersion: 1;
    planId: string;
    status: PlanStatus;
    createdAt: string;
    expiresAt: string;
    workspaceName: string;
    /** SHA-256 of workspaceName + baseUrl (never stores tokens or secrets). */
    workspaceFingerprint: string;
    docId: string;
    docTitle: string;
    /** Document notebook ID & storage path captured at prepare time (detects cross-notebook/path moves). */
    docBox?: string;
    docPath?: string;
    requiredKernelVersion: string;
    riskFlags: PlanRiskFlag[];
    highRisk: boolean;
    warnings: string[];
    actions: ResolvedPatchAction[];
    /** Exact ordered real kernel endpoint calls for guard preflight & execution. */
    endpointCalls: PlannedEndpointCall[];
    /** Optional per-endpointCall source opIndex mapping (links reversed insert execution back to declared order). */
    callOpIndices?: Array<number | null>;
    /** Live-tree fingerprints captured at prepare time for every touched/anchored block. */
    fingerprints: Record<string, BlockFingerprint>;
    /** Summary of operations for preview and approval UI. */
    summary: {
        updates: number;
        inserts: number;
        deletes: number;
        replaces?: number;
        operations: OperationKind[];
    };
}

export interface ExecutedStepRecord {
    stepIndex: number;
    label: string;
    endpoint: string;
    targetIds: string[];
    opIndex?: number;
    createdBlockIds?: string[];
    receiptParsed?: boolean;
}

export interface PatchVerificationResult {
    passed: boolean;
    checkedBlocks: number;
    issues: Array<{ id: string; code: string; message: string }>;
    warnings?: string[];
}

export interface PatchExecutionReport {
    planId?: string;
    docId: string;
    completed: ExecutedStepRecord[];
    createdBlockIds: string[];
    verification: PatchVerificationResult;
    warnings: string[];
}

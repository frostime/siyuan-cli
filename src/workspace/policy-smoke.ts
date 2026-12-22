/**
 * Shared permission smoke warnings for v1 & v2 configs.
 * Single source of truth used by both config.ts and project-config.ts.
 */
import type { PermissionConfig, PolicyConfig } from '../shared/schema.js';

const ID_PATTERN = /^\d{14}-[0-9a-z]{7}$/;
const ID_SEGMENT_RE = /\d{14}-[0-9a-z]{7}/;

function hasLeafIdSegment(pathPattern: string): boolean {
    for (const match of pathPattern.matchAll(/\d{14}-[0-9a-z]{7}/g)) {
        const end = (match.index ?? 0) + match[0].length;
        const next = pathPattern[end];
        if (next !== '/') return true;
    }
    return false;
}

function emitWarning(warning: Record<string, unknown>): void {
    process.stderr.write(JSON.stringify(warning) + '\n');
}

export function warnPolicySmoke(scope: string, policy: PolicyConfig | undefined): void {
    if (!policy) return;
    const checkIdList = (list: string[] | undefined, at: string, hint: string) => {
        if (!list) return;
        for (const [i, value] of list.entries()) {
            if (!ID_PATTERN.test(value)) {
                emitWarning({ warning: 'LIKELY_HPATH_NOT_ID', scope, at: `${at}[${i}]`, value, hint });
            }
        }
    };
    checkIdList(policy.readonly?.notebooks, 'readonly.notebooks', 'Notebook ids take a SiYuan notebook id, not an hpath.');
    checkIdList(policy.deny?.notebooks, 'deny.notebooks', 'Notebook ids take a SiYuan notebook id, not an hpath.');
    checkIdList(policy.readonly?.docs, 'readonly.docs', 'Doc entries take a document block id.');
    checkIdList(policy.deny?.docs, 'deny.docs', 'Doc entries take a document block id.');

    for (const [i, ov] of (policy.overrides ?? []).entries()) {
        const w = ov.when;
        if (w.notebook && !ID_PATTERN.test(w.notebook)) {
            emitWarning({
                warning: 'LIKELY_HPATH_NOT_ID',
                scope,
                at: `overrides[${i}].when.notebook`,
                value: w.notebook,
                hint: 'Notebook rules take a notebook id, not an hpath.'
            });
        }
        if (w.doc && !ID_PATTERN.test(w.doc)) {
            emitWarning({
                warning: 'LIKELY_HPATH_NOT_ID',
                scope,
                at: `overrides[${i}].when.doc`,
                value: w.doc,
                hint: 'doc rules take a document block id.'
            });
        }
        if (w.path) {
            const hasIdSegment = ID_SEGMENT_RE.test(w.path);
            if (!hasIdSegment) {
                emitWarning({
                    warning: 'LIKELY_HPATH_NOT_ID_IN_PATH',
                    scope,
                    at: `overrides[${i}].when.path`,
                    value: w.path,
                    hint: 'Path rules take an id-based SiYuan path, not an hpath.'
                });
            } else if (!w.path.includes('.sy') && hasLeafIdSegment(w.path)) {
                emitWarning({
                    warning: 'LIKELY_PATH_MISSING_SY_SUFFIX',
                    scope,
                    at: `overrides[${i}].when.path`,
                    value: w.path,
                    hint: 'Path rules match raw blocks.path values (document paths end with ".sy"; prefer when.doc).'
                });
            }
        }
    }
}

export function warnRulesSmoke(scope: string, permission: PermissionConfig | undefined): void {
    if (!permission?.rules) return;
    for (const [i, rule] of permission.rules.entries()) {
        if (rule.notebook && !ID_PATTERN.test(rule.notebook)) {
            emitWarning({
                warning: 'LIKELY_HPATH_NOT_ID',
                scope,
                at: `rules[${i}].notebook`,
                value: rule.notebook,
                hint: 'Notebook rules take a notebook id, not an hpath.'
            });
        }
        if (rule.root_id && !ID_PATTERN.test(rule.root_id)) {
            emitWarning({
                warning: 'LIKELY_HPATH_NOT_ID',
                scope,
                at: `rules[${i}].root_id`,
                value: rule.root_id,
                hint: 'root_id rules take a document block id.'
            });
        }
        if (rule.path && !rule.root_id) {
            const hasIdSegment = ID_SEGMENT_RE.test(rule.path);
            if (!hasIdSegment) {
                emitWarning({
                    warning: 'LIKELY_HPATH_NOT_ID_IN_PATH',
                    scope,
                    at: `rules[${i}].path`,
                    value: rule.path,
                    hint: 'Path rules take an id-based SiYuan path, not an hpath.'
                });
            } else if (!rule.path.includes('.sy') && hasLeafIdSegment(rule.path)) {
                emitWarning({
                    warning: 'LIKELY_PATH_MISSING_SY_SUFFIX',
                    scope,
                    at: `rules[${i}].path`,
                    value: rule.path,
                    hint: 'Path rules match raw blocks.path values. Document paths usually end with ".sy".'
                });
            }
        }
    }
}

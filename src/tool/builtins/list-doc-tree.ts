import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import type { NotebookInfo } from '@/api/endpoints/notebook/lsNotebooks.js';

type Row = {
    id: string;
    box: string;
    path: string;
    hpath: string;
    content: string;
    created?: string;
    updated?: string;
};

type NodeMeta = {
    box: string;
    path: string;
    created?: string;
    updated?: string;
};

type Node = {
    id: string;
    title: string;
    hpath: string;
    children: Node[];
    unexpandedCount: number;
    meta?: NodeMeta;
};

function buildTree(rows: Row[], rootKey: string, depth: number, includeMeta: boolean): Node[] {
    // `rootKey` is the childMap key to start walking from:
    //   - notebook mode: ""            (SiYuan's blocks.path is notebook-relative)
    //   - doc mode     : "/<doc-id>"   (root doc's path minus ".sy")
    const childMap = new Map<string, Row[]>();
    for (const row of rows) {
        const parentPath = row.path.includes('/')
            ? row.path.slice(0, row.path.lastIndexOf('/'))
            : '';
        if (!childMap.has(parentPath)) childMap.set(parentPath, []);
        childMap.get(parentPath)!.push(row);
    }
    function walk(parentPath: string, level: number): Node[] {
        const children = childMap.get(parentPath) ?? [];
        return children.map((r) => {
            const childKey = r.path.replace(/\.sy$/, '');
            const atLimit = depth >= 0 && level >= depth;
            const subCount = (childMap.get(childKey) ?? []).length;
            return {
                id: r.id,
                title: `${r.content} (${r.id})`,
                hpath: r.hpath,
                // unexpandedCount: children that exist in DB but won't be walked
                unexpandedCount: atLimit ? subCount : 0,
                children: atLimit ? [] : walk(childKey, level + 1),
                ...(includeMeta
                    ? {
                          meta: {
                              box: r.box,
                              path: r.path,
                              ...(r.created ? { created: r.created } : {}),
                              ...(r.updated ? { updated: r.updated } : {})
                          }
                      }
                    : {})
            };
        });
    }
    return walk(rootKey, 1);
}

function render(nodes: Node[], prefix = '', isRoot = true): string[] {
    const lines: string[] = [];
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]!;
        const isLast = i === nodes.length - 1;
        if (isRoot) {
            // Top-level: no branch chars, just list items
            const suffix = n.unexpandedCount > 0 ? ` (+${n.unexpandedCount})` : '';
            lines.push(`- ${n.title}${suffix}`);
            lines.push(...render(n.children, '  ', false));
        } else {
            const branch = isLast ? '└─ ' : '├─ ';
            const suffix = n.unexpandedCount > 0 ? ` (+${n.unexpandedCount})` : '';
            lines.push(`${prefix}${branch}${n.title}${suffix}`);
            const childPrefix = prefix + (isLast ? '   ' : '│  ');
            lines.push(...render(n.children, childPrefix, false));
        }
    }
    return lines;
}

export const tool: ToolSchema = {
    id: 'list-doc-tree',
    summary: 'List the document tree under a notebook or document',
    tags: ['read', 'aggregate'],    operation: 'read',

    classification: { action: 'read', domain: 'content' },
    input: {
        type: 'object',
        required: ['entry'],
        additionalProperties: false,
        properties: {
            entry: {
                type: 'string',
                description: 'Notebook ID or document ID'
            },
            depth: {
                type: 'integer',
                description: 'Max depth. Negative means unlimited; use --depth=-1.',
                default: 2
            },
            includeMeta: {
                type: 'boolean',
                description: 'Include per-node metadata (box, path, created, updated) in JSON details.',
                default: false
            }
        }
    },
    cli: {
        examples: [
            { command: 'siyuan-cli tool list-doc-tree --entry <notebook-or-doc-id>' },
            { command: 'siyuan-cli tool list-doc-tree --entry <notebook-or-doc-id> --depth=-1' },
            { command: 'siyuan-cli tool list-doc-tree --entry <notebook-or-doc-id> --depth=-1 --includeMeta true --print json' }
        ]
    },
    async run(ctx, input) {
        const { entry, depth, includeMeta = false } = input as {
            entry: string;
            depth?: number;
            includeMeta?: boolean;
        };

        // Early permission check — entry can be notebook ID or doc ID
        await ctx.permission.checkContentRef(
            { kind: 'id-or-notebook', value: entry, access: 'read' },
            { tool: 'list-doc-tree' }
        );
        const columns = includeMeta
            ? 'id, box, path, hpath, content, created, updated'
            : 'id, box, path, hpath, content';
        const rootRows = await ctx.callEndpoint<Row[]>('query.sql', {
            stmt: `SELECT ${columns} FROM blocks WHERE id = '${escapeSqliteLiteral(entry)}' AND type='d' LIMIT 1`
        }, { bypassPermission: true });
        let rows: Row[];
        let rootPath: string; // for display / details only
        let rootKey: string; // childMap key to start walking from
        let rootTitle: string;
        if (rootRows.length > 0) {
            const root = rootRows[0]!;
            rootPath = root.path;
            rootKey = root.path.replace(/\.sy$/, '');
            rootTitle = root.content;
            rows = await ctx.callEndpoint<Row[]>('query.sql', {
                stmt: `SELECT ${columns} FROM blocks WHERE type='d' AND box = '${root.box}' AND (path = '${escapeSqliteLiteral(root.path)}' OR path LIKE '${escapeSqliteLiteral(root.path).replace(/\.sy$/, '')}/%') ORDER BY path ASC LIMIT -1`
            }, { bypassPermission: true });
        } else {
            const { notebooks } = await ctx.callEndpoint<{ notebooks: NotebookInfo[] }>('notebook.lsNotebooks', {});
            const notebook = notebooks.find((notebook) => notebook.id === entry);
            if (!notebook) {
                throw new CliError(ExitCode.GENERAL, 'ENTRY_NOT_FOUND', `Notebook or document not found: ${entry}`);
            }
            // Notebook mode: SiYuan's blocks.path is notebook-relative, so top-level
            // docs live under childMap[""], not childMap[`/${entry}`].
            rootPath = '/';
            rootKey = '';
            rootTitle = notebook.name;
            rows = await ctx.callEndpoint<Row[]>('query.sql', {
                stmt: `SELECT ${columns} FROM blocks WHERE type='d' AND box = '${escapeSqliteLiteral(entry)}' ORDER BY path ASC LIMIT -1`
            }, { bypassPermission: true });
        }
        const filtered = await ctx.permission.filterItems(
            rows,
            (row) => ({ id: row.id, notebook: row.box, path: row.path }),
            { tool: 'list-doc-tree' },
            'read'
        );
        const visibleRows = filtered.kept;
        const warnings: string[] = [];
        if (filtered.removed > 0) {
            const summary = Object.entries(filtered.reasons)
                .map(([reason, count]) => `${count}x: ${reason}`)
                .join('; ');
            warnings.push(`CONTENT_FILTERED: removed ${filtered.removed} restricted document(s) (${summary})`);
        }
        const tree = buildTree(visibleRows, rootKey, depth ?? 2, includeMeta);
        const content = `# Document tree: ${rootTitle}\n\n` + render(tree).join('\n');
        return {
            content,
            details: {
                root: { id: entry, path: rootPath, title: rootTitle },
                tree,
                stats: { nodeCount: visibleRows.length }
            },
            ...(warnings.length ? { warnings } : {}),
            ...(filtered.removed > 0 ? { meta: { filteredCount: filtered.removed } } : {})
        };
    }
};

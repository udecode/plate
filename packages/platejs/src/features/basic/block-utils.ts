import {
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Location,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Transaction,
} from '../../core';
import { resolveSelectionRoot } from '../../core/selection-root';

export type BlockEntry = readonly [ElementNode, Path];

export interface BlockUpsertOptions {
  readonly after?: Location | NodeKey;
  readonly at?: Location | NodeKey;
  readonly before?: Location | NodeKey;
  readonly replaceEmpty?: boolean;
  readonly reuse?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

export const nextSiblingPath = (p: Path, delta = 1): Path => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + delta,
];

export function upsertBlockInTx(
  tx: Transaction,
  node: ElementNode,
  opts?: BlockUpsertOptions
): boolean {
  const currentBlock =
    !opts?.after && !opts?.before && !opts?.at ? tx.nodes.block() : undefined;
  const inserted = tx.blocks.insert(node, {
    ...(currentBlock ? { after: currentBlock[1] } : {}),
    replaceEmpty: true,
    ...opts,
  });
  return inserted !== false && inserted !== undefined;
}

export function selectedBlocks(
  tx: Transaction,
  at?: Path,
  root = tx.selection()?.root
) {
  const sel = tx.selection();
  const target = at ?? sel;
  if (!target || (!at && sel?.kind === 'node' && !sel.paths.length)) return [];
  if (tx.nodes?.blocks) {
    return tx.nodes.blocks({ at: target, mode: 'lowest', root });
  }
  const spans: Array<readonly [Path, Path]> = at
    ? [[at, at]]
    : sel?.kind === 'node'
      ? sel.paths.map((p) => [p, p])
      : sel?.kind === 'text'
        ? [
            pathCompare(sel.anchor.path, sel.focus.path) <= 0
              ? [sel.anchor.path, sel.focus.path]
              : [sel.focus.path, sel.anchor.path],
          ]
        : [];
  const out: BlockEntry[] = [];
  const walk = (nodes: readonly Descendant[], prefix: Path): boolean => {
    const before = out.length;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!isElementNode(n) || tx.schema.isInline(n.type)) continue;
      const p = [...prefix, i];
      if (
        spans.some(
          ([a, b]) =>
            (pathCompare(p, a) >= 0 || pathIsAncestor(p, a)) &&
            (pathCompare(p, b) <= 0 || pathIsAncestor(b, p))
        ) &&
        !walk(n.children, p)
      ) {
        out.push([n, p]);
      }
    }
    return out.length > before;
  };
  if (spans.length) {
    walk(
      tx.children(
        root ?? (sel?.kind === 'text' ? resolveSelectionRoot(sel) : undefined)
      ),
      []
    );
  }
  return out;
}

export function blockRuns(blocks: BlockEntry[]) {
  const runs: BlockEntry[][] = [];
  for (const entry of blocks) {
    const previous = runs.at(-1)?.at(-1);
    if (previous && pathEquals(nextSiblingPath(previous[1]), entry[1])) {
      runs.at(-1)?.push(entry);
    } else runs.push([entry]);
  }
  return runs;
}

export function canRetype(
  tx: Transaction,
  path: Path,
  type: string,
  root?: string,
  level?: number
) {
  const parent =
    path.length > 1
      ? getNodeAtDoc(tx.getValue(), path.slice(0, -1), root)
      : undefined;
  if (parent && isElementNode(parent)) {
    const prefix = tx.schema.nodes.get(parent.type)?.contentPrefix?.[
      path.at(-1) ?? 0
    ];
    if (prefix) return prefix.type === type;
    return tx.schema.canInsert(parent.type, type);
  }
  const slot =
    !root || root === 'main'
      ? tx.schema.rootConstraint?.prefix[path[0]]
      : undefined;
  if (slot) {
    return (
      slot.type === type &&
      (slot.properties.level === undefined || slot.properties.level === level)
    );
  }
  return tx.schema.canInsert('root', type, root);
}

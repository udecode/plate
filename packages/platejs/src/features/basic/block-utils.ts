import {
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  pathCompare,
  pathEquals,
  type Transaction,
} from '../../core';
import { nodesBlocks } from '../../core/verbs/nodes';

export type BlockEntry = readonly [ElementNode, Path];

export interface BlockUpsertOptions {
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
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
  if (!at && !sel) return [];
  const targets = at ? [at] : sel?.kind === 'node' ? sel.paths : [sel];
  const entries = new Map<string, BlockEntry>();
  for (const target of targets) {
    for (const entry of nodesBlocks(tx, { at: target, mode: 'lowest', root })) {
      entries.set(entry[1].join(','), entry);
    }
  }
  return [...entries.values()].sort((a, b) => pathCompare(a[1], b[1]));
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

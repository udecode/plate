import {
  blocksInsert,
  type ElementNode,
  isElementNode,
  type Location,
  type NodeKey,
  nodesBlock,
  nodesBlocks,
  type Path,
  type Transaction,
} from '../../core';
import { pathEquals } from '../../core/clone';
import { resolveSelectionRoot } from '../../core/selection-root';
import { getNodeAtDoc } from '../../core/steps';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
  runBlockUpdate,
} from '../../core/tx-internal';

export { isTransactionTarget, resolveEditorFromTarget, runBlockUpdate };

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
  const cur = !opts?.after && !opts?.before && !opts?.at ? nodesBlock(tx) : 0;
  return (
    blocksInsert(tx, node, {
      ...(cur ? { after: cur[1] } : {}),
      replaceEmpty: true,
      ...opts,
    }) !== false
  );
}

export function selectedBlocks(tx: Transaction, at?: Path, root?: string) {
  const sel = tx.selection();
  const target = at ?? sel;
  if (!target) return [];
  const r = root ?? resolveSelectionRoot(sel);
  return nodesBlocks(tx, { at: target, mode: 'lowest', root: r });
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

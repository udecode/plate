import type { Editor, Location, Transaction } from '../../core';
import { pathCompare, pathEquals, pathIsAncestor } from '../../core/clone';
import { getSurfaceRuntime } from '../../core/commit-pipeline';
import { resolveSelectionRoot } from '../../core/selection-root';
import { getNodeAtDoc } from '../../core/steps';
import {
  getTxDraft,
  isTransactionTarget,
  resolveEditorFromTarget,
  runBlockUpdate,
} from '../../core/tx-internal';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
} from '../../core/types';

export { isTransactionTarget, resolveEditorFromTarget, runBlockUpdate };

export type BlockEntry = readonly [ElementNode, Path];

export function runCommandWithMiddleware<T>(
  target: Editor | Transaction,
  cmdName: string,
  input: unknown,
  baseFn: (resolvedInput: unknown) => T
): T {
  const editor = resolveEditorFromTarget(target);
  const rt = getSurfaceRuntime(editor);
  if (rt?.runWithCommandMiddleware) {
    return rt.runWithCommandMiddleware(cmdName, input, baseFn);
  }
  return baseFn(input);
}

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
  const s = getTxDraft(tx).params.kit.surfaces.editor;
  if (!s?.blocksInsert) return false;
  const cur =
    !opts?.after && !opts?.before && !opts?.at ? s.nodesBlock?.(tx) : 0;
  return (
    s.blocksInsert(tx, node, {
      ...(cur ? { after: cur[1] } : {}),
      replaceEmpty: true,
      ...opts,
    }) !== false
  );
}

export function selectedBlocks(tx: Transaction, at?: Path, root?: string) {
  const sel = tx.selection();
  const target = at ?? sel;
  if (!target || (!at && sel?.kind === 'node' && !sel.paths.length)) return [];
  const r = root ?? resolveSelectionRoot(sel);
  const readBlocks = getTxDraft(tx).params.kit.surfaces.editor?.nodesBlocks;
  if (readBlocks) {
    return readBlocks(tx, { at: target, mode: 'lowest', root: r });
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
  if (spans.length) walk(tx.children(r), []);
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

import { comparePoints, pathCompare, pathStartsWith } from './clone';
import {
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { facet } from './facet';
import { contributionFacet } from './facets';
import { createNodeLookup, EDITOR_NODE_LOOKUPS } from './node-index';
import { asObject, isFunction, isObj } from './plugin-utils';
import {
  childrenGet,
  nodeGet,
  nodeKey,
  nodesBlocks,
  nodesChildren,
  nodesGet,
} from './queries/nodes';
import { pointsBefore, pointsEnd, pointsStart } from './queries/points';
import { selectionGet, selectionNodeEntries } from './queries/selection';
import { sliceExport } from './queries/slice';
import { textString } from './queries/text';
import { explicitRootOf } from './selection-root';
import { mapPath, normalizeMappedRoot as normRoot } from './step-mapping';
import type { ContentSlice } from './tree';
import { isPointLike, isRangeLike, orderRangePoints } from './tx-delete';
import { isSetRootInDoc } from './tx-operations';
import { dedupeNodeSelectionPaths, optRoot, parentAndIndex } from './tx-utils';
import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
} from './types';

type PointWithRoot = Point & { readonly root?: string };
type RangeLike = {
  readonly anchor: PointWithRoot;
  readonly focus: PointWithRoot;
  readonly root?: string;
};

const SURFACE_NODE_LOOKUPS =
  /*#__PURE__*/
  new WeakMap<EditorSurfaceRuntime, ReturnType<typeof createNodeLookup>>();

export function getSurfaceNodeLookup(
  editor: Editor
): ReturnType<typeof createNodeLookup> | undefined {
  const rt = getSurfaceRuntime(editor);
  if (!rt) return undefined;
  let lookup = SURFACE_NODE_LOOKUPS.get(rt);
  if (!lookup) {
    lookup = createNodeLookup(rt, (rootName) =>
      childrenGet(rt.getEditor(), rootName)
    );
    SURFACE_NODE_LOOKUPS.set(rt, lookup);
    EDITOR_NODE_LOOKUPS.set(rt.getEditor(), lookup.findByKeyOrRefWithRoot);
  }
  return lookup;
}

export function collectContributions<T = (...args: any[]) => unknown>(
  editor: Editor,
  pointId: string
): readonly T[] {
  const seen = new Set<T>();
  for (const item of facet(editor, contributionFacet)) {
    if (item.id === pointId && item.value !== undefined) {
      seen.add(item.value as T);
    }
  }
  return [...seen];
}

export function findElementEntry(
  rt: EditorSurfaceRuntime,
  editor: Editor,
  key: unknown,
  pref?: string
): readonly [ElementNode, Path, string | undefined] | null {
  if (key == null) return null;
  const lookup = (r?: string) => {
    const e = nodesGet(editor, key as NodeKey, r);
    return e && isElementNode(e[0]) ? ([e[0], e[1], r] as const) : null;
  };
  const first = lookup(pref);
  if (first || pref !== undefined) return first;
  for (const root of Object.keys(rt.getProjectedRead().roots)) {
    const hit = lookup(root);
    if (hit !== null) return hit;
  }
  return null;
}

export function resolveTransferNodes(
  editor: Editor,
  options?: Record<string, unknown>
): readonly NodeKey[] {
  const rt = getSurfaceRuntime(editor);
  if (!rt || rt.isDestroyed()) return [];
  const lookup = getSurfaceNodeLookup(editor)?.findByKeyOrRefWithRoot;
  const sel = selectionGet(editor);
  const selRoot = explicitRootOf(sel);
  const nodeArg = options?.node;
  let targetRoot =
    explicitRootOf(options) ??
    (nodeArg === undefined ? (selRoot ?? rt.scopedRoot) : rt.scopedRoot);
  let resolvedPath: Path | null = null;
  if (nodeArg !== undefined) {
    if (Array.isArray(nodeArg)) resolvedPath = nodeArg as Path;
    else if (lookup) {
      const hit = lookup(nodeArg, targetRoot);
      if (hit) {
        resolvedPath = hit.entry[1];
        targetRoot ??= hit.root;
      }
    }
    if (!resolvedPath) return [];
  }
  const selPaths =
    sel?.kind === 'node' && (selRoot ?? 'main') === (targetRoot ?? 'main')
      ? selectionNodeEntries(editor, optRoot(targetRoot)).map(([, p]) => p)
      : [];
  const rawPaths = resolvedPath
    ? selPaths.some((p) => pathCompare(p, resolvedPath) === 0)
      ? selPaths
      : [resolvedPath]
    : selPaths.length
      ? selPaths
      : sel?.kind === 'text'
        ? nodesBlocks(editor, {
            at: sel,
            mode: 'lowest',
            ...optRoot(targetRoot),
          }).map(([, p]) => p)
        : sel?.kind === 'grid'
          ? [sel.tablePath]
          : [];
  return dedupeNodeSelectionPaths(rawPaths).flatMap((p) => {
    const node = nodeGet(editor, p, targetRoot);
    const key = isElementNode(node) ? nodeKey(editor, node, targetRoot) : null;
    return key !== null ? [key] : [];
  });
}

interface TransferMovePlan {
  readonly admitted: true;
  readonly fromRoot: string | undefined;
  readonly insertTo?: Path;
  readonly moves: ReadonlyArray<{ readonly from: Path; readonly to: Path }>;
  readonly sourceEntries: ReadonlyArray<readonly [ElementNode, Path]>;
  readonly targetEdge?: {
    readonly edge: 'after' | 'before' | 'inside';
    readonly key: NodeKey | null;
    readonly path: Path;
  };
  readonly targetRoot: string | undefined;
  readonly text?: {
    readonly point: Point;
    readonly range: RangeLike;
    readonly slice?: ContentSlice;
    readonly value: string;
  };
}

export type TransferPlanResult =
  | TransferMovePlan
  | { readonly admitted: false; readonly reason: string };

const fail = (reason: string): TransferPlanResult => ({
  admitted: false,
  reason,
});

export interface SideTransferContext {
  readonly blockedRootMove: (parent: Path) => boolean;
  readonly fromRoot: string | undefined;
  readonly runVetoes: (
    edge: 'after' | 'before',
    side: 'end' | 'start'
  ) => boolean;
  readonly sameRoot: boolean;
  readonly side: 'end' | 'start';
  readonly sourceEntries: ReadonlyArray<readonly [ElementNode, Path]>;
  readonly sourceNodes: readonly ElementNode[];
  readonly targetEntry: readonly [ElementNode, Path];
  readonly targetRoot: string | undefined;
}

export function evaluateSideTransfer<T>(
  editor: Editor,
  rawInput: unknown,
  execute: boolean,
  onSide: (ctx: SideTransferContext) => T
): T | { readonly admitted: false; readonly reason: string } {
  const rt = getSurfaceRuntime(editor);
  return rt
    ? (evaluateTransferPlan(
        rt,
        editor,
        rawInput,
        'move',
        execute,
        onSide
      ) as unknown as T | { readonly admitted: false; readonly reason: string })
    : { admitted: false, reason: 'policy' };
}

export function evaluateTransferPlan(
  rt: EditorSurfaceRuntime,
  editor: Editor,
  rawInput: unknown,
  defaultIntent: 'copy' | 'move' = 'move',
  execute = false,
  onSide?: (ctx: SideTransferContext) => unknown
): TransferPlanResult {
  if (rt.isDestroyed()) return fail('destroyed');
  if (rt.isWriteBlocked()) return fail('read-only-target');
  const input = asObject(rawInput) ?? {};
  const intent: 'copy' | 'move' =
    !execute && input.intent === 'copy' ? 'copy' : defaultIntent;
  const explicitRoot = normRoot(input.root);
  const scoped = normRoot(rt.scopedRoot);
  let targetRoot =
    explicitRoot ?? normRoot(explicitRootOf(selectionGet(editor))) ?? scoped;
  const { from: sourceEditor } = input;
  const hasSource = isObj(sourceEditor) && 'state' in sourceEditor;
  const source = hasSource
    ? EDITOR_INTERNALS.get(sourceEditor as unknown as Editor)
    : undefined;
  const copyFrom =
    source && intent === 'copy' && isRangeLike(input.range)
      ? (sourceEditor as Editor)
      : undefined;
  if (hasSource && (sourceEditor as unknown) !== editor) {
    const owner = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
    if (
      !source ||
      (!copyFrom && (source.parentEditor ?? sourceEditor) !== owner) ||
      source.isDestroyed() ||
      (intent === 'move' && source.isReadOnly?.())
    ) {
      return fail('policy');
    }
  }
  if (source && !copyFrom) targetRoot = normRoot(source.getViewFlags().root);

  const checkVetoes = (eds: readonly Editor[], ctx: Record<string, unknown>) =>
    eds.some((ed) =>
      collectContributions<(...a: any[]) => unknown>(ed, 'transfer.veto').some(
        (v) => isFunction(v) && v(ctx, editor)
      )
    );

  if (isRangeLike(input.range)) {
    const from = copyFrom ?? editor;
    const { anchor, focus, root } = input.range;
    const fromRoot = normRoot(
      root ??
        anchor.root ??
        focus.root ??
        (copyFrom ? from.state.root : targetRoot)
    );
    if (
      [anchor.root, focus.root, root, copyFrom?.state.root].some(
        (r) => r !== undefined && normRoot(r) !== fromRoot
      )
    ) {
      return fail('policy');
    }
    const [start, last] = orderRangePoints(anchor, focus);
    const valid = (pt: Point, r?: string, ed = editor) => {
      const leaf = nodeGet(ed, pt.path, r);
      return (
        isTextNode(leaf) &&
        Number.isSafeInteger(pt.offset) &&
        pt.offset >= 0 &&
        pt.offset <= leaf.text.length
      );
    };
    if (!valid(start, fromRoot, from) || !valid(last, fromRoot, from)) {
      return fail('source-missing');
    }
    const end =
      !last.offset && pathCompare(start.path, last.path)
        ? (pointsBefore(from, last, { root: fromRoot }) ?? last)
        : last;
    const range = { anchor: start, focus: end, root: fromRoot };
    const value = textString(from, { kind: 'text', ...range }, fromRoot);
    if (!value) return fail('source-missing');
    const to = asObject(input.to) as
      | { edge?: string; key?: NodeKey; point?: Point }
      | undefined;
    let point = to?.point;
    if (!point && to?.key) {
      const target = findElementEntry(rt, editor, to.key, targetRoot);
      if (target) {
        targetRoot = target[2];
        point =
          (to.edge === 'before'
            ? pointsStart(editor, target[1], targetRoot)
            : pointsEnd(editor, target[1], targetRoot)) ?? undefined;
      }
    }
    if (!isPointLike(point)) return fail('target-missing');
    targetRoot = normRoot(point.root ?? targetRoot);
    if (!valid(point, targetRoot)) return fail('target-missing');
    const parent = point.path.slice(0, -1);
    if (
      checkVetoes(from === editor ? [editor] : [editor, from], {
        edge: 'inside',
        execute,
        from,
        fromRoot,
        intent,
        payload: { kind: 'text', range },
        relation: from === editor ? 'document' : 'foreign',
        target: [nodeGet(editor, parent, targetRoot), parent],
        targetRoot,
      })
    ) {
      return fail('policy');
    }
    if (
      intent === 'move' &&
      fromRoot === targetRoot &&
      comparePoints(start, point) <= 0 &&
      comparePoints(point, end) <= 0
    ) {
      return fail('inside-source');
    }
    const lastBlock = nodeGet(from, [end.path[0]], fromRoot);
    const slice =
      start.path[0] !== end.path[0] &&
      isElementNode(lastBlock) &&
      from.state.schema.getElementSlicePolicy?.(lastBlock.type)?.endMatter
        ? sliceExport(from, { at: { kind: 'text', ...range } })
        : undefined;
    return {
      admitted: true,
      fromRoot,
      moves: [],
      sourceEntries: [],
      targetRoot,
      text: { point, range, slice, value },
    };
  }

  const findEl = (k: unknown) => findElementEntry(rt, editor, k, targetRoot);
  const nodeAt = (p: Path) => nodeGet(editor, p, targetRoot);
  const keyAt = (x: ElementNode | Path) => nodeKey(editor, x, targetRoot);

  const byPath = new Map<string, readonly [ElementNode, Path]>();
  if (Array.isArray(input.nodes)) {
    for (const key of input.nodes) {
      const found = findEl(key);
      if (!found) return fail('source-missing');
      targetRoot ??= found[2];
      byPath.set(found[1].join(','), [found[0], found[1]]);
    }
  } else {
    for (const key of resolveTransferNodes(editor, optRoot(targetRoot))) {
      const found = nodesGet(editor, key, targetRoot);
      if (found && isElementNode(found[0])) {
        byPath.set(found[1].join(','), [found[0], found[1]]);
      }
    }
  }
  if (!byPath.size) return fail('source-missing');

  const sourceEntries = dedupeNodeSelectionPaths(
    [...byPath.values()].map(([, p]) => p)
  ).flatMap((p) => {
    const entry = byPath.get(p.join(','));
    return entry ? [entry] : [];
  });
  const fromRoot = targetRoot;
  const { schema } = editor.state;
  const prefixLen = (path: Path) => {
    const p = nodeAt(path);
    return isElementNode(p)
      ? (schema.nodes.get(p.type)?.contentPrefix?.length ?? 0)
      : 0;
  };
  if (
    sourceEntries.some(
      ([, p]) => p.length > 1 && (p.at(-1) ?? 0) < prefixLen(p.slice(0, -1))
    )
  ) {
    return fail('schema');
  }
  const sourceNodes = sourceEntries.map(([node]) => node);
  const parentKeys = sourceEntries.map(([, p]) =>
    p.length > 1 ? keyAt(p.slice(0, -1)) : null
  );
  const runVetoes = (
    edge: 'after' | 'before' | 'inside',
    target: readonly [ElementNode, Path],
    side?: 'end' | 'start'
  ) =>
    checkVetoes([editor], {
      edge,
      execute,
      from: editor,
      fromRoot,
      intent,
      payload: { kind: 'nodes', nodes: sourceNodes, parentKeys },
      relation: 'document',
      side,
      target,
      targetRoot,
    });
  const blockedRootMove = (parent: Path) =>
    intent === 'move' &&
    !parent.length &&
    isSetRootInDoc(schema, rt.getProjectedRead(), targetRoot);
  const admit = (
    edge: 'after' | 'before' | 'inside',
    node: ElementNode,
    path: Path,
    moves: TransferMovePlan['moves'],
    insertTo?: Path
  ): TransferMovePlan => ({
    admitted: true,
    fromRoot,
    ...(insertTo && { insertTo }),
    moves,
    sourceEntries,
    targetEdge: { edge, key: keyAt(node), path },
    targetRoot,
  });

  const { to } = input;
  if (to === undefined) {
    return runVetoes('after', sourceEntries[0])
      ? fail('policy')
      : { admitted: true, fromRoot, moves: [], sourceEntries, targetRoot };
  }

  let targetEntry: readonly [ElementNode, Path] | null = null;
  let edge: 'after' | 'before' | 'inside' = 'after';
  let side: 'end' | 'start' | undefined;
  const isStep = to === 'next' || to === 'previous';
  if (isStep) {
    const [parentPath, firstIdx] = parentAndIndex(sourceEntries[0][1]);
    const lastIdx = sourceEntries.at(-1)?.[1].at(-1) ?? 0;
    if (
      lastIdx - firstIdx + 1 !== sourceEntries.length ||
      blockedRootMove(parentPath) ||
      sourceEntries.some(
        ([, p]) =>
          p.length !== parentPath.length + 1 ||
          pathCompare(p.slice(0, -1), parentPath)
      )
    ) {
      return fail('policy');
    }
    const siblings = nodesChildren(editor, parentPath, targetRoot);
    const isPrev = to === 'previous';
    edge = isPrev ? 'before' : 'after';
    if (isPrev ? firstIdx <= 0 : lastIdx >= siblings.length - 1) {
      return fail(runVetoes(edge, sourceEntries[0]) ? 'policy' : 'no-op');
    }
    const targetIdx = (isPrev ? firstIdx : lastIdx) + (isPrev ? -1 : 1);
    const sibling = siblings[targetIdx];
    if (!isElementNode(sibling)) return fail('target-missing');
    targetEntry = [sibling, [...parentPath, targetIdx]];
  } else {
    if (!isObj(to)) return fail('target-missing');
    const toRec = to as {
      edge?: 'after' | 'before' | 'inside';
      key?: NodeKey;
      path?: Path;
      side?: 'end' | 'start';
    };
    if (toRec.side !== undefined && !onSide) return fail('policy');
    if (source) targetRoot = explicitRoot ?? scoped;
    if (Array.isArray(toRec.path)) {
      const n = nodeAt(toRec.path);
      if (isElementNode(n)) targetEntry = [n, toRec.path];
    } else if (toRec.key !== undefined) {
      const found = findEl(toRec.key);
      if (found) {
        targetEntry = [found[0], found[1]];
        targetRoot = found[2];
      }
    }
    if (!targetEntry) return fail('target-missing');
    ({ side } = toRec);
    edge =
      toRec.edge === 'before' || toRec.edge === 'inside' ? toRec.edge : 'after';
  }

  const [targetNode, targetPath] = targetEntry;
  const sameRoot = fromRoot === targetRoot;
  if (
    !isStep &&
    intent === 'move' &&
    sameRoot &&
    sourceEntries.some(([, p]) => pathStartsWith(targetPath, p))
  ) {
    return fail('inside-source');
  }
  const resolvedTarget = targetEntry;
  if (side !== undefined) {
    return onSide
      ? (onSide({
          blockedRootMove,
          fromRoot,
          runVetoes: (e, s) => runVetoes(e, resolvedTarget, s),
          sameRoot,
          side,
          sourceEntries,
          sourceNodes,
          targetEntry: resolvedTarget,
          targetRoot,
        }) as TransferPlanResult)
      : fail('policy');
  }
  const destParent = edge === 'inside' ? targetPath : targetPath.slice(0, -1);
  if (blockedRootMove(destParent) || runVetoes(edge, targetEntry)) {
    return fail('policy');
  }
  const insertIdx =
    edge === 'inside'
      ? targetNode.children.length
      : (targetPath.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);
  const insertTo: Path = [...destParent, insertIdx];
  if (destParent.length) {
    const parent = nodeAt(destParent);
    if (
      !isElementNode(parent) ||
      insertIdx < prefixLen(destParent) ||
      sourceNodes.some((n) => !schema.canInsert(parent.type, n.type))
    ) {
      return fail('schema');
    }
  }
  if (intent === 'copy') {
    return admit(edge, targetNode, targetPath, [], insertTo);
  }
  if (!sameRoot) {
    return admit(
      edge,
      targetNode,
      targetPath,
      sourceEntries
        .slice()
        .reverse()
        .map(([, from]) => ({ from, to: insertTo })),
      insertTo
    );
  }
  const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
  const cur: Path[] = sourceEntries.map(([, p]) => p.slice());
  const landing = destParent.slice();
  let nextInsert = insertIdx;
  for (let i = 0; i < cur.length; i += 1) {
    const from = cur[i];
    const [parent, fromIndex] = parentAndIndex(from);
    if (!pathCompare(parent, landing) && fromIndex < nextInsert) {
      nextInsert -= 1;
    }
    if (pathStartsWith(landing, parent) && landing[parent.length] > fromIndex) {
      landing[parent.length] -= 1;
    }
    const toPath = [...landing, nextInsert];
    nextInsert += 1;
    if (!pathCompare(from, toPath)) continue;
    moves.push({ from, to: toPath });
    for (let j = i + 1; j < cur.length; j += 1) {
      cur[j] =
        mapPath(cur[j], { from, kind: 'moveNode', to: toPath }) ?? cur[j];
    }
  }
  return moves.length
    ? admit(edge, targetNode, targetPath, moves, insertTo)
    : fail('no-op');
}

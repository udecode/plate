import {
  AuthoredPolicyPort,
  childrenGet,
  type Descendant,
  type Editor,
  type ElementNode,
  type InternalSession,
  isElementNode,
  nodeKey,
  type NodeKey,
  nodesPath,
  type Path,
  pathCompare,
  type Point,
  type Range,
  selectionRoot,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import {
  getAuthoredEntries,
  getDocRootNodes,
  orderRangePoints,
} from '../node-helpers';
import {
  buildRawIndexTables,
  resolveRawBlockIndex,
  walkOriginChain,
} from '../pre-view';
import type { AuthoredChange } from '../types';

export const getEffectiveAuthoredViewMode = (
  editor: Editor
): 'accepted' | 'proposed' | 'raw' => {
  const port = editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
  return (
    getEditorViewAuthored(editor)?.preview ?? port?.getView().preview ?? 'raw'
  );
};

export function findElementPathByKey(
  editor: Editor,
  children: readonly Descendant[],
  keyStr: string
): Path | null {
  const session = (EDITOR_INTERNALS.get(editor)?.getRawSession() ??
    editor.getSession()) as InternalSession | undefined;
  const matchesNodeKey = (node: Descendant): boolean => {
    if (!session) return false;
    const hasKey =
      typeof session.hasNodeKey === 'function'
        ? (target: object) => session.hasNodeKey(target)
        : () => true;
    return (
      (hasKey(node) && String(session.getNodeKey(node)) === keyStr) ||
      walkOriginChain(node, (cur) =>
        hasKey(cur) && String(session.getNodeKey(cur)) === keyStr
          ? true
          : undefined
      ) === true
    );
  };
  const findPath = (
    nodes: readonly Descendant[],
    pred: (node: ElementNode, idx: number, depth: number) => boolean,
    prefix: readonly number[] = []
  ): Path | null => {
    for (let idx = 0; idx < nodes.length; idx += 1) {
      const node = nodes[idx];
      if (!isElementNode(node)) continue;
      const p = [...prefix, idx];
      if (pred(node, idx, prefix.length)) return p;
      const nested = findPath(node.children, pred, p);
      if (nested) return nested;
    }
    return null;
  };
  return (
    findPath(children, matchesNodeKey) ??
    findPath(
      children,
      (node, idx, depth) =>
        node.id === keyStr || (depth === 0 && `block-${idx}` === keyStr)
    )
  );
}

export function createReviewViewContext(editor: Editor) {
  const viewRoot = editor.state.root ?? 'main';
  const children = childrenGet(editor);
  const rawDoc = getRawDocumentValue(editor);
  const rawChildren =
    viewRoot === 'main'
      ? rawDoc.children
      : getDocRootNodes(rawDoc, viewRoot) === rawDoc.children
        ? []
        : getDocRootNodes(rawDoc, viewRoot);
  const viewMode = getEffectiveAuthoredViewMode(editor);
  const isPreview = viewMode !== 'raw';
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawChildren);
  const rawToProjIdx = new Map<number, number>();
  for (let pi = 0; pi < children.length; pi += 1) {
    const ri = resolveRawBlockIndex(
      children[pi],
      rawChildren,
      rawIndexByRef,
      rawIdCounts
    );
    if (ri >= 0 && !rawToProjIdx.has(ri)) rawToProjIdx.set(ri, pi);
  }

  const resolveProjBlockIdx = (
    rawIdx: number,
    resolveMerged = true
  ): number | null => {
    const mapped = rawToProjIdx.get(rawIdx);
    if (mapped !== undefined) return mapped;
    if (isPreview) {
      if (resolveMerged) {
        const rawNode = rawChildren[rawIdx];
        if (isElementNode(rawNode)) {
          const entries = getAuthoredEntries(rawNode);
          const omitted = entries.some(
            (m) => m.kind === (viewMode === 'accepted' ? 'insert' : 'delete')
          );
          const mergedIntoPrev =
            !omitted &&
            entries.some(
              (m) => m.kind === (viewMode === 'accepted' ? 'split' : 'join')
            );
          if (mergedIntoPrev) {
            for (let prev = rawIdx - 1; prev >= 0; prev -= 1) {
              const prevMapped = rawToProjIdx.get(prev);
              if (prevMapped !== undefined) return prevMapped;
            }
          }
        }
      }
      return null;
    }
    return rawIdx >= 0 && rawIdx < children.length ? rawIdx : null;
  };

  const forEachChangeRawBlock = (
    s: AuthoredChange,
    visit: (rawBlockIdx: number) => void
  ): void => {
    const primaryRoot = selectionRoot(s.ranges?.[0]) ?? 'main';
    if (
      primaryRoot === viewRoot &&
      Array.isArray(s.path) &&
      s.path.length > 0
    ) {
      visit(s.path[0]);
    }
    if (!s.ranges) return;
    for (const r of s.ranges) {
      if ((selectionRoot(r) ?? 'main') !== viewRoot) continue;
      const a0 = r.anchor.path[0] ?? 0;
      const f0 = r.focus.path[0] ?? a0;
      for (let b = Math.min(a0, f0); b <= Math.max(a0, f0); b += 1) {
        visit(b);
      }
    }
  };

  const blockKeyAt = (projIdx: number): NodeKey | string => {
    const block = children[projIdx];
    return (
      nodeKey(editor, block) ??
      nodeKey(editor, [projIdx]) ??
      (isElementNode(block) && typeof block.id === 'string' && block.id
        ? block.id
        : `block-${projIdx}`)
    );
  };

  return {
    blockKeyAt,
    children,
    forEachChangeRawBlock,
    isPreview,
    rawChildren,
    rawIdCounts,
    rawIndexByRef,
    resolveProjBlockIdx,
    viewMode,
    viewRoot,
  };
}

const compareDocPoints = (a: Point, b: Point): number =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

const rangesTouch = (a: Range, b: Range): boolean => {
  const [aStart, aEnd] = orderRangePoints(a.anchor, a.focus);
  const [bStart, bEnd] = orderRangePoints(b.anchor, b.focus);
  const bothExpanded =
    compareDocPoints(aStart, aEnd) !== 0 &&
    compareDocPoints(bStart, bEnd) !== 0;
  return bothExpanded
    ? compareDocPoints(aStart, bEnd) < 0 && compareDocPoints(bStart, aEnd) < 0
    : compareDocPoints(aStart, bEnd) <= 0 &&
        compareDocPoints(bStart, aEnd) <= 0;
};

export const filterChangesByLocation = (
  editor: Editor,
  items: readonly AuthoredChange[],
  at: unknown
): readonly AuthoredChange[] => {
  if (at === undefined || items.length === 0) return items;
  const viewRoot = editor.state.root ?? 'main';
  const children = childrenGet(editor);
  const rawDoc = getRawDocumentValue(editor);
  const rawChildren =
    viewRoot === 'main'
      ? rawDoc.children
      : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
        ? rawDoc.roots[viewRoot]
        : [];

  const toRawIdx = (projIdx: number): number => {
    const projBlock = children[projIdx];
    return projBlock ? resolveRawBlockIndex(projBlock, rawChildren) : projIdx;
  };

  const pathMatchesPrefix = (
    candidate: readonly number[] | undefined,
    prefix: readonly number[]
  ): boolean => {
    if (!Array.isArray(candidate)) return false;
    if (prefix.length === 0) return true;
    return (
      (candidate.length >= prefix.length &&
        prefix.every((n, i) => candidate[i] === n)) ||
      (candidate.length > 0 &&
        candidate.length < prefix.length &&
        candidate.every((n, i) => prefix[i] === n))
    );
  };

  const matchByPrefix = (
    prefix: readonly number[],
    targetRoot: string
  ): readonly AuthoredChange[] =>
    items.filter((s) => {
      const primaryRoot = selectionRoot(s.ranges?.[0]) ?? 'main';
      if (prefix.length === 0) return primaryRoot === targetRoot;
      if (primaryRoot === targetRoot && pathMatchesPrefix(s.path, prefix)) {
        return true;
      }
      return Boolean(
        s.ranges?.some((r) => {
          if ((selectionRoot(r) ?? 'main') !== targetRoot) return false;
          if (
            pathMatchesPrefix(r.anchor.path, prefix) ||
            pathMatchesPrefix(r.focus.path, prefix)
          ) {
            return true;
          }
          if (prefix.length === 1) {
            const lo = Math.min(r.anchor.path[0] ?? 0, r.focus.path[0] ?? 0);
            const hi = Math.max(r.anchor.path[0] ?? 0, r.focus.path[0] ?? 0);
            return prefix[0] >= lo && prefix[0] <= hi;
          }
          return false;
        })
      );
    });

  const matchProjPrefix = (
    prefix: readonly number[],
    targetRoot: string
  ): readonly AuthoredChange[] => {
    if (prefix.length === 0) return matchByPrefix([], targetRoot);
    const rawIdx = toRawIdx(prefix[0]);
    return rawIdx >= 0
      ? matchByPrefix([rawIdx, ...prefix.slice(1)], targetRoot)
      : [];
  };

  if (Array.isArray(at)) {
    return matchProjPrefix(at as readonly number[], viewRoot);
  }

  if (typeof at === 'string' || typeof at === 'number') {
    const matched =
      findElementPathByKey(editor, children, String(at)) ??
      nodesPath(editor, at as NodeKey);
    if (!matched || matched.length === 0) return [];
    const rawIdx = resolveRawBlockIndex(children[matched[0]], rawChildren);
    return rawIdx >= 0
      ? matchByPrefix([rawIdx, ...matched.slice(1)], viewRoot)
      : [];
  }

  if (at && typeof at === 'object') {
    const rec = at as Record<string, unknown>;
    if (rec.kind === 'node' && Array.isArray(rec.paths)) {
      const targetRoot =
        typeof rec.root === 'string' && rec.root.length > 0
          ? rec.root
          : viewRoot;
      const outIds = new Set<string>();
      for (const p of rec.paths as readonly Path[]) {
        if (!Array.isArray(p) || p.length === 0) continue;
        for (const hit of matchProjPrefix(p, targetRoot)) outIds.add(hit.id);
      }
      return items.filter((s) => outIds.has(s.id));
    }
    if (
      'anchor' in rec &&
      'focus' in rec &&
      rec.anchor &&
      rec.focus &&
      Array.isArray((rec.anchor as Point).path) &&
      Array.isArray((rec.focus as Point).path)
    ) {
      const targetRange = rec as unknown as Range;
      const targetRoot = selectionRoot(targetRange) ?? viewRoot;
      const mapProjPointToRaw = (pt: Point): Point => {
        if (pt.path.length === 0) return pt;
        const rawIdx = toRawIdx(pt.path[0]);
        return rawIdx >= 0 && rawIdx !== pt.path[0]
          ? { ...pt, path: [rawIdx, ...pt.path.slice(1)] }
          : pt;
      };
      const rawRange: Range = {
        anchor: mapProjPointToRaw(targetRange.anchor),
        focus: mapProjPointToRaw(targetRange.focus),
      };
      const lo = Math.min(
        rawRange.anchor.path[0] ?? 0,
        rawRange.focus.path[0] ?? 0
      );
      const hi = Math.max(
        rawRange.anchor.path[0] ?? 0,
        rawRange.focus.path[0] ?? 0
      );
      return items.filter((s) =>
        s.ranges && s.ranges.length > 0
          ? s.ranges.some(
              (r) =>
                (selectionRoot(r) ?? 'main') === targetRoot &&
                rangesTouch(rawRange, r)
            )
          : Array.isArray(s.path) &&
            s.path.length > 0 &&
            s.path[0] >= lo &&
            s.path[0] <= hi
      );
    }
    if ('path' in rec && Array.isArray(rec.path)) {
      const pt = rec as unknown as Point;
      const targetRoot =
        typeof pt.root === 'string' && pt.root.length > 0 ? pt.root : viewRoot;
      if (typeof pt.offset === 'number') {
        return filterChangesByLocation(editor, items, {
          anchor: pt,
          focus: pt,
          ...(targetRoot !== 'main' ? { root: targetRoot } : {}),
        });
      }
      return matchProjPrefix(rec.path as readonly number[], targetRoot);
    }
  }
  return [];
};

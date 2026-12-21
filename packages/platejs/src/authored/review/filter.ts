import {
  type Descendant,
  type Editor,
  type ElementNode,
  type InternalSession,
  isElementNode,
  type NodeKey,
  type Path,
  pathCompare,
  type Point,
  type Range,
  SelectionApi,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { resolveRawBlockIndex, walkOriginChain } from '../pre-view';
import type { AuthoredChange } from '../types';

const compareDocPoints = (a: Point, b: Point): number => {
  const pc = pathCompare(a.path, b.path);
  return pc !== 0 ? pc : a.offset - b.offset;
};
const rangesTouch = (a: Range, b: Range): boolean => {
  const aRev = compareDocPoints(a.anchor, a.focus) > 0;
  const aStart = aRev ? a.focus : a.anchor;
  const aEnd = aRev ? a.anchor : a.focus;
  const bRev = compareDocPoints(b.anchor, b.focus) > 0;
  const bStart = bRev ? b.focus : b.anchor;
  const bEnd = bRev ? b.anchor : b.focus;
  const aCollapsed = compareDocPoints(aStart, aEnd) === 0;
  const bCollapsed = compareDocPoints(bStart, bEnd) === 0;
  if (!aCollapsed && !bCollapsed) {
    return (
      compareDocPoints(aStart, bEnd) < 0 && compareDocPoints(bStart, aEnd) < 0
    );
  }
  return (
    compareDocPoints(aStart, bEnd) <= 0 && compareDocPoints(bStart, aEnd) <= 0
  );
};
export const filterChangesByLocation = (
  editor: Editor,
  items: readonly AuthoredChange[],
  at: unknown
): readonly AuthoredChange[] => {
  if (at === undefined || items.length === 0) return items;
  const viewRoot = editor.read.view.root() ?? 'main';
  const children = editor.read.children();
  const rawDoc = getRawDocumentValue(editor);
  const rawChildren =
    viewRoot === 'main'
      ? rawDoc.children
      : rawDoc.roots && Object.hasOwn(rawDoc.roots, viewRoot)
        ? rawDoc.roots[viewRoot]
        : [];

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
      const primaryRoot = SelectionApi.root(s.ranges?.[0]) ?? 'main';
      if (prefix.length === 0) return primaryRoot === targetRoot;
      if (primaryRoot === targetRoot && pathMatchesPrefix(s.path, prefix)) {
        return true;
      }
      return Boolean(
        s.ranges?.some((r) => {
          if ((SelectionApi.root(r) ?? 'main') !== targetRoot) return false;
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

  if (Array.isArray(at)) {
    const prefix = at as readonly number[];
    if (prefix.length === 0) return matchByPrefix([], viewRoot);
    const projBlock = children[prefix[0]];
    const rawIdx = projBlock
      ? resolveRawBlockIndex(projBlock, rawChildren)
      : prefix[0];
    return rawIdx >= 0
      ? matchByPrefix([rawIdx, ...prefix.slice(1)], viewRoot)
      : [];
  }

  if (typeof at === 'string' || typeof at === 'number') {
    const keyStr = String(at);
    const session = (EDITOR_INTERNALS.get(editor)?.getRawSession() ??
      editor.getSession()) as InternalSession | undefined;
    const matchesNodeKey = (node: Descendant): boolean => {
      if (!session) return false;
      const hasKey =
        typeof session.hasNodeKey === 'function'
          ? (target: object) => session.hasNodeKey(target)
          : () => true;
      if (hasKey(node) && String(session.getNodeKey(node)) === keyStr) {
        return true;
      }
      return (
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
    const matched =
      findPath(children, (node) => matchesNodeKey(node)) ??
      findPath(
        children,
        (node, idx, depth) =>
          node.id === keyStr || (depth === 0 && `block-${idx}` === keyStr)
      ) ??
      editor.read.nodes.path(at as NodeKey);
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
        const projBlock = children[p[0]];
        const rawIdx = projBlock
          ? resolveRawBlockIndex(projBlock, rawChildren)
          : p[0];
        if (rawIdx < 0) continue;
        for (const hit of matchByPrefix([rawIdx, ...p.slice(1)], targetRoot)) {
          outIds.add(hit.id);
        }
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
      const targetRoot = SelectionApi.root(targetRange) ?? viewRoot;
      const mapProjPointToRaw = (pt: Point): Point => {
        if (pt.path.length === 0) return pt;
        const projBlock = children[pt.path[0]];
        const rawIdx = projBlock
          ? resolveRawBlockIndex(projBlock, rawChildren)
          : pt.path[0];
        return rawIdx >= 0 && rawIdx !== pt.path[0]
          ? { ...pt, path: [rawIdx, ...pt.path.slice(1)] }
          : pt;
      };
      const rawRange: Range = {
        anchor: mapProjPointToRaw(targetRange.anchor),
        focus: mapProjPointToRaw(targetRange.focus),
      };
      return items.filter((s) => {
        if (s.ranges && s.ranges.length > 0) {
          return s.ranges.some(
            (r) =>
              (SelectionApi.root(r) ?? 'main') === targetRoot &&
              rangesTouch(rawRange, r)
          );
        }
        const lo = Math.min(
          rawRange.anchor.path[0] ?? 0,
          rawRange.focus.path[0] ?? 0
        );
        const hi = Math.max(
          rawRange.anchor.path[0] ?? 0,
          rawRange.focus.path[0] ?? 0
        );
        return (
          Array.isArray(s.path) &&
          s.path.length > 0 &&
          s.path[0] >= lo &&
          s.path[0] <= hi
        );
      });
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
      const prefix = rec.path as readonly number[];
      if (prefix.length === 0) return matchByPrefix([], targetRoot);
      const projBlock = children[prefix[0]];
      const rawIdx = projBlock
        ? resolveRawBlockIndex(projBlock, rawChildren)
        : prefix[0];
      return rawIdx >= 0
        ? matchByPrefix([rawIdx, ...prefix.slice(1)], targetRoot)
        : [];
    }
  }
  return [];
};

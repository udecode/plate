import {
  type Descendant,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  pathEquals,
  type Point,
  pointCompare,
  pointEquals,
  type Range,
  rangeEdges,
  rangeIsBackward,
  type RootKey,
} from '../../core';
import { isRecord } from './plateViewAdapter.internal';

export type ProjectedLocationMap = Readonly<{
  mapPoint: (point: Point) => Point | null;
  path: (storedPath: Path) => Path | null;
  range: (storedRange: Range) => Range | null;
}>;

interface LeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly textLen: number;
}

const isExcludedInProjection = (
  node: Descendant,
  projection: 'accepted' | 'proposed'
): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  return (
    Array.isArray(raw) &&
    raw.some(
      (entry) =>
        isRecord(entry) &&
        ((projection === 'accepted' && entry.kind === 'insert') ||
          (projection === 'proposed' && entry.kind === 'delete'))
    )
  );
};

export const EMPTY_LOCATION_MAP: ProjectedLocationMap = Object.freeze({
  mapPoint: () => null,
  path: () => null,
  range: () => null,
});

const collectLinearLeaves = (
  nodes: readonly Descendant[],
  projection?: 'accepted' | 'proposed'
): LeafSpan[] => {
  const spans: LeafSpan[] = [];
  let cursor = 0;
  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (projection && isExcludedInProjection(node, projection)) continue;
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const textLen = node.text.length;
        spans.push({ end: cursor + textLen, path, start: cursor, textLen });
        cursor += textLen;
      } else if (isElementNode(node)) {
        walk(node.children, path);
        if (prefix.length === 0) cursor += 1;
      }
    }
  };
  walk(nodes, []);
  return spans;
};

export const buildRootLocationMap = (
  storedNodes: readonly Descendant[],
  projectedNodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): ProjectedLocationMap => {
  const survivingStored = collectLinearLeaves(storedNodes, projection);
  const projectedLeaves = collectLinearLeaves(projectedNodes);
  const totalProjectedLen = projectedLeaves.at(-1)?.end ?? 0;

  const blockIndexMap = new Map<number, number>();
  let projBlockIdx = 0;
  for (
    let i = 0;
    i < storedNodes.length && projBlockIdx < projectedNodes.length;
    i += 1
  ) {
    if (!isExcludedInProjection(storedNodes[i], projection)) {
      blockIndexMap.set(i, projBlockIdx);
      projBlockIdx += 1;
    }
  }

  const toProjectedPoint = (
    linearOffset: number,
    root?: RootKey
  ): Point | null => {
    const last = projectedLeaves.at(-1);
    if (!last) return null;
    const clamped = Math.max(0, Math.min(linearOffset, totalProjectedLen));
    const span = projectedLeaves.find((s) => clamped <= s.end) ?? last;
    return {
      ...(root && root !== MAIN_ROOT_KEY ? { root } : {}),
      offset: Math.max(0, Math.min(clamped - span.start, span.textLen)),
      path: span.path,
    };
  };

  const toLinear = (
    point: Point
  ): { linear: number; survived: boolean } | null => {
    const exact = survivingStored.find((s) => pathEquals(s.path, point.path));
    if (exact) {
      return {
        linear:
          exact.start + Math.max(0, Math.min(point.offset, exact.textLen)),
        survived: true,
      };
    }
    const next = survivingStored.find(
      (s) =>
        pointCompare(
          { offset: point.offset, path: point.path },
          { offset: 0, path: s.path }
        ) <= 0
    );
    if (next) return { linear: next.start, survived: false };
    const last = survivingStored.at(-1);
    return last ? { linear: last.end, survived: false } : null;
  };

  return Object.freeze({
    mapPoint: (point) => {
      const pos = toLinear(point);
      return pos ? toProjectedPoint(pos.linear, point.root) : null;
    },
    path: (storedPath) => {
      if (storedPath.length === 0) return [];
      const top = blockIndexMap.get(storedPath[0]);
      return top === undefined ? null : [top, ...storedPath.slice(1)];
    },
    range: (range) => {
      const [start, end] = rangeEdges(range);
      const s = toLinear(start);
      const e = toLinear(end);
      if (!s || !e) return null;
      if (pointEquals(start, end)) {
        const pt = s.survived ? toProjectedPoint(s.linear, start.root) : null;
        return pt ? { anchor: pt, focus: pt } : null;
      }
      if (
        (!s.survived && !e.survived && s.linear === e.linear) ||
        s.linear > e.linear
      ) {
        return null;
      }
      const ms = toProjectedPoint(s.linear, start.root);
      const me = toProjectedPoint(e.linear, end.root);
      return ms && me
        ? rangeIsBackward(range)
          ? { anchor: me, focus: ms }
          : { anchor: ms, focus: me }
        : null;
    },
  });
};

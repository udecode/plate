import {
  NodeApi,
  type NodeSelection,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
} from '../..';
import type {
  ResolvedAtomicInterval,
  ResolvedBlockFold,
} from '../decoration-source';
import type { ReactRuntimeEditor } from '../plugin/react-editor';

const stripPointRoot = (point: Point): Point =>
  point.root === undefined ? point : { offset: point.offset, path: point.path };

const withOptionalRoot = (point: Point, root: string | undefined): Point =>
  root === undefined || root === 'main'
    ? stripPointRoot(point)
    : { ...point, root };

const comparePointsLocal = (left: Point, right: Point) =>
  PointApi.compare(stripPointRoot(left), stripPointRoot(right));

export const findStrictlyContainingAtomicInterval = (
  point: Point,
  intervals: readonly ResolvedAtomicInterval[]
): ResolvedAtomicInterval | null => {
  for (const interval of intervals) {
    if (
      comparePointsLocal(point, interval.start) > 0 &&
      comparePointsLocal(point, interval.end) < 0
    ) {
      return interval;
    }
  }

  return null;
};

export const findAtomicIntervalStartingAt = (
  point: Point,
  intervals: readonly ResolvedAtomicInterval[]
): ResolvedAtomicInterval | null => {
  for (const interval of intervals) {
    if (comparePointsLocal(point, interval.start) === 0) {
      return interval;
    }
  }

  return null;
};

export const findAtomicIntervalEndingAt = (
  point: Point,
  intervals: readonly ResolvedAtomicInterval[]
): ResolvedAtomicInterval | null => {
  for (const interval of intervals) {
    if (comparePointsLocal(point, interval.end) === 0) {
      return interval;
    }
  }

  return null;
};

const pickNearestAtomicEdge = (
  point: Point,
  interval: ResolvedAtomicInterval
): Point => {
  if (
    PathApi.equals(point.path, interval.start.path) &&
    PathApi.equals(point.path, interval.end.path)
  ) {
    const distStart = point.offset - interval.start.offset;
    const distEnd = interval.end.offset - point.offset;

    return distEnd < distStart ? interval.end : interval.start;
  }

  return interval.start;
};

export const snapPointOutOfAtomicRanges = (
  point: Point,
  intervals: readonly ResolvedAtomicInterval[],
  direction?: 'backward' | 'forward'
): Point => {
  if (intervals.length === 0) return point;
  const containing = findStrictlyContainingAtomicInterval(point, intervals);

  if (!containing) return point;
  const target =
    direction === 'forward'
      ? containing.end
      : direction === 'backward'
        ? containing.start
        : pickNearestAtomicEdge(point, containing);

  return withOptionalRoot(target, point.root);
};

export const snapSelectionOutOfAtomicRanges = (
  selection: Range,
  intervals: readonly ResolvedAtomicInterval[],
  options: Readonly<{
    direction?: 'backward' | 'forward';
    previousSelection?: Range | null;
  }> = {}
): Range => {
  if (intervals.length === 0) return selection;

  const { direction, previousSelection } = options;

  if (RangeApi.isCollapsed(selection)) {
    const point = selection.focus;
    const inferredDirection =
      direction ??
      (previousSelection
        ? comparePointsLocal(point, previousSelection.focus) > 0
          ? 'forward'
          : comparePointsLocal(point, previousSelection.focus) < 0
            ? 'backward'
            : undefined
        : undefined);
    const snapped = snapPointOutOfAtomicRanges(
      point,
      intervals,
      inferredDirection
    );

    if (PointApi.equals(snapped, point)) return selection;

    return { anchor: snapped, focus: snapped };
  }

  const isBackward = RangeApi.isBackward(selection);
  const anchorDir = isBackward ? 'forward' : 'backward';
  const focusDir = direction ?? (isBackward ? 'backward' : 'forward');
  const nextAnchor = snapPointOutOfAtomicRanges(
    selection.anchor,
    intervals,
    anchorDir
  );
  const nextFocus = snapPointOutOfAtomicRanges(
    selection.focus,
    intervals,
    focusDir
  );

  if (
    PointApi.equals(nextAnchor, selection.anchor) &&
    PointApi.equals(nextFocus, selection.focus)
  ) {
    return selection;
  }

  return { anchor: nextAnchor, focus: nextFocus };
};

export const expandAtomicRangeForEdit = (
  range: Range,
  intervals: readonly ResolvedAtomicInterval[]
): Range => {
  if (intervals.length === 0) return range;
  const isBackward = RangeApi.isBackward(range);
  const [start, end] = RangeApi.edges(range);
  const startContaining = findStrictlyContainingAtomicInterval(
    start,
    intervals
  );
  const endContaining = findStrictlyContainingAtomicInterval(end, intervals);

  if (!startContaining && !endContaining) return range;

  const nextStart = startContaining
    ? withOptionalRoot(startContaining.start, start.root)
    : start;
  const nextEnd = endContaining
    ? withOptionalRoot(endContaining.end, end.root)
    : end;

  return isBackward
    ? { anchor: nextEnd, focus: nextStart }
    : { anchor: nextStart, focus: nextEnd };
};

export type CollapsedDeleteAtomicTarget =
  | Readonly<{ kind: 'nodes'; selection: NodeSelection }>
  | Readonly<{ kind: 'range'; range: Range }>;

const isAtBlockEdge = (
  editor: ReactRuntimeEditor,
  point: Point,
  blockPath: Path,
  edge: 'end' | 'start'
): boolean => {
  try {
    const edgePoint = editor.read((state) =>
      edge === 'start'
        ? state.points.start(blockPath)
        : state.points.end(blockPath)
    );

    return Boolean(edgePoint && comparePointsLocal(point, edgePoint) === 0);
  } catch {
    return false;
  }
};

export const resolveCollapsedDeleteAtomicTarget = ({
  blockFolds,
  direction,
  editor,
  intervals,
  point,
  unit = 'character',
}: Readonly<{
  blockFolds: readonly ResolvedBlockFold[];
  direction: 'backward' | 'forward';
  editor: ReactRuntimeEditor;
  intervals: readonly ResolvedAtomicInterval[];
  point: Point;
  unit?: 'block' | 'character' | 'line' | 'word';
}>): CollapsedDeleteAtomicTarget | null => {
  if (intervals.length > 0) {
    const containing = findStrictlyContainingAtomicInterval(point, intervals);

    if (containing) {
      return {
        kind: 'range',
        range: {
          anchor: withOptionalRoot(containing.start, point.root),
          focus: withOptionalRoot(containing.end, point.root),
        },
      };
    }

    if (unit === 'character') {
      const adjacent =
        direction === 'backward'
          ? findAtomicIntervalEndingAt(point, intervals)
          : findAtomicIntervalStartingAt(point, intervals);

      if (adjacent) {
        return {
          kind: 'range',
          range: {
            anchor: withOptionalRoot(adjacent.start, point.root),
            focus: withOptionalRoot(adjacent.end, point.root),
          },
        };
      }
    }

    const otherPoint = editor.read((state) =>
      direction === 'backward'
        ? state.points.before(point, { unit })
        : state.points.after(point, { unit })
    );

    if (otherPoint && !PointApi.equals(otherPoint, point)) {
      if (unit === 'character') {
        // Cross-leaf character delete: e.g. caret at offset 0 of a text node
        // right after an inline atomic range ending at the previous leaf's end.
        const crossLeafInterval =
          findStrictlyContainingAtomicInterval(otherPoint, intervals) ??
          (direction === 'backward'
            ? findAtomicIntervalEndingAt(otherPoint, intervals)
            : findAtomicIntervalStartingAt(otherPoint, intervals));

        if (crossLeafInterval) {
          return {
            kind: 'range',
            range: {
              anchor: withOptionalRoot(crossLeafInterval.start, point.root),
              focus: withOptionalRoot(crossLeafInterval.end, point.root),
            },
          };
        }
      }

      const candidateRange: Range =
        direction === 'backward'
          ? { anchor: otherPoint, focus: point }
          : { anchor: point, focus: otherPoint };
      const expanded = expandAtomicRangeForEdit(candidateRange, intervals);

      if (expanded !== candidateRange) {
        return {
          kind: 'range',
          range: expanded,
        };
      }
    }
  }

  if (blockFolds.length === 0) return null;

  const localPoint = stripPointRoot(point);

  for (const fold of blockFolds) {
    const parentDepth = fold.parentPath.length;

    if (localPoint.path.length <= parentDepth) continue;
    if (
      parentDepth > 0 &&
      !PathApi.equals(localPoint.path.slice(0, parentDepth), fold.parentPath)
    ) {
      continue;
    }

    const childIndex = localPoint.path[parentDepth];
    const blockPath = [...fold.parentPath, childIndex];

    if (
      direction === 'backward' &&
      childIndex === fold.toIndex + 1 &&
      isAtBlockEdge(editor, point, blockPath, 'start')
    ) {
      const validPaths = fold.coveredPaths.filter((coveredPath) =>
        editor.read((state) => {
          const node = state.nodes.get(coveredPath)?.[0];

          return Boolean(node && NodeApi.isElement(node));
        })
      );
      const [firstPath, ...restPaths] = validPaths;

      if (firstPath) {
        return {
          kind: 'nodes',
          selection: SelectionApi.nodes([firstPath, ...restPaths], {
            mode: 'block',
            ...(point.root ? { root: point.root } : {}),
          }),
        };
      }
    }

    if (
      direction === 'forward' &&
      childIndex === fold.fromIndex - 1 &&
      isAtBlockEdge(editor, point, blockPath, 'end')
    ) {
      const validPaths = fold.coveredPaths.filter((coveredPath) =>
        editor.read((state) => {
          const node = state.nodes.get(coveredPath)?.[0];

          return Boolean(node && NodeApi.isElement(node));
        })
      );
      const [firstPath, ...restPaths] = validPaths;

      if (firstPath) {
        return {
          kind: 'nodes',
          selection: SelectionApi.nodes([firstPath, ...restPaths], {
            mode: 'block',
            ...(point.root ? { root: point.root } : {}),
          }),
        };
      }
    }
  }

  return null;
};

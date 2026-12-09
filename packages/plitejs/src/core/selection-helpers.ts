import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import {
  type EditorSelection,
  type RecordSelection,
  SelectionApi,
  type TextSelection,
} from '../interfaces/selection';
import { MAIN_ROOT_KEY } from '../internal/root-location';

const normalizePointRoot = (
  point: Point,
  namedRoot: string | undefined
): Point => {
  if (namedRoot === undefined) {
    if (point.root === undefined) return point;
    const { root: _root, ...rest } = point;

    return Object.freeze(rest);
  }

  return point.root === namedRoot
    ? point
    : Object.freeze({ ...point, root: namedRoot });
};

/**
 * Exhaustively normalizes all 4 `EditorSelection` arms to `root` (stripping
 * `root` for `MAIN_ROOT_KEY` and attaching `root` for named roots).
 */
export const normalizeSelectionRoot = <T extends EditorSelection>(
  selection: T,
  root: string
): T => {
  const namedRoot = root === MAIN_ROOT_KEY ? undefined : root;

  switch (selection.kind) {
    case 'node': {
      return selection.root === namedRoot
        ? selection
        : (SelectionApi.nodes(selection.paths, {
            anchorPath: selection.anchorPath,
            focusPath: selection.focusPath,
            mode: selection.mode,
            ...(namedRoot === undefined ? {} : { root: namedRoot }),
          }) as T);
    }

    case 'grid': {
      return selection.root === namedRoot
        ? selection
        : (SelectionApi.grid({
            anchorCellPath: selection.anchorCellPath,
            focusCellPath: selection.focusCellPath,
            ...(namedRoot === undefined ? {} : { root: namedRoot }),
          }) as T);
    }

    case 'multi-range': {
      let changed = false;
      const ranges = selection.ranges.map((range) => {
        const anchor = normalizePointRoot(range.anchor, namedRoot);
        const focus = normalizePointRoot(range.focus, namedRoot);

        if (anchor === range.anchor && focus === range.focus) {
          return range;
        }
        changed = true;

        return Object.freeze({ anchor, focus });
      });

      if (!changed) return selection;

      return Object.freeze({
        ...selection,
        ranges: Object.freeze(ranges),
      }) as T;
    }

    case 'record': {
      return selection;
    }

    case 'text': {
      const anchor = normalizePointRoot(selection.anchor, namedRoot);
      const focus = normalizePointRoot(selection.focus, namedRoot);

      if (anchor === selection.anchor && focus === selection.focus) {
        return selection;
      }

      return Object.freeze({
        ...selection,
        anchor,
        focus,
      }) as T;
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const freezePoint = (point: Point): Point => {
  const path = Object.isFrozen(point.path)
    ? point.path
    : Object.freeze([...point.path]);

  return Object.isFrozen(point) && path === point.path
    ? point
    : Object.freeze({ ...point, path });
};

/**
 * Updates a `TextSelection`'s mapped endpoints while enforcing the invariant
 * that insertion `marks` only exist on collapsed text selections.
 */
export const withMappedTextSelection = (
  selection: TextSelection,
  anchor: Point,
  focus: Point
): TextSelection => {
  const frozenAnchor = freezePoint(anchor);
  const frozenFocus = freezePoint(focus);

  if (
    selection.marks !== undefined &&
    !PointApi.equals(frozenAnchor, frozenFocus)
  ) {
    const { marks: _marks, ...rest } = selection;

    return Object.freeze({
      ...rest,
      anchor: frozenAnchor,
      focus: frozenFocus,
    });
  }

  return Object.freeze({
    ...selection,
    anchor: frozenAnchor,
    focus: frozenFocus,
  });
};

/**
 * Filters a `RecordSelection` to IDs matching `keep`. Endpoints are chosen
 * strictly from the surviving visible IDs (falling back to the first surviving
 * ID when `anchorId` or `focusId` is excluded) so hidden IDs never perturb
 * visible selection endpoints.
 */
export const filterRecordSelectionIds = (
  selection: RecordSelection,
  keep: (id: string) => boolean
): RecordSelection | null => {
  const surviving: string[] = [];

  for (const id of selection.ids) {
    if (keep(id)) {
      surviving.push(id);
    }
  }

  const first = surviving[0];

  if (!first) return null;
  if (surviving.length === selection.ids.length) {
    return selection;
  }

  const anchorId = surviving.includes(selection.anchorId)
    ? selection.anchorId
    : first;
  const focusId = surviving.includes(selection.focusId)
    ? selection.focusId
    : first;

  return SelectionApi.records(
    selection.recordSet,
    [first, ...surviving.slice(1)],
    { anchorId, focusId }
  );
};

/**
 * Picks the surviving entry index whose original index is closest to
 * `targetPrimaryIndex`. Preserves the original primary entry whenever it
 * survives, and otherwise selects the nearest survivor.
 */
export const pickNearestSurvivingIndex = (
  entries: ReadonlyArray<Readonly<{ origIndex: number }>>,
  targetPrimaryIndex: number
): number => {
  let primaryIndex = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < entries.length; i += 1) {
    const dist = Math.abs(entries[i].origIndex - targetPrimaryIndex);

    if (dist < bestDist) {
      bestDist = dist;
      primaryIndex = i;
    }
  }

  return primaryIndex;
};

/**
 * Resolves surviving node-selection endpoints while preserving selection
 * direction (`backward` means anchor falls back to the last survivor and
 * focus falls back to the first survivor).
 */
export const resolveSurvivingNodeEndpoints = <T>(
  survivors: readonly [T, ...T[]],
  anchor: T | null,
  focus: T | null,
  backward: boolean
): Readonly<{ anchor: T; focus: T }> => {
  const first = survivors[0];
  const last = survivors.at(-1) ?? first;

  return {
    anchor: anchor ?? (backward ? last : first),
    focus: focus ?? (backward ? first : last),
  };
};

/**
 * Collects every top-level block slot index covered by a range (inclusive of
 * both anchor and focus slots).
 */
export const collectCoveredTopLevelSlots = (
  anchorPath: Path,
  focusPath: Path
): number[] => {
  const start = Math.min(anchorPath[0] ?? 0, focusPath[0] ?? 0);
  const end = Math.max(anchorPath[0] ?? 0, focusPath[0] ?? 0);
  const slots: number[] = [];

  for (let slot = start; slot <= end; slot += 1) {
    slots.push(slot);
  }

  return slots;
};

/** Finds an exact or ancestor path in canonical node-selection paths. */
export const matchCanonicalNodePath = (
  canonicalPaths: readonly Path[],
  candidate: Path | null
): Path | null => {
  if (!candidate) return null;

  return (
    canonicalPaths.find(
      (path) =>
        PathApi.equals(path, candidate) || PathApi.isAncestor(path, candidate)
    ) ?? null
  );
};

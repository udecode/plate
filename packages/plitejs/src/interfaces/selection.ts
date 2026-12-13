import { areLiveValuesEqual, cloneFrozen } from '../core/clone';
import {
  assertNamedDocumentRootKey,
  isDocumentRootKey,
} from '../internal/root-location';
import type { NamedRootKey } from './editor';
import type { Path } from './path';
import { PathApi } from './path';
import type { Point } from './point';
import { PointApi } from './point';
import type { Range } from './range';
import type { RecordSetHandle } from './schema';

export type SelectionAssociation = 'backward' | 'forward';

export type TextSelection = Range &
  Readonly<{
    /** Side of the focus point that survives edits at the same position. */
    affinity?: SelectionAssociation;
    kind: 'text';
    /** Explicit properties for the next insertion at this collapsed selection. */
    marks?: Readonly<Record<string, unknown>>;
  }>;

/**
 * How a node selection was made: `block` for block gestures such as a marquee,
 * a drag handle or block arrows, `object` for picking one object itself, such
 * as clicking an image.
 */
export type NodeSelectionMode = 'block' | 'object';

export type NodeSelection = Readonly<{
  /** First exact selected node in the user's selection direction. */
  anchorPath: Path;
  /** Active exact selected node in the user's selection direction. */
  focusPath: Path;
  kind: 'node';
  /**
   * Named root containing every selected path. Without it, a stored selection
   * is in the primary root, and a target is in the root of the editor or view
   * that reads it.
   */
  root?: NamedRootKey;
}> &
  (
    | Readonly<{ mode: 'block'; paths: readonly [Path, ...Path[]] }>
    | Readonly<{ mode: 'object'; paths: readonly [Path] }>
  );

/**
 * Canonical multi-range text selection (`ranges.length >= 2`, sorted ascending
 * and pairwise disjoint within one document root). Single-range inputs
 * normalize to `TextSelection` via `SelectionApi.multiRange`.
 */
export type MultiRangeSelection = Readonly<{
  kind: 'multi-range';
  /** Index of the primary (native-DOM-owning) range in `ranges`. */
  primaryIndex: number;
  ranges: readonly [Range, Range, ...Range[]];
}>;

/**
 * Schema-neutral 2D grid cell selection addressed by its anchor and focus cell
 * paths inside one owning grid (`gridPath = anchorCellPath.slice(0, -2)`).
 */
export type GridCellSelection = Readonly<{
  /** Exact path of the anchor cell (`[...gridPath, rowIndex, cellIndex]`). */
  anchorCellPath: Path;
  /** Exact path of the active focus cell (`[...gridPath, rowIndex, cellIndex]`). */
  focusCellPath: Path;
  kind: 'grid';
  /**
   * Named root containing the grid. Omit to target the primary root.
   */
  root?: NamedRootKey;
}>;

/** Inclusive 2D slot bounds of a resolved grid selection. */
export type GridSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

/** Span-closed 2D cell footprint resolved from a `GridCellSelection`. */
export type ResolvedGridSelection = Readonly<{
  anchorCellPath: Path;
  bounds: GridSelectionBounds;
  cellPaths: readonly [Path, ...Path[]];
  complete: boolean;
  focusCellPath: Path;
  gridPath: Path;
  root?: NamedRootKey;
}>;

/**
 * Generic selection over one document-scoped `#1` CRDT record set.
 * `ids` is a non-empty frozen tuple of unique IDs sorted in UTF-16 code-unit
 * order; `anchorId` and `focusId` are exact members of `ids`.
 */
export type RecordSelection = Readonly<{
  anchorId: string;
  focusId: string;
  ids: readonly [string, ...string[]];
  kind: 'record';
  recordSet: string;
}>;

export type EditorSelection =
  | GridCellSelection
  | MultiRangeSelection
  | NodeSelection
  | RecordSelection
  | TextSelection;

export type Selection<
  TSelection extends EditorSelection = EditorSelection,
> = TSelection | null;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);

  return proto === null || Object.getPrototypeOf(proto) === null;
};

const INTERNAL_RECORD_SETS = new Set(['record-meta', 'shared-state']);

const compareRecordIds = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

const isValidRecordSetName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  !INTERNAL_RECORD_SETS.has(value);

const isCanonicalRecordIds = (
  value: unknown
): value is readonly [string, ...string[]] => {
  if (!Array.isArray(value) || value.length === 0) return false;

  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) return false;
    const id = value[index];

    if (typeof id !== 'string' || id.length === 0) return false;
    if (index > 0 && compareRecordIds(value[index - 1], id) >= 0) {
      return false;
    }
  }

  return true;
};

const canonicalizeRecordIds = (
  ids: readonly [string, ...string[]]
): readonly [string, ...string[]] => {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('A record selection requires at least one record id.');
  }

  const copied: string[] = [];

  for (let index = 0; index < ids.length; index += 1) {
    if (!(index in ids)) {
      throw new Error('Record selection ids must be non-empty strings.');
    }
    const id = ids[index];

    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('Record selection ids must be non-empty strings.');
    }

    copied.push(id);
  }

  copied.sort(compareRecordIds);

  const canonical: string[] = [];

  for (const id of copied) {
    if (canonical.at(-1) !== id) {
      canonical.push(id);
    }
  }

  const first = canonical[0];

  if (!first) {
    throw new Error('A record selection requires at least one record id.');
  }

  return Object.freeze([first, ...canonical.slice(1)]) as readonly [
    string,
    ...string[],
  ];
};

type RecordSelectionOptions = Readonly<
  { anchorId?: never; focusId?: never } | { anchorId: string; focusId: string }
>;

const hasOnlyKeys = (
  value: Record<string, unknown>,
  keys: readonly string[]
) => {
  const keySet = new Set(keys);

  return Object.keys(value).every((key) => keySet.has(key));
};

const readStrictPath = (value: unknown): Path | null => {
  if (!Array.isArray(value)) return null;

  const copy: number[] = [];

  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) return null;
    const segment = value[index];

    if (!Number.isSafeInteger(segment) || segment < 0) return null;
    copy.push(segment);
  }

  return copy;
};

const isStrictPath = (value: unknown): value is Path =>
  readStrictPath(value) !== null;

const compareExactPaths = (left: Path, right: Path) =>
  PathApi.compare(left, right) || left.length - right.length;

const isCanonicalPaths = (
  value: unknown
): value is readonly [Path, ...Path[]] => {
  if (!Array.isArray(value) || value.length === 0) return false;

  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) return false;
    const path = value[index];

    if (!isStrictPath(path)) return false;
    if (
      index > 0 &&
      (compareExactPaths(value[index - 1], path) >= 0 ||
        PathApi.isAncestor(value[index - 1], path))
    ) {
      return false;
    }
  }

  return true;
};

const canonicalizePaths = (
  paths: readonly [Path, ...Path[]]
): [Path, ...Path[]] => {
  if (!Array.isArray(paths)) {
    throw new Error('Node selection paths must be valid editor paths.');
  }

  const copied: Path[] = [];

  for (let index = 0; index < paths.length; index += 1) {
    if (!(index in paths)) {
      throw new Error('Node selection paths must be valid editor paths.');
    }
    const candidate = readStrictPath(paths[index]);

    if (!candidate) {
      throw new Error('Node selection paths must be valid editor paths.');
    }

    copied.push(candidate);
  }

  const canonical: Path[] = [];

  for (const path of copied.sort(compareExactPaths)) {
    const last = canonical.at(-1);

    if (
      last &&
      (PathApi.equals(last, path) || PathApi.isAncestor(last, path))
    ) {
      continue;
    }

    canonical.push(Object.freeze(path));
  }
  const first = canonical[0];

  if (!first) {
    throw new Error('A node selection requires at least one path.');
  }

  return Object.freeze([first, ...canonical.slice(1)]) as [Path, ...Path[]];
};

type NodeSelectionOptions = Readonly<
  { mode: NodeSelectionMode; root?: NamedRootKey } & (
    | { anchorPath?: never; focusPath?: never }
    | { anchorPath: Path; focusPath: Path }
  )
>;

const hasExactPath = (paths: readonly Path[], target: Path) =>
  paths.some((path) => PathApi.equals(path, target));

const findExactPath = (paths: readonly Path[], target: Path) =>
  paths.find((path) => PathApi.equals(path, target));

const readStrictPoint = (value: unknown): Point | null => {
  if (
    !isPlainObject(value) ||
    !hasOnlyKeys(value, ['offset', 'path', 'root'])
  ) {
    return null;
  }

  const { offset } = value;

  if (!Number.isSafeInteger(offset) || (offset as number) < 0) {
    return null;
  }

  const path = readStrictPath(value.path);

  if (!path) return null;

  const { root } = value;

  if (
    root !== undefined &&
    (typeof root !== 'string' || root === 'main' || !isDocumentRootKey(root))
  ) {
    return null;
  }

  return {
    offset: offset as number,
    path,
    ...(root === undefined ? {} : { root }),
  };
};

const isStrictPoint = (value: unknown): value is Point =>
  readStrictPoint(value) !== null;

const isMarks = (value: unknown): value is Readonly<Record<string, unknown>> =>
  isPlainObject(value);

const assertAcyclicMarkValue = (
  value: unknown,
  seen = new Set<object>()
): void => {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    throw new Error('Invalid text selection marks.');
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        if (index in value) assertAcyclicMarkValue(value[index], seen);
      }
      return;
    }
    if (value instanceof Map) {
      for (const [k, v] of value.entries()) {
        assertAcyclicMarkValue(k, seen);
        assertAcyclicMarkValue(v, seen);
      }
      return;
    }
    if (value instanceof Set) {
      for (const item of value.values()) {
        assertAcyclicMarkValue(item, seen);
      }
      return;
    }
    for (const key of Object.keys(value)) {
      assertAcyclicMarkValue((value as Record<string, unknown>)[key], seen);
    }
  } finally {
    seen.delete(value);
  }
};

const freezeSelectionMarks = (
  marks: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> => {
  assertAcyclicMarkValue(marks);

  return cloneFrozen(marks);
};

type MultiRangeSelectionOptions = Readonly<{
  primaryIndex?: number;
}>;

type GridCellSelectionInput = Readonly<{
  anchorCellPath: Path;
  focusCellPath: Path;
  root?: NamedRootKey;
}>;

const readStrictRange = (value: unknown): Range | null => {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ['anchor', 'focus'])) {
    return null;
  }

  const anchor = readStrictPoint(value.anchor);
  const focus = readStrictPoint(value.focus);

  if (!anchor || !focus || anchor.root !== focus.root) {
    return null;
  }

  return { anchor, focus };
};

const freezeRange = (range: Range): Range =>
  Object.freeze({
    anchor: Object.freeze({
      offset: range.anchor.offset,
      path: Object.freeze([...range.anchor.path]),
      ...(range.anchor.root === undefined ? {} : { root: range.anchor.root }),
    }),
    focus: Object.freeze({
      offset: range.focus.offset,
      path: Object.freeze([...range.focus.path]),
      ...(range.focus.root === undefined ? {} : { root: range.focus.root }),
    }),
  });

const rangeEdges = (range: Range): readonly [Point, Point, boolean] => {
  const backward = PointApi.compare(range.anchor, range.focus) > 0;

  return backward
    ? [range.focus, range.anchor, true]
    : [range.anchor, range.focus, false];
};

const CANONICAL_SELECTIONS = new WeakSet<object>();

const mintSelection = <T extends EditorSelection>(selection: T): T => {
  Object.freeze(selection);
  CANONICAL_SELECTIONS.add(selection);

  return selection;
};

const isCanonicalSelection = (value: unknown): value is EditorSelection =>
  typeof value === 'object' &&
  value !== null &&
  CANONICAL_SELECTIONS.has(value);

const sharesGridParent = (anchorCellPath: Path, focusCellPath: Path) =>
  anchorCellPath.length >= 3 &&
  focusCellPath.length === anchorCellPath.length &&
  PathApi.equals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2));

export const SelectionApi = Object.freeze({
  equals(left: Selection, right: Selection): boolean {
    return areLiveValuesEqual(left, right);
  },
  grid(input: GridCellSelectionInput): GridCellSelection {
    if (
      !isPlainObject(input) ||
      !hasOnlyKeys(input, ['anchorCellPath', 'focusCellPath', 'root'])
    ) {
      throw new Error('Invalid grid cell selection.');
    }

    const anchorCellPath = readStrictPath(input.anchorCellPath);
    const focusCellPath = readStrictPath(input.focusCellPath);

    if (
      !anchorCellPath ||
      !focusCellPath ||
      !sharesGridParent(anchorCellPath, focusCellPath)
    ) {
      throw new Error(
        'Grid cell selection endpoints must share one owning grid path.'
      );
    }
    const { root } = input;

    if (root !== undefined) {
      assertNamedDocumentRootKey(root);
    }

    return mintSelection({
      anchorCellPath: Object.freeze(anchorCellPath),
      focusCellPath: Object.freeze(focusCellPath),
      kind: 'grid',
      ...(root === undefined ? {} : { root }),
    });
  },
  isGrid(value: unknown): value is GridCellSelection {
    if (isCanonicalSelection(value)) return value.kind === 'grid';

    return (
      isPlainObject(value) &&
      hasOnlyKeys(value, ['anchorCellPath', 'focusCellPath', 'kind', 'root']) &&
      value.kind === 'grid' &&
      (value.root === undefined ||
        (typeof value.root === 'string' &&
          value.root !== 'main' &&
          isDocumentRootKey(value.root))) &&
      isStrictPath(value.anchorCellPath) &&
      isStrictPath(value.focusCellPath) &&
      sharesGridParent(value.anchorCellPath, value.focusCellPath)
    );
  },
  isMultiRange(value: unknown): value is MultiRangeSelection {
    if (isCanonicalSelection(value)) return value.kind === 'multi-range';

    if (
      !isPlainObject(value) ||
      !hasOnlyKeys(value, ['kind', 'primaryIndex', 'ranges']) ||
      value.kind !== 'multi-range' ||
      !Array.isArray(value.ranges) ||
      value.ranges.length < 2 ||
      !Number.isSafeInteger(value.primaryIndex) ||
      (value.primaryIndex as number) < 0 ||
      (value.primaryIndex as number) >= value.ranges.length
    ) {
      return false;
    }

    let expectedRoot: NamedRootKey | undefined;
    let prevEnd: Point | null = null;

    for (let index = 0; index < value.ranges.length; index += 1) {
      if (!(index in value.ranges)) return false;
      const range = readStrictRange(value.ranges[index]);

      if (!range) return false;
      if (index === 0) {
        expectedRoot = range.anchor.root;
      } else if (range.anchor.root !== expectedRoot) {
        return false;
      }

      const [start, end] = rangeEdges(range);

      if (prevEnd && PointApi.compare(prevEnd, start) >= 0) {
        return false;
      }
      prevEnd = end;
    }

    return true;
  },
  isNode(value: unknown): value is NodeSelection {
    if (isCanonicalSelection(value)) return value.kind === 'node';

    return (
      isPlainObject(value) &&
      hasOnlyKeys(value, [
        'anchorPath',
        'focusPath',
        'kind',
        'mode',
        'paths',
        'root',
      ]) &&
      value.kind === 'node' &&
      (value.mode === 'block' ||
        (value.mode === 'object' &&
          Array.isArray(value.paths) &&
          value.paths.length === 1)) &&
      (value.root === undefined ||
        (typeof value.root === 'string' &&
          value.root !== 'main' &&
          isDocumentRootKey(value.root))) &&
      isCanonicalPaths(value.paths) &&
      isStrictPath(value.anchorPath) &&
      isStrictPath(value.focusPath) &&
      hasExactPath(value.paths, value.anchorPath) &&
      hasExactPath(value.paths, value.focusPath)
    );
  },
  isRecord(value: unknown): value is RecordSelection {
    if (isCanonicalSelection(value)) return value.kind === 'record';

    return (
      isPlainObject(value) &&
      hasOnlyKeys(value, ['anchorId', 'focusId', 'ids', 'kind', 'recordSet']) &&
      value.kind === 'record' &&
      isValidRecordSetName(value.recordSet) &&
      isCanonicalRecordIds(value.ids) &&
      typeof value.anchorId === 'string' &&
      typeof value.focusId === 'string' &&
      value.ids.includes(value.anchorId) &&
      value.ids.includes(value.focusId)
    );
  },
  isSelection(value: unknown): value is EditorSelection {
    if (isCanonicalSelection(value)) return true;
    if (!isPlainObject(value) || typeof value.kind !== 'string') return false;
    if (value.kind === 'node') return SelectionApi.isNode(value);
    if (value.kind === 'text') return SelectionApi.isText(value);
    if (value.kind === 'multi-range') return SelectionApi.isMultiRange(value);
    if (value.kind === 'grid') return SelectionApi.isGrid(value);
    if (value.kind === 'record') return SelectionApi.isRecord(value);

    return false;
  },
  isText(value: unknown): value is TextSelection {
    if (isCanonicalSelection(value)) return value.kind === 'text';

    return (
      isPlainObject(value) &&
      hasOnlyKeys(value, ['affinity', 'anchor', 'focus', 'kind', 'marks']) &&
      value.kind === 'text' &&
      isStrictPoint(value.anchor) &&
      isStrictPoint(value.focus) &&
      value.anchor.root === value.focus.root &&
      (value.affinity === undefined ||
        value.affinity === 'backward' ||
        value.affinity === 'forward') &&
      (value.marks === undefined || isMarks(value.marks)) &&
      (value.marks === undefined || PointApi.equals(value.anchor, value.focus))
    );
  },
  multiRange(
    ranges: readonly [Range, ...Range[]],
    options: MultiRangeSelectionOptions = {}
  ): MultiRangeSelection | TextSelection {
    if (!Array.isArray(ranges) || ranges.length === 0) {
      throw new Error('A multi-range selection requires at least one range.');
    }
    if (!isPlainObject(options) || !hasOnlyKeys(options, ['primaryIndex'])) {
      throw new Error('Invalid multi-range selection options.');
    }

    const rawPrimaryIndex = options.primaryIndex ?? 0;

    if (
      !Number.isSafeInteger(rawPrimaryIndex) ||
      rawPrimaryIndex < 0 ||
      rawPrimaryIndex >= ranges.length
    ) {
      throw new Error('Multi-range selection primaryIndex is out of bounds.');
    }

    type Entry = {
      backward: boolean;
      end: Point;
      isPrimary: boolean;
      start: Point;
    };

    const entries: Entry[] = [];
    let expectedRoot: NamedRootKey | undefined;

    for (let index = 0; index < ranges.length; index += 1) {
      if (!(index in ranges)) {
        throw new Error('Invalid multi-range selection range.');
      }

      const candidate = ranges[index];

      if (!isPlainObject(candidate)) {
        throw new Error('Invalid multi-range selection range.');
      }

      const anchor = readStrictPoint(candidate.anchor);
      const focus = readStrictPoint(candidate.focus);

      if (!anchor || !focus) {
        throw new Error('Invalid multi-range selection range.');
      }
      if (anchor.root !== focus.root) {
        throw new Error('Cannot target multiple editor roots in one range.');
      }
      if (index === 0) {
        expectedRoot = anchor.root;
      } else if (anchor.root !== expectedRoot) {
        throw new Error(
          'Cannot target multiple editor roots in one multi-range selection.'
        );
      }

      const [start, end, backward] = rangeEdges({ anchor, focus });

      entries.push({
        backward,
        end,
        isPrimary: index === rawPrimaryIndex,
        start,
      });
    }

    entries.sort(
      (left, right) =>
        PointApi.compare(left.start, right.start) ||
        PointApi.compare(left.end, right.end)
    );

    const merged: Entry[] = [entries[0]];

    for (let index = 1; index < entries.length; index += 1) {
      const current = merged.at(-1);
      const next = entries[index];

      if (!current) continue;

      if (PointApi.compare(current.end, next.start) >= 0) {
        if (PointApi.compare(next.end, current.end) > 0) {
          current.end = next.end;
        }
        if (next.isPrimary) {
          current.isPrimary = true;
          current.backward = next.backward;
        }
      } else {
        merged.push(next);
      }
    }

    const toRange = (entry: Entry): Range => {
      const isCollapsed = PointApi.equals(entry.start, entry.end);
      const backward = !isCollapsed && entry.backward;

      return freezeRange({
        anchor: backward ? entry.end : entry.start,
        focus: backward ? entry.start : entry.end,
      });
    };

    if (merged.length === 1) {
      return SelectionApi.text(toRange(merged[0]));
    }

    let primaryIndex = merged.findIndex((entry) => entry.isPrimary);

    if (primaryIndex === -1) primaryIndex = 0;

    return mintSelection({
      kind: 'multi-range',
      primaryIndex,
      ranges: Object.freeze(merged.map(toRange) as [Range, Range, ...Range[]]),
    });
  },
  nodes(
    paths: readonly [Path, ...Path[]],
    options: NodeSelectionOptions
  ): NodeSelection {
    if (
      !isPlainObject(options) ||
      !hasOnlyKeys(options, ['anchorPath', 'focusPath', 'mode', 'root'])
    ) {
      throw new Error('Invalid node selection options.');
    }

    const { mode, root } = options;

    if (mode !== 'block' && mode !== 'object') {
      throw new Error("Node selection mode must be 'block' or 'object'.");
    }
    if (root !== undefined) {
      assertNamedDocumentRootKey(root);
    }

    const canonicalPaths = canonicalizePaths(paths);

    if (mode === 'object' && canonicalPaths.length !== 1) {
      throw new Error('An object node selection holds exactly one path.');
    }

    const anchorPath =
      options.anchorPath === undefined
        ? canonicalPaths[0]
        : (() => {
            const parsed = readStrictPath(options.anchorPath);

            return parsed ? findExactPath(canonicalPaths, parsed) : undefined;
          })();
    const focusPath =
      options.focusPath === undefined
        ? canonicalPaths.at(-1)
        : (() => {
            const parsed = readStrictPath(options.focusPath);

            return parsed ? findExactPath(canonicalPaths, parsed) : undefined;
          })();

    if (!anchorPath) {
      throw new Error(
        'Node selection anchorPath must be an exact selected path.'
      );
    }
    if (!focusPath) {
      throw new Error(
        'Node selection focusPath must be an exact selected path.'
      );
    }

    return mintSelection({
      anchorPath,
      focusPath,
      kind: 'node',
      mode,
      paths: canonicalPaths,
      ...(root === undefined ? {} : { root }),
    } as NodeSelection);
  },
  records(
    recordSet: RecordSetHandle | string,
    ids: readonly [string, ...string[]],
    options: RecordSelectionOptions = {}
  ): RecordSelection {
    const resolvedSet =
      typeof recordSet === 'string'
        ? recordSet
        : isPlainObject(recordSet) && typeof recordSet.name === 'string'
          ? recordSet.name
          : '';

    if (!isValidRecordSetName(resolvedSet)) {
      throw new Error('Invalid record selection recordSet.');
    }
    if (
      !isPlainObject(options) ||
      !hasOnlyKeys(options, ['anchorId', 'focusId'])
    ) {
      throw new Error('Invalid record selection options.');
    }
    if ((options.anchorId === undefined) !== (options.focusId === undefined)) {
      throw new Error(
        'Record selection anchorId and focusId must both be provided or omitted.'
      );
    }

    const canonicalIds = canonicalizeRecordIds(ids);
    const anchorId =
      options.anchorId === undefined ? canonicalIds[0] : options.anchorId;
    const focusId =
      options.focusId === undefined
        ? (canonicalIds.at(-1) ?? canonicalIds[0])
        : options.focusId;

    if (typeof anchorId !== 'string' || !canonicalIds.includes(anchorId)) {
      throw new Error(
        'Record selection anchorId must be an exact selected record id.'
      );
    }
    if (typeof focusId !== 'string' || !canonicalIds.includes(focusId)) {
      throw new Error(
        'Record selection focusId must be an exact selected record id.'
      );
    }

    return mintSelection({
      anchorId,
      focusId,
      ids: canonicalIds,
      kind: 'record',
      recordSet: resolvedSet,
    });
  },
  root(selection: Range | Selection): NamedRootKey | undefined {
    if (!selection) return undefined;

    if (isCanonicalSelection(selection)) {
      if (selection.kind === 'record') return undefined;
      if (selection.kind === 'node' || selection.kind === 'grid') {
        return selection.root;
      }
      if (selection.kind === 'multi-range') {
        return selection.ranges[0].anchor.root;
      }

      return selection.anchor.root;
    }

    if (SelectionApi.isRecord(selection)) {
      return undefined;
    }

    if (SelectionApi.isNode(selection) || SelectionApi.isGrid(selection)) {
      return selection.root;
    }

    if (SelectionApi.isMultiRange(selection)) {
      const { root } = selection.ranges[0].anchor;

      if (root !== undefined) assertNamedDocumentRootKey(root);

      return root;
    }

    if (
      !isPlainObject(selection) ||
      !isPlainObject(selection.anchor) ||
      !isPlainObject(selection.focus)
    ) {
      throw new Error('Invalid editor selection.');
    }

    const anchorRoot = selection.anchor.root;
    const focusRoot = selection.focus.root;

    if (anchorRoot !== undefined) assertNamedDocumentRootKey(anchorRoot);
    if (focusRoot !== undefined) assertNamedDocumentRootKey(focusRoot);
    if (anchorRoot !== focusRoot) {
      throw new Error('Cannot target multiple editor roots in one range.');
    }

    return anchorRoot;
  },
  text(
    range: Range,
    options: Omit<TextSelection, keyof Range | 'kind'> = {}
  ): TextSelection {
    if (!isPlainObject(range)) {
      throw new Error('Invalid text editor selection.');
    }

    const parsedAnchor = readStrictPoint(range.anchor);
    const parsedFocus = readStrictPoint(range.focus);

    if (!parsedAnchor || !parsedFocus) {
      throw new Error('Invalid text editor selection.');
    }

    const anchorRoot = parsedAnchor.root;
    const focusRoot = parsedFocus.root;

    if (anchorRoot !== focusRoot) {
      throw new Error('Cannot target multiple editor roots in one range.');
    }
    if (
      !isPlainObject(options) ||
      !hasOnlyKeys(options, ['affinity', 'marks'])
    ) {
      throw new Error('Invalid text selection options.');
    }

    let inheritedAffinity: SelectionAssociation | undefined;
    let inheritedMarks: Readonly<Record<string, unknown>> | undefined;

    if ('kind' in range && range.kind === 'text') {
      if (
        !hasOnlyKeys(range, ['affinity', 'anchor', 'focus', 'kind', 'marks'])
      ) {
        throw new Error('Invalid text editor selection.');
      }

      const rangeAffinity = range.affinity;
      const rangeMarks = range.marks;

      if (
        (rangeAffinity !== undefined &&
          rangeAffinity !== 'backward' &&
          rangeAffinity !== 'forward') ||
        (rangeMarks !== undefined &&
          (!isMarks(rangeMarks) ||
            parsedAnchor.offset !== parsedFocus.offset ||
            !PathApi.equals(parsedAnchor.path, parsedFocus.path)))
      ) {
        throw new Error('Invalid text editor selection.');
      }

      inheritedAffinity = rangeAffinity;
      inheritedMarks = rangeMarks;
    }

    const affinity = Object.hasOwn(options, 'affinity')
      ? options.affinity
      : inheritedAffinity;
    const marks = Object.hasOwn(options, 'marks')
      ? options.marks
      : inheritedMarks;

    if (
      affinity !== undefined &&
      affinity !== 'backward' &&
      affinity !== 'forward'
    ) {
      throw new Error('Invalid text selection affinity.');
    }

    const resolvedRoot = anchorRoot ?? focusRoot;
    const anchor: Point = Object.freeze({
      offset: parsedAnchor.offset,
      path: Object.freeze(parsedAnchor.path),
      ...(resolvedRoot === undefined ? {} : { root: resolvedRoot }),
    });
    const focus: Point = Object.freeze({
      offset: parsedFocus.offset,
      path: Object.freeze(parsedFocus.path),
      ...(resolvedRoot === undefined ? {} : { root: resolvedRoot }),
    });

    if (marks !== undefined) {
      if (!isMarks(marks)) {
        throw new Error('Invalid text selection marks.');
      }
      if (!PointApi.equals(anchor, focus)) {
        throw new Error(
          'Only collapsed text selections can carry insertion marks.'
        );
      }
    }

    return mintSelection({
      ...(affinity === undefined ? {} : { affinity }),
      anchor,
      focus,
      kind: 'text',
      ...(marks === undefined ? {} : { marks: freezeSelectionMarks(marks) }),
    });
  },
});

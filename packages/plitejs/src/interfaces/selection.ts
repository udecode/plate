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

export type EditorSelection = NodeSelection | TextSelection;

export type Selection<
  TSelection extends EditorSelection = EditorSelection,
> = TSelection | null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
  if (!isRecord(value) || !hasOnlyKeys(value, ['offset', 'path', 'root'])) {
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
  isRecord(value);

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const cloneAndFreezeMarkValue = <T>(value: T, seen = new Set<object>()): T => {
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new Error('Invalid text selection marks.');
    }

    seen.add(value);
    const frozen = Object.freeze(
      value.map((entry) => cloneAndFreezeMarkValue(entry, seen))
    ) as T;
    seen.delete(value);

    return frozen;
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) {
      throw new Error('Invalid text selection marks.');
    }

    seen.add(value);
    const copy: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(value)) {
      copy[key] = cloneAndFreezeMarkValue(entry, seen);
    }

    seen.delete(value);

    return Object.freeze(copy) as T;
  }

  return value;
};

const equalValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equalValue(value, right[index]))
    );
  }
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        equalValue(leftRecord[key], rightRecord[key])
    )
  );
};

export const SelectionApi = Object.freeze({
  equals(left: Selection, right: Selection): boolean {
    return equalValue(left, right);
  },
  isNode(value: unknown): value is NodeSelection {
    return (
      isRecord(value) &&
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
  isSelection(value: unknown): value is EditorSelection {
    if (!isRecord(value) || typeof value.kind !== 'string') return false;
    if (value.kind === 'node') return SelectionApi.isNode(value);
    if (value.kind === 'text') return SelectionApi.isText(value);

    return false;
  },
  isText(value: unknown): value is TextSelection {
    return (
      isRecord(value) &&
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
  nodes(
    paths: readonly [Path, ...Path[]],
    options: NodeSelectionOptions
  ): NodeSelection {
    const { mode } = options;

    if (mode !== 'block' && mode !== 'object') {
      throw new Error("Node selection mode must be 'block' or 'object'.");
    }
    if (options.root !== undefined) {
      assertNamedDocumentRootKey(options.root);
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

    return Object.freeze({
      anchorPath,
      focusPath,
      kind: 'node',
      mode,
      paths: canonicalPaths,
      ...(options.root === undefined ? {} : { root: options.root }),
    }) as NodeSelection;
  },
  root(selection: Range | Selection): NamedRootKey | undefined {
    if (!selection) return undefined;

    if (SelectionApi.isNode(selection)) return selection.root;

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
    if (!isRecord(range)) {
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
    if (!isRecord(options) || !hasOnlyKeys(options, ['affinity', 'marks'])) {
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

    return Object.freeze({
      ...(affinity === undefined ? {} : { affinity }),
      anchor,
      focus,
      kind: 'text',
      ...(marks === undefined ? {} : { marks: cloneAndFreezeMarkValue(marks) }),
    });
  },
});

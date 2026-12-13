import {
  above,
  after,
  before,
  edges,
  elementReadOnly,
  first,
  getVoid,
  hasBlocks,
  hasInlines,
  hasPath,
  hasTexts,
  isBlock,
  isEdge,
  isEmpty,
  isEnd,
  isStart,
  last,
  leaf,
  levels,
  next,
  parent,
  path,
  point,
  positions,
  previous,
  range,
  shouldMergeNodesRemovePrevNode,
  string,
  unhangRange,
} from '../editor';
import type {
  Ancestor,
  Descendant,
  DescendantIn,
  AnyEditor as Editor,
  EditorAboveOptions,
  EditorLevelsOptions,
  EditorNextOptions,
  EditorParentOptions,
  EditorPreviousOptions,
  Location,
  Node,
  NodeEntry,
  Point,
  Range,
  Span,
  Value,
} from '../interfaces';
import { RangeApi } from '../interfaces';
import { failInvariant } from '../internal/fail-invariant';
import {
  getCommonLocationRoot,
  MAIN_ROOT_KEY,
} from '../internal/root-location';
import {
  getCurrentSelectionRoot,
  withEditorRootChildren,
  withEditorRootChildrenGenerator,
} from './draft-selection';
import type { InternalEditorReadRuntime } from './editor-runtime';
import { getFragment } from './get-fragment';
import { getEditorChildrenRoot } from './owner-store';
import { usesImplicitSelectionLocation } from './public-root';
import { getLiveSelection } from './state-live-queries';

const getQueryRoot = (
  editor: Editor,
  locations: ReadonlyArray<Location | Span | undefined>,
  { selectionFallback = false }: { selectionFallback?: boolean } = {}
): string | undefined => {
  const root = getCommonLocationRoot(...locations);

  if (root === null) {
    throw new Error('Cannot read an editor location across multiple roots.');
  }

  return (
    root ??
    getEditorChildrenRoot(editor) ??
    (selectionFallback && getLiveSelection(editor)
      ? getCurrentSelectionRoot(editor)
      : undefined)
  );
};

const withResolvedQueryRoot = <T>(
  editor: Editor,
  locations: ReadonlyArray<Location | Span | undefined>,
  fn: (root: string | undefined) => T,
  options?: { selectionFallback?: boolean }
): T => {
  const root = getQueryRoot(editor, locations, options);

  return root ? withEditorRootChildren(editor, root, () => fn(root)) : fn(root);
};

const withQueryRoot = <T>(
  editor: Editor,
  locations: ReadonlyArray<Location | Span | undefined>,
  fn: () => T,
  options?: { selectionFallback?: boolean }
): T => withResolvedQueryRoot(editor, locations, fn, options);

const withOptionsQueryRoot = <T>(
  editor: Editor,
  options: { at?: Location | Span } | undefined,
  fn: () => T,
  queryOptions?: { selectionFallback?: boolean }
): T => withQueryRoot(editor, [options?.at], fn, queryOptions);

const withKnownQueryRootGenerator = <T>(
  editor: Editor,
  root: string | undefined,
  create: () => Iterable<T>
): Generator<T, void, undefined> =>
  (function* rootedQueryGenerator() {
    if (root) {
      yield* withEditorRootChildrenGenerator(editor, root, create);
      return;
    }

    yield* create();
  })();

const withQueryRootGenerator = <T>(
  editor: Editor,
  locations: ReadonlyArray<Location | Span | undefined>,
  create: () => Iterable<T>,
  options?: { selectionFallback?: boolean }
): Generator<T, void, undefined> =>
  (function* rootedQueryGenerator() {
    const root = getQueryRoot(editor, locations, options);

    if (root) {
      yield* withEditorRootChildrenGenerator(editor, root, create);
      return;
    }

    yield* create();
  })();

const withExplicitPointRoot = <TPoint extends Point | undefined>(
  innerPoint: TPoint,
  root: string | undefined
): TPoint =>
  root && root !== MAIN_ROOT_KEY && innerPoint && innerPoint.root === undefined
    ? { ...innerPoint, root }
    : innerPoint;

const withExplicitRangeRoot = <TRange extends Range>(
  innerRange: TRange,
  root: string | undefined
): TRange =>
  root
    ? ({
        anchor: withExplicitPointRoot(innerRange.anchor, root),
        focus: withExplicitPointRoot(innerRange.focus, root),
      } as TRange)
    : innerRange;

export const createEditorReadRuntime = <V extends Value>(
  editor: Editor<V>
): InternalEditorReadRuntime => ({
  above: <T extends Ancestor>(options?: EditorAboveOptions<T>) =>
    withOptionsQueryRoot(
      editor,
      options,
      () =>
        above(editor, options as EditorAboveOptions<Ancestor> | undefined) as
          | NodeEntry<T>
          | undefined,
      {
        selectionFallback: usesImplicitSelectionLocation(options),
      }
    ),
  after: (at, options) =>
    withResolvedQueryRoot(editor, [at], (root) =>
      withExplicitPointRoot(after(editor, at, options), root)
    ),
  before: (at, options) =>
    withResolvedQueryRoot(editor, [at], (root) =>
      withExplicitPointRoot(before(editor, at, options), root)
    ),
  edges: (at) =>
    withResolvedQueryRoot(editor, [at], (root) => {
      const [start, end] = edges(editor, at);

      return [
        withExplicitPointRoot(start, root),
        withExplicitPointRoot(end, root),
      ] as [Point, Point];
    }) ?? failInvariant('Static range read returned no result'),
  elementReadOnly: (options) =>
    withOptionsQueryRoot(
      editor,
      options,
      () => elementReadOnly(editor, options),
      { selectionFallback: usesImplicitSelectionLocation(options) }
    ),
  first: (at) =>
    withQueryRoot(editor, [at], () => first(editor, at)) ??
    failInvariant('Static first-node read returned no result'),
  fragment: (at) =>
    withResolvedQueryRoot(editor, [at], (root) => {
      const fragmentRange = withExplicitRangeRoot(range(editor, at), root);

      return RangeApi.isCollapsed(fragmentRange)
        ? []
        : (getFragment(editor, { at: fragmentRange }) as Array<
            DescendantIn<V>
          >);
    }),
  hasBlocks: (element) => hasBlocks(editor, element),
  hasInlines: (element) => hasInlines(editor, element),
  hasPath: (targetPath) => hasPath(editor, targetPath),
  hasTexts: (element) => hasTexts(editor, element),
  isBlock: (element) => isBlock(editor, element),
  isEdge: (targetPoint, at) =>
    withQueryRoot(editor, [targetPoint, at], () =>
      isEdge(editor, targetPoint, at)
    ),
  isEmpty: (element) => isEmpty(editor, element),
  isEnd: (targetPoint, at) =>
    withQueryRoot(editor, [targetPoint, at], () =>
      isEnd(editor, targetPoint, at)
    ),
  isStart: (targetPoint, at) =>
    withQueryRoot(editor, [targetPoint, at], () =>
      isStart(editor, targetPoint, at)
    ),
  last: (at, options) =>
    withQueryRoot(editor, [at], () => last(editor, at, options)),
  leaf: (at, options) =>
    withQueryRoot(editor, [at], () => leaf(editor, at, options)) ??
    failInvariant('Static leaf read returned no result'),
  levels: <T extends Node>(options?: EditorLevelsOptions<T>) =>
    withQueryRootGenerator(
      editor,
      [options?.at],
      () => levels(editor, options),
      { selectionFallback: usesImplicitSelectionLocation(options) }
    ),
  next: <T extends Descendant>(options?: EditorNextOptions<T>) =>
    withOptionsQueryRoot(
      editor,
      options,
      () =>
        next(editor, options as EditorNextOptions<Descendant> | undefined) as
          | NodeEntry<T>
          | undefined,
      {
        selectionFallback: usesImplicitSelectionLocation(options),
      }
    ),
  parent: ((at: Location, options?: EditorParentOptions) => {
    const filtered =
      options?.type !== undefined || options?.match !== undefined;
    const entry = withQueryRoot(editor, [at], () =>
      (
        parent as (
          editor: unknown,
          at: Location,
          options?: unknown
        ) => NodeEntry<Ancestor> | undefined
      )(editor, at, options)
    );

    return filtered
      ? entry
      : (entry ?? failInvariant('Static parent read returned no result'));
  }) as InternalEditorReadRuntime['parent'],
  path: (at, options) =>
    withQueryRoot(editor, [at], () => path(editor, at, options)) ??
    failInvariant('Static path read returned no result'),
  point: (at, options) =>
    withResolvedQueryRoot(editor, [at], (root) =>
      withExplicitPointRoot(point(editor, at, options), root)
    ) ?? failInvariant('Static point read returned no result'),
  positions: (options) => {
    const root = getQueryRoot(editor, [options?.at], {
      selectionFallback: usesImplicitSelectionLocation(options),
    });

    return withKnownQueryRootGenerator(editor, root, function* readPositions() {
      for (const currentPoint of positions(editor, options)) {
        yield withExplicitPointRoot(currentPoint, root);
      }
    });
  },
  previous: <T extends Node>(options?: EditorPreviousOptions<T>) =>
    withOptionsQueryRoot(
      editor,
      options,
      () =>
        previous(editor, options as EditorPreviousOptions<Node> | undefined) as
          | NodeEntry<T>
          | undefined,
      {
        selectionFallback: usesImplicitSelectionLocation(options),
      }
    ),
  range: (at, to) =>
    withResolvedQueryRoot(editor, [at, to], (root) =>
      withExplicitRangeRoot(range(editor, at, to), root)
    ) ?? failInvariant('Static range read returned no result'),
  shouldMergeNodesRemovePrevNode: (previousNode, currentNode) =>
    shouldMergeNodesRemovePrevNode(editor, previousNode, currentNode),
  string: (at, options) =>
    withQueryRoot(editor, [at], () => string(editor, at, options)),
  unhangRange: (targetRange, options) =>
    withResolvedQueryRoot(editor, [targetRange], (root) =>
      withExplicitRangeRoot(unhangRange(editor, targetRange, options), root)
    ),
  void: (options) =>
    withOptionsQueryRoot(editor, options, () => getVoid(editor, options), {
      selectionFallback: usesImplicitSelectionLocation(options),
    }),
});

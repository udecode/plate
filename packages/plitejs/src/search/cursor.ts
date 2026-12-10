import type {
  Descendant,
  Editor,
  NodeEntry,
  NodeTextRangeView,
  Path,
  Point,
  Range,
  RootKey,
  Text,
} from '../index';
import { ElementApi, NodeApi, PointApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { isTextRun } from '../internal/text-run';
import {
  type CompiledQueryInternal,
  DEFAULT_MAX_MATCHES_PER_RUN,
  execQueryInRun,
  getCompiledQueryInternal,
  type RunTextMatch,
} from './query';
import {
  assertNotAborted,
  collectEditorRootsInReadingOrder,
  stampRoot,
} from './root-order';
import type {
  CompiledSearchQuery,
  SearchCursorOptions,
  SearchMatch,
  SearchOptions,
} from './types';

type SearchableRoot = Readonly<{
  children: readonly Descendant[];
  isContent?: (text: Text) => boolean;
  root: RootKey;
  schema?: NodeTextRangeView['schema'];
}>;

const isNodeTextRangeView = (
  source: Editor | NodeTextRangeView | readonly Descendant[]
): source is NodeTextRangeView =>
  !Array.isArray(source) &&
  !NodeApi.isEditor(source) &&
  typeof (source as { children?: unknown }).children === 'function';

const readEditorRootChildren = (
  editor: Editor,
  rootKey: RootKey
): readonly Descendant[] =>
  rootKey === (editor.read.view.root() ?? MAIN_ROOT_KEY) ||
  rootKey === MAIN_ROOT_KEY
    ? editor.read.children()
    : editor.read.root(rootKey);

export const resolveSearchRoots = (
  source: Editor | NodeTextRangeView | readonly Descendant[],
  options?: Readonly<{
    allRoots?: boolean;
    contentOnly?: boolean;
    from?: Point;
    root?: RootKey;
    schema?: NodeTextRangeView['schema'];
    to?: Point;
  }>
): readonly SearchableRoot[] => {
  const fromRoot = options?.from?.root;
  const toRoot = options?.to?.root;

  if (options?.allRoots && options.root !== undefined) {
    throw new RangeError(
      'Cannot combine `allRoots: true` with an explicit `root`.'
    );
  }
  if (options?.root !== undefined) {
    if (fromRoot !== undefined && fromRoot !== options.root) {
      throw new RangeError('`from.root` does not match `options.root`.');
    }
    if (toRoot !== undefined && toRoot !== options.root) {
      throw new RangeError('`to.root` does not match `options.root`.');
    }
  }
  if (
    !options?.allRoots &&
    fromRoot !== undefined &&
    toRoot !== undefined &&
    fromRoot !== toRoot
  ) {
    throw new RangeError(
      '`from.root` and `to.root` must match unless `allRoots: true`.'
    );
  }

  if (NodeApi.isEditor(source)) {
    const schema = options?.schema ?? source.read.schema;
    const isContent = options?.contentOnly
      ? (text: Text) => source.read.nodes.isContent(text)
      : undefined;

    if (options?.allRoots) {
      return collectEditorRootsInReadingOrder(source).map((rootKey) => ({
        children: readEditorRootChildren(source, rootKey),
        isContent,
        root: rootKey,
        schema,
      }));
    }

    const explicitRoot = options?.root ?? fromRoot ?? toRoot;

    if (explicitRoot !== undefined) {
      return [
        {
          children: readEditorRootChildren(source, explicitRoot),
          isContent,
          root: explicitRoot,
          schema,
        },
      ];
    }

    return [
      {
        children: source.read.children(),
        isContent,
        root: source.read.view.root() ?? MAIN_ROOT_KEY,
        schema,
      },
    ];
  }

  if (isNodeTextRangeView(source)) {
    return [
      {
        children: source.children(),
        isContent: options?.contentOnly
          ? (text: Text) => source.nodes.isContent(text)
          : undefined,
        root: options?.root ?? MAIN_ROOT_KEY,
        schema: options?.schema ?? source.schema,
      },
    ];
  }

  if (!Array.isArray(source)) {
    throw new TypeError(
      'Expected an Editor, NodeTextRangeView, or readonly Descendant[] search source.'
    );
  }

  return [
    {
      children: source,
      root: options?.root ?? MAIN_ROOT_KEY,
      schema: options?.schema,
    },
  ];
};

const segmentOffsetToPoint = (
  segment: ReadonlyArray<NodeEntry<Text>>,
  starts: readonly number[],
  offset: number,
  isEnd: boolean
): Point => {
  let lo = 0;
  let hi = segment.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const start = starts[mid];

    if (isEnd ? start < offset : start <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return { offset: offset - starts[lo], path: segment[lo][1] };
};

function* iterateSegmentMatches(
  segment: ReadonlyArray<NodeEntry<Text>>,
  compiled: CompiledQueryInternal,
  maxMatchesPerRun: number,
  options: Readonly<{
    blockId?: string;
    blockIndex: number;
    root: RootKey;
  }>
): IterableIterator<SearchMatch> {
  if (segment.length === 1) {
    const [leaf, path] = segment[0];

    for (const hit of execQueryInRun(compiled, leaf.text, maxMatchesPerRun)) {
      yield toSearchMatch(
        {
          anchor: { offset: hit.start, path },
          focus: { offset: hit.end, path },
        },
        hit,
        options
      );
    }

    return;
  }

  let runText = '';
  const starts: number[] = [];

  for (const [leaf] of segment) {
    starts.push(runText.length);
    runText += leaf.text;
  }

  for (const hit of execQueryInRun(compiled, runText, maxMatchesPerRun)) {
    yield toSearchMatch(
      {
        anchor: segmentOffsetToPoint(segment, starts, hit.start, false),
        focus: segmentOffsetToPoint(segment, starts, hit.end, true),
      },
      hit,
      options
    );
  }
}

const toSearchMatch = (
  range: Range,
  hit: RunTextMatch,
  options: Readonly<{
    blockId?: string;
    blockIndex: number;
    root: RootKey;
  }>
): SearchMatch => ({
  ...(options.blockId !== undefined ? { blockId: options.blockId } : {}),
  blockIndex: options.blockIndex,
  ...(hit.groups !== undefined ? { groups: hit.groups } : {}),
  ...(hit.namedGroups !== undefined ? { namedGroups: hit.namedGroups } : {}),
  range: stampRoot(range, options.root),
  ...(options.root !== MAIN_ROOT_KEY ? { root: options.root } : {}),
  text: hit.text,
});

export function* iterateNodeTextMatches(
  node: Descendant,
  path: Path,
  compiled: CompiledQueryInternal,
  options: Readonly<{
    blockId?: string;
    blockIndex: number;
    isContent?: (text: Text) => boolean;
    maxMatchesPerRun: number;
    root: RootKey;
    schema?: NodeTextRangeView['schema'];
  }>
): IterableIterator<SearchMatch> {
  if (TextApi.isText(node)) {
    if (options.isContent && !options.isContent(node)) return;
    yield* iterateSegmentMatches(
      [[node, path]],
      compiled,
      options.maxMatchesPerRun,
      options
    );

    return;
  }

  if (ElementApi.isElement(node) && options.schema?.isVoid?.(node)) return;

  const { children } = node;
  const segments: Array<Array<NodeEntry<Text>>> = [];

  if (isTextRun(options.schema, children, path, segments, options.isContent)) {
    for (const segment of segments) {
      yield* iterateSegmentMatches(
        segment,
        compiled,
        options.maxMatchesPerRun,
        options
      );
    }

    return;
  }

  for (let index = 0; index < children.length; index += 1) {
    yield* iterateNodeTextMatches(
      children[index],
      path.concat(index),
      compiled,
      options
    );
  }
}

const stripRootFromPoint = (point: Point): Point => ({
  offset: point.offset,
  path: point.path,
});

/**
 * Stream literal, whole-word, or regular-expression matches block-by-block without building
 * a flat document string. Memory stays bounded by the largest contiguous text run.
 *
 * @yields {SearchMatch} Matches in document reading order.
 */
export function* createSearchCursor(
  source: Editor | NodeTextRangeView | readonly Descendant[],
  query: CompiledSearchQuery | string,
  options?: SearchCursorOptions & SearchOptions
): IterableIterator<SearchMatch> {
  assertNotAborted(options?.signal);

  const compiled = getCompiledQueryInternal(query, options);

  if (compiled.isEmpty) return;

  const limit = options?.limit ?? Number.POSITIVE_INFINITY;

  if (limit <= 0) return;

  const maxMatchesPerRun =
    options?.maxMatchesPerRun ?? DEFAULT_MAX_MATCHES_PER_RUN;
  const roots = resolveSearchRoots(source, options);
  const from = options?.from;
  const to = options?.to;
  const fromRoot = from ? (from.root ?? MAIN_ROOT_KEY) : null;
  const toRoot = to ? (to.root ?? MAIN_ROOT_KEY) : null;

  let seenFromRoot = fromRoot === null;
  let yielded = 0;

  for (const searchable of roots) {
    assertNotAborted(options?.signal);

    if (!seenFromRoot) {
      if (searchable.root !== fromRoot) continue;
      seenFromRoot = true;
    }

    const activeFrom =
      from && searchable.root === fromRoot ? stripRootFromPoint(from) : null;
    const activeTo =
      to && searchable.root === toRoot ? stripRootFromPoint(to) : null;

    const startBlock =
      activeFrom && activeFrom.path.length > 0 ? activeFrom.path[0] : 0;
    const endBlock =
      activeTo && activeTo.path.length > 0
        ? Math.min(searchable.children.length - 1, activeTo.path[0])
        : searchable.children.length - 1;

    for (let blockIndex = startBlock; blockIndex <= endBlock; blockIndex += 1) {
      assertNotAborted(options?.signal);
      const block = searchable.children[blockIndex];

      if (!block) continue;

      const blockId =
        ElementApi.isElement(block) && typeof block.id === 'string'
          ? block.id
          : undefined;

      for (const match of iterateNodeTextMatches(
        block,
        [blockIndex],
        compiled,
        {
          blockId,
          blockIndex,
          isContent: searchable.isContent,
          maxMatchesPerRun,
          root: searchable.root,
          schema: searchable.schema,
        }
      )) {
        if (
          activeFrom &&
          PointApi.isBefore(stripRootFromPoint(match.range.anchor), activeFrom)
        ) {
          continue;
        }
        if (
          activeTo &&
          PointApi.isAfter(stripRootFromPoint(match.range.focus), activeTo)
        ) {
          return;
        }

        yield match;
        yielded += 1;
        if (yielded >= limit) return;
      }
    }

    if (toRoot !== null && searchable.root === toRoot) return;
  }
}

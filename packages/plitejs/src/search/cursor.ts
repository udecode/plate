import type {
  Descendant,
  Editor,
  NamedRootKey,
  NodeEntry,
  NodeTextRangeView,
  Path,
  Point,
  Range,
  RootKey,
  Text,
} from '../index';
import { ElementApi, NodeApi, PathApi, PointApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { isTextRun } from '../internal/text-run';
import {
  type CompiledQueryInternal,
  DEFAULT_MAX_MATCHES_PER_RUN,
  execQueryInRun,
  getCompiledQueryInternal,
} from './query';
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

const isEditorSource = (
  source: Editor | NodeTextRangeView | readonly Descendant[]
): source is Editor => NodeApi.isEditor(source);

const isNodeTextRangeView = (
  source: Editor | NodeTextRangeView | readonly Descendant[]
): source is NodeTextRangeView =>
  !Array.isArray(source) &&
  !NodeApi.isEditor(source) &&
  typeof (source as { children?: unknown }).children === 'function';

const assertNotAborted = (signal?: AbortSignal): void => {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException('The search operation was aborted.', 'AbortError');
};

const stampRootRange = (range: Range, root: RootKey): Range =>
  root === MAIN_ROOT_KEY
    ? range
    : {
        anchor: { ...range.anchor, root },
        focus: { ...range.focus, root },
      };

const compareOwnerPaths = (a: Path, b: Path): number => {
  const cmp = PathApi.compare(a, b);

  return cmp !== 0 ? cmp : b.length - a.length;
};

const collectEditorRootsInReadingOrder = (
  editor: Editor
): readonly RootKey[] => {
  const entries = editor.read.roots();
  const allRootKeys = new Set<RootKey>([MAIN_ROOT_KEY]);

  for (const entry of entries) {
    allRootKeys.add(entry.root);
  }

  const childrenByParent = new Map<
    RootKey,
    Array<Readonly<{ ownerPath: Path; root: NamedRootKey }>>
  >();
  const unowned: NamedRootKey[] = [];

  for (const entry of entries) {
    const owner = entry.owners[0];

    if (owner && allRootKeys.has(owner.root ?? MAIN_ROOT_KEY)) {
      const parent = owner.root ?? MAIN_ROOT_KEY;
      let list = childrenByParent.get(parent);

      if (!list) {
        list = [];
        childrenByParent.set(parent, list);
      }
      list.push({ ownerPath: owner.path, root: entry.root });
    } else {
      unowned.push(entry.root);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      const cmp = compareOwnerPaths(a.ownerPath, b.ownerPath);

      return cmp !== 0 ? cmp : a.root < b.root ? -1 : a.root > b.root ? 1 : 0;
    });
  }
  unowned.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const ordered: RootKey[] = [];
  const visited = new Set<RootKey>();

  const visitRoot = (root: RootKey) => {
    if (visited.has(root)) return;
    visited.add(root);
    ordered.push(root);
    const owned = childrenByParent.get(root);

    if (owned) {
      for (const child of owned) {
        visitRoot(child.root);
      }
    }
  };

  visitRoot(MAIN_ROOT_KEY);
  for (const root of unowned) {
    visitRoot(root);
  }
  for (const root of allRootKeys) {
    visitRoot(root);
  }

  return ordered;
};

const readEditorRootChildren = (
  editor: Editor,
  rootKey: RootKey
): readonly Descendant[] => {
  const viewRoot = editor.read.view.root() ?? MAIN_ROOT_KEY;

  if (rootKey === viewRoot) return editor.read.children();

  return rootKey === MAIN_ROOT_KEY
    ? editor.read.children()
    : editor.read.root(rootKey);
};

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

  if (isEditorSource(source)) {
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

    const activeRoot = source.read.view.root() ?? MAIN_ROOT_KEY;

    return [
      {
        children: source.read.children(),
        isContent,
        root: activeRoot,
        schema,
      },
    ];
  }

  if (isNodeTextRangeView(source)) {
    const root = options?.root ?? MAIN_ROOT_KEY;

    return [
      {
        children: source.children(),
        isContent: options?.contentOnly
          ? (text: Text) => source.nodes.isContent(text)
          : undefined,
        root,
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

  const [, path] = segment[lo];

  return { offset: offset - starts[lo], path };
};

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
    const hits = execQueryInRun(compiled, node.text, options.maxMatchesPerRun);

    for (const hit of hits) {
      yield {
        ...(options.blockId !== undefined ? { blockId: options.blockId } : {}),
        blockIndex: options.blockIndex,
        ...(hit.groups !== undefined ? { groups: hit.groups } : {}),
        ...(hit.namedGroups !== undefined
          ? { namedGroups: hit.namedGroups }
          : {}),
        range: stampRootRange(
          {
            anchor: { offset: hit.start, path },
            focus: { offset: hit.end, path },
          },
          options.root
        ),
        ...(options.root !== MAIN_ROOT_KEY ? { root: options.root } : {}),
        text: hit.text,
      };
    }

    return;
  }

  if (ElementApi.isElement(node) && options.schema?.isVoid?.(node)) {
    return;
  }

  const { children } = node;
  const segments: Array<Array<NodeEntry<Text>>> = [];

  if (isTextRun(options.schema, children, path, segments, options.isContent)) {
    for (const segment of segments) {
      let runText = '';
      const starts: number[] = [];

      for (const [leaf] of segment) {
        starts.push(runText.length);
        runText += leaf.text;
      }

      const hits = execQueryInRun(compiled, runText, options.maxMatchesPerRun);

      for (const hit of hits) {
        const anchor = segmentOffsetToPoint(segment, starts, hit.start, false);
        const focus = segmentOffsetToPoint(segment, starts, hit.end, true);

        yield {
          ...(options.blockId !== undefined
            ? { blockId: options.blockId }
            : {}),
          blockIndex: options.blockIndex,
          ...(hit.groups !== undefined ? { groups: hit.groups } : {}),
          ...(hit.namedGroups !== undefined
            ? { namedGroups: hit.namedGroups }
            : {}),
          range: stampRootRange({ anchor, focus }, options.root),
          ...(options.root !== MAIN_ROOT_KEY ? { root: options.root } : {}),
          text: hit.text,
        };
      }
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
        if (activeFrom) {
          const anchor = stripRootFromPoint(match.range.anchor);

          if (PointApi.isBefore(anchor, activeFrom)) continue;
        }
        if (activeTo) {
          const focus = stripRootFromPoint(match.range.focus);

          if (PointApi.isAfter(focus, activeTo)) return;
        }

        yield match;
        yielded += 1;
        if (yielded >= limit) return;
      }
    }

    if (toRoot !== null && searchable.root === toRoot) return;
  }
}

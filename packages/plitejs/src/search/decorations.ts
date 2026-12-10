import { readAuthoredView } from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
import type {
  Decoration,
  DecorationAttributes,
  DecorationSource,
  Descendant,
  Editor,
  NodeEntry,
  NodeKey,
  Path,
  RootKey,
} from '../index';
import { ElementApi, PathApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  findRangesViaNodeApi,
  freezeMatch,
  sameMatch,
} from './controller-index';
import type { CompiledQueryInternal } from './query';
import {
  firstNotBefore,
  getMatchEntryAt,
  type SearchState,
  stampRoot,
} from './root-order';
import type {
  IndexedSearchMatch,
  RevealSearchMatchOptions,
  SearchController,
  SearchDecorationOptions,
  SearchMatch,
  SearchViewportTarget,
} from './types';

export const REGISTERED_SEARCH_CONTROLLERS = new WeakSet<SearchController>();

export const isAuthoredPreview = (view: Editor): boolean =>
  Boolean((isDocumentView(view) ? undefined : readAuthoredView(view))?.preview);

const defaultFindAttributes = (
  match: IndexedSearchMatch,
  active: boolean
): DecorationAttributes => ({
  'data-find-active': active ? '' : undefined,
  'data-find-id': match.id,
  'data-find-match': '',
});

export type ProjectedViewCache = {
  compiled: CompiledQueryInternal | null;
  map: WeakMap<readonly Descendant[], readonly IndexedSearchMatch[]>;
};

export const readSearchControllerDecorations = (
  search: SearchState | null,
  activeIndex: number,
  readCommittedChildren: (root: RootKey) => readonly Descendant[],
  projectedCache: ProjectedViewCache,
  view: Editor,
  entry: NodeEntry,
  readOpts?: Readonly<{
    attributes?: (
      match: IndexedSearchMatch,
      active: boolean
    ) => DecorationAttributes;
  }>
): readonly Decoration[] => {
  const [node, path] = entry;

  if (!TextApi.isText(node) || !search || search.failed) return [];
  const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;
  const rootCache = search.byRoot.get(viewRoot);

  if (!rootCache) return [];
  const viewChildren = view.read.children();
  let matches: readonly IndexedSearchMatch[];

  if (viewChildren === rootCache.children) {
    ({ matches } = rootCache);
  } else if (
    !search.fromDraft &&
    search.internal &&
    !search.internal.isEmpty &&
    !isDocumentView(view) &&
    isAuthoredPreview(view) &&
    rootCache.children === readCommittedChildren(viewRoot)
  ) {
    if (projectedCache.compiled !== search.internal) {
      projectedCache.map = new WeakMap();
      projectedCache.compiled = search.internal;
    }
    let projected = projectedCache.map.get(viewChildren);

    if (!projected) {
      projected = findRangesViaNodeApi(
        {
          children: () => viewChildren,
          nodes: view.read.nodes,
          schema: view.read.schema,
        },
        search.internal
      ).map((range, i) =>
        freezeMatch(`proj:${viewRoot}:${i}`, stampRoot(range, viewRoot))
      );
      projectedCache.map.set(viewChildren, projected);
    }
    matches = projected;
  } else {
    return [];
  }

  const active = getMatchEntryAt(search, activeIndex)?.match;
  const getAttributes = readOpts?.attributes ?? defaultFindAttributes;
  const decorations: Decoration[] = [];

  for (
    let index = firstNotBefore(matches, (m) =>
      PathApi.isBefore(m.range.anchor.path, path)
    );
    index < matches.length &&
    PathApi.equals(matches[index].range.anchor.path, path);
    index += 1
  ) {
    const match = matches[index];

    decorations.push({
      attributes: getAttributes(match, sameMatch(match, active)),
      key: match.id,
      range: match.range,
    });
  }

  return decorations;
};

const collectLeafKeysInBlock = (
  editor: Editor,
  node: Descendant,
  path: Path,
  root: RootKey,
  out: NodeKey[]
): void => {
  if (TextApi.isText(node)) {
    const key = editor.key(
      root === MAIN_ROOT_KEY ? path : { offset: 0, path, root }
    );

    if (key) out.push(key);

    return;
  }
  if (!ElementApi.isElement(node)) return;
  for (let i = 0; i < node.children.length; i += 1) {
    collectLeafKeysInBlock(editor, node.children[i], path.concat(i), root, out);
  }
};

/**
 * Create a `#5` `DecorationSource` backed by a `SearchController`.
 * When `options.viewport` (`#17`) is provided, off-screen blocks are tracked as dirty and their
 * leaf keys are refreshed lazily the instant those blocks scroll into the mounted viewport.
 */
export const createSearchDecorationSource = <TEditor extends Editor = Editor>(
  controller: SearchController,
  options?: SearchDecorationOptions
): DecorationSource<TEditor> => {
  if (!REGISTERED_SEARCH_CONTROLLERS.has(controller)) {
    throw new TypeError(
      'createSearchDecorationSource requires a SearchController created by createSearchController().'
    );
  }

  const readOptions =
    options?.attributes !== undefined
      ? { attributes: options.attributes }
      : undefined;

  return Object.freeze({
    id: options?.id ?? 'search',
    observe: ({ editor: view, refresh }) => {
      const viewport = options?.viewport;

      if (!viewport) return controller.observeDecorations(view, refresh);

      const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;
      const dirtyUnmountedBlocks = new Set<NodeKey>();
      let allUnmountedDirty = false;
      let previousMounted = new Set(viewport.getMountedTopLevelNodeKeys());

      const collectMountedLeaves = (
        mounted: ReadonlySet<NodeKey>,
        shouldInclude?: (blockKey: NodeKey) => boolean
      ): NodeKey[] => {
        const leafKeys: NodeKey[] = [];
        const children = view.read.children();

        for (const blockKey of mounted) {
          if (shouldInclude && !shouldInclude(blockKey)) continue;
          const path = view.read.nodes.path(blockKey);

          if (!path || path.length !== 1) continue;
          const block = children[path[0]];

          if (block) {
            collectLeafKeysInBlock(view, block, path, viewRoot, leafKeys);
          }
        }

        return leafKeys;
      };

      const stopViewport = viewport.subscribe(() => {
        const mounted = viewport.getMountedTopLevelNodeKeys();
        const leafKeys = allUnmountedDirty
          ? collectMountedLeaves(mounted, (key) => !previousMounted.has(key))
          : dirtyUnmountedBlocks.size > 0
            ? collectMountedLeaves(mounted, (key) =>
                dirtyUnmountedBlocks.delete(key)
              )
            : [];

        previousMounted = new Set(mounted);
        if (leafKeys.length > 0) refresh({ nodeKeys: leafKeys });
      });

      const stopController = controller.observeDecorations(view, (input) => {
        const mounted = viewport.getMountedTopLevelNodeKeys();

        previousMounted = new Set(mounted);
        if (input.nodeKeys === 'all') {
          allUnmountedDirty = true;
          dirtyUnmountedBlocks.clear();
          refresh({ nodeKeys: collectMountedLeaves(mounted) });

          return;
        }
        if (input.nodeKeys.length === 0) {
          refresh({ nodeKeys: [] });

          return;
        }

        const mountedLeafKeys: NodeKey[] = [];

        for (const leafKey of input.nodeKeys) {
          const path = view.read.nodes.path(leafKey);
          const topKey =
            path && path.length > 0
              ? view.key(
                  viewRoot === MAIN_ROOT_KEY
                    ? [path[0]]
                    : { offset: 0, path: [path[0]], root: viewRoot }
                )
              : null;

          if (!topKey || mounted.has(topKey)) mountedLeafKeys.push(leafKey);
          else dirtyUnmountedBlocks.add(topKey);
        }

        if (mountedLeafKeys.length > 0) {
          refresh({ nodeKeys: mountedLeafKeys });
        }
      });

      return () => {
        stopViewport();
        stopController();
        dirtyUnmountedBlocks.clear();
      };
    },
    read: ({ editor: view, entry }) =>
      controller.readDecorations(view, entry, readOptions),
  });
};

/**
 * Reveal an active search match inside a virtualized `#17` `EditableViewportPlan` or
 * `SparseHeightMapViewportController`. Unfolds any collapsed `DOMCoverage` / outline
 * boundaries covering `match.range` before requesting mount and scrolling.
 * Returns `true` when navigation scrolled or unfolded covering content.
 */
export const revealSearchMatch = (
  match:
    | Pick<IndexedSearchMatch, 'range'>
    | Pick<SearchMatch, 'blockIndex' | 'range' | 'root'>,
  viewport: SearchViewportTarget,
  options?: RevealSearchMatchOptions
): boolean => {
  const matchRoot =
    'root' in match && match.root !== undefined
      ? match.root
      : (match.range.anchor.root ?? MAIN_ROOT_KEY);

  if (matchRoot !== (viewport.root ?? MAIN_ROOT_KEY)) return false;

  const blockIndex =
    'blockIndex' in match && typeof match.blockIndex === 'number'
      ? match.blockIndex
      : match.range.anchor.path[0];

  if (!Number.isInteger(blockIndex) || blockIndex < 0) return false;

  const revealOpt = options?.reveal;
  let unfolded = Boolean(
    typeof revealOpt === 'function'
      ? revealOpt(match.range)
      : typeof revealOpt?.revealRange === 'function' &&
          revealOpt.revealRange(match.range)
  );

  if (viewport.revealRange?.(match.range)) unfolded = true;

  viewport.requestMount?.(blockIndex);

  if (
    viewport.scrollToPath?.(match.range.anchor.path, options?.align ?? 'center')
  ) {
    return true;
  }

  const offset = viewport.scrollToIndex?.(blockIndex);

  return (typeof offset === 'number' && Number.isFinite(offset)) || unfolded;
};

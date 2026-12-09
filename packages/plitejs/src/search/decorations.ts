import type {
  DecorationSource,
  Descendant,
  Editor,
  NodeKey,
  Path,
  RootKey,
} from '../index';
import { ElementApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { getSearchControllerBridge } from './controller';
import type {
  IndexedSearchMatch,
  RevealSearchMatchOptions,
  SearchController,
  SearchDecorationOptions,
  SearchMatch,
  SearchViewportTarget,
} from './types';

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

const topLevelKeyForLeafKey = (
  editor: Editor,
  leafKey: NodeKey,
  root: RootKey
): NodeKey | null => {
  const path = editor.read.nodes.path(leafKey);

  if (!path || path.length === 0) return null;

  return editor.key(
    root === MAIN_ROOT_KEY ? [path[0]] : { offset: 0, path: [path[0]], root }
  );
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
  const bridge = getSearchControllerBridge(controller);

  if (!bridge) {
    throw new TypeError(
      'createSearchDecorationSource requires a SearchController created by createSearchController().'
    );
  }

  const sourceId = options?.id ?? 'search';
  const readOptions =
    options?.attributes !== undefined
      ? { attributes: options.attributes }
      : undefined;

  return Object.freeze({
    id: sourceId,
    observe: ({ editor: view, refresh }) => {
      const viewport = options?.viewport;

      if (!viewport) {
        return bridge.observeDecorations(view, refresh);
      }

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

      const flushNewlyMounted = () => {
        const mounted = viewport.getMountedTopLevelNodeKeys();
        let leafKeysToRefresh: NodeKey[] = [];

        if (allUnmountedDirty) {
          leafKeysToRefresh = collectMountedLeaves(
            mounted,
            (blockKey) => !previousMounted.has(blockKey)
          );
        } else if (dirtyUnmountedBlocks.size > 0) {
          leafKeysToRefresh = collectMountedLeaves(mounted, (blockKey) =>
            dirtyUnmountedBlocks.delete(blockKey)
          );
        }

        previousMounted = new Set(mounted);
        if (leafKeysToRefresh.length > 0) {
          refresh({ nodeKeys: leafKeysToRefresh });
        }
      };

      const stopViewport = viewport.subscribe(flushNewlyMounted);
      const stopController = bridge.observeDecorations(view, (input) => {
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
          const topKey = topLevelKeyForLeafKey(view, leafKey, viewRoot);

          if (!topKey || mounted.has(topKey)) {
            mountedLeafKeys.push(leafKey);
          } else {
            dirtyUnmountedBlocks.add(topKey);
          }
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
      bridge.readDecorations(view, entry, readOptions),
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
  const viewportRoot = viewport.root ?? MAIN_ROOT_KEY;

  if (matchRoot !== viewportRoot) return false;

  const blockIndex =
    'blockIndex' in match && typeof match.blockIndex === 'number'
      ? match.blockIndex
      : match.range.anchor.path[0];

  if (!Number.isInteger(blockIndex) || blockIndex < 0) return false;

  let unfolded = false;
  const revealOpt = options?.reveal;

  if (typeof revealOpt === 'function') {
    if (revealOpt(match.range)) unfolded = true;
  } else if (
    revealOpt &&
    typeof revealOpt.revealRange === 'function' &&
    revealOpt.revealRange(match.range)
  ) {
    unfolded = true;
  }

  if (viewport.revealRange?.(match.range)) {
    unfolded = true;
  }

  viewport.requestMount?.(blockIndex);

  if (viewport.scrollToPath) {
    const scrolled = viewport.scrollToPath(
      match.range.anchor.path,
      options?.align ?? 'center'
    );

    if (scrolled) return true;
  }

  if (viewport.scrollToIndex) {
    const offset = viewport.scrollToIndex(blockIndex);

    if (typeof offset === 'number' && Number.isFinite(offset)) return true;
  }

  return unfolded;
};

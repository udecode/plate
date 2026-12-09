import { useContext } from 'react';

import {
  type EditorCommit,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  RangeApi,
  SelectionApi,
} from '../..';
import { findRegisteredDOMNode } from '../../dom/plugin/dom-node-path';
import { containsShadowAware } from '../../dom/utils/dom';
import { EDITOR_TO_RUNTIME_ID_TO_ELEMENTS } from '../../dom/utils/weak-maps';
import { PliteContentRootContext } from '../context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { toPublicRootOption } from '../root-key';
import {
  getPliteBoundaryPoint,
  getPliteViewBoundaryOwnerKey,
  type PliteViewBoundaryOwner,
  type PliteViewBoundaryRangeEndpoint,
  type PliteViewBoundaryRangeSegment,
  rootPlitePoint,
} from '../view-boundary-graph';
import {
  isPliteViewSelectionCollapsed,
  type PliteViewSelection,
  readPliteViewSelection,
  subscribePliteViewSelection,
} from '../view-selection';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  getEditorLiveNode,
  getEditorRuntime,
  getSnapshot as getEditorSnapshot,
  subscribeSharedEditorViewState,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';

const ATTR_FOCUSED = 'data-editor-focused';
const ATTR_SELECTED = 'data-editor-selected';
const ATTR_MODE = 'data-editor-selection-mode';

export type SelectionMatch =
  | 'intersects'
  | 'node'
  | 'node object'
  | 'text'
  | 'text collapsed';

export type ResolvedViewSelection = Readonly<{
  mode: SelectionMatch;
  nodePaths?: readonly Path[];
  ranges?: ReadonlyArray<readonly [Path, Path]>;
  singlePath?: Path | null;
}>;

type Controller = {
  runtime: EditableDOMRuntime;
  syncElement: (nodeKey: NodeKey, el: HTMLElement, mounted: boolean) => void;
};

const EDITOR_TO_CONTROLLERS = new WeakMap<object, Set<Controller>>();

const setAttr = (el: HTMLElement, name: string, value: string | null) => {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
};

const isPathPrefix = (prefix: readonly number[], target: readonly number[]) => {
  if (prefix.length > target.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== target[i]) return false;
  }
  return true;
};

const stampSelection = (el: HTMLElement, match: SelectionMatch | null) => {
  setAttr(el, ATTR_SELECTED, match ? 'true' : null);
  setAttr(el, ATTR_MODE, match && match !== 'intersects' ? match : null);
};

const isElementHost = (el: HTMLElement) =>
  el.getAttribute('data-editor-node') === 'element';

const toRangeSelection = (
  edges: ReadonlyArray<readonly [Path, Path]>,
  mode: SelectionMatch
): ResolvedViewSelection | null =>
  edges.length === 0
    ? null
    : {
        mode,
        ranges: edges,
        singlePath:
          edges.length === 1 && PathApi.equals(edges[0][0], edges[0][1])
            ? edges[0][0]
            : null,
      };

const resolveEndpoint = (
  editor: ReactRuntimeEditor,
  seg: PliteViewBoundaryRangeSegment,
  ep: PliteViewBoundaryRangeEndpoint
) => {
  if (ep.kind === 'point') return rootPlitePoint(ep.point, seg.root);
  if (ep.node.text) {
    return rootPlitePoint(
      { offset: ep.node.text[ep.edge], path: ep.node.path },
      ep.node.root
    );
  }
  const node = getEditorLiveNode(editor, ep.node.path);
  const pt =
    node &&
    !NodeApi.isEditor(node) &&
    getPliteBoundaryPoint(node, [...ep.node.path], ep.edge);

  return pt ? rootPlitePoint(pt, ep.node.root) : null;
};

export const resolveProjectedViewSelection = (
  editor: ReactRuntimeEditor,
  projected: PliteViewSelection,
  contentRootOwner: PliteViewBoundaryOwner | null
): ResolvedViewSelection | null => {
  const rootKey = editor.read.view.root() ?? 'main';
  const ownerKey = contentRootOwner
    ? getPliteViewBoundaryOwnerKey(contentRootOwner)
    : null;
  const edges: Array<readonly [Path, Path]> = [];

  for (const seg of projected.segments.parts) {
    if (seg.root !== rootKey || seg.ownerKey !== ownerKey) continue;
    const anchor = resolveEndpoint(editor, seg, seg.start);
    const focus = resolveEndpoint(editor, seg, seg.end);

    if (anchor && focus) {
      const [s, e] = RangeApi.edges({ anchor, focus });

      edges.push([s.path, e.path]);
    }
  }

  return toRangeSelection(
    edges,
    isPliteViewSelectionCollapsed(projected) ? 'text collapsed' : 'text'
  );
};

export const resolveRuntimeViewSelection = (
  editor: ReactRuntimeEditor
): ResolvedViewSelection | null => {
  const selection = readRuntimeSelection(editor);

  if (!selection) return null;
  if (SelectionApi.isText(selection)) {
    const [s, e] = RangeApi.edges(selection);

    return toRangeSelection(
      [[s.path, e.path]],
      RangeApi.isCollapsed(selection) ? 'text collapsed' : 'text'
    );
  }
  if (SelectionApi.isNode(selection)) {
    return {
      mode: selection.mode === 'object' ? 'node object' : 'node',
      nodePaths: selection.paths,
    };
  }
  const isMulti = SelectionApi.isMultiRange(selection);
  const ranges = isMulti ? selection.ranges : editor.read.selection.ranges();
  const mode: SelectionMatch = isMulti
    ? ranges.length === 1 && RangeApi.isCollapsed(ranges[0])
      ? 'text collapsed'
      : 'text'
    : 'intersects';

  return toRangeSelection(
    ranges.map((r): readonly [Path, Path] => {
      const [s, e] = RangeApi.edges(r);
      return [s.path, e.path];
    }),
    mode
  );
};

export const matchPathSelectionMode = (
  resolved: ResolvedViewSelection | null,
  path: Path
): SelectionMatch | null => {
  if (!resolved) return null;
  if (resolved.nodePaths) {
    let intersects = false;

    for (const candidate of resolved.nodePaths) {
      if (PathApi.equals(candidate, path)) return resolved.mode;
      if (PathApi.compare(path, candidate) === 0) intersects = true;
    }

    return intersects ? 'intersects' : null;
  }
  for (const [startPath, endPath] of resolved.ranges ?? []) {
    if (
      PathApi.compare(path, startPath) >= 0 &&
      PathApi.compare(path, endPath) <= 0
    ) {
      return resolved.mode;
    }
  }

  return null;
};

export const matchesElementSelectedMode = (
  match: SelectionMatch | null,
  mode: 'collapsed' | 'intersects' | 'node' | 'object' | 'text'
): boolean => {
  if (!match) return false;
  if (mode === 'intersects') return true;
  if (mode === 'collapsed') return match === 'text collapsed';
  if (mode === 'text') return match === 'text' || match === 'text collapsed';

  return mode === 'node'
    ? match === 'node' || match === 'node object'
    : match === 'node object';
};

const getSelectionTargetKey = (
  selection: EditorCommit['selectionAfter'],
  root: string | undefined
): string => {
  if (!selection) return 'null';
  const p = toInternalRoot(root);

  if (selection.kind === 'node') {
    return `${p}:n:${selection.mode ?? ''}:${selection.paths.map((x) => x.join('.')).join(';')}`;
  }
  if (selection.kind === 'grid') {
    return `${p}:g:${selection.anchorCellPath.join('.')}:${selection.focusCellPath.join('.')}`;
  }
  if (selection.kind === 'record') {
    return `${p}:rec:${selection.recordSet}:${selection.anchorId}:${selection.focusId}:${selection.ids.join(',')}`;
  }
  const ranges = selection.kind === 'text' ? [selection] : selection.ranges;
  const collapsed =
    ranges.length === 1 && RangeApi.isCollapsed(ranges[0]) ? 1 : 0;

  return `${p}:r:${collapsed}:${ranges.map((r) => `${r.anchor.path.join('.')}:${r.focus.path.join('.')}`).join(';')}`;
};

const shouldResyncOnCommit = (root: string, commit?: EditorCommit): boolean => {
  if (!commit) return true;
  if (
    commit.selectionChanged &&
    ((commit.selectionBefore !== null &&
      toInternalRoot(commit.selectionBeforeRoot) === root) ||
      (commit.selectionAfter !== null &&
        toInternalRoot(commit.selectionAfterRoot) === root)) &&
    getSelectionTargetKey(
      commit.selectionBefore,
      commit.selectionBeforeRoot
    ) !==
      getSelectionTargetKey(commit.selectionAfter, commit.selectionAfterRoot)
  ) {
    return true;
  }
  const publicRoot = toPublicRootOption(root);

  return (
    commit.changed.has('structure', publicRoot) ||
    commit.changed.has('root-order', publicRoot) ||
    commit.changed.has('replace', publicRoot)
  );
};

export const syncMountedElementSelectionAttribute = (
  editor: object,
  nodeKey: NodeKey,
  element: HTMLElement,
  runtime?: EditableDOMRuntime | null,
  mounted = true
) => {
  const controllers = EDITOR_TO_CONTROLLERS.get(editor);

  if (!controllers) return;
  for (const controller of controllers) {
    if (runtime) {
      if (controller.runtime === runtime) {
        controller.syncElement(nodeKey, element, mounted);
        return;
      }
      continue;
    }
    const root = controller.runtime.rootElement;

    if (
      controllers.size === 1 ||
      !element.isConnected ||
      !root ||
      containsShadowAware(root, element)
    ) {
      controller.syncElement(nodeKey, element, mounted);
    }
  }
};

export const useEditableRootSelectionAttributes = ({
  runtime,
}: {
  runtime: EditableDOMRuntime;
}) => {
  const { addEventListener: addSelectorEventListener } =
    useRequiredEditorSelectorContext();
  const { owner: contentRootOwner } = useContext(PliteContentRootContext);
  const { editor } = runtime;

  useIsomorphicLayoutEffect(() => {
    const applied = new Map<HTMLElement, SelectionMatch>();
    const owner = getEditorRuntime(editor);
    const rootKey = toInternalRoot(editor.read.view.root());
    let cached: {
      projected: PliteViewSelection | null;
      selection: ResolvedViewSelection | null;
      version: number;
    } | null = null;
    let lastFocusedRoot: HTMLElement | null = null;
    let disposed = false;

    const getSelection = (version: number) => {
      const projected = readPliteViewSelection(editor);

      if (cached?.version === version && cached.projected === projected) {
        return cached.selection;
      }
      const selection = projected
        ? resolveProjectedViewSelection(editor, projected, contentRootOwner)
        : resolveRuntimeViewSelection(editor);

      cached = { projected, selection, version };

      return selection;
    };

    const applyDom = (dom: HTMLElement, match: SelectionMatch | null) => {
      if (!match) {
        if (applied.delete(dom)) stampSelection(dom, null);
        return;
      }
      if (applied.get(dom) !== match) {
        stampSelection(dom, match);
        applied.set(dom, match);
      }
    };

    const clearAll = () => {
      for (const dom of applied.keys()) stampSelection(dom, null);
      applied.clear();
    };

    const syncFocused = () => {
      if (disposed) return;
      const root = runtime.rootElement;

      if (lastFocusedRoot && lastFocusedRoot !== root) {
        setAttr(lastFocusedRoot, ATTR_FOCUSED, null);
      }
      lastFocusedRoot = root;
      if (root) {
        setAttr(
          root,
          ATTR_FOCUSED,
          editor.read((s) => s.view.isFocused()) ? 'true' : null
        );
      }
    };

    const syncSelectionAttributes = () => {
      if (disposed) return;
      const root = runtime.rootElement;

      cached = null;
      if (!root) {
        clearAll();
        return;
      }

      const snapshot = getEditorSnapshot(editor);
      const next = getSelection(snapshot.version);

      if (!next) {
        clearAll();
        return;
      }

      const { index } = snapshot;
      const seen = new Set<HTMLElement>();
      const mark = (nodeKey: NodeKey | null, match: SelectionMatch) => {
        const dom = nodeKey
          ? findRegisteredDOMNode(editor, nodeKey, root)
          : null;

        if (dom && isElementHost(dom)) {
          seen.add(dom);
          applyDom(dom, match);
        }
      };

      if (next.singlePath) {
        for (let d = 1; d < next.singlePath.length; d += 1) {
          mark(index.keyAt(next.singlePath.slice(0, d)), next.mode);
        }
      } else if (next.nodePaths) {
        const exactKeys = new Set<NodeKey>();
        const visitedAncestors = new Set<NodeKey>();
        const visitedSubtrees = new Set<NodeKey>();

        for (const candidate of next.nodePaths) {
          const key = index.keyAt(candidate);

          if (key) {
            exactKeys.add(key);
            mark(key, next.mode);
          }
        }

        const markDescendants = (node: unknown, path: readonly number[]) => {
          if (!node || typeof node !== 'object' || !('children' in node)) {
            return;
          }
          const { children } = node as { children?: readonly unknown[] };

          if (!Array.isArray(children)) return;
          for (let i = 0; i < children.length; i += 1) {
            const child = children[i];

            if (!child || typeof child !== 'object' || !('children' in child)) {
              continue;
            }
            const childPath = [...path, i];
            const childKey = index.keyAt(childPath);

            if (childKey) {
              if (visitedSubtrees.has(childKey)) continue;
              visitedSubtrees.add(childKey);
              if (!exactKeys.has(childKey)) mark(childKey, 'intersects');
            }
            markDescendants(child, childPath);
          }
        };

        for (const candidate of next.nodePaths) {
          for (let d = candidate.length - 1; d >= 1; d -= 1) {
            const ancKey = index.keyAt(candidate.slice(0, d));

            if (!ancKey || visitedAncestors.has(ancKey)) break;
            visitedAncestors.add(ancKey);
            if (!exactKeys.has(ancKey)) mark(ancKey, 'intersects');
          }
          markDescendants(getEditorLiveNode(editor, candidate), candidate);
        }
      } else {
        const runtimeMap = EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner);

        if (runtimeMap && runtimeMap.size > 0) {
          const ranges = next.ranges ?? [];
          let useTreeWalk = runtimeMap.size > 256 && ranges.length > 0;

          if (useTreeWalk) {
            let estimatedBlocks = 0;

            for (const [startPath, endPath] of ranges) {
              if (startPath.length === 0 || endPath.length === 0) {
                useTreeWalk = false;
                break;
              }
              estimatedBlocks += Math.max(0, endPath[0] - startPath[0] + 1);
              if (estimatedBlocks > runtimeMap.size) {
                useTreeWalk = false;
                break;
              }
            }
          }

          if (useTreeWalk) {
            const markedKeys = new Set<NodeKey>();
            const markOnce = (nodeKey: NodeKey | null) => {
              if (!nodeKey || markedKeys.has(nodeKey)) return;
              markedKeys.add(nodeKey);
              mark(nodeKey, next.mode);
            };
            const walkIntersecting = (
              children: readonly unknown[],
              prefix: readonly number[],
              startPath: Path,
              endPath: Path
            ) => {
              const lo = isPathPrefix(prefix, startPath)
                ? (startPath[prefix.length] ?? 0)
                : 0;
              const hi = isPathPrefix(prefix, endPath)
                ? Math.min(
                    endPath[prefix.length] ?? children.length - 1,
                    children.length - 1
                  )
                : children.length - 1;

              for (let i = lo; i <= hi; i += 1) {
                const child = children[i];

                if (
                  !child ||
                  typeof child !== 'object' ||
                  !('children' in child)
                ) {
                  continue;
                }
                const childPath = [...prefix, i];

                markOnce(index.keyAt(childPath));
                const grandChildren = (
                  child as { children?: readonly unknown[] }
                ).children;

                if (Array.isArray(grandChildren)) {
                  walkIntersecting(
                    grandChildren,
                    childPath,
                    startPath,
                    endPath
                  );
                }
              }
            };

            for (const [startPath, endPath] of ranges) {
              for (let i = startPath[0]; i <= endPath[0]; i += 1) {
                const block = getEditorLiveNode(editor, [i]);

                if (
                  !block ||
                  typeof block !== 'object' ||
                  !('children' in block)
                ) {
                  continue;
                }
                const blockPath = [i];

                markOnce(index.keyAt(blockPath));
                const blockChildren = (
                  block as { children?: readonly unknown[] }
                ).children;

                if (Array.isArray(blockChildren)) {
                  walkIntersecting(
                    blockChildren,
                    blockPath,
                    startPath,
                    endPath
                  );
                }
              }
            }
          } else {
            for (const [nodeKey, elements] of runtimeMap) {
              let hasEl = false;

              for (const el of elements) {
                if (isElementHost(el)) {
                  hasEl = true;
                  break;
                }
              }
              if (!hasEl) continue;
              const path = index.pathOf(nodeKey);
              const match = path?.length
                ? matchPathSelectionMode(next, path)
                : null;

              if (match) mark(nodeKey, match);
            }
          }
        }
      }

      for (const dom of applied.keys()) {
        if (!seen.has(dom)) {
          stampSelection(dom, null);
          applied.delete(dom);
        }
      }
    };

    const controller: Controller = {
      runtime,
      syncElement(nodeKey, element, mounted) {
        if (disposed) return;
        if (!mounted || !isElementHost(element)) {
          applyDom(element, null);
          return;
        }
        const snapshot = getEditorSnapshot(editor);
        const selection = getSelection(snapshot.version);
        const path = selection ? snapshot.index.pathOf(nodeKey) : null;
        const match = path?.length
          ? matchPathSelectionMode(selection, path)
          : null;

        applyDom(element, match);
      },
    };

    const controllers = EDITOR_TO_CONTROLLERS.get(editor) ?? new Set();

    controllers.add(controller);
    EDITOR_TO_CONTROLLERS.set(editor, controllers);

    syncFocused();
    syncSelectionAttributes();

    const stopFocus = subscribeSharedEditorViewState(
      editor,
      'focused',
      syncFocused
    );
    const stopCommit = addSelectorEventListener(syncSelectionAttributes, {
      shouldUpdate: (commit) => shouldResyncOnCommit(rootKey, commit),
    });
    const stopProjected = subscribePliteViewSelection(
      editor,
      syncSelectionAttributes
    );

    return runtime.installDisposable('selection-attributes', () => {
      disposed = true;
      controllers.delete(controller);
      if (controllers.size === 0) EDITOR_TO_CONTROLLERS.delete(editor);
      stopFocus();
      stopCommit();
      stopProjected();
      clearAll();
      cached = null;
      if (lastFocusedRoot) setAttr(lastFocusedRoot, ATTR_FOCUSED, null);
      lastFocusedRoot = null;
    });
  }, [addSelectorEventListener, contentRootOwner, editor, runtime]);
};

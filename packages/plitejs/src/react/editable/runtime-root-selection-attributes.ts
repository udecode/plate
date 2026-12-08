import { useContext, useRef } from 'react';

import {
  type Descendant,
  type EditorCommit,
  type NodeKey,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  SelectionApi,
} from '../..';
import {
  findRegisteredDOMNode,
  subscribeRuntimeNodeElementRegistered,
} from '../../dom/plugin/dom-node-path';
import {
  EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS,
  EDITOR_TO_RUNTIME_ID_TO_ELEMENTS,
} from '../../dom/utils/weak-maps';
import { PliteContentRootContext } from '../context';
import { useRequiredEditorSelectorContext } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import {
  getPliteViewBoundaryOwnerKey,
  resolvePliteViewBoundarySegmentEndpoint,
} from '../view-boundary-graph';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
  subscribePliteViewSelection,
} from '../view-selection';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import {
  getEditorRuntime,
  getSnapshot as getEditorSnapshot,
  subscribeSharedEditorViewState,
} from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';

const DATA_EDITOR_FOCUSED = 'data-editor-focused';
const DATA_EDITOR_SELECTED = 'data-editor-selected';
const DATA_EDITOR_SELECTION_MODE = 'data-editor-selection-mode';

const MODE_TEXT_COLLAPSED = 'text collapsed';
const MODE_TEXT = 'text';
const MODE_NODE = 'node';
const MODE_NODE_OBJECT = 'node object';

const LARGE_RANGE_TOP_LEVEL_SPAN = 64;

type SnapshotKeyIndex = Readonly<{
  keyAt: (path: Path) => NodeKey | null;
  pathOf: (nodeKey: NodeKey) => Path | null;
}>;

type AppliedElementState = {
  dom: HTMLElement;
  mode: string | null;
};

const isElementNode = (
  node: unknown
): node is { children: readonly Descendant[] } =>
  Boolean(
    node &&
    typeof node === 'object' &&
    'children' in node &&
    Array.isArray((node as { children?: unknown }).children)
  );

const nodeAtPath = (
  children: readonly Descendant[],
  path: Path
): Descendant | null => {
  if (path.length === 0) return null;
  let current: Descendant | undefined = children[path[0]];

  for (let i = 1; i < path.length; i += 1) {
    if (!isElementNode(current)) return null;
    current = current.children[path[i]];
  }

  return current ?? null;
};

const mergeMode = (
  current: string | null | undefined,
  next: string | null
): string | null => {
  if (current === undefined) return next;
  if (current === next || next === null) return current;
  if (current === null) return next;
  if (current === MODE_NODE_OBJECT || next === MODE_NODE_OBJECT) {
    return MODE_NODE_OBJECT;
  }
  if (current === MODE_NODE || next === MODE_NODE) return MODE_NODE;
  if (current === MODE_TEXT || next === MODE_TEXT) return MODE_TEXT;

  return current;
};

const setMode = (
  out: Map<NodeKey, string | null>,
  key: NodeKey | null | undefined,
  mode: string | null
) => {
  if (!key) return;
  const existing = out.get(key);
  const merged = mergeMode(existing, mode);

  if (existing !== merged || !out.has(key)) {
    out.set(key, merged);
  }
};

const markAncestors = (
  children: readonly Descendant[],
  index: SnapshotKeyIndex,
  path: Path,
  maxDepth: number,
  mode: string | null,
  out: Map<NodeKey, string | null>
) => {
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const ancestorPath =
      depth === path.length ? path : (path.slice(0, depth) as Path);
    const node = nodeAtPath(children, ancestorPath);

    if (!isElementNode(node)) continue;
    setMode(out, index.keyAt(ancestorPath), mode);
  }
};

const collectSubtreeElements = (
  index: SnapshotKeyIndex,
  nodes: readonly Descendant[],
  parentPath: Path,
  startPath: Path,
  endPath: Path,
  mode: string | null,
  out: Map<NodeKey, string | null>
) => {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];

    if (!isElementNode(child)) continue;

    const childPath = [...parentPath, i] as Path;

    if (PathApi.compare(childPath, startPath) < 0) continue;
    if (PathApi.compare(childPath, endPath) > 0) break;

    setMode(out, index.keyAt(childPath), mode);

    if (child.children.length > 0) {
      collectSubtreeElements(
        index,
        child.children,
        childPath,
        startPath,
        endPath,
        mode,
        out
      );
    }
  }
};

const collectAllDescendantElements = (
  index: SnapshotKeyIndex,
  node: Descendant,
  path: Path,
  mode: string | null,
  out: Map<NodeKey, string | null>
) => {
  if (!isElementNode(node)) return;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (!isElementNode(child)) continue;
    const childPath = [...path, i] as Path;

    setMode(out, index.keyAt(childPath), mode);
    collectAllDescendantElements(index, child, childPath, mode, out);
  }
};

const collectMountedElementsInRange = (
  owner: object,
  children: readonly Descendant[],
  index: SnapshotKeyIndex,
  startPath: Path,
  endPath: Path,
  mode: string | null,
  out: Map<NodeKey, string | null>
) => {
  const visitMap = (map: Map<NodeKey, Set<HTMLElement>> | undefined) => {
    if (!map) return;
    for (const key of map.keys()) {
      const path = index.pathOf(key);

      if (!path || path.length === 0) continue;
      if (
        PathApi.compare(path, startPath) < 0 ||
        PathApi.compare(path, endPath) > 0
      ) {
        continue;
      }
      if (!isElementNode(nodeAtPath(children, path))) continue;
      setMode(out, key, mode);
    }
  };

  visitMap(EDITOR_TO_RUNTIME_ID_TO_ELEMENTS.get(owner));
  visitMap(EDITOR_TO_FLOW_RUNTIME_ID_TO_ELEMENTS.get(owner));
};

const collectRangeElements = (
  owner: object,
  children: readonly Descendant[],
  index: SnapshotKeyIndex,
  range: Range,
  mode: string | null,
  out: Map<NodeKey, string | null>
) => {
  const [start, end] = RangeApi.edges(range);

  if (PathApi.equals(start.path, end.path)) {
    markAncestors(
      children,
      index,
      start.path,
      start.path.length - 1,
      mode,
      out
    );
    return;
  }

  const startTop = start.path[0] ?? 0;
  const endTop = end.path[0] ?? startTop;

  if (endTop - startTop > LARGE_RANGE_TOP_LEVEL_SPAN) {
    markAncestors(
      children,
      index,
      start.path,
      start.path.length - 1,
      mode,
      out
    );
    markAncestors(children, index, end.path, end.path.length - 1, mode, out);
    collectMountedElementsInRange(
      owner,
      children,
      index,
      start.path,
      end.path,
      mode,
      out
    );
    return;
  }

  const lastTop = Math.min(endTop, children.length - 1);

  for (let i = Math.max(0, startTop); i <= lastTop; i += 1) {
    const child = children[i];

    if (!isElementNode(child)) continue;

    const childPath = [i] as Path;

    setMode(out, index.keyAt(childPath), mode);

    if (child.children.length > 0) {
      collectSubtreeElements(
        index,
        child.children,
        childPath,
        start.path,
        end.path,
        mode,
        out
      );
    }
  }
};

const applyAttributesToDom = (dom: HTMLElement, mode: string | null) => {
  if (dom.getAttribute(DATA_EDITOR_SELECTED) !== 'true') {
    dom.setAttribute(DATA_EDITOR_SELECTED, 'true');
  }
  if (mode === null) {
    if (dom.hasAttribute(DATA_EDITOR_SELECTION_MODE)) {
      dom.removeAttribute(DATA_EDITOR_SELECTION_MODE);
    }
  } else if (dom.getAttribute(DATA_EDITOR_SELECTION_MODE) !== mode) {
    dom.setAttribute(DATA_EDITOR_SELECTION_MODE, mode);
  }
};

const clearAttributesFromDom = (dom: HTMLElement) => {
  if (dom.hasAttribute(DATA_EDITOR_SELECTED)) {
    dom.removeAttribute(DATA_EDITOR_SELECTED);
  }
  if (dom.hasAttribute(DATA_EDITOR_SELECTION_MODE)) {
    dom.removeAttribute(DATA_EDITOR_SELECTION_MODE);
  }
};

const shouldResyncOnCommit = (commit?: EditorCommit) =>
  !commit ||
  commit.selectionChanged ||
  commit.changed.hasAny('selection') ||
  commit.changed.hasAny('structure') ||
  commit.changed.hasAny('root-order') ||
  commit.changed.hasAny('replace');

export const useEditableRootSelectionAttributes = ({
  runtime,
}: {
  runtime: EditableDOMRuntime;
}) => {
  const { addEventListener: addSelectorEventListener } =
    useRequiredEditorSelectorContext();
  const { owner: contentRootOwner } = useContext(PliteContentRootContext);
  const { editor } = runtime;
  const syncRef = useRef<(() => void) | null>(null);
  const pendingResyncRef = useRef(false);

  useIsomorphicLayoutEffect(() => {
    const applied = new Map<NodeKey, AppliedElementState>();
    const activeModes = new Map<NodeKey, string | null>();
    const owner = getEditorRuntime(editor);
    let lastFocused: boolean | null = null;
    let lastFocusedRoot: HTMLElement | null = null;
    let disposed = false;

    const syncFocused = () => {
      if (disposed) return;
      const root = runtime.rootElement;

      if (lastFocusedRoot && lastFocusedRoot !== root) {
        if (lastFocusedRoot.hasAttribute(DATA_EDITOR_FOCUSED)) {
          lastFocusedRoot.removeAttribute(DATA_EDITOR_FOCUSED);
        }
        lastFocusedRoot = null;
        lastFocused = null;
      }
      if (!root) return;

      const focused = editor.read((state) => state.view.isFocused());

      if (lastFocusedRoot === root && lastFocused === focused) return;
      lastFocusedRoot = root;
      lastFocused = focused;

      if (focused) {
        if (root.getAttribute(DATA_EDITOR_FOCUSED) !== 'true') {
          root.setAttribute(DATA_EDITOR_FOCUSED, 'true');
        }
      } else if (root.hasAttribute(DATA_EDITOR_FOCUSED)) {
        root.removeAttribute(DATA_EDITOR_FOCUSED);
      }
    };

    const collectNextSelectionModes = (out: Map<NodeKey, string | null>) => {
      const snapshot = getEditorSnapshot(editor);
      const { children, index } = snapshot;
      const selection = readRuntimeSelection(editor);

      if (selection) {
        if (SelectionApi.isText(selection)) {
          const mode = RangeApi.isCollapsed(selection)
            ? MODE_TEXT_COLLAPSED
            : MODE_TEXT;

          collectRangeElements(owner, children, index, selection, mode, out);
          return;
        }
        if (SelectionApi.isMultiRange(selection)) {
          const mode =
            selection.ranges.length === 1 &&
            RangeApi.isCollapsed(selection.ranges[0])
              ? MODE_TEXT_COLLAPSED
              : MODE_TEXT;

          for (const range of selection.ranges) {
            collectRangeElements(owner, children, index, range, mode, out);
          }
          return;
        }
        if (SelectionApi.isNode(selection)) {
          const directMode =
            selection.mode === 'object' ? MODE_NODE_OBJECT : MODE_NODE;

          for (const path of selection.paths) {
            const node = nodeAtPath(children, path);

            if (!node || !isElementNode(node)) continue;
            setMode(out, index.keyAt(path), directMode);
            markAncestors(children, index, path, path.length - 1, null, out);
            collectAllDescendantElements(index, node, path, null, out);
          }
          return;
        }

        const ranges = editor.read.selection.ranges();

        for (const range of ranges) {
          collectRangeElements(owner, children, index, range, null, out);
        }
        return;
      }

      const projected = readPliteViewSelection(editor);

      if (!projected) return;
      const rootKey = editor.read.view.root() ?? 'main';
      const ownerKey = contentRootOwner
        ? getPliteViewBoundaryOwnerKey(contentRootOwner)
        : null;
      const roots = { [rootKey]: children };
      const mode = isPliteViewSelectionCollapsed(projected)
        ? MODE_TEXT_COLLAPSED
        : MODE_TEXT;

      for (const segment of projected.segments.parts) {
        if (segment.root !== rootKey || segment.ownerKey !== ownerKey) {
          continue;
        }
        const anchor = resolvePliteViewBoundarySegmentEndpoint(
          roots,
          segment,
          segment.start
        );
        const focus = resolvePliteViewBoundarySegmentEndpoint(
          roots,
          segment,
          segment.end
        );

        if (!anchor || !focus) continue;
        collectRangeElements(
          owner,
          children,
          index,
          { anchor, focus },
          mode,
          out
        );
      }
    };

    const syncSelectionAttributes = () => {
      if (disposed) return;
      const root = runtime.rootElement;

      activeModes.clear();

      if (!root) {
        for (const state of applied.values()) {
          clearAttributesFromDom(state.dom);
        }
        applied.clear();
        pendingResyncRef.current = false;
        return;
      }

      collectNextSelectionModes(activeModes);

      let hasUnmountedSelected = false;

      for (const [nodeKey, prev] of applied) {
        if (!activeModes.has(nodeKey)) {
          clearAttributesFromDom(prev.dom);
          applied.delete(nodeKey);
        }
      }

      for (const [nodeKey, mode] of activeModes) {
        const dom = findRegisteredDOMNode(editor, nodeKey, root);
        const prev = applied.get(nodeKey);

        if (!dom) {
          if (prev) {
            clearAttributesFromDom(prev.dom);
            applied.delete(nodeKey);
          }
          hasUnmountedSelected = true;
          continue;
        }

        if (prev && prev.dom !== dom) {
          clearAttributesFromDom(prev.dom);
        }
        if (!prev || prev.dom !== dom || prev.mode !== mode) {
          applyAttributesToDom(dom, mode);
          applied.set(nodeKey, { dom, mode });
        }
      }

      pendingResyncRef.current = hasUnmountedSelected;
    };

    syncRef.current = () => {
      syncFocused();
      syncSelectionAttributes();
    };

    syncFocused();
    syncSelectionAttributes();

    const stopFocus = subscribeSharedEditorViewState(
      editor,
      'focused',
      syncFocused
    );
    const stopCommit = addSelectorEventListener(
      () => {
        syncSelectionAttributes();
      },
      { shouldUpdate: shouldResyncOnCommit }
    );
    const stopProjected = subscribePliteViewSelection(
      editor,
      syncSelectionAttributes
    );
    const stopNodeRegister = subscribeRuntimeNodeElementRegistered(
      editor,
      (nodeKey) => {
        if (disposed || !activeModes.has(nodeKey)) return;
        const root = runtime.rootElement;

        if (!root) return;
        const dom = findRegisteredDOMNode(editor, nodeKey, root);

        if (!dom) return;
        const mode = activeModes.get(nodeKey) ?? null;
        const prev = applied.get(nodeKey);

        if (prev && prev.dom !== dom) {
          clearAttributesFromDom(prev.dom);
        }
        applyAttributesToDom(dom, mode);
        applied.set(nodeKey, { dom, mode });
      }
    );

    const cleanup = () => {
      disposed = true;
      syncRef.current = null;
      pendingResyncRef.current = false;
      stopFocus();
      stopCommit();
      stopProjected();
      stopNodeRegister();
      for (const state of applied.values()) {
        clearAttributesFromDom(state.dom);
      }
      applied.clear();
      activeModes.clear();
      if (lastFocusedRoot?.hasAttribute(DATA_EDITOR_FOCUSED)) {
        lastFocusedRoot.removeAttribute(DATA_EDITOR_FOCUSED);
      }
      lastFocusedRoot = null;
      lastFocused = null;
    };

    return runtime.installDisposable('selection-attributes', cleanup);
  }, [addSelectorEventListener, contentRootOwner, editor, runtime]);

  useIsomorphicLayoutEffect(() => {
    if (pendingResyncRef.current) {
      syncRef.current?.();
    }
  });
};

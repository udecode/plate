import React, { useRef, useSyncExternalStore } from 'react';

import {
  type Commit,
  type Editor,
  type ElementNode,
  type NodeKey,
  type Path,
  pathEquals,
  subscribeEditorViewState,
  type Selection,
} from '../core';
import { subscribeReactCommits } from './context';
import {
  normalizeRoot,
  type PortalViewDispatcher,
  resolveNodePath,
  subscribeRootFocus,
  subscribeSet,
} from './plate-view-shared';

const DEFAULT_NODE_PATH: Path = [0];

export function getPluginInstance(editor: Editor, key: string): unknown {
  const entry = editor.kit.pluginsByKey.get(key);
  return entry ? editor.plugin(entry.handle) : undefined;
}

export function useLiveNodePath(
  editor: Editor,
  dispatcher: PortalViewDispatcher | null,
  node: ElementNode,
  nodeKey: NodeKey,
  root: string | undefined,
  fallbackPath?: Path,
  isPathObserved?: () => boolean
): Path {
  'use no memo';

  // React compares snapshots by identity. Keep the path stable across unrelated edits.
  const lastPath = useRef(fallbackPath);
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const notify = () => {
        if (!isPathObserved || isPathObserved()) onChange();
      };
      return dispatcher
        ? dispatcher.subscribePath(notify)
        : editor.subscribe(notify);
    },
    [dispatcher, editor, isPathObserved]
  );
  const fallback = fallbackPath ?? DEFAULT_NODE_PATH;
  return useSyncExternalStore(
    subscribe,
    () => {
      const known = lastPath.current;
      if (known && editor.read.key(known, root) === nodeKey) return known;
      const path = resolveNodePath(editor, node, nodeKey, root) ?? fallback;
      if (known && pathEquals(known, path)) return known;
      const snapshot = path.slice();
      lastPath.current = snapshot;
      return snapshot;
    },
    () => fallback
  );
}

export function isSelectionInTargetRoot(
  sel: Selection | null,
  root: string | undefined
): sel is Exclude<Selection, { readonly kind: 'record' }> {
  return Boolean(
    sel &&
    sel.kind !== 'record' &&
    normalizeRoot(sel.root ?? undefined) === normalizeRoot(root)
  );
}

const NON_STRUCTURAL_STEPS =
  /*#__PURE__*/
  new Set([
    'spliceText',
    'setLeafMarks',
    'setSelection',
    'setMeta',
    'recordOp',
  ]);

function isStructuralCommitStep(step: Commit['steps'][number]): boolean {
  return !NON_STRUCTURAL_STEPS.has(step.kind ?? '');
}

function collectSelectionAncestryKeys(
  editor: Editor,
  root: string | undefined,
  sel: Selection | null
): Set<NodeKey> {
  const out = new Set<NodeKey>();
  if (!isSelectionInTargetRoot(sel, root)) return out;
  const addAncestry = (p: Path) => {
    for (let len = 1; len <= p.length; len += 1) {
      const k = editor.read.key(p.slice(0, len), root);
      if (k !== null) out.add(k);
    }
  };
  if (sel.kind === 'node') {
    for (const p of sel.paths) addAncestry(p);
  } else if (sel.kind === 'text') {
    addAncestry(sel.anchor.path);
    if (!pathEquals(sel.anchor.path, sel.focus.path)) {
      addAncestry(sel.focus.path);
      const aTop = sel.anchor.path[0] ?? 0;
      const fTop = sel.focus.path[0] ?? 0;
      const lo = Math.min(aTop, fTop);
      const hi = Math.max(aTop, fTop);
      if (hi - lo <= 64) {
        for (let bi = lo; bi <= hi; bi += 1) {
          const k = editor.read.key([bi], root);
          if (k !== null) out.add(k);
        }
      }
    }
  } else if (sel.kind === 'multi-range') {
    for (const r of sel.ranges) {
      addAncestry(r.anchor.path);
      addAncestry(r.focus.path);
    }
  }
  return out;
}

export function createPortalViewDispatcher(
  editor: Editor,
  root: string | undefined
): PortalViewDispatcher {
  const pathListeners = new Set<() => void>();
  const focusListeners = new Set<() => void>();
  const selKeyListeners = new Map<NodeKey, Set<() => void>>();
  const keyListeners = new Map<NodeKey, Set<() => void>>();
  let unsubEditor: (() => void) | null = null;
  let unsubFocusView: (() => void) | null = null;
  let unsubFocusRoot: (() => void) | null = null;
  let lastFocused = false;
  let prevSelKeys = new Set<NodeKey>();
  let prevSelectionWasWideRange = false;

  const isWideRange = (sel: Selection | null): boolean =>
    Boolean(
      sel?.kind === 'text' &&
      Math.abs((sel.focus.path[0] ?? 0) - (sel.anchor.path[0] ?? 0)) > 64
    );

  const fireSet = (set: ReadonlySet<() => void> | undefined) => {
    if (set) for (const l of [...set]) l();
  };

  const forEachDiffKey = (
    a: ReadonlySet<NodeKey>,
    b: ReadonlySet<NodeKey>,
    cb: (k: NodeKey) => void
  ) => {
    for (const k of a) if (!b.has(k)) cb(k);
    for (const k of b) if (!a.has(k)) cb(k);
  };

  const notifyFocusIfChanged = () => {
    const nextFocused = Boolean(editor.api?.dom?.isFocused?.());
    if (nextFocused !== lastFocused) {
      lastFocused = nextFocused;
      fireSet(focusListeners);
    }
  };

  const syncSubscriptions = () => {
    const needsEditor =
      pathListeners.size > 0 ||
      focusListeners.size > 0 ||
      selKeyListeners.size > 0 ||
      keyListeners.size > 0;
    if (needsEditor && !unsubEditor) {
      lastFocused = Boolean(editor.api?.dom?.isFocused?.());
      const curSel = editor.read.selection();
      prevSelKeys = collectSelectionAncestryKeys(editor, root, curSel);
      prevSelectionWasWideRange = isWideRange(curSel);
      unsubEditor = subscribeReactCommits(
        editor,
        'portals',
        () => true,
        (commit) => {
          const structural =
            commit.sessionSwapped ||
            (commit.docChanged &&
              (commit.steps.length === 0 ||
                commit.steps.some(isStructuralCommitStep)));
          if (structural) fireSet(pathListeners);
          if (focusListeners.size > 0) notifyFocusIfChanged();
          if (
            (selKeyListeners.size > 0 || keyListeners.size > 0) &&
            (commit.selectionChanged ||
              commit.docChanged ||
              commit.sessionSwapped)
          ) {
            const cur = editor.read.selection();
            const nextWide = isWideRange(cur);
            const nextSelKeys = collectSelectionAncestryKeys(editor, root, cur);
            if (
              commit.sessionSwapped ||
              nextWide ||
              prevSelectionWasWideRange
            ) {
              prevSelKeys = nextSelKeys;
              prevSelectionWasWideRange = nextWide;
              for (const map of [selKeyListeners, keyListeners]) {
                for (const set of [...map.values()]) fireSet(set);
              }
              return;
            }
            if (selKeyListeners.size > 0) {
              if (
                commit.selectionBefore?.kind !== commit.selectionAfter?.kind
              ) {
                for (const k of new Set([...prevSelKeys, ...nextSelKeys])) {
                  fireSet(selKeyListeners.get(k));
                }
              } else {
                forEachDiffKey(prevSelKeys, nextSelKeys, (k) =>
                  fireSet(selKeyListeners.get(k))
                );
              }
            }
            if (keyListeners.size > 0) {
              const notified = new Set<NodeKey>();
              const fireKey = (k: NodeKey) => {
                if (!notified.has(k) && keyListeners.has(k)) {
                  notified.add(k);
                  fireSet(keyListeners.get(k));
                }
              };
              forEachDiffKey(prevSelKeys, nextSelKeys, fireKey);
              if (commit.docChanged && commit.changed?.nodeKeys) {
                for (const k of commit.changed.nodeKeys()) fireKey(k);
              }
              if (structural) {
                for (const k of keyListeners.keys()) fireKey(k);
              }
            }
            prevSelKeys = nextSelKeys;
            prevSelectionWasWideRange = false;
          }
        }
      );
    } else if (!needsEditor && unsubEditor) {
      unsubEditor();
      unsubEditor = null;
      prevSelKeys.clear();
    }

    const needsFocus = focusListeners.size > 0;
    if (needsFocus && !unsubFocusView) {
      lastFocused = Boolean(editor.api?.dom?.isFocused?.());
      unsubFocusView = subscribeEditorViewState(editor, notifyFocusIfChanged);
      unsubFocusRoot = subscribeRootFocus(editor, notifyFocusIfChanged);
    } else if (!needsFocus && unsubFocusView) {
      unsubFocusView();
      unsubFocusRoot?.();
      unsubFocusView = null;
      unsubFocusRoot = null;
    }
  };

  const subscribeSimple = (
    set: Set<() => void>,
    listener: () => void,
    onEmpty?: () => void
  ) => {
    const unsub = subscribeSet(set, listener);
    syncSubscriptions();
    return () => {
      unsub();
      if (set.size === 0) onEmpty?.();
      syncSubscriptions();
    };
  };

  const subscribeMapKey = (
    map: Map<NodeKey, Set<() => void>>,
    key: NodeKey,
    listener: () => void
  ) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    return subscribeSimple(set, listener, () => map.delete(key));
  };

  return {
    subscribeFocus: (listener) => subscribeSimple(focusListeners, listener),
    subscribeKey: (key, listener) =>
      subscribeMapKey(keyListeners, key, listener),
    subscribePath: (listener) => subscribeSimple(pathListeners, listener),
    subscribeSelectionForKey: (key, listener) =>
      subscribeMapKey(selKeyListeners, key, listener),
  };
}

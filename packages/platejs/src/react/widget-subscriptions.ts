import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  type Commit,
  type Editor,
  type ElementNode,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  type NodeKey,
  type Path,
  pathEquals,
  pluginOptions,
  type Selection,
  subscribeEditorViewState,
  isEditorFocused,
  nodeKey as plateNodeKey,
  selectionGet,
} from '../core';
import { getOrInit } from '../core/plugin-utils';
import { subscribeReactCommits } from './context';
import {
  normalizeRoot,
  type PortalViewDispatcher,
  resolveNodePath,
  subscribeRootFocus,
  subscribeSet,
} from './plate-view-shared';

const DEFAULT_NODE_PATH: Path = [0];
const NON_STRUCTURAL_STEPS =
  /*#__PURE__*/
  new Set([
    'spliceText',
    'setLeafMarks',
    'setSelection',
    'setMeta',
    'recordOp',
  ]);

export const getPluginInstance = (editor: Editor, key: string): unknown =>
  hasPlugin(editor, key)
    ? {
        key,
        options: pluginOptions(editor, key) ?? {},
        state: getPluginStore(editor, key),
        store: getPluginStore(editor, key),
        viewStore: getPluginViewStore(editor, key),
      }
    : undefined;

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
  const serverFallbackRef = useRef<Path>(fallbackPath ?? DEFAULT_NODE_PATH);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const notify = () => (!isPathObserved || isPathObserved()) && onChange();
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
      if (known && plateNodeKey(editor, known, root) === nodeKey) return known;
      const path = resolveNodePath(editor, node, nodeKey, root) ?? fallback;
      if (known && pathEquals(known, path)) return known;
      const copy = path.slice();
      lastPath.current = copy;
      return copy;
    },
    () => serverFallbackRef.current
  );
}

export const isSelectionInTargetRoot = (
  sel: Selection | null,
  root: string | undefined
): sel is Exclude<Selection, { readonly kind: 'record' }> =>
  Boolean(
    sel &&
    sel.kind !== 'record' &&
    normalizeRoot(sel.root ?? undefined) === normalizeRoot(root)
  );

function collectSelectionAncestryKeys(
  editor: Editor,
  root: string | undefined,
  sel: Selection | null
): Set<NodeKey> {
  const out = new Set<NodeKey>();
  if (!isSelectionInTargetRoot(sel, root)) return out;
  const addKey = (p: Path) => {
    const k = plateNodeKey(editor, p, root);
    if (k !== null) out.add(k);
  };
  const addAnc = (p: Path) => {
    for (let len = 1; len <= p.length; len += 1) addKey(p.slice(0, len));
  };
  if (sel.kind === 'node') {
    for (const p of sel.paths) addAnc(p);
  } else if (sel.kind === 'text') {
    addAnc(sel.anchor.path);
    if (!pathEquals(sel.anchor.path, sel.focus.path)) {
      addAnc(sel.focus.path);
      const a0 = sel.anchor.path[0] ?? 0;
      const f0 = sel.focus.path[0] ?? 0;
      if (Math.abs(f0 - a0) <= 64) {
        for (let bi = Math.min(a0, f0); bi <= Math.max(a0, f0); bi += 1) {
          addKey([bi]);
        }
      }
    }
  } else if (sel.kind === 'multi-range') {
    for (const r of sel.ranges) {
      addAnc(r.anchor.path);
      addAnc(r.focus.path);
    }
  }
  return out;
}

export function createPortalViewDispatcher(
  editor: Editor,
  root: string | undefined
): PortalViewDispatcher {
  const pathLs = new Set<() => void>();
  const focusLs = new Set<() => void>();
  const selKeyLs = new Map<NodeKey, Set<() => void>>();
  const keyLs = new Map<NodeKey, Set<() => void>>();
  let unsubEd: (() => void) | null = null;
  let unsubFv: (() => void) | null = null;
  let unsubFr: (() => void) | null = null;
  let lastFocused = false;
  let prevSel = new Set<NodeKey>();
  let prevWide = false;

  const isWide = (sel: Selection | null) =>
    Boolean(
      sel?.kind === 'text' &&
      Math.abs((sel.focus.path[0] ?? 0) - (sel.anchor.path[0] ?? 0)) > 64
    );
  const fire = (set: ReadonlySet<() => void> | undefined) => {
    if (set) for (const fn of [...set]) fn();
  };
  const diffKeys = (
    a: ReadonlySet<NodeKey>,
    b: ReadonlySet<NodeKey>,
    cb: (k: NodeKey) => void
  ) => {
    for (const k of a) if (!b.has(k)) cb(k);
    for (const k of b) if (!a.has(k)) cb(k);
  };
  const checkFocus = () => {
    const next = Boolean(isEditorFocused(editor));
    if (next !== lastFocused) {
      lastFocused = next;
      fire(focusLs);
    }
  };

  const sync = () => {
    const needEd = Boolean(
      pathLs.size || focusLs.size || selKeyLs.size || keyLs.size
    );
    if (needEd && !unsubEd) {
      lastFocused = Boolean(isEditorFocused(editor));
      const curSel = selectionGet(editor);
      prevSel = collectSelectionAncestryKeys(editor, root, curSel);
      prevWide = isWide(curSel);
      unsubEd = subscribeReactCommits(
        editor,
        'portals',
        () => true,
        (commit: Commit) => {
          const structural =
            commit.sessionSwapped ||
            (commit.docChanged &&
              (!commit.steps.length ||
                commit.steps.some(
                  (s) => !NON_STRUCTURAL_STEPS.has(s.kind ?? '')
                )));
          if (structural) fire(pathLs);
          if (focusLs.size) checkFocus();
          if (
            !(selKeyLs.size || keyLs.size) ||
            !(
              commit.selectionChanged ||
              commit.docChanged ||
              commit.sessionSwapped
            )
          ) {
            return;
          }
          const cur = selectionGet(editor);
          const nextWide = isWide(cur);
          const nextSel = collectSelectionAncestryKeys(editor, root, cur);
          if (commit.sessionSwapped || nextWide || prevWide) {
            prevSel = nextSel;
            prevWide = nextWide;
            for (const map of [selKeyLs, keyLs]) {
              for (const set of [...map.values()]) fire(set);
            }
            return;
          }
          if (selKeyLs.size) {
            if (commit.selectionBefore?.kind !== commit.selectionAfter?.kind) {
              for (const k of new Set([...prevSel, ...nextSel])) {
                fire(selKeyLs.get(k));
              }
            } else {
              diffKeys(prevSel, nextSel, (k) => fire(selKeyLs.get(k)));
            }
          }
          if (keyLs.size) {
            const seen = new Set<NodeKey>();
            const fireKey = (k: NodeKey) => {
              if (!seen.has(k) && keyLs.has(k)) {
                seen.add(k);
                fire(keyLs.get(k));
              }
            };
            diffKeys(prevSel, nextSel, fireKey);
            if (commit.docChanged && commit.changed?.nodeKeys) {
              for (const k of commit.changed.nodeKeys()) fireKey(k);
            }
            if (structural) for (const k of keyLs.keys()) fireKey(k);
          }
          prevSel = nextSel;
          prevWide = false;
        }
      );
    } else if (!needEd && unsubEd) {
      unsubEd();
      unsubEd = null;
      prevSel.clear();
    }

    if (focusLs.size && !unsubFv) {
      lastFocused = Boolean(isEditorFocused(editor));
      unsubFv = subscribeEditorViewState(editor, checkFocus);
      unsubFr = subscribeRootFocus(editor, checkFocus);
    } else if (!focusLs.size && unsubFv) {
      unsubFv();
      unsubFr?.();
      unsubFv = null;
      unsubFr = null;
    }
  };

  const subSet = (
    set: Set<() => void>,
    fn: () => void,
    onEmpty?: () => void
  ) => {
    const u = subscribeSet(set, fn);
    sync();
    return () => {
      u();
      if (!set.size) onEmpty?.();
      sync();
    };
  };
  const subKey = (
    map: Map<NodeKey, Set<() => void>>,
    k: NodeKey,
    fn: () => void
  ) =>
    subSet(
      getOrInit(map, k, () => new Set()),
      fn,
      () => map.delete(k)
    );

  return {
    subscribeFocus: (fn) => subSet(focusLs, fn),
    subscribeKey: (k, fn) => subKey(keyLs, k, fn),
    subscribePath: (fn) => subSet(pathLs, fn),
    subscribeSelectionForKey: (k, fn) => subKey(selKeyLs, k, fn),
  };
}

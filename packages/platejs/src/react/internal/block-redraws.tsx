import React from 'react';

import {
  getInternalEditorRuntimeOwner,
  type NodeKey,
  type Path,
} from '../../facade';
import type { Editor } from '../editor/Editor';

type Redraws = Readonly<{
  listeners: Map<NodeKey, Set<() => void>>;
  versions: Map<NodeKey, number>;
}>;

const REDRAWS = new WeakMap<Editor, Redraws>();
const VIEWS_BY_OWNER = new WeakMap<object, Set<Editor>>();
const ALL_REDRAW_LISTENERS_BY_OWNER = new WeakMap<
  object,
  Set<(keys: readonly NodeKey[]) => void>
>();

export const BlockRedrawContext = React.createContext(0);

const subscribeNothing = () => () => {};
const noVersion = () => 0;

const redrawViewBlocks = (view: Editor, keys: readonly NodeKey[]) => {
  const redraws = REDRAWS.get(view);

  if (!redraws) return;
  for (const key of keys) {
    const listeners = redraws.listeners.get(key);

    if (!listeners) continue;
    redraws.versions.set(key, (redraws.versions.get(key) ?? 0) + 1);
    listeners.forEach((listener) => listener());
  }
};

export const redrawBlocks = (view: Editor, keys: readonly NodeKey[]) => {
  const owner = getInternalEditorRuntimeOwner(view);
  const ownerListeners = ALL_REDRAW_LISTENERS_BY_OWNER.get(owner);

  if (ownerListeners && keys.length > 0) {
    ownerListeners.forEach((listener) => listener(keys));
  }

  if (REDRAWS.has(view)) {
    redrawViewBlocks(view, keys);

    return;
  }

  const views = VIEWS_BY_OWNER.get(owner);

  if (!views) return;
  for (const mountedView of views) {
    redrawViewBlocks(mountedView, keys);
  }
};

export const subscribeAllBlockRedraws = (
  editor: Editor,
  listener: (keys: readonly NodeKey[]) => void
) => {
  const owner = getInternalEditorRuntimeOwner(editor);
  let listeners = ALL_REDRAW_LISTENERS_BY_OWNER.get(owner);

  if (!listeners) {
    listeners = new Set();
    ALL_REDRAW_LISTENERS_BY_OWNER.set(owner, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (
      listeners.size === 0 &&
      ALL_REDRAW_LISTENERS_BY_OWNER.get(owner) === listeners
    ) {
      ALL_REDRAW_LISTENERS_BY_OWNER.delete(owner);
    }
  };
};

const subscribe = (view: Editor, key: NodeKey, listener: () => void) => {
  let redraws = REDRAWS.get(view);

  if (!redraws) {
    redraws = { listeners: new Map(), versions: new Map() };
    REDRAWS.set(view, redraws);
  }

  const owner = getInternalEditorRuntimeOwner(view);
  let views = VIEWS_BY_OWNER.get(owner);

  if (!views) {
    views = new Set();
    VIEWS_BY_OWNER.set(owner, views);
  }
  views.add(view);

  const listeners = redraws.listeners.get(key) ?? new Set<() => void>();

  listeners.add(listener);
  redraws.listeners.set(key, listeners);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && redraws.listeners.get(key) === listeners) {
      redraws.listeners.delete(key);
      redraws.versions.delete(key);
    }
    if (redraws.listeners.size === 0 && REDRAWS.get(view) === redraws) {
      REDRAWS.delete(view);
      views?.delete(view);
    }
  };
};

export const useBlockRedraw = (view: Editor, path: Path, enabled = true) => {
  const key = enabled && path.length === 1 ? view.key(path) : null;
  const subscribeBlock = React.useCallback(
    (listener: () => void) =>
      key === null ? subscribeNothing() : subscribe(view, key, listener),
    [key, view]
  );
  const readVersion = React.useCallback(
    () => (key === null ? 0 : (REDRAWS.get(view)?.versions.get(key) ?? 0)),
    [key, view]
  );
  const version = React.useSyncExternalStore(
    subscribeBlock,
    readVersion,
    noVersion
  );

  return key === null ? null : version;
};

export const useRedrawWithBlock = () => {
  React.useContext(BlockRedrawContext);
};

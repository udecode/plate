import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';

import {
  type AuthoredChangeGroup,
  type AuthoredGroupQuery,
  AuthoredPlugin,
} from '../../../authored';
import {
  type Editor,
  toReactPlugin,
  useEditor,
  useEditorSelector,
} from '../../react';

export const AuthoredReactPlugin = toReactPlugin(AuthoredPlugin);

interface ActiveAuthoredStore {
  activeId: string | null;
  readonly listeners: Set<() => void>;
}

const ACTIVE_AUTHORED_STORES = new WeakMap<object, ActiveAuthoredStore>();

function getStoreKey(editor: Editor): object {
  try {
    const session = editor.getSession?.();
    if (session && typeof session === 'object') return session;
  } catch {
    // Fall back to the editor object itself.
  }
  return editor;
}

function getActiveAuthoredStore(editor: Editor): ActiveAuthoredStore {
  const key = getStoreKey(editor);
  let store = ACTIVE_AUTHORED_STORES.get(key);
  if (!store) {
    store = { activeId: null, listeners: new Set() };
    ACTIVE_AUTHORED_STORES.set(key, store);
  }
  return store;
}

function subscribeActiveAuthored(
  editor: Editor,
  listener: () => void
): () => void {
  let currentStore = getActiveAuthoredStore(editor);
  currentStore.listeners.add(listener);
  const unsubEditor =
    typeof editor.subscribe === 'function'
      ? editor.subscribe(() => {
          const nextStore = getActiveAuthoredStore(editor);
          if (nextStore === currentStore) return;
          currentStore.listeners.delete(listener);
          currentStore = nextStore;
          currentStore.listeners.add(listener);
          listener();
        })
      : undefined;
  return () => {
    unsubEditor?.();
    currentStore.listeners.delete(listener);
  };
}

function readActiveAuthored(editor: Editor): string | null {
  return getActiveAuthoredStore(editor).activeId;
}

function writeActiveAuthored(editor: Editor, next: string | null): void {
  const store = getActiveAuthoredStore(editor);
  if (store.activeId === next) return;
  store.activeId = next;
  for (const listener of [...store.listeners]) {
    listener();
  }
}

export function useActiveAuthored(): Readonly<{
  activeId: string | null;
  setActiveId: (next: string | null) => void;
}> {
  const editor = useEditor();

  const subscribe = useCallback(
    (listener: () => void) => subscribeActiveAuthored(editor, listener),
    [editor]
  );

  const getSnapshot = useCallback(() => readActiveAuthored(editor), [editor]);
  const activeId = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const setActiveId = useCallback(
    (next: string | null) => {
      writeActiveAuthored(editor, next);
    },
    [editor]
  );

  return useMemo(() => ({ activeId, setActiveId }), [activeId, setActiveId]);
}

function sameAuthoredGroups(
  left: readonly AuthoredChangeGroup[],
  right: readonly AuthoredChangeGroup[]
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (
      a.id !== b.id ||
      a.authorId !== b.authorId ||
      a.changeCount !== b.changeCount ||
      a.createdAt !== b.createdAt ||
      a.revision !== b.revision
    ) {
      return false;
    }
  }
  return true;
}

export function useAuthoredGroups(
  query?: AuthoredGroupQuery
): readonly AuthoredChangeGroup[] {
  const authorId = query?.authorId;
  const groupId = query?.groupId;
  const at = query?.at;
  const anchored = query?.anchored;
  const lastRef = useRef<readonly AuthoredChangeGroup[]>([]);

  return useEditorSelector((ed) => {
    const resolvedQuery: AuthoredGroupQuery | undefined =
      authorId !== undefined ||
      groupId !== undefined ||
      at !== undefined ||
      anchored !== undefined
        ? {
            ...(anchored !== undefined ? { anchored } : {}),
            ...(at !== undefined ? { at } : {}),
            ...(authorId !== undefined ? { authorId } : {}),
            ...(groupId !== undefined ? { groupId } : {}),
          }
        : undefined;
    const next = ed.plugin(AuthoredPlugin).api.groups(resolvedQuery);
    if (!sameAuthoredGroups(lastRef.current, next)) {
      lastRef.current = next;
    }
    return lastRef.current;
  });
}

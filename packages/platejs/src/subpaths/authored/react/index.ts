import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  type AuthoredChangeGroup,
  type AuthoredGroupQuery,
  AuthoredPlugin,
  type AuthoredView,
} from '../../../authored';
import { DOMHostPort } from '../../../core/ports';
import { registerViewFactory } from '../../../core/service-registry';
import {
  type Editor,
  useEditor,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';
import { wrapReactHandle } from '../../react/plugin';
import { createEditorView as createAuthoredEditorView } from './view';

export type { AuthoredGroupQuery };

/** View state tracking the currently active authored change group ID. */
export type AuthoredReactViewState = Readonly<{
  activeId: string | null;
}>;

type AuthoredPointerEvent = {
  readonly button: number;
  readonly buttons: number;
  readonly currentTarget: Element;
  readonly nativeEvent?: Event;
  readonly target: EventTarget | null;
};

type AuthoredPointerContext = Readonly<{
  editor: Editor;
  event: AuthoredPointerEvent;
}>;

const TAP_ORDER_SYMBOL = Symbol.for('platejs.vnext.tapOrder');

interface TapOrderSharedState {
  readonly latePresses: WeakSet<Event>;
  readonly strayClicks: WeakSet<Event>;
  readonly unreleasedPresses: WeakMap<Event, { dragOrMenu: Event | null }>;
}

const getTapOrderState = (): TapOrderSharedState | undefined =>
  (globalThis as Record<symbol, TapOrderSharedState | undefined>)[
    TAP_ORDER_SYMBOL
  ];

const isHeldPress = (press: Event, buttons: number): boolean => {
  const shared = getTapOrderState();
  if (!shared) return (buttons & 1) !== 0;
  const state = shared.unreleasedPresses.get(press);
  return !!state && (!state.dragOrMenu || state.dragOrMenu.defaultPrevented);
};

const isLatePress = (event: Event): boolean =>
  Boolean(getTapOrderState()?.latePresses.has(event));

const isStrayClick = (event: Event): boolean =>
  Boolean(getTapOrderState()?.strayClicks.has(event));

const findAuthoredElement = (target: EventTarget | null): Element | null => {
  const element =
    target instanceof globalThis.Element
      ? target
      : target instanceof globalThis.Node
        ? target.parentElement
        : null;
  return element?.closest('[data-editor-authored-change]') ?? null;
};

const authoredGroupIdAt = (event: {
  readonly currentTarget: Element;
  readonly target: EventTarget | null;
}): string | null => {
  const element = findAuthoredElement(event.target);
  if (!element || !event.currentTarget.contains(element)) return null;
  return (
    element.getAttribute('data-editor-authored-groups')?.split(' ')[0] ||
    element.getAttribute('data-editor-authored-change')?.split(' ').at(-1) ||
    null
  );
};

function createAuthoredPointerHandlers({
  clear,
  keyAt,
  select,
}: Readonly<{
  clear: (editor: Editor) => void;
  keyAt: (event: AuthoredPointerEvent) => string | null;
  select: (context: AuthoredPointerContext) => void;
}>) {
  const dragStarts = new WeakMap<
    Element,
    { key: string | null; press: Event }
  >();
  const heldDragStart = (event: AuthoredPointerEvent) => {
    const start = dragStarts.get(event.currentTarget);
    return start && isHeldPress(start.press, event.buttons) ? start : null;
  };
  const leave = ({ editor, event }: AuthoredPointerContext) => {
    if (!heldDragStart(event)) return;
    dragStarts.delete(event.currentTarget);
    clear(editor);
  };

  return {
    click: (context: AuthoredPointerContext) => {
      const native =
        context.event.nativeEvent ?? (context.event as unknown as Event);
      if (isStrayClick(native)) return;
      dragStarts.delete(context.event.currentTarget);
      select(context);
    },
    mouseDownCapture: (context: AuthoredPointerContext) => {
      const { event } = context;
      if (
        event.button !== 0 ||
        !(event.target instanceof globalThis.Node) ||
        !event.currentTarget.contains(event.target)
      ) {
        return;
      }
      const native = event.nativeEvent ?? (event as unknown as Event);
      if (isLatePress(native)) {
        select(context);
      }
      dragStarts.set(event.currentTarget, {
        key: keyAt(event),
        press: native,
      });
    },
    mouseLeave: leave,
    mouseMove: (context: AuthoredPointerContext) => {
      const start = heldDragStart(context.event);
      if (start && keyAt(context.event) !== start.key) {
        leave(context);
      }
    },
  };
}

const authoredViewKey = (view: AuthoredView | null | undefined): string => {
  if (!view) return 'edit';
  if ('intent' in view && view.intent !== undefined) return view.intent;
  if ('preview' in view && view.preview !== undefined) {
    return `preview:${view.preview}`;
  }
  return 'edit';
};

const AUTHORED_VIEW_MOUNTS = new WeakMap<object, number>();

function AuthoredViewObserver({ children }: { readonly children?: ReactNode }) {
  const editor = useOptionalEditor();
  const view = useEditorSelector(
    (current) => {
      try {
        const plugin = current.plugin(AuthoredPlugin);
        return plugin.installed ? authoredViewKey(plugin.read.view()) : 'edit';
      } catch {
        return 'edit';
      }
    },
    { dependsOn: 'authored' }
  );
  const previousViewRef = useRef<{ editor: Editor; view: string } | null>(null);

  useEffect(() => {
    if (!editor) return undefined;
    const key = getStoreKey(editor);
    const nextCount = (AUTHORED_VIEW_MOUNTS.get(key) ?? 0) + 1;
    AUTHORED_VIEW_MOUNTS.set(key, nextCount);

    return () => {
      const remaining = (AUTHORED_VIEW_MOUNTS.get(key) ?? 1) - 1;
      if (remaining <= 0) {
        AUTHORED_VIEW_MOUNTS.delete(key);
        writeActiveAuthored(editor, null);
      } else {
        AUTHORED_VIEW_MOUNTS.set(key, remaining);
      }
    };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const previous = previousViewRef.current;
    previousViewRef.current = { editor, view };
    if (previous && previous.editor === editor && previous.view !== view) {
      writeActiveAuthored(editor, null);
    }
  }, [editor, view]);

  useEffect(() => {
    if (!editor) return undefined;
    const authored = editor.plugin(AuthoredPlugin);
    if (
      !authored.installed ||
      typeof authored.api?.subscribeChanges !== 'function'
    ) {
      return undefined;
    }

    return authored.api.subscribeChanges(
      (payload?: {
        readonly blocks?: readonly unknown[];
        readonly groups?: readonly string[];
        readonly removed?: readonly string[];
      }) => {
        const store = getActiveAuthoredStore(editor);
        const { activeId } = store;
        if (activeId) {
          const nextId = authored.api.groupOf(activeId)?.id ?? null;
          if (nextId !== activeId) {
            writeActiveAuthored(editor, null);
          }
        }
        if (payload?.blocks && payload.blocks.length > 0) {
          const domApi = editor.api?.dom as
            | { readonly redrawBlocks?: (blocks: readonly unknown[]) => void }
            | undefined;
          if (typeof domApi?.redrawBlocks === 'function') {
            domApi.redrawBlocks(payload.blocks);
          } else {
            const domPort = editor.getPort?.(DOMHostPort) as
              | { readonly redrawBlocks?: (blocks: readonly unknown[]) => void }
              | undefined;
            domPort?.redrawBlocks?.(payload.blocks);
          }
        }
        for (const listener of [...store.listeners]) {
          listener();
        }
      }
    );
  }, [editor]);

  return children;
}

/** React plugin for tracking and interacting with authored change groups. */
export const AuthoredReactPlugin = wrapReactHandle(AuthoredPlugin).extend({
  initialViewState: (): AuthoredReactViewState => {
    registerViewFactory(createAuthoredEditorView as any, 3);
    return { activeId: null };
  },
  on: createAuthoredPointerHandlers({
    clear: (editor) => {
      writeActiveAuthored(editor, null);
    },
    keyAt: authoredGroupIdAt,
    select: ({ editor, event }) => {
      writeActiveAuthored(editor, authoredGroupIdAt(event));
    },
  }),
  slots: { wrapRoot: AuthoredViewObserver },
});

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
    store = {
      activeId: null,
      listeners: new Set(),
    };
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
      ? editor.subscribe((commit) => {
          const nextStore = getActiveAuthoredStore(editor);
          if (nextStore !== currentStore) {
            currentStore.listeners.delete(listener);
            currentStore = nextStore;
            currentStore.listeners.add(listener);
            listener();
            return;
          }
          if (commit.docChanged && currentStore.activeId) {
            try {
              const authored = editor.plugin(AuthoredPlugin);
              if (authored.installed) {
                const nextId =
                  authored.api.groupOf(currentStore.activeId)?.id ?? null;
                if (nextId !== currentStore.activeId) {
                  writeActiveAuthored(editor, nextId);
                }
              }
            } catch {
              // Ignore plugin lookup errors during teardown.
            }
          }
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
  try {
    const plugin = editor.plugin(AuthoredReactPlugin);
    if (plugin.installed && plugin.viewStore?.get?.('activeId') !== next) {
      plugin.viewStore?.set?.({ activeId: next });
    }
  } catch {
    // Ignore viewStore sync when AuthoredReactPlugin is not installed.
  }
  if (store.activeId === next) return;
  store.activeId = next;
  for (const listener of [...store.listeners]) {
    listener();
  }
}

/** Reads and updates the active authored change group ID in the current editor. */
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

/** Subscribes to authored change groups matching an optional query in the current editor. */
export function useAuthoredGroups(
  query?: AuthoredGroupQuery
): readonly AuthoredChangeGroup[] {
  const authorId = query?.authorId;
  const groupId = query?.groupId;
  const at = query?.at;
  const anchored = query?.anchored;
  const lastRef = useRef<readonly AuthoredChangeGroup[]>([]);

  return useEditorSelector(
    (ed) => {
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
    },
    { dependsOn: ['document', 'authored', 'replace'] }
  );
}

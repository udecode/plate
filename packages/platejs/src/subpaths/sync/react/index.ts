import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  capabilityFacet,
  decorationFacet,
  definePlugin,
  type Editor,
  lifecycleFacet,
  type PluginHandle,
  provide,
  slotFacet,
} from '../../../core';
import {
  bindGeometryDOMObservers,
  cancelOwnerWindowRaf,
  getOwnerWindow,
  scheduleOwnerWindowRaf,
} from '../../../dom/geometry';
import { runtimeDecoratorOps } from '../../../dom/mount-decorators';
import {
  type EditableSiblingProps,
  useOptionalEditor,
} from '../../../react/primitives';
import {
  SYNC_INTERNAL_PORT,
  type SyncApi,
  type SyncKeptItem,
  SyncPlugin,
  type SyncPluginOptions,
  type SyncRemoteCursor,
  type SyncRemotePointer,
  type SyncRemoteRecordSelection,
  type SyncRemoteReservation,
  type SyncRemoteViewport,
  type SyncStatus,
} from '../../../sync';
import {
  DEFAULT_SYNC_STATUS,
  EMPTY_STRING_IDS,
  EMPTY_SYNC_KEPT,
} from '../../../sync/sync-hub-presence.internal';
import {
  createEditorSyncEntry,
  createSyncReactOptionsCapability,
  getOrCreateSyncApi,
  getOrCreateSyncHub,
  resolveRootEditor,
} from '../../../sync/sync-hub.internal';
import {
  createRemoteCursorDecorate,
  renderMappedSlot,
  type SyncReactMapper,
} from './remote-cursor-decorate.internal';
import {
  measureRemoteCursorGeometry,
  type SyncRangeGeometry,
  syncRangeGeometryEqual,
} from './remote-cursor-geometry.internal';

export type {
  SyncReactDecorationContext,
  SyncReactMapContext,
  SyncReactMappedConfig,
  SyncReactSlotContext,
} from './remote-cursor-decorate.internal';
export type {
  SyncRangeGeometry,
  SyncRangeRects,
  SyncViewportRect,
} from './remote-cursor-geometry.internal';

/** Options specifying the editable ref and editor for remote cursor measurement. */
export interface UseSyncRemoteCursorGeometryOptions {
  readonly editableRef: RefObject<HTMLElement | null>;
  readonly editor?: Editor | null;
}

/** Options selecting the editor and surface for remote pointer subscriptions. */
export interface UseSyncRemotePointerOptions {
  readonly editor?: Editor | null;
  readonly surface?: string;
}

/** Options selecting the editor and surface for remote viewport subscriptions. */
export interface UseSyncRemoteViewportOptions {
  readonly editor?: Editor | null;
  readonly surface?: string;
}

/** Collaborative sync React plugin handle with `.create()` and `.map()` helpers. */
export interface SyncReactPluginHandle extends PluginHandle<SyncPluginOptions> {
  readonly __configured: true;
  readonly create: (
    options?: SyncPluginOptions
  ) => PluginHandle<SyncPluginOptions> & { readonly key: string };
  readonly handle: PluginHandle<SyncPluginOptions>;
  readonly key: string;
  readonly map: (mapper: SyncReactMapper) => SyncReactPluginHandle;
  readonly options: Readonly<Record<string, never>>;
}

function createSyncReactPlugin(
  mappers: readonly SyncReactMapper[] = []
): SyncReactPluginHandle {
  const base = definePlugin<SyncPluginOptions>({
    build: ({ options }) => [
      ...(Object.keys(options).length ? [SyncPlugin.configure(options)] : []),
      provide(lifecycleFacet, {
        key: 'sync_react',
        mount: ({ editor }) => {
          const rootEditor = resolveRootEditor(editor);
          if (!rootEditor) return undefined;
          const hub = getOrCreateSyncHub(rootEditor);
          hub.activationGen += 1;
          const gen = hub.activationGen;
          const prev = hub.current;
          if (prev && !prev.isDisposed()) {
            prev.dispose();
          }
          const entry = createEditorSyncEntry(
            rootEditor,
            hub,
            SYNC_INTERNAL_PORT,
            options
          );
          hub.current = entry;
          let cleaned = false;
          return () => {
            if (cleaned) return;
            cleaned = true;
            entry.dispose();
            if (hub.activationGen === gen && hub.current) {
              hub.current.dispose();
              hub.current = null;
            }
          };
        },
      }),
      provide(
        capabilityFacet,
        createSyncReactOptionsCapability(SYNC_INTERNAL_PORT, options)
      ),
      provide(decorationFacet, {
        decorate: createRemoteCursorDecorate(mappers),
        pluginKey: 'sync',
      }),
      provide(slotFacet, {
        component: (slotProps: EditableSiblingProps) =>
          renderMappedSlot(mappers, 'afterEditable', slotProps),
        name: 'afterEditable',
        pluginKey: 'sync',
      }),
      provide(slotFacet, {
        component: (slotProps: EditableSiblingProps) =>
          renderMappedSlot(mappers, 'beforeEditable', slotProps),
        name: 'beforeEditable',
        pluginKey: 'sync',
      }),
      provide(slotFacet, {
        component: runtimeDecoratorOps,
        name: 'runtimeDecorators',
        pluginKey: 'sync',
      }),
    ],
    key: 'sync_react',
    options: {
      actor: undefined,
      actorId: undefined,
      cipher: undefined,
      correct: undefined,
      delegatedActors: undefined,
      dualBucket: undefined,
      initial: undefined,
      initialState: undefined,
      locks: undefined,
      maxBufferedEnvelopes: undefined,
      maxLogSize: undefined,
      readOnly: undefined,
      room: undefined,
      storage: undefined,
      token: undefined,
      transport: undefined,
    },
    requires: [SyncPlugin],
  });

  const attachSyncHelpers = (
    handle: object,
    extra: Record<string, unknown>
  ) => {
    const out = [handle] as any;
    const descs = Object.getOwnPropertyDescriptors(handle);
    for (const k of Object.keys(descs)) {
      if (k === 'length' || k in extra || /^\d+$/.test(k)) continue;
      Object.defineProperty(out, k, descs[k]);
    }
    for (const [k, v] of Object.entries(extra)) {
      Object.defineProperty(out, k, {
        configurable: true,
        enumerable: true,
        value: v,
      });
    }
    return Object.freeze(out);
  };

  return attachSyncHelpers(base, {
    __configured: true as const,
    create: (options?: SyncPluginOptions) =>
      attachSyncHelpers(base.configure(options ?? {}), {
        key: base.key,
      }),
    handle: base,
    key: base.key,
    map: (mapper: SyncReactMapper) =>
      createSyncReactPlugin([...mappers, mapper]),
    options: Object.freeze({}),
  });
}

/** React plugin integrating collaborative sync cursors, presence, and slots. */
export const SyncReactPlugin = createSyncReactPlugin();

/** Decoration source definition that projects remote peer selections onto the editor. */
export const remoteCursorDecoration = Object.freeze({
  decorate: createRemoteCursorDecorate(),
  id: 'remote-cursor',
});

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const getEmptyStringIds = (): readonly string[] => EMPTY_STRING_IDS;

function useStableStringList(
  subscribe: (onChange: () => void) => () => void,
  readList: () => readonly string[]
): readonly string[] {
  const cacheRef = useRef<readonly string[]>(EMPTY_STRING_IDS);
  const getSnapshot = useCallback(() => {
    const next = readList();
    if (next.length === 0) {
      cacheRef.current = EMPTY_STRING_IDS;
      return EMPTY_STRING_IDS;
    }
    if (arraysEqual(cacheRef.current, next)) {
      return cacheRef.current;
    }
    const frozen = Object.freeze([...next]);
    cacheRef.current = frozen;
    return frozen;
  }, [readList]);
  return useSyncExternalStore(subscribe, getSnapshot, getEmptyStringIds);
}

const emptySubscribe = (_listener: () => void) => () => {};
const getDefaultStatus = (): SyncStatus => DEFAULT_SYNC_STATUS;
const getEmptyKept = (): readonly SyncKeptItem[] => EMPTY_SYNC_KEPT;
const getNull = () => null;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function useSyncSubscribe(
  api: SyncApi | null,
  channel: 'cursors' | 'kept' | 'pointers' | 'status' | 'viewports',
  surface?: string
) {
  return useCallback(
    (onChange: () => void) => {
      if (!api) return emptySubscribe(onChange);
      if (channel === 'kept') return api.subscribeKept(onChange);
      if (channel === 'status') return api.subscribeStatus(onChange);
      if (channel === 'pointers') {
        return api.subscribeRemotePointers(onChange, surface);
      }
      if (channel === 'viewports') {
        return api.subscribeRemoteViewports(onChange, surface);
      }
      return api.subscribeRemoteCursors(onChange);
    },
    [api, channel, surface]
  );
}

/** Returns the collaborative sync API bound to the given or current editor. */
export function useSyncApi(editor?: Editor | null): SyncApi | null {
  const ctxEditor = useOptionalEditor();
  const resolved = editor === undefined ? ctxEditor : editor;
  return getOrCreateSyncApi(resolved, SYNC_INTERNAL_PORT);
}

/** Subscribes to the list of locally kept or conflicted sync items. */
export function useSyncKept(editor?: Editor | null): readonly SyncKeptItem[] {
  const api = useSyncApi(editor);
  return useSyncExternalStore(
    useSyncSubscribe(api, 'kept'),
    useCallback(() => (api ? api.kept() : EMPTY_SYNC_KEPT), [api]),
    getEmptyKept
  );
}

/** Subscribes to the connection status and unsent change count for collaborative sync. */
export function useSyncStatus(editor?: Editor | null): SyncStatus {
  const api = useSyncApi(editor);
  const status = useSyncExternalStore(
    useSyncSubscribe(api, 'status'),
    useCallback(() => (api ? api.status() : DEFAULT_SYNC_STATUS), [api]),
    getDefaultStatus
  );
  const hasUnsent = status.unsent > 0;
  useEffect(() => {
    if (!hasUnsent || typeof window === 'undefined') return undefined;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      // native-override: beforeunload requires preventDefault to trigger the browser's unsaved-changes prompt while unsent local edits remain buffered
      event.preventDefault();
      (event as { returnValue: string }).returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasUnsent]);
  return status;
}

/** Subscribes to the peer IDs of all remote cursors in the editor. */
export function useSyncRemoteCursorIds(
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  return useStableStringList(
    useSyncSubscribe(api, 'cursors'),
    useCallback(
      () => (api ? api.remoteCursors().map((c) => c.peer) : EMPTY_STRING_IDS),
      [api]
    )
  );
}

/** Subscribes to the remote cursor state for a specific peer ID. */
export function useSyncRemoteCursor(
  peer: string,
  editor?: Editor | null
): SyncRemoteCursor | null {
  const api = useSyncApi(editor);
  return useSyncExternalStore(
    useSyncSubscribe(api, 'cursors'),
    useCallback(() => (api ? api.remoteCursor(peer) : null), [api, peer]),
    getNull
  );
}

/** Measures viewport selection and caret geometry for a remote peer's cursor. */
export function useSyncRemoteCursorGeometry(
  peer: string,
  options: UseSyncRemoteCursorGeometryOptions
): SyncRangeGeometry | null {
  const ctxEditor = useOptionalEditor();
  const editor = options.editor === undefined ? ctxEditor : options.editor;
  const { editableRef } = options;
  const cursor = useSyncRemoteCursor(peer, editor);
  const cursorRef = useRef<SyncRemoteCursor | null>(cursor);
  const measureRef = useRef<(() => void) | null>(null);

  const [geometry, setGeometry] = useState<SyncRangeGeometry | null>(null);

  useIsomorphicLayoutEffect(() => {
    cursorRef.current = cursor;
  }, [cursor]);

  useIsomorphicLayoutEffect(() => {
    let disposed = false;
    let scheduledWin: Window | null = null;
    let observedEl: HTMLElement | null = null;
    let stopDomObservers: (() => void) | null = null;

    const syncObservers = (onChange: () => void) => {
      const nextEl = editableRef.current;
      if (nextEl === observedEl) return;
      stopDomObservers?.();
      stopDomObservers = null;
      observedEl = nextEl;
      if (nextEl) {
        stopDomObservers = bindGeometryDOMObservers({
          editable: nextEl,
          onChange,
        });
      }
    };

    const measure = () => {
      if (disposed) return;
      syncObservers(scheduleMeasure);
      const next = measureRemoteCursorGeometry(
        editableRef.current,
        cursorRef.current,
        editor
      );
      setGeometry((prev) => (syncRangeGeometryEqual(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      const win = getOwnerWindow(editableRef.current ?? observedEl);
      scheduledWin = win;
      scheduleOwnerWindowRaf(win, measure);
    };

    measureRef.current = measure;
    measure();
    if (!observedEl) {
      scheduleMeasure();
    }

    const cleanupBase = () => {
      disposed = true;
      measureRef.current = null;
      if (scheduledWin) cancelOwnerWindowRaf(scheduledWin, measure);
      stopDomObservers?.();
    };

    if (!editor || typeof editor.subscribe !== 'function') {
      return cleanupBase;
    }

    const unsubEditor = editor.subscribe(() => {
      measure();
      scheduleMeasure();
    });

    return () => {
      cleanupBase();
      unsubEditor();
    };
  }, [editableRef, editor]);

  useIsomorphicLayoutEffect(() => {
    measureRef.current?.();
  }, [cursor, editableRef, editor]);

  return cursor && cursor.selection ? geometry : null;
}

/** Subscribes to the peer IDs of active remote pointers on a surface. */
export function useSyncRemotePointerIds(
  options?: UseSyncRemotePointerOptions
): readonly string[] {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  return useStableStringList(
    useSyncSubscribe(api, 'pointers', surface),
    useCallback(
      () =>
        api ? api.remotePointers(surface).map((p) => p.peer) : EMPTY_STRING_IDS,
      [api, surface]
    )
  );
}

/** Subscribes to the remote pointer coordinates for a specific peer. */
export function useSyncRemotePointer(
  peer: string,
  options?: UseSyncRemotePointerOptions
): SyncRemotePointer | null {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  return useSyncExternalStore(
    useSyncSubscribe(api, 'pointers', surface),
    useCallback(
      () => (api ? api.remotePointer(peer, surface) : null),
      [api, peer, surface]
    ),
    getNull
  );
}

/** Subscribes to the peer IDs publishing remote viewports on a surface. */
export function useSyncRemoteViewportIds(
  options?: UseSyncRemoteViewportOptions
): readonly string[] {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  return useStableStringList(
    useSyncSubscribe(api, 'viewports', surface),
    useCallback(
      () =>
        api
          ? api.remoteViewports(surface).map((v) => v.peer)
          : EMPTY_STRING_IDS,
      [api, surface]
    )
  );
}

/** Subscribes to the remote viewport rectangle for a specific peer. */
export function useSyncRemoteViewport(
  peer: string,
  options?: UseSyncRemoteViewportOptions
): SyncRemoteViewport | null {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  return useSyncExternalStore(
    useSyncSubscribe(api, 'viewports', surface),
    useCallback(
      () => (api ? api.remoteViewport(peer, surface) : null),
      [api, peer, surface]
    ),
    getNull
  );
}

/** Subscribes to the peer IDs currently following a target peer. */
export function useSyncRemoteFollowerIds(
  targetPeer?: string,
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  return useStableStringList(
    useSyncSubscribe(api, 'cursors'),
    useCallback(
      () => (api ? api.remoteFollowerIds(targetPeer) : EMPTY_STRING_IDS),
      [api, targetPeer]
    )
  );
}

/** Subscribes to the peer IDs currently broadcasting a viewport spotlight. */
export function useSyncRemoteSpotlightIds(
  options?: UseSyncRemoteViewportOptions
): readonly string[] {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  return useStableStringList(
    useSyncSubscribe(api, 'viewports', surface),
    useCallback(
      () => (api ? api.remoteSpotlightIds(surface) : EMPTY_STRING_IDS),
      [api, surface]
    )
  );
}

/** Subscribes to the peer IDs holding active editing reservations. */
export function useSyncRemoteReservationIds(
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  return useStableStringList(
    useSyncSubscribe(api, 'cursors'),
    useCallback(
      () =>
        api ? api.remoteReservations().map((r) => r.peer) : EMPTY_STRING_IDS,
      [api]
    )
  );
}

/** Subscribes to the active editing reservation held by a specific peer. */
export function useSyncRemoteReservation(
  peer: string,
  editor?: Editor | null
): SyncRemoteReservation | null {
  const api = useSyncApi(editor);
  return useSyncExternalStore(
    useSyncSubscribe(api, 'cursors'),
    useCallback(() => (api ? api.remoteReservation(peer) : null), [api, peer]),
    getNull
  );
}

/** Subscribes to the peer IDs holding remote record selections. */
export function useSyncRemoteRecordSelectionIds(
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  return useStableStringList(
    useSyncSubscribe(api, 'cursors'),
    useCallback(
      () =>
        api
          ? api.remoteRecordSelections().map((r) => r.peer)
          : EMPTY_STRING_IDS,
      [api]
    )
  );
}

/** Subscribes to the remote record selection state for a specific peer. */
export function useSyncRemoteRecordSelection(
  peer: string,
  editor?: Editor | null
): SyncRemoteRecordSelection | null {
  const api = useSyncApi(editor);
  return useSyncExternalStore(
    useSyncSubscribe(api, 'cursors'),
    useCallback(
      () => (api ? api.remoteRecordSelection(peer) : null),
      [api, peer]
    ),
    getNull
  );
}

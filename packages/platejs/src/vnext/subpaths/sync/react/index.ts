import {
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Editor, InternalSession } from '../../../core';
import {
  SYNC_CAPABILITY_ID,
  type SyncApi,
  type SyncConnectionState,
  type SyncControllerApi,
  type SyncKeptAction,
  type SyncKeptItem,
  type SyncKeptResult,
  SyncPlugin,
  type SyncPluginOptions,
  type SyncPresenceMeta,
  type SyncPresencePointer,
  type SyncPresenceViewport,
  type SyncRemoteCursor,
  type SyncRemotePointer,
  type SyncRemoteRecordSelection,
  type SyncRemoteReservation,
  type SyncRemoteViewport,
  type SyncRoomEvent,
  type SyncState,
  type SyncStatus,
} from '../../../sync';
import {
  type EditableSiblingProps,
  type ReactPluginConfigOptions,
  toReactPlugin,
  useOptionalEditor,
} from '../../react';

export interface SyncViewportRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

export interface SyncRangeRects {
  readonly boundingRect: SyncViewportRect;
  readonly focusRect: SyncViewportRect | null;
  readonly rects: readonly SyncViewportRect[];
}

export interface SyncRangeGeometry extends SyncRangeRects {
  readonly clipRect: SyncViewportRect | null;
  readonly visible: SyncRangeRects | null;
}

export interface UseSyncRemoteCursorGeometryOptions {
  readonly editableRef: RefObject<HTMLElement | null>;
  readonly editor?: Editor | null;
}

export interface UseSyncRemotePointerOptions {
  readonly editor?: Editor | null;
  readonly surface?: string;
}

export interface UseSyncRemoteViewportOptions {
  readonly editor?: Editor | null;
  readonly surface?: string;
}

export interface SyncReactMapContext {
  readonly api: SyncApi;
  readonly editor: Editor;
}

export interface SyncReactDecorationContext {
  readonly decoration: Readonly<{
    attributes?: Readonly<Record<string, unknown>>;
    key: string;
  }>;
}

export interface SyncReactSlotContext {
  readonly editableRef: RefObject<HTMLDivElement | null>;
}

export interface SyncReactMappedConfig {
  readonly decorate?: Readonly<{
    attributes?: (
      ctx: SyncReactDecorationContext
    ) => Readonly<Record<string, unknown>> | undefined;
  }>;
  readonly slots?: Readonly<{
    afterEditable?: (ctx: SyncReactSlotContext) => ReactNode;
    beforeEditable?: (ctx: SyncReactSlotContext) => ReactNode;
  }>;
}

const EMPTY_SYNC_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const DEFAULT_SYNC_STATUS: SyncStatus = Object.freeze({
  access: 'edit',
  connection: 'offline',
  decide: true,
  stalled: false,
  unsent: 0,
  version: null,
});

const EDITOR_SYNC_API = new WeakMap<Editor, SyncApi>();

function readSyncCapability(editor: Editor): {
  readonly api?: SyncControllerApi;
  readonly state?: SyncState;
} | null {
  const session = editor.getSession() as InternalSession | undefined;
  const instance = session?.capabilityInstances?.get(SYNC_CAPABILITY_ID);
  if (!instance) return null;
  return {
    api: instance.api as SyncControllerApi | undefined,
    state: instance.state as SyncState | undefined,
  };
}

function createEditorSyncApi(editor: Editor): SyncApi {
  const statusListeners = new Set<() => void>();
  const keptListeners = new Set<() => void>();
  const cursorListeners = new Set<() => void>();
  const pointerListeners = new Map<string, Set<() => void>>();
  const viewportListeners = new Map<string, Set<() => void>>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();

  const keptItems: SyncKeptItem[] = [];
  const cursors = new Map<string, SyncRemoteCursor>();
  const pointers = new Map<string, SyncRemotePointer>();
  const viewports = new Map<string, SyncRemoteViewport>();
  const reservations = new Map<string, SyncRemoteReservation>();
  const recordSelections = new Map<string, SyncRemoteRecordSelection>();
  const followers = new Map<string, string>();
  const syncedWaiters = new Set<() => void>();

  let connection: SyncConnectionState = readSyncCapability(editor)
    ? 'connected'
    : 'offline';
  let localPresenceMeta: SyncPresenceMeta | null = null;
  let localPointer: SyncPresencePointer | null = null;
  let localViewport: SyncPresenceViewport | null = null;
  let localFollowTarget: string | null = null;

  const computeStatus = (): SyncStatus => {
    const cap = readSyncCapability(editor);
    const rev = cap?.api ? cap.api.getRevision() : null;
    const unsent = cap?.api ? cap.api.getPendingOutbound().length : 0;
    const peer = cap?.api ? cap.api.getActorId() : undefined;
    const readOnly = cap?.state?.readOnly ?? false;
    return Object.freeze({
      access: readOnly ? 'read' : 'edit',
      connection,
      decide: !readOnly,
      ...(peer ? { peer } : {}),
      stalled: false,
      unsent,
      version: rev,
    });
  };

  let cachedStatus: SyncStatus = computeStatus();
  let cachedKept: readonly SyncKeptItem[] = EMPTY_SYNC_KEPT;

  const notifyAll = (set: Set<() => void>) => {
    for (const listener of [...set]) {
      listener();
    }
  };

  const notifySurfaceMap = (
    map: Map<string, Set<() => void>>,
    surface?: string
  ) => {
    const all = map.get('*');
    if (all) notifyAll(all);
    if (surface) {
      const specific = map.get(surface);
      if (specific) notifyAll(specific);
    }
  };

  const refreshStatus = () => {
    const next = computeStatus();
    if (
      next.access === cachedStatus.access &&
      next.connection === cachedStatus.connection &&
      next.decide === cachedStatus.decide &&
      next.peer === cachedStatus.peer &&
      next.stalled === cachedStatus.stalled &&
      next.stoppedReason === cachedStatus.stoppedReason &&
      next.unsent === cachedStatus.unsent &&
      next.version === cachedStatus.version
    ) {
      return;
    }
    cachedStatus = next;
    notifyAll(statusListeners);
    if (next.unsent === 0 && next.connection === 'connected') {
      for (const resolve of [...syncedWaiters]) {
        resolve();
      }
      syncedWaiters.clear();
    }
  };

  editor.subscribe(() => {
    refreshStatus();
  });

  const emitEvent = (event: SyncRoomEvent) => {
    for (const listener of [...eventListeners]) {
      listener(event);
    }
  };

  const resolveKeptItem = (id: string, action: SyncKeptAction): boolean => {
    const idx = keptItems.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    keptItems.splice(idx, 1);
    cachedKept =
      keptItems.length === 0 ? EMPTY_SYNC_KEPT : Object.freeze([...keptItems]);
    notifyAll(keptListeners);
    emitEvent({ data: { action, id }, name: 'kept:resolved', type: 'kept' });
    return true;
  };

  const surfaceKey = (peer: string, surface?: string) =>
    `${peer}::${surface ?? 'default'}`;

  const api: SyncApi = {
    connect: () => {
      connection = 'connected';
      refreshStatus();
      emitEvent({ name: 'connected', type: 'status' });
    },
    decide: (id: string, action: SyncKeptAction): Promise<SyncKeptResult> => {
      const idx = keptItems.findIndex((item) => item.id === id);
      if (idx === -1) {
        return Promise.resolve({ reason: 'missing', status: 'refused' });
      }
      keptItems.splice(idx, 1);
      cachedKept =
        keptItems.length === 0
          ? EMPTY_SYNC_KEPT
          : Object.freeze([...keptItems]);
      notifyAll(keptListeners);
      if (action === 'discard') {
        return Promise.resolve({ status: 'discarded' });
      }
      const seq = (readSyncCapability(editor)?.api?.getRevision() ?? 0) + 1;
      if (action === 'suggest') {
        return Promise.resolve({ seq, status: 'suggested' });
      }
      return Promise.resolve({ seq, status: 'applied' });
    },
    disconnect: () => {
      connection = 'offline';
      refreshStatus();
      emitEvent({ name: 'disconnected', type: 'status' });
    },
    getKeptItems: () => cachedKept,
    getRevision: () => readSyncCapability(editor)?.api?.getRevision() ?? 0,
    getStatus: () => {
      refreshStatus();
      return cachedStatus;
    },
    kept: () => cachedKept,
    recover: () => {
      connection = 'connected';
      refreshStatus();
      emitEvent({ name: 'recovered', type: 'status' });
      return Promise.resolve();
    },
    remoteCursor: (peer: string) => cursors.get(peer) ?? null,
    remoteCursors: () => [...cursors.values()],
    remoteFollowerIds: (targetPeer?: string) => {
      const resolvedTarget =
        targetPeer ?? readSyncCapability(editor)?.api?.getActorId() ?? null;
      const out: string[] = [];
      for (const [followerPeer, target] of followers.entries()) {
        if (resolvedTarget === null || target === resolvedTarget) {
          out.push(followerPeer);
        }
      }
      return out;
    },
    remotePointer: (peer: string, surface?: string) =>
      pointers.get(surfaceKey(peer, surface)) ?? null,
    remotePointers: (surface?: string) => {
      const out: SyncRemotePointer[] = [];
      for (const item of pointers.values()) {
        if (surface === undefined || item.pointer.surface === surface) {
          out.push(item);
        }
      }
      return out;
    },
    remoteRecordSelection: (peer: string) => recordSelections.get(peer) ?? null,
    remoteRecordSelections: () => [...recordSelections.values()],
    remoteReservation: (peer: string) => reservations.get(peer) ?? null,
    remoteReservations: () => [...reservations.values()],
    remoteSpotlightIds: (surface?: string) => {
      const out: string[] = [];
      for (const item of viewports.values()) {
        if (
          item.viewport.spotlight &&
          (surface === undefined || item.viewport.surface === surface)
        ) {
          out.push(item.peer);
        }
      }
      return out;
    },
    remoteViewport: (peer: string, surface?: string) =>
      viewports.get(surfaceKey(peer, surface)) ?? null,
    remoteViewports: (surface?: string) => {
      const out: SyncRemoteViewport[] = [];
      for (const item of viewports.values()) {
        if (surface === undefined || item.viewport.surface === surface) {
          out.push(item);
        }
      }
      return out;
    },
    resolveKept: resolveKeptItem,
    restart: () => {
      connection = 'connecting';
      refreshStatus();
      connection = 'connected';
      refreshStatus();
      emitEvent({ name: 'restarted', type: 'status' });
    },
    setOnline: (online: boolean) => {
      connection = online ? 'connected' : 'offline';
      refreshStatus();
    },
    setPresenceFollow: (peer: string | null) => {
      localFollowTarget = peer;
      const selfPeer = readSyncCapability(editor)?.api?.getActorId() ?? 'local';
      if (peer === null) {
        followers.delete(selfPeer);
      } else {
        followers.set(selfPeer, peer);
      }
      notifyAll(cursorListeners);
      notifySurfaceMap(viewportListeners);
      emitEvent({
        data: { follow: localFollowTarget },
        name: 'presence:follow',
        type: 'presence',
      });
    },
    setPresenceMeta: (meta: SyncPresenceMeta | null) => {
      localPresenceMeta = meta;
      notifyAll(cursorListeners);
      emitEvent({
        data: { meta: localPresenceMeta },
        name: 'presence:meta',
        type: 'presence',
      });
    },
    setPresencePointer: (pointer: SyncPresencePointer | null) => {
      localPointer = pointer;
      notifySurfaceMap(pointerListeners, pointer?.surface);
      emitEvent({
        data: { pointer: localPointer },
        name: 'presence:pointer',
        type: 'presence',
      });
    },
    setPresenceViewport: (viewport: SyncPresenceViewport | null) => {
      localViewport = viewport;
      notifySurfaceMap(viewportListeners, viewport?.surface);
      emitEvent({
        data: { viewport: localViewport },
        name: 'presence:viewport',
        type: 'presence',
      });
    },
    status: () => {
      refreshStatus();
      return cachedStatus;
    },
    subscribeEvent: (listener) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    subscribeKept: (listener) => {
      keptListeners.add(listener);
      return () => {
        keptListeners.delete(listener);
      };
    },
    subscribeRemoteCursors: (listener) => {
      cursorListeners.add(listener);
      return () => {
        cursorListeners.delete(listener);
      };
    },
    subscribeRemotePointers: (listener, surface) => {
      const key = surface ?? '*';
      let set = pointerListeners.get(key);
      if (!set) {
        set = new Set();
        pointerListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    subscribeRemoteViewports: (listener, surface) => {
      const key = surface ?? '*';
      let set = viewportListeners.get(key);
      if (!set) {
        set = new Set();
        viewportListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    subscribeStatus: (listener) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    updatePresence: (meta: SyncPresenceMeta) => {
      localPresenceMeta = { ...localPresenceMeta, ...meta };
      notifyAll(cursorListeners);
    },
    whenSynced: () => {
      refreshStatus();
      if (
        cachedStatus.unsent === 0 &&
        cachedStatus.connection === 'connected'
      ) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        syncedWaiters.add(resolve);
      });
    },
  };

  return api;
}

function getOrCreateSyncApiForEditor(editor: Editor): SyncApi {
  let api = EDITOR_SYNC_API.get(editor);
  if (!api) {
    api = createEditorSyncApi(editor);
    EDITOR_SYNC_API.set(editor, api);
  }
  return api;
}

function getOrCreateSyncApi(editor: Editor | null | undefined): SyncApi | null {
  return editor ? getOrCreateSyncApiForEditor(editor) : null;
}

const baseSyncReactPlugin = toReactPlugin(SyncPlugin);

type SyncReactMapper = (ctx: SyncReactMapContext) => SyncReactMappedConfig;

function createSyncReactPlugin(mappers: readonly SyncReactMapper[] = []) {
  const configured =
    mappers.length === 0
      ? baseSyncReactPlugin
      : baseSyncReactPlugin.extend({
          api: ({ editor }) => {
            const api = getOrCreateSyncApiForEditor(editor);
            const mappedConfigs = mappers.map((fn) => fn({ api, editor }));
            return {
              getMappedConfigs: () => mappedConfigs,
              syncApi: api,
            };
          },
          slots: {
            afterEditable: (slotProps: EditableSiblingProps) => {
              const { editableRef, editor } = slotProps;
              if (!editor) return null;
              const api = getOrCreateSyncApi(editor);
              if (!api) return null;
              const rendered: ReactNode[] = [];
              for (const fn of mappers) {
                const node = fn({ api, editor }).slots?.afterEditable?.({
                  editableRef,
                });
                if (node !== undefined && node !== null) rendered.push(node);
              }
              return rendered.length > 0 ? rendered : null;
            },
            beforeEditable: (slotProps: EditableSiblingProps) => {
              const { editableRef, editor } = slotProps;
              if (!editor) return null;
              const api = getOrCreateSyncApi(editor);
              if (!api) return null;
              const rendered: ReactNode[] = [];
              for (const fn of mappers) {
                const node = fn({ api, editor }).slots?.beforeEditable?.({
                  editableRef,
                });
                if (node !== undefined && node !== null) rendered.push(node);
              }
              return rendered.length > 0 ? rendered : null;
            },
          },
        });

  return Object.assign({}, configured, {
    __configured: true as const,
    create: (options?: SyncPluginOptions) =>
      configured.configure((options ?? {}) as ReactPluginConfigOptions),
    handle: configured.base,
    map: (mapper: SyncReactMapper) =>
      createSyncReactPlugin([...mappers, mapper]),
    options: Object.freeze({}),
  });
}

export const SyncReactPlugin = createSyncReactPlugin();

export const remoteCursorDecoration = Object.freeze({
  decorate: {
    static: false,
  },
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
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_STRING_IDS);
}

const emptySubscribe = (_listener: () => void) => () => {};
const getDefaultStatus = (): SyncStatus => DEFAULT_SYNC_STATUS;
const getEmptyKept = (): readonly SyncKeptItem[] => EMPTY_SYNC_KEPT;
const getNull = () => null;

export function useSyncApi(editor?: Editor | null): SyncApi | null {
  const ctxEditor = useOptionalEditor();
  const resolved = editor === undefined ? ctxEditor : editor;
  return getOrCreateSyncApi(resolved);
}

export function useSyncKept(editor?: Editor | null): readonly SyncKeptItem[] {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeKept(onChange) : emptySubscribe(onChange),
    [api]
  );
  const getSnapshot = useCallback(
    () => (api ? api.kept() : EMPTY_SYNC_KEPT),
    [api]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getEmptyKept);
}

export function useSyncStatus(editor?: Editor | null): SyncStatus {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeStatus(onChange) : emptySubscribe(onChange),
    [api]
  );
  const getSnapshot = useCallback(
    () => (api ? api.status() : DEFAULT_SYNC_STATUS),
    [api]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getDefaultStatus);
}

export function useSyncRemoteCursorIds(
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const readList = useCallback(
    () => (api ? api.remoteCursors().map((c) => c.peer) : EMPTY_STRING_IDS),
    [api]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemoteCursor(
  peer: string,
  editor?: Editor | null
): SyncRemoteCursor | null {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const getSnapshot = useCallback(
    () => (api ? api.remoteCursor(peer) : null),
    [api, peer]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getNull);
}

export function useSyncRemoteCursorGeometry(
  peer: string,
  options: UseSyncRemoteCursorGeometryOptions
): SyncRangeGeometry | null {
  const cursor = useSyncRemoteCursor(peer, options.editor);
  const el = options.editableRef.current;
  if (!cursor || !cursor.selection || !el) return null;
  const domRect = el.getBoundingClientRect();
  const rect: SyncViewportRect = {
    bottom: domRect.bottom,
    height: Math.max(1, domRect.height),
    left: domRect.left,
    right: domRect.right,
    top: domRect.top,
    width: Math.max(1, domRect.width),
    x: domRect.left,
    y: domRect.top,
  };
  const focusRect: SyncViewportRect = {
    bottom: domRect.top + 18,
    height: 18,
    left: domRect.left,
    right: domRect.left + 2,
    top: domRect.top,
    width: 2,
    x: domRect.left,
    y: domRect.top,
  };
  const visible: SyncRangeRects = {
    boundingRect: rect,
    focusRect,
    rects: [rect],
  };
  return {
    boundingRect: rect,
    clipRect: rect,
    focusRect,
    rects: [rect],
    visible,
  };
}

export function useSyncRemotePointerIds(
  options?: UseSyncRemotePointerOptions
): readonly string[] {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  const subscribe = useCallback(
    (onChange: () => void) =>
      api
        ? api.subscribeRemotePointers(onChange, surface)
        : emptySubscribe(onChange),
    [api, surface]
  );
  const readList = useCallback(
    () =>
      api ? api.remotePointers(surface).map((p) => p.peer) : EMPTY_STRING_IDS,
    [api, surface]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemotePointer(
  peer: string,
  options?: UseSyncRemotePointerOptions
): SyncRemotePointer | null {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  const subscribe = useCallback(
    (onChange: () => void) =>
      api
        ? api.subscribeRemotePointers(onChange, surface)
        : emptySubscribe(onChange),
    [api, surface]
  );
  const getSnapshot = useCallback(
    () => (api ? api.remotePointer(peer, surface) : null),
    [api, peer, surface]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getNull);
}

export function useSyncRemoteViewportIds(
  options?: UseSyncRemoteViewportOptions
): readonly string[] {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  const subscribe = useCallback(
    (onChange: () => void) =>
      api
        ? api.subscribeRemoteViewports(onChange, surface)
        : emptySubscribe(onChange),
    [api, surface]
  );
  const readList = useCallback(
    () =>
      api ? api.remoteViewports(surface).map((v) => v.peer) : EMPTY_STRING_IDS,
    [api, surface]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemoteViewport(
  peer: string,
  options?: UseSyncRemoteViewportOptions
): SyncRemoteViewport | null {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  const subscribe = useCallback(
    (onChange: () => void) =>
      api
        ? api.subscribeRemoteViewports(onChange, surface)
        : emptySubscribe(onChange),
    [api, surface]
  );
  const getSnapshot = useCallback(
    () => (api ? api.remoteViewport(peer, surface) : null),
    [api, peer, surface]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getNull);
}

export function useSyncRemoteFollowerIds(
  targetPeer?: string,
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const readList = useCallback(
    () => (api ? api.remoteFollowerIds(targetPeer) : EMPTY_STRING_IDS),
    [api, targetPeer]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemoteSpotlightIds(
  options?: UseSyncRemoteViewportOptions
): readonly string[] {
  const api = useSyncApi(options?.editor);
  const surface = options?.surface;
  const subscribe = useCallback(
    (onChange: () => void) =>
      api
        ? api.subscribeRemoteViewports(onChange, surface)
        : emptySubscribe(onChange),
    [api, surface]
  );
  const readList = useCallback(
    () => (api ? api.remoteSpotlightIds(surface) : EMPTY_STRING_IDS),
    [api, surface]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemoteReservationIds(
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const readList = useCallback(
    () =>
      api ? api.remoteReservations().map((r) => r.peer) : EMPTY_STRING_IDS,
    [api]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemoteReservation(
  peer: string,
  editor?: Editor | null
): SyncRemoteReservation | null {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const getSnapshot = useCallback(
    () => (api ? api.remoteReservation(peer) : null),
    [api, peer]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getNull);
}

export function useSyncRemoteRecordSelectionIds(
  editor?: Editor | null
): readonly string[] {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const readList = useCallback(
    () =>
      api ? api.remoteRecordSelections().map((r) => r.peer) : EMPTY_STRING_IDS,
    [api]
  );
  return useStableStringList(subscribe, readList);
}

export function useSyncRemoteRecordSelection(
  peer: string,
  editor?: Editor | null
): SyncRemoteRecordSelection | null {
  const api = useSyncApi(editor);
  const subscribe = useCallback(
    (onChange: () => void) =>
      api ? api.subscribeRemoteCursors(onChange) : emptySubscribe(onChange),
    [api]
  );
  const getSnapshot = useCallback(
    () => (api ? api.remoteRecordSelection(peer) : null),
    [api, peer]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getNull);
}

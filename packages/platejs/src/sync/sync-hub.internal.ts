import type {
  ResolvedSyncApi,
  SyncApi,
  SyncConnectionState,
  SyncControllerApi,
  SyncKeptAction,
  SyncKeptItem,
  SyncKeptResult,
  SyncPluginOptions,
  SyncRoomEvent,
  SyncStatus,
} from '.';
import {
  type CapabilitySlot,
  createPortToken,
  type Editor,
  getEditorRuntimeOwner,
  HOOK_ON_COMMIT,
  pluginOptions,
  type PortToken,
  type Step,
} from '../core';
import { SyncApiResolverPort } from './api';
import {
  computeSyncStatus,
  createPendingConflictTracker,
  decideSyncKeptAction,
} from './sync-hub-kept.internal';
import {
  CONFINED_SYNC_API,
  createSyncPresenceStore,
  EMPTY_SYNC_KEPT,
  type ExtendedSyncTransport,
  type InternalKeptEntry,
  notifyAll,
} from './sync-hub-presence.internal';
import { createHubTransportBridge } from './sync-hub-transport.internal';

const SYNC_REACT_OPTIONS_CAPABILITY_ID = Symbol.for(
  'platejs.vnext.sync.react.options'
);
const SYNC_REACT_OPTIONS_PORT = createPortToken<SyncPluginOptions>(
  'SyncReactOptionsPort'
);

interface EditorSyncEntry {
  readonly api: SyncApi;
  readonly decideWithView: (
    id: string,
    action: SyncKeptAction,
    viewEditor: Editor
  ) => Promise<SyncKeptResult>;
  readonly dispose: () => void;
  readonly isDisposed: () => boolean;
}

interface EditorSyncHub {
  activationGen: number;
  api?: SyncApi;
  readonly cursorListeners: Set<() => void>;
  current: EditorSyncEntry | null;
  desiredConnected: boolean;
  readonly eventListeners: Set<(event: SyncRoomEvent) => void>;
  readonly keptListeners: Set<() => void>;
  readonly pointerListeners: Map<string, Set<() => void>>;
  readonly statusListeners: Set<() => void>;
  readonly viewportListeners: Map<string, Set<() => void>>;
}

const EDITOR_SYNC_HUBS = new WeakMap<Editor, EditorSyncHub>();
const VIEW_SYNC_APIS = new WeakMap<Editor, SyncApi>();

export function resolveRootEditor(editor: Editor): Editor | null {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return null;
  }
}

function readSyncController(
  editor: Editor,
  controllerPort: PortToken<SyncControllerApi>
): SyncControllerApi | null {
  return editor.getPort(controllerPort) ?? null;
}

function resolveSyncOptions(
  editor: Editor,
  explicit?: SyncPluginOptions
): SyncPluginOptions {
  if (explicit?.transport) return explicit;
  const fromSession = editor.getPort(SYNC_REACT_OPTIONS_PORT);
  if (fromSession?.transport) return { ...fromSession, ...explicit };
  const entryOptions = pluginOptions<SyncPluginOptions>(editor, 'sync');
  return {
    ...fromSession,
    ...entryOptions,
    ...explicit,
  };
}

export function createEditorSyncEntry(
  editor: Editor,
  hub: EditorSyncHub,
  controllerPort: PortToken<SyncControllerApi>,
  explicitOptions?: SyncPluginOptions
): EditorSyncEntry {
  const getController = () => readSyncController(editor, controllerPort);
  const {
    cursorListeners,
    eventListeners,
    keptListeners,
    pointerListeners,
    statusListeners,
    viewportListeners,
  } = hub;

  const fallbackKeptEntries: InternalKeptEntry[] = [];
  const syncedWaiters = new Set<{
    readonly reject: (error: Error) => void;
    readonly resolve: () => void;
  }>();
  let disposed = false;

  const getTransport = (): ExtendedSyncTransport | undefined =>
    resolveSyncOptions(editor, explicitOptions).transport;

  const controllerOwnsTransport = (): boolean => {
    const ctrl = getController();
    const transport = getTransport();
    if (!ctrl || !transport) return false;
    const syncEntryOpts = pluginOptions<SyncPluginOptions>(editor, 'sync');
    return syncEntryOpts?.transport === transport;
  };

  let ctrlEventUnsub: (() => void) | null = null;
  let ctrlStatusUnsub: (() => void) | null = null;
  let ctrlKeptUnsub: (() => void) | null = null;

  let boundCtrl: SyncControllerApi | null = getController();
  let boundTransport: ExtendedSyncTransport | undefined = getTransport();
  const initialTransportStatus = boundTransport?.getStatus?.();
  const ctrlInitialConnection = boundCtrl?.status?.().connection;
  if (
    boundTransport !== undefined &&
    (initialTransportStatus?.connection === 'connecting' ||
      initialTransportStatus?.connection === 'connected' ||
      initialTransportStatus?.connection === 'opening' ||
      ctrlInitialConnection === 'connecting' ||
      ctrlInitialConnection === 'opening' ||
      ctrlInitialConnection === 'connected')
  ) {
    hub.desiredConnected = true;
  }
  let connection: SyncConnectionState =
    boundCtrl && (controllerOwnsTransport() || !boundTransport)
      ? (ctrlInitialConnection ??
        initialTransportStatus?.connection ??
        (boundTransport ? 'connecting' : 'connected'))
      : hub.desiredConnected
        ? (initialTransportStatus?.connection ?? 'connecting')
        : initialTransportStatus
          ? initialTransportStatus.connection
          : boundTransport
            ? 'connecting'
            : 'offline';

  const computeStatus = (): SyncStatus =>
    computeSyncStatus({
      connection,
      controllerOwnsTransport: controllerOwnsTransport(),
      ctrl: getController(),
      transport: getTransport(),
    });

  let cachedStatus: SyncStatus = computeStatus();
  let cachedKept: readonly SyncKeptItem[] = boundCtrl
    ? boundCtrl.kept()
    : EMPTY_SYNC_KEPT;

  const syncKeptSnapshot = () => {
    const ctrl = getController();
    if (ctrl) {
      cachedKept = ctrl.kept();
      return;
    }
    cachedKept =
      fallbackKeptEntries.length === 0
        ? EMPTY_SYNC_KEPT
        : Object.freeze(fallbackKeptEntries.map((entry) => entry.item));
  };

  const emitEvent = (event: SyncRoomEvent) => {
    for (const listener of [...eventListeners]) {
      listener(event);
    }
  };

  const syncStatusCache = (shouldNotify: boolean) => {
    const next = computeStatus();
    if (
      Object.is(next.access, cachedStatus.access) &&
      Object.is(next.connection, cachedStatus.connection) &&
      Object.is(next.decide, cachedStatus.decide) &&
      Object.is(next.peer, cachedStatus.peer) &&
      Object.is(next.stalled, cachedStatus.stalled) &&
      Object.is(next.stoppedReason, cachedStatus.stoppedReason) &&
      Object.is(next.unsent, cachedStatus.unsent) &&
      Object.is(next.version, cachedStatus.version)
    ) {
      return;
    }
    cachedStatus = next;
    if (shouldNotify) {
      notifyAll(statusListeners);
    }
    if (next.unsent === 0 && next.connection === 'connected') {
      for (const waiter of [...syncedWaiters]) {
        waiter.resolve();
      }
      syncedWaiters.clear();
    }
  };

  const refreshStatus = () => {
    syncStatusCache(true);
  };

  const pushKeptItem = (item: SyncKeptItem, steps?: readonly Step[]): void => {
    const ctrl = getController();
    if (ctrl) {
      if (!ctrl.pushKept(item, steps)) return;
      syncKeptSnapshot();
      emitEvent({ data: { id: item.id }, name: 'kept:added', type: 'kept' });
      return;
    }
    if (fallbackKeptEntries.some((entry) => entry.item.id === item.id)) return;
    fallbackKeptEntries.push({ item, steps });
    syncKeptSnapshot();
    notifyAll(keptListeners);
    emitEvent({ data: { id: item.id }, name: 'kept:added', type: 'kept' });
  };

  const sendPresenceFrame = (frame: Readonly<Record<string, unknown>>) => {
    const transport = getTransport();
    if (typeof transport?.sendPresence === 'function') {
      transport.sendPresence(frame);
    }
  };

  const presence = createSyncPresenceStore({
    controllerOwnsTransport,
    cursorListeners,
    emitEvent,
    getSelfPeer: () => getController()?.getActorId() ?? 'local',
    getTargetActorId: () => getController()?.getActorId() ?? null,
    pointerListeners,
    pushKeptItem,
    sendPresenceFrame,
    setControllerPresenceMeta: (meta) => {
      const ctrl = getController();
      if (!ctrl) return false;
      ctrl.setPresenceMeta(meta);
      return true;
    },
    viewportListeners,
  });

  const {
    detectWipedPendingConflicts,
    handlePermanentRejection,
    recordPendingSnapshots,
  } = createPendingConflictTracker({ editor, pushKeptItem });

  const {
    attachTransportSubscriptions,
    bumpFlushEpoch,
    clearAwaitingHead,
    detachTransportSubscriptions,
    flushOutboundToTransport,
    resetTransientFailures,
  } = createHubTransportBridge({
    clearRemotePresence: presence.clearRemotePresence,
    controllerOwnsTransport,
    detectWipedPendingConflicts,
    emitEvent,
    getConnection: () => connection,
    getController,
    getTransport,
    handlePermanentRejection,
    handlePresenceFrame: presence.handlePresenceFrame,
    isDisposed: () => disposed,
    recordPendingSnapshots,
    refreshStatus,
    republishLocalPresence: presence.republishLocalPresence,
    setConnection: (next) => {
      connection = next;
    },
  });

  const attachCtrlSubscriptions = (ctrl: SyncControllerApi | null) => {
    ctrlEventUnsub?.();
    ctrlEventUnsub = null;
    ctrlStatusUnsub?.();
    ctrlStatusUnsub = null;
    ctrlKeptUnsub?.();
    ctrlKeptUnsub = null;
    if (!ctrl) return;
    ctrlEventUnsub = ctrl.subscribeEvent((event) => {
      if (!disposed) emitEvent(event);
    });
    ctrlStatusUnsub = ctrl.subscribeStatus(() => {
      if (disposed) return;
      const prevConnection = connection;
      const cStatus = ctrl.status();
      ({ connection } = cStatus);
      if (connection === 'offline' || connection === 'stopped') {
        presence.clearRemotePresence();
      }
      refreshStatus();
      if (connection === 'connected' && prevConnection !== 'connected') {
        presence.republishLocalPresence();
      }
    });
    ctrlKeptUnsub = ctrl.subscribeKept(() => {
      if (disposed) return;
      syncKeptSnapshot();
      notifyAll(keptListeners);
    });
  };

  const syncSessionBinding = () => {
    if (disposed) return;
    const nextCtrl = getController();
    if (nextCtrl === boundCtrl) return;
    boundCtrl = nextCtrl;
    attachCtrlSubscriptions(boundCtrl);
    bumpFlushEpoch();
    resetTransientFailures();
    if (fallbackKeptEntries.length > 0) {
      fallbackKeptEntries.length = 0;
    }
    syncKeptSnapshot();
    notifyAll(keptListeners);
    const nextTransport = getTransport();
    if (nextTransport !== boundTransport) {
      detachTransportSubscriptions();
      boundTransport = nextTransport;
      if (connection !== 'offline' && connection !== 'stopped') {
        attachTransportSubscriptions();
      }
    }
    refreshStatus();
    flushOutboundToTransport();
  };

  const editorUnsub = editor.subscribe((commit) => {
    if (commit.sessionSwapped) syncSessionBinding();
    const ctrl = getController();
    detectWipedPendingConflicts(ctrl);
    recordPendingSnapshots(ctrl);
    refreshStatus();
    flushOutboundToTransport();
  });

  const addSub = <T>(set: Set<T>, listener: T) => {
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  };
  const addSurfaceSub = (
    map: Map<string, Set<() => void>>,
    listener: () => void,
    surface?: string
  ) => {
    const key = surface ?? '*';
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    return addSub(set, listener);
  };

  const resolveKeptItem = (id: string, action: SyncKeptAction): boolean => {
    const ctrl = getController();
    if (ctrl) {
      if (!ctrl.resolveKept(id)) return false;
      syncKeptSnapshot();
      emitEvent({ data: { action, id }, name: 'kept:resolved', type: 'kept' });
      return true;
    }
    const idx = fallbackKeptEntries.findIndex((entry) => entry.item.id === id);
    if (idx === -1) return false;
    fallbackKeptEntries.splice(idx, 1);
    syncKeptSnapshot();
    notifyAll(keptListeners);
    emitEvent({ data: { action, id }, name: 'kept:resolved', type: 'kept' });
    return true;
  };

  const rejectWaiters = (message: string) => {
    if (!syncedWaiters.size) return;
    const err = new Error(message);
    for (const waiter of [...syncedWaiters]) waiter.reject(err);
    syncedWaiters.clear();
  };

  const resolveConnectedState = (
    ctrl: SyncControllerApi | null,
    transport: ExtendedSyncTransport | undefined
  ): SyncConnectionState => {
    const tStatus = transport?.getStatus?.();
    return ctrl && controllerOwnsTransport()
      ? ctrl.status().connection
      : tStatus
        ? tStatus.connection
        : transport
          ? 'connecting'
          : 'connected';
  };

  const connectImpl = () => {
    const ctrl = getController();
    const transport = getTransport();
    hub.desiredConnected = true;
    clearAwaitingHead();
    boundTransport = transport;
    attachTransportSubscriptions();
    if (ctrl) ctrl.setOnline(true);
    else transport?.connect?.();
    connection = resolveConnectedState(ctrl, transport);
    refreshStatus();
    if (!ctrl) flushOutboundToTransport();
    emitEvent({ name: 'connected', type: 'status' });
  };

  const disconnectImpl = () => {
    const ctrl = getController();
    const transport = getTransport();
    hub.desiredConnected = false;
    connection = 'offline';
    bumpFlushEpoch();
    resetTransientFailures();
    detachTransportSubscriptions();
    presence.clearRemotePresence();
    if (ctrl) ctrl.setOnline(false);
    else transport?.disconnect?.();
    rejectWaiters('Sync disconnected before flushing outbound work.');
    refreshStatus();
    emitEvent({ name: 'disconnected', type: 'status' });
  };

  const reconnectTransport = (
    eventName: 'recovered' | 'restarted',
    connectingFirst: boolean
  ) => {
    const ctrl = getController();
    const transport = getTransport();
    hub.desiredConnected = true;
    bumpFlushEpoch();
    resetTransientFailures();
    boundTransport = transport;
    if (connectingFirst) {
      connection = 'connecting';
      refreshStatus();
    }
    detachTransportSubscriptions();
    if (ctrl) {
      ctrl.setOnline(false);
      attachTransportSubscriptions();
      ctrl.setOnline(true);
    } else {
      transport?.disconnect?.();
      attachTransportSubscriptions();
      transport?.connect?.();
    }
    connection = resolveConnectedState(ctrl, transport);
    refreshStatus();
    if (!ctrl) flushOutboundToTransport();
    emitEvent({ name: eventName, type: 'status' });
  };

  if (boundCtrl) {
    attachCtrlSubscriptions(boundCtrl);
    for (const c of boundCtrl.remoteCursors()) {
      presence.cursors.set(c.peer, c);
    }
  }
  recordPendingSnapshots(boundCtrl);

  if (hub.desiredConnected) {
    attachTransportSubscriptions();
    flushOutboundToTransport();
  }

  const decideWithView = (
    id: string,
    action: SyncKeptAction,
    viewEditor: Editor
  ): Promise<SyncKeptResult> => {
    syncStatusCache(false);
    return decideSyncKeptAction({
      action,
      cachedStatus,
      ctrl: getController(),
      editor,
      fallbackKeptEntries,
      flushOutboundToTransport,
      id,
      readController: getController,
      resolveKeptItem,
      viewEditor,
    });
  };

  const api: SyncApi = {
    connect: connectImpl,
    decide: (id: string, action: SyncKeptAction): Promise<SyncKeptResult> =>
      decideWithView(id, action, editor),
    disconnect: disconnectImpl,
    getKeptItems: () => {
      syncKeptSnapshot();
      return cachedKept;
    },
    getRevision: () => getController()?.getRevision() ?? 0,
    getStatus: () => {
      syncStatusCache(false);
      return cachedStatus;
    },
    kept: () => {
      syncKeptSnapshot();
      return cachedKept;
    },
    recover: () => {
      reconnectTransport('recovered', false);
      return Promise.resolve();
    },
    remoteCursor: presence.remoteCursor,
    remoteCursors: presence.remoteCursors,
    remoteFollowerIds: presence.remoteFollowerIds,
    remotePointer: presence.remotePointer,
    remotePointers: presence.remotePointers,
    remoteRecordSelection: presence.remoteRecordSelection,
    remoteRecordSelections: presence.remoteRecordSelections,
    remoteReservation: presence.remoteReservation,
    remoteReservations: presence.remoteReservations,
    remoteSpotlightIds: presence.remoteSpotlightIds,
    remoteViewport: presence.remoteViewport,
    remoteViewports: presence.remoteViewports,
    resolveKept: resolveKeptItem,
    restart: () => reconnectTransport('restarted', true),
    setOnline: (online: boolean) => (online ? connectImpl() : disconnectImpl()),
    setPresenceFollow: presence.setPresenceFollow,
    setPresenceMeta: presence.setPresenceMeta,
    setPresencePointer: presence.setPresencePointer,
    setPresenceViewport: presence.setPresenceViewport,
    status: () => {
      syncStatusCache(false);
      return cachedStatus;
    },
    subscribeEvent: (listener) => addSub(eventListeners, listener),
    subscribeKept: (listener) => addSub(keptListeners, listener),
    subscribeRemoteCursors: (listener) => addSub(cursorListeners, listener),
    subscribeRemotePointers: (listener, surface) =>
      addSurfaceSub(pointerListeners, listener, surface),
    subscribeRemoteViewports: (listener, surface) =>
      addSurfaceSub(viewportListeners, listener, surface),
    subscribeStatus: (listener) => addSub(statusListeners, listener),
    updatePresence: presence.updatePresence,
    whenSynced: () => {
      syncStatusCache(false);
      if (
        cachedStatus.unsent === 0 &&
        cachedStatus.connection === 'connected'
      ) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) => {
        syncedWaiters.add({ reject, resolve });
      });
    },
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    bumpFlushEpoch();
    editorUnsub();
    attachCtrlSubscriptions(null);
    detachTransportSubscriptions();
    rejectWaiters('Sync session disposed before flushing outbound work.');
    if (hub.current?.api === api) hub.current = null;
  };

  return {
    api,
    decideWithView,
    dispose,
    isDisposed: () => disposed,
  };
}

export function getOrCreateSyncHub(rootEditor: Editor): EditorSyncHub {
  let hub = EDITOR_SYNC_HUBS.get(rootEditor);
  if (!hub) {
    hub = {
      activationGen: 0,
      cursorListeners: new Set(),
      current: null,
      desiredConnected: false,
      eventListeners: new Set(),
      keptListeners: new Set(),
      pointerListeners: new Map(),
      statusListeners: new Set(),
      viewportListeners: new Map(),
    };
    EDITOR_SYNC_HUBS.set(rootEditor, hub);
  }
  return hub;
}

function getOrCreateSyncEntryForEditor(
  rootEditor: Editor,
  controllerPort: PortToken<SyncControllerApi>,
  options?: SyncPluginOptions
): EditorSyncEntry {
  const hub = getOrCreateSyncHub(rootEditor);
  if (!hub.current || hub.current.isDisposed()) {
    hub.current = createEditorSyncEntry(
      rootEditor,
      hub,
      controllerPort,
      options
    );
  }
  return hub.current;
}

export function getOrCreateHubSyncApi(
  editor: Editor,
  controllerPort: PortToken<SyncControllerApi>,
  options?: SyncPluginOptions
): SyncApi {
  const rootEditor = resolveRootEditor(editor);
  if (!rootEditor) {
    return CONFINED_SYNC_API;
  }
  const hub = getOrCreateSyncHub(rootEditor);
  if (!hub.api) {
    const initial = getOrCreateSyncEntryForEditor(
      rootEditor,
      controllerPort,
      options
    );
    const keys = Object.keys(initial.api) as Array<keyof SyncApi>;
    hub.api = Object.fromEntries(
      keys.map((key) => [
        key,
        (...args: unknown[]) =>
          (
            getOrCreateSyncEntryForEditor(rootEditor, controllerPort, options)
              .api[key] as (...a: unknown[]) => unknown
          )(...args),
      ])
    ) as unknown as SyncApi;
  }
  if (editor === rootEditor) {
    return hub.api;
  }
  let viewApi = VIEW_SYNC_APIS.get(editor);
  if (!viewApi) {
    const hubApi = hub.api;
    viewApi = {
      ...hubApi,
      decide: (id: string, action: SyncKeptAction) =>
        getOrCreateSyncEntryForEditor(
          rootEditor,
          controllerPort,
          options
        ).decideWithView(id, action, editor),
      resolveKept: (id: string, action: SyncKeptAction) =>
        editor.state.readOnly
          ? false
          : (hubApi.resolveKept?.(id, action) ?? false),
    };
    VIEW_SYNC_APIS.set(editor, viewApi);
  }
  return viewApi;
}

export function getOrCreateSyncApi(
  editor: Editor | null | undefined,
  controllerPort: PortToken<SyncControllerApi>
): SyncApi | null {
  if (!editor) return null;
  const rootEditor = resolveRootEditor(editor);
  if (!rootEditor) return null;
  if (!readSyncController(rootEditor, controllerPort)) return null;
  const hasReactPort = Boolean(rootEditor.getPort(SYNC_REACT_OPTIONS_PORT));
  const opts = resolveSyncOptions(rootEditor);
  if (!hasReactPort && !opts.transport && !opts.room) return null;
  return getOrCreateHubSyncApi(editor, controllerPort);
}

export function createSyncReactOptionsCapability(
  controllerPort: PortToken<SyncControllerApi>,
  options: SyncPluginOptions = {}
): CapabilitySlot<SyncPluginOptions> {
  return {
    createSessionState: (host) => {
      host.registerPort(SYNC_REACT_OPTIONS_PORT, options);
      host.registerPort(
        SyncApiResolverPort,
        (ed: Editor): ResolvedSyncApi | null => {
          const rootEditor = resolveRootEditor(ed);
          const base = getOrCreateHubSyncApi(ed, controllerPort, options);
          const getCtrl = () =>
            rootEditor ? readSyncController(rootEditor, controllerPort) : null;
          return {
            ...base,
            getCommittedLog: () => getCtrl()?.getCommittedLog() ?? [],
            getPendingOutbound: () => getCtrl()?.getPendingOutbound() ?? [],
            getPersistedState: () => getCtrl()?.getPersistedState() ?? null,
          };
        }
      );
      return {
        state: options,
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: SYNC_REACT_OPTIONS_CAPABILITY_ID,
  };
}

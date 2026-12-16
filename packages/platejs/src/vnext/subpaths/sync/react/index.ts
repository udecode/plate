import {
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  type CapabilitySlot,
  createPortToken,
  type Editor,
  HOOK_ON_COMMIT,
  invertSteps,
  type Point,
  type Step,
} from '../../../core';
import {
  isEncryptedEnvelope,
  packWireV4,
  SYNC_INTERNAL_PORT,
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
  type SyncTransport,
  transformStepLists,
  unpackWireV4,
  type WireEnvelopeV4,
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

const SYNC_REACT_OPTIONS_CAPABILITY_ID = Symbol.for(
  'platejs.vnext.sync.react.options'
);
const SYNC_REACT_OPTIONS_PORT = createPortToken<SyncPluginOptions>(
  'SyncReactOptionsPort'
);

interface EditorSyncEntry {
  readonly api: SyncApi;
  readonly dispose: () => void;
}

const EDITOR_SYNC_API = new WeakMap<Editor, EditorSyncEntry>();

const TRANSIENT_REJECTION_REASONS = new Set([
  'admit-contention-retry-exhausted',
  'disconnected',
  'e2ee-cas-conflict',
  'offline',
  'rate-limited',
  'temporarily-unavailable',
  'timeout',
]);

function isTransientRejection(rec: Record<string, unknown>): boolean {
  if (rec.retryable === true) return true;
  if (
    typeof rec.retryAfterMs === 'number' &&
    Number.isFinite(rec.retryAfterMs)
  ) {
    return true;
  }
  return (
    typeof rec.reason === 'string' &&
    TRANSIENT_REJECTION_REASONS.has(rec.reason)
  );
}

type ExtendedSyncTransport = SyncTransport & {
  readonly onPresence?: (listener: (frame: unknown) => void) => () => void;
  readonly sendPresence?: (frame: Readonly<Record<string, unknown>>) => void;
  readonly subscribeStatus?: (listener: () => void) => () => void;
};

interface InternalKeptEntry {
  readonly item: SyncKeptItem;
  readonly steps?: readonly Step[];
}

function readSyncCapability(editor: Editor): {
  readonly api?: SyncControllerApi;
  readonly state?: SyncState;
} | null {
  const port = editor.getPort(SYNC_INTERNAL_PORT);
  if (!port) return null;
  return { api: port.api, state: port.state };
}

function resolveSyncOptions(
  editor: Editor,
  explicit?: SyncPluginOptions
): SyncPluginOptions {
  if (explicit?.transport) return explicit;
  const fromSession = editor.getPort(SYNC_REACT_OPTIONS_PORT);
  if (fromSession?.transport) return { ...fromSession, ...explicit };
  const entryOptions = editor.kit?.pluginsByKey?.get('sync')?.options as
    | SyncPluginOptions
    | undefined;
  return {
    ...fromSession,
    ...entryOptions,
    ...explicit,
  };
}

function isWireEnvelopeV4(value: unknown): value is WireEnvelopeV4 {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 4 &&
    typeof rec.actorId === 'string' &&
    typeof rec.clientSeq === 'number'
  );
}

function createEditorSyncEntry(
  editor: Editor,
  explicitOptions?: SyncPluginOptions
): EditorSyncEntry {
  const statusListeners = new Set<() => void>();
  const keptListeners = new Set<() => void>();
  const cursorListeners = new Set<() => void>();
  const pointerListeners = new Map<string, Set<() => void>>();
  const viewportListeners = new Map<string, Set<() => void>>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();

  const keptEntries: InternalKeptEntry[] = [];
  const cursors = new Map<string, SyncRemoteCursor>();
  const pointers = new Map<string, SyncRemotePointer>();
  const viewports = new Map<string, SyncRemoteViewport>();
  const reservations = new Map<string, SyncRemoteReservation>();
  const recordSelections = new Map<string, SyncRemoteRecordSelection>();
  const followers = new Map<string, string>();
  const syncedWaiters = new Set<{
    readonly reject: (error: Error) => void;
    readonly resolve: () => void;
  }>();
  let disposed = false;
  let inFlight = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveTransientFailures = 0;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const getTransport = (): ExtendedSyncTransport | undefined =>
    resolveSyncOptions(editor, explicitOptions).transport;

  let transportEnvelopeUnsub: (() => void) | null = null;
  let transportPresenceUnsub: (() => void) | null = null;
  let transportStatusUnsub: (() => void) | null = null;

  const initialTransport = getTransport();
  const initialTransportStatus = initialTransport?.getStatus?.();
  let connection: SyncConnectionState = initialTransportStatus
    ? initialTransportStatus.connection
    : readSyncCapability(editor) && !initialTransport
      ? 'connected'
      : 'offline';
  let localPresenceMeta: SyncPresenceMeta | null = null;
  let localPointer: SyncPresencePointer | null = null;
  let localViewport: SyncPresenceViewport | null = null;
  let localFollowTarget: string | null = null;

  const computeStatus = (): SyncStatus => {
    const cap = readSyncCapability(editor);
    const transport = getTransport();
    const tStatus = transport?.getStatus?.();
    const rev = cap?.api ? cap.api.getRevision() : (tStatus?.version ?? null);
    const unsent = cap?.api
      ? cap.api.getPendingOutbound().length
      : (tStatus?.unsent ?? 0);
    const peer = cap?.api ? cap.api.getActorId() : tStatus?.peer;
    const readOnly = cap?.state?.readOnly ?? false;
    const effectiveConnection =
      tStatus && connection !== 'offline' ? tStatus.connection : connection;
    const access = tStatus?.access ?? (readOnly ? 'read' : 'edit');
    const decide =
      tStatus?.decide ?? (!readOnly && access !== 'read' && access !== 'none');
    return Object.freeze({
      access,
      connection: effectiveConnection,
      decide,
      ...(peer ? { peer } : {}),
      stalled: tStatus?.stalled ?? false,
      ...(tStatus?.stoppedReason
        ? { stoppedReason: tStatus.stoppedReason }
        : {}),
      unsent,
      version: rev,
    });
  };

  let cachedStatus: SyncStatus = computeStatus();
  let cachedKept: readonly SyncKeptItem[] = EMPTY_SYNC_KEPT;

  const syncKeptSnapshot = () => {
    cachedKept =
      keptEntries.length === 0
        ? EMPTY_SYNC_KEPT
        : Object.freeze(keptEntries.map((entry) => entry.item));
  };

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

  const surfaceKey = (peer: string, surface?: string) =>
    `${peer}::${surface ?? 'default'}`;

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
    if (keptEntries.some((entry) => entry.item.id === item.id)) return;
    keptEntries.push({ item, steps });
    syncKeptSnapshot();
    notifyAll(keptListeners);
    emitEvent({ data: { id: item.id }, name: 'kept:added', type: 'kept' });
  };

  const extractMeta = (
    frame: Record<string, unknown>
  ): SyncPresenceMeta | undefined =>
    typeof frame.meta === 'object' && frame.meta !== null
      ? (frame.meta as SyncPresenceMeta)
      : undefined;

  const removePeerSurfaceEntries = <T>(
    map: Map<string, T>,
    listenerMap: Map<string, Set<() => void>>,
    peer: string
  ) => {
    const prefix = `${peer}::`;
    const surfaces = new Set<string>();
    for (const key of [...map.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const surface = key.slice(prefix.length);
      if (surface && surface !== 'default') surfaces.add(surface);
      map.delete(key);
    }
    notifySurfaceMap(listenerMap);
    for (const surface of surfaces) {
      const specific = listenerMap.get(surface);
      if (specific) notifyAll(specific);
    }
  };

  const handlePresenceFrame = (raw: unknown): boolean => {
    if (typeof raw !== 'object' || raw === null) return false;
    const rec = raw as Record<string, unknown>;
    const frame =
      typeof rec.presence === 'object' && rec.presence !== null
        ? (rec.presence as Record<string, unknown>)
        : rec;
    const peer = typeof frame.peer === 'string' ? frame.peer : null;
    const actor =
      typeof frame.actor === 'string' ? frame.actor : (peer ?? 'remote');
    const kind =
      typeof frame.kind === 'string'
        ? frame.kind
        : typeof frame.type === 'string'
          ? frame.type
          : null;

    if (kind === 'peer:leave' && peer) {
      cursors.delete(peer);
      reservations.delete(peer);
      recordSelections.delete(peer);
      followers.delete(peer);
      notifyAll(cursorListeners);
      removePeerSurfaceEntries(pointers, pointerListeners, peer);
      removePeerSurfaceEntries(viewports, viewportListeners, peer);
      return true;
    }

    if (kind === 'cursor' || (peer && 'selection' in frame)) {
      if (!peer) return false;
      if (frame.selection === null && frame.removed === true) {
        cursors.delete(peer);
      } else {
        cursors.set(peer, {
          actor,
          meta: extractMeta(frame),
          peer,
          selection: (frame.selection as SyncRemoteCursor['selection']) ?? null,
        });
      }
      notifyAll(cursorListeners);
      return true;
    }

    if (kind === 'pointer' || (peer && 'pointer' in frame)) {
      if (!peer) return false;
      const pointer = frame.pointer as SyncPresencePointer | null | undefined;
      const surface =
        typeof frame.surface === 'string' ? frame.surface : pointer?.surface;
      const key = surfaceKey(peer, surface);
      if (!pointer) pointers.delete(key);
      else {
        pointers.set(key, {
          actor,
          meta: extractMeta(frame),
          peer,
          pointer:
            surface !== undefined && pointer.surface === undefined
              ? { ...pointer, surface }
              : pointer,
        });
      }
      notifySurfaceMap(pointerListeners, surface);
      return true;
    }

    if (kind === 'viewport' || (peer && 'viewport' in frame)) {
      if (!peer) return false;
      const viewport = frame.viewport as
        | SyncPresenceViewport
        | null
        | undefined;
      const surface =
        typeof frame.surface === 'string' ? frame.surface : viewport?.surface;
      const key = surfaceKey(peer, surface);
      if (!viewport) viewports.delete(key);
      else {
        viewports.set(key, {
          actor,
          meta: extractMeta(frame),
          peer,
          viewport:
            surface !== undefined && viewport.surface === undefined
              ? { ...viewport, surface }
              : viewport,
        });
      }
      notifySurfaceMap(viewportListeners, surface);
      return true;
    }

    if (kind === 'reservation' || (peer && 'reservation' in frame)) {
      if (!peer) return false;
      const reservation = frame.reservation as
        | SyncRemoteReservation['reservation']
        | null
        | undefined;
      if (!reservation) reservations.delete(peer);
      else {
        reservations.set(peer, {
          actor,
          meta: extractMeta(frame),
          peer,
          reservation,
        });
      }
      notifyAll(cursorListeners);
      return true;
    }

    if (kind === 'recordSelection' || (peer && 'recordSelection' in frame)) {
      if (!peer) return false;
      const recordSelection = frame.recordSelection as
        | SyncRemoteRecordSelection['recordSelection']
        | null
        | undefined;
      if (!recordSelection) recordSelections.delete(peer);
      else {
        recordSelections.set(peer, {
          actor,
          meta: extractMeta(frame),
          peer,
          recordSelection,
        });
      }
      notifyAll(cursorListeners);
      return true;
    }

    if (kind === 'follow' || (peer && 'follow' in frame)) {
      if (!peer) return false;
      if (typeof frame.follow === 'string' && frame.follow.length > 0) {
        followers.set(peer, frame.follow);
      } else {
        followers.delete(peer);
      }
      notifyAll(cursorListeners);
      notifySurfaceMap(viewportListeners);
      return true;
    }

    if (kind === 'kept' && typeof frame.item === 'object' && frame.item) {
      pushKeptItem(
        frame.item as SyncKeptItem,
        Array.isArray(frame.steps) ? (frame.steps as Step[]) : undefined
      );
      return true;
    }

    if (kind === 'event' && typeof frame.name === 'string') {
      emitEvent(frame as unknown as SyncRoomEvent);
      return true;
    }

    return false;
  };

  const handleInboundEnvelope = (raw: unknown) => {
    if (disposed) return;
    if (handlePresenceFrame(raw)) return;
    if (!isWireEnvelopeV4(raw)) return;
    const cap = readSyncCapability(editor);
    if (!cap?.api) return;
    try {
      if (raw.actorId === cap.api.getActorId()) {
        cap.api.acknowledgeServerEnvelope(raw);
      } else {
        cap.api.applyRemoteEnvelope(raw);
      }
    } catch {
      // Ignore malformed/duplicate server envelopes while keeping status fresh.
    }
    refreshStatus();
  };

  const scheduleTransientRetry = (explicitDelayMs?: number) => {
    if (disposed || connection === 'offline' || connection === 'stopped') {
      return;
    }
    clearRetryTimer();
    const delayMs =
      explicitDelayMs !== undefined &&
      Number.isFinite(explicitDelayMs) &&
      explicitDelayMs >= 0
        ? Math.min(30_000, Math.max(1, Math.floor(explicitDelayMs)))
        : Math.min(5000, 50 * 2 ** Math.min(consecutiveTransientFailures, 6));
    consecutiveTransientFailures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed || connection === 'offline' || connection === 'stopped') {
        return;
      }
      flushOutboundToTransport();
    }, delayMs);
  };

  const handlePermanentRejection = (
    env: WireEnvelopeV4,
    rec: Record<string, unknown>,
    currentCap: {
      readonly api: SyncControllerApi;
      readonly state?: SyncState;
    },
    key: string
  ) => {
    const { state } = currentCap;
    const pendingList = state?.pendingOutbound;
    if (!Array.isArray(pendingList)) return;
    const idx = pendingList.findIndex(
      (item) => item.actorId === env.actorId && item.clientSeq === env.clientSeq
    );
    if (idx === -1) return;

    const { cipher } = resolveSyncOptions(editor, explicitOptions);
    let refusedSteps: readonly Step[] = [];
    try {
      refusedSteps = isEncryptedEnvelope(env)
        ? unpackWireV4(env, cipher)
        : Array.isArray(env.steps)
          ? env.steps
          : [];
    } catch {
      refusedSteps = [];
    }

    const subsequent = pendingList.slice(idx + 1);
    let curUndo: Step[] =
      refusedSteps.length > 0 ? invertSteps(refusedSteps) : [];
    const transformedSubsequent: WireEnvelopeV4[] = [];

    for (const later of subsequent) {
      if (curUndo.length === 0) {
        transformedSubsequent.push(later);
        continue;
      }
      try {
        const laterEncrypted = isEncryptedEnvelope(later);
        const laterSteps = laterEncrypted
          ? unpackWireV4(later, cipher)
          : later.steps;
        const { aPrime, bPrime } = transformStepLists(
          laterSteps,
          curUndo,
          false
        );
        curUndo = bPrime;
        transformedSubsequent.push(
          packWireV4({
            actorId: later.actorId,
            baseRevision: later.baseRevision,
            cipher: laterEncrypted ? cipher : undefined,
            clientSeq: later.clientSeq,
            steps: aPrime,
            timestamp: later.timestamp,
          })
        );
      } catch {
        transformedSubsequent.push(later);
      }
    }

    pendingList.splice(idx, pendingList.length - idx, ...transformedSubsequent);

    if (state && Array.isArray(state.committedLog)) {
      const committedIdx = state.committedLog.findIndex(
        (item) =>
          item.actorId === env.actorId && item.clientSeq === env.clientSeq
      );
      if (committedIdx !== -1) {
        state.committedLog.splice(committedIdx, 1);
      }
      const transformedByKey = new Map<string, WireEnvelopeV4>();
      for (const item of transformedSubsequent) {
        transformedByKey.set(`${item.actorId}:${item.clientSeq}`, item);
      }
      for (let i = 0; i < state.committedLog.length; i += 1) {
        const entry = state.committedLog[i];
        const updated = transformedByKey.get(
          `${entry.actorId}:${entry.clientSeq}`
        );
        if (!updated) continue;
        state.committedLog[i] = isEncryptedEnvelope(updated)
          ? {
              ...entry,
              baseRevision: updated.baseRevision,
              encryptedPayload: updated.encryptedPayload,
              steps: [],
            }
          : {
              ...entry,
              baseRevision: updated.baseRevision,
              steps: updated.steps,
            };
      }
    }

    if (curUndo.length > 0) {
      try {
        editor.applySteps(curUndo, {
          merge: false,
          origin: 'sync:reconcile',
          save: false,
        });
      } catch {
        // Local state may have advanced past refused steps; kept item preserves user intent.
      }
    }

    const reasonText = typeof rec.reason === 'string' ? rec.reason : 'refused';
    pushKeptItem(
      {
        createdAt: Date.now(),
        exportChange: () => ({
          actorId: env.actorId,
          clientSeq: env.clientSeq,
          steps: refusedSteps,
        }),
        id: typeof rec.id === 'string' ? rec.id : `kept:${key}`,
        preview: reasonText,
        reason: { kind: 'refused', reason: reasonText },
        text: reasonText,
      },
      refusedSteps
    );
  };

  const flushOutboundToTransport = () => {
    if (
      disposed ||
      inFlight ||
      retryTimer !== null ||
      connection === 'offline' ||
      connection === 'stopped'
    ) {
      return;
    }
    const transport = getTransport();
    const cap = readSyncCapability(editor);
    if (!transport || typeof transport.send !== 'function' || !cap?.api) return;

    const pending = cap.api.getPendingOutbound();
    const head = pending[0];
    if (!head) return;

    const originatingState = cap.state;
    const key = `${head.actorId}:${head.clientSeq}`;
    inFlight = true;

    Promise.resolve(transport.send(head))
      .then((response) => {
        inFlight = false;
        if (disposed) return;
        const currentCap = readSyncCapability(editor);
        if (
          !currentCap?.api ||
          (originatingState !== undefined &&
            currentCap.state !== originatingState)
        ) {
          return;
        }
        const capApi = currentCap.api;
        const ackEnv = (target: WireEnvelopeV4) => {
          try {
            capApi.acknowledgeServerEnvelope(target);
          } catch {
            // Ignore already-acknowledged envelope.
          }
        };
        let scheduledRetry = false;
        if (isWireEnvelopeV4(response)) {
          consecutiveTransientFailures = 0;
          ackEnv(response);
        } else if (typeof response === 'object' && response !== null) {
          const rec = response as Record<string, unknown>;
          if (
            rec.accepted === false ||
            rec.refused === true ||
            rec.kept === true
          ) {
            if (isTransientRejection(rec)) {
              const explicitRetry =
                typeof rec.retryAfterMs === 'number' &&
                Number.isFinite(rec.retryAfterMs)
                  ? rec.retryAfterMs
                  : undefined;
              refreshStatus();
              scheduleTransientRetry(explicitRetry);
              scheduledRetry = true;
            } else {
              consecutiveTransientFailures = 0;
              handlePermanentRejection(
                head,
                rec,
                { api: capApi, state: currentCap.state },
                key
              );
            }
          } else if (isWireEnvelopeV4(rec.committed)) {
            consecutiveTransientFailures = 0;
            ackEnv(rec.committed);
          } else if (isWireEnvelopeV4(rec.envelope)) {
            consecutiveTransientFailures = 0;
            ackEnv(rec.envelope);
          } else if (rec.accepted === true || rec.ok === true) {
            consecutiveTransientFailures = 0;
            ackEnv(
              typeof rec.revision === 'number'
                ? { ...head, revision: rec.revision }
                : head
            );
          }
        }
        refreshStatus();
        if (!scheduledRetry) {
          flushOutboundToTransport();
        }
      })
      .catch(() => {
        inFlight = false;
        if (disposed) return;
        const currentCap = readSyncCapability(editor);
        if (
          originatingState !== undefined &&
          currentCap?.state !== originatingState
        ) {
          return;
        }
        refreshStatus();
        scheduleTransientRetry();
      });
  };

  const attachTransportSubscriptions = () => {
    const transport = getTransport();
    if (!transport) return;
    if (!transportEnvelopeUnsub && typeof transport.onEnvelope === 'function') {
      transportEnvelopeUnsub = transport.onEnvelope((env) => {
        handleInboundEnvelope(env);
      });
    }
    if (!transportPresenceUnsub && typeof transport.onPresence === 'function') {
      transportPresenceUnsub = transport.onPresence((frame) => {
        handlePresenceFrame(frame);
      });
    }
    if (
      !transportStatusUnsub &&
      typeof transport.subscribeStatus === 'function'
    ) {
      transportStatusUnsub = transport.subscribeStatus(() => {
        const tStatus = transport.getStatus?.();
        if (tStatus) {
          ({ connection } = tStatus);
        }
        refreshStatus();
        if (connection === 'connected') {
          flushOutboundToTransport();
        }
      });
    }
  };

  const detachTransportSubscriptions = () => {
    transportEnvelopeUnsub?.();
    transportEnvelopeUnsub = null;
    transportPresenceUnsub?.();
    transportPresenceUnsub = null;
    transportStatusUnsub?.();
    transportStatusUnsub = null;
  };

  const sendPresenceFrame = (frame: Readonly<Record<string, unknown>>) => {
    const transport = getTransport();
    if (typeof transport?.sendPresence === 'function') {
      transport.sendPresence(frame);
    }
  };

  const editorUnsub = editor.subscribe(() => {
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
  const emitPresence = (
    kind: string,
    payload: Readonly<Record<string, unknown>>,
    eventData?: Readonly<Record<string, unknown>>
  ) => {
    const selfPeer = readSyncCapability(editor)?.api?.getActorId() ?? 'local';
    sendPresenceFrame({ actor: selfPeer, kind, peer: selfPeer, ...payload });
    if (eventData) {
      emitEvent({
        data: eventData,
        name: `presence:${kind}`,
        type: 'presence',
      });
    }
  };
  const resolveKeptItem = (id: string, action: SyncKeptAction): boolean => {
    const idx = keptEntries.findIndex((entry) => entry.item.id === id);
    if (idx === -1) return false;
    keptEntries.splice(idx, 1);
    syncKeptSnapshot();
    notifyAll(keptListeners);
    emitEvent({ data: { action, id }, name: 'kept:resolved', type: 'kept' });
    return true;
  };

  const connectImpl = () => {
    const transport = getTransport();
    attachTransportSubscriptions();
    transport?.connect?.();
    const tStatus = transport?.getStatus?.();
    connection = tStatus ? tStatus.connection : 'connected';
    refreshStatus();
    flushOutboundToTransport();
    emitEvent({ name: 'connected', type: 'status' });
  };

  const disconnectImpl = () => {
    const transport = getTransport();
    connection = 'offline';
    clearRetryTimer();
    consecutiveTransientFailures = 0;
    detachTransportSubscriptions();
    transport?.disconnect?.();
    if (syncedWaiters.size > 0) {
      const err = new Error('Sync disconnected before flushing outbound work.');
      for (const waiter of [...syncedWaiters]) {
        waiter.reject(err);
      }
      syncedWaiters.clear();
    }
    refreshStatus();
    emitEvent({ name: 'disconnected', type: 'status' });
  };

  const reconnectTransport = (
    eventName: 'recovered' | 'restarted',
    connectingFirst: boolean
  ) => {
    const transport = getTransport();
    if (connectingFirst) {
      connection = 'connecting';
      refreshStatus();
    }
    detachTransportSubscriptions();
    transport?.disconnect?.();
    attachTransportSubscriptions();
    transport?.connect?.();
    const tStatus = transport?.getStatus?.();
    connection = tStatus ? tStatus.connection : 'connected';
    refreshStatus();
    flushOutboundToTransport();
    emitEvent({ name: eventName, type: 'status' });
  };

  const api: SyncApi = {
    connect: connectImpl,
    decide: (id: string, action: SyncKeptAction): Promise<SyncKeptResult> => {
      const idx = keptEntries.findIndex((entry) => entry.item.id === id);
      if (idx === -1) {
        return Promise.resolve({ reason: 'missing', status: 'refused' });
      }
      const entry = keptEntries[idx];
      if (action === 'discard') {
        keptEntries.splice(idx, 1);
        syncKeptSnapshot();
        notifyAll(keptListeners);
        emitEvent({
          data: { action, id },
          name: 'kept:resolved',
          type: 'kept',
        });
        return Promise.resolve({ status: 'discarded' });
      }

      const cap = readSyncCapability(editor);
      if (cap?.state?.readOnly || cachedStatus.decide === false) {
        return Promise.resolve({ reason: 'blocked', status: 'refused' });
      }

      let committed = false;
      const origin =
        action === 'suggest' ? 'sync:kept:suggest' : 'sync:kept:apply';
      const preview = entry.item.previewDocuments?.();
      try {
        if (entry.steps && entry.steps.length > 0) {
          const result = editor.applySteps(entry.steps, { origin });
          committed = result !== null;
        } else if (preview?.after) {
          editor.update.value.replace(preview.after);
          committed = true;
        } else if (entry.item.text) {
          const result = editor.tx(
            (tx) => {
              const count = editor.read.blockCount();
              tx.insertNodes([], count, [
                { children: [{ text: entry.item.text }], type: 'paragraph' },
              ]);
            },
            { origin }
          );
          committed = result !== null;
        } else {
          committed = true;
        }
      } catch {
        return Promise.resolve({ reason: 'stale', status: 'refused' });
      }

      if (!committed) {
        return Promise.resolve({ reason: 'failed', status: 'refused' });
      }

      keptEntries.splice(idx, 1);
      syncKeptSnapshot();
      notifyAll(keptListeners);
      flushOutboundToTransport();
      emitEvent({ data: { action, id }, name: 'kept:resolved', type: 'kept' });
      const seq = (readSyncCapability(editor)?.api?.getRevision() ?? 0) + 1;
      if (action === 'suggest') {
        return Promise.resolve({ seq, status: 'suggested' });
      }
      return Promise.resolve({ seq, status: 'applied' });
    },
    disconnect: disconnectImpl,
    getKeptItems: () => cachedKept,
    getRevision: () => readSyncCapability(editor)?.api?.getRevision() ?? 0,
    getStatus: () => {
      syncStatusCache(false);
      return cachedStatus;
    },
    kept: () => cachedKept,
    recover: () => {
      reconnectTransport('recovered', false);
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
    restart: () => reconnectTransport('restarted', true),
    setOnline: (online: boolean) => (online ? connectImpl() : disconnectImpl()),
    setPresenceFollow: (peer: string | null) => {
      localFollowTarget = peer;
      const selfPeer = readSyncCapability(editor)?.api?.getActorId() ?? 'local';
      if (peer === null) followers.delete(selfPeer);
      else followers.set(selfPeer, peer);
      emitPresence(
        'follow',
        { follow: localFollowTarget },
        { follow: localFollowTarget }
      );
      notifyAll(cursorListeners);
      notifySurfaceMap(viewportListeners);
    },
    setPresenceMeta: (meta: SyncPresenceMeta | null) => {
      localPresenceMeta = meta;
      emitPresence(
        'meta',
        { meta: localPresenceMeta },
        { meta: localPresenceMeta }
      );
      notifyAll(cursorListeners);
    },
    setPresencePointer: (pointer: SyncPresencePointer | null) => {
      localPointer = pointer;
      emitPresence(
        'pointer',
        { pointer: localPointer, surface: pointer?.surface },
        { pointer: localPointer }
      );
      notifySurfaceMap(pointerListeners, pointer?.surface);
    },
    setPresenceViewport: (viewport: SyncPresenceViewport | null) => {
      localViewport = viewport;
      emitPresence(
        'viewport',
        { surface: viewport?.surface, viewport: localViewport },
        { viewport: localViewport }
      );
      notifySurfaceMap(viewportListeners, viewport?.surface);
    },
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
    updatePresence: (meta: SyncPresenceMeta) => {
      localPresenceMeta = { ...localPresenceMeta, ...meta };
      emitPresence('meta', { meta: localPresenceMeta });
      notifyAll(cursorListeners);
    },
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
    disposed = true;
    clearRetryTimer();
    editorUnsub();
    detachTransportSubscriptions();
    if (syncedWaiters.size > 0) {
      const err = new Error(
        'Sync session disposed before flushing outbound work.'
      );
      for (const waiter of [...syncedWaiters]) {
        waiter.reject(err);
      }
      syncedWaiters.clear();
    }
    if (EDITOR_SYNC_API.get(editor)?.api === api) {
      EDITOR_SYNC_API.delete(editor);
    }
  };

  return { api, dispose };
}

function getOrCreateSyncEntryForEditor(
  editor: Editor,
  options?: SyncPluginOptions
): EditorSyncEntry {
  let entry = EDITOR_SYNC_API.get(editor);
  if (!entry) {
    entry = createEditorSyncEntry(editor, options);
    EDITOR_SYNC_API.set(editor, entry);
  }
  return entry;
}

function getOrCreateSyncApi(editor: Editor | null | undefined): SyncApi | null {
  if (!editor) return null;
  if (!readSyncCapability(editor)) return null;
  return getOrCreateSyncEntryForEditor(editor).api;
}

function createSyncReactOptionsCapability(
  options: SyncPluginOptions = {}
): CapabilitySlot<SyncPluginOptions> {
  return {
    createSessionState: (host) => {
      host.registerPort(SYNC_REACT_OPTIONS_PORT, options);
      return {
        state: options,
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: SYNC_REACT_OPTIONS_CAPABILITY_ID,
  };
}

const baseSyncReactPlugin = toReactPlugin(SyncPlugin);

type SyncReactMapper = (ctx: SyncReactMapContext) => SyncReactMappedConfig;

function renderMappedSlot(
  mappers: readonly SyncReactMapper[],
  slotName: 'afterEditable' | 'beforeEditable',
  slotProps: EditableSiblingProps
): ReactNode {
  const { editableRef, editor } = slotProps;
  if (!editor || mappers.length === 0) return null;
  const { api } = getOrCreateSyncEntryForEditor(editor);
  const rendered: ReactNode[] = [];
  for (const fn of mappers) {
    const node = fn({ api, editor }).slots?.[slotName]?.({ editableRef });
    if (node !== undefined && node !== null) rendered.push(node);
  }
  return rendered.length > 0 ? rendered : null;
}

function createSyncReactPlugin(mappers: readonly SyncReactMapper[] = []) {
  const configured = baseSyncReactPlugin.extend({
    activate: (ctx: Record<string, unknown>) => {
      const ed = ctx.editor as Editor | undefined;
      if (!ed) return;
      const entry = getOrCreateSyncEntryForEditor(
        ed,
        ctx.options as SyncPluginOptions | undefined
      );
      const onCleanup = ctx.onCleanup as ((fn: () => void) => void) | undefined;
      onCleanup?.(() => {
        entry.dispose();
      });
    },
    api: ({ editor, options }) => {
      const syncOpts = options as SyncPluginOptions | undefined;
      const getEntry = () => getOrCreateSyncEntryForEditor(editor, syncOpts);
      const getApi = () => getEntry().api;
      const getCtrl = () => readSyncCapability(editor)?.api;
      const mappedCache = new WeakMap<
        EditorSyncEntry,
        readonly SyncReactMappedConfig[]
      >();
      const getMappedConfigs = () => {
        const entry = getEntry();
        let cached = mappedCache.get(entry);
        if (!cached) {
          cached = mappers.map((fn) => fn({ api: entry.api, editor }));
          mappedCache.set(entry, cached);
        }
        return cached;
      };
      // Ensure initial entry exists for the initial session.
      getEntry();
      return {
        acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => {
          getCtrl()?.acknowledgeServerEnvelope(envelope);
        },
        applyRemoteEnvelope: (
          envelope: WireEnvelopeV4,
          cipher?: Parameters<SyncControllerApi['applyRemoteEnvelope']>[1]
        ) => getCtrl()?.applyRemoteEnvelope(envelope, cipher) ?? null,
        connect: () => getApi().connect?.(),
        decide: (id: string, action: SyncKeptAction) =>
          getApi().decide(id, action),
        disconnect: () => getApi().disconnect?.(),
        flushOutbound: () => getCtrl()?.flushOutbound() ?? [],
        getActorId: () => getCtrl()?.getActorId() ?? '',
        getCommittedLog: () => getCtrl()?.getCommittedLog() ?? [],
        getKeptItems: () => getApi().getKeptItems?.() ?? getApi().kept(),
        getMappedConfigs,
        getPendingOutbound: () => getCtrl()?.getPendingOutbound() ?? [],
        getPersistedState: () => getCtrl()?.getPersistedState() ?? null,
        getRevision: () => getApi().getRevision?.() ?? 0,
        getStatus: () => getApi().getStatus?.() ?? getApi().status(),
        kept: () => getApi().kept(),
        receiveRemote: (
          envelope: WireEnvelopeV4,
          cipher?: Parameters<SyncControllerApi['receiveRemote']>[1]
        ) => getCtrl()?.receiveRemote(envelope, cipher) ?? null,
        recover: () => getApi().recover(),
        remoteCursor: (peer: string) => getApi().remoteCursor(peer),
        remoteCursors: () => getApi().remoteCursors(),
        remoteFollowerIds: (targetPeer?: string) =>
          getApi().remoteFollowerIds(targetPeer),
        remotePointer: (peer: string, surface?: string) =>
          getApi().remotePointer(peer, surface),
        remotePointers: (surface?: string) => getApi().remotePointers(surface),
        remoteRecordSelection: (peer: string) =>
          getApi().remoteRecordSelection(peer),
        remoteRecordSelections: () => getApi().remoteRecordSelections(),
        remoteReservation: (peer: string) => getApi().remoteReservation(peer),
        remoteReservations: () => getApi().remoteReservations(),
        remoteSpotlightIds: (surface?: string) =>
          getApi().remoteSpotlightIds(surface),
        remoteViewport: (peer: string, surface?: string) =>
          getApi().remoteViewport(peer, surface),
        remoteViewports: (surface?: string) =>
          getApi().remoteViewports(surface),
        resolveKept: (id: string, action: SyncKeptAction) =>
          getApi().resolveKept?.(id, action) ?? getApi().decide(id, action),
        restart: () => getApi().restart(),
        selectiveUndoForActor: (actorId: string) =>
          getCtrl()?.selectiveUndoForActor(actorId) ?? false,
        setOnline: (online: boolean) => getApi().setOnline(online),
        setPresenceFollow: (peer: string | null) =>
          getApi().setPresenceFollow(peer),
        setPresenceMeta: (meta: SyncPresenceMeta | null) =>
          getApi().setPresenceMeta(meta),
        setPresencePointer: (pointer: SyncPresencePointer | null) =>
          getApi().setPresencePointer(pointer),
        setPresenceViewport: (viewport: SyncPresenceViewport | null) =>
          getApi().setPresenceViewport(viewport),
        status: () => getApi().status(),
        subscribeEvent: (listener: (event: SyncRoomEvent) => void) =>
          getApi().subscribeEvent(listener),
        subscribeKept: (listener: () => void) =>
          getApi().subscribeKept(listener),
        subscribeRemoteCursors: (listener: () => void) =>
          getApi().subscribeRemoteCursors(listener),
        subscribeRemotePointers: (listener: () => void, surface?: string) =>
          getApi().subscribeRemotePointers(listener, surface),
        subscribeRemoteViewports: (listener: () => void, surface?: string) =>
          getApi().subscribeRemoteViewports(listener, surface),
        subscribeStatus: (listener: () => void) =>
          getApi().subscribeStatus(listener),
        get syncApi() {
          return getApi();
        },
        updatePresence: (meta: SyncPresenceMeta) => {
          getApi().updatePresence?.(meta);
        },
        whenSynced: () => getApi().whenSynced(),
      };
    },
    capabilities: (options: unknown) => [
      createSyncReactOptionsCapability(
        options as SyncPluginOptions | undefined
      ),
    ],
    slots: {
      afterEditable: (slotProps: EditableSiblingProps) =>
        renderMappedSlot(mappers, 'afterEditable', slotProps),
      beforeEditable: (slotProps: EditableSiblingProps) =>
        renderMappedSlot(mappers, 'beforeEditable', slotProps),
    },
  });

  return Object.assign({}, configured, {
    __configured: true as const,
    create: (options?: SyncPluginOptions) =>
      Object.assign(
        {},
        configured.configure((options ?? {}) as ReactPluginConfigOptions),
        { key: configured.key }
      ),
    handle: configured.base,
    key: configured.key,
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

function toViewportRect(rect: {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
}): SyncViewportRect {
  return {
    bottom: rect.bottom,
    height: Math.max(0, rect.height),
    left: rect.left,
    right: rect.right,
    top: rect.top,
    width: Math.max(0, rect.width),
    x: rect.left,
    y: rect.top,
  };
}

function intersectRect(
  a: SyncViewportRect,
  b: SyncViewportRect
): SyncViewportRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right < left || bottom < top) return null;
  return {
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
    x: left,
    y: top,
  };
}

function mergeBoundingRects(
  rects: readonly SyncViewportRect[]
): SyncViewportRect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.left < left) ({ left } = r);
    if (r.top < top) ({ top } = r);
    if (r.right > right) ({ right } = r);
    if (r.bottom > bottom) ({ bottom } = r);
  }
  return {
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
    x: left,
    y: top,
  };
}

function findDomElementAtPath(
  rootEl: HTMLElement,
  path: readonly number[],
  editor?: Editor | null
): HTMLElement | null {
  const resolved = editor?.api?.dom?.resolveDOMNode?.(path);
  if (resolved instanceof HTMLElement) return resolved;

  let current: HTMLElement = rootEl;
  for (const idx of path) {
    let seen = 0;
    let found: HTMLElement | null = null;
    for (const child of Array.from(current.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute('data-widget-portal')) continue;
      if (child.getAttribute('data-editor-node') === 'element') {
        if (seen === idx) {
          found = child;
          break;
        }
        seen += 1;
      }
    }
    if (!found) {
      const fallback = current.children[idx];
      if (fallback instanceof HTMLElement) found = fallback;
      else return current === rootEl ? null : current;
    }
    current = found;
  }
  return current === rootEl ? null : current;
}

function collectOwnTextNodes(element: HTMLElement): Text[] {
  const out: Text[] = [];
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        out.push(child as Text);
      } else if (child.nodeType === 1) {
        const el = child as HTMLElement;
        if (
          el.getAttribute('data-editor-node') === 'element' ||
          el.hasAttribute('data-widget-portal') ||
          el.hasAttribute('data-foreign-surface')
        ) {
          continue;
        }
        walk(el);
      }
    }
  };
  walk(element);
  return out;
}

function resolveDomPoint(
  rootEl: HTMLElement,
  point: Point,
  editor?: Editor | null
): { readonly node: Node; readonly offset: number } | null {
  const blockPath =
    point.path.length > 1 ? point.path.slice(0, -1) : point.path;
  const leafIndex = point.path.length > 1 ? (point.path.at(-1) ?? 0) : 0;
  const blockEl = findDomElementAtPath(rootEl, blockPath, editor);
  if (!blockEl) return null;

  const textNodes = collectOwnTextNodes(blockEl);
  const textNode = textNodes[leafIndex] ?? textNodes[0];
  if (textNode) {
    const len = textNode.data.length;
    return {
      node: textNode,
      offset: Math.max(0, Math.min(point.offset, len)),
    };
  }
  return {
    node: blockEl,
    offset: Math.max(0, Math.min(point.offset, blockEl.childNodes.length)),
  };
}

function measureCaretRectAtPoint(
  doc: Document,
  rootEl: HTMLElement,
  point: Point,
  editor?: Editor | null
): SyncViewportRect | null {
  const resolved = resolveDomPoint(rootEl, point, editor);
  if (!resolved) return null;

  if (typeof doc.createRange === 'function') {
    try {
      const range = doc.createRange();
      range.setStart(resolved.node, resolved.offset);
      range.setEnd(resolved.node, resolved.offset);
      const clientRects =
        typeof range.getClientRects === 'function'
          ? Array.from(range.getClientRects())
          : [];
      const first =
        clientRects.find((r) => r.height > 0 || r.width > 0) ??
        (typeof range.getBoundingClientRect === 'function'
          ? range.getBoundingClientRect()
          : null);
      if (first && (first.height > 0 || first.width > 0)) {
        const h = Math.max(1, first.height);
        return {
          bottom: first.top + h,
          height: h,
          left: first.left,
          right: first.left + Math.max(2, first.width),
          top: first.top,
          width: Math.max(2, first.width),
          x: first.left,
          y: first.top,
        };
      }
    } catch {
      // Fall through to parent element rect.
    }
  }

  const hostEl =
    resolved.node.nodeType === 1
      ? (resolved.node as HTMLElement)
      : resolved.node.parentElement;
  if (hostEl && typeof hostEl.getBoundingClientRect === 'function') {
    const r = hostEl.getBoundingClientRect();
    if (r.height > 0 || r.width > 0 || r.top !== 0 || r.left !== 0) {
      const h = Math.max(1, r.height || 18);
      return {
        bottom: r.top + h,
        height: h,
        left: r.left,
        right: r.left + 2,
        top: r.top,
        width: 2,
        x: r.left,
        y: r.top,
      };
    }
  }
  return null;
}

export function useSyncRemoteCursorGeometry(
  peer: string,
  options: UseSyncRemoteCursorGeometryOptions
): SyncRangeGeometry | null {
  const cursor = useSyncRemoteCursor(peer, options.editor);
  const el = options.editableRef.current;
  if (!cursor || !cursor.selection || !el) return null;

  const doc = el.ownerDocument;
  const clipRect = toViewportRect(el.getBoundingClientRect());
  const { anchor, focus } = cursor.selection;

  let rects: SyncViewportRect[] = [];
  if (doc && typeof doc.createRange === 'function') {
    const startDom = resolveDomPoint(el, anchor, options.editor);
    const endDom = resolveDomPoint(el, focus, options.editor);
    if (startDom && endDom) {
      try {
        const range = doc.createRange();
        const cmp =
          startDom.node === endDom.node
            ? startDom.offset - endDom.offset
            : startDom.node.compareDocumentPosition(endDom.node) & 2
              ? 1
              : -1;
        if (cmp <= 0) {
          range.setStart(startDom.node, startDom.offset);
          range.setEnd(endDom.node, endDom.offset);
        } else {
          range.setStart(endDom.node, endDom.offset);
          range.setEnd(startDom.node, startDom.offset);
        }
        const rawRects =
          typeof range.getClientRects === 'function'
            ? Array.from(range.getClientRects())
            : [];
        rects = rawRects
          .filter((r) => r.width > 0 || r.height > 0)
          .map(toViewportRect);
        if (
          rects.length === 0 &&
          typeof range.getBoundingClientRect === 'function'
        ) {
          const b = range.getBoundingClientRect();
          if (b.width > 0 || b.height > 0) {
            rects = [toViewportRect(b)];
          }
        }
      } catch {
        rects = [];
      }
    }
  }

  const lastRect = rects.at(-1);
  const focusRect =
    (doc ? measureCaretRectAtPoint(doc, el, focus, options.editor) : null) ??
    (lastRect
      ? {
          bottom: lastRect.bottom,
          height: Math.max(1, lastRect.height),
          left: lastRect.right,
          right: lastRect.right + 2,
          top: lastRect.top,
          width: 2,
          x: lastRect.right,
          y: lastRect.top,
        }
      : {
          bottom: clipRect.top + Math.max(1, clipRect.height || 18),
          height: Math.max(1, clipRect.height || 18),
          left: clipRect.left,
          right: clipRect.left + 2,
          top: clipRect.top,
          width: 2,
          x: clipRect.left,
          y: clipRect.top,
        });

  if (rects.length === 0) {
    rects = [focusRect];
  }

  const boundingRect = mergeBoundingRects(rects);
  const clippedRects = rects
    .map((r) => intersectRect(r, clipRect))
    .filter((r): r is SyncViewportRect => r !== null);
  const clippedFocus = intersectRect(focusRect, clipRect);
  const visible: SyncRangeRects | null =
    clippedRects.length > 0 || clippedFocus !== null
      ? {
          boundingRect:
            clippedRects.length > 0
              ? mergeBoundingRects(clippedRects)
              : (clippedFocus ?? boundingRect),
          focusRect: clippedFocus,
          rects: clippedRects,
        }
      : null;

  return {
    boundingRect,
    clipRect,
    focusRect,
    rects,
    visible,
  };
}

function useSyncSubscribe(
  api: SyncApi | null,
  channel: 'cursors' | 'pointers' | 'viewports',
  surface?: string
) {
  return useCallback(
    (onChange: () => void) => {
      if (!api) return emptySubscribe(onChange);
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

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  applyStepsToValue,
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  type CapabilitySlot,
  cloneValue,
  createPortToken,
  type Descendant,
  type Editor,
  HOOK_ON_COMMIT,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  sameValue,
  type Step,
} from '../../../core';
import {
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
  type SyncStatus,
  type SyncTransport,
  type WireEnvelopeV4,
} from '../../../sync';
import {
  type EditableSiblingProps,
  getEditorRuntimeOwner,
  type ReactPluginConfigOptions,
  toReactPlugin,
  useOptionalEditor,
} from '../../react';

/** Viewport rectangle coordinates for collaborative cursor and range overlays. */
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

/** Bounding rectangle, focus caret, and line boxes for a remote selection range. */
export interface SyncRangeRects {
  readonly boundingRect: SyncViewportRect;
  readonly focusRect: SyncViewportRect | null;
  readonly rects: readonly SyncViewportRect[];
}

/** Remote selection rectangles paired with container clip bounds and visible subset. */
export interface SyncRangeGeometry extends SyncRangeRects {
  readonly clipRect: SyncViewportRect | null;
  readonly visible: SyncRangeRects | null;
}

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

/** Context passed to custom sync React mapping callbacks with editor and sync API. */
export interface SyncReactMapContext {
  readonly api: SyncApi;
  readonly editor: Editor;
}

/** Context providing decoration metadata to sync decoration attribute mappers. */
export interface SyncReactDecorationContext {
  readonly decoration: Readonly<{
    attributes?: Readonly<Record<string, unknown>>;
    key: string;
  }>;
}

/** Context providing the editable ref to sync before/after editable slot renderers. */
export interface SyncReactSlotContext {
  readonly editableRef: RefObject<HTMLDivElement | null>;
}

/** Decorations and editable slot overrides returned by sync React configuration mappers. */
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
const EMPTY_REMOTE_CURSORS: readonly SyncRemoteCursor[] = Object.freeze([]);
const EMPTY_REMOTE_POINTERS: readonly SyncRemotePointer[] = Object.freeze([]);
const EMPTY_REMOTE_RECORD_SELECTIONS: readonly SyncRemoteRecordSelection[] =
  Object.freeze([]);
const EMPTY_REMOTE_RESERVATIONS: readonly SyncRemoteReservation[] =
  Object.freeze([]);
const EMPTY_REMOTE_VIEWPORTS: readonly SyncRemoteViewport[] = Object.freeze([]);
const DEFAULT_SYNC_STATUS: SyncStatus = Object.freeze({
  access: 'edit',
  connection: 'offline',
  decide: true,
  stalled: false,
  unsent: 0,
  version: null,
});
const CONFINED_SYNC_STATUS: SyncStatus = Object.freeze({
  access: 'read',
  connection: 'offline',
  decide: false,
  stalled: false,
  unsent: 0,
  version: null,
});
const noop = () => {};
const noopUnsub = () => noop;
const CONFINED_SYNC_API: SyncApi = Object.freeze({
  connect: noop,
  decide: () =>
    Promise.resolve({ reason: 'blocked', status: 'refused' } as const),
  disconnect: noop,
  getKeptItems: () => EMPTY_SYNC_KEPT,
  getRevision: () => 0,
  getStatus: () => CONFINED_SYNC_STATUS,
  kept: () => EMPTY_SYNC_KEPT,
  recover: () => Promise.resolve(),
  remoteCursor: () => null,
  remoteCursors: () => EMPTY_REMOTE_CURSORS,
  remoteFollowerIds: () => EMPTY_STRING_IDS,
  remotePointer: () => null,
  remotePointers: () => EMPTY_REMOTE_POINTERS,
  remoteRecordSelection: () => null,
  remoteRecordSelections: () => EMPTY_REMOTE_RECORD_SELECTIONS,
  remoteReservation: () => null,
  remoteReservations: () => EMPTY_REMOTE_RESERVATIONS,
  remoteSpotlightIds: () => EMPTY_STRING_IDS,
  remoteViewport: () => null,
  remoteViewports: () => EMPTY_REMOTE_VIEWPORTS,
  resolveKept: () => false,
  restart: noop,
  setOnline: noop,
  setPresenceFollow: noop,
  setPresenceMeta: noop,
  setPresencePointer: noop,
  setPresenceViewport: noop,
  status: () => CONFINED_SYNC_STATUS,
  subscribeEvent: noopUnsub,
  subscribeKept: noopUnsub,
  subscribeRemoteCursors: noopUnsub,
  subscribeRemotePointers: noopUnsub,
  subscribeRemoteViewports: noopUnsub,
  subscribeStatus: noopUnsub,
  updatePresence: noop,
  whenSynced: () => Promise.resolve(),
});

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

function resolveRootEditor(editor: Editor): Editor | null {
  try {
    return getEditorRuntimeOwner(editor);
  } catch {
    return null;
  }
}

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
  readonly onEvent?: (listener: (event: SyncRoomEvent) => void) => () => void;
  readonly onPresence?: (listener: (frame: unknown) => void) => () => void;
  readonly sendPresence?: (frame: Readonly<Record<string, unknown>>) => void;
  readonly subscribeStatus?: (listener: () => void) => () => void;
};

interface InternalKeptEntry {
  readonly item: SyncKeptItem;
  readonly steps?: readonly Step[];
}

function readSyncController(editor: Editor): SyncControllerApi | null {
  return editor.getPort(SYNC_INTERNAL_PORT) ?? null;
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

const MAX_KEPT_PREVIEW_CHARS = 160;

function collectPlainNodeText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (Array.isArray(rec.children)) {
    return rec.children.map(collectPlainNodeText).join('');
  }
  return '';
}

function collectPlainNodeLines(node: unknown, lines: string[]): void {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') {
    if (rec.text.length > 0) lines.push(rec.text);
    return;
  }
  if (!Array.isArray(rec.children)) return;
  if (
    rec.children.some(
      (child) =>
        child &&
        typeof child === 'object' &&
        typeof (child as Record<string, unknown>).text === 'string'
    )
  ) {
    const inlineText = collectPlainNodeText(node);
    if (inlineText.length > 0) lines.push(inlineText);
    return;
  }
  for (const child of rec.children) {
    collectPlainNodeLines(child, lines);
  }
}

function extractStepsText(steps: readonly Step[]): string {
  if (steps.length === 0) return '';
  const lines: string[] = [];
  let activeKey: string | null = null;
  let activeEndOffset: number | null = null;
  let activeParts: string[] = [];

  const flushActive = () => {
    if (activeParts.length > 0) {
      lines.push(activeParts.join(''));
      activeParts = [];
    }
    activeKey = null;
    activeEndOffset = null;
  };

  for (const step of steps) {
    if (step.kind === 'spliceText') {
      if (step.removed.length > 0) {
        flushActive();
      }
      if (step.insert.length === 0) {
        continue;
      }
      const targetKey = `${step.root ?? ''}::${step.path.join('.')}`;
      if (
        activeKey !== null &&
        (activeKey !== targetKey ||
          (activeEndOffset !== null && step.offset !== activeEndOffset))
      ) {
        flushActive();
      }
      activeKey = targetKey;
      activeParts.push(step.insert);
      activeEndOffset = step.offset + step.insert.length;
    } else if (step.kind === 'spliceChildren') {
      flushActive();
      for (const node of step.insert) {
        collectPlainNodeLines(node, lines);
      }
    } else if (
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes' ||
      step.kind === 'setLeafMarks'
    ) {
      flushActive();
    }
  }
  flushActive();
  return lines.join('\n');
}

function clipKeptPreview(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_KEPT_PREVIEW_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_KEPT_PREVIEW_CHARS - 3).trimEnd()}...`;
}

function createEditorSyncEntry(
  editor: Editor,
  hub: EditorSyncHub,
  explicitOptions?: SyncPluginOptions
): EditorSyncEntry {
  const {
    cursorListeners,
    eventListeners,
    keptListeners,
    pointerListeners,
    statusListeners,
    viewportListeners,
  } = hub;

  const fallbackKeptEntries: InternalKeptEntry[] = [];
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
  let flushEpoch = 0;
  let inFlightEpoch: number | null = null;
  let awaitingHeadKey: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveTransientFailures = 0;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const bumpFlushEpoch = () => {
    flushEpoch += 1;
    inFlightEpoch = null;
    awaitingHeadKey = null;
    clearRetryTimer();
  };

  const getTransport = (): ExtendedSyncTransport | undefined =>
    resolveSyncOptions(editor, explicitOptions).transport;

  const controllerOwnsTransport = (): boolean => {
    const ctrl = readSyncController(editor);
    const transport = getTransport();
    if (!ctrl || !transport) return false;
    const syncEntryOpts = editor.kit?.pluginsByKey?.get('sync')?.options as
      | SyncPluginOptions
      | undefined;
    return syncEntryOpts?.transport === transport;
  };

  let transportEnvelopeUnsub: (() => void) | null = null;
  let transportEventUnsub: (() => void) | null = null;
  let transportPresenceUnsub: (() => void) | null = null;
  let transportStatusUnsub: (() => void) | null = null;
  let ctrlEventUnsub: (() => void) | null = null;
  let ctrlStatusUnsub: (() => void) | null = null;
  let ctrlKeptUnsub: (() => void) | null = null;

  let boundCtrl: SyncControllerApi | null = readSyncController(editor);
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
  let localPresenceMeta: SyncPresenceMeta | null = null;
  let localPresenceFollow: string | null = null;
  const localPresencePointers = new Map<string, SyncPresencePointer>();
  const localPresenceViewports = new Map<string, SyncPresenceViewport>();
  const knownRemotePeers = new Set<string>();
  const pendingSnapshots = new Map<
    string,
    { readonly env: WireEnvelopeV4; readonly text: string }
  >();

  const computeStatus = (): SyncStatus => {
    const ctrl = readSyncController(editor);
    const transport = getTransport();
    const tStatus = transport?.getStatus?.();
    const cStatus = ctrl?.status?.();
    const rev = ctrl ? ctrl.getRevision() : (tStatus?.version ?? null);
    const unsent = ctrl
      ? ctrl.getPendingOutbound().length
      : (tStatus?.unsent ?? 0);
    const peer = cStatus?.peer ?? (ctrl ? ctrl.getActorId() : tStatus?.peer);
    const readOnly = ctrl?.isReadOnly() ?? false;
    const effectiveConnection =
      cStatus && (controllerOwnsTransport() || !transport)
        ? cStatus.connection
        : tStatus && connection !== 'offline'
          ? tStatus.connection
          : connection;
    const access =
      cStatus?.access ?? tStatus?.access ?? (readOnly ? 'read' : 'edit');
    const decide =
      cStatus?.decide ??
      tStatus?.decide ??
      (!readOnly && access !== 'read' && access !== 'none');
    const stalled = cStatus?.stalled ?? tStatus?.stalled ?? false;
    const stoppedReason =
      effectiveConnection === 'stopped'
        ? (cStatus?.stoppedReason ?? tStatus?.stoppedReason)
        : undefined;
    return Object.freeze({
      access,
      connection: effectiveConnection,
      decide,
      ...(peer ? { peer } : {}),
      stalled,
      ...(stoppedReason ? { stoppedReason } : {}),
      unsent,
      version: rev,
    });
  };

  let cachedStatus: SyncStatus = computeStatus();
  let cachedKept: readonly SyncKeptItem[] = boundCtrl
    ? boundCtrl.kept()
    : EMPTY_SYNC_KEPT;

  const syncKeptSnapshot = () => {
    const ctrl = readSyncController(editor);
    if (ctrl) {
      cachedKept = ctrl.kept();
      return;
    }
    cachedKept =
      fallbackKeptEntries.length === 0
        ? EMPTY_SYNC_KEPT
        : Object.freeze(fallbackKeptEntries.map((entry) => entry.item));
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
    const ctrl = readSyncController(editor);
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

  const extractMeta = (
    frame: Record<string, unknown>
  ): SyncPresenceMeta | undefined =>
    typeof frame.meta === 'object' && frame.meta !== null
      ? (frame.meta as SyncPresenceMeta)
      : undefined;

  const clearRemotePresence = () => {
    const hadCursors =
      cursors.size > 0 ||
      reservations.size > 0 ||
      recordSelections.size > 0 ||
      followers.size > 0;
    const hadPointers = pointers.size > 0;
    const hadViewports = viewports.size > 0;
    cursors.clear();
    reservations.clear();
    recordSelections.clear();
    followers.clear();
    pointers.clear();
    viewports.clear();
    knownRemotePeers.clear();
    if (hadCursors) notifyAll(cursorListeners);
    if (hadPointers) {
      for (const set of pointerListeners.values()) notifyAll(set);
    }
    if (hadViewports || hadCursors) {
      for (const set of viewportListeners.values()) notifyAll(set);
    }
  };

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
      knownRemotePeers.delete(peer);
      cursors.delete(peer);
      reservations.delete(peer);
      recordSelections.delete(peer);
      followers.delete(peer);
      notifyAll(cursorListeners);
      removePeerSurfaceEntries(pointers, pointerListeners, peer);
      removePeerSurfaceEntries(viewports, viewportListeners, peer);
      return true;
    }

    if (peer && !knownRemotePeers.has(peer)) {
      knownRemotePeers.add(peer);
      if (
        localPresencePointers.size > 0 ||
        localPresenceViewports.size > 0 ||
        localPresenceFollow !== null
      ) {
        republishLocalPresence();
      }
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

    const upsertSurface = <TVal extends { readonly surface?: string }, TEntry>(
      map: Map<string, TEntry>,
      listeners: Map<string, Set<() => void>>,
      val: TVal | null | undefined,
      wrap: (v: TVal, peerId: string) => TEntry
    ) => {
      if (!peer) return false;
      const surface =
        typeof frame.surface === 'string' ? frame.surface : val?.surface;
      const key = surfaceKey(peer, surface);
      if (!val) {
        if (!surface) {
          removePeerSurfaceEntries(map, listeners, peer);
          return true;
        }
        map.delete(key);
      } else {
        map.set(
          key,
          wrap(
            surface !== undefined && val.surface === undefined
              ? { ...val, surface }
              : val,
            peer
          )
        );
      }
      notifySurfaceMap(listeners, surface);
      return true;
    };

    if (kind === 'pointer' || (peer && 'pointer' in frame)) {
      return upsertSurface(
        pointers,
        pointerListeners,
        frame.pointer as SyncPresencePointer | null | undefined,
        (pointer, peerId) => ({
          actor,
          meta: extractMeta(frame),
          peer: peerId,
          pointer,
        })
      );
    }

    if (kind === 'viewport' || (peer && 'viewport' in frame)) {
      return upsertSurface(
        viewports,
        viewportListeners,
        frame.viewport as SyncPresenceViewport | null | undefined,
        (viewport, peerId) => ({
          actor,
          meta: extractMeta(frame),
          peer: peerId,
          viewport,
        })
      );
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

  const recordPendingSnapshots = (ctrl: SyncControllerApi | null) => {
    if (!ctrl) return;
    const pendingList = ctrl.getPendingOutbound();
    const liveKeys = new Set<string>();
    for (const env of pendingList) {
      const key = `${env.actorId}:${env.clientSeq}`;
      liveKeys.add(key);
      if (
        env.encryptedPayload === undefined &&
        Array.isArray(env.steps) &&
        env.steps.length > 0
      ) {
        pendingSnapshots.set(key, {
          env: cloneValue(env),
          text: extractStepsText(env.steps),
        });
      }
    }
    for (const key of [...pendingSnapshots.keys()]) {
      if (!liveKeys.has(key)) {
        pendingSnapshots.delete(key);
      }
    }
  };

  const detectWipedPendingConflicts = (ctrl: SyncControllerApi | null) => {
    if (!ctrl || pendingSnapshots.size === 0) return;
    const pendingList = [...ctrl.getPendingOutbound()];
    for (const pending of pendingList) {
      if (pending.encryptedPayload !== undefined) continue;
      if (Array.isArray(pending.steps) && pending.steps.length > 0) continue;
      const key = `${pending.actorId}:${pending.clientSeq}`;
      const saved = pendingSnapshots.get(key);
      if (!saved || saved.env.steps.length === 0) continue;
      pendingSnapshots.delete(key);
      try {
        ctrl.rejectPendingEnvelope(pending.actorId, pending.clientSeq);
      } catch {
        // Ignore if already removed.
      }
      const stepsCopy = cloneValue(saved.env.steps);
      const preview = clipKeptPreview(saved.text) || 'Conflicting edit';
      pushKeptItem(
        {
          createdAt: Date.now(),
          exportChange: () => ({
            actorId: saved.env.actorId,
            clientSeq: saved.env.clientSeq,
            steps: stepsCopy,
          }),
          id: `kept:${key}`,
          preview,
          previewDocuments: () => {
            const before = cloneValue(editor.read.value());
            try {
              const after = applyStepsToValue(before, stepsCopy);
              return sameValue(before, after) ? null : { after, before };
            } catch {
              return null;
            }
          },
          reason: { kind: 'conflict' },
          text: saved.text,
        },
        stepsCopy
      );
    }
  };

  const handleInboundEnvelope = (raw: unknown) => {
    if (disposed) return;
    if (handlePresenceFrame(raw)) return;
    if (!isWireEnvelopeV4(raw)) return;
    const ctrl = readSyncController(editor);
    if (!ctrl) return;
    try {
      const isPendingOwn = ctrl
        .getPendingOutbound()
        .some(
          (pending) =>
            pending.actorId === raw.actorId &&
            pending.clientSeq === raw.clientSeq
        );
      if (isPendingOwn) {
        ctrl.acknowledgeServerEnvelope(raw);
      } else {
        ctrl.applyRemoteEnvelope(raw);
      }
    } catch {
      // Ignore malformed/duplicate server envelopes while keeping status fresh.
    }
    detectWipedPendingConflicts(ctrl);
    recordPendingSnapshots(ctrl);
    const nextHead = ctrl.getPendingOutbound()[0];
    const nextKey = nextHead
      ? `${nextHead.actorId}:${nextHead.clientSeq}`
      : null;
    if (awaitingHeadKey !== null && nextKey !== awaitingHeadKey) {
      awaitingHeadKey = null;
    }
    refreshStatus();
    if (nextKey !== null && nextKey !== awaitingHeadKey) {
      flushOutboundToTransport();
    }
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
    capApi: SyncControllerApi,
    key: string
  ) => {
    let result: Readonly<{ rejected: boolean; steps: readonly Step[] }>;
    try {
      result = capApi.rejectPendingEnvelope(env.actorId, env.clientSeq);
    } catch {
      return;
    }
    if (!result.rejected) return;

    const reasonText = typeof rec.reason === 'string' ? rec.reason : 'refused';
    const stepsCopy = cloneValue(result.steps);
    const stepsText = extractStepsText(stepsCopy);
    const preview = clipKeptPreview(stepsText) || reasonText;
    pendingSnapshots.delete(key);
    pushKeptItem(
      {
        createdAt: Date.now(),
        exportChange: () => ({
          actorId: env.actorId,
          clientSeq: env.clientSeq,
          steps: stepsCopy,
        }),
        id: typeof rec.id === 'string' ? rec.id : `kept:${key}`,
        preview,
        ...(stepsCopy.length > 0
          ? {
              previewDocuments: () => {
                const before = cloneValue(editor.read.value());
                try {
                  const after = applyStepsToValue(before, stepsCopy);
                  return sameValue(before, after) ? null : { after, before };
                } catch {
                  return null;
                }
              },
            }
          : {}),
        reason: {
          ...(typeof rec.code === 'string' && rec.code.length > 0
            ? { code: rec.code }
            : {}),
          kind: 'refused',
          reason: reasonText,
        },
        text: stepsText,
      },
      stepsCopy
    );
  };

  const flushOutboundToTransport = () => {
    if (controllerOwnsTransport()) return;
    if (
      disposed ||
      inFlightEpoch === flushEpoch ||
      retryTimer !== null ||
      connection !== 'connected'
    ) {
      return;
    }
    const transport = getTransport();
    const ctrl = readSyncController(editor);
    if (!transport || typeof transport.send !== 'function' || !ctrl) return;

    const head = ctrl.getPendingOutbound()[0];
    if (!head) {
      awaitingHeadKey = null;
      return;
    }

    const key = `${head.actorId}:${head.clientSeq}`;
    if (awaitingHeadKey === key) return;

    const originatingCtrl = ctrl;
    const sendEpoch = flushEpoch;
    inFlightEpoch = sendEpoch;

    Promise.resolve(transport.send(head))
      .then((response) => {
        if (disposed || sendEpoch !== flushEpoch) return;
        inFlightEpoch = null;
        const currentCtrl = readSyncController(editor);
        if (!currentCtrl || currentCtrl !== originatingCtrl) return;
        const ackEnv = (target: WireEnvelopeV4) => {
          try {
            currentCtrl.acknowledgeServerEnvelope(target);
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
              handlePermanentRejection(head, rec, currentCtrl, key);
            }
          } else if (isWireEnvelopeV4(rec.committed)) {
            consecutiveTransientFailures = 0;
            ackEnv(rec.committed);
          } else if (isWireEnvelopeV4(rec.envelope)) {
            consecutiveTransientFailures = 0;
            ackEnv(rec.envelope);
          } else if (rec.accepted === true || rec.ok === true) {
            consecutiveTransientFailures = 0;
            ackEnv({
              actorId: head.actorId,
              baseRevision: head.baseRevision,
              clientSeq: head.clientSeq,
              ...(typeof rec.revision === 'number'
                ? { revision: rec.revision }
                : {}),
              steps: [],
              timestamp: head.timestamp,
              version: 4,
            });
          }
        }
        refreshStatus();
        if (!scheduledRetry) {
          const nextHead = currentCtrl.getPendingOutbound()[0];
          const nextKey = nextHead
            ? `${nextHead.actorId}:${nextHead.clientSeq}`
            : null;
          if (nextKey === key) {
            awaitingHeadKey = key;
          } else {
            awaitingHeadKey = null;
            if (nextKey !== null) {
              flushOutboundToTransport();
            }
          }
        }
      })
      .catch(() => {
        if (disposed || sendEpoch !== flushEpoch) return;
        inFlightEpoch = null;
        awaitingHeadKey = null;
        if (readSyncController(editor) !== originatingCtrl) return;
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
    if (
      !controllerOwnsTransport() &&
      !transportEventUnsub &&
      typeof transport.onEvent === 'function'
    ) {
      transportEventUnsub = transport.onEvent((event) => {
        if (!disposed) emitEvent(event);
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
        if (connection === 'offline' || connection === 'stopped') {
          clearRemotePresence();
        }
        refreshStatus();
        if (connection === 'connected') {
          flushOutboundToTransport();
          republishLocalPresence();
        }
      });
    }
  };

  const detachTransportSubscriptions = () => {
    transportEnvelopeUnsub?.();
    transportEnvelopeUnsub = null;
    transportEventUnsub?.();
    transportEventUnsub = null;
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
        clearRemotePresence();
      }
      refreshStatus();
      if (connection === 'connected' && prevConnection !== 'connected') {
        republishLocalPresence();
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
    const nextCtrl = readSyncController(editor);
    if (nextCtrl === boundCtrl) return;
    boundCtrl = nextCtrl;
    attachCtrlSubscriptions(boundCtrl);
    bumpFlushEpoch();
    consecutiveTransientFailures = 0;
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
    const ctrl = readSyncController(editor);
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
  const emitPresence = (
    kind: string,
    payload: Readonly<Record<string, unknown>>,
    eventData?: Readonly<Record<string, unknown>>
  ) => {
    const selfPeer = readSyncController(editor)?.getActorId() ?? 'local';
    sendPresenceFrame({ actor: selfPeer, kind, peer: selfPeer, ...payload });
    if (eventData) {
      emitEvent({
        data: eventData,
        name: `presence:${kind}`,
        type: 'presence',
      });
    }
  };
  const republishLocalPresence = () => {
    for (const pointer of localPresencePointers.values()) {
      emitPresence('pointer', { pointer, surface: pointer.surface });
    }
    for (const viewport of localPresenceViewports.values()) {
      emitPresence('viewport', { surface: viewport.surface, viewport });
    }
    if (localPresenceFollow !== null) {
      emitPresence('follow', { follow: localPresenceFollow });
    }
  };
  const resolveKeptItem = (id: string, action: SyncKeptAction): boolean => {
    const ctrl = readSyncController(editor);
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

  const connectImpl = () => {
    const ctrl = readSyncController(editor);
    const transport = getTransport();
    hub.desiredConnected = true;
    awaitingHeadKey = null;
    boundTransport = transport;
    attachTransportSubscriptions();
    if (ctrl) {
      ctrl.setOnline(true);
    } else {
      transport?.connect?.();
    }
    const tStatus = transport?.getStatus?.();
    connection =
      ctrl && controllerOwnsTransport()
        ? ctrl.status().connection
        : tStatus
          ? tStatus.connection
          : transport
            ? 'connecting'
            : 'connected';
    refreshStatus();
    if (!ctrl) {
      flushOutboundToTransport();
    }
    emitEvent({ name: 'connected', type: 'status' });
  };

  const disconnectImpl = () => {
    const ctrl = readSyncController(editor);
    const transport = getTransport();
    hub.desiredConnected = false;
    connection = 'offline';
    bumpFlushEpoch();
    consecutiveTransientFailures = 0;
    detachTransportSubscriptions();
    clearRemotePresence();
    if (ctrl) {
      ctrl.setOnline(false);
    } else {
      transport?.disconnect?.();
    }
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
    const ctrl = readSyncController(editor);
    const transport = getTransport();
    hub.desiredConnected = true;
    bumpFlushEpoch();
    consecutiveTransientFailures = 0;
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
    const tStatus = transport?.getStatus?.();
    connection =
      ctrl && controllerOwnsTransport()
        ? ctrl.status().connection
        : tStatus
          ? tStatus.connection
          : transport
            ? 'connecting'
            : 'connected';
    refreshStatus();
    if (!ctrl) {
      flushOutboundToTransport();
    }
    emitEvent({ name: eventName, type: 'status' });
  };

  if (boundCtrl) {
    attachCtrlSubscriptions(boundCtrl);
    for (const c of boundCtrl.remoteCursors()) {
      cursors.set(c.peer, c);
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
    if (cachedStatus.connection === 'stopped') {
      return Promise.resolve({ reason: 'stopped', status: 'refused' });
    }

    const ctrl = readSyncController(editor);
    if (
      viewEditor.read.view.isReadOnly() ||
      ctrl?.isReadOnly() ||
      cachedStatus.access === 'read'
    ) {
      return Promise.resolve({ reason: 'blocked', status: 'refused' });
    }

    const entry = ctrl
      ? ctrl.getKeptEntry(id)
      : (fallbackKeptEntries.find((candidate) => candidate.item.id === id) ??
        null);
    if (!entry) {
      return Promise.resolve({ reason: 'missing', status: 'refused' });
    }
    if (action === 'discard') {
      resolveKeptItem(id, action);
      return Promise.resolve({ status: 'discarded' });
    }

    if (action === 'apply' && cachedStatus.access === 'suggest') {
      return Promise.resolve({ reason: 'blocked', status: 'refused' });
    }

    const authoredPort:
      | (AuthoredPolicyPortApi & {
          readonly withViewAuthored?: <T>(
            view: { readonly intent: 'direct' | 'edit' | 'propose' },
            fn: () => T
          ) => T;
        })
      | undefined = viewEditor.getPort(AuthoredPolicyPort);

    if (action === 'apply' && authoredPort?.getMode() === 'suggesting') {
      return Promise.resolve({ reason: 'suggesting', status: 'refused' });
    }
    const withViewAuthored =
      typeof authoredPort?.withViewAuthored === 'function'
        ? authoredPort.withViewAuthored.bind(authoredPort)
        : null;
    if (action === 'suggest' && !withViewAuthored) {
      return Promise.resolve({ reason: 'suggesting', status: 'refused' });
    }

    const runForAction = (fn: () => boolean): boolean => {
      if (action !== 'suggest') return fn();
      if (!withViewAuthored) return false;
      return withViewAuthored({ intent: 'propose' }, fn);
    };

    let committed = false;
    const origin =
      action === 'suggest' ? 'sync:kept:suggest' : 'sync:kept:apply';
    const preview = entry.item.previewDocuments?.();
    try {
      if (entry.steps && entry.steps.length > 0) {
        if (action === 'suggest') {
          const replaySteps = entry.steps;
          committed = runForAction(() => {
            const result = editor.tx(
              (tx) => {
                for (const step of replaySteps) {
                  tx.pushStep(step);
                }
              },
              { origin }
            );
            return result !== null;
          });
        } else {
          const result = editor.applySteps(entry.steps, { origin });
          committed = result !== null;
        }
      } else if (preview?.after) {
        committed = runForAction(() => {
          const result = editor.tx(
            (tx) => {
              tx.value.replace(preview.after);
            },
            { origin }
          );
          return result !== null;
        });
      } else if (entry.item.text) {
        committed = runForAction(() => {
          const result = editor.tx(
            (tx) => {
              const count = editor.read.blockCount();
              tx.insertNodes([], count, [
                { children: [{ text: entry.item.text }], type: 'paragraph' },
              ]);
            },
            { origin }
          );
          return result !== null;
        });
      } else {
        committed = action !== 'suggest';
      }
    } catch {
      return Promise.resolve({ reason: 'stale', status: 'refused' });
    }

    if (!committed) {
      return Promise.resolve({ reason: 'failed', status: 'refused' });
    }

    resolveKeptItem(id, action);
    flushOutboundToTransport();
    const seq = (readSyncController(editor)?.getRevision() ?? 0) + 1;
    return Promise.resolve({
      seq,
      status: action === 'suggest' ? 'suggested' : 'applied',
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
    getRevision: () => readSyncController(editor)?.getRevision() ?? 0,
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
    remoteCursor: (peer: string) => cursors.get(peer) ?? null,
    remoteCursors: () => [...cursors.values()],
    remoteFollowerIds: (targetPeer?: string) => {
      const resolvedTarget =
        targetPeer ?? readSyncController(editor)?.getActorId() ?? null;
      return [...followers.entries()]
        .filter(
          ([, target]) => resolvedTarget === null || target === resolvedTarget
        )
        .map(([followerPeer]) => followerPeer);
    },
    remotePointer: (peer: string, surface?: string) =>
      pointers.get(surfaceKey(peer, surface)) ?? null,
    remotePointers: (surface?: string) =>
      [...pointers.values()].filter(
        (item) => surface === undefined || item.pointer.surface === surface
      ),
    remoteRecordSelection: (peer: string) => recordSelections.get(peer) ?? null,
    remoteRecordSelections: () => [...recordSelections.values()],
    remoteReservation: (peer: string) => reservations.get(peer) ?? null,
    remoteReservations: () => [...reservations.values()],
    remoteSpotlightIds: (surface?: string) =>
      [...viewports.values()]
        .filter(
          (item) =>
            item.viewport.spotlight &&
            (surface === undefined || item.viewport.surface === surface)
        )
        .map((item) => item.peer),
    remoteViewport: (peer: string, surface?: string) =>
      viewports.get(surfaceKey(peer, surface)) ?? null,
    remoteViewports: (surface?: string) =>
      [...viewports.values()].filter(
        (item) => surface === undefined || item.viewport.surface === surface
      ),
    resolveKept: resolveKeptItem,
    restart: () => reconnectTransport('restarted', true),
    setOnline: (online: boolean) => (online ? connectImpl() : disconnectImpl()),
    setPresenceFollow: (peer: string | null) => {
      localPresenceFollow = peer;
      const selfPeer = readSyncController(editor)?.getActorId() ?? 'local';
      if (peer === null) followers.delete(selfPeer);
      else followers.set(selfPeer, peer);
      emitPresence('follow', { follow: peer }, { follow: peer });
      notifyAll(cursorListeners);
      notifySurfaceMap(viewportListeners);
    },
    setPresenceMeta: (meta: SyncPresenceMeta | null) => {
      localPresenceMeta = meta;
      const ctrl = readSyncController(editor);
      if (ctrl && controllerOwnsTransport()) {
        ctrl.setPresenceMeta(meta);
        emitEvent({
          data: { meta },
          name: 'presence:meta',
          type: 'presence',
        });
      } else {
        emitPresence('meta', { meta }, { meta });
      }
      notifyAll(cursorListeners);
    },
    setPresencePointer: (pointer: SyncPresencePointer | null) => {
      if (pointer === null) {
        localPresencePointers.clear();
      } else {
        localPresencePointers.set(pointer.surface ?? '*', pointer);
      }
      emitPresence(
        'pointer',
        { pointer, surface: pointer?.surface },
        { pointer }
      );
      notifySurfaceMap(pointerListeners, pointer?.surface);
    },
    setPresenceViewport: (viewport: SyncPresenceViewport | null) => {
      if (viewport === null) {
        localPresenceViewports.clear();
      } else {
        localPresenceViewports.set(viewport.surface ?? '*', viewport);
      }
      emitPresence(
        'viewport',
        { surface: viewport?.surface, viewport },
        { viewport }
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
      const ctrl = readSyncController(editor);
      if (ctrl && controllerOwnsTransport()) {
        ctrl.setPresenceMeta(localPresenceMeta);
      } else {
        emitPresence('meta', { meta: localPresenceMeta });
      }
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
    if (disposed) return;
    disposed = true;
    bumpFlushEpoch();
    editorUnsub();
    ctrlEventUnsub?.();
    ctrlEventUnsub = null;
    ctrlStatusUnsub?.();
    ctrlStatusUnsub = null;
    ctrlKeptUnsub?.();
    ctrlKeptUnsub = null;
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
    if (hub.current?.api === api) {
      hub.current = null;
    }
  };

  return {
    api,
    decideWithView,
    dispose,
    isDisposed: () => disposed,
  };
}

function getOrCreateSyncHub(rootEditor: Editor): EditorSyncHub {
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
  options?: SyncPluginOptions
): EditorSyncEntry {
  const hub = getOrCreateSyncHub(rootEditor);
  if (!hub.current || hub.current.isDisposed()) {
    hub.current = createEditorSyncEntry(rootEditor, hub, options);
  }
  return hub.current;
}

function getOrCreateHubSyncApi(
  editor: Editor,
  options?: SyncPluginOptions
): SyncApi {
  const rootEditor = resolveRootEditor(editor);
  if (!rootEditor) {
    return CONFINED_SYNC_API;
  }
  const hub = getOrCreateSyncHub(rootEditor);
  if (!hub.api) {
    const initial = getOrCreateSyncEntryForEditor(rootEditor, options);
    const keys = Object.keys(initial.api) as Array<keyof SyncApi>;
    hub.api = Object.fromEntries(
      keys.map((key) => [
        key,
        (...args: unknown[]) =>
          (
            getOrCreateSyncEntryForEditor(rootEditor, options).api[key] as (
              ...a: unknown[]
            ) => unknown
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
        getOrCreateSyncEntryForEditor(rootEditor, options).decideWithView(
          id,
          action,
          editor
        ),
      resolveKept: (id: string, action: SyncKeptAction) =>
        editor.read.view.isReadOnly()
          ? false
          : (hubApi.resolveKept?.(id, action) ?? false),
    };
    VIEW_SYNC_APIS.set(editor, viewApi);
  }
  return viewApi;
}

function getOrCreateSyncApi(editor: Editor | null | undefined): SyncApi | null {
  if (!editor) return null;
  const rootEditor = resolveRootEditor(editor);
  if (!rootEditor) return null;
  if (!readSyncController(rootEditor)) return null;
  const hasReactPort = Boolean(rootEditor.getPort(SYNC_REACT_OPTIONS_PORT));
  const opts = resolveSyncOptions(rootEditor);
  if (!hasReactPort && !opts.transport && !opts.room) return null;
  return getOrCreateHubSyncApi(editor);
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
  const api = getOrCreateHubSyncApi(editor);
  const rendered: ReactNode[] = [];
  for (const fn of mappers) {
    const node = fn({ api, editor }).slots?.[slotName]?.({ editableRef });
    if (node !== undefined && node !== null) rendered.push(node);
  }
  return rendered.length > 0 ? rendered : null;
}

function serializeDecorationStyle(style: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(style)) {
    if (
      v === undefined ||
      v === null ||
      v === '' ||
      (typeof v !== 'string' &&
        typeof v !== 'number' &&
        typeof v !== 'boolean' &&
        typeof v !== 'bigint')
    ) {
      continue;
    }
    const cssKey = k.startsWith('--')
      ? k
      : k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    parts.push(`${cssKey}:${String(v)}`);
  }
  return parts.join(';');
}

function createRemoteCursorDecorate(mappers: readonly SyncReactMapper[] = []) {
  return {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: () => void;
    }) => getOrCreateHubSyncApi(editor).subscribeRemoteCursors(() => refresh()),
    read: ({
      editor,
      entry,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
    }) => {
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) return [];
      const api = getOrCreateHubSyncApi(editor);
      const remoteList = api.remoteCursors();
      if (remoteList.length === 0) return [];
      const mappedConfigs =
        mappers.length > 0
          ? mappers.map((fn) => fn({ api, editor }))
          : undefined;
      const items: Array<{
        readonly anchor: Point;
        readonly attributes: Record<string, unknown>;
        readonly focus: Point;
        readonly key: string;
        readonly kind: 'mark';
      }> = [];
      for (const cursor of remoteList) {
        const sel = cursor.selection;
        if (!sel?.anchor || !sel?.focus) continue;
        const cmp =
          pathCompare(sel.anchor.path, sel.focus.path) ||
          sel.anchor.offset - sel.focus.offset;
        if (cmp === 0) continue;
        const [start, end] =
          cmp <= 0 ? [sel.anchor, sel.focus] : [sel.focus, sel.anchor];
        if (
          pathCompare(path, start.path) < 0 ||
          pathCompare(path, end.path) > 0
        ) {
          continue;
        }
        const from = pathEquals(path, start.path)
          ? Math.max(0, Math.min(start.offset, node.text.length))
          : 0;
        const to = pathEquals(path, end.path)
          ? Math.max(0, Math.min(end.offset, node.text.length))
          : node.text.length;
        if (to <= from) continue;

        const baseAttrs: Record<string, unknown> = {
          'data-remote-actor': cursor.actor,
          'data-remote-peer': cursor.peer,
          'data-remote-selection': '',
        };
        const decoKey = cursor.peer;
        if (mappedConfigs) {
          for (const cfg of mappedConfigs) {
            const extra = cfg.decorate?.attributes?.({
              decoration: {
                attributes: baseAttrs,
                key: decoKey,
              },
            });
            if (!extra || typeof extra !== 'object') continue;
            for (const [k, v] of Object.entries(extra)) {
              if (v === undefined || v === null) continue;
              if (k === 'style' && typeof v === 'object' && !Array.isArray(v)) {
                const css = serializeDecorationStyle(
                  v as Record<string, unknown>
                );
                if (css) {
                  baseAttrs.style =
                    typeof baseAttrs.style === 'string' && baseAttrs.style
                      ? `${baseAttrs.style};${css}`
                      : css;
                }
              } else {
                baseAttrs[k] = v;
              }
            }
          }
        }
        items.push({
          anchor: { offset: from, path },
          attributes: baseAttrs,
          focus: { offset: to, path },
          key: `remote-selection:${decoKey}:${path.join('.')}:${from}-${to}`,
          kind: 'mark',
        });
      }
      return items;
    },
    static: false as const,
  };
}

function createSyncReactPlugin(mappers: readonly SyncReactMapper[] = []) {
  const configured = baseSyncReactPlugin.extend({
    activate: (ctx: Record<string, unknown>) => {
      const ed = ctx.editor as Editor | undefined;
      if (!ed) return;
      const rootEditor = resolveRootEditor(ed);
      if (!rootEditor) return;
      const syncOpts = ctx.options as SyncPluginOptions | undefined;
      const hub = getOrCreateSyncHub(rootEditor);
      hub.activationGen += 1;
      const gen = hub.activationGen;
      const prev = hub.current;
      if (prev && !prev.isDisposed()) {
        prev.dispose();
      }
      const entry = createEditorSyncEntry(rootEditor, hub, syncOpts);
      hub.current = entry;
      const onCleanup = ctx.onCleanup as ((fn: () => void) => void) | undefined;
      let cleaned = false;
      onCleanup?.(() => {
        if (cleaned) return;
        cleaned = true;
        entry.dispose();
        if (hub.activationGen === gen && hub.current) {
          hub.current.dispose();
          hub.current = null;
        }
      });
    },
    api: ({ editor, options }) => {
      const rootEditor = resolveRootEditor(editor);
      const syncApi = getOrCreateHubSyncApi(
        editor,
        options as SyncPluginOptions | undefined
      );
      const getCtrl = () =>
        rootEditor ? readSyncController(rootEditor) : null;
      let mappedConfigs: readonly SyncReactMappedConfig[] | null = null;
      return {
        ...syncApi,
        acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => {
          getCtrl()?.acknowledgeServerEnvelope(envelope);
        },
        applyRemoteEnvelope: (
          envelope: WireEnvelopeV4,
          cipher?: Parameters<SyncControllerApi['applyRemoteEnvelope']>[1]
        ) => getCtrl()?.applyRemoteEnvelope(envelope, cipher) ?? null,
        flushOutbound: () => getCtrl()?.flushOutbound() ?? [],
        getActorId: () => getCtrl()?.getActorId() ?? '',
        getCommittedLog: () => getCtrl()?.getCommittedLog() ?? [],
        getMappedConfigs: () => {
          mappedConfigs ??= mappers.map((fn) => fn({ api: syncApi, editor }));
          return mappedConfigs;
        },
        getPendingOutbound: () => getCtrl()?.getPendingOutbound() ?? [],
        getPersistedState: () => getCtrl()?.getPersistedState() ?? null,
        receiveRemote: (
          envelope: WireEnvelopeV4,
          cipher?: Parameters<SyncControllerApi['receiveRemote']>[1]
        ) => getCtrl()?.receiveRemote(envelope, cipher) ?? null,
        selectiveUndoForActor: (actorId: string) =>
          getCtrl()?.selectiveUndoForActor(actorId) ?? false,
        get syncApi() {
          return syncApi;
        },
      };
    },
    capabilities: (options: unknown) => [
      createSyncReactOptionsCapability(
        options as SyncPluginOptions | undefined
      ),
    ],
    decorate: createRemoteCursorDecorate(mappers),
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
        configured.configure((options ?? {}) as ReactPluginConfigOptions<any>),
        { key: configured.key }
      ),
    handle: configured.base,
    key: configured.key,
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
  return getOrCreateSyncApi(resolved);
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
  const raw = editor?.api?.dom?.resolveDOMPoint?.(point) as
    | readonly [Node, number]
    | { readonly node: Node; readonly offset: number }
    | null
    | undefined;
  if (raw) {
    let node: Node | null = null;
    let offset = 0;
    if (Array.isArray(raw) && raw.length >= 2) {
      [node, offset] = raw;
    } else if (typeof raw === 'object' && 'node' in raw && 'offset' in raw) {
      ({ node, offset } = raw);
    }
    if (node && rootEl.contains(node)) {
      const maxOffset =
        node.nodeType === 3
          ? (node as Text).data.length
          : node.childNodes.length;
      return {
        node,
        offset: Math.max(0, Math.min(offset, maxOffset)),
      };
    }
  }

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

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const SYNC_CLIPPING_OVERFLOW_PATTERN = /^(auto|clip|hidden|overlay|scroll)$/;
const SYNC_POSITIONED_PATTERN = /^(absolute|fixed|relative|sticky)$/;
const SYNC_CONTAINING_CONTAIN_PATTERN = /\b(content|layout|paint|strict)\b/;
const SYNC_CONTAINING_WILL_CHANGE_PATTERN =
  /\b(filter|perspective|transform)\b/;

function isSyncCssValueSet(value: string | undefined): boolean {
  return Boolean(value && value !== 'none');
}

function isSyncContainingBlock(style: CSSStyleDeclaration): boolean {
  return (
    isSyncCssValueSet(style.transform) ||
    isSyncCssValueSet(style.perspective) ||
    isSyncCssValueSet(style.filter) ||
    isSyncCssValueSet(style.getPropertyValue('backdrop-filter')) ||
    SYNC_CONTAINING_CONTAIN_PATTERN.test(style.contain ?? '') ||
    SYNC_CONTAINING_WILL_CHANGE_PATTERN.test(style.willChange ?? '')
  );
}

function syncClipsAxes(style: CSSStyleDeclaration): {
  readonly x: boolean;
  readonly y: boolean;
} {
  const clips = style.display !== 'contents' && style.display !== 'inline';
  const fallback = style.overflow ?? '';
  return {
    x:
      clips && SYNC_CLIPPING_OVERFLOW_PATTERN.test(style.overflowX || fallback),
    y:
      clips && SYNC_CLIPPING_OVERFLOW_PATTERN.test(style.overflowY || fallback),
  };
}

function getSyncFlatTreeParentElement(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  const ShadowRootCtor = element.ownerDocument.defaultView?.ShadowRoot;
  if (ShadowRootCtor && root instanceof ShadowRootCtor) return root.host;
  if (root && root.nodeType === 11 && 'host' in root) {
    return (root as ShadowRoot).host;
  }
  return null;
}

interface SyncClipChainBox {
  readonly clientHeight: number;
  readonly clientLeft: number;
  readonly clientTop: number;
  readonly clientWidth: number;
  readonly element: Element;
  readonly offsetHeight: number | undefined;
  readonly offsetWidth: number | undefined;
  readonly x: boolean;
  readonly y: boolean;
}

function readSyncClipChainBox(
  element: Element,
  axes: { readonly x: boolean; readonly y: boolean }
): SyncClipChainBox {
  const { offsetHeight, offsetWidth } = element as Partial<HTMLElement>;
  return {
    clientHeight: element.clientHeight,
    clientLeft: element.clientLeft,
    clientTop: element.clientTop,
    clientWidth: element.clientWidth,
    element,
    offsetHeight,
    offsetWidth,
    x: axes.x,
    y: axes.y,
  };
}

function computeSyncClipRect(element: HTMLElement): SyncViewportRect | null {
  const elRect = toViewportRect(element.getBoundingClientRect());
  const doc = element.ownerDocument;
  const win = doc?.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') {
    return elRect;
  }

  const boxes: SyncClipChainBox[] = [];
  const ownStyle = win.getComputedStyle(element);
  let { position } = ownStyle;
  const ownAxes = syncClipsAxes(ownStyle);
  if (ownAxes.x || ownAxes.y) {
    boxes.push(readSyncClipChainBox(element, ownAxes));
  }

  let parent = getSyncFlatTreeParentElement(element);
  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = getSyncFlatTreeParentElement(parent);
    const style = win.getComputedStyle(parent);
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' &&
          !SYNC_POSITIONED_PATTERN.test(style.position))) &&
      !isSyncContainingBlock(style);
    if (!escapes) {
      const axes = syncClipsAxes(style);
      if (axes.x || axes.y) {
        boxes.push(readSyncClipChainBox(parent, axes));
      }
      ({ position } = style);
    }
    parent = next;
  }

  const docEl = doc.documentElement;
  const rawW = docEl?.clientWidth ?? 0;
  const rawH = docEl?.clientHeight ?? 0;
  const unmockedZero =
    rawW === 0 &&
    rawH === 0 &&
    (!docEl ||
      (!Object.hasOwn(docEl, 'clientWidth') &&
        !Object.hasOwn(docEl, 'clientHeight')));
  const viewportW = unmockedZero ? win.innerWidth : rawW;
  const viewportH = unmockedZero ? win.innerHeight : rawH;

  let left = viewportW > 0 ? 0 : elRect.left;
  let top = viewportH > 0 ? 0 : elRect.top;
  let right = viewportW > 0 ? viewportW : elRect.right;
  let bottom = viewportH > 0 ? viewportH : elRect.bottom;

  for (const box of boxes) {
    const clip = box.element.getBoundingClientRect();
    if (
      clip.width === 0 &&
      clip.height === 0 &&
      box.clientWidth === 0 &&
      box.clientHeight === 0
    ) {
      continue;
    }
    const scaleX = box.offsetWidth ? clip.width / box.offsetWidth : 1;
    const scaleY = box.offsetHeight ? clip.height / box.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.clientLeft * scaleX;
      const clipWidth =
        box.clientWidth === 0 && !box.offsetWidth
          ? clip.width
          : box.clientWidth * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + clipWidth);
    }
    if (box.y) {
      const clipTop = clip.top + box.clientTop * scaleY;
      const clipHeight =
        box.clientHeight === 0 && !box.offsetHeight
          ? clip.height
          : box.clientHeight * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + clipHeight);
    }
  }

  if (right <= left || bottom <= top) {
    return null;
  }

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

function syncViewportRectEqual(
  a: SyncViewportRect | null,
  b: SyncViewportRect | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.width === b.width &&
    a.height === b.height
  );
}

function syncViewportRectListEqual(
  a: readonly SyncViewportRect[],
  b: readonly SyncViewportRect[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!syncViewportRectEqual(a[i] ?? null, b[i] ?? null)) return false;
  }
  return true;
}

function syncRangeRectsEqual(
  a: SyncRangeRects | null,
  b: SyncRangeRects | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    syncViewportRectEqual(a.boundingRect, b.boundingRect) &&
    syncViewportRectEqual(a.focusRect, b.focusRect) &&
    syncViewportRectListEqual(a.rects, b.rects)
  );
}

function syncRangeGeometryEqual(
  a: SyncRangeGeometry | null,
  b: SyncRangeGeometry | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    syncViewportRectEqual(a.boundingRect, b.boundingRect) &&
    syncViewportRectEqual(a.clipRect, b.clipRect) &&
    syncViewportRectEqual(a.focusRect, b.focusRect) &&
    syncViewportRectListEqual(a.rects, b.rects) &&
    syncRangeRectsEqual(a.visible, b.visible)
  );
}

function measureRemoteCursorGeometry(
  el: HTMLElement | null,
  cursor: SyncRemoteCursor | null,
  editor: Editor | null
): SyncRangeGeometry | null {
  if (!cursor || !cursor.selection || !el) return null;

  const doc = el.ownerDocument;
  const elRect = toViewportRect(el.getBoundingClientRect());
  const clipRect = computeSyncClipRect(el);
  const { anchor, focus } = cursor.selection;

  let rects: SyncViewportRect[] = [];
  if (doc && typeof doc.createRange === 'function') {
    const startDom = resolveDomPoint(el, anchor, editor);
    const endDom = resolveDomPoint(el, focus, editor);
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
  const fallbackBox = clipRect ?? elRect;
  const focusRect =
    (doc ? measureCaretRectAtPoint(doc, el, focus, editor) : null) ??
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
          bottom: fallbackBox.top + Math.max(1, fallbackBox.height || 18),
          height: Math.max(1, fallbackBox.height || 18),
          left: fallbackBox.left,
          right: fallbackBox.left + 2,
          top: fallbackBox.top,
          width: 2,
          x: fallbackBox.left,
          y: fallbackBox.top,
        });

  if (rects.length === 0) {
    rects = [focusRect];
  }

  const boundingRect = mergeBoundingRects(rects);
  const clippedRects = clipRect
    ? rects
        .map((r) => intersectRect(r, clipRect))
        .filter((r): r is SyncViewportRect => r !== null)
    : [];
  const effectiveFocusHeight = Math.max(focusRect.height, 16);
  const effectiveFocusRect: SyncViewportRect =
    effectiveFocusHeight > focusRect.height
      ? {
          ...focusRect,
          bottom: focusRect.top + effectiveFocusHeight,
          height: effectiveFocusHeight,
        }
      : focusRect;
  const clippedFocus = clipRect
    ? intersectRect(effectiveFocusRect, clipRect)
    : null;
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

function attachSyncDomObservers(
  el: HTMLElement,
  onChange: () => void
): () => void {
  const doc = el.ownerDocument;
  const win = doc?.defaultView;

  let resizeObserver: ResizeObserver | null = null;
  if (typeof win?.ResizeObserver === 'function') {
    resizeObserver = new win.ResizeObserver(onChange);
    let cur: Element | null = el;
    while (cur && cur !== doc.documentElement) {
      resizeObserver.observe(cur);
      cur = getSyncFlatTreeParentElement(cur);
    }
  }

  doc?.addEventListener('scroll', onChange, {
    capture: true,
    passive: true,
  });
  win?.addEventListener('resize', onChange, { passive: true });
  win?.visualViewport?.addEventListener('resize', onChange, {
    passive: true,
  });
  win?.visualViewport?.addEventListener('scroll', onChange, {
    passive: true,
  });

  const shadowRoots = new Set<ShadowRoot>();
  if (win?.ShadowRoot) {
    let cur: Element | null = el;
    while (cur) {
      const rootNode = cur.getRootNode();
      if (rootNode instanceof win.ShadowRoot) {
        shadowRoots.add(rootNode);
      }
      cur = getSyncFlatTreeParentElement(cur);
    }
  }
  for (const sr of shadowRoots) {
    sr.addEventListener('scroll', onChange, {
      capture: true,
      passive: true,
    });
  }

  const fonts = doc?.fonts;
  fonts?.addEventListener?.('loadingdone', onChange);

  return () => {
    resizeObserver?.disconnect();
    doc?.removeEventListener('scroll', onChange, true);
    win?.removeEventListener('resize', onChange);
    win?.visualViewport?.removeEventListener('resize', onChange);
    win?.visualViewport?.removeEventListener('scroll', onChange);
    for (const sr of shadowRoots) {
      sr.removeEventListener('scroll', onChange, true);
    }
    shadowRoots.clear();
    fonts?.removeEventListener?.('loadingdone', onChange);
  };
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
    let rafId: number | null = null;
    let observedEl: HTMLElement | null = null;
    let stopDomObservers: (() => void) | null = null;

    const syncObservers = (onChange: () => void) => {
      const nextEl = editableRef.current;
      if (nextEl === observedEl) return;
      stopDomObservers?.();
      stopDomObservers = null;
      observedEl = nextEl;
      if (nextEl) {
        stopDomObservers = attachSyncDomObservers(nextEl, onChange);
      }
    };

    const measure = () => {
      if (disposed) return;
      syncObservers(measure);
      const next = measureRemoteCursorGeometry(
        editableRef.current,
        cursorRef.current,
        editor
      );
      setGeometry((prev) => (syncRangeGeometryEqual(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame === 'function') {
        if (rafId !== null) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          measure();
        });
      } else {
        measure();
      }
    };

    measureRef.current = measure;
    measure();
    if (!observedEl) {
      scheduleMeasure();
    }

    const cleanupBase = () => {
      disposed = true;
      measureRef.current = null;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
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

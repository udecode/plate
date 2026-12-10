import {
  createSyncRefusal,
  getAuthoredUpdateView,
  isAuthoredPreview,
  isSyncRefusal,
  notifySyncPolicySubscribers,
  registerSyncAccessReader,
  registerSyncPolicyReader,
  resolveAuthoredAuthor,
  type SyncAccess,
  type SyncDelegatedActor,
  type SyncEffectivePolicy,
  type SyncRefusal,
  type SyncStoppedReason,
} from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
import { isBranchEditor } from '../core/editor-lifetime';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { notifyObservers } from '../core/lifecycle-error';
import { definePlugin } from '../core/plugin';
import {
  notifyEditorAdmissionChange,
  notifyOwnerReadOnlyContributors,
  registerEditorAdmissionCheck,
  registerOwnerReadOnlyContributor,
} from '../core/public-state';
import { EditorRefusalError } from '../core/refusal';
import {
  bindSharedRoom,
  registerSharedRoomCommitHandler,
} from '../core/shared-room';
import { refuseWritePolicy } from '../core/view-presentation';
import { getViewAuthor, isProposeOnlyView } from '../editor-runtime-view';
import type { AnyEditor } from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import {
  consumeReopenWriter,
  createMemoryOutboxStore,
  getSyncMemoryDrivers,
  rememberReopenWriter,
} from './client/browser';
import type { SyncLocks } from './client/claim';
import {
  openSyncClient,
  type SyncClient,
  type SyncKeptItem,
  SyncOpenCancelledError,
} from './client/client';
import {
  projectRemoteRecordSelection,
  projectRemoteRecordSelections,
} from './client/lens-presence';
import type { OutboxStore } from './client/outbox';
import type {
  SyncRemoteCursor,
  SyncRemotePointer,
  SyncRemoteRecordSelection,
  SyncRemoteReservation,
  SyncRemoteViewport,
} from './client/presence';
import {
  refused,
  type SyncKeptAction,
  type SyncKeptResult,
} from './client/recovery';
import {
  createStorageOutboxStore,
  createWebLocks,
} from './client/storage-outbox';
import type { SyncStop } from './client/writer';
import {
  matchesDelegatedActorMatcher,
  normalizeDelegatedActorMatchers,
  resolveDelegatedActorAccess,
  sameDelegatedActors,
  type SyncDelegatedActorMatcher,
} from './wire/delegated';
import { createMemoryLocks, getBoundStorageLocks } from './wire/locks';
import {
  readPresenceFollowPeerId,
  readPresenceMeta,
  readPresencePointer,
  readPresenceViewport,
  samePresencePointer,
  samePresenceViewport,
  type SyncPresenceMeta,
  type SyncPresencePointer,
  type SyncPresenceViewport,
} from './wire/presence';
import type { SyncDocumentSnapshot, SyncRoomEvent } from './wire/protocol';
import type { StorageAdapter } from './wire/storage-adapter';
import {
  type SyncClock,
  getTransportClock,
  type SyncTransport,
} from './wire/transport';

/** Internal non-public test-driver injection for deterministic multi-tab simulations. */
type SyncTestDrivers = Readonly<{
  clock?: SyncClock;
  locks: SyncLocks;
  onClient?: (client: SyncClient | null) => void;
  reopen?: () => string | undefined;
  store: OutboxStore;
}>;

const SYNC_TEST_DRIVERS = new WeakMap<SyncTransport, SyncTestDrivers>();
const DEFAULT_STORAGE_LOCKS = new WeakMap<StorageAdapter, SyncLocks>();

const defaultLocksForStorage = (storage: StorageAdapter): SyncLocks => {
  const bound = getBoundStorageLocks(storage);

  if (bound) return bound;

  let locks = DEFAULT_STORAGE_LOCKS.get(storage);

  if (!locks) {
    locks = createWebLocks();
    DEFAULT_STORAGE_LOCKS.set(storage, locks);
  }

  return locks;
};

/** Registers per-tab test drivers keyed by transport without widening public `SyncPluginOptions`. */
export const registerSyncTestDrivers = (
  transport: SyncTransport,
  drivers: SyncTestDrivers
): void => {
  SYNC_TEST_DRIVERS.set(transport, drivers);
};

/** Connection lifecycle phase of a sync session. */
export type SyncConnectionState =
  | 'connected'
  | 'connecting'
  | 'offline'
  | 'opening'
  | 'stopped';

export { isSyncRefusal, type SyncRefusal, type SyncStoppedReason };
export type { SyncDelegatedActorMatcher };

/** Point-in-time connection, access, and local reconnect-buffer state. */
export type SyncStatus = Readonly<{
  /** Set by the last welcome or grant update, or restored from an SSR snapshot. */
  access?: SyncAccess;
  /** Whether the active room grant allows accepting or rejecting suggestions. */
  decide?: boolean;
  /** Server-assigned peer ID for this live connection, set on `welcome`. */
  peer?: string;
  /** True when an in-flight batch went unanswered and has not yet settled. */
  stalled: boolean;
  /** Unconfirmed local batches across this session's own and adopted outboxes. */
  unsent: number;
  /** Latest server-confirmed room version known locally, or `null`. */
  version: number | null;
}> &
  (
    | Readonly<{
        connection: Exclude<SyncConnectionState, 'stopped'>;
        stoppedReason?: undefined;
      }>
    | Readonly<{ connection: 'stopped'; stoppedReason: SyncStoppedReason }>
  );

/** Options for the headless `sync()` plugin. */
export type SyncPluginOptions = Readonly<{
  /** Actor identity for this session (or lazy resolver called at activation). */
  actor?: string | ((editor: AnyEditor) => string);
  /** Optional delegated actors or delimiter-terminated prefixes this session may act on behalf of. */
  delegatedActors?: readonly SyncDelegatedActorMatcher[];
  /**
   * Optional integrity-checked server snapshot from `server.getDocument()` for
   * SSR hydration without a redundant cold snapshot download.
   */
  initial?: SyncDocumentSnapshot;
  /** Optional cross-tab writer ownership lock driver (defaults to Web Locks when `storage` is set). */
  locks?: SyncLocks;
  /** Room identifier shared with the sync server. */
  room: string;
  /** Optional lock-free `StorageAdapter` for durable offline outbox persistence across reloads. */
  storage?: StorageAdapter;
  /** Transport connecting this editor to the sync server. */
  transport: SyncTransport;
}>;

/** Public sync API mounted at `editor.api.sync`. */
export type SyncApi = Readonly<{
  /** Resolves a kept conflict card by opaque `id` (`'apply'`, `'discard'`, or `'suggest'`). */
  decide: (id: string, action: SyncKeptAction) => Promise<SyncKeptResult>;
  /** Returns all kept conflict items waiting for user review. */
  kept: () => readonly SyncKeptItem[];
  /** Moves all unsent batches (`saved`, `sent`, `withheld`) to kept cards, clears stopped base state, and reconnects fresh. */
  recover: () => Promise<void>;
  /** Returns the projected remote cursor for `peer`, or `null` if absent. */
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  /** Returns all active remote cursors projected onto the current document. */
  remoteCursors: () => readonly SyncRemoteCursor[];
  /** Returns the sorted list of remote peer IDs currently following `targetPeer` (defaults to local peer). */
  remoteFollowerIds: (targetPeer?: string) => readonly string[];
  /** Returns the active spatial pointer for `peer`, or `null` if absent or on a different `surface`. */
  remotePointer: (peer: string, surface?: string) => SyncRemotePointer | null;
  /** Returns all active remote spatial pointers (or only those on `surface` when provided). */
  remotePointers: (surface?: string) => readonly SyncRemotePointer[];
  /** Returns the active document-record selection for `peer`, or `null` if absent. */
  remoteRecordSelection: (peer: string) => SyncRemoteRecordSelection | null;
  /** Returns all active document-record selections in the room. */
  remoteRecordSelections: () => readonly SyncRemoteRecordSelection[];
  /** Returns the active server-verified soft reservation for `peer`, or `null` if absent. */
  remoteReservation: (peer: string) => SyncRemoteReservation | null;
  /** Returns all active server-verified soft reservations in the room. */
  remoteReservations: () => readonly SyncRemoteReservation[];
  /** Returns the sorted list of remote peer IDs with active `viewport.spotlight === true` (optionally filtered to `surface`). */
  remoteSpotlightIds: (surface?: string) => readonly string[];
  /** Returns the active collaborative viewport for `peer`, or `null` if absent or on a different `surface`. */
  remoteViewport: (peer: string, surface?: string) => SyncRemoteViewport | null;
  /** Returns all active remote collaborative viewports (or only those on `surface` when provided). */
  remoteViewports: (surface?: string) => readonly SyncRemoteViewport[];
  /** Reconnects with a fresh token, or reruns a failed open. No-op on `'epoch'`/`'ahead'`/`'invalid'` stops. */
  restart: () => void;
  /** Switches this sync client offline (`false`) or online (`true`). */
  setOnline: (online: boolean) => void;
  /**
   * Advertises a 1-hop `followPeerId` target in this peer's ephemeral presence,
   * or clears it with `null`. Throws `TypeError` on invalid peer IDs, `RangeError`
   * on self-follow, and refuses read-only document or authored preview views.
   */
  setPresenceFollow: (peer: string | null) => void;
  /**
   * Advertises bounded ephemeral JSON metadata (`<= 256 B`) with this peer's
   * presence, or clears it with `null`. Throws `TypeError` on invalid or
   * oversized payloads and refuses read-only document, preview, or propose-only
   * views.
   */
  setPresenceMeta: (meta: SyncPresenceMeta | null) => void;
  /**
   * Advertises a spatial pointer coordinate (`{ x, y, surface? }`) with this
   * peer's ephemeral presence, or clears it with `null`. Throws `TypeError` on
   * non-finite coordinates, invalid `surface`, or unknown fields, and refuses
   * read-only document, preview, or propose-only views.
   */
  setPresencePointer: (pointer: SyncPresencePointer | null) => void;
  /**
   * Advertises a collaborative viewport (`{ x?, y?, width?, height?, zoom?, anchorBlockId?, root?, surface?, spotlight? }`)
   * with this peer's ephemeral presence, or clears it with `null`. Throws `TypeError`
   * on invalid fields and refuses read-only document or authored preview views.
   */
  setPresenceViewport: (viewport: SyncPresenceViewport | null) => void;
  /** Returns the current connection and outbox status snapshot. */
  status: () => SyncStatus;
  /**
   * Subscribes to one-way ephemeral server room events pushed via
   * `server.broadcast`. Best-effort; events may be missed across reconnects or
   * long IME compositions, and listeners should avoid mutating the editor while
   * IME composition is active.
   */
  subscribeEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  /** Subscribes to changes in the kept conflict list. */
  subscribeKept: (listener: () => void) => () => void;
  /** Subscribes to changes in any remote collaborator cursor. */
  subscribeRemoteCursors: (listener: () => void) => () => void;
  /** Subscribes to changes in remote collaborator spatial pointers (optionally filtered to `surface`). */
  subscribeRemotePointers: (
    listener: () => void,
    surface?: string
  ) => () => void;
  /** Subscribes to changes in remote collaborative viewports (optionally filtered to `surface`). */
  subscribeRemoteViewports: (
    listener: () => void,
    surface?: string
  ) => () => void;
  /** Subscribes to changes in the sync status snapshot. */
  subscribeStatus: (listener: () => void) => () => void;
  /** Resolves when connected, caught up, and `unsent === 0`. Rejects on stopped, offline, or destroy. */
  whenSynced: () => Promise<void>;
}>;

/** @internal */
export type SyncController = Readonly<{
  decide: (
    id: string,
    action: SyncKeptAction,
    view: AnyEditor
  ) => Promise<SyncKeptResult>;
  kept: () => readonly SyncKeptItem[];
  recover: (view: AnyEditor) => Promise<void>;
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  remoteCursorIds: () => readonly string[];
  remoteCursors: () => readonly SyncRemoteCursor[];
  remoteFollowerIds: (targetPeer?: string) => readonly string[];
  remotePointer: (peer: string, surface?: string) => SyncRemotePointer | null;
  remotePointerIds: (surface?: string) => readonly string[];
  remotePointers: (surface?: string) => readonly SyncRemotePointer[];
  remoteRecordSelection: (peer: string) => SyncRemoteRecordSelection | null;
  remoteRecordSelectionIds: () => readonly string[];
  remoteRecordSelections: () => readonly SyncRemoteRecordSelection[];
  remoteReservation: (peer: string) => SyncRemoteReservation | null;
  remoteReservationIds: () => readonly string[];
  remoteReservations: () => readonly SyncRemoteReservation[];
  remoteSpotlightIds: (surface?: string) => readonly string[];
  remoteViewport: (peer: string, surface?: string) => SyncRemoteViewport | null;
  remoteViewportIds: (surface?: string) => readonly string[];
  remoteViewports: (surface?: string) => readonly SyncRemoteViewport[];
  restart: (view: AnyEditor) => void;
  setOnline: (online: boolean, view: AnyEditor) => void;
  setPresenceFollow: (peer: string | null, view: AnyEditor) => void;
  setPresenceMeta: (meta: SyncPresenceMeta | null, view: AnyEditor) => void;
  setPresencePointer: (
    pointer: SyncPresencePointer | null,
    view: AnyEditor
  ) => void;
  setPresenceViewport: (
    viewport: SyncPresenceViewport | null,
    view: AnyEditor
  ) => void;
  status: () => SyncStatus;
  subscribeEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  subscribeKept: (listener: () => void) => () => void;
  subscribeRemoteCursor: (peer: string, listener: () => void) => () => void;
  subscribeRemoteCursorIds: (listener: () => void) => () => void;
  subscribeRemoteCursors: (listener: () => void) => () => void;
  subscribeRemoteFollowerIds: (
    targetPeer: string,
    listener: () => void
  ) => () => void;
  subscribeRemotePointer: (
    peer: string,
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemotePointerIds: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemotePointers: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteRecordSelection: (
    peer: string,
    listener: () => void
  ) => () => void;
  subscribeRemoteRecordSelectionIds: (listener: () => void) => () => void;
  subscribeRemoteRecordSelections: (listener: () => void) => () => void;
  subscribeRemoteReservation: (
    peer: string,
    listener: () => void
  ) => () => void;
  subscribeRemoteReservationIds: (listener: () => void) => () => void;
  subscribeRemoteReservations: (listener: () => void) => () => void;
  subscribeRemoteSelection: (peer: string, listener: () => void) => () => void;
  subscribeRemoteSpotlightIds: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteViewport: (
    peer: string,
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteViewportIds: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeRemoteViewports: (
    listener: () => void,
    surface?: string
  ) => () => void;
  subscribeStatus: (listener: () => void) => () => void;
  whenSynced: () => Promise<void>;
}>;

const ACTIVE_CONTROLLERS = new WeakMap<object, SyncController>();

/** @internal */
export const getActiveSyncController = (
  editor: object
): SyncController | undefined =>
  ACTIVE_CONTROLLERS.get(getEditorRuntimeOwner(editor as AnyEditor));

const EMPTY_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
const EMPTY_CURSORS: readonly SyncRemoteCursor[] = Object.freeze([]);
const EMPTY_POINTERS: readonly SyncRemotePointer[] = Object.freeze([]);
const EMPTY_VIEWPORTS: readonly SyncRemoteViewport[] = Object.freeze([]);
const EMPTY_RESERVATIONS: readonly SyncRemoteReservation[] = Object.freeze([]);
const EMPTY_RECORD_SELECTIONS: readonly SyncRemoteRecordSelection[] =
  Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);

/** @internal */
export const INITIAL_STATUS: SyncStatus = Object.freeze({
  connection: 'opening',
  stalled: false,
  unsent: 0,
  version: null,
});

const stoppedReasonOf = (stop: SyncStop): SyncStoppedReason => {
  if (stop.kind === 'join') {
    return stop.reason === 'unauthorized' ? 'auth' : stop.reason;
  }

  return stop.kind;
};

const statusOfClient = (client: SyncClient): SyncStatus => {
  const s = client.state();
  const base = {
    ...(s.access === undefined ? {} : { access: s.access, decide: s.decide }),
    ...(s.peer === undefined ? {} : { peer: s.peer }),
    stalled: s.stalled,
    unsent: s.unsent,
    version: s.version,
  };

  if (s.stopped !== null) {
    return Object.freeze({
      ...base,
      connection: 'stopped' as const,
      stoppedReason: stoppedReasonOf(s.stopped),
    });
  }

  const connection: Exclude<SyncConnectionState, 'stopped'> = s.deferredShow
    ? 'opening'
    : s.offline
      ? 'offline'
      : s.joined
        ? 'connected'
        : 'connecting';

  return Object.freeze({
    ...base,
    connection,
  });
};

const sameStatus = (left: SyncStatus, right: SyncStatus): boolean =>
  left.connection === right.connection &&
  left.stoppedReason === right.stoppedReason &&
  left.access === right.access &&
  left.decide === right.decide &&
  left.peer === right.peer &&
  left.stalled === right.stalled &&
  left.unsent === right.unsent &&
  left.version === right.version;

const sameKeptList = (
  left: readonly SyncKeptItem[],
  right: readonly SyncKeptItem[]
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

/** @internal */
export const createViewSyncApi = (
  editor: AnyEditor,
  getController: () => SyncController
): SyncApi =>
  Object.freeze({
    decide: (id, action) => getController().decide(id, action, editor),
    kept: () => getController().kept(),
    recover: () => getController().recover(editor),
    remoteCursor: (peer) => getController().remoteCursor(peer),
    remoteCursors: () => getController().remoteCursors(),
    remoteFollowerIds: (targetPeer) =>
      getController().remoteFollowerIds(targetPeer),
    remotePointer: (peer, surface) =>
      getController().remotePointer(peer, surface),
    remotePointers: (surface) => getController().remotePointers(surface),
    remoteRecordSelection: (peer) =>
      projectRemoteRecordSelection(
        editor,
        getController().remoteRecordSelection(peer)
      ),
    remoteRecordSelections: () =>
      projectRemoteRecordSelections(
        editor,
        getController().remoteRecordSelections()
      ),
    remoteReservation: (peer) => getController().remoteReservation(peer),
    remoteReservations: () => getController().remoteReservations(),
    remoteSpotlightIds: (surface) =>
      getController().remoteSpotlightIds(surface),
    remoteViewport: (peer, surface) =>
      getController().remoteViewport(peer, surface),
    remoteViewports: (surface) => getController().remoteViewports(surface),
    restart: () => getController().restart(editor),
    setOnline: (online) => getController().setOnline(online, editor),
    setPresenceFollow: (peer) => {
      assertCanPublishViewportPresence(editor, 'sync.setPresenceFollow');
      getController().setPresenceFollow(peer, editor);
    },
    setPresenceMeta: (meta) => {
      assertCanPublishPresenceMeta(editor, 'sync.setPresenceMeta');
      getController().setPresenceMeta(meta, editor);
    },
    setPresencePointer: (pointer) => {
      assertCanPublishPresenceMeta(editor, 'sync.setPresencePointer');
      getController().setPresencePointer(pointer, editor);
    },
    setPresenceViewport: (viewport) => {
      assertCanPublishViewportPresence(editor, 'sync.setPresenceViewport');
      getController().setPresenceViewport(viewport, editor);
    },
    status: () => getController().status(),
    subscribeEvent: (listener) => getController().subscribeEvent(listener),
    subscribeKept: (listener) => getController().subscribeKept(listener),
    subscribeRemoteCursors: (listener) =>
      getController().subscribeRemoteCursors(listener),
    subscribeRemotePointers: (listener, surface) =>
      getController().subscribeRemotePointers(listener, surface),
    subscribeRemoteViewports: (listener, surface) =>
      getController().subscribeRemoteViewports(listener, surface),
    subscribeStatus: (listener) => getController().subscribeStatus(listener),
    whenSynced: () => getController().whenSynced(),
  });

const assertCanMutateSync = (view: AnyEditor, operation: string): void => {
  if (
    isDocumentView(view) ||
    isAuthoredPreview(view) ||
    isProposeOnlyView(view)
  ) {
    refuseWritePolicy(operation);
  }
};

const assertCanPublishPresenceMeta = (
  view: AnyEditor,
  operation: string
): void => {
  if (
    isDocumentView(view) ||
    isAuthoredPreview(view) ||
    isProposeOnlyView(view)
  ) {
    refuseWritePolicy(operation);
  }
};

const assertCanPublishViewportPresence = (
  view: AnyEditor,
  operation: string
): void => {
  if (isDocumentView(view) || isAuthoredPreview(view)) {
    refuseWritePolicy(operation);
  }
};

type AdmissionBlock = 'opening' | 'read' | 'stopped' | null;

const admissionBlockOf = (
  status: SyncStatus,
  opening: boolean
): AdmissionBlock => {
  if (opening || status.connection === 'opening') return 'opening';
  if (status.connection === 'stopped') return 'stopped';
  if (status.access === 'read') return 'read';

  return null;
};

const resolveActor = (
  editor: AnyEditor,
  actor?: string | ((editor: AnyEditor) => string)
): Readonly<{ actor: string; explicit: boolean }> => {
  if (typeof actor === 'function') {
    const resolved = actor(editor);

    if (typeof resolved === 'string' && resolved.length > 0) {
      return {
        actor: resolved,
        explicit: resolved !== 'anonymous' && resolved !== 'local',
      };
    }
  } else if (typeof actor === 'string' && actor.length > 0) {
    return {
      actor,
      explicit: actor !== 'anonymous' && actor !== 'local',
    };
  }

  const authored = resolveAuthoredAuthor(editor);

  if (authored && authored.length > 0) {
    return {
      actor: authored,
      explicit: authored !== 'anonymous' && authored !== 'local',
    };
  }

  return { actor: 'anonymous', explicit: false };
};

/**
 * Headless plugin that connects an editor to a collaborative v4 sync
 * room with in-memory reconnect buffering, kept-conflict recovery, IME-safe
 * remote landing, and ephemeral remote cursor presence.
 */
export const sync = (options: SyncPluginOptions) => {
  const controllers = new WeakMap<object, SyncController>();
  const boundSchemas = new WeakMap<object, EditorSchemaIdentity>();

  const requireController = (editor: AnyEditor): SyncController => {
    const controller = controllers.get(getEditorRuntimeOwner(editor));

    if (!controller) {
      throw new Error('Sync plugin is not active on this editor.');
    }

    return controller;
  };

  return definePlugin('sync', {
    activate: ({ acquire, editor, onCleanup }) => {
      const owner = getEditorRuntimeOwner(editor);

      if (isBranchEditor(owner)) {
        const branchStatus: SyncStatus = Object.freeze({
          connection: 'offline' as const,
          stalled: false,
          unsent: 0,
          version: null,
        });
        const noopUnsubscribe = () => () => {};
        const branchController: SyncController = Object.freeze({
          decide: () => Promise.resolve(refused('stopped')),
          kept: () => EMPTY_KEPT,
          recover: () => Promise.resolve(),
          remoteCursor: () => null,
          remoteCursorIds: () => EMPTY_IDS,
          remoteCursors: () => EMPTY_CURSORS,
          remoteFollowerIds: () => EMPTY_IDS,
          remotePointer: () => null,
          remotePointerIds: () => EMPTY_IDS,
          remotePointers: () => EMPTY_POINTERS,
          remoteRecordSelection: () => null,
          remoteRecordSelectionIds: () => EMPTY_IDS,
          remoteRecordSelections: () => EMPTY_RECORD_SELECTIONS,
          remoteReservation: () => null,
          remoteReservationIds: () => EMPTY_IDS,
          remoteReservations: () => EMPTY_RESERVATIONS,
          remoteSpotlightIds: () => EMPTY_IDS,
          remoteViewport: () => null,
          remoteViewportIds: () => EMPTY_IDS,
          remoteViewports: () => EMPTY_VIEWPORTS,
          restart: () => {},
          setOnline: () => {},
          setPresenceFollow: () => {},
          setPresenceMeta: () => {},
          setPresencePointer: () => {},
          setPresenceViewport: () => {},
          status: () => branchStatus,
          subscribeEvent: noopUnsubscribe,
          subscribeKept: noopUnsubscribe,
          subscribeRemoteCursor: () => () => {},
          subscribeRemoteCursorIds: noopUnsubscribe,
          subscribeRemoteCursors: noopUnsubscribe,
          subscribeRemoteFollowerIds: () => () => {},
          subscribeRemotePointer: () => () => {},
          subscribeRemotePointerIds: noopUnsubscribe,
          subscribeRemotePointers: noopUnsubscribe,
          subscribeRemoteRecordSelection: () => () => {},
          subscribeRemoteRecordSelectionIds: noopUnsubscribe,
          subscribeRemoteRecordSelections: noopUnsubscribe,
          subscribeRemoteReservation: () => () => {},
          subscribeRemoteReservationIds: noopUnsubscribe,
          subscribeRemoteReservations: noopUnsubscribe,
          subscribeRemoteSelection: () => () => {},
          subscribeRemoteSpotlightIds: noopUnsubscribe,
          subscribeRemoteViewport: () => () => {},
          subscribeRemoteViewportIds: noopUnsubscribe,
          subscribeRemoteViewports: noopUnsubscribe,
          subscribeStatus: noopUnsubscribe,
          whenSynced: () =>
            Promise.reject(new Error('Sync is inactive on a document branch.')),
        });

        controllers.set(owner, branchController);
        ACTIVE_CONTROLLERS.set(owner, branchController);
        onCleanup(() => {
          controllers.delete(owner);
          if (ACTIVE_CONTROLLERS.get(owner) === branchController) {
            ACTIVE_CONTROLLERS.delete(owner);
          }
        });

        return;
      }

      // Bind shared-room ownership synchronously at activation before async claim.
      const unbindRoom = bindSharedRoom(editor);

      let client: SyncClient | null = null;
      let desiredOnline: boolean | null = null;
      let desiredPresenceFollow: string | undefined;
      let desiredPresenceMeta: SyncPresenceMeta | undefined;
      let desiredPresencePointer: SyncPresencePointer | undefined;
      let desiredPresenceViewport: SyncPresenceViewport | undefined;
      let hasDesiredPresenceFollow = false;
      let hasDesiredPresenceMeta = false;
      let hasDesiredPresencePointer = false;
      let hasDesiredPresenceViewport = false;
      let cachedStatus: SyncStatus = INITIAL_STATUS;
      let cachedDecide = false;
      let cachedDelegatedActors: readonly SyncDelegatedActor[] = Object.freeze(
        []
      );
      let cachedKept: readonly SyncKeptItem[] = EMPTY_KEPT;
      let opening = true;
      let ownWrites = 0;
      let lastBlock: AdmissionBlock = 'opening';
      let lastReadOnlyContribution = false;
      let resolvedActor = resolveActor(editor, options.actor).actor;
      const configuredDelegatedMatchers = normalizeDelegatedActorMatchers(
        options.delegatedActors
      );
      let retryOpen: (() => void) | null = null;
      let pendingOpen: Promise<void> = Promise.resolve();

      const statusListeners = new Set<() => void>();
      const keptListeners = new Set<() => void>();
      const eventListeners = new Set<(event: SyncRoomEvent) => void>();
      const cursorListeners = new Set<() => void>();
      const cursorIdListeners = new Set<() => void>();
      const perPeerListeners = new Map<string, Set<() => void>>();
      const perPeerSelectionListeners = new Map<string, Set<() => void>>();
      const pointerListeners = new Map<string | undefined, Set<() => void>>();
      const pointerIdListeners = new Map<string | undefined, Set<() => void>>();
      const perPeerPointerListeners = new Map<
        string,
        Map<string | undefined, Set<() => void>>
      >();
      const viewportListeners = new Map<string | undefined, Set<() => void>>();
      const viewportIdListeners = new Map<
        string | undefined,
        Set<() => void>
      >();
      const perPeerViewportListeners = new Map<
        string,
        Map<string | undefined, Set<() => void>>
      >();
      const spotlightIdListeners = new Map<
        string | undefined,
        Set<() => void>
      >();
      const followerIdListeners = new Map<string, Set<() => void>>();
      const reservationListeners = new Set<() => void>();
      const reservationIdListeners = new Set<() => void>();
      const perPeerReservationListeners = new Map<string, Set<() => void>>();
      const recordSelectionListeners = new Set<() => void>();
      const recordSelectionIdListeners = new Set<() => void>();
      const perPeerRecordSelectionListeners = new Map<
        string,
        Set<() => void>
      >();
      const preOpenSyncWaiters = new Set<
        Readonly<{ reject: (error: Error) => void; resolve: () => void }>
      >();

      let stopClientSub: (() => void) | null = null;
      let stopEventSub: (() => void) | null = null;
      let stopCursorsSub: (() => void) | null = null;
      let stopCursorIdsSub: (() => void) | null = null;
      let stopReservationsSub: (() => void) | null = null;
      let stopReservationIdsSub: (() => void) | null = null;
      let stopRecordSelectionsSub: (() => void) | null = null;
      let stopRecordSelectionIdsSub: (() => void) | null = null;
      const stopPerPeerSubs = new Map<string, () => void>();
      const stopPerPeerSelectionSubs = new Map<string, () => void>();
      const stopPointerSubs = new Map<string | undefined, () => void>();
      const stopPointerIdSubs = new Map<string | undefined, () => void>();
      const stopPerPeerPointerSubs = new Map<
        string,
        Map<string | undefined, () => void>
      >();
      const stopViewportSubs = new Map<string | undefined, () => void>();
      const stopViewportIdSubs = new Map<string | undefined, () => void>();
      const stopPerPeerViewportSubs = new Map<
        string,
        Map<string | undefined, () => void>
      >();
      const stopSpotlightIdSubs = new Map<string | undefined, () => void>();
      const stopFollowerIdSubs = new Map<string, () => void>();
      const stopPerPeerReservationSubs = new Map<string, () => void>();
      const stopPerPeerRecordSelectionSubs = new Map<string, () => void>();

      const notify = (set: ReadonlySet<() => void>) => {
        notifyObservers(editor, set, 'snapshot-listener', (listener) => {
          listener();
        });
      };

      const rejectPreOpenWaiters = (error: Error) => {
        for (const waiter of [...preOpenSyncWaiters]) {
          preOpenSyncWaiters.delete(waiter);
          waiter.reject(error);
        }
      };

      const isSyncReadOnly = () =>
        cachedStatus.connection === 'stopped' || cachedStatus.access === 'read';

      const refreshAdmission = () => {
        const nextBlock = admissionBlockOf(cachedStatus, opening);
        const nextReadOnly = isSyncReadOnly();

        if (nextBlock !== lastBlock) {
          lastBlock = nextBlock;
          notifyEditorAdmissionChange(owner);
        }
        if (nextReadOnly !== lastReadOnlyContribution) {
          lastReadOnlyContribution = nextReadOnly;
          notifyOwnerReadOnlyContributors(owner);
        }
      };

      const setOpening = (next: boolean) => {
        if (opening === next) return;
        opening = next;
        refreshAdmission();
      };

      const setStatus = (
        nextStatus: SyncStatus,
        nextDecide = cachedDecide,
        nextDelegatedActors = cachedDelegatedActors
      ) => {
        const prevAccess = cachedStatus.access;
        const prevDecide = cachedDecide;
        const prevDelegated = cachedDelegatedActors;
        const changed = !sameStatus(cachedStatus, nextStatus);

        cachedStatus = nextStatus;
        cachedDecide = nextDecide;
        cachedDelegatedActors = nextDelegatedActors;
        refreshAdmission();
        if (
          prevAccess !== nextStatus.access ||
          prevDecide !== nextDecide ||
          !sameDelegatedActors(prevDelegated, nextDelegatedActors)
        ) {
          notifySyncPolicySubscribers(owner);
        }
        if (changed) notify(statusListeners);
      };

      const runOwn = <T>(fn: () => T): T => {
        ownWrites += 1;
        try {
          return fn();
        } finally {
          ownWrites -= 1;
        }
      };

      const syncSnapshots = () => {
        if (!client) return;

        const s = client.state();

        setStatus(statusOfClient(client), s.decide, s.delegatedActors);

        const nextKept = client.keptItems();

        if (!sameKeptList(cachedKept, nextKept)) {
          cachedKept =
            nextKept.length === 0 ? EMPTY_KEPT : Object.freeze(nextKept);
          notify(keptListeners);
        }
      };

      const attachPeerSub = (peer: string) => {
        if (!client || stopPerPeerSubs.has(peer)) return;
        const stop = client.subscribeRemoteCursor(peer, () => {
          const set = perPeerListeners.get(peer);

          if (set) notify(set);
        });

        stopPerPeerSubs.set(peer, stop);
      };

      const attachPeerSelectionSub = (peer: string) => {
        if (!client || stopPerPeerSelectionSubs.has(peer)) return;
        const stop = client.subscribeRemoteSelection(peer, () => {
          const set = perPeerSelectionListeners.get(peer);

          if (set) notify(set);
        });

        stopPerPeerSelectionSubs.set(peer, stop);
      };

      const attachPointerSub = (surface: string | undefined) => {
        if (!client || stopPointerSubs.has(surface)) return;
        const stop = client.subscribeRemotePointers(() => {
          const set = pointerListeners.get(surface);

          if (set) notify(set);
        }, surface);

        stopPointerSubs.set(surface, stop);
      };

      const attachPointerIdSub = (surface: string | undefined) => {
        if (!client || stopPointerIdSubs.has(surface)) return;
        const stop = client.subscribeRemotePointerIds(() => {
          const set = pointerIdListeners.get(surface);

          if (set) notify(set);
        }, surface);

        stopPointerIdSubs.set(surface, stop);
      };

      const attachPeerPointerSub = (
        peer: string,
        surface: string | undefined
      ) => {
        if (!client) return;
        let bySurface = stopPerPeerPointerSubs.get(peer);

        if (bySurface?.has(surface)) return;
        if (!bySurface) {
          bySurface = new Map();
          stopPerPeerPointerSubs.set(peer, bySurface);
        }
        const stop = client.subscribeRemotePointer(
          peer,
          () => {
            const set = perPeerPointerListeners.get(peer)?.get(surface);

            if (set) notify(set);
          },
          surface
        );

        bySurface.set(surface, stop);
      };

      const attachViewportSub = (surface: string | undefined) => {
        if (!client || stopViewportSubs.has(surface)) return;
        const stop = client.subscribeRemoteViewports(() => {
          const set = viewportListeners.get(surface);

          if (set) notify(set);
        }, surface);

        stopViewportSubs.set(surface, stop);
      };

      const attachViewportIdSub = (surface: string | undefined) => {
        if (!client || stopViewportIdSubs.has(surface)) return;
        const stop = client.subscribeRemoteViewportIds(() => {
          const set = viewportIdListeners.get(surface);

          if (set) notify(set);
        }, surface);

        stopViewportIdSubs.set(surface, stop);
      };

      const attachPeerViewportSub = (
        peer: string,
        surface: string | undefined
      ) => {
        if (!client) return;
        let bySurface = stopPerPeerViewportSubs.get(peer);

        if (bySurface?.has(surface)) return;
        if (!bySurface) {
          bySurface = new Map();
          stopPerPeerViewportSubs.set(peer, bySurface);
        }
        const stop = client.subscribeRemoteViewport(
          peer,
          () => {
            const set = perPeerViewportListeners.get(peer)?.get(surface);

            if (set) notify(set);
          },
          surface
        );

        bySurface.set(surface, stop);
      };

      const attachSpotlightIdSub = (surface: string | undefined) => {
        if (!client || stopSpotlightIdSubs.has(surface)) return;
        const stop = client.subscribeRemoteSpotlightIds(() => {
          const set = spotlightIdListeners.get(surface);

          if (set) notify(set);
        }, surface);

        stopSpotlightIdSubs.set(surface, stop);
      };

      const attachFollowerIdSub = (targetPeer: string) => {
        if (!client || stopFollowerIdSubs.has(targetPeer)) return;
        const stop = client.subscribeRemoteFollowerIds(targetPeer, () => {
          const set = followerIdListeners.get(targetPeer);

          if (set) notify(set);
        });

        stopFollowerIdSubs.set(targetPeer, stop);
      };

      const attachPeerReservationSub = (peer: string) => {
        if (!client || stopPerPeerReservationSubs.has(peer)) return;
        const stop = client.subscribeRemoteReservation(peer, () => {
          const set = perPeerReservationListeners.get(peer);

          if (set) notify(set);
        });

        stopPerPeerReservationSubs.set(peer, stop);
      };

      const attachPeerRecordSelectionSub = (peer: string) => {
        if (!client || stopPerPeerRecordSelectionSubs.has(peer)) return;
        const stop = client.subscribeRemoteRecordSelection(peer, () => {
          const set = perPeerRecordSelectionListeners.get(peer);

          if (set) notify(set);
        });

        stopPerPeerRecordSelectionSubs.set(peer, stop);
      };

      const controller: SyncController = {
        decide: (id, action, view) => {
          assertCanMutateSync(view, 'sync.decide');
          if (!client) return Promise.resolve(refused('stopped'));

          return client.decideById(id, action, view);
        },
        kept: () => cachedKept,
        recover: (view) => {
          assertCanMutateSync(view, 'sync.recover');
          if (!client) {
            if (
              cachedStatus.connection === 'stopped' &&
              cachedStatus.stoppedReason === 'open-failed' &&
              retryOpen
            ) {
              retryOpen();
            }

            return Promise.resolve();
          }

          return client.recover().then(() => {
            syncSnapshots();
          });
        },
        remoteCursor: (peer) => client?.remoteCursor(peer) ?? null,
        remoteCursorIds: () => client?.remoteCursorIds() ?? EMPTY_IDS,
        remoteCursors: () => client?.remoteCursors() ?? EMPTY_CURSORS,
        remoteFollowerIds: (targetPeer) => {
          const resolved = targetPeer ?? cachedStatus.peer;

          return resolved !== undefined && client
            ? client.remoteFollowerIds(resolved)
            : EMPTY_IDS;
        },
        remotePointer: (peer, surface) =>
          client?.remotePointer(peer, surface) ?? null,
        remotePointerIds: (surface) =>
          client?.remotePointerIds(surface) ?? EMPTY_IDS,
        remotePointers: (surface) =>
          client?.remotePointers(surface) ?? EMPTY_POINTERS,
        remoteRecordSelection: (peer) =>
          client?.remoteRecordSelection(peer) ?? null,
        remoteRecordSelectionIds: () =>
          client?.remoteRecordSelectionIds() ?? EMPTY_IDS,
        remoteRecordSelections: () =>
          client?.remoteRecordSelections() ?? EMPTY_RECORD_SELECTIONS,
        remoteReservation: (peer) => client?.remoteReservation(peer) ?? null,
        remoteReservationIds: () => client?.remoteReservationIds() ?? EMPTY_IDS,
        remoteReservations: () =>
          client?.remoteReservations() ?? EMPTY_RESERVATIONS,
        remoteSpotlightIds: (surface) =>
          client?.remoteSpotlightIds(surface) ?? EMPTY_IDS,
        remoteViewport: (peer, surface) =>
          client?.remoteViewport(peer, surface) ?? null,
        remoteViewportIds: (surface) =>
          client?.remoteViewportIds(surface) ?? EMPTY_IDS,
        remoteViewports: (surface) =>
          client?.remoteViewports(surface) ?? EMPTY_VIEWPORTS,
        restart: (view) => {
          assertCanMutateSync(view, 'sync.restart');
          if (!client) {
            if (
              cachedStatus.connection === 'stopped' &&
              cachedStatus.stoppedReason === 'open-failed' &&
              retryOpen
            ) {
              retryOpen();
            }

            return;
          }
          client.restart();
          syncSnapshots();
        },
        setOnline: (online, view) => {
          assertCanMutateSync(view, 'sync.setOnline');
          desiredOnline = online;
          if (!client) {
            if (!online) {
              rejectPreOpenWaiters(new Error('Sync session is offline.'));
            }

            return;
          }
          client.setOnline(online);
          syncSnapshots();
        },
        setPresenceFollow: (peer, view) => {
          assertCanPublishViewportPresence(view, 'sync.setPresenceFollow');
          let nextFollow: string | undefined;

          if (peer !== null) {
            const parsed = readPresenceFollowPeerId(peer);

            if (!parsed) {
              throw new TypeError('Invalid sync presence followPeerId.');
            }
            if (
              cachedStatus.peer !== undefined &&
              parsed === cachedStatus.peer
            ) {
              throw new RangeError('Cannot follow own sync peer ID.');
            }
            nextFollow = parsed;
          }
          hasDesiredPresenceFollow = true;
          if (desiredPresenceFollow === nextFollow) {
            return;
          }
          desiredPresenceFollow = nextFollow;
          client?.setPresenceFollow(desiredPresenceFollow ?? null);
        },
        setPresenceMeta: (meta, view) => {
          assertCanPublishPresenceMeta(view, 'sync.setPresenceMeta');
          hasDesiredPresenceMeta = true;
          if (meta === null) {
            desiredPresenceMeta = undefined;
          } else {
            const parsed = readPresenceMeta(meta);

            if (!parsed) {
              throw new TypeError(
                'Invalid or oversized sync presence metadata (max 256 bytes).'
              );
            }
            desiredPresenceMeta = parsed;
          }
          client?.setPresenceMeta(desiredPresenceMeta ?? null);
        },
        setPresencePointer: (pointer, view) => {
          assertCanPublishPresenceMeta(view, 'sync.setPresencePointer');
          hasDesiredPresencePointer = true;
          let nextPointer: SyncPresencePointer | undefined;

          if (pointer !== null) {
            const parsed = readPresencePointer(pointer);

            if (!parsed) {
              throw new TypeError('Invalid sync presence pointer.');
            }
            nextPointer = parsed;
          }
          if (samePresencePointer(desiredPresencePointer, nextPointer)) {
            return;
          }
          desiredPresencePointer = nextPointer;
          client?.setPresencePointer(desiredPresencePointer ?? null);
        },
        setPresenceViewport: (viewport, view) => {
          assertCanPublishViewportPresence(view, 'sync.setPresenceViewport');
          let nextViewport: SyncPresenceViewport | undefined;

          if (viewport !== null) {
            const parsed = readPresenceViewport(viewport);

            if (!parsed) {
              throw new TypeError('Invalid sync presence viewport.');
            }
            nextViewport = parsed;
          }
          hasDesiredPresenceViewport = true;
          if (samePresenceViewport(desiredPresenceViewport, nextViewport)) {
            return;
          }
          desiredPresenceViewport = nextViewport;
          client?.setPresenceViewport(desiredPresenceViewport ?? null);
        },
        status: () => cachedStatus,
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
        subscribeRemoteCursor: (peer, listener) => {
          let set = perPeerListeners.get(peer);

          if (!set) {
            set = new Set();
            perPeerListeners.set(peer, set);
          }
          set.add(listener);
          attachPeerSub(peer);

          return () => {
            set?.delete(listener);
            if (set && set.size === 0) {
              perPeerListeners.delete(peer);
              stopPerPeerSubs.get(peer)?.();
              stopPerPeerSubs.delete(peer);
            }
          };
        },
        subscribeRemoteCursorIds: (listener) => {
          cursorIdListeners.add(listener);

          return () => {
            cursorIdListeners.delete(listener);
          };
        },
        subscribeRemoteCursors: (listener) => {
          cursorListeners.add(listener);

          return () => {
            cursorListeners.delete(listener);
          };
        },
        subscribeRemoteFollowerIds: (targetPeer, listener) => {
          let set = followerIdListeners.get(targetPeer);

          if (!set) {
            set = new Set();
            followerIdListeners.set(targetPeer, set);
          }
          set.add(listener);
          attachFollowerIdSub(targetPeer);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              followerIdListeners.delete(targetPeer);
              const stop = stopFollowerIdSubs.get(targetPeer);

              if (stop) {
                stop();
                stopFollowerIdSubs.delete(targetPeer);
              }
            }
          };
        },
        subscribeRemotePointer: (peer, listener, surface) => {
          let bySurface = perPeerPointerListeners.get(peer);

          if (!bySurface) {
            bySurface = new Map();
            perPeerPointerListeners.set(peer, bySurface);
          }

          let set = bySurface.get(surface);

          if (!set) {
            set = new Set();
            bySurface.set(surface, set);
          }
          set.add(listener);
          attachPeerPointerSub(peer, surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              bySurface?.delete(surface);
              const stopMap = stopPerPeerPointerSubs.get(peer);
              const stop = stopMap?.get(surface);

              if (stop) {
                stop();
                stopMap?.delete(surface);
                if (stopMap?.size === 0) stopPerPeerPointerSubs.delete(peer);
              }
              if (bySurface?.size === 0) perPeerPointerListeners.delete(peer);
            }
          };
        },
        subscribeRemotePointerIds: (listener, surface) => {
          let set = pointerIdListeners.get(surface);

          if (!set) {
            set = new Set();
            pointerIdListeners.set(surface, set);
          }
          set.add(listener);
          attachPointerIdSub(surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              pointerIdListeners.delete(surface);
              const stop = stopPointerIdSubs.get(surface);

              if (stop) {
                stop();
                stopPointerIdSubs.delete(surface);
              }
            }
          };
        },
        subscribeRemotePointers: (listener, surface) => {
          let set = pointerListeners.get(surface);

          if (!set) {
            set = new Set();
            pointerListeners.set(surface, set);
          }
          set.add(listener);
          attachPointerSub(surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              pointerListeners.delete(surface);
              const stop = stopPointerSubs.get(surface);

              if (stop) {
                stop();
                stopPointerSubs.delete(surface);
              }
            }
          };
        },
        subscribeRemoteSelection: (peer, listener) => {
          let set = perPeerSelectionListeners.get(peer);

          if (!set) {
            set = new Set();
            perPeerSelectionListeners.set(peer, set);
          }
          set.add(listener);
          attachPeerSelectionSub(peer);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              perPeerSelectionListeners.delete(peer);
              const stop = stopPerPeerSelectionSubs.get(peer);

              if (stop) {
                stop();
                stopPerPeerSelectionSubs.delete(peer);
              }
            }
          };
        },
        subscribeRemoteRecordSelection: (peer, listener) => {
          let set = perPeerRecordSelectionListeners.get(peer);

          if (!set) {
            set = new Set();
            perPeerRecordSelectionListeners.set(peer, set);
          }
          set.add(listener);
          attachPeerRecordSelectionSub(peer);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              perPeerRecordSelectionListeners.delete(peer);
              const stop = stopPerPeerRecordSelectionSubs.get(peer);

              if (stop) {
                stop();
                stopPerPeerRecordSelectionSubs.delete(peer);
              }
            }
          };
        },
        subscribeRemoteRecordSelectionIds: (listener) => {
          recordSelectionIdListeners.add(listener);

          return () => {
            recordSelectionIdListeners.delete(listener);
          };
        },
        subscribeRemoteRecordSelections: (listener) => {
          recordSelectionListeners.add(listener);

          return () => {
            recordSelectionListeners.delete(listener);
          };
        },
        subscribeRemoteReservation: (peer, listener) => {
          let set = perPeerReservationListeners.get(peer);

          if (!set) {
            set = new Set();
            perPeerReservationListeners.set(peer, set);
          }
          set.add(listener);
          attachPeerReservationSub(peer);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              perPeerReservationListeners.delete(peer);
              const stop = stopPerPeerReservationSubs.get(peer);

              if (stop) {
                stop();
                stopPerPeerReservationSubs.delete(peer);
              }
            }
          };
        },
        subscribeRemoteReservationIds: (listener) => {
          reservationIdListeners.add(listener);

          return () => {
            reservationIdListeners.delete(listener);
          };
        },
        subscribeRemoteReservations: (listener) => {
          reservationListeners.add(listener);

          return () => {
            reservationListeners.delete(listener);
          };
        },
        subscribeRemoteSpotlightIds: (listener, surface) => {
          let set = spotlightIdListeners.get(surface);

          if (!set) {
            set = new Set();
            spotlightIdListeners.set(surface, set);
          }
          set.add(listener);
          attachSpotlightIdSub(surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              spotlightIdListeners.delete(surface);
              const stop = stopSpotlightIdSubs.get(surface);

              if (stop) {
                stop();
                stopSpotlightIdSubs.delete(surface);
              }
            }
          };
        },
        subscribeRemoteViewport: (peer, listener, surface) => {
          let bySurface = perPeerViewportListeners.get(peer);

          if (!bySurface) {
            bySurface = new Map();
            perPeerViewportListeners.set(peer, bySurface);
          }

          let set = bySurface.get(surface);

          if (!set) {
            set = new Set();
            bySurface.set(surface, set);
          }
          set.add(listener);
          attachPeerViewportSub(peer, surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              bySurface?.delete(surface);
              const stopMap = stopPerPeerViewportSubs.get(peer);
              const stop = stopMap?.get(surface);

              if (stop) {
                stop();
                stopMap?.delete(surface);
                if (stopMap?.size === 0) stopPerPeerViewportSubs.delete(peer);
              }
              if (bySurface?.size === 0) perPeerViewportListeners.delete(peer);
            }
          };
        },
        subscribeRemoteViewportIds: (listener, surface) => {
          let set = viewportIdListeners.get(surface);

          if (!set) {
            set = new Set();
            viewportIdListeners.set(surface, set);
          }
          set.add(listener);
          attachViewportIdSub(surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              viewportIdListeners.delete(surface);
              const stop = stopViewportIdSubs.get(surface);

              if (stop) {
                stop();
                stopViewportIdSubs.delete(surface);
              }
            }
          };
        },
        subscribeRemoteViewports: (listener, surface) => {
          let set = viewportListeners.get(surface);

          if (!set) {
            set = new Set();
            viewportListeners.set(surface, set);
          }
          set.add(listener);
          attachViewportSub(surface);

          return () => {
            set?.delete(listener);
            if (set?.size === 0) {
              viewportListeners.delete(surface);
              const stop = stopViewportSubs.get(surface);

              if (stop) {
                stop();
                stopViewportSubs.delete(surface);
              }
            }
          };
        },
        subscribeStatus: (listener) => {
          statusListeners.add(listener);

          return () => {
            statusListeners.delete(listener);
          };
        },
        whenSynced: () => {
          if (client) return client.whenSynced();
          if (cachedStatus.connection === 'stopped') {
            return Promise.reject(
              new Error(`Sync session stopped (${cachedStatus.stoppedReason}).`)
            );
          }
          if (
            desiredOnline === false ||
            cachedStatus.connection === 'offline'
          ) {
            return Promise.reject(new Error('Sync session is offline.'));
          }

          return new Promise<void>((resolve, reject) => {
            preOpenSyncWaiters.add({ reject, resolve });
          });
        },
      };

      controllers.set(owner, controller);
      ACTIVE_CONTROLLERS.set(owner, controller);
      boundSchemas.set(owner, editor.read.schema.identity());
      const unregisterSyncAccess = registerSyncAccessReader(
        editor,
        () => cachedStatus.access
      );
      const unregisterSyncPolicy = registerSyncPolicyReader(
        editor,
        (targetActor?: string): SyncEffectivePolicy | undefined => {
          const { access } = cachedStatus;

          if (access === undefined) return undefined;
          if (!targetActor || targetActor === resolvedActor) {
            return {
              access,
              decide: access === 'read' ? false : cachedDecide,
            };
          }

          const delegatedAccess = resolveDelegatedActorAccess(
            cachedDelegatedActors,
            access,
            resolvedActor,
            targetActor
          );

          if (delegatedAccess === null) {
            return { access: 'read', decide: false };
          }

          return { access: delegatedAccess, decide: false };
        }
      );
      const unregisterReadOnlyContributor = registerOwnerReadOnlyContributor(
        editor,
        () => ownWrites === 0 && isSyncReadOnly()
      );
      const unregisterCommitHandler = registerSharedRoomCommitHandler(editor, {
        commitConditional: (input) =>
          client
            ? client.commitConditional(input)
            : Promise.resolve({
                kind: 'blocked' as const,
                reason: 'room-unavailable' as const,
              }),
        readHead: () => client?.readHead() ?? null,
        readState: () =>
          client ? client.readCommitState() : { kind: 'unavailable' as const },
      });

      // Block user writes while opening, on every terminal stop, under a
      // read-only grant, or when a delegated view actor has been revoked.
      // Only this plugin's internal `runOwn` wrapper bypasses the check for
      // restore, remote landing, and recover.
      const unregisterAdmissionCheck = registerEditorAdmissionCheck(
        editor,
        ({ change }) => {
          if (change.empty || ownWrites > 0) return;

          const block = admissionBlockOf(cachedStatus, opening);

          if (block === 'opening') {
            throw new EditorRefusalError(
              createSyncRefusal({ reason: 'sync-opening' }),
              'Sync session is still opening; wait for initialization before editing.'
            );
          }
          if (block === 'stopped') {
            throw new EditorRefusalError(
              createSyncRefusal({
                reason: 'sync-stopped',
                stoppedReason:
                  cachedStatus.connection === 'stopped'
                    ? cachedStatus.stoppedReason
                    : 'invalid',
              }),
              'Sync session is stopped; resolve or reset before editing.'
            );
          }
          if (block === 'read') {
            throw new EditorRefusalError(
              createSyncRefusal({ reason: 'sync-read-only' }),
              'Sync session has read-only access.'
            );
          }
          const activeAuthor = getViewAuthor(getAuthoredUpdateView(editor));

          if (
            activeAuthor !== undefined &&
            activeAuthor !== resolvedActor &&
            matchesDelegatedActorMatcher(
              configuredDelegatedMatchers,
              resolvedActor,
              activeAuthor
            ) &&
            cachedStatus.access !== undefined &&
            resolveDelegatedActorAccess(
              cachedDelegatedActors,
              cachedStatus.access,
              resolvedActor,
              activeAuthor
            ) === null
          ) {
            throw new EditorRefusalError(
              createSyncRefusal({ reason: 'sync-read-only' }),
              `Delegated actor "${activeAuthor}" is not authorized by the current sync grant.`
            );
          }
        }
      );

      // Acquire transport & outbox only when the editor becomes live so React
      // StrictMode/Suspense throwaway renders and dormant Activity trees never
      // open spurious connections or claim outbox locks.
      acquire(() => {
        let released = false;
        let openAttempt = 0;

        const { actor } = resolveActor(editor, options.actor);
        resolvedActor = actor;
        const injected = SYNC_TEST_DRIVERS.get(options.transport);
        const transportClock = injected
          ? undefined
          : getTransportClock(options.transport);
        const effectiveClock = injected?.clock ?? transportClock?.clock;
        const { locks, store } =
          injected ??
          (options.storage
            ? {
                locks: options.locks ?? defaultLocksForStorage(options.storage),
                store: createStorageOutboxStore(options.storage, {
                  room: options.room,
                }),
              }
            : transportClock
              ? {
                  locks: options.locks ?? createMemoryLocks(),
                  store: createMemoryOutboxStore(),
                }
              : getSyncMemoryDrivers(JSON.stringify([options.room, actor])));

        const beginOpen = () => {
          openAttempt += 1;

          const attemptId = openAttempt;
          const reopen = injected
            ? injected.reopen?.()
            : consumeReopenWriter(options.room, actor);

          setOpening(true);
          setStatus(INITIAL_STATUS, false, Object.freeze([]));

          const previousOpen = pendingOpen;
          const currentOpen = previousOpen
            .catch(() => {})
            .then(() => {
              if (released || attemptId !== openAttempt) {
                throw new SyncOpenCancelledError();
              }

              return openSyncClient({
                actor,
                ...(effectiveClock ? { clock: effectiveClock } : {}),
                ...(transportClock?.coalesceMs === undefined
                  ? {}
                  : { coalesceMs: transportClock.coalesceMs }),
                delegatedActors: configuredDelegatedMatchers,
                editor,
                ...(options.initial === undefined
                  ? {}
                  : { initial: options.initial }),
                initialOnline: () => desiredOnline ?? true,
                initialPresenceFollow: () => desiredPresenceFollow,
                initialPresenceMeta: () => desiredPresenceMeta,
                initialPresencePointer: () => desiredPresencePointer,
                initialPresenceViewport: () => desiredPresenceViewport,
                isCancelled: () => released || attemptId !== openAttempt,
                locks,
                onReady: () => {
                  if (!released && attemptId === openAttempt) {
                    setOpening(false);
                  }
                },
                reopen,
                room: options.room,
                runOwn: (fn) => {
                  if (released || attemptId !== openAttempt) {
                    throw new SyncOpenCancelledError();
                  }

                  return runOwn(fn);
                },
                store,
                transport: options.transport,
              });
            })
            .then((openedClient) => {
              if (released || attemptId !== openAttempt) {
                openedClient.destroy();

                return;
              }

              client = openedClient;
              injected?.onClient?.(openedClient);

              stopClientSub = openedClient.subscribe(syncSnapshots);
              stopEventSub = openedClient.subscribeEvent((event) => {
                notifyObservers(
                  editor,
                  eventListeners,
                  'snapshot-listener',
                  (listener) => {
                    listener(event);
                  }
                );
              });
              stopCursorsSub = openedClient.subscribeRemoteCursors(() => {
                notify(cursorListeners);
              });
              stopCursorIdsSub = openedClient.subscribeRemoteCursorIds(() => {
                notify(cursorIdListeners);
              });
              stopReservationsSub = openedClient.subscribeRemoteReservations(
                () => {
                  notify(reservationListeners);
                }
              );
              stopReservationIdsSub =
                openedClient.subscribeRemoteReservationIds(() => {
                  notify(reservationIdListeners);
                });
              stopRecordSelectionsSub =
                openedClient.subscribeRemoteRecordSelections(() => {
                  notify(recordSelectionListeners);
                });
              stopRecordSelectionIdsSub =
                openedClient.subscribeRemoteRecordSelectionIds(() => {
                  notify(recordSelectionIdListeners);
                });
              for (const peer of perPeerListeners.keys()) {
                attachPeerSub(peer);
              }
              for (const peer of perPeerSelectionListeners.keys()) {
                attachPeerSelectionSub(peer);
              }
              for (const surface of pointerListeners.keys()) {
                attachPointerSub(surface);
              }
              for (const surface of pointerIdListeners.keys()) {
                attachPointerIdSub(surface);
              }
              for (const [peer, bySurface] of perPeerPointerListeners) {
                for (const surface of bySurface.keys()) {
                  attachPeerPointerSub(peer, surface);
                }
              }
              for (const surface of viewportListeners.keys()) {
                attachViewportSub(surface);
              }
              for (const surface of viewportIdListeners.keys()) {
                attachViewportIdSub(surface);
              }
              for (const [peer, bySurface] of perPeerViewportListeners) {
                for (const surface of bySurface.keys()) {
                  attachPeerViewportSub(peer, surface);
                }
              }
              for (const surface of spotlightIdListeners.keys()) {
                attachSpotlightIdSub(surface);
              }
              for (const targetPeer of followerIdListeners.keys()) {
                attachFollowerIdSub(targetPeer);
              }
              for (const peer of perPeerReservationListeners.keys()) {
                attachPeerReservationSub(peer);
              }
              for (const peer of perPeerRecordSelectionListeners.keys()) {
                attachPeerRecordSelectionSub(peer);
              }

              if (desiredOnline !== null) {
                openedClient.setOnline(desiredOnline);
              }
              if (hasDesiredPresenceFollow) {
                const openedPeer = openedClient.state().peer;

                if (
                  openedPeer !== undefined &&
                  desiredPresenceFollow === openedPeer
                ) {
                  desiredPresenceFollow = undefined;
                }
                openedClient.setPresenceFollow(desiredPresenceFollow ?? null);
              }
              if (hasDesiredPresenceMeta) {
                openedClient.setPresenceMeta(desiredPresenceMeta ?? null);
              }
              if (hasDesiredPresencePointer) {
                openedClient.setPresencePointer(desiredPresencePointer ?? null);
              }
              if (hasDesiredPresenceViewport) {
                openedClient.setPresenceViewport(
                  desiredPresenceViewport ?? null
                );
              }
              syncSnapshots();
              setOpening(false);
              for (const waiter of [...preOpenSyncWaiters]) {
                preOpenSyncWaiters.delete(waiter);
                openedClient.whenSynced().then(waiter.resolve, waiter.reject);
              }
              notify(cursorListeners);
              notify(cursorIdListeners);
              notify(reservationListeners);
              notify(reservationIdListeners);
              notify(recordSelectionListeners);
              notify(recordSelectionIdListeners);
              for (const set of perPeerListeners.values()) notify(set);
              for (const set of perPeerSelectionListeners.values()) notify(set);
              for (const set of pointerListeners.values()) notify(set);
              for (const set of pointerIdListeners.values()) notify(set);
              for (const bySurface of perPeerPointerListeners.values()) {
                for (const set of bySurface.values()) notify(set);
              }
              for (const set of viewportListeners.values()) notify(set);
              for (const set of viewportIdListeners.values()) notify(set);
              for (const bySurface of perPeerViewportListeners.values()) {
                for (const set of bySurface.values()) notify(set);
              }
              for (const set of spotlightIdListeners.values()) notify(set);
              for (const set of followerIdListeners.values()) notify(set);
              for (const set of perPeerReservationListeners.values()) {
                notify(set);
              }
              for (const set of perPeerRecordSelectionListeners.values()) {
                notify(set);
              }
            })
            .catch((error: unknown) => {
              if (
                released ||
                attemptId !== openAttempt ||
                error instanceof SyncOpenCancelledError
              ) {
                return;
              }
              setOpening(false);
              setStatus(
                Object.freeze({
                  connection: 'stopped' as const,
                  stalled: false,
                  stoppedReason: 'open-failed' as const,
                  unsent: 0,
                  version: null,
                })
              );
              rejectPreOpenWaiters(
                new Error('Sync session stopped (open-failed).')
              );
            });

          pendingOpen = currentOpen;
        };

        retryOpen = beginOpen;
        beginOpen();

        return () => {
          released = true;
          retryOpen = null;
          setOpening(true);
          rejectPreOpenWaiters(new Error('Sync session was destroyed.'));
          stopClientSub?.();
          stopClientSub = null;
          stopEventSub?.();
          stopEventSub = null;
          stopCursorsSub?.();
          stopCursorsSub = null;
          stopCursorIdsSub?.();
          stopCursorIdsSub = null;
          stopReservationsSub?.();
          stopReservationsSub = null;
          stopReservationIdsSub?.();
          stopReservationIdsSub = null;
          stopRecordSelectionsSub?.();
          stopRecordSelectionsSub = null;
          stopRecordSelectionIdsSub?.();
          stopRecordSelectionIdsSub = null;
          notifyObservers(
            editor,
            new Set([
              ...stopPerPeerSubs.values(),
              ...stopPerPeerSelectionSubs.values(),
              ...stopPointerSubs.values(),
              ...stopPointerIdSubs.values(),
              ...[...stopPerPeerPointerSubs.values()].flatMap((bySurface) => [
                ...bySurface.values(),
              ]),
              ...stopViewportSubs.values(),
              ...stopViewportIdSubs.values(),
              ...[...stopPerPeerViewportSubs.values()].flatMap((bySurface) => [
                ...bySurface.values(),
              ]),
              ...stopSpotlightIdSubs.values(),
              ...stopFollowerIdSubs.values(),
              ...stopPerPeerReservationSubs.values(),
              ...stopPerPeerRecordSelectionSubs.values(),
            ]),
            'snapshot-listener',
            (stop) => {
              stop();
            }
          );
          stopPerPeerSubs.clear();
          stopPerPeerSelectionSubs.clear();
          stopPointerSubs.clear();
          stopPointerIdSubs.clear();
          stopPerPeerPointerSubs.clear();
          stopViewportSubs.clear();
          stopViewportIdSubs.clear();
          stopPerPeerViewportSubs.clear();
          stopSpotlightIdSubs.clear();
          stopFollowerIdSubs.clear();
          stopPerPeerReservationSubs.clear();
          stopPerPeerRecordSelectionSubs.clear();
          if (client) {
            if (!injected) {
              rememberReopenWriter(options.room, actor, client.state().writer);
            }
            client.destroy();
            client = null;
            injected?.onClient?.(null);
          }
          setStatus(INITIAL_STATUS, false, Object.freeze([]));
          if (cachedKept.length > 0) {
            cachedKept = EMPTY_KEPT;
            notify(keptListeners);
          }
          notify(cursorListeners);
          notify(cursorIdListeners);
          notify(reservationListeners);
          notify(reservationIdListeners);
          notify(recordSelectionListeners);
          notify(recordSelectionIdListeners);
          for (const set of perPeerListeners.values()) notify(set);
          for (const set of perPeerSelectionListeners.values()) notify(set);
          for (const set of pointerListeners.values()) notify(set);
          for (const set of pointerIdListeners.values()) notify(set);
          for (const bySurface of perPeerPointerListeners.values()) {
            for (const set of bySurface.values()) notify(set);
          }
          for (const set of viewportListeners.values()) notify(set);
          for (const set of viewportIdListeners.values()) notify(set);
          for (const bySurface of perPeerViewportListeners.values()) {
            for (const set of bySurface.values()) notify(set);
          }
          for (const set of spotlightIdListeners.values()) notify(set);
          for (const set of followerIdListeners.values()) notify(set);
          for (const set of perPeerReservationListeners.values()) notify(set);
        };
      });

      onCleanup(() => {
        retryOpen = null;
        rejectPreOpenWaiters(new Error('Sync session was destroyed.'));
        setOpening(false);
        unregisterAdmissionCheck();
        unregisterCommitHandler();
        unregisterReadOnlyContributor();
        unregisterSyncPolicy();
        unregisterSyncAccess();
        controllers.delete(owner);
        boundSchemas.delete(owner);
        if (ACTIVE_CONTROLLERS.get(owner) === controller) {
          ACTIVE_CONTROLLERS.delete(owner);
        }
        unbindRoom();
      });
    },
    api: ({ editor }): SyncApi =>
      createViewSyncApi(editor, () => requireController(editor)),
    validate: ({ editor, schema }) => {
      const bound = boundSchemas.get(getEditorRuntimeOwner(editor));

      if (!bound) return;

      const next = schema.identity();
      const sameIdentity =
        bound.kind === next.kind &&
        bound.fingerprint === next.fingerprint &&
        (bound.kind === 'derived' ||
          (next.kind === 'named' &&
            bound.id === next.id &&
            bound.version === next.version));

      if (!sameIdentity) {
        const format = (id: EditorSchemaIdentity) =>
          id.kind === 'named'
            ? `${id.id}@${id.version}`
            : `derived(${id.fingerprint})`;

        throw new Error(
          `Cannot reconfigure the editor schema while connected to a sync room (local ${format(next)}, room ${format(bound)}).`
        );
      }
    },
  });
};

export type SyncPlugin = ReturnType<typeof sync>;

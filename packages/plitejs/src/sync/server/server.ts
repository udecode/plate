import {
  getAuthoredSyncCapability,
  readAuthoredView,
} from '../../core/authored-runtime';
import {
  DocumentChange,
  type DocumentChangeJson,
  getV4Steps,
  documentChangeBetween,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../../core/change/tokens';
import {
  collectRepairIdsFromSteps,
  type GridSchemaSpec,
  gridSchemaSpecOf,
} from '../../core/change/v4/grid';
import {
  mapV4StreamPoints,
  type MapV4PointOptions,
} from '../../core/change/v4/map-point';
import { withoutRepairOrphans } from '../../core/document-admission';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { isEditorLens } from '../../core/lens';
import {
  liftLensChange,
  mapCanonicalPresenceToLens,
  mapLensPresenceToCanonical,
  projectDocumentChangeFromSnapshots,
  projectDocumentWithLens,
  verifyLensCanonicalTransition,
} from '../../core/lens-change-project';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { applyDocumentChange } from '../../core/public-state';
import { EditorReadOnlyError } from '../../core/refusal';
import {
  createElementIdMint,
  type ElementIdMint,
  parseScopedElementId,
} from '../../core/reserved-element-id';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import {
  bindSharedRoom,
  registerSyncActorElementMint,
  registerSyncWriterScope,
} from '../../core/shared-room';
import { createAuthoredEditorView } from '../../editor-runtime-view';
import type {
  AnyEditor,
  Editor,
  EditorUpdateTransaction,
  EditorView,
  Value,
} from '../../interfaces/editor';
import { type EditorLens, EditorLensError } from '../../interfaces/lens';
import type {
  EditorSchemaIdentity,
  NamedEditorSchemaIdentity,
} from '../../interfaces/schema';
import { randomUuid } from '../../internal/random-uuid';
import { isPlainObject, readRoomEventFrame } from '../wire/json';
import {
  cloneWireSelection,
  encodePresenceServerFrame,
  isWireSelection,
  parsePresenceClientFrame,
  readPresenceMeta,
  readPresencePeerState,
  SYNC_PRESENCE_PREFIX,
  type SyncPresenceMeta,
  type SyncPresencePeerState,
  type SyncWireSelection,
} from '../wire/presence';
import {
  type SyncClientMessage,
  type SyncDocumentSnapshot,
  type SyncEntry,
  type SyncHello,
  type SyncReauth,
  type SyncReceipt,
  type SyncRoomEvent,
  type SyncServerMessage,
  type SyncSubmit,
  type SyncSubmitRefusal,
  SYNC_CLOSE,
  SYNC_LENS_WRITER,
  SYNC_MAX_BEFORE_WELCOME_BYTES,
  SYNC_MAX_EVENT_BYTES,
  SYNC_MAX_MESSAGE_BYTES,
  SYNC_MAX_TOKEN_LENGTH,
  SYNC_PING,
  SYNC_PONG,
  SYNC_PROTOCOL,
  SYNC_RULES,
  digestOf,
  dispositionOf,
  documentDigestOf,
  documentOf,
  judgeV4DecisionSpan,
  measureMessage,
  rebaseOver,
  sameDocument,
  setValuedIn,
  schemaFingerprintOf,
} from '../wire/protocol';
import { type MalformedSubmit, readClientMessage } from './client-message';
import {
  type ChangeClaim,
  delegatedAccessOf,
  isGrantExpired,
  isValidPolicyCode,
  readEntryMeta,
  readSyncGrant,
  type SyncAtHead,
  type SyncAuthored,
  type SyncCover,
  type SyncGrant,
  type SyncHead,
  type SyncJudgeView,
  type SyncStep,
  type SyncTakeBack,
} from './grant';
import { ownersToBind, seedOwnersOf } from './owners';
import type {
  ChangeOwner,
  Checkpoint,
  ScopeRecord,
  StoredEntry,
  StoredRoom,
  SyncStorage,
} from './storage';
import { checkV4Admission, EVENT_SCOPE_PREFIX } from './v4-admission';
import {
  type LaterEntry,
  v4OwnTakeBack,
  v4PutAllIndexOf,
  v4PutEntryAt,
  v4TakeBack,
} from './v4-take-back';

const IDLE_MS = 60_000;
const CHECKPOINT_EVERY = 256;
const CHECKPOINT_BYTES = SYNC_MAX_MESSAGE_BYTES;
const READ_BYTES = CHECKPOINT_BYTES + SYNC_MAX_MESSAGE_BYTES;
const TAKE_BACK_SCAN = 256;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_WAITING = 8;
const MAX_REFUSED = MAX_WAITING;
const MAX_WAITING_BYTES =
  SYNC_MAX_MESSAGE_BYTES + SYNC_MAX_BEFORE_WELCOME_BYTES;

const ABUSE_REFUSALS: ReadonlySet<string> = new Set<SyncSubmitRefusal>([
  'digest',
  'grant',
  'invalid',
  'reused',
  'writer',
]);

const REMOTE = { tags: ['collaboration', 'history-skip'] } as const;
const SERVER_ADMIT = {
  tags: ['collaboration', 'history-skip', 'sync-admit'],
} as const;
const SERVER_WRITER = 'server';

const seedScopesOf = (document: JsonEditorValue): readonly ScopeRecord[] => {
  const seen = new Map<string, number>();
  const visit = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string') {
        const parsed = parseScopedElementId(node.id);

        if (parsed) {
          const prior = seen.get(parsed.scope);

          if (prior === undefined || parsed.counter > prior) {
            seen.set(parsed.scope, parsed.counter);
          }
        }
      }
      visit(node.children);
    }
  };

  visit(document.children);
  if (document.roots) {
    for (const nodes of Object.values(document.roots)) {
      visit(nodes);
    }
  }
  const eventRecords = document.records?.['authored-events'];

  if (eventRecords) {
    for (const entry of Object.values(eventRecords)) {
      const scope =
        entry && typeof entry === 'object' ? entry.scope : undefined;

      if (typeof scope === 'string' && scope.length > 0) {
        seen.set(`${EVENT_SCOPE_PREFIX}${scope}`, -1);
      }
    }
  }

  return [...seen.entries()].map(([scope, maxCounter]) => ({
    maxCounter,
    scope,
    writer: null,
  }));
};

const AUTHORED_RECORD_SET_NAMES = new Set([
  'authored-contexts',
  'authored-events',
  'authored-meta',
  'authored-verdicts',
]);

function plainCovers(
  step: SyncStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): SyncCover;
function plainCovers(
  step: SyncStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  head: SyncHead | undefined
): SyncAtHead | SyncCover;
function plainCovers(
  _step: SyncStep,
  grant: SyncGrant,
  _schema: CompiledEditorSchema,
  head?: SyncHead
): SyncAtHead | SyncCover {
  if (grant.access !== 'edit') {
    return { kind: 'refused', why: { kind: 'uncovered' } };
  }

  return head ? { kind: 'at-head' } : { claims: [], kind: 'covered' };
}

const PLAIN_AUTHORED: SyncAuthored = Object.freeze({
  claimsIn: () => [],
  covers: plainCovers,
  decidedIn: () => [],
});

const resolveRoomAuthored = (
  editor: AnyEditor,
  explicit?: SyncAuthored
): Readonly<{ authored: SyncAuthored; hasAuthored: boolean }> => {
  const capability = explicit ?? getAuthoredSyncCapability(editor);
  const compiled = getCompiledEditorSchema(editor);

  if (!capability) {
    for (const setName of compiled.recordSets.keys()) {
      if (AUTHORED_RECORD_SET_NAMES.has(setName)) {
        throw new Error(
          `Sync room schema declares authored record set "${setName}", so authored() must be installed on the room editor.`
        );
      }
    }

    return { authored: PLAIN_AUTHORED, hasAuthored: false };
  }

  return { authored: capability, hasAuthored: true };
};

export type { SyncAccess, SyncDelegatedActor, SyncGrant } from './grant';

/** Ephemeral non-socket presence update for a server actor (such as an AI agent). */
export type SyncServerPresenceInput = Readonly<{
  /** Optional room epoch guard; updates for a mismatched loaded epoch are ignored. */
  epoch?: string;
  meta?: SyncPresenceMeta;
  selection: SyncWireSelection | null;
  /** Lease duration in ms (default 30_000; throws RangeError outside 1_000..120_000; clamped by grant.expiresAt). */
  ttlMs?: number;
  /** Authoritative room version that produced `selection` (required when `selection !== null` on an unloaded room). */
  version?: number;
}>;

/** Options identifying one non-socket server presence lease slot. */
export type SyncServerPresenceOptions = Readonly<{
  /** Optional lease slot ID (1..64 of `[A-Za-z0-9._-]`, default `'default'`). */
  leaseId?: string;
}>;

/** Serializable server presence lease snapshot persisted across DO hibernation. */
export type SyncPresenceLeaseSnapshot = Readonly<{
  actor: string;
  epoch: string | null;
  expiresAt: number;
  generation: number;
  peer: string;
  presence: SyncPresencePeerState;
}>;

/** Internal host bridge persisting non-socket server presence leases across hibernation. */
export type SyncPresenceLeaseHost = Readonly<{
  clearRoom: (room: string) => void;
  put: (room: string, lease: SyncPresenceLeaseSnapshot) => void;
  remove: (room: string, peer: string) => void;
}>;

/** Room identifier and strict auth token passed to `authorize(request)`. */
export type SyncRequest = Readonly<{ room: string; token: string }>;

/** Host-supplied connection request. `token` is optional because protocol v2 sends it in `hello`. */
export type SyncConnectRequest = Readonly<{ room: string; token?: string }>;

/** Selector targeting connected peers in `disconnect` and `updateGrant`. */
export type SyncPeerMatch =
  | Readonly<{ actor: string; peer?: string }>
  | Readonly<{ actor?: string; peer: string }>;

/**
 * Selects live joined peers for `SyncServer.broadcast` and `SyncServer.disconnect`.
 * Predicate functions must be synchronous and return literal `true` to match.
 */
export type SyncBroadcastMatch =
  | SyncPeerMatch
  | ((grant: SyncGrant, peer: string) => boolean);

/** Snapshot of one live joined peer connected to a sync room. */
export type SyncConnectedPeer = Readonly<{
  grant: SyncGrant;
  peer: string;
}>;

/** Room context passed to `SyncServerOptions.lens` and `projectionKey`. */
export type SyncLensContext = Readonly<{
  room: string;
}>;

/** Compact projected stream cursor persisted across Durable Object hibernation. */
export type SyncProjectedConnectionCursor = Readonly<{
  projectedVersion: number;
  projectionToken: string;
  ring: ReadonlyArray<readonly [number, number]>;
  sentCanonicalVersion: number;
}>;

/**
 * What a connection holds between two messages, as plain data, so a host
 * whose platform drops its memory can keep the connection alive across it.
 */
export type SyncConnectionSnapshot =
  | Readonly<{ kind: 'closed' }>
  | Readonly<{ kind: 'pending'; peer: string; since: number }>
  | Readonly<{
      epoch: string;
      grant: SyncGrant;
      kind: 'joined';
      lensCursor?: SyncProjectedConnectionCursor;
      peer: string;
      presence: SyncPresencePeerState | null;
      refused: number;
      schema: string;
    }>;

/** Handle for one connected peer socket managed by a sync server. */
export type SyncConnection = Readonly<{
  close: () => void;
  /** Settles once the message is handled; turn failures call `onError` and close with 1011. */
  receive: (data: string) => Promise<void>;
}>;

/** Room view passed to `server.run` and `server.update` callbacks. */
export type SyncServerEditorView<TEditor> = Omit<TEditor, 'root'> &
  Pick<EditorView, 'root'>;

type SyncServerUpdateTransaction<TEditor extends AnyEditor> =
  TEditor extends Editor<infer V, infer TPlugins>
    ? EditorUpdateTransaction<V, TPlugins>
    : EditorUpdateTransaction;

/** Outcome of one serialized room turn run via `server.run`. */
export type SyncServerRunResult<T> =
  | Readonly<{
      epoch?: string;
      ok: true;
      receipt: SyncReceipt | null;
      value: T;
      version?: number;
    }>
  | Readonly<{
      epoch?: string;
      ok: false;
      receipt: SyncReceipt;
    }>;

/**
 * Connects a socket host. A `restored` snapshot reinstates a connection the
 * host kept across a restart without a new hello: nothing is sent or authorized.
 */
export type SyncConnect = (
  host: Readonly<{
    close: (code?: number, reason?: string) => void;
    onSnapshot?: (snapshot: SyncConnectionSnapshot) => void;
    send: (data: string) => void;
  }>,
  request: SyncConnectRequest,
  restored?: SyncConnectionSnapshot
) => SyncConnection;

/** Options for `SyncServer.getDocument`. */
export type SyncGetDocumentOptions =
  | Readonly<{ grant?: undefined; raw?: false; version?: number }>
  | Readonly<{ grant: SyncGrant; raw?: false; version?: number }>
  | Readonly<{ grant?: undefined; raw: true; version?: number }>;

/** Conditional head guard for `server.run` and `server.update`. */
export type SyncServerTurnOptions = Readonly<{
  ifHead?: Readonly<{ epoch: string; version: number }>;
}>;

/** Authoritative sync server returned by `createSyncServer`. */
export type SyncServer<TEditor extends AnyEditor = Editor> = Readonly<{
  /**
   * Pushes one ephemeral JSON room event to live joined peers on this server
   * instance without writing to `SyncStorage`. Serialized after prior turns in
   * `name`; best-effort and does not certify catch-up after a host restart.
   */
  broadcast: (
    name: string,
    event: SyncRoomEvent,
    match?: SyncBroadcastMatch
  ) => Promise<void>;
  connect: SyncConnect;
  disconnect: (name: string, match?: SyncBroadcastMatch) => Promise<void>;
  getDocument: (
    name: string,
    options?: SyncGetDocumentOptions
  ) => Promise<SyncDocumentSnapshot | null>;
  /** Returns a frozen snapshot of live joined peers and their grants in `name`. */
  listPeers: (name: string) => readonly SyncConnectedPeer[];
  resetEpoch: (name: string) => Promise<StoredRoom>;
  run: <T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: SyncServerTurnOptions
  ) => Promise<SyncServerRunResult<T>>;
  /**
   * Publishes or clears (`presence: null`) an ephemeral non-socket presence lease
   * for a server actor without writing to `SyncStorage`.
   */
  setPresence: (
    name: string,
    grant: SyncGrant,
    presence: SyncServerPresenceInput | null,
    options?: SyncServerPresenceOptions
  ) => Promise<void>;
  update: (
    name: string,
    grant: SyncGrant,
    fn: (
      tx: SyncServerUpdateTransaction<TEditor>,
      view: SyncServerEditorView<TEditor>
    ) => void,
    options?: SyncServerTurnOptions
  ) => Promise<SyncReceipt | null>;
  updateGrant: (
    name: string,
    match: SyncPeerMatch,
    grant: SyncGrant
  ) => Promise<void>;
}>;

/** Context passed to `SyncServerOptions.migrate` when an ascending named schema loads an older room. */
export type SyncMigrateContext = Readonly<{
  document: JsonEditorValue;
  from: NamedEditorSchemaIdentity;
  room: string;
  to: NamedEditorSchemaIdentity;
}>;

/** Context passed to `SyncServerOptions.onAdmit` for non-empty candidate writes. */
export type SyncAdmitContext = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChangeJson;
  epoch: string;
  grant: SyncGrant;
  principal: string;
  room: string;
  source: 'peer' | 'server';
  version: number;
  writer: string;
}>;

/** Decision returned by `SyncServerOptions.onAdmit`. */
export type SyncAdmitDecision =
  | Readonly<{
      allow: true;
      entryMeta?: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      allow: false;
      code?: string;
      reason: 'grant' | 'policy';
    }>;

/** Context passed to `SyncServerOptions.onBeforeCompact` before pruning history through `throughVersion`. */
export type SyncBeforeCompactContext = Readonly<{
  epoch: string;
  floor: number;
  room: string;
  throughVersion: number;
}>;

/** Event delivered to `SyncServerOptions.onSettled` on an out-of-turn per-room observer chain. */
export type SyncSettledEvent = Readonly<{
  actor: string;
  at: number;
  change?: DocumentChangeJson;
  entryMeta?: Readonly<Record<string, unknown>>;
  epoch: string;
  principal: string;
  room: string;
  seq: number;
  source: 'peer' | 'server';
  status: 'accepted' | 'satisfied';
  version: number;
  writer: string;
}>;

/** Event delivered to `SyncServerOptions.onRefused` on an out-of-turn per-room observer chain. */
export type SyncRefusedEvent = Readonly<{
  actor?: string;
  code?: string;
  epoch?: string;
  kind: 'join' | 'run' | 'submit';
  peer?: string;
  reason: string;
  room: string;
  seq?: number;
  writer?: string;
}>;

export type SyncServerOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
> = Readonly<{
  /** Null refuses the connection. */
  authorize: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
  authored?: SyncAuthored;
  /** A fresh headless editor with the schema every tab of the room uses. */
  editor: () => TEditor;
  /**
   * Optional checkpoint interval in entries (positive integer, default 256).
   */
  checkpointEvery?: number;
  /**
   * The most bytes of change JSON the room logs in one entry, at most and by
   * default `SYNC_MAX_MESSAGE_BYTES`.
   */
  maxChangeBytes?: number;
  /**
   * Optional app-boundary migration hook called when loading a room stored
   * under an older version of the same named schema lineage. Returning `null`
   * or `undefined` fails closed.
   */
  migrate?: (
    context: SyncMigrateContext
  ) =>
    | Promise<JsonEditorValue | null | undefined>
    | JsonEditorValue
    | null
    | undefined;
  /**
   * Optional server policy admission hook called on non-empty candidate writes
   * after core schema/grant/v4 admission and before durable settlement.
   */
  onAdmit?: (
    context: SyncAdmitContext
  ) => Promise<SyncAdmitDecision> | SyncAdmitDecision;
  /**
   * Optional pre-compaction archival/veto hook called only when a checkpoint
   * would advance `floor` (`throughVersion > floor`). Returning `false` or
   * throwing preserves history while still writing the new checkpoint.
   */
  onBeforeCompact?: (
    context: SyncBeforeCompactContext
  ) => Promise<boolean | void> | boolean | void;
  /** Called when an inbound connection turn fails (defaults to `console.error`). */
  onError?: (error: unknown) => void;
  /**
   * Optional detached per-room observer for terminal join, submit, and server
   * run refusals. Runs outside the room turn so callbacks may call `server.*`.
   */
  onRefused?: (event: SyncRefusedEvent) => Promise<void> | void;
  /**
   * Optional detached per-room observer for accepted and satisfied settlements
   * (never duplicate retries). Runs outside the room turn in settlement order.
   */
  onSettled?: (event: SyncSettledEvent) => Promise<void> | void;
  /** Internal host hook for persisting non-socket presence leases across hibernation. */
  presenceLeaseHost?: SyncPresenceLeaseHost;
  /**
   * Optional grant-bound bidirectional `#4` `EditorLens` resolver for `read`,
   * `edit`, and `suggest` peers, `server.run`, `server.update`, and
   * `server.getDocument`. Return `null` for full canonical access (or to fall
   * back to `projectRead` for `access: 'read'`).
   */
  lens?: (grant: SyncGrant, context: SyncLensContext) => EditorLens | null;
  /**
   * Optional read projection hook for `access: 'read'` peers and
   * `server.getDocument(..., { grant })` when `lens` returns `null` or is unset.
   * Runs on a deep clone of the canonical document.
   */
  projectRead?: (
    document: JsonEditorValue,
    grant: SyncGrant
  ) => JsonEditorValue;
  /**
   * Optional cache key for memoizing `lens` and `projectRead` across peers
   * sharing the same effective projection within one room version (defaults to
   * `JSON.stringify(grant)`).
   */
  projectionKey?: (grant: SyncGrant, context?: SyncLensContext) => string;
  /**
   * History retention window in milliseconds before checkpoint compaction
   * (default 30 days). Pass `null` to disable compaction completely.
   */
  retentionMs?: number | null;
  storage: SyncStorage;
  /**
   * `idle` unloads a room 60 s after its last message. `host` never unloads,
   * for a host whose platform drops the whole server when it idles.
   */
  unload?: 'host' | 'idle';
}>;

type CachedProjectionEntry = Readonly<{
  document: JsonEditorValue;
  snapshot?: LensProjectionSnapshot;
}>;

type Peer = {
  canonicalToProjected: Map<number, number>;
  deliver: (message: SyncServerMessage) => void;
  emitSnapshot: () => void;
  grant: SyncGrant | null;
  grantRevision: number;
  id: string;
  lastDeliveredPresence: Map<string, string>;
  lastProjected: JsonEditorValue | null;
  lens: EditorLens | null;
  lensVersion: number;
  needsRestoredPresenceSeed: boolean;
  open: boolean;
  presence: SyncPresencePeerState | null;
  projectedToCanonical: Map<number, number>;
  projectionToken: string | null;
  rejoining: boolean;
  sendRaw: (data: string) => void;
  sentThrough: number | null;
  teardown: (code?: number, reason?: string) => void;
  welcomedEpoch: string | null;
};

type LoadedRoom = {
  actorMints: Map<string, ElementIdMint>;
  authored: SyncAuthored;
  checkpointed: number;
  editor: AnyEditor;
  epoch: string;
  floor: number;
  gridSpec: GridSchemaSpec | null;
  hasAuthored: boolean;
  head: number;
  headEntry: SyncEntry | null;
  isSetValued: DocumentSetPropertyResolver;
  logged: number;
  name: string;
  prevProjectionCache: Map<string, CachedProjectionEntry>;
  prevProjectionCacheVersion: number;
  projectionCache: Map<string, CachedProjectionEntry>;
  projectionCacheVersion: number;
  revision: number;
  rules: number;
  schema: string;
  schemaIdentity: EditorSchemaIdentity | null;
  serving: boolean;
  upgradeVersion: number;
  value: JsonEditorValue;
};

type ServerPresenceLease = {
  actor: string;
  epoch: string | null;
  expiresAt: number;
  generation: number;
  peer: string;
  presence: SyncPresencePeerState;
  timer?: ReturnType<typeof setTimeout>;
};

const MAX_HOOK_DEPTH = 4;

type HookAsyncFrame = Readonly<{
  depth: number;
  room: string;
  serverToken: object;
}>;

type HookAsyncStorageLike = Readonly<{
  getStore: () => HookAsyncFrame | undefined;
  run: <T>(store: HookAsyncFrame, callback: () => T) => T;
}>;

const createHookAsyncStorage = (): HookAsyncStorageLike | null => {
  try {
    const proc = (
      globalThis as {
        process?: { getBuiltinModule?: (id: string) => unknown };
      }
    ).process;
    const mod = proc?.getBuiltinModule?.('node:async_hooks') as
      | { AsyncLocalStorage?: new () => HookAsyncStorageLike }
      | undefined;

    return mod?.AsyncLocalStorage ? new mod.AsyncLocalStorage() : null;
  } catch {
    return null;
  }
};

const HOOK_ASYNC_STORAGE = createHookAsyncStorage();

const sameGrantAuthorization = (
  left: SyncGrant | null,
  right: SyncGrant | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.access !== right.access ||
    left.actor !== right.actor ||
    left.decide !== right.decide
  ) {
    return false;
  }

  return (
    JSON.stringify(left.delegatedActors ?? null) ===
      JSON.stringify(right.delegatedActors ?? null) &&
    JSON.stringify(left.meta ?? null) === JSON.stringify(right.meta ?? null)
  );
};

type Slot = {
  actorGrantEpoch: Map<string, number>;
  connections: Set<Peer>;
  grantEpoch: number;
  hookDepth: number;
  hookTurns: Array<Promise<unknown>>;
  idle?: ReturnType<typeof setTimeout>;
  observerChain: Promise<void>;
  peers: Set<Peer>;
  pendingObservers: number;
  pendingTurns: number;
  room: LoadedRoom | null;
  serverPresence: Map<string, ServerPresenceLease>;
  syncHookDepth: number;
};

type InternalServerLeaseHooks = Readonly<{
  hydrateLeases: (
    room: string,
    leases: readonly SyncPresenceLeaseSnapshot[]
  ) => void;
  pruneLeases: (room: string, now: number) => Promise<void>;
}>;

const SERVER_LEASE_HOOKS = new WeakMap<object, InternalServerLeaseHooks>();

const serverLeaseKeyOf = (server: object): object => {
  const candidate = (server as { setPresence?: unknown }).setPresence;

  return typeof candidate === 'function' ? candidate : server;
};

/** Hydrates persisted non-socket presence leases into a waking `SyncServer` host. */
export const hydrateSyncServerPresenceLeases = (
  server: object,
  room: string,
  leases: readonly SyncPresenceLeaseSnapshot[]
): void => {
  SERVER_LEASE_HOOKS.get(serverLeaseKeyOf(server))?.hydrateLeases(room, leases);
};

/** Sweeps expired non-socket presence leases on a `SyncServer` host and broadcasts `presence_leave`. */
export const pruneSyncServerPresenceLeases = (
  server: object,
  room: string,
  now = Date.now()
): Promise<void> =>
  SERVER_LEASE_HOOKS.get(serverLeaseKeyOf(server))?.pruneLeases(room, now) ??
  Promise.resolve();

const DEFAULT_SERVER_PRESENCE_TTL_MS = 30_000;
const MIN_SERVER_PRESENCE_TTL_MS = 1000;
const MAX_SERVER_PRESENCE_TTL_MS = 120_000;
const MAX_SERVER_PRESENCE_LEASES = 32;
const SERVER_LEASE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SERVER_PRESENCE_POINT_OPTIONS: MapV4PointOptions = {
  insertAssociation: 1,
  splitAssociation: -1,
};

const serverPresencePeerIdOf = (actor: string, leaseId: string): string =>
  `server:${actor.length}:${actor}:${leaseId}`;

const toLeaseSnapshot = (
  lease: ServerPresenceLease
): SyncPresenceLeaseSnapshot => ({
  actor: lease.actor,
  epoch: lease.epoch,
  expiresAt: lease.expiresAt,
  generation: lease.generation,
  peer: lease.peer,
  presence: lease.presence,
});

type Member = Readonly<{ epoch: string; grant: SyncGrant; schema: string }>;

declare const coveredByGrant: unique symbol;

type CoveredStep = SyncStep &
  Readonly<{
    [coveredByGrant]: true;
    judge?: SyncJudgeView;
    matchesRebased?: (
      rebased: JsonEditorValue,
      decided: JsonEditorValue
    ) => boolean;
    owners: readonly ChangeOwner[];
    replayedIds?: ReadonlySet<string>;
    structure: boolean;
  }>;

type Admission =
  | Readonly<{
      bytes: number;
      commit: DocumentChange;
      headValue: JsonEditorValue;
      kind: 'admitted';
      published: DocumentChangeJson;
      text: string;
    }>
  | Readonly<{
      code?: string;
      countAbuse?: boolean;
      kind: 'refused';
      reason: SyncSubmitRefusal;
    }>;

const attempt = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

const refusal = (
  {
    seq,
    txId,
    writer,
  }: Readonly<{ seq: number; txId?: string; writer: string }>,
  reason: SyncSubmitRefusal,
  version: number,
  code?: string
): SyncReceipt => ({
  ...(code === undefined ? {} : { code }),
  reason,
  seq,
  status: 'refused',
  ...(txId === undefined ? {} : { txId }),
  type: 'receipt',
  version,
  writer,
});

const entryOf = ({ change, seq, version, writer }: StoredEntry): SyncEntry => ({
  change,
  seq,
  version,
  writer,
});

const valueOf = (editor: AnyEditor): JsonEditorValue =>
  documentOf(editor.read.value());

const servesSchema = (room: LoadedRoom, schema: string) =>
  room.serving && schema === room.schema;

/**
 * The authority for sync rooms. It admits each batch once, in log order, and
 * answers every retry from the receipt it stored with the entry.
 */
export const createSyncServer = <TEditor extends AnyEditor = Editor>({
  authorize,
  authored,
  checkpointEvery = CHECKPOINT_EVERY,
  editor: createEditor,
  lens: resolveLensOption,
  maxChangeBytes = SYNC_MAX_MESSAGE_BYTES,
  migrate,
  onAdmit,
  onBeforeCompact,
  onError = (error) => {
    console.error('The sync room failed a turn.', error);
  },
  onRefused,
  onSettled,
  presenceLeaseHost,
  projectRead,
  projectionKey,
  retentionMs = RETENTION_MS,
  storage,
  unload: unloadAfter = 'idle',
}: SyncServerOptions<Value, readonly [], TEditor>): SyncServer<TEditor> => {
  if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 1) {
    throw new RangeError(
      'checkpointEvery must be a positive safe whole number.'
    );
  }
  if (
    retentionMs !== null &&
    (typeof retentionMs !== 'number' ||
      !Number.isFinite(retentionMs) ||
      retentionMs < 0)
  ) {
    throw new RangeError(
      'retentionMs must be a non-negative finite number or null.'
    );
  }
  if (
    !Number.isSafeInteger(maxChangeBytes) ||
    maxChangeBytes <= 0 ||
    maxChangeBytes > SYNC_MAX_MESSAGE_BYTES
  ) {
    throw new RangeError(
      `maxChangeBytes must be a whole number from 1 to ${SYNC_MAX_MESSAGE_BYTES}.`
    );
  }

  const createRoomEditor = () => {
    const editor = createEditor();

    bindSharedRoom(editor);

    return editor;
  };
  const reportError = (error: unknown) => {
    try {
      const reporter: (error: unknown) => unknown = onError;

      void Promise.resolve(reporter(error)).catch(() => {});
    } catch {
      // Never let a failing error reporter abort connection teardown.
    }
  };

  const slots = new Map<string, Slot>();

  const validateZeroRewrite = (
    candidate: JsonEditorValue,
    isSetValued: DocumentSetPropertyResolver
  ): boolean => {
    try {
      const probe: AnyEditor = createRoomEditor();
      const normalized = documentOf(candidate);

      probe.read.schema.assertDocument(normalized);

      const change = documentChangeBetween(valueOf(probe), normalized, {
        isSetValued,
      });

      if (!change.empty) {
        probe.update(REMOTE, () => {
          applyDocumentChange(getEditorRuntimeOwner(probe), change);
        });
      }

      return sameDocument(valueOf(probe), normalized);
    } catch {
      return false;
    }
  };

  const load = async (name: string): Promise<LoadedRoom> => {
    const editor = createRoomEditor();
    const { authored: roomAuthored, hasAuthored } = resolveRoomAuthored(
      editor,
      authored
    );
    const schema = await schemaFingerprintOf(editor);
    const schemaIdentity = editor.read.schema.identity();
    const document = valueOf(editor);
    const isSetValued = setValuedIn(editor);
    const makeRoom = (stored: StoredRoom): LoadedRoom => ({
      actorMints: new Map(),
      authored: roomAuthored,
      checkpointed: stored.floor,
      editor,
      epoch: stored.epoch,
      floor: stored.floor,
      gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
      hasAuthored,
      head: stored.head,
      headEntry: null,
      isSetValued,
      logged: 0,
      name,
      prevProjectionCache: new Map(),
      prevProjectionCacheVersion: -1,
      projectionCache: new Map(),
      projectionCacheVersion: -1,
      revision: stored.revision,
      rules: stored.rules,
      schema,
      schemaIdentity: stored.schemaIdentity,
      serving: false,
      upgradeVersion: stored.upgradeVersion,
      value: document,
    });

    for (let loadAttempt = 0; loadAttempt < 3; loadAttempt += 1) {
      await storage.load(name, {
        checkpoint: { at: Date.now(), document, version: 0 },
        owners: () =>
          seedOwnersOf(
            roomAuthored.claimsIn(document),
            roomAuthored.decidedIn(document)
          ),
        rules: SYNC_RULES,
        schema,
        schemaIdentity,
        scopes: () => seedScopesOf(document),
      });

      const snapshot = await storage.readSnapshot(name);

      if (!snapshot) {
        throw new Error(`Room ${name} has no consistent snapshot at load.`);
      }

      let stored = snapshot.room;
      const room = makeRoom(stored);

      // Exact schema match: backfill legacy pre-Lane-2 rooms lacking schemaIdentity.
      if (stored.schema === schema) {
        if (stored.schemaIdentity === null) {
          const backfilled = await storage.updateSchema(name, {
            expected: {
              epoch: stored.epoch,
              head: stored.head,
              revision: stored.revision,
            },
            expectedSchema: stored.schema,
            rules: SYNC_RULES,
            schema,
            schemaIdentity,
            upgradeVersion: stored.upgradeVersion,
          });

          if (!backfilled.ok) continue;
          stored = backfilled.room;
          room.revision = stored.revision;
          room.rules = stored.rules;
          room.schemaIdentity = stored.schemaIdentity;
        }

        const { baseValue } = replayEntries(
          name,
          snapshot.checkpoint,
          snapshot.entries,
          stored.head
        );

        room.value = baseValue;
        room.checkpointed = snapshot.checkpoint.version;
        room.logged = snapshot.logged;
        serveFromHead(room);

        return room;
      }

      // Lineage-ordered ascending schema evolution: requires named identity,
      // matching lineage id, and non-decreasing version and rules.
      const from = stored.schemaIdentity;

      if (
        !from ||
        from.kind !== 'named' ||
        schemaIdentity.kind !== 'named' ||
        from.id !== schemaIdentity.id ||
        from.version > schemaIdentity.version ||
        stored.rules > SYNC_RULES
      ) {
        return room;
      }

      const { baseValue } = replayEntries(
        name,
        snapshot.checkpoint,
        snapshot.entries,
        stored.head
      );
      const expected = {
        epoch: stored.epoch,
        head: stored.head,
        revision: stored.revision,
      };

      if (from.version < schemaIdentity.version) {
        if (migrate) {
          let migrated: JsonEditorValue | null | undefined;

          try {
            migrated = await migrate({
              document: structuredClone(documentOf(baseValue)),
              from,
              room: name,
              to: schemaIdentity,
            });
          } catch (error) {
            reportError(error);

            return room;
          }

          if (
            !migrated ||
            typeof migrated !== 'object' ||
            !validateZeroRewrite(migrated, isSetValued)
          ) {
            return room;
          }

          const nextDoc = documentOf(migrated);

          if (sameDocument(nextDoc, baseValue) && stored.rules === SYNC_RULES) {
            const promoted = await storage.updateSchema(name, {
              expected,
              expectedSchema: stored.schema,
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              upgradeVersion: stored.head,
            });

            if (!promoted.ok) continue;
            const promotedRoom = makeRoom(promoted.room);

            promotedRoom.value = baseValue;
            promotedRoom.checkpointed = snapshot.checkpoint.version;
            promotedRoom.logged = snapshot.logged;
            serveFromHead(promotedRoom);

            return promotedRoom;
          }

          const resetResult = await storage.reset(
            name,
            {
              checkpoint: {
                at: Date.now(),
                document: nextDoc,
                version: 0,
              },
              owners: () =>
                seedOwnersOf(
                  roomAuthored.claimsIn(nextDoc),
                  roomAuthored.decidedIn(nextDoc)
                ),
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              scopes: () => seedScopesOf(nextDoc),
            },
            expected
          );

          if (!resetResult.ok) continue;

          const migratedRoom = makeRoom(resetResult.room);

          migratedRoom.value = nextDoc;
          migratedRoom.checkpointed = 0;
          migratedRoom.logged = 0;
          serveFromHead(migratedRoom);

          return migratedRoom;
        }

        if (
          stored.rules !== SYNC_RULES ||
          !validateZeroRewrite(baseValue, isSetValued)
        ) {
          return room;
        }

        const promoted = await storage.updateSchema(name, {
          expected,
          expectedSchema: stored.schema,
          rules: SYNC_RULES,
          schema,
          schemaIdentity,
          upgradeVersion: stored.head,
        });

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      // Same named version: allow rules-only promotion only when fingerprint is identical.
      if (
        from.fingerprint === schemaIdentity.fingerprint &&
        stored.rules < SYNC_RULES &&
        validateZeroRewrite(baseValue, isSetValued)
      ) {
        const promoted = await storage.updateSchema(name, {
          expected,
          expectedSchema: stored.schema,
          rules: SYNC_RULES,
          schema,
          schemaIdentity,
          upgradeVersion: stored.head,
        });

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      return room;
    }

    throw new Error(`Room ${name} could not resolve concurrent schema update.`);
  };

  const serveFromHead = (room: LoadedRoom) => {
    const { editor, isSetValued, value } = room;
    const change = documentChangeBetween(valueOf(editor), value, {
      isSetValued,
    });

    if (!change.empty) {
      editor.update(REMOTE, () => {
        applyDocumentChange(getEditorRuntimeOwner(editor), change);
      });
    }
    room.serving = sameDocument(valueOf(editor), value);
  };

  const renewEditor = (room: LoadedRoom) => {
    room.editor = createRoomEditor();
    serveFromHead(room);
  };

  const rollbackRoomEditor = (room: LoadedRoom, changes: DocumentChange) => {
    const inverse = attempt(() => changes.invert(room.value));

    if (!inverse) {
      renewEditor(room);

      return;
    }

    try {
      room.editor.update(REMOTE, () => {
        applyDocumentChange(getEditorRuntimeOwner(room.editor), inverse);
      });
    } catch {
      renewEditor(room);

      return;
    }

    if (!sameDocument(valueOf(room.editor), room.value)) {
      renewEditor(room);
    }
  };

  const actorMintOf = (room: LoadedRoom, actor: string): ElementIdMint => {
    let mint = room.actorMints.get(actor);

    if (!mint) {
      mint = createElementIdMint();
      room.actorMints.set(actor, mint);
    }

    return mint;
  };

  const checkpointAt = async (name: string, version: number) => {
    const checkpoint = await storage.checkpoint(name, version);

    if (!checkpoint) {
      throw new Error(`Room ${name} has no checkpoint at ${version}.`);
    }

    return checkpoint;
  };

  const replayEntries = (
    name: string,
    checkpoint: Checkpoint,
    entries: readonly StoredEntry[],
    base: number
  ) => {
    let baseValue: JsonEditorValue = checkpoint.document;
    let expectedVersion = checkpoint.version + 1;
    const gap: Array<Readonly<{ change: DocumentChange; writer: string }>> = [];

    for (const entry of entries) {
      if (entry.version !== expectedVersion) {
        throw new Error(
          `Room ${name} entry log gap at version ${expectedVersion} (saw ${entry.version}).`
        );
      }
      expectedVersion += 1;

      const change = DocumentChange.fromJSON(entry.change);

      if (entry.version <= base) baseValue = change.apply(baseValue);
      else gap.push({ change, writer: entry.writer });
    }
    if (expectedVersion <= base) {
      throw new Error(
        `Room ${name} entry log ended at ${expectedVersion - 1} before base ${base}.`
      );
    }

    return { baseValue, gap };
  };

  const replay = async (name: string, checkpoint: Checkpoint, base: number) =>
    replayEntries(
      name,
      checkpoint,
      await storage.entries(name, checkpoint.version),
      base
    );

  const storedHistory = async (room: LoadedRoom, base: number) => {
    if (
      base < room.floor ||
      base < (await storage.reach(room.name, READ_BYTES))
    ) {
      return null;
    }

    const [at] = await storage.checkpoints(room.name, base);

    if (at === undefined) return null;

    return replay(room.name, await checkpointAt(room.name, at.version), base);
  };

  const historyOf = (room: LoadedRoom, base: number) =>
    base === room.head
      ? { baseValue: room.value, gap: [] }
      : storedHistory(room, base);

  const unload = (name: string, slot: Slot) => {
    slot.room = null;
    if (
      slots.get(name) === slot &&
      slot.connections.size === 0 &&
      slot.peers.size === 0 &&
      slot.pendingTurns === 0 &&
      slot.pendingObservers === 0 &&
      slot.serverPresence.size === 0
    ) {
      clearTimeout(slot.idle);
      slots.delete(name);
    }
  };

  const touch = (name: string, slot: Slot) => {
    if (unloadAfter === 'host') return;
    clearTimeout(slot.idle);
    slot.idle = setTimeout(() => {
      slot.hookTurns[0] = (slot.hookTurns[0] ?? Promise.resolve()).then(() => {
        unload(name, slot);
      });
    }, IDLE_MS);
  };

  const slotOf = (name: string) => {
    let slot = slots.get(name);

    if (!slot) {
      slot = {
        actorGrantEpoch: new Map(),
        connections: new Set(),
        grantEpoch: 0,
        hookDepth: 0,
        hookTurns: [Promise.resolve()],
        observerChain: Promise.resolve(),
        peers: new Set(),
        pendingObservers: 0,
        pendingTurns: 0,
        room: null,
        serverPresence: new Map(),
        syncHookDepth: 0,
      };
      slots.set(name, slot);
    }

    return slot;
  };

  const serverHookToken = {};

  const resolveHookDepth = (
    name: string,
    slot: Slot,
    nestedKind: 'control' | 'none' | 'write'
  ): number => {
    if (nestedKind === 'none' || slot.hookDepth === 0) return 0;

    if (HOOK_ASYNC_STORAGE) {
      const frame = HOOK_ASYNC_STORAGE.getStore();

      if (
        frame &&
        frame.serverToken === serverHookToken &&
        frame.room === name
      ) {
        return frame.depth;
      }

      return 0;
    }

    // Without AsyncLocalStorage (e.g. pure browsers), control ops never mutate
    // room.head/value so they can safely run on the hook queue, while write ops
    // only enter nested mode on the synchronous hook call stack.
    return nestedKind === 'control' ? slot.hookDepth : slot.syncHookDepth;
  };

  const enqueueSlotTurn = <T>(
    name: string,
    slot: Slot,
    fn: () => Promise<T> | T,
    options?: Readonly<{
      checkUnload?: boolean;
      nestedKind?: 'control' | 'none' | 'write';
      touchIdle?: boolean;
    }>
  ): Promise<T> => {
    const depth = resolveHookDepth(name, slot, options?.nestedKind ?? 'none');

    if (depth >= MAX_HOOK_DEPTH) {
      return Promise.reject(
        new RangeError(
          'SyncServer exceeded maximum re-entrant hook depth inside onAdmit or onBeforeCompact.'
        )
      );
    }
    while (slot.hookTurns.length <= depth) {
      slot.hookTurns.push(Promise.resolve());
    }
    if (options?.touchIdle !== false) touch(name, slot);
    slot.pendingTurns += 1;

    const prev = slot.hookTurns[depth] ?? Promise.resolve();
    const task = prev.then(() => fn());

    slot.hookTurns[depth] = task.catch(() => {});

    return task.finally(() => {
      slot.pendingTurns -= 1;
      if (
        options?.checkUnload &&
        slot.pendingTurns === 0 &&
        !slot.room &&
        slot.connections.size === 0 &&
        slot.peers.size === 0 &&
        slot.serverPresence.size === 0
      ) {
        unload(name, slot);
      }
    });
  };

  const enqueueObserver = (name: string, fn: () => Promise<void> | void) => {
    const slot = slotOf(name);

    slot.pendingObservers += 1;
    slot.observerChain = slot.observerChain
      .then(() => fn())
      .catch((error: unknown) => {
        reportError(error);
      })
      .finally(() => {
        slot.pendingObservers -= 1;
        if (
          slot.pendingObservers === 0 &&
          slot.pendingTurns === 0 &&
          !slot.room &&
          slot.connections.size === 0 &&
          slot.peers.size === 0 &&
          slot.serverPresence.size === 0
        ) {
          unload(name, slot);
        }
      });
  };

  const emitSettled = (event: SyncSettledEvent) => {
    if (!onSettled) return;
    const frozen = Object.freeze({
      ...event,
      ...(event.change === undefined
        ? {}
        : { change: structuredClone(event.change) }),
      ...(event.entryMeta === undefined
        ? {}
        : { entryMeta: structuredClone(event.entryMeta) }),
    });

    enqueueObserver(event.room, () => onSettled(frozen));
  };

  const emitRefused = (event: SyncRefusedEvent) => {
    if (!onRefused) return;
    const frozen = Object.freeze(event);

    enqueueObserver(event.room, () => onRefused(frozen));
  };

  const live = (peer: Peer, now = Date.now()): boolean => {
    if (!peer.open) return false;
    if (peer.grant && isGrantExpired(peer.grant, now)) {
      peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

      return false;
    }

    return true;
  };

  const matchesPeer = (peer: Peer, match: SyncPeerMatch): boolean => {
    if (match.actor === undefined && match.peer === undefined) return false;
    if (match.peer !== undefined && peer.id !== match.peer) return false;
    if (match.actor !== undefined && peer.grant?.actor !== match.actor) {
      return false;
    }

    return true;
  };

  const freezeGrantForPredicate = (grant: SyncGrant): SyncGrant => {
    const meta =
      grant.meta === undefined
        ? undefined
        : Object.freeze(structuredClone(grant.meta));

    return grant.access === 'read'
      ? Object.freeze({
          ...grant,
          ...(meta === undefined ? {} : { meta }),
        })
      : Object.freeze({
          ...grant,
          ...(grant.delegatedActors === undefined
            ? {}
            : { delegatedActors: Object.freeze([...grant.delegatedActors]) }),
          ...(meta === undefined ? {} : { meta }),
        });
  };

  const refuseOtherEpochsForEpoch = (epoch: string, slot: Slot) => {
    const now = Date.now();

    for (const peer of [...slot.peers]) {
      if (!live(peer, now)) continue;
      if (peer.welcomedEpoch === epoch) continue;
      peer.deliver({ epoch, reason: 'epoch', type: 'refused' });
      peer.teardown(SYNC_CLOSE.epoch, 'The room epoch changed.');
    }
  };

  const refuseOtherEpochs = (room: LoadedRoom, slot: Slot) => {
    refuseOtherEpochsForEpoch(room.epoch, slot);
  };

  const initRestoredPeers = (room: LoadedRoom, slot: Slot) => {
    const derivedCursor = Math.max(room.head - 1, 0);

    for (const peer of [...slot.peers]) {
      if (peer.grant !== null && peer.lens === null && resolveLensOption) {
        const resolved = resolveGrantLens(room.name, peer.grant);

        if (!resolved.ok) {
          reportError(resolved.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');
          continue;
        }
        peer.lens = resolved.lens;
      }
      if (peer.sentThrough === null) {
        peer.sentThrough = derivedCursor;
      }
      // Seed delivered presence tracking once for restored lens peers so
      // post-hibernation disconnects still deliver presence_leave for peers visible
      // before wake without swallowing newly visible cursors on live peers.
      if (peer.lens !== null && peer.needsRestoredPresenceSeed) {
        peer.needsRestoredPresenceSeed = false;
        const now = Date.now();

        for (const [leaseId, lease] of slot.serverPresence) {
          if (lease.expiresAt <= now) continue;
          const proj = presenceForRecipient(lease.presence, peer, room);

          if (proj.selection !== null || proj.meta !== undefined) {
            peer.lastDeliveredPresence.set(leaseId, presenceDedupKey(proj));
          }
        }
        for (const other of slot.peers) {
          if (other === peer || !live(other, now) || other.presence === null) {
            continue;
          }
          const proj = presenceForRecipient(other.presence, peer, room);

          if (proj.selection !== null || proj.meta !== undefined) {
            peer.lastDeliveredPresence.set(other.id, presenceDedupKey(proj));
          }
        }
      }
    }
  };

  const inRoom = <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T> | T,
    options?: Readonly<{ nestedKind?: 'control' | 'none' | 'write' }>
  ): Promise<T> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        try {
          slot.room ??= await load(name);
          refuseOtherEpochs(slot.room, slot);
          initRestoredPeers(slot.room, slot);

          return await fn(slot.room, slot);
        } catch (error) {
          slot.room = null;
          throw error;
        }
      },
      { nestedKind: options?.nestedKind ?? 'none' }
    );
  };

  const coveredStepOf = async (
    room: LoadedRoom,
    step: SyncStep,
    grant: SyncGrant,
    cover: SyncCover | null,
    head: JsonEditorValue | undefined
  ): Promise<
    CoveredStep | Extract<SyncSubmitRefusal, 'grant' | 'invalid' | 'lost'>
  > => {
    if (!cover) return 'invalid';
    if (cover.kind === 'stale') return 'lost';
    if (cover.kind === 'refused' || cover.kind === 'takes-back') return 'grant';

    const before = head ?? step.before;
    const logged = cover.change;
    const own = logged
      ? attempt(() => ({
          after: logged.apply(before),
          before,
          change: logged,
        }))
      : step;

    if (!own) return 'invalid';

    const changes = [...new Set(cover.claims.map(({ change }) => change))];
    const bound =
      changes.length === 0 ? [] : await storage.owners(room.name, changes);
    const owners = ownersToBind(cover.claims, bound, grant.actor);

    return owners
      ? ({
          ...own,
          ...(cover.judge ? { judge: cover.judge } : {}),
          ...(cover.matchesRebased
            ? { matchesRebased: cover.matchesRebased }
            : {}),
          owners,
          ...(cover.replayedIds ? { replayedIds: cover.replayedIds } : {}),
          structure: cover.structure === true,
        } as CoveredStep)
      : 'grant';
  };

  const withdrawsOwn = async (
    room: LoadedRoom,
    rejected: readonly string[] | null,
    actor: string
  ) => {
    if (!rejected) return false;

    const owners = await storage.owners(room.name, rejected);

    return rejected.every((change) =>
      owners.some((owner) => owner.change === change && owner.author === actor)
    );
  };

  const recentEntries = async (room: LoadedRoom) => {
    const from = Math.max(
      room.floor,
      room.upgradeVersion,
      room.head - TAKE_BACK_SCAN
    );
    const [reach, checkpoints] = await Promise.all([
      storage.reach(room.name, READ_BYTES),
      storage.checkpoints(room.name, from),
    ]);
    const at = checkpoints.find((checkpoint) => checkpoint.version >= reach);

    if (at === undefined) return null;

    const { baseValue, gap } = await replay(
      room.name,
      await checkpointAt(room.name, at.version),
      Math.max(at.version, from)
    );
    const entries: LaterEntry[] = [];
    let value = baseValue;

    for (const { change, writer } of gap) {
      const after = change.apply(value);

      entries.push({ after, before: value, change, writer });
      value = after;
    }

    return entries;
  };

  const takenBackStep = async (
    room: LoadedRoom,
    change: DocumentChange,
    after: JsonEditorValue,
    claims: readonly ChangeClaim[],
    actor: string
  ): Promise<CoveredStep | 'grant'> => {
    const changes = [...new Set(claims.map((claim) => claim.change))];
    const bound =
      changes.length === 0 ? [] : await storage.owners(room.name, changes);
    const owners = ownersToBind(claims, bound, actor);

    return owners
      ? ({
          after,
          before: room.value,
          change,
          owners,
          structure: false,
        } as CoveredStep)
      : 'grant';
  };

  const takenBackStepOf = async (
    room: LoadedRoom,
    cover: SyncTakeBack,
    batch: SyncStep,
    grant: SyncGrant,
    writer: string
  ): Promise<CoveredStep | Extract<SyncSubmitRefusal, 'grant' | 'lost'>> => {
    if (
      !grant.decide &&
      !(await withdrawsOwn(room, cover.rejected, grant.actor))
    ) {
      return 'grant';
    }

    const entries = await recentEntries(room);

    if (!entries) return 'grant';

    const index = v4PutAllIndexOf(
      entries.map(({ change }) => change),
      cover.set,
      cover.verdicts
    );

    if (index === null || entries[index].writer !== writer) return 'grant';

    const change = v4TakeBack(
      v4PutEntryAt(entries, index),
      room.value,
      getCompiledEditorSchema(room.editor),
      room.gridSpec
    );

    if (!change) return 'lost';

    const after = attempt(() => change.apply(room.value));

    if (!after || !sameDocument(after, batch.after)) return 'grant';

    return takenBackStep(room, change, after, cover.claims, grant.actor);
  };

  const ownTakenBackStepOf = async (
    room: LoadedRoom,
    batch: SyncStep,
    grant: SyncGrant,
    writer: string
  ): Promise<CoveredStep | 'grant'> => {
    const entries = await recentEntries(room);
    const change =
      entries &&
      v4OwnTakeBack(
        entries,
        writer,
        grant,
        room.authored.covers,
        room.value,
        batch.after,
        getCompiledEditorSchema(room.editor),
        room.gridSpec
      );

    const after = change && attempt(() => change.apply(room.value));

    if (!change || !after) return 'grant';

    const held = new Set(
      room.authored.claimsIn(room.value).map((claim) => claim.change)
    );

    return takenBackStep(
      room,
      change,
      after,
      room.authored
        .claimsIn(batch.after)
        .filter((claim) => !held.has(claim.change)),
      grant.actor
    );
  };

  const admit = (
    room: LoadedRoom,
    { after: expected, change }: CoveredStep,
    source: 'peer' | 'server'
  ): Admission => {
    let published: DocumentChange | undefined;
    const stop = room.editor.subscribeCommit((commit) => {
      published = commit.changes;
    });
    const policy = source === 'peer' ? SERVER_ADMIT : REMOTE;
    let result: ReturnType<typeof room.editor.update.result>;

    try {
      result = room.editor.update.result(policy, () => {
        applyDocumentChange(getEditorRuntimeOwner(room.editor), change);
      });
    } catch {
      renewEditor(room);

      return { kind: 'refused', reason: 'invalid' };
    } finally {
      stop();
    }

    if (result.status === 'refused') {
      const refusalRecord =
        typeof result.refusal === 'object' && result.refusal !== null
          ? (result.refusal as Record<string, unknown>)
          : null;
      const code =
        typeof refusalRecord?.reason === 'string' &&
        isValidPolicyCode(refusalRecord.reason)
          ? refusalRecord.reason
          : undefined;

      if (!sameDocument(valueOf(room.editor), room.value)) {
        renewEditor(room);
      }

      return { code, countAbuse: false, kind: 'refused', reason: 'policy' };
    }

    const commit = published;
    const headValue = commit && attempt(() => commit.apply(room.value));

    if (
      !commit ||
      !headValue ||
      !sameDocument(headValue, expected) ||
      !sameDocument(valueOf(room.editor), expected)
    ) {
      renewEditor(room);

      return { kind: 'refused', reason: 'normalized' };
    }

    const json = commit.toJSON();
    const text = JSON.stringify(json);
    const bytes = measureMessage(text, maxChangeBytes);

    if (bytes === null) {
      renewEditor(room);

      return { kind: 'refused', reason: 'size' };
    }

    return {
      bytes,
      commit,
      headValue,
      kind: 'admitted',
      published: json,
      text,
    };
  };

  type SettleOutcome =
    | Readonly<{ actual: StoredRoom | null; kind: 'conflict' }>
    | Readonly<{
        countAbuse?: boolean;
        kind: 'receipt';
        receipt: SyncReceipt | null;
      }>
    | Readonly<{ kind: 'retry-hook' }>;

  const runInsideRoomHook = async <T>(
    room: LoadedRoom,
    admittedCommit: DocumentChange,
    alreadyRolledBack: boolean,
    fn: () => Promise<T> | T
  ): Promise<T> => {
    const slot = slots.get(room.name);

    if (!slot) return await fn();
    if (!alreadyRolledBack) {
      rollbackRoomEditor(room, admittedCommit);
    }

    const nextDepth = slot.hookDepth + 1;

    while (slot.hookTurns.length <= nextDepth) {
      slot.hookTurns.push(Promise.resolve());
    }
    slot.hookDepth = nextDepth;

    const invoke = (): Promise<T> | T => {
      slot.syncHookDepth = nextDepth;
      try {
        return fn();
      } finally {
        slot.syncHookDepth = nextDepth - 1;
      }
    };

    try {
      const pending = HOOK_ASYNC_STORAGE
        ? HOOK_ASYNC_STORAGE.run(
            { depth: nextDepth, room: room.name, serverToken: serverHookToken },
            invoke
          )
        : invoke();

      return await pending;
    } finally {
      await slot.hookTurns[nextDepth];
      slot.hookDepth = nextDepth - 1;
    }
  };

  const settleIn = async (
    room: LoadedRoom,
    member: Member,
    submit: SyncSubmit,
    source: 'peer' | 'server' = 'peer',
    beforeSettle: () => boolean = () => true,
    hasGrantChanged: () => boolean = () => false,
    allowOwnGap = false,
    lensPeer?: Peer,
    verifyLens?: EditorLens | null
  ): Promise<SettleOutcome> => {
    const { base: rawBase, seq, txId, writer } = submit;
    const activeLens = source === 'peer' ? (lensPeer?.lens ?? null) : null;
    const isLensSubmit = activeLens !== null && lensPeer !== undefined;
    const receiptHeadVersion = () =>
      isLensSubmit ? lensPeer.lensVersion : room.head;
    const done = (receipt: SyncReceipt | null): SettleOutcome => ({
      kind: 'receipt',
      receipt,
    });
    const refuse = (
      reason: SyncSubmitRefusal,
      options?: Readonly<{ code?: string; countAbuse?: boolean }>
    ): SettleOutcome => ({
      ...(options?.countAbuse === undefined
        ? {}
        : { countAbuse: options.countAbuse }),
      kind: 'receipt',
      receipt: refusal(submit, reason, receiptHeadVersion(), options?.code),
    });

    if (!servesSchema(room, member.schema)) return refuse('schema');
    if (member.epoch !== room.epoch) {
      return done({
        epoch: room.epoch,
        reason: 'epoch',
        seq,
        status: 'refused',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: receiptHeadVersion(),
        writer,
      });
    }
    if (member.grant.access === 'read') return refuse('grant');

    const digest = await digestOf(submit);

    if (digest !== submit.digest) return refuse('digest');

    if (
      source === 'peer' &&
      (writer === SERVER_WRITER || writer.startsWith('server:'))
    ) {
      return refuse('writer');
    }

    const hasAuthored = readAuthoredView(room.editor) !== undefined;
    let effectiveGrant: SyncGrant = member.grant;

    if (submit.actor !== undefined && submit.actor !== member.grant.actor) {
      const delegatedAccess =
        source === 'peer'
          ? delegatedAccessOf(member.grant, submit.actor)
          : null;

      if (
        delegatedAccess === null ||
        (delegatedAccess === 'suggest' && !hasAuthored)
      ) {
        return refuse('grant');
      }
      effectiveGrant = Object.freeze({
        access: delegatedAccess,
        actor: submit.actor,
        decide: false,
        ...(member.grant.expiresAt === undefined
          ? {}
          : { expiresAt: member.grant.expiresAt }),
        ...(member.grant.meta === undefined ? {} : { meta: member.grant.meta }),
      });
    }

    const writerMark = await storage.mark(room.name, writer);

    if (
      source === 'peer' &&
      writerMark &&
      writerMark.actor !== effectiveGrant.actor
    ) {
      return refuse('writer');
    }

    const key = { epoch: room.epoch, seq, writer };
    const prior = await storage.receipt(room.name, key);

    if (prior) {
      if (prior.digest !== digest) return refuse('reused');
      if (isLensSubmit) {
        const mappedVersion =
          lensPeer.canonicalToProjected.get(prior.version) ??
          lensPeer.lensVersion;
        let duplicatePublished: Readonly<{ published?: DocumentChangeJson }> =
          {};

        if (
          prior.status === 'accepted' &&
          prior.version > room.floor &&
          prior.version <= room.head
        ) {
          const histBefore = await historyOf(room, prior.version - 1);
          const histAfter =
            prior.version === room.head
              ? { baseValue: room.value }
              : await historyOf(room, prior.version);

          if (histBefore && histAfter) {
            const pBefore = attempt(() =>
              projectDocumentWithLens(
                room.editor,
                histBefore.baseValue,
                activeLens
              )
            );
            const pAfter = attempt(() =>
              projectDocumentWithLens(
                room.editor,
                histAfter.baseValue,
                activeLens
              )
            );

            if (pBefore && pAfter) {
              const dupDelta = projectDocumentChangeFromSnapshots(
                room.editor,
                pBefore.document,
                pAfter.document
              );

              if (!dupDelta.empty) {
                const dupJson = dupDelta.toJSON();

                if (!jsonEqual(dupJson, submit.change)) {
                  duplicatePublished = { published: dupJson };
                }
              }
            }
          }
        }

        return done({
          ...duplicatePublished,
          seq,
          status: 'duplicate',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: mappedVersion,
          writer,
        });
      }

      return done({
        ...(prior.published ? { published: prior.published } : {}),
        seq,
        status: 'duplicate',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: prior.version,
        writer,
      });
    }

    if (isLensSubmit) {
      if (
        !lensPeer.projectionToken ||
        submit.projectionToken !== lensPeer.projectionToken
      ) {
        return refuse('expired', { countAbuse: false });
      }
    } else if (submit.projectionToken !== undefined) {
      return refuse('expired', { countAbuse: false });
    }

    let base = rawBase;

    if (isLensSubmit) {
      if (
        submit.exactHead === true &&
        ((submit.expectedEpoch !== undefined &&
          submit.expectedEpoch !== room.epoch) ||
          rawBase !== lensPeer.lensVersion)
      ) {
        return refuse('room-head', { countAbuse: false });
      }
      const mappedCanonicalBase = lensPeer.projectedToCanonical.get(rawBase);

      if (mappedCanonicalBase === undefined) {
        return refuse('expired', { countAbuse: false });
      }
      base = mappedCanonicalBase;
    } else if (
      submit.exactHead === true &&
      ((submit.expectedEpoch !== undefined &&
        submit.expectedEpoch !== room.epoch) ||
        base !== room.head)
    ) {
      return {
        countAbuse: false,
        kind: 'receipt',
        receipt: refusal(submit, 'room-head', room.head),
      };
    }

    if (base > room.head) return refuse('ahead');
    if (base < room.floor || base < room.upgradeVersion) {
      return refuse('expired');
    }

    const submittedChange = attempt(() =>
      DocumentChange.fromJSON(submit.change)
    );

    if (!submittedChange) return refuse('invalid');

    const history = await historyOf(room, base);

    if (!history) return refuse('expired');

    const { baseValue, gap } = history;
    let change: DocumentChange = submittedChange;

    if (isLensSubmit) {
      const projectedBase = attempt(() =>
        projectDocumentWithLens(room.editor, baseValue, activeLens)
      );

      if (!projectedBase) return refuse('grant', { countAbuse: false });
      const projectedApplied = attempt(() =>
        submittedChange.apply(projectedBase.document)
      );

      if (!projectedApplied) return refuse('invalid');

      try {
        change = liftLensChange(
          {
            ...(effectiveGrant.access === 'suggest' && hasAuthored
              ? {
                  authored: {
                    authorId: effectiveGrant.actor,
                    intent: 'propose' as const,
                    ...(effectiveGrant.decide
                      ? {}
                      : { writePolicy: 'propose-only' as const }),
                    writerScope: writer,
                  },
                }
              : {}),
            base: baseValue,
            change: submittedChange,
            editor: room.editor,
            lens: activeLens,
          },
          { skipHiddenIdRemint: true }
        );
      } catch (error) {
        if (
          error instanceof EditorLensError ||
          error instanceof EditorReadOnlyError
        ) {
          return refuse('grant', { countAbuse: false });
        }
        return refuse('invalid');
      }
    }

    const own = attempt(() => ({
      after: change.apply(baseValue),
      before: baseValue,
      change,
    }));

    if (!own) return refuse('invalid');

    const skipsOwnEntry =
      !allowOwnGap && gap.some((entry) => entry.writer === writer);

    if (skipsOwnEntry) return refuse('invalid');

    const accepted = gap.map((entry) => entry.change);
    const schema = getCompiledEditorSchema(room.editor);
    let rebasedSatisfied = false;
    const rebased = () => {
      const rebase = attempt(() =>
        rebaseOver(accepted, change, baseValue, {
          gridSpec: room.gridSpec,
          isSetValued: room.isSetValued,
        })
      );

      if (!rebase) return 'invalid';
      if (rebase.kind === 'v4-escalation') return 'lost';
      if (rebase.kind !== 'rebased') return rebase.kind;

      rebasedSatisfied = rebase.satisfied;

      const moved = rebase.change;
      const applied = attempt(() => moved.apply(room.value));

      if (!applied) return 'invalid';
      if (own.after.children.length > 0 && applied.children.length === 0) {
        return 'lost';
      }

      const cleaned = attempt(() =>
        withoutRepairOrphans(schema, room.value, {
          change: moved,
          value: applied,
        })
      );

      if (!cleaned) return 'invalid';

      if (
        cleaned.value !== applied &&
        effectiveGrant.access === 'suggest' &&
        applied.roots
      ) {
        const droppedRoots: Record<string, readonly JsonNode[]> = {};

        for (const [rootName, nodes] of Object.entries(applied.roots)) {
          if (
            !cleaned.value.roots ||
            !Object.hasOwn(cleaned.value.roots, rootName)
          ) {
            droppedRoots[rootName] = nodes;
          }
        }
        if (
          Object.keys(droppedRoots).length > 0 &&
          room.authored
            .claimsIn({ children: [], roots: droppedRoots })
            .some((claim) => claim.author !== effectiveGrant.actor)
        ) {
          return 'grant';
        }
      }

      return {
        after: cleaned.value,
        before: room.value,
        change: cleaned.change,
      };
    };
    const head = gap.length > 0 ? room.value : undefined;
    const cover = attempt(() =>
      room.authored.covers(
        own,
        effectiveGrant,
        schema,
        head && { gap: accepted, value: head }
      )
    );
    const judged =
      cover?.kind === 'at-head' || (cover?.kind === 'takes-back' && head)
        ? rebased()
        : own;

    if (typeof judged === 'string') return refuse(judged);

    const judgedCover =
      cover?.kind === 'at-head'
        ? attempt(() => room.authored.covers(judged, effectiveGrant, schema))
        : cover;
    const isTakeBack =
      judgedCover?.kind === 'takes-back' ||
      (judgedCover?.kind === 'refused' && judgedCover.why.kind === 'uncovered');
    const covered =
      judgedCover?.kind === 'takes-back'
        ? await takenBackStepOf(
            room,
            judgedCover,
            judged,
            effectiveGrant,
            writer
          )
        : judgedCover?.kind === 'refused' &&
            judgedCover.why.kind === 'uncovered'
          ? await ownTakenBackStepOf(room, judged, effectiveGrant, writer)
          : await coveredStepOf(
              room,
              judged,
              effectiveGrant,
              judgedCover,
              head
            );

    if (typeof covered === 'string') return refuse(covered);
    if (covered.structure && gap.length > 0) {
      const step = rebased();
      const matches = covered.matchesRebased ?? sameDocument;

      if (typeof step === 'string' || !matches(step.after, covered.after)) {
        return refuse('lost');
      }
    }

    const logged = covered.change;
    const mark = { actor: effectiveGrant.actor, writer };
    const judgeDecision = () => {
      const ownChange = covered.judge?.own ?? change;
      const mergedChange = covered.judge?.merged ?? logged;

      return judgeV4DecisionSpan({
        accepted,
        base: baseValue,
        isSetValued: room.isSetValued,
        merged: mergedChange,
        own: ownChange,
      });
    };

    if (logged.empty) {
      const emptyHeld = covered.judge
        ? judgeDecision() === 'held'
        : gap.length === 0 || change.empty || rebasedSatisfied;

      if (!emptyHeld) return refuse('lost');
      if (!beforeSettle()) return done(null);

      const settled = await storage.settle(room.name, {
        expected: {
          epoch: room.epoch,
          head: room.head,
          revision: room.revision,
        },
        mark,
        receipt: { digest, key, status: 'satisfied', version: room.head },
      });

      if (!settled.ok) {
        return { actual: settled.actual, kind: 'conflict' };
      }
      room.floor = settled.floor;
      room.revision = settled.revision;
      emitSettled({
        actor: effectiveGrant.actor,
        at: Date.now(),
        epoch: room.epoch,
        principal: member.grant.actor,
        room: room.name,
        seq,
        source,
        status: 'satisfied',
        version: room.head,
        writer,
      });

      return done({
        seq,
        status: 'satisfied',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: receiptHeadVersion(),
        writer,
      });
    }
    if (
      gap.length > 0 &&
      covered.judge &&
      dispositionOf(judgeDecision(), 'live') !== 'send'
    ) {
      return refuse('lost');
    }

    const admission = admit(room, covered, source);

    if (admission.kind === 'refused') {
      return {
        ...(admission.countAbuse === undefined
          ? {}
          : { countAbuse: admission.countAbuse }),
        kind: 'receipt',
        receipt: refusal(
          submit,
          admission.reason,
          receiptHeadVersion(),
          admission.code
        ),
      };
    }

    const { bytes, commit: admittedCommit, headValue, published } = admission;

    // Post-rebase confinement check at canonical head before onAdmit / settlement:
    // ensures concurrent gap edits (or server.run retry-hook mutations) that hid
    // blocks or masked text cannot be mutated.
    const confinementLens =
      activeLens ?? (gap.length > 0 ? (verifyLens ?? null) : null);

    if (confinementLens !== null) {
      try {
        verifyLensCanonicalTransition(
          room.editor,
          confinementLens,
          room.value,
          headValue,
          admittedCommit
        );
      } catch (error) {
        renewEditor(room);
        if (
          error instanceof EditorLensError ||
          error instanceof EditorReadOnlyError
        ) {
          return refuse('grant', { countAbuse: false });
        }

        return refuse('invalid');
      }
    }
    const version = room.head + 1;
    const finalSteps =
      published.steps ?? getV4Steps(admittedCommit) ?? getV4Steps(logged) ?? [];
    const submittedRepairIds = collectRepairIdsFromSteps(
      getV4Steps(change) ?? []
    );
    const allowedRepairIds = new Set(
      [...collectRepairIdsFromSteps(getV4Steps(logged) ?? [])].filter(
        (id) => !submittedRepairIds.has(id)
      )
    );
    const v4Check = await checkV4Admission({
      after: headValue,
      allowedRepairIds:
        allowedRepairIds.size > 0 ? allowedRepairIds : undefined,
      before: room.value,
      change: admittedCommit,
      grant: effectiveGrant,
      isRoomDecisionReplay: covered.judge !== undefined,
      isTakeBack,
      ...(covered.replayedIds ? { replayedIds: covered.replayedIds } : {}),
      roomName: room.name,
      source,
      steps: finalSteps,
      storage,
      version,
      writer,
    });

    if (!v4Check.ok) {
      renewEditor(room);

      return refuse(v4Check.reason);
    }

    if (!beforeSettle()) {
      renewEditor(room);

      return done(null);
    }

    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    let rolledBackForHook = false;
    const snapEpoch = room.epoch;
    const snapHead = room.head;
    const snapRevision = room.revision;
    const roomOrGrantMutated = (): boolean => {
      const currentSlot = slots.get(room.name);

      return (
        hasGrantChanged() ||
        currentSlot?.room !== room ||
        room.epoch !== snapEpoch ||
        room.head !== snapHead ||
        room.revision !== snapRevision
      );
    };

    if (onAdmit) {
      let decision: SyncAdmitDecision;
      const admitContext: SyncAdmitContext = {
        after: structuredClone(documentOf(headValue)),
        before: structuredClone(documentOf(room.value)),
        change: structuredClone(published),
        epoch: room.epoch,
        grant: effectiveGrant,
        principal: member.grant.actor,
        room: room.name,
        source,
        version,
        writer,
      };

      try {
        rolledBackForHook = true;
        decision = await runInsideRoomHook(room, admittedCommit, false, () =>
          onAdmit(admitContext)
        );
      } catch (error) {
        reportError(error);

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(submit, 'policy', receiptHeadVersion()),
        };
      }

      if (
        typeof decision !== 'object' ||
        decision === null ||
        typeof decision.allow !== 'boolean'
      ) {
        reportError(
          new TypeError(
            'SyncServerOptions.onAdmit returned an invalid decision.'
          )
        );

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(submit, 'policy', receiptHeadVersion()),
        };
      }

      if (!decision.allow) {
        const reasonValid =
          decision.reason === 'policy' || decision.reason === 'grant';
        const codeValid =
          decision.code === undefined || isValidPolicyCode(decision.code);

        if (!reasonValid || !codeValid) {
          reportError(
            new TypeError(
              'SyncServerOptions.onAdmit returned an invalid refusal reason or code.'
            )
          );

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(
            submit,
            decision.reason,
            receiptHeadVersion(),
            decision.code
          ),
        };
      }

      if (decision.entryMeta !== undefined) {
        const parsedMeta = readEntryMeta(decision.entryMeta);

        if (parsedMeta === null) {
          reportError(
            new RangeError(
              'SyncServerOptions.onAdmit returned invalid or oversized entryMeta.'
            )
          );

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }
        entryMeta = parsedMeta;
      }

      if (!beforeSettle()) {
        return done(null);
      }
      if (roomOrGrantMutated()) {
        return { kind: 'retry-hook' };
      }
    }

    const rewritten =
      admission.text === JSON.stringify(submit.change) ? {} : { published };
    const at = Date.now();
    const due =
      version - room.checkpointed >= checkpointEvery ||
      room.logged + bytes >= CHECKPOINT_BYTES;

    let compactThrough: number | undefined;

    if (due && retentionMs !== null) {
      const compactBefore = at - retentionMs;
      const checkpoints = await storage.checkpoints(room.name, room.floor);
      const eligible = checkpoints.findLast(
        (checkpoint) => checkpoint.at < compactBefore
      );

      if (eligible && eligible.version > room.floor) {
        if (onBeforeCompact) {
          let allowCompact = true;
          const compactContext: SyncBeforeCompactContext = {
            epoch: room.epoch,
            floor: room.floor,
            room: room.name,
            throughVersion: eligible.version,
          };

          try {
            const wasRolledBack = rolledBackForHook;

            rolledBackForHook = true;
            const decision = await runInsideRoomHook(
              room,
              admittedCommit,
              wasRolledBack,
              () => onBeforeCompact(compactContext)
            );

            if (decision === false) allowCompact = false;
          } catch (error) {
            reportError(error);
            allowCompact = false;
          }
          if (allowCompact) {
            compactThrough = eligible.version;
          }
        } else {
          compactThrough = eligible.version;
        }
      }
      if (!beforeSettle()) {
        if (!rolledBackForHook) renewEditor(room);

        return done(null);
      }
      if (rolledBackForHook && roomOrGrantMutated()) {
        return { kind: 'retry-hook' };
      }
    }

    const settled = await storage.settle(room.name, {
      ...(due
        ? {
            checkpoint: {
              ...(compactThrough === undefined ? {} : { compactThrough }),
              document: documentOf(headValue),
            },
          }
        : {}),
      ...(v4Check.deletedIds.length > 0
        ? { deletedIds: v4Check.deletedIds }
        : {}),
      entry: {
        at,
        bytes,
        change: published,
        ...(entryMeta === undefined ? {} : { entryMeta }),
        principal: member.grant.actor,
        seq,
        version,
        writer,
      },
      expected: {
        epoch: room.epoch,
        head: room.head,
        revision: room.revision,
      },
      mark,
      owners: covered.owners,
      receipt: {
        digest,
        key,
        status: 'accepted',
        ...(txId === undefined ? {} : { txId }),
        version,
        ...rewritten,
      },
      ...(v4Check.restoredIds.length > 0
        ? { restoredIds: v4Check.restoredIds }
        : {}),
      ...(v4Check.scopes.length > 0 ? { scopes: v4Check.scopes } : {}),
    });

    if (!settled.ok) {
      if (!rolledBackForHook) renewEditor(room);

      return { actual: settled.actual, kind: 'conflict' };
    }

    const beforeValue = room.value;

    room.floor = settled.floor;
    room.revision = settled.revision;
    room.head = version;
    room.headEntry = { change: published, seq, version, writer };
    room.value = headValue;
    room.checkpointed = due ? version : room.checkpointed;
    room.logged = due ? 0 : room.logged + bytes;

    if (rolledBackForHook) {
      try {
        room.editor.update(REMOTE, () => {
          applyDocumentChange(
            getEditorRuntimeOwner(room.editor),
            admittedCommit
          );
        });
      } catch {
        renewEditor(room);
      }
      if (!sameDocument(valueOf(room.editor), room.value)) {
        renewEditor(room);
      }
    }

    const activeSlot = slots.get(room.name);

    if (activeSlot && activeSlot.serverPresence.size > 0) {
      advanceServerPresenceLeases(
        room.name,
        activeSlot,
        room.epoch,
        version,
        admittedCommit,
        beforeValue,
        at
      );
    }

    emitSettled({
      actor: effectiveGrant.actor,
      at,
      change: published,
      ...(entryMeta === undefined ? {} : { entryMeta }),
      epoch: room.epoch,
      principal: member.grant.actor,
      room: room.name,
      seq,
      source,
      status: 'accepted',
      version,
      writer,
    });

    if (isLensSubmit) {
      const originAfter = projectLensForRoom(room, member.grant, activeLens);

      if (!originAfter.ok) {
        reportError(originAfter.error);
        lensPeer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return done(null);
      }

      const originBeforeDoc =
        lensPeer.lastProjected ??
        projectDocumentWithLens(room.editor, beforeValue, activeLens).document;
      const originDelta = projectDocumentChangeFromSnapshots(
        room.editor,
        originBeforeDoc,
        originAfter.document
      );

      lensPeer.sentThrough = version;
      lensPeer.lastProjected = originAfter.document;

      if (originDelta.empty) {
        recordPeerLensMapping(lensPeer, lensPeer.lensVersion, version);
        lensPeer.emitSnapshot();

        return done({
          seq,
          status: 'satisfied',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: lensPeer.lensVersion,
          writer,
        });
      }

      const nextProjectedVersion = lensPeer.lensVersion + 1;

      lensPeer.lensVersion = nextProjectedVersion;
      recordPeerLensMapping(lensPeer, nextProjectedVersion, version);
      lensPeer.emitSnapshot();

      const originDeltaJson = originDelta.toJSON();
      const projectedRewritten = jsonEqual(originDeltaJson, submit.change)
        ? {}
        : { published: originDeltaJson };

      return done({
        ...projectedRewritten,
        seq,
        status: 'accepted',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: nextProjectedVersion,
        writer,
      });
    }

    return done({
      ...rewritten,
      seq,
      status: 'accepted',
      ...(txId === undefined ? {} : { txId }),
      type: 'receipt',
      version,
      writer,
    });
  };

  const catchUpOf = async (
    room: LoadedRoom,
    version: number | null
  ): Promise<SyncServerMessage | null> => {
    if (version === room.head) return null;
    if (
      version !== null &&
      version >= Math.max(room.floor, room.upgradeVersion) &&
      version < room.head &&
      version >= (await storage.reach(room.name, READ_BYTES))
    ) {
      const entries = await storage.entries(room.name, version);

      return { entries: entries.map(entryOf), from: version, type: 'entries' };
    }

    return {
      document: documentOf(room.value),
      type: 'snapshot',
      version: room.head,
    };
  };

  const MAX_PROJECTED_RING = 64;

  const makeProjectionToken = () =>
    `ln_${randomUuid().replaceAll('-', '').slice(0, 16)}`;

  const recordPeerLensMapping = (
    peer: Peer,
    projectedVersion: number,
    canonicalVersion: number
  ) => {
    const prevCanonical = peer.projectedToCanonical.get(projectedVersion);

    if (
      prevCanonical !== undefined &&
      prevCanonical !== canonicalVersion &&
      peer.canonicalToProjected.get(prevCanonical) === projectedVersion
    ) {
      peer.canonicalToProjected.delete(prevCanonical);
    }
    peer.projectedToCanonical.delete(projectedVersion);
    peer.projectedToCanonical.set(projectedVersion, canonicalVersion);
    peer.canonicalToProjected.set(canonicalVersion, projectedVersion);
    if (peer.projectedToCanonical.size > MAX_PROJECTED_RING) {
      const oldestKey = peer.projectedToCanonical.keys().next().value;

      if (oldestKey !== undefined) {
        const oldestCanonical = peer.projectedToCanonical.get(oldestKey);

        peer.projectedToCanonical.delete(oldestKey);
        if (
          oldestCanonical !== undefined &&
          peer.canonicalToProjected.get(oldestCanonical) === oldestKey
        ) {
          peer.canonicalToProjected.delete(oldestCanonical);
        }
      }
    }
  };

  const resetPeerLensState = (peer: Peer) => {
    peer.lens = null;
    peer.lensVersion = 0;
    peer.needsRestoredPresenceSeed = false;
    peer.projectionToken = null;
    peer.projectedToCanonical.clear();
    peer.canonicalToProjected.clear();
    peer.lastDeliveredPresence.clear();
  };

  const resolveGrantLens = (
    roomName: string,
    grant: SyncGrant | null
  ):
    | Readonly<{ lens: EditorLens | null; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!resolveLensOption || !grant) {
      return { lens: null, ok: true };
    }
    try {
      const resolved = resolveLensOption(grant, { room: roomName });

      if (resolved === null || resolved === undefined) {
        return { lens: null, ok: true };
      }
      if (!isEditorLens(resolved)) {
        return {
          error: new TypeError(
            'SyncServerOptions.lens must return an EditorLens created with defineLens()/composeLenses() or null.'
          ),
          ok: false,
        };
      }

      return { lens: resolved, ok: true };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const isReadOnlyProjectedGrant = (
    roomName: string,
    grant: SyncGrant | null
  ): boolean => {
    if (!projectRead || !grant || grant.access !== 'read') return false;
    if (!resolveLensOption) return true;
    const resolved = resolveGrantLens(roomName, grant);

    return resolved.ok && resolved.lens === null;
  };

  const isProjectedGrant = (
    grant: SyncGrant | null,
    roomName?: string
  ): boolean => {
    if (!grant) return false;
    if (resolveLensOption && roomName !== undefined) {
      const resolved = resolveGrantLens(roomName, grant);

      if (!resolved.ok || resolved.lens !== null) return true;
    }

    return Boolean(projectRead && grant.access === 'read');
  };

  const rotateRoomProjectionCache = (room: LoadedRoom) => {
    if (room.projectionCacheVersion === room.head) return;
    if (room.projectionCacheVersion === room.head - 1) {
      room.prevProjectionCache = room.projectionCache;
      room.prevProjectionCacheVersion = room.projectionCacheVersion;
      room.projectionCache = new Map();
    } else {
      room.prevProjectionCache.clear();
      room.prevProjectionCacheVersion = -1;
      room.projectionCache.clear();
    }
    room.projectionCacheVersion = room.head;
  };

  const cacheKeyForGrant = (
    roomName: string,
    grant: SyncGrant,
    prefix: 'lens' | 'read'
  ):
    | Readonly<{ key: string; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    try {
      const raw = projectionKey
        ? projectionKey(grant, { room: roomName })
        : JSON.stringify(grant);

      return { key: `${prefix}:${raw}`, ok: true };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectDocument = (
    editor: AnyEditor,
    doc: JsonEditorValue,
    grant: SyncGrant
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!projectRead) {
      return { document: documentOf(doc), ok: true };
    }
    try {
      const projected = projectRead(structuredClone(documentOf(doc)), grant);

      if (typeof projected !== 'object' || projected === null) {
        return {
          error: new TypeError(
            'SyncServerOptions.projectRead must return a document object.'
          ),
          ok: false,
        };
      }
      const canonical = documentOf(projected);

      editor.read.schema.assertDocument(canonical);

      return { document: canonical, ok: true };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectLensForRoom = (
    room: LoadedRoom,
    grant: SyncGrant,
    activeLens: EditorLens
  ):
    | Readonly<{
        document: JsonEditorValue;
        ok: true;
        snapshot: LensProjectionSnapshot;
      }>
    | Readonly<{ error: unknown; ok: false }> => {
    rotateRoomProjectionCache(room);

    const keyResult = cacheKeyForGrant(room.name, grant, 'lens');

    if (!keyResult.ok) return keyResult;

    const cached = room.projectionCache.get(keyResult.key);

    if (cached?.snapshot) {
      return {
        document: cached.document,
        ok: true,
        snapshot: cached.snapshot,
      };
    }

    try {
      const projected = projectDocumentWithLens(
        room.editor,
        room.value,
        activeLens
      );
      const canonical = documentOf(projected.document);

      room.projectionCache.set(keyResult.key, {
        document: canonical,
        snapshot: projected.snapshot,
      });

      return {
        document: canonical,
        ok: true,
        snapshot: projected.snapshot,
      };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectForRoom = (
    room: LoadedRoom,
    grant: SyncGrant
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!projectRead) {
      return { document: documentOf(room.value), ok: true };
    }
    rotateRoomProjectionCache(room);

    const keyResult = cacheKeyForGrant(room.name, grant, 'read');

    if (!keyResult.ok) return keyResult;

    const cached = room.projectionCache.get(keyResult.key);

    if (cached !== undefined) {
      return { document: cached.document, ok: true };
    }

    const computed = projectDocument(room.editor, room.value, grant);

    if (computed.ok) {
      room.projectionCache.set(keyResult.key, { document: computed.document });
    }

    return computed;
  };

  const maskProjectedPresence = (
    state: SyncPresencePeerState,
    overrideVersion?: number
  ): SyncPresencePeerState => ({
    actor: state.actor,
    peer: state.peer,
    selection: null,
    version: overrideVersion ?? state.version,
  });

  const presenceForRecipient = (
    state: SyncPresencePeerState,
    recipient: Peer,
    room?: LoadedRoom | null
  ): SyncPresencePeerState => {
    if (recipient.lens !== null && recipient.grant !== null) {
      const targetVersion = recipient.lensVersion;

      if (!room || state.selection === null) {
        return maskProjectedPresence(state, targetVersion);
      }

      const proj = projectLensForRoom(room, recipient.grant, recipient.lens);

      if (!proj.ok) {
        return maskProjectedPresence(state, targetVersion);
      }

      const remapped = mapCanonicalPresenceToLens(
        proj.snapshot,
        state.selection
      );

      if (!remapped) {
        return maskProjectedPresence(state, targetVersion);
      }

      const allowMeta =
        recipient.grant.access !== 'read' && state.meta !== undefined;

      return {
        actor: state.actor,
        ...(allowMeta ? { meta: state.meta } : {}),
        peer: state.peer,
        selection: remapped,
        version: targetVersion,
      };
    }

    return isProjectedGrant(recipient.grant, room?.name)
      ? maskProjectedPresence(state)
      : state;
  };

  const presenceDedupKey = (state: SyncPresencePeerState): string =>
    JSON.stringify({
      meta: state.meta ?? null,
      selection: state.selection,
    });

  const deliverPresenceFrameToPeer = (
    recipient: Peer,
    state: SyncPresencePeerState,
    room: LoadedRoom | null
  ) => {
    const projectedState = presenceForRecipient(state, recipient, room);
    const encoded = encodePresenceServerFrame({
      ...projectedState,
      type: 'presence',
    });

    if (recipient.lens !== null) {
      // Suppress initial null-selection (no meta) and repeated identical (selection, meta)
      // frames (ignoring lensVersion bumps) so hidden cursor movement emits zero frames.
      const key = presenceDedupKey(projectedState);
      const prev = recipient.lastDeliveredPresence.get(state.peer);

      if (
        prev === undefined &&
        projectedState.selection === null &&
        projectedState.meta === undefined
      ) {
        return;
      }
      if (prev === key) return;
      recipient.lastDeliveredPresence.set(state.peer, key);
    }

    recipient.sendRaw(encoded);
  };

  const broadcastPresenceLeavePeer = (slot: Slot, peerId: string) => {
    const raw = encodePresenceServerFrame({
      peer: peerId,
      type: 'presence_leave',
    });
    const now = Date.now();

    for (const other of [...slot.peers]) {
      if (other.lens !== null) {
        const hadDelivered = other.lastDeliveredPresence.delete(peerId);

        if (!hadDelivered) continue;
      } else {
        other.lastDeliveredPresence.delete(peerId);
      }
      if (live(other, now)) other.sendRaw(raw);
    }
  };

  const broadcastPresenceToAll = (slot: Slot, state: SyncPresencePeerState) => {
    const now = Date.now();
    let fullRaw: string | null = null;
    let maskedRaw: string | null = null;

    for (const other of [...slot.peers]) {
      if (!live(other, now)) continue;
      if (other.lens !== null) {
        deliverPresenceFrameToPeer(other, state, slot.room);
      } else if (isProjectedGrant(other.grant, slot.room?.name)) {
        maskedRaw ??= encodePresenceServerFrame({
          ...maskProjectedPresence(state),
          type: 'presence',
        });
        other.sendRaw(maskedRaw);
      } else {
        fullRaw ??= encodePresenceServerFrame({
          ...state,
          type: 'presence',
        });
        other.sendRaw(fullRaw);
      }
    }
  };

  const removeServerPresenceLease = (
    name: string,
    slot: Slot,
    peerId: string,
    notifyPeers: boolean
  ): boolean => {
    const existing = slot.serverPresence.get(peerId);

    if (!existing) {
      presenceLeaseHost?.remove(name, peerId);

      return false;
    }
    clearTimeout(existing.timer);
    slot.serverPresence.delete(peerId);
    presenceLeaseHost?.remove(name, peerId);
    if (notifyPeers) broadcastPresenceLeavePeer(slot, peerId);

    return true;
  };

  const pruneExpiredServerLeases = (
    name: string,
    slot: Slot,
    now: number,
    notifyPeers: boolean
  ): number => {
    let removed = 0;

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        removeServerPresenceLease(name, slot, peerId, notifyPeers);
        removed += 1;
      }
    }

    return removed;
  };

  const clearServerPresenceLeases = (
    name: string,
    slot: Slot,
    notifyPeers: boolean
  ) => {
    if (slot.serverPresence.size === 0) {
      presenceLeaseHost?.clearRoom(name);

      return;
    }
    const peerIds = [...slot.serverPresence.keys()];

    for (const lease of slot.serverPresence.values()) {
      clearTimeout(lease.timer);
    }
    slot.serverPresence.clear();
    presenceLeaseHost?.clearRoom(name);
    if (notifyPeers) {
      for (const peerId of peerIds) {
        broadcastPresenceLeavePeer(slot, peerId);
      }
    }
  };

  const advanceServerPresenceLeases = (
    name: string,
    slot: Slot,
    epoch: string,
    version: number,
    commit: DocumentChange,
    beforeDoc: JsonEditorValue,
    now: number
  ) => {
    const steps = getV4Steps(commit);

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        removeServerPresenceLease(name, slot, peerId, true);
        continue;
      }
      if (lease.epoch !== null && lease.epoch !== epoch) {
        removeServerPresenceLease(name, slot, peerId, true);
        continue;
      }
      if (lease.presence.version >= version) continue;

      let nextSelection = lease.presence.selection;

      if (nextSelection !== null && steps && steps.length > 0) {
        const { points } = mapV4StreamPoints(
          steps,
          [nextSelection.anchor, nextSelection.focus],
          [SERVER_PRESENCE_POINT_OPTIONS, SERVER_PRESENCE_POINT_OPTIONS],
          beforeDoc
        );
        const [anchor, focus] = points;

        nextSelection = anchor && focus ? { anchor, focus } : null;
      }

      lease.epoch = epoch;
      lease.presence = {
        ...lease.presence,
        selection: nextSelection,
        version,
      };
      presenceLeaseHost?.put(name, toLeaseSnapshot(lease));
    }
  };

  const armServerLeaseTimer = (
    name: string,
    slot: Slot,
    lease: ServerPresenceLease,
    now: number
  ) => {
    if (unloadAfter === 'host') return;
    clearTimeout(lease.timer);
    const { generation, peer } = lease;
    const delay = Math.max(0, lease.expiresAt - now);

    lease.timer = setTimeout(() => {
      const task = (slot.hookTurns[0] ?? Promise.resolve()).then(() => {
        const current = slot.serverPresence.get(peer);

        if (!current || current.generation !== generation) return;
        removeServerPresenceLease(name, slot, peer, true);
        if (
          slot.pendingTurns === 0 &&
          !slot.room &&
          slot.connections.size === 0 &&
          slot.peers.size === 0 &&
          slot.serverPresence.size === 0
        ) {
          unload(name, slot);
        }
      });

      slot.hookTurns[0] = task.catch(() => {});
    }, delay);
  };

  const deliverPresenceState = (
    slot: Slot,
    target: Peer,
    forceEmpty = false
  ) => {
    const now = Date.now();
    const activePeers: SyncPresencePeerState[] = [];
    const roomName = slot.room?.name;

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        clearTimeout(lease.timer);
        slot.serverPresence.delete(peerId);
        if (roomName) presenceLeaseHost?.remove(roomName, peerId);
        continue;
      }
      if (
        lease.epoch !== null &&
        slot.room &&
        lease.epoch !== slot.room.epoch
      ) {
        continue;
      }
      const resolvedState: SyncPresencePeerState =
        slot.room &&
        lease.presence.selection === null &&
        lease.presence.version < slot.room.head
          ? { ...lease.presence, version: slot.room.head }
          : lease.presence;

      const projectedLease = presenceForRecipient(
        resolvedState,
        target,
        slot.room
      );

      if (
        target.lens !== null &&
        projectedLease.selection === null &&
        projectedLease.meta === undefined
      ) {
        continue;
      }
      activePeers.push(projectedLease);
      if (target.lens !== null) {
        target.lastDeliveredPresence.set(
          peerId,
          presenceDedupKey(projectedLease)
        );
      }
    }

    for (const other of [...slot.peers]) {
      if (other !== target && live(other, now) && other.presence !== null) {
        const projected = presenceForRecipient(
          other.presence,
          target,
          slot.room
        );

        if (
          target.lens !== null &&
          projected.selection === null &&
          projected.meta === undefined
        ) {
          continue;
        }
        activePeers.push(projected);
        if (target.lens !== null) {
          target.lastDeliveredPresence.set(
            other.id,
            presenceDedupKey(projected)
          );
        }
      }
    }
    if ((activePeers.length > 0 || forceEmpty) && live(target, now)) {
      target.sendRaw(
        encodePresenceServerFrame({
          peers: activePeers,
          type: 'presence_state',
        })
      );
    }
  };

  const broadcastPresenceState = (
    slot: Slot,
    sender: Peer,
    state: SyncPresencePeerState
  ) => {
    const now = Date.now();
    let fullRaw: string | null = null;
    let maskedRaw: string | null = null;

    for (const other of [...slot.peers]) {
      if (other === sender || !live(other, now)) continue;
      if (other.lens !== null) {
        deliverPresenceFrameToPeer(other, state, slot.room);
      } else if (isProjectedGrant(other.grant, slot.room?.name)) {
        maskedRaw ??= encodePresenceServerFrame({
          ...maskProjectedPresence(state),
          type: 'presence',
        });
        other.sendRaw(maskedRaw);
      } else {
        fullRaw ??= encodePresenceServerFrame({
          ...state,
          type: 'presence',
        });
        other.sendRaw(fullRaw);
      }
    }
  };

  const grantWireFields = (grant: SyncGrant) => ({
    access: grant.access,
    decide: grant.access === 'read' ? false : grant.decide,
    ...(grant.access !== 'read' &&
    grant.delegatedActors &&
    grant.delegatedActors.length > 0
      ? { delegatedActors: grant.delegatedActors }
      : {}),
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
  });

  const applyGrantTransition = async (
    name: string,
    slot: Slot,
    peer: Peer,
    nextGrant: SyncGrant
  ) => {
    const wasLens = peer.lens !== null;
    const wasReadProjected =
      !wasLens && isReadOnlyProjectedGrant(name, peer.grant);
    const wasProjected = wasLens || wasReadProjected;
    const nextLensResolved = resolveGrantLens(name, nextGrant);

    if (!nextLensResolved.ok) {
      reportError(nextLensResolved.error);
      peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');

      return;
    }

    const nextLens = nextLensResolved.lens;
    const willBeLens = nextLens !== null;
    const willBeReadProjected =
      !willBeLens && isReadOnlyProjectedGrant(name, nextGrant);
    const willBeProjected = willBeLens || willBeReadProjected;

    if (!wasProjected && !willBeProjected) {
      peer.grant = nextGrant;
      peer.lastProjected = null;
      resetPeerLensState(peer);
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        type: 'grant',
      });

      return;
    }

    slot.room ??= await load(name);
    refuseOtherEpochs(slot.room, slot);
    initRestoredPeers(slot.room, slot);

    const activeRoom = slot.room;

    if (!live(peer, Date.now()) || peer.grant === null) return;
    if (!activeRoom.serving) {
      peer.deliver({ reason: 'schema', type: 'refused' });
      peer.teardown(
        SYNC_CLOSE.error,
        'The room schema is not served by this host.'
      );

      return;
    }

    if (!willBeProjected) {
      // projected (lens or read) -> canonical: deliver full canonical snapshot BEFORE grant.
      peer.deliver({
        document: documentOf(activeRoom.value),
        type: 'snapshot',
        version: activeRoom.head,
      });
      if (!live(peer, Date.now())) return;
      peer.grant = nextGrant;
      peer.lastProjected = null;
      resetPeerLensState(peer);
      peer.sentThrough = activeRoom.head;
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        type: 'grant',
      });
      if (live(peer, Date.now())) deliverPresenceState(slot, peer);

      return;
    }

    if (willBeLens && nextLens !== null) {
      const projected = projectLensForRoom(activeRoom, nextGrant, nextLens);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return;
      }

      const nextToken = makeProjectionToken();
      const nextProjectedVersion = wasLens ? peer.lensVersion + 1 : 0;

      peer.grant = nextGrant;
      peer.lens = nextLens;
      peer.lensVersion = nextProjectedVersion;
      peer.projectionToken = nextToken;
      peer.projectedToCanonical.clear();
      peer.canonicalToProjected.clear();
      peer.lastDeliveredPresence.clear();
      recordPeerLensMapping(peer, nextProjectedVersion, activeRoom.head);
      peer.lastProjected = projected.document;
      peer.sentThrough = activeRoom.head;
      if (peer.presence) {
        const sanitizedSel = mapCanonicalPresenceToLens(
          projected.snapshot,
          peer.presence.selection
        );

        if (
          sanitizedSel === null &&
          (peer.presence.selection !== null || peer.presence.meta !== undefined)
        ) {
          peer.presence = maskProjectedPresence(peer.presence);
          broadcastPresenceState(slot, peer, peer.presence);
        }
      }
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        projected: true,
        projectionToken: nextToken,
        type: 'grant',
      });
      if (!live(peer, Date.now())) return;
      peer.deliver({
        document: projected.document,
        type: 'snapshot',
        version: nextProjectedVersion,
      });
      if (live(peer, Date.now())) {
        deliverPresenceState(slot, peer, true);
      }

      return;
    }

    // Legacy read-only projectRead transition.
    const projected = projectForRoom(activeRoom, nextGrant);

    if (!projected.ok) {
      reportError(projected.error);
      peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');

      return;
    }

    peer.grant = nextGrant;
    resetPeerLensState(peer);
    peer.lastProjected = projected.document;
    peer.sentThrough = activeRoom.head;
    if (
      !wasProjected &&
      peer.presence &&
      (peer.presence.selection !== null || peer.presence.meta !== undefined)
    ) {
      peer.presence = maskProjectedPresence(peer.presence);
      broadcastPresenceState(slot, peer, peer.presence);
    }
    peer.emitSnapshot();
    peer.deliver({
      ...grantWireFields(nextGrant),
      projected: true,
      type: 'grant',
    });
    if (!live(peer, Date.now())) return;
    peer.deliver({
      document: projected.document,
      type: 'snapshot',
      version: activeRoom.head,
    });
    if (!wasProjected && live(peer, Date.now())) {
      deliverPresenceState(slot, peer, true);
    }
  };

  const bringUp = async (room: LoadedRoom, slot: Slot) => {
    if (!room.serving) return;

    const now = Date.now();
    let prevMissed: SyncServerMessage | null | undefined;

    for (const peer of [...slot.peers]) {
      if (peer.rejoining || !live(peer, now)) continue;

      const sentThrough = peer.sentThrough ?? Math.max(room.head - 1, 0);

      if (peer.grant !== null && peer.lens === null && resolveLensOption) {
        const check = resolveGrantLens(room.name, peer.grant);

        if (!check.ok || check.lens !== null) {
          if (!check.ok) reportError(check.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');
          continue;
        }
      }

      if (peer.grant !== null && peer.lens !== null) {
        if (peer.lastProjected !== null && sentThrough === room.head) continue;

        const projected = projectLensForRoom(room, peer.grant, peer.lens);

        if (!projected.ok) {
          reportError(projected.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');
          continue;
        }
        if (
          !slot.peers.has(peer) ||
          peer.rejoining ||
          !live(peer, Date.now())
        ) {
          continue;
        }

        // Reconstruct lastProjected on DO hibernation restore if missing.
        if (peer.lastProjected === null) {
          const baseHist =
            sentThrough === room.head
              ? { baseValue: room.value }
              : await historyOf(room, sentThrough);

          if (
            !slot.peers.has(peer) ||
            peer.rejoining ||
            !live(peer, Date.now())
          ) {
            continue;
          }

          if (baseHist) {
            const peerLens = peer.lens;
            const restoredBase = attempt(() =>
              projectDocumentWithLens(room.editor, baseHist.baseValue, peerLens)
            );

            if (restoredBase) {
              peer.lastProjected = documentOf(restoredBase.document);
            }
          }

          // If compacted past floor or unrecoverable, issue a fresh projected snapshot.
          if (peer.lastProjected === null) {
            const nextVer = peer.lensVersion + 1;
            const nextToken = makeProjectionToken();

            peer.lensVersion = nextVer;
            peer.projectionToken = nextToken;
            peer.projectedToCanonical.clear();
            peer.canonicalToProjected.clear();
            recordPeerLensMapping(peer, nextVer, room.head);
            peer.lastProjected = projected.document;
            peer.sentThrough = room.head;
            peer.emitSnapshot();
            peer.deliver({
              ...grantWireFields(peer.grant),
              projected: true,
              projectionToken: nextToken,
              type: 'grant',
            });
            if (live(peer, Date.now())) {
              peer.deliver({
                document: projected.document,
                type: 'snapshot',
                version: nextVer,
              });
            }
            continue;
          }
        }

        if (sameDocument(peer.lastProjected, projected.document)) {
          // Hidden-only canonical commit: zero wire traffic, zero projected version bump,
          // and refresh the current projected version's canonical mapping so compaction
          // never expires an otherwise up-to-date lens peer.
          peer.sentThrough = room.head;
          recordPeerLensMapping(peer, peer.lensVersion, room.head);
          continue;
        }

        const projectedDelta = projectDocumentChangeFromSnapshots(
          room.editor,
          peer.lastProjected,
          projected.document
        );

        if (projectedDelta.empty) {
          peer.sentThrough = room.head;
          recordPeerLensMapping(peer, peer.lensVersion, room.head);
          continue;
        }

        const prevProjectedVersion = peer.lensVersion;
        const nextProjectedVersion = prevProjectedVersion + 1;

        peer.lensVersion = nextProjectedVersion;
        peer.lastProjected = projected.document;
        peer.sentThrough = room.head;
        recordPeerLensMapping(peer, nextProjectedVersion, room.head);
        peer.emitSnapshot();
        peer.deliver({
          entries: [
            {
              change: projectedDelta.toJSON(),
              seq: nextProjectedVersion,
              version: nextProjectedVersion,
              writer: SYNC_LENS_WRITER,
            },
          ],
          from: prevProjectedVersion,
          type: 'entries',
        });
        continue;
      }

      if (
        peer.grant !== null &&
        isReadOnlyProjectedGrant(room.name, peer.grant)
      ) {
        if (peer.lastProjected !== null && sentThrough === room.head) continue;

        const projected = projectForRoom(room, peer.grant);

        if (!projected.ok) {
          reportError(projected.error);
          peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');
          continue;
        }
        if (
          !slot.peers.has(peer) ||
          peer.rejoining ||
          !live(peer, Date.now())
        ) {
          continue;
        }
        if (
          peer.lastProjected !== null &&
          sameDocument(peer.lastProjected, projected.document)
        ) {
          peer.sentThrough = room.head;
          continue;
        }

        peer.lastProjected = projected.document;
        peer.sentThrough = room.head;
        peer.deliver({
          document: projected.document,
          type: 'snapshot',
          version: room.head,
        });
        continue;
      }

      if (sentThrough === room.head) continue;

      let missed: SyncServerMessage | null;

      if (sentThrough === room.head - 1) {
        if (room.headEntry) {
          missed = {
            entries: [room.headEntry],
            from: sentThrough,
            type: 'entries',
          };
        } else {
          if (prevMissed === undefined) {
            prevMissed = await catchUpOf(room, sentThrough);
          }
          missed = prevMissed;
        }
      } else {
        missed = await catchUpOf(room, sentThrough);
      }

      if (!slot.peers.has(peer) || peer.rejoining || !live(peer, Date.now())) {
        continue;
      }

      peer.sentThrough = room.head;
      if (missed) peer.deliver(missed);
    }
  };

  const writeTurn = <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T>,
    options?: Readonly<{ nestedKind?: 'control' | 'none' | 'write' }>
  ) =>
    inRoom(
      name,
      async (room, slot) => {
        await bringUp(room, slot);

        const result = await fn(room, slot);

        if (slot.room) {
          await bringUp(slot.room, slot);
        }

        return result;
      },
      options
    );

  const welcome = async (
    room: LoadedRoom,
    slot: Slot,
    peer: Peer,
    version: number | null,
    onJoined: (next: Readonly<{ epoch: string; schema: string }>) => void,
    helloDigest?: string
  ): Promise<boolean> => {
    if (!live(peer, Date.now()) || peer.grant === null) return false;

    const resolvedLens = resolveGrantLens(room.name, peer.grant);

    if (!resolvedLens.ok) {
      reportError(resolvedLens.error);
      peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');

      return false;
    }

    if (resolvedLens.lens !== null) {
      const activeLens = resolvedLens.lens;
      const projected = projectLensForRoom(room, peer.grant, activeLens);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return false;
      }

      const digestMatches =
        version !== null &&
        helloDigest !== undefined &&
        (await documentDigestOf(projected.document)) === helloDigest;

      if (!live(peer, Date.now()) || peer.grant === null) return false;

      const nextProjectedVersion =
        version === null ? 0 : digestMatches ? version : version + 1;
      const nextToken = makeProjectionToken();

      peer.rejoining = false;
      slot.peers.add(peer);
      peer.welcomedEpoch = room.epoch;
      peer.lens = activeLens;
      peer.lensVersion = nextProjectedVersion;
      peer.projectionToken = nextToken;
      peer.projectedToCanonical.clear();
      peer.canonicalToProjected.clear();
      peer.lastDeliveredPresence.clear();
      recordPeerLensMapping(peer, nextProjectedVersion, room.head);
      peer.sentThrough = room.head;
      peer.lastProjected = projected.document;
      onJoined({ epoch: room.epoch, schema: room.schema });
      peer.deliver({
        ...grantWireFields(peer.grant),
        epoch: room.epoch,
        maxChangeBytes,
        projected: true,
        projectionToken: nextToken,
        schema: room.schema,
        type: 'welcome',
        version: nextProjectedVersion,
      });

      if (!digestMatches && live(peer, Date.now())) {
        peer.deliver({
          document: projected.document,
          type: 'snapshot',
          version: nextProjectedVersion,
        });
      }

      if (live(peer, Date.now())) deliverPresenceState(slot, peer);

      return peer.open;
    }

    resetPeerLensState(peer);

    if (isReadOnlyProjectedGrant(room.name, peer.grant)) {
      const projected = projectForRoom(room, peer.grant);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');

        return false;
      }
      const skipSnapshot =
        version === room.head &&
        helloDigest !== undefined &&
        (await documentDigestOf(projected.document)) === helloDigest;

      if (!live(peer, Date.now()) || peer.grant === null) return false;

      peer.rejoining = false;
      slot.peers.add(peer);
      peer.welcomedEpoch = room.epoch;
      peer.sentThrough = room.head;
      peer.lastProjected = projected.document;
      // Record joined state before delivering welcome so synchronous presence frames are accepted.
      onJoined({ epoch: room.epoch, schema: room.schema });
      peer.deliver({
        ...grantWireFields(peer.grant),
        epoch: room.epoch,
        maxChangeBytes,
        projected: true,
        schema: room.schema,
        type: 'welcome',
        version: room.head,
      });

      if (!skipSnapshot && live(peer, Date.now())) {
        peer.deliver({
          document: projected.document,
          type: 'snapshot',
          version: room.head,
        });
      }
      if (live(peer, Date.now())) deliverPresenceState(slot, peer);

      return peer.open;
    }

    let missed = await catchUpOf(room, version);

    if (helloDigest !== undefined && version !== null) {
      if (missed === null && version === room.head) {
        if ((await documentDigestOf(room.value)) !== helloDigest) {
          missed = {
            document: documentOf(room.value),
            type: 'snapshot',
            version: room.head,
          };
        }
      } else if (missed?.type === 'entries') {
        let baseMatches = false;

        try {
          const baseSnap = await storage.readSnapshot(room.name, version);

          if (baseSnap && baseSnap.room.epoch === room.epoch) {
            const { baseValue } = replayEntries(
              room.name,
              baseSnap.checkpoint,
              baseSnap.entries,
              version
            );

            baseMatches =
              (await documentDigestOf(documentOf(baseValue))) === helloDigest;
          }
        } catch {
          baseMatches = false;
        }
        if (!baseMatches) {
          missed = {
            document: documentOf(room.value),
            type: 'snapshot',
            version: room.head,
          };
        }
      }
    }

    if (!live(peer, Date.now()) || peer.grant === null) return false;

    peer.rejoining = false;
    slot.peers.add(peer);
    peer.welcomedEpoch = room.epoch;
    peer.sentThrough = room.head;
    peer.lastProjected = null;
    // Record joined state before delivering welcome so synchronous presence frames are accepted.
    onJoined({ epoch: room.epoch, schema: room.schema });
    peer.deliver({
      ...grantWireFields(peer.grant),
      epoch: room.epoch,
      maxChangeBytes,
      schema: room.schema,
      type: 'welcome',
      version: room.head,
    });

    if (missed && live(peer, Date.now())) peer.deliver(missed);

    if (live(peer, Date.now())) deliverPresenceState(slot, peer);

    return peer.open;
  };

  const connect: SyncConnect = (host, request, restored) => {
    const keptJoined = restored?.kind === 'joined' ? restored : null;
    const keptPending = restored?.kind === 'pending' ? restored : null;
    const restoredGrant = keptJoined ? readSyncGrant(keptJoined.grant) : null;
    const peerId = keptJoined?.peer ?? keptPending?.peer ?? randomUuid();
    const since = keptPending?.since ?? Date.now();
    let joined: Readonly<{ epoch: string; schema: string }> | null =
      keptJoined && restoredGrant
        ? { epoch: keptJoined.epoch, schema: keptJoined.schema }
        : null;
    let refused = keptJoined?.refused ?? 0;
    let queue: Promise<unknown> = Promise.resolve();
    const waiting: Array<Readonly<{ bytes: number; data: string }>> = [];
    let waitingBytes = 0;

    const currentSnapshot = (): SyncConnectionSnapshot => {
      if (!peer.open) return { kind: 'closed' };
      if (joined && peer.grant !== null) {
        const lensCursor: SyncProjectedConnectionCursor | undefined =
          peer.lens !== null && peer.projectionToken !== null
            ? {
                projectedVersion: peer.lensVersion,
                projectionToken: peer.projectionToken,
                ring: [...peer.projectedToCanonical.entries()],
                sentCanonicalVersion: peer.sentThrough ?? 0,
              }
            : undefined;

        return {
          epoch: joined.epoch,
          grant: peer.grant,
          kind: 'joined',
          ...(lensCursor !== undefined ? { lensCursor } : {}),
          peer: peer.id,
          presence: peer.presence,
          refused,
          schema: joined.schema,
        };
      }

      return { kind: 'pending', peer: peer.id, since };
    };

    const emitSnapshot = () => {
      if (!host.onSnapshot) return;
      try {
        host.onSnapshot(currentSnapshot());
      } catch (error) {
        reportError(error);
      }
    };

    const leaveBroadcast = () => {
      const slot = slots.get(request.room);
      const removed = slot?.peers.delete(peer) ?? false;
      const hadPresence = peer.presence !== null;

      peer.presence = null;
      if (removed && hadPresence && slot) {
        broadcastPresenceLeavePeer(slot, peer.id);
      }
    };

    const close = () => {
      const wasOpen = peer.open;

      peer.open = false;
      joined = null;
      const slot = slots.get(request.room);

      slot?.connections.delete(peer);
      leaveBroadcast();
      if (wasOpen) emitSnapshot();

      if (slot && !slot.room) unload(request.room, slot);
    };

    const teardown = (code?: number, reason?: string) => {
      const wasOpen = peer.open;

      close();
      if (wasOpen) {
        try {
          host.close(code, reason);
        } catch {
          // Ignore teardown throws from already-closed sockets.
        }
      }
    };

    const restoredCursor = keptJoined?.lensCursor;
    const restoredLensResult =
      keptJoined && restoredGrant
        ? resolveGrantLens(request.room, restoredGrant)
        : { lens: null, ok: true as const };
    const restoreLensFailed =
      keptJoined !== null &&
      restoredGrant !== null &&
      (!restoredLensResult.ok ||
        (restoredCursor !== undefined) !== (restoredLensResult.lens !== null));
    const restoredLens =
      !restoreLensFailed && restoredLensResult.ok
        ? restoredLensResult.lens
        : null;
    const restoredProjectedToCanonical = new Map<number, number>();
    const restoredCanonicalToProjected = new Map<number, number>();

    if (restoredCursor && restoredLens !== null) {
      for (const [pVer, cVer] of restoredCursor.ring) {
        restoredProjectedToCanonical.set(pVer, cVer);
        restoredCanonicalToProjected.set(cVer, pVer);
      }
    }

    const peer: Peer = {
      canonicalToProjected: restoredCanonicalToProjected,
      deliver: (message) => {
        if (!peer.open) return;
        try {
          host.send(JSON.stringify(message));
        } catch {
          close();
        }
      },
      emitSnapshot,
      grant: restoreLensFailed ? null : restoredGrant,
      grantRevision: 0,
      id: peerId,
      lastDeliveredPresence: new Map(),
      lastProjected: null,
      lens: restoredLens,
      lensVersion: restoredCursor?.projectedVersion ?? 0,
      needsRestoredPresenceSeed: Boolean(
        keptJoined && restoredGrant && restoredLens !== null
      ),
      open: restored?.kind !== 'closed' && !restoreLensFailed,
      presence: (() => {
        if (!keptJoined || !restoredGrant || keptJoined.presence === null) {
          return null;
        }
        const sanitized = readPresencePeerState(keptJoined.presence);

        if (!sanitized) return null;

        return isReadOnlyProjectedGrant(request.room, restoredGrant)
          ? maskProjectedPresence(sanitized)
          : sanitized;
      })(),
      projectedToCanonical: restoredProjectedToCanonical,
      projectionToken: restoredCursor?.projectionToken ?? null,
      rejoining: false,
      sendRaw: (data) => {
        if (!peer.open) return;
        try {
          host.send(data);
        } catch {
          close();
        }
      },
      sentThrough:
        keptJoined && restoredGrant
          ? (restoredCursor?.sentCanonicalVersion ?? null)
          : 0,
      teardown,
      welcomedEpoch: keptJoined && restoredGrant ? keptJoined.epoch : null,
    };

    if (restoreLensFailed) {
      if (!restoredLensResult.ok) reportError(restoredLensResult.error);
      try {
        host.close(SYNC_CLOSE.error, 'Lens resolution failed.');
      } catch {
        // Ignore teardown throws from already-closed sockets.
      }
    }

    if (peer.open) {
      const slot = slotOf(request.room);

      slot.connections.add(peer);
      if (keptJoined && restoredGrant) slot.peers.add(peer);
    }
    if (!restored) emitSnapshot();

    const dropJoined = () => {
      const wasJoined = joined !== null;

      joined = null;
      peer.grant = null;
      peer.lastProjected = null;
      leaveBroadcast();
      if (wasJoined) emitSnapshot();
    };

    const authorizeLive = async (token: string) => {
      const granted = await authorize({ room: request.room, token });

      return peer.open ? readSyncGrant(granted, Date.now()) : undefined;
    };

    const hello = async (message: SyncHello) => {
      if (!peer.open) return;

      if (message.protocol !== SYNC_PROTOCOL) {
        dropJoined();
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'protocol',
          room: request.room,
        });
        peer.deliver({ reason: 'protocol', type: 'refused' });

        return;
      }
      if (message.room !== request.room) {
        dropJoined();
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'room',
          room: request.room,
        });
        peer.deliver({ reason: 'room', type: 'refused' });

        return;
      }

      // An already-joined hello stays in slot.peers until inside inRoom and reuses the live grant.
      if (joined !== null && peer.grant !== null) {
        if (!live(peer, Date.now())) return;
        peer.rejoining = true;

        try {
          await inRoom(request.room, async (room, slot) => {
            if (!live(peer, Date.now())) return;
            if (!servesSchema(room, message.schema)) {
              const actor = peer.grant?.actor;

              dropJoined();
              emitRefused({
                ...(actor === undefined ? {} : { actor }),
                kind: 'join',
                peer: peer.id,
                reason: 'schema',
                room: request.room,
              });
              peer.deliver({ reason: 'schema', type: 'refused' });
            } else if (message.epoch !== null && message.epoch !== room.epoch) {
              const actor = peer.grant?.actor;

              dropJoined();
              emitRefused({
                ...(actor === undefined ? {} : { actor }),
                epoch: room.epoch,
                kind: 'join',
                peer: peer.id,
                reason: 'epoch',
                room: request.room,
              });
              peer.deliver({
                epoch: room.epoch,
                reason: 'epoch',
                type: 'refused',
              });
            } else {
              const welcomed = await welcome(
                room,
                slot,
                peer,
                message.version,
                (next) => {
                  joined = next;
                },
                message.digest
              );

              if (!welcomed) {
                joined = null;
              } else if (joined && peer.open) {
                emitSnapshot();
              }
            }
          });
        } finally {
          peer.rejoining = false;
        }

        return;
      }

      const token = message.token ?? request.token;

      if (!token || token.length > SYNC_MAX_TOKEN_LENGTH) {
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'unauthorized',
          room: request.room,
        });
        peer.deliver({ reason: 'unauthorized', type: 'refused' });

        return;
      }

      // Per-peer and per-actor grant revision fence around authorize() with at most one re-authorize.
      for (let authTry = 0; authTry < 2; authTry += 1) {
        const epochBefore = slotOf(request.room).grantEpoch;
        const peerRevBefore = peer.grantRevision;
        const authorized = await authorizeLive(token);

        if (authorized === undefined) return;
        if (authorized === null) {
          emitRefused({
            kind: 'join',
            peer: peer.id,
            reason: 'unauthorized',
            room: request.room,
          });
          peer.deliver({ reason: 'unauthorized', type: 'refused' });

          return;
        }

        let retry = false;

        await inRoom(request.room, async (room, slot) => {
          if (!peer.open) return;
          const actorRev = slot.actorGrantEpoch.get(authorized.actor) ?? 0;

          if (peer.grantRevision !== peerRevBefore || actorRev > epochBefore) {
            if (authTry === 0) {
              retry = true;
            } else {
              emitRefused({
                actor: authorized.actor,
                kind: 'join',
                peer: peer.id,
                reason: 'unauthorized',
                room: request.room,
              });
              peer.deliver({ reason: 'unauthorized', type: 'refused' });
            }

            return;
          }
          if (isGrantExpired(authorized, Date.now())) {
            emitRefused({
              actor: authorized.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'unauthorized',
              room: request.room,
            });
            peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

            return;
          }
          if (!servesSchema(room, message.schema)) {
            emitRefused({
              actor: authorized.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'schema',
              room: request.room,
            });
            peer.deliver({ reason: 'schema', type: 'refused' });
          } else if (message.epoch !== null && message.epoch !== room.epoch) {
            emitRefused({
              actor: authorized.actor,
              epoch: room.epoch,
              kind: 'join',
              peer: peer.id,
              reason: 'epoch',
              room: request.room,
            });
            peer.deliver({
              epoch: room.epoch,
              reason: 'epoch',
              type: 'refused',
            });
          } else {
            peer.grant = authorized;
            const welcomed = await welcome(
              room,
              slot,
              peer,
              message.version,
              (next) => {
                joined = next;
              },
              message.digest
            );

            if (!welcomed) {
              joined = null;
            } else if (joined && peer.open) {
              emitSnapshot();
            }
          }
        });

        if (!retry) return;
      }
    };

    const reauth = async (message: SyncReauth) => {
      if (!live(peer, Date.now()) || !joined || peer.grant === null) return;

      const currentActor = peer.grant.actor;
      const peerRevBefore = peer.grantRevision;
      const nextGrant = await authorizeLive(message.token);

      if (nextGrant === undefined) return;

      const slot = slotOf(request.room);

      await enqueueSlotTurn(
        request.room,
        slot,
        async () => {
          if (!live(peer, Date.now()) || !joined || peer.grant === null) return;
          if (peer.grantRevision !== peerRevBefore) {
            peer.deliver({
              ...grantWireFields(peer.grant),
              ...(peer.lens !== null
                ? {
                    projected: true as const,
                    ...(peer.projectionToken
                      ? { projectionToken: peer.projectionToken }
                      : {}),
                  }
                : isProjectedGrant(peer.grant, request.room)
                  ? { projected: true as const }
                  : {}),
              type: 'grant',
            });

            return;
          }
          if (nextGrant === null || nextGrant.actor !== currentActor) {
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            teardown(SYNC_CLOSE.unauthorized, 'Reauthorization failed.');

            return;
          }
          if (isGrantExpired(nextGrant, Date.now())) {
            teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

            return;
          }
          await applyGrantTransition(request.room, slot, peer, nextGrant);
        },
        { checkUnload: true, nestedKind: 'none' }
      );
    };

    const submit = async (message: SyncSubmit) => {
      if (!live(peer, Date.now())) return;
      if (refused >= MAX_REFUSED) {
        teardown(SYNC_CLOSE.refused, 'Too many refused submits.');

        return;
      }
      if (!joined || peer.grant === null) {
        peer.deliver(refusal(message, 'hello', 0));

        return;
      }

      await writeTurn(request.room, async (initialRoom, slot) => {
        let activeRoom = initialRoom;
        let receipt: SyncReceipt | null = null;
        let countAbuse = true;
        let storageConflicts = 0;
        let hookRetries = 0;

        while (true) {
          if (!live(peer, Date.now())) return;
          if (refused >= MAX_REFUSED) {
            teardown(SYNC_CLOSE.refused, 'Too many refused submits.');

            return;
          }
          if (!joined || peer.grant === null) {
            peer.deliver(refusal(message, 'hello', 0));

            return;
          }

          const startGrant = peer.grant;
          const member: Member = { ...joined, grant: peer.grant };
          const outcome = await settleIn(
            activeRoom,
            member,
            message,
            'peer',
            () => live(peer, Date.now()),
            () => !sameGrantAuthorization(startGrant, peer.grant),
            false,
            peer.lens !== null ? peer : undefined
          );

          if (outcome.kind === 'receipt') {
            ({ receipt } = outcome);
            countAbuse = outcome.countAbuse !== false;
            break;
          }

          if (outcome.kind === 'retry-hook') {
            hookRetries += 1;
            if (hookRetries >= 4) {
              receipt = refusal(
                message,
                'lost',
                peer.lens !== null
                  ? peer.lensVersion
                  : (slot.room?.head ?? activeRoom.head)
              );
              countAbuse = false;
              break;
            }
            if (!slot.room) {
              slot.room = await load(request.room);
            }
            activeRoom = slot.room;
            refuseOtherEpochs(activeRoom, slot);
            initRestoredPeers(activeRoom, slot);
            if (!live(peer, Date.now()) || !joined || peer.grant === null) {
              return;
            }
            await bringUp(activeRoom, slot);
            continue;
          }

          slot.room = null;
          storageConflicts += 1;
          if (storageConflicts >= 2) {
            teardown(
              SYNC_CLOSE.error,
              'The sync room encountered concurrent write contention.'
            );

            return;
          }

          const reloaded = await load(request.room);

          slot.room = reloaded;
          activeRoom = reloaded;
          refuseOtherEpochs(reloaded, slot);
          initRestoredPeers(reloaded, slot);
          if (!live(peer, Date.now()) || !joined || peer.grant === null) return;
          await bringUp(reloaded, slot);
        }

        if (!receipt || !live(peer, Date.now())) return;

        if (receipt.status === 'accepted' || receipt.status === 'satisfied') {
          if (refused > 0) {
            refused = 0;
            emitSnapshot();
          }
          if (
            peer.lens === null &&
            receipt.status === 'accepted' &&
            peer.sentThrough === receipt.version - 1
          ) {
            peer.sentThrough = receipt.version;
          }
          peer.deliver(receipt);

          return;
        }

        if (receipt.status === 'refused') {
          const isAbuse = countAbuse && ABUSE_REFUSALS.has(receipt.reason);

          if (isAbuse) {
            refused += 1;
            emitSnapshot();
          }
          emitRefused({
            ...(peer.grant ? { actor: peer.grant.actor } : {}),
            ...('code' in receipt && receipt.code !== undefined
              ? { code: receipt.code }
              : {}),
            ...('epoch' in receipt ? { epoch: receipt.epoch } : {}),
            kind: 'submit',
            peer: peer.id,
            reason: receipt.reason,
            room: request.room,
            seq: receipt.seq,
            writer: receipt.writer,
          });
          peer.deliver(receipt);
          if (isAbuse && refused >= MAX_REFUSED) {
            teardown(SYNC_CLOSE.refused, 'Too many refused submits.');
          }

          return;
        }

        peer.deliver(receipt);
      });
    };

    const handle = async (message: MalformedSubmit | SyncClientMessage) => {
      if (!live(peer, Date.now())) return;
      if (message.type === 'hello') {
        await hello(message);
      } else if (message.type === 'reauth') {
        await reauth(message);
      } else if (message.type === 'submit') {
        await submit(message);
      } else {
        refused += 1;
        emitSnapshot();
        emitRefused({
          ...(peer.grant ? { actor: peer.grant.actor } : {}),
          kind: 'submit',
          peer: peer.id,
          reason: 'invalid',
          room: request.room,
          seq: message.seq,
          writer: message.writer,
        });
        peer.deliver(
          refusal(
            message,
            'invalid',
            peer.lens !== null ? peer.lensVersion : (peer.sentThrough ?? 0)
          )
        );
        if (refused >= MAX_REFUSED) {
          teardown(SYNC_CLOSE.refused, 'Too many refused submits.');
        }
      }
    };

    return {
      close,
      receive: (data) => {
        if (!live(peer, Date.now())) return Promise.resolve();
        if (data === SYNC_PING) {
          peer.sendRaw(SYNC_PONG);

          return Promise.resolve();
        }
        if (data.startsWith(SYNC_PRESENCE_PREFIX)) {
          if (!live(peer, Date.now()) || !joined || peer.grant === null) {
            return Promise.resolve();
          }

          const slot = slots.get(request.room);

          if (!slot || !slot.peers.has(peer)) {
            return Promise.resolve();
          }

          const frame = parsePresenceClientFrame(data);

          if (!frame) return Promise.resolve();

          let nextPresence: SyncPresencePeerState;

          if (peer.lens !== null) {
            const activeRoom = slot.room;
            let canonicalSelection: SyncWireSelection | null = null;
            const mappedCanonicalVersion = peer.projectedToCanonical.get(
              frame.version
            );
            const isAtCurrentLensHead =
              frame.version === peer.lensVersion &&
              activeRoom !== null &&
              (mappedCanonicalVersion === undefined ||
                mappedCanonicalVersion === activeRoom.head);
            const canonicalVersion =
              mappedCanonicalVersion ?? activeRoom?.head ?? 0;

            if (activeRoom && frame.selection !== null && isAtCurrentLensHead) {
              const proj = projectLensForRoom(
                activeRoom,
                peer.grant,
                peer.lens
              );

              if (proj.ok) {
                canonicalSelection = mapLensPresenceToCanonical(
                  proj.snapshot,
                  frame.selection
                );
              }
            }

            const allowMeta =
              peer.grant.access !== 'read' &&
              canonicalSelection !== null &&
              frame.meta !== undefined;

            nextPresence = {
              actor: peer.grant.actor,
              ...(allowMeta ? { meta: frame.meta } : {}),
              peer: peer.id,
              selection: canonicalSelection,
              version: canonicalVersion,
            };
          } else {
            const projectedSender = isReadOnlyProjectedGrant(
              request.room,
              peer.grant
            );

            nextPresence = {
              actor: peer.grant.actor,
              ...(!projectedSender && frame.meta !== undefined
                ? { meta: frame.meta }
                : {}),
              peer: peer.id,
              selection: projectedSender ? null : frame.selection,
              version: frame.version,
            };
          }

          peer.presence = nextPresence;
          emitSnapshot();
          broadcastPresenceState(slot, peer, nextPresence);

          return Promise.resolve();
        }

        const bytes = measureMessage(
          data,
          peer.welcomedEpoch === null
            ? SYNC_MAX_BEFORE_WELCOME_BYTES
            : SYNC_MAX_MESSAGE_BYTES
        );

        if (bytes === null) {
          emitRefused({
            ...(peer.grant ? { actor: peer.grant.actor } : {}),
            kind: peer.welcomedEpoch === null ? 'join' : 'submit',
            peer: peer.id,
            reason: 'size',
            room: request.room,
          });
          peer.deliver({ reason: 'size', type: 'refused' });

          return Promise.resolve();
        }
        if (
          waiting.length === MAX_WAITING ||
          waitingBytes + bytes > MAX_WAITING_BYTES ||
          waiting.some((other) => other.data === data)
        ) {
          return Promise.resolve();
        }

        waiting.push({ bytes, data });
        waitingBytes += bytes;

        const run = queue.then(async () => {
          waiting.shift();
          waitingBytes -= bytes;

          if (!live(peer, Date.now())) return;
          const message = readClientMessage(data);

          if (!message) return;
          try {
            await handle(message);
          } catch (error) {
            reportError(error);
            teardown(SYNC_CLOSE.error, 'The sync room failed a turn.');
          }
        });

        queue = run.catch(() => {});

        return run;
      },
    };
  };

  /**
   * Runs `fn` against the room editor at the latest head inside one serialized
   * room turn. Read-only turns return `{ ok: true, receipt: null, value }`
   * without touching storage; committing turns admit their change through the
   * same grant, schema, and broadcast pipeline as a connected peer.
   */
  const readTurnIfHead = (options?: SyncServerTurnOptions) => {
    const ifHead = options?.ifHead;

    if (ifHead === undefined) return null;
    if (
      typeof ifHead !== 'object' ||
      ifHead === null ||
      typeof ifHead.epoch !== 'string' ||
      ifHead.epoch.length === 0 ||
      typeof ifHead.version !== 'number' ||
      !Number.isSafeInteger(ifHead.version) ||
      ifHead.version < 0
    ) {
      throw new TypeError(
        'Sync server ifHead must have a non-empty string epoch and non-negative integer version.'
      );
    }

    return ifHead;
  };

  const run = <T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: SyncServerTurnOptions
  ): Promise<SyncServerRunResult<T>> => {
    let ifHead: Readonly<{ epoch: string; version: number }> | null;

    try {
      ifHead = readTurnIfHead(options);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }

    return writeTurn(
      name,
      async (initialRoom, slot): Promise<SyncServerRunResult<T>> => {
        let room = initialRoom;
        const checkedGrant = readSyncGrant(grant, Date.now());
        const failRun = (receipt: SyncReceipt): SyncServerRunResult<T> => {
          if (receipt.status === 'refused') {
            emitRefused({
              ...(checkedGrant ? { actor: checkedGrant.actor } : {}),
              ...('code' in receipt && receipt.code !== undefined
                ? { code: receipt.code }
                : {}),
              ...('epoch' in receipt ? { epoch: receipt.epoch } : {}),
              kind: 'run',
              reason: receipt.reason,
              room: name,
              seq: receipt.seq,
              writer: receipt.writer,
            });
          }

          return { ok: false, receipt };
        };

        if (!checkedGrant) {
          return failRun(
            refusal({ seq: 0, writer: SERVER_WRITER }, 'grant', room.head)
          );
        }

        const writer = `server:${checkedGrant.actor}`;
        const nextSeq = async () =>
          (await storage.lastSeq(room.name, writer)) + 1;

        if (ifHead) {
          const peeked = await storage.peek(room.name);

          if (
            peeked !== null &&
            (peeked.epoch !== room.epoch || peeked.head !== room.head)
          ) {
            slot.room = null;
            if (peeked.epoch !== ifHead.epoch) {
              return failRun({
                epoch: peeked.epoch,
                reason: 'epoch',
                seq: await nextSeq(),
                status: 'refused',
                type: 'receipt',
                version: peeked.head,
                writer,
              });
            }
            if (peeked.head !== ifHead.version) {
              return failRun(
                refusal(
                  { seq: await nextSeq(), writer },
                  'room-head',
                  peeked.head
                )
              );
            }
            room = await load(name);
            slot.room = room;
            refuseOtherEpochs(room, slot);
            initRestoredPeers(room, slot);
          }
          if (room.epoch !== ifHead.epoch) {
            return failRun({
              epoch: room.epoch,
              reason: 'epoch',
              seq: await nextSeq(),
              status: 'refused',
              type: 'receipt',
              version: room.head,
              writer,
            });
          }
          if (room.head !== ifHead.version) {
            return failRun(
              refusal({ seq: await nextSeq(), writer }, 'room-head', room.head)
            );
          }
        }

        if (!room.serving) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'schema', room.head)
          );
        }

        const runLensResolved = resolveGrantLens(name, checkedGrant);

        if (!runLensResolved.ok) {
          reportError(runLensResolved.error);

          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const runLens = runLensResolved.lens;

        if (runLens === null && projectRead && checkedGrant.access === 'read') {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const editor = room.editor as TEditor;
        const hasAuthored = readAuthoredView(editor) !== undefined;

        if (checkedGrant.access === 'suggest' && !hasAuthored) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const view = createAuthoredEditorView(editor, {
          authorId: checkedGrant.actor,
          ...(hasAuthored
            ? {
                authored: {
                  intent:
                    checkedGrant.access === 'suggest' ? 'propose' : 'edit',
                },
                ...(checkedGrant.access === 'suggest' && !checkedGrant.decide
                  ? { writePolicy: 'propose-only' as const }
                  : {}),
              }
            : {}),
          ...(runLens !== null ? { lens: runLens } : {}),
        }) as SyncServerEditorView<TEditor>;
        let changes: DocumentChange | undefined;
        const stop = editor.subscribeCommit((commit) => {
          if (commit.changes.empty) return;
          changes = changes ? changes.compose(commit.changes) : commit.changes;
        });
        const stopScope = registerSyncWriterScope(editor, (actor) =>
          actor === checkedGrant.actor ? writer : null
        );
        const stopMint = registerSyncActorElementMint(editor, (actor) =>
          actor === checkedGrant.actor ? actorMintOf(room, actor) : null
        );

        let value: T;

        try {
          value = fn(view);
        } catch (error) {
          renewEditor(room);
          throw error;
        } finally {
          stopMint();
          stopScope();
          stop();
        }

        if (!changes || changes.empty) {
          return {
            epoch: room.epoch,
            ok: true,
            receipt: null,
            value,
            version: room.head,
          };
        }

        rollbackRoomEditor(room, changes);

        if (checkedGrant.access === 'read') {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const baseHead = room.head;
        const changeJson = changes.toJSON();
        let hookRetries = 0;

        while (true) {
          const submit = {
            base: baseHead,
            change: changeJson,
            ...(ifHead
              ? { exactHead: true as const, expectedEpoch: ifHead.epoch }
              : {}),
            seq: await nextSeq(),
            writer,
          };
          const outcome = await settleIn(
            room,
            { epoch: room.epoch, grant: checkedGrant, schema: room.schema },
            { ...submit, digest: await digestOf(submit), type: 'submit' },
            'server',
            () => !isGrantExpired(checkedGrant, Date.now()),
            undefined,
            hookRetries > 0,
            undefined,
            runLens
          );

          if (outcome.kind === 'retry-hook') {
            if (!slot.room) {
              slot.room = await load(name);
            }
            const nextRoom = slot.room;

            if (nextRoom.epoch !== (ifHead?.epoch ?? room.epoch)) {
              return failRun({
                epoch: nextRoom.epoch,
                reason: 'epoch',
                seq: submit.seq,
                status: 'refused',
                type: 'receipt',
                version: nextRoom.head,
                writer,
              });
            }
            if (ifHead) {
              return failRun(
                refusal({ seq: submit.seq, writer }, 'room-head', nextRoom.head)
              );
            }
            hookRetries += 1;
            if (hookRetries >= 4) {
              return failRun(
                refusal({ seq: submit.seq, writer }, 'lost', nextRoom.head)
              );
            }
            room = nextRoom;
            refuseOtherEpochs(room, slot);
            initRestoredPeers(room, slot);
            continue;
          }

          if (outcome.kind === 'conflict') {
            slot.room = null;
            if (
              outcome.actual &&
              outcome.actual.epoch !== (ifHead?.epoch ?? room.epoch)
            ) {
              return failRun({
                epoch: outcome.actual.epoch,
                reason: 'epoch',
                seq: submit.seq,
                status: 'refused',
                type: 'receipt',
                version: outcome.actual.head,
                writer,
              });
            }

            return failRun(
              refusal(
                { seq: submit.seq, writer },
                ifHead ? 'room-head' : 'lost',
                outcome.actual?.head ?? room.head
              )
            );
          }

          const { receipt } = outcome;

          if (!receipt || receipt.status === 'refused') {
            return failRun(
              receipt ??
                refusal({ seq: submit.seq, writer }, 'grant', room.head)
            );
          }

          return { epoch: room.epoch, ok: true, receipt, value };
        }
      },
      { nestedKind: 'write' }
    );
  };

  /**
   * Runs `fn` on the room editor at the head, then admits its change as a
   * batch of its own, so a server edit passes the same checks a tab's does.
   */
  const update = (
    name: string,
    grant: SyncGrant,
    fn: (
      tx: SyncServerUpdateTransaction<TEditor>,
      view: SyncServerEditorView<TEditor>
    ) => void,
    options?: SyncServerTurnOptions
  ): Promise<SyncReceipt | null> =>
    run(
      name,
      grant,
      (view) => {
        (view as AnyEditor).update((tx) => {
          fn(tx as SyncServerUpdateTransaction<TEditor>, view);
        });
      },
      options
    ).then((outcome) => outcome.receipt);

  /**
   * Atomically resets a room's stored epoch and history to the current
   * schema's initial document, refusing any peers still attached to the prior
   * epoch so they reconnect cleanly.
   */
  const resetEpoch = (name: string): Promise<StoredRoom> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        try {
          const editor = createRoomEditor();
          const { authored: roomAuthored, hasAuthored } = resolveRoomAuthored(
            editor,
            authored
          );
          const schema = await schemaFingerprintOf(editor);
          const schemaIdentity = editor.read.schema.identity();
          const document = valueOf(editor);
          const resetResult = await storage.reset(name, {
            checkpoint: { at: Date.now(), document, version: 0 },
            owners: () =>
              seedOwnersOf(
                roomAuthored.claimsIn(document),
                roomAuthored.decidedIn(document)
              ),
            rules: SYNC_RULES,
            schema,
            schemaIdentity,
            scopes: () => seedScopesOf(document),
          });

          if (!resetResult.ok) {
            throw new Error(`Room ${name} reset failed unexpectedly.`);
          }

          const stored = resetResult.room;
          const room: LoadedRoom = {
            actorMints: new Map(),
            authored: roomAuthored,
            checkpointed: stored.floor,
            editor,
            epoch: stored.epoch,
            floor: stored.floor,
            gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
            hasAuthored,
            head: stored.head,
            headEntry: null,
            isSetValued: setValuedIn(editor),
            logged: 0,
            name,
            prevProjectionCache: new Map(),
            prevProjectionCacheVersion: -1,
            projectionCache: new Map(),
            projectionCacheVersion: -1,
            revision: stored.revision,
            rules: stored.rules,
            schema,
            schemaIdentity: stored.schemaIdentity,
            serving: false,
            upgradeVersion: stored.upgradeVersion,
            value: document,
          };

          serveFromHead(room);
          slot.room = room;
          clearServerPresenceLeases(name, slot, false);
          refuseOtherEpochs(room, slot);

          return stored;
        } catch (error) {
          slot.room = null;
          throw error;
        }
      },
      { checkUnload: true, nestedKind: 'write' }
    );
  };

  /**
   * Returns a frozen snapshot of live joined peers and their grants in `name`.
   */
  const listPeers = (name: string): readonly SyncConnectedPeer[] => {
    const slot = slots.get(name);

    if (!slot || slot.peers.size === 0) return Object.freeze([]);

    const now = Date.now();
    const result: SyncConnectedPeer[] = [];

    for (const peer of slot.peers) {
      if (
        !peer.open ||
        peer.grant === null ||
        isGrantExpired(peer.grant, now)
      ) {
        continue;
      }
      result.push(
        Object.freeze({
          grant: freezeGrantForPredicate(peer.grant),
          peer: peer.id,
        })
      );
    }

    return Object.freeze(result);
  };

  /**
   * Refuses and closes every connected peer in `name` matching `match` (or all
   * connected peers when `match` is omitted) inside the room's serialized turn
   * queue.
   */
  const disconnect = (
    name: string,
    match?: SyncBroadcastMatch
  ): Promise<void> => {
    if (
      match !== undefined &&
      typeof match !== 'function' &&
      !isPlainObject(match)
    ) {
      return Promise.reject(new TypeError('Invalid sync disconnect matcher.'));
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      () => {
        slot.grantEpoch += 1;
        if (match === undefined) {
          for (const peer of [...slot.connections]) {
            peer.grantRevision += 1;
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            peer.teardown(
              SYNC_CLOSE.unauthorized,
              'The sync session was disconnected.'
            );
          }

          return;
        }
        if (typeof match === 'function') {
          for (const peer of slot.connections) {
            if (peer.grant === null) {
              peer.grantRevision += 1;
            }
          }
          for (const peer of [...slot.peers]) {
            const now = Date.now();

            if (!peer.open || peer.grant === null || !live(peer, now)) {
              continue;
            }

            let matched = false;

            try {
              const verdict: unknown = match(
                freezeGrantForPredicate(peer.grant),
                peer.id
              );

              matched = verdict === true;
            } catch (error: unknown) {
              reportError(error);
              continue;
            }
            if (!matched || !slot.connections.has(peer) || !peer.open) {
              continue;
            }
            peer.grantRevision += 1;
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            peer.teardown(
              SYNC_CLOSE.unauthorized,
              'The sync session was disconnected.'
            );
          }

          return;
        }
        if (match.actor !== undefined) {
          slot.actorGrantEpoch.set(match.actor, slot.grantEpoch);
        }
        if (match.peer !== undefined && match.actor === undefined) {
          for (const peer of slot.connections) {
            if (peer.grant === null && peer.id === match.peer) {
              peer.grantRevision += 1;
            }
          }
        }
        for (const peer of [...slot.connections]) {
          if (!matchesPeer(peer, match)) continue;
          peer.grantRevision += 1;
          peer.deliver({ reason: 'unauthorized', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.unauthorized,
            'The sync session was disconnected.'
          );
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Updates the live grant of every connected peer in `name` matching `match`
   * inside the room's serialized turn queue and sends an updated `grant` frame.
   */
  const updateGrant = async (
    name: string,
    match: SyncPeerMatch,
    grant: SyncGrant
  ): Promise<void> => {
    const checked = readSyncGrant(grant, Date.now());

    if (!checked) {
      throw new TypeError('Invalid or expired sync grant.');
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const now = Date.now();

        if (isGrantExpired(checked, now)) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        const matched: Peer[] = [];

        for (const peer of [...slot.connections]) {
          if (!matchesPeer(peer, match)) continue;
          if (!live(peer, now) || peer.grant === null) continue;
          if (peer.grant.actor !== checked.actor) {
            throw new TypeError(
              'Cannot change the actor of a connected sync peer.'
            );
          }
          matched.push(peer);
        }

        slot.grantEpoch += 1;
        if (match.actor !== undefined) {
          slot.actorGrantEpoch.set(match.actor, slot.grantEpoch);
        }
        if (match.peer !== undefined && match.actor === undefined) {
          for (const peer of slot.connections) {
            if (peer.grant === null && peer.id === match.peer) {
              peer.grantRevision += 1;
            }
          }
        }
        for (const peer of matched) {
          peer.grantRevision += 1;
          await applyGrantTransition(name, slot, peer, checked);
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Turn-free read of a room snapshot (at head or a historical version).
   * Fails closed when `projectRead` is configured unless `grant` or `raw: true`
   * is supplied.
   */
  const getDocument = async (
    name: string,
    options?: SyncGetDocumentOptions
  ): Promise<SyncDocumentSnapshot | null> => {
    const raw = options?.raw === true;
    const grantInput = options?.grant;

    if (raw && grantInput !== undefined) {
      throw new TypeError(
        'SyncServer.getDocument cannot specify both grant and raw: true.'
      );
    }
    if (
      (resolveLensOption || projectRead) &&
      !raw &&
      grantInput === undefined
    ) {
      throw new Error(
        'SyncServer.getDocument requires grant or raw: true when lens or projectRead is configured.'
      );
    }

    let checkedGrant: SyncGrant | null = null;

    if (grantInput !== undefined) {
      checkedGrant = readSyncGrant(grantInput, Date.now());
      if (!checkedGrant) {
        throw new TypeError('Invalid or expired sync grant.');
      }
    }

    const requestedVersion = options?.version;

    if (
      requestedVersion !== undefined &&
      (!Number.isSafeInteger(requestedVersion) || requestedVersion < 0)
    ) {
      throw new RangeError(
        'SyncServer.getDocument version must be a non-negative safe whole number.'
      );
    }

    const slot = slots.get(name);
    let doc: JsonEditorValue;
    let epoch: string;
    let schema: string;
    let version: number;
    let validationEditor: AnyEditor | null = null;

    if (requestedVersion === undefined && slot?.room && slot.room.serving) {
      doc = documentOf(slot.room.value);
      ({ epoch, head: version, schema } = slot.room);
      validationEditor = slot.room.editor;
    } else {
      const snapshot = await storage.readSnapshot(name, requestedVersion);

      if (!snapshot) return null;

      const targetVersion = requestedVersion ?? snapshot.room.head;
      const { baseValue } = replayEntries(
        name,
        snapshot.checkpoint,
        snapshot.entries,
        targetVersion
      );

      doc = documentOf(baseValue);
      ({ epoch, schema } = snapshot.room);
      version = targetVersion;
    }

    const docLensResolved = checkedGrant
      ? resolveGrantLens(name, checkedGrant)
      : { lens: null, ok: true as const };

    if (!docLensResolved.ok) {
      throw docLensResolved.error;
    }

    const activeDocLens = docLensResolved.lens;
    const shouldProjectRead =
      activeDocLens === null &&
      Boolean(projectRead && checkedGrant && checkedGrant.access === 'read');
    const shouldProject = activeDocLens !== null || shouldProjectRead;
    let finalDoc = doc;
    let returnedVersion = version;

    if (activeDocLens !== null) {
      const editor = validationEditor ?? createRoomEditor();
      const projected = projectDocumentWithLens(editor, doc, activeDocLens);

      finalDoc = documentOf(projected.document);
      returnedVersion = 0;
    } else if (shouldProjectRead && checkedGrant) {
      const editor = validationEditor ?? createRoomEditor();
      const projected = projectDocument(editor, doc, checkedGrant);

      if (!projected.ok) {
        throw projected.error;
      }
      finalDoc = projected.document;
    } else {
      finalDoc = structuredClone(finalDoc);
    }

    const digest = await documentDigestOf(finalDoc);

    return Object.freeze({
      digest,
      document: finalDoc,
      epoch,
      ...(shouldProject ? { projected: true as const } : {}),
      schema,
      version: returnedVersion,
    });
  };

  /**
   * Pushes one ephemeral JSON event to live joined peers on this server
   * instance inside the room's serialized turn queue without writing storage.
   */
  const broadcast = async (
    name: string,
    event: SyncRoomEvent,
    match?: SyncBroadcastMatch
  ): Promise<void> => {
    const parsed = readRoomEventFrame(event, SYNC_MAX_EVENT_BYTES);

    if (!parsed) {
      throw new TypeError('Invalid sync room event.');
    }
    if (
      match !== undefined &&
      typeof match !== 'function' &&
      !isPlainObject(match)
    ) {
      throw new TypeError('Invalid sync broadcast matcher.');
    }

    const slot = slots.get(name);

    if (!slot || slot.peers.size === 0) return;

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        if (slot.peers.size === 0) return;

        let epoch = slot.room?.epoch ?? null;

        if (epoch === null) {
          const stored = await storage.peek(name);

          if (!stored) return;
          ({ epoch } = stored);
          refuseOtherEpochsForEpoch(epoch, slot);
        }

        for (const peer of [...slot.peers]) {
          const now = Date.now();

          if (peer.grant === null || peer.rejoining || !live(peer, now)) {
            continue;
          }
          if (peer.welcomedEpoch !== epoch) continue;
          // Fail closed under lens or projectRead: projected peers only receive room
          // events when the caller supplies an explicit predicate inspecting grant.
          if (
            (peer.lens !== null || isProjectedGrant(peer.grant, name)) &&
            typeof match !== 'function'
          ) {
            continue;
          }

          if (match !== undefined) {
            if (typeof match === 'function') {
              let allowed = false;

              try {
                const verdict: unknown = match(
                  freezeGrantForPredicate(peer.grant),
                  peer.id
                );

                if (
                  (typeof verdict === 'object' ||
                    typeof verdict === 'function') &&
                  verdict !== null &&
                  typeof (verdict as { then?: unknown }).then === 'function'
                ) {
                  void Promise.resolve(verdict).catch(reportError);
                  allowed = false;
                } else {
                  allowed = verdict === true;
                }
              } catch (error: unknown) {
                reportError(error);
                continue;
              }
              if (!allowed) continue;
              if (
                !slot.peers.has(peer) ||
                peer.grant === null ||
                peer.rejoining ||
                !live(peer, Date.now())
              ) {
                continue;
              }
            } else if (!matchesPeer(peer, match)) {
              continue;
            }
          }

          peer.sendRaw(parsed.frame);
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Publishes or clears (`presence: null`) an ephemeral non-socket presence
   * lease for a server actor inside the room's serialized turn queue without
   * writing to `SyncStorage`.
   */
  const setPresence = async (
    name: string,
    grant: SyncGrant,
    presence: SyncServerPresenceInput | null,
    options?: SyncServerPresenceOptions
  ): Promise<void> => {
    const initialNow = Date.now();
    const checkedGrant = readSyncGrant(grant, initialNow);

    if (!checkedGrant) {
      throw new TypeError('Invalid or expired sync grant.');
    }

    let leaseId = 'default';

    if (options !== undefined) {
      if (!isPlainObject(options)) {
        throw new TypeError('Invalid sync server presence options.');
      }
      if (options.leaseId !== undefined) {
        if (
          typeof options.leaseId !== 'string' ||
          !SERVER_LEASE_ID_PATTERN.test(options.leaseId)
        ) {
          throw new TypeError(
            'SyncServer.setPresence leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
          );
        }
        ({ leaseId } = options);
      }
    }

    let parsedSelection: SyncWireSelection | null = null;
    let parsedMeta: SyncPresenceMeta | undefined;
    let ttlMs = DEFAULT_SERVER_PRESENCE_TTL_MS;
    let requestedVersion: number | undefined;
    let requestedEpoch: string | undefined;

    if (presence !== null) {
      if (!isPlainObject(presence)) {
        throw new TypeError('Invalid sync server presence payload.');
      }
      if (presence.selection !== null && !isWireSelection(presence.selection)) {
        throw new TypeError('Invalid sync server presence selection.');
      }
      parsedSelection = cloneWireSelection(presence.selection);

      if (presence.meta !== undefined) {
        const checkedMeta = readPresenceMeta(presence.meta);

        if (!checkedMeta) {
          throw new TypeError('Invalid or oversized sync presence metadata.');
        }
        parsedMeta = checkedMeta;
      }

      if (presence.ttlMs !== undefined) {
        if (
          typeof presence.ttlMs !== 'number' ||
          !Number.isSafeInteger(presence.ttlMs) ||
          presence.ttlMs < MIN_SERVER_PRESENCE_TTL_MS ||
          presence.ttlMs > MAX_SERVER_PRESENCE_TTL_MS
        ) {
          throw new RangeError(
            `SyncServer.setPresence ttlMs must be an integer between ${MIN_SERVER_PRESENCE_TTL_MS} and ${MAX_SERVER_PRESENCE_TTL_MS}.`
          );
        }
        ({ ttlMs } = presence);
      }

      if (presence.version !== undefined) {
        if (
          typeof presence.version !== 'number' ||
          !Number.isSafeInteger(presence.version) ||
          presence.version < 0
        ) {
          throw new RangeError(
            'SyncServer.setPresence version must be a non-negative safe integer.'
          );
        }
        requestedVersion = presence.version;
      }

      if (presence.epoch !== undefined) {
        if (typeof presence.epoch !== 'string' || presence.epoch.length === 0) {
          throw new TypeError(
            'SyncServer.setPresence epoch must be a non-empty string.'
          );
        }
        requestedEpoch = presence.epoch;
      }
    }

    const peerId = serverPresencePeerIdOf(checkedGrant.actor, leaseId);
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      () => {
        const now = Date.now();

        if (presence === null) {
          removeServerPresenceLease(name, slot, peerId, true);

          return;
        }

        if (isGrantExpired(checkedGrant, now)) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        const expiresAt = Math.min(
          now + ttlMs,
          checkedGrant.expiresAt ?? Number.POSITIVE_INFINITY
        );

        if (expiresAt <= now) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        if (
          requestedEpoch !== undefined &&
          slot.room &&
          requestedEpoch !== slot.room.epoch
        ) {
          return;
        }

        pruneExpiredServerLeases(name, slot, now, true);

        const existing = slot.serverPresence.get(peerId);

        if (
          !existing &&
          slot.serverPresence.size >= MAX_SERVER_PRESENCE_LEASES
        ) {
          throw new RangeError(
            `SyncServer.setPresence supports at most ${MAX_SERVER_PRESENCE_LEASES} active leases per room.`
          );
        }

        const projectedSender = isProjectedGrant(checkedGrant, name);
        const effectiveSelection = projectedSender ? null : parsedSelection;
        const effectiveMeta = projectedSender ? undefined : parsedMeta;

        let effectiveVersion: number;

        if (effectiveSelection !== null) {
          const resolvedVersion = requestedVersion ?? slot.room?.head ?? null;

          if (resolvedVersion === null) {
            throw new TypeError(
              'SyncServer.setPresence requires version when selection is non-null on an unloaded room.'
            );
          }
          effectiveVersion = resolvedVersion;
        } else {
          effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
        }

        const nextPresence: SyncPresencePeerState = {
          actor: checkedGrant.actor,
          ...(effectiveMeta === undefined ? {} : { meta: effectiveMeta }),
          peer: peerId,
          selection: effectiveSelection,
          version: effectiveVersion,
        };
        const generation = (existing?.generation ?? 0) + 1;

        if (existing) clearTimeout(existing.timer);

        const nextLease: ServerPresenceLease = {
          actor: checkedGrant.actor,
          epoch: requestedEpoch ?? slot.room?.epoch ?? null,
          expiresAt,
          generation,
          peer: peerId,
          presence: nextPresence,
        };

        slot.serverPresence.set(peerId, nextLease);
        presenceLeaseHost?.put(name, toLeaseSnapshot(nextLease));
        armServerLeaseTimer(name, slot, nextLease, now);
        broadcastPresenceToAll(slot, nextPresence);
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  const server: SyncServer<TEditor> = {
    broadcast,
    connect,
    disconnect,
    getDocument,
    listPeers,
    resetEpoch,
    run,
    setPresence,
    update,
    updateGrant,
  };

  SERVER_LEASE_HOOKS.set(setPresence, {
    hydrateLeases: (name, leases) => {
      if (leases.length === 0) return;

      const slot = slotOf(name);
      const now = Date.now();

      for (const entry of leases) {
        if (
          !slot.serverPresence.has(entry.peer) &&
          slot.serverPresence.size >= MAX_SERVER_PRESENCE_LEASES
        ) {
          break;
        }
        const lease: ServerPresenceLease = {
          actor: entry.actor,
          epoch: entry.epoch,
          expiresAt: entry.expiresAt,
          generation: entry.generation,
          peer: entry.peer,
          presence: entry.presence,
        };

        slot.serverPresence.set(entry.peer, lease);
        if (entry.expiresAt > now) {
          armServerLeaseTimer(name, slot, lease, now);
        }
      }
    },
    pruneLeases: (name, now) => {
      const slot = slots.get(name);

      if (!slot || slot.serverPresence.size === 0) return Promise.resolve();

      return enqueueSlotTurn(
        name,
        slot,
        () => {
          pruneExpiredServerLeases(name, slot, now, true);
        },
        { checkUnload: true, nestedKind: 'control', touchIdle: false }
      );
    },
  });

  return server;
};

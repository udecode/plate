import {
  cloneValue,
  type Commit,
  createPortToken,
  type DocumentValue,
  type Editor,
  pathEquals,
  sameValue,
  type SessionHost,
  type Step,
} from '../core';
import type {
  SyncKeptItem,
  SyncPendingWireBinding,
  SyncPresenceMeta,
  SyncRemoteCursor,
  SyncRoomEvent,
  SyncStatus,
  SyncTokenResult,
  SyncTransport,
} from './compat-contracts';
import type {
  EgWalkerMergeOptions,
  EgWalkerMergeResult,
  SerializedEgWalkerDag,
} from './local/eg-walker';
import { composeStepLists, type SymmetricCorrectionFn } from './ot';
import {
  type E2EECipher,
  isEncryptedEnvelope,
  type WireEnvelopeV4,
} from './wire';

/** Configuration options for the Plate sync plugin and capability. */
export interface SyncPluginOptions {
  readonly actor?: string | ((editor: Editor) => string);
  readonly actorId?: string;
  readonly cipher?: E2EECipher;
  readonly correct?: SymmetricCorrectionFn;
  readonly delegatedActors?: ReadonlyArray<
    string | Readonly<{ readonly prefix: string }>
  >;
  readonly dualBucket?: boolean;
  readonly initial?: unknown;
  readonly initialState?: PersistedClientSyncState;
  readonly locks?: unknown;
  readonly maxBufferedEnvelopes?: number;
  readonly maxLogSize?: number;
  readonly readOnly?: boolean;
  readonly room?: string;
  readonly storage?: unknown;
  readonly token?: string | (() => SyncTokenResult | Promise<SyncTokenResult>);
  readonly transport?: SyncTransport;
}

/** Serializable client sync state persisted across offline reloads. */
export interface PersistedClientSyncState {
  readonly actorId: string;
  readonly clientSeq: number;
  readonly committedLog: readonly WireEnvelopeV4[];
  readonly pendingOutbound: readonly WireEnvelopeV4[];
  readonly pendingWireBindings?: readonly SyncPendingWireBinding[];
  readonly revision: number;
  readonly selectiveUndoKeys?: readonly string[];
  readonly undoneKeys?: readonly string[];
}

export interface BufferedServerEnvelope {
  readonly decodedSteps?: readonly Step[];
  readonly envelope: WireEnvelopeV4;
  readonly kind: 'ack' | 'remote';
}

/** Mutable runtime session state held by the sync capability. */
export interface SyncState {
  readonly actorId: string;
  readonly bufferedEnvelopes: Map<number, BufferedServerEnvelope>;
  clientSeq: number;
  readonly committedLog: WireEnvelopeV4[];
  nextUpdate: WireEnvelopeV4 | null;
  openUpdate: WireEnvelopeV4 | null;
  readonly pendingOutbound: WireEnvelopeV4[];
  readonly readOnly: boolean;
  revision: number;
  readonly seenKeys: Set<string>;
}

/** Internal controller API exposed by the sync capability slot. */
export interface SyncControllerApi {
  readonly acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => void;
  readonly applyRemoteEnvelope: (
    envelope: WireEnvelopeV4,
    cipher?: E2EECipher
  ) => Commit | null;
  readonly flushOutbound: () => readonly WireEnvelopeV4[];
  readonly getActorId: () => string;
  readonly getCommittedLog: () => readonly WireEnvelopeV4[];
  readonly getDualBucketState: () => Readonly<{
    readonly nextUpdate: WireEnvelopeV4 | null;
    readonly openUpdate: WireEnvelopeV4 | null;
    readonly queuedUpdates?: readonly WireEnvelopeV4[];
  }>;
  readonly getKeptEntry: (id: string) => Readonly<{
    readonly item: SyncKeptItem;
    readonly steps?: readonly Step[];
  }> | null;
  readonly getPendingOutbound: () => readonly WireEnvelopeV4[];
  readonly getPersistedState: () => PersistedClientSyncState;
  readonly getRevision: () => number;
  readonly isReadOnly: () => boolean;
  readonly kept: () => readonly SyncKeptItem[];
  readonly mergeOfflineBranch: (
    remoteDag: SerializedEgWalkerDag,
    mergeOptions?: EgWalkerMergeOptions
  ) => Promise<EgWalkerMergeResult>;
  readonly pushKept: (item: SyncKeptItem, steps?: readonly Step[]) => boolean;
  readonly receiveRemote: (
    envelope: WireEnvelopeV4,
    cipher?: E2EECipher
  ) => Commit | null;
  readonly rejectPendingEnvelope: (
    actorId: string,
    clientSeq: number
  ) => Readonly<{
    readonly rejected: boolean;
    readonly steps: readonly Step[];
  }>;
  readonly remoteCursor: (peer: string) => SyncRemoteCursor | null;
  readonly remoteCursors: () => readonly SyncRemoteCursor[];
  readonly resolveKept: (id: string) => boolean;
  readonly selectiveUndoForActor: (actorId: string) => boolean;
  readonly sendableUpdate: () => WireEnvelopeV4 | null;
  readonly setOnline: (online: boolean) => void;
  readonly setPresenceMeta: (meta: SyncPresenceMeta | null) => void;
  readonly status: () => SyncStatus;
  readonly subscribeEvent: (
    listener: (event: SyncRoomEvent) => void
  ) => () => void;
  readonly subscribeKept: (listener: () => void) => () => void;
  readonly subscribeRemoteCursors: (listener: () => void) => () => void;
  readonly subscribeStatus: (listener: () => void) => () => void;
  readonly whenSynced: () => Promise<void>;
}

export interface BinarySyncStorageLike {
  readonly load: (key: readonly string[]) => Promise<Uint8Array | null>;
  readonly remove?: (key: readonly string[]) => Promise<void>;
  readonly save: (key: readonly string[], data: Uint8Array) => Promise<void>;
}

interface KeptEntry {
  readonly item: SyncKeptItem;
  readonly steps?: readonly Step[];
}

interface SyncedWaiter {
  readonly reject: (err: Error) => void;
  readonly resolve: () => void;
}

export interface SyncRuntimeContext {
  activeRemoteApply: { readonly applySyncState: () => void } | null;
  api: SyncControllerApi;
  awaitingHeadKey: string | null;
  cachedKept: readonly SyncKeptItem[];
  destroyed: boolean;
  drainScheduled: boolean;
  readonly dualBucketEnabled: boolean;
  readonly eventListeners: Set<(event: SyncRoomEvent) => void>;
  readonly explicitActorId: string | undefined;
  readonly frozenRestoredKeys: Set<string>;
  readonly host: SessionHost;
  inFlightKey: string | null;
  inFlightSends: number;
  readonly isLocalActorId: (candidate: string) => boolean;
  readonly keptEntries: KeptEntry[];
  readonly keptListeners: Set<() => void>;
  localPresenceMeta: SyncPresenceMeta | null;
  readonly localStorage: BinarySyncStorageLike | null;
  readonly localStorageKey: readonly string[];
  lockedNextKey: string | null;
  manualOffline: boolean;
  readonly maxBuffered: number;
  readonly maxLogSize: number;
  needsPresenceSync: boolean;
  openReady: boolean;
  readonly options: SyncPluginOptions;
  readonly pendingWireSeqByKey: Map<string, number>;
  readonly remoteCursorListeners: Set<() => void>;
  readonly remoteCursorsMap: Map<string, SyncRemoteCursor>;
  readonly retryCounts: Map<string, number>;
  retryTimer: ReturnType<typeof setTimeout> | null;
  scheduleOutboundDrain: () => void;
  readonly selectiveUndoKeys: Set<string>;
  readonly sessionWireSeqOffset: number;
  stagedIsSelectiveUndo: boolean;
  stagedOutbound: WireEnvelopeV4 | null;
  startTransport: () => void;
  readonly state: SyncState;
  readonly statusListeners: Set<() => void>;
  storageReady: boolean;
  readonly syncedWaiters: SyncedWaiter[];
  syncStatus: SyncStatus;
  readonly textDecoder: TextDecoder;
  readonly textEncoder: TextEncoder;
  transportReady: boolean;
  transportStarted: boolean;
  readonly undoneKeys: Set<string>;
  unsubTransportEnv: (() => void) | null;
  unsubTransportEvent: (() => void) | null;
  unsubTransportPresence: (() => void) | null;
  unsubTransportSnapshot: (() => void) | null;
  unsubTransportStatus: (() => void) | null;
}

/** Unique symbol identifying the sync capability on an editor. */
export const SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.sync');
/** Internal editor port token exposing the sync controller API. */
export const SYNC_INTERNAL_PORT =
  createPortToken<SyncControllerApi>('SyncInternalPort');

export const DEFAULT_SYNC_OPTIONS: SyncPluginOptions = {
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
};

let nextDefaultActorCounter = 0;
export const DEFAULT_CLIENT_MAX_LOG_SIZE = 5000;
export const DEFAULT_MAX_BUFFERED = 1024;
export const EMPTY_KEPT_ITEMS: readonly SyncKeptItem[] = Object.freeze([]);

export function allocateDefaultActorId(): string {
  nextDefaultActorCounter += 1;
  const cryptoObj = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  const suffix =
    typeof cryptoObj?.randomUUID === 'function'
      ? cryptoObj.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `session-${nextDefaultActorCounter}-${suffix}`;
}

export function allocateSessionWireSeqOffset(): number {
  if (
    globalThis.crypto !== undefined &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return (buf[0] % 900_000_000) + 1_000_000;
  }
  return Math.floor(Math.random() * 900_000_000) + 1_000_000;
}

export function envelopeKey(actorId: string, clientSeq: number): string {
  return `${actorId}:${clientSeq}`;
}

export function assertValidRevision(rev: unknown, label: string): number {
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
    throw new Error(`Invalid ${label} revision "${String(rev)}"`);
  }
  return rev;
}

export function stripNoOpSteps(steps: readonly Step[]): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    if (s.kind === 'setSelection') continue;
    if (
      s.kind === 'spliceText' &&
      s.insert.length === 0 &&
      s.removed.length === 0
    ) {
      continue;
    }
    if (
      s.kind === 'spliceChildren' &&
      s.insert.length === 0 &&
      s.removed.length === 0
    ) {
      continue;
    }
    if (
      s.kind === 'moveNode' &&
      s.fromRoot === s.toRoot &&
      pathEquals(s.from, s.to)
    ) {
      continue;
    }
    out.push(s);
  }
  return out;
}

export function buildHydrateSteps(
  curDoc: DocumentValue,
  targetDoc: DocumentValue
): Step[] {
  const steps: Step[] = [];
  if (!sameValue(curDoc.children, targetDoc.children)) {
    steps.push({
      index: 0,
      insert: cloneValue(targetDoc.children),
      kind: 'spliceChildren',
      path: [],
      removed: cloneValue(curDoc.children),
    });
  }

  const curRoots = curDoc.roots ?? {};
  const nextRoots = targetDoc.roots ?? {};
  const allRootNames = new Set([
    ...Object.keys(curRoots),
    ...Object.keys(nextRoots),
  ]);
  for (const rootName of allRootNames) {
    const prevRoot = Object.hasOwn(curRoots, rootName)
      ? curRoots[rootName]
      : undefined;
    const nextRoot = Object.hasOwn(nextRoots, rootName)
      ? nextRoots[rootName]
      : undefined;
    if (prevRoot === undefined && nextRoot !== undefined) {
      steps.push({
        kind: 'rootOp',
        next: cloneValue(nextRoot),
        op: 'create',
        root: rootName,
      });
    } else if (prevRoot !== undefined && nextRoot === undefined) {
      steps.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue(prevRoot),
        root: rootName,
      });
    } else if (
      prevRoot !== undefined &&
      nextRoot !== undefined &&
      !sameValue(prevRoot, nextRoot)
    ) {
      steps.push({
        index: 0,
        insert: cloneValue(nextRoot),
        kind: 'spliceChildren',
        path: [],
        removed: cloneValue(prevRoot),
        root: rootName,
      });
    }
  }

  const curRecords = curDoc.records ?? {};
  const nextRecords = targetDoc.records ?? {};
  const allCollections = new Set([
    ...Object.keys(curRecords),
    ...Object.keys(nextRecords),
  ]);
  for (const collection of allCollections) {
    const prevCol = curRecords[collection] ?? {};
    const nextCol = nextRecords[collection] ?? {};
    const allIds = new Set([...Object.keys(prevCol), ...Object.keys(nextCol)]);
    for (const id of allIds) {
      const prevVal = Object.hasOwn(prevCol, id) ? prevCol[id] : undefined;
      const nextVal = Object.hasOwn(nextCol, id) ? nextCol[id] : undefined;
      if (!sameValue(prevVal, nextVal)) {
        steps.push({
          collection,
          id,
          kind: 'recordOp',
          next: nextVal !== undefined ? cloneValue(nextVal) : undefined,
          prev: prevVal !== undefined ? cloneValue(prevVal) : undefined,
        });
      }
    }
  }

  const curMeta = curDoc.meta ?? {};
  const nextMeta = targetDoc.meta ?? {};
  if (!sameValue(curMeta, nextMeta)) {
    steps.push({
      kind: 'setMeta',
      next: cloneValue(nextMeta),
      prev: cloneValue(curMeta),
    });
  }

  return steps;
}

export function asBinaryStorage(raw: unknown): BinarySyncStorageLike | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.load === 'function' &&
    typeof candidate.save === 'function'
  ) {
    return candidate as unknown as BinarySyncStorageLike;
  }
  return null;
}

export function matchesDelegatedActorList(
  delegated: SyncPluginOptions['delegatedActors'],
  actorId: string
): boolean {
  if (!Array.isArray(delegated) || actorId.length === 0) return false;
  for (const entry of delegated) {
    if (typeof entry === 'string') {
      if (entry === actorId) return true;
      continue;
    }
    if (
      entry &&
      typeof entry === 'object' &&
      typeof entry.prefix === 'string' &&
      entry.prefix.length > 0 &&
      actorId.startsWith(entry.prefix) &&
      actorId.length > entry.prefix.length
    ) {
      return true;
    }
  }
  return false;
}

export function resolveEffectiveActorAccess(
  ctx: SyncRuntimeContext,
  targetActor?: string
): SyncStatus['access'] | undefined {
  const baseAccess = ctx.syncStatus.access;
  if (!baseAccess) return undefined;
  const principal = ctx.syncStatus.actor ?? ctx.state.actorId;
  if (!targetActor || targetActor === principal) {
    return baseAccess;
  }
  if (baseAccess === 'read' || baseAccess === 'none') return baseAccess;
  const list = ctx.syncStatus.delegatedActors;
  if (!Array.isArray(list) || list.length === 0) return undefined;
  let matchedPrefixLen = -1;
  let matchedPrefixAccess: 'edit' | 'suggest' | null = null;
  for (const entry of list) {
    if (typeof entry === 'string') {
      if (entry === targetActor) return 'suggest';
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as {
      readonly access?: string;
      readonly actor?: string;
      readonly actorId?: string;
      readonly prefix?: string;
    };
    const exact =
      typeof rec.actor === 'string'
        ? rec.actor
        : typeof rec.actorId === 'string'
          ? rec.actorId
          : null;
    if (exact !== null) {
      if (exact === targetActor) {
        return rec.access === 'edit' && baseAccess === 'edit'
          ? 'edit'
          : 'suggest';
      }
      continue;
    }
    if (
      typeof rec.prefix === 'string' &&
      rec.prefix.length >= 2 &&
      targetActor.startsWith(rec.prefix) &&
      targetActor.length > rec.prefix.length &&
      rec.prefix.length > matchedPrefixLen
    ) {
      matchedPrefixLen = rec.prefix.length;
      matchedPrefixAccess =
        rec.access === 'edit' && baseAccess === 'edit' ? 'edit' : 'suggest';
    }
  }
  return matchedPrefixAccess ?? undefined;
}

export function isReadOnlyAccess(ctx: SyncRuntimeContext): boolean {
  return (
    ctx.state.readOnly ||
    ctx.syncStatus.access === 'read' ||
    ctx.syncStatus.access === 'none'
  );
}

function composeOpenBucket(
  tail: readonly WireEnvelopeV4[]
): WireEnvelopeV4 | null {
  if (tail.length === 0) return null;
  if (tail.length === 1) return tail[0];
  const first = tail[0];
  const allPlainSameActor = tail.every(
    (env) => !isEncryptedEnvelope(env) && env.actorId === first.actorId
  );
  if (!allPlainSameActor) {
    return first;
  }
  let steps: Step[] = [];
  for (const env of tail) {
    steps = composeStepLists(steps, env.steps);
  }
  return {
    ...first,
    steps,
    timestamp: tail.at(-1)?.timestamp ?? first.timestamp,
  };
}

export function syncDualBucketView(ctx: SyncRuntimeContext): void {
  const head = ctx.state.pendingOutbound[0] ?? null;
  if (!head) {
    ctx.state.nextUpdate = null;
    ctx.state.openUpdate = null;
    ctx.lockedNextKey = null;
    return;
  }
  const headKey = envelopeKey(head.actorId, head.clientSeq);
  const headLocked =
    headKey === ctx.lockedNextKey ||
    headKey === ctx.inFlightKey ||
    headKey === ctx.awaitingHeadKey;
  if (headLocked) {
    ctx.state.nextUpdate = head;
    ctx.state.openUpdate = composeOpenBucket(
      ctx.state.pendingOutbound.slice(1)
    );
  } else {
    ctx.state.nextUpdate = null;
    ctx.state.openUpdate = composeOpenBucket(ctx.state.pendingOutbound);
  }
}

function getOrAssignWireSeq(
  ctx: SyncRuntimeContext,
  actor: string,
  seq: number
): number {
  const k = envelopeKey(actor, seq);
  const existing = ctx.pendingWireSeqByKey.get(k);
  if (existing !== undefined) return existing;
  const assigned = ctx.sessionWireSeqOffset + seq;
  ctx.pendingWireSeqByKey.set(k, assigned);
  return assigned;
}

export function collectPendingWireBindings(
  ctx: SyncRuntimeContext
): SyncPendingWireBinding[] {
  return ctx.state.pendingOutbound.map((env) => ({
    actorId: env.actorId,
    clientSeq: env.clientSeq,
    wireClientSeq: getOrAssignWireSeq(ctx, env.actorId, env.clientSeq),
  }));
}

export function normalizeCommittedLogEntry(
  entry: WireEnvelopeV4
): WireEnvelopeV4 {
  return isEncryptedEnvelope(entry)
    ? {
        actorId: entry.actorId,
        baseRevision: entry.baseRevision,
        clientSeq: entry.clientSeq,
        encryptedPayload: entry.encryptedPayload,
        ...(entry.entryMeta !== undefined
          ? { entryMeta: cloneValue(entry.entryMeta) }
          : {}),
        ...(entry.revision !== undefined ? { revision: entry.revision } : {}),
        steps: [],
        timestamp: entry.timestamp,
        version: 4,
      }
    : cloneValue(entry);
}

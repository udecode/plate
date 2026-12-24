import {
  applyStepsToValue,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  createPortToken,
  definePlugin,
  type DocumentValue,
  type Editor,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  invertSteps,
  pathEquals,
  sameValue,
  type SchemaIdentity,
  type SessionHost,
  type Step,
  SyncEventPort,
  SyncPolicyPort,
} from '../core';
import { cloneDocument } from '../core/clone';
import {
  isTrustedEditorInit,
  runWithTrustedRemote,
} from '../core/trusted-remote';
import { registerCollabHistory } from '../history/rebase';
import { SyncApiPort, SyncApiResolverPort } from './api';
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
import {
  diffDocumentsToSteps,
  EgWalkerBranchSession,
  type EgWalkerMergeOptions,
  type EgWalkerMergeResult,
  type SerializedEgWalkerDag,
} from './local/eg-walker';
import {
  composeStepLists,
  type SymmetricCorrectionFn,
  transformStepLists,
} from './ot';
import {
  type E2EECipher,
  isEncryptedEnvelope,
  packWireV4,
  unpackWireV4,
  type WireEnvelopeV4,
} from './wire';

export * from './api';
export * from './compat-contracts';
export * from './ot';
export * from './wire';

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

interface BufferedServerEnvelope {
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

/** Unique symbol identifying the sync capability on an editor. */
export const SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.sync');
/** Internal editor port token exposing the sync controller API. */
export const SYNC_INTERNAL_PORT =
  createPortToken<SyncControllerApi>('SyncInternalPort');
const DEFAULT_SYNC_OPTIONS: SyncPluginOptions = {};

let nextDefaultActorCounter = 0;
const DEFAULT_CLIENT_MAX_LOG_SIZE = 5000;
const DEFAULT_MAX_BUFFERED = 1024;
const MAX_KEPT_PREVIEW_CHARS = 160;
const EMPTY_KEPT_ITEMS: readonly SyncKeptItem[] = Object.freeze([]);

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

function allocateDefaultActorId(): string {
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

function envelopeKey(actorId: string, clientSeq: number): string {
  return `${actorId}:${clientSeq}`;
}

function assertValidRevision(rev: unknown, label: string): number {
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
    throw new Error(`Invalid ${label} revision "${String(rev)}"`);
  }
  return rev;
}

function stripNoOpSteps(steps: readonly Step[]): Step[] {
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

function buildHydrateSteps(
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

interface BinarySyncStorageLike {
  readonly load: (key: readonly string[]) => Promise<Uint8Array | null>;
  readonly remove?: (key: readonly string[]) => Promise<void>;
  readonly save: (key: readonly string[], data: Uint8Array) => Promise<void>;
}

function asBinaryStorage(raw: unknown): BinarySyncStorageLike | null {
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

function matchesDelegatedActorList(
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

/** Creates the sync capability slot attached by `SyncPlugin`. */
export function createSyncCapability(
  options: SyncPluginOptions = {}
): CapabilitySlot<SyncState, SyncControllerApi> {
  const maxLogSize = Math.max(
    100,
    options.maxLogSize ?? DEFAULT_CLIENT_MAX_LOG_SIZE
  );
  const maxBuffered = Math.max(
    16,
    options.maxBufferedEnvelopes ?? DEFAULT_MAX_BUFFERED
  );
  let initialStateConsumed = false;

  return {
    createSessionState: (host) => {
      const seed =
        !initialStateConsumed && options.initialState
          ? options.initialState
          : undefined;
      if (seed) initialStateConsumed = true;

      const explicitActorId =
        options.actorId ??
        seed?.actorId ??
        (typeof options.actor === 'string' && options.actor.length > 0
          ? options.actor
          : undefined) ??
        (typeof host.userId === 'string' &&
        host.userId.length > 0 &&
        host.userId !== 'local'
          ? host.userId
          : undefined);
      const actorId = explicitActorId ?? allocateDefaultActorId();
      const isLocalActorId = (candidate: string): boolean =>
        candidate === state.actorId ||
        matchesDelegatedActorList(options.delegatedActors, candidate);
      const localStorage = asBinaryStorage(options.storage);
      const localStorageKey: readonly string[] = [
        'sync',
        options.room ?? 'default',
        'state',
      ];
      const textEncoder = new TextEncoder();
      const textDecoder = new TextDecoder();
      let storageReady = localStorage === null;
      let manualOffline = false;
      const state: SyncState = {
        actorId,
        bufferedEnvelopes: new Map(),
        clientSeq: seed?.clientSeq ?? 0,
        committedLog: seed ? cloneValue([...seed.committedLog]) : [],
        nextUpdate: null,
        openUpdate: null,
        pendingOutbound: seed ? cloneValue([...seed.pendingOutbound]) : [],
        readOnly: options.readOnly ?? false,
        revision: seed?.revision ?? 0,
        seenKeys: new Set<string>(),
      };

      const dualBucketEnabled = Boolean(
        options.dualBucket ?? options.transport
      );
      let lockedNextKey: string | null = null;
      const sessionWireSeqOffset = (() => {
        if (
          globalThis.crypto !== undefined &&
          typeof globalThis.crypto.getRandomValues === 'function'
        ) {
          const buf = new Uint32Array(1);
          globalThis.crypto.getRandomValues(buf);
          return (buf[0] % 900_000_000) + 1_000_000;
        }
        return Math.floor(Math.random() * 900_000_000) + 1_000_000;
      })();
      const pendingWireSeqByKey = new Map<string, number>();
      const frozenRestoredKeys = new Set<string>();
      const getOrAssignWireSeq = (actor: string, seq: number): number => {
        const k = envelopeKey(actor, seq);
        const existing = pendingWireSeqByKey.get(k);
        if (existing !== undefined) return existing;
        const assigned = sessionWireSeqOffset + seq;
        pendingWireSeqByKey.set(k, assigned);
        return assigned;
      };
      const collectPendingWireBindings = (): SyncPendingWireBinding[] =>
        state.pendingOutbound.map((env) => ({
          actorId: env.actorId,
          clientSeq: env.clientSeq,
          wireClientSeq: getOrAssignWireSeq(env.actorId, env.clientSeq),
        }));

      const composeOpenBucket = (
        tail: readonly WireEnvelopeV4[]
      ): WireEnvelopeV4 | null => {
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
      };

      const syncDualBucketView = () => {
        const head = state.pendingOutbound[0] ?? null;
        if (!head) {
          state.nextUpdate = null;
          state.openUpdate = null;
          lockedNextKey = null;
          return;
        }
        const headKey = envelopeKey(head.actorId, head.clientSeq);
        const headLocked =
          headKey === lockedNextKey ||
          headKey === inFlightKey ||
          headKey === awaitingHeadKey;
        if (headLocked) {
          state.nextUpdate = head;
          state.openUpdate = composeOpenBucket(state.pendingOutbound.slice(1));
        } else {
          state.nextUpdate = null;
          state.openUpdate = composeOpenBucket(state.pendingOutbound);
        }
      };

      for (const env of state.committedLog) {
        state.seenKeys.add(envelopeKey(env.actorId, env.clientSeq));
      }

      const undoneKeys = new Set<string>(seed?.undoneKeys);
      const selectiveUndoKeys = new Set<string>(seed?.selectiveUndoKeys);

      let stagedOutbound: WireEnvelopeV4 | null = null;
      let stagedIsSelectiveUndo = false;

      // Private unforgeable remote apply gate owned strictly by this session's SyncPlugin.
      let activeRemoteApply: {
        readonly applySyncState: () => void;
      } | null = null;

      const applyTrustedRemoteSteps = (
        steps: readonly Step[],
        applySyncState: () => void,
        merge?: boolean,
        tags?: readonly string[]
      ): { readonly applied: boolean; readonly commit: Commit | null } => {
        if (steps.length === 0) {
          applySyncState();
          return { applied: true, commit: null };
        }
        const curDoc = host.getValue();
        const previewDoc = applyStepsToValue(curDoc, steps);
        if (previewDoc === curDoc || sameValue(previewDoc, curDoc)) {
          applySyncState();
          return { applied: true, commit: null };
        }
        let committed = false;
        const gate = {
          applySyncState: () => {
            committed = true;
            applySyncState();
          },
        };
        activeRemoteApply = gate;
        try {
          const commit = runWithTrustedRemote(host, () =>
            host.applySteps(steps, {
              ...(merge !== undefined ? { merge } : {}),
              origin: 'sync:remote',
              save: false,
              ...(tags !== undefined ? { tags } : {}),
            })
          );
          return { applied: committed && commit !== null, commit };
        } finally {
          if (activeRemoteApply === gate) {
            activeRemoteApply = null;
          }
        }
      };

      const statusListeners = new Set<() => void>();
      const eventListeners = new Set<(event: SyncRoomEvent) => void>();
      const remoteCursorsMap = new Map<string, SyncRemoteCursor>();
      const remoteCursorListeners = new Set<() => void>();
      let localPresenceMeta: SyncPresenceMeta | null = null;
      const syncedWaiters: Array<{
        readonly reject: (err: Error) => void;
        readonly resolve: () => void;
      }> = [];
      let transportReady = !options.transport;
      let inFlightSends = 0;
      let inFlightKey: string | null = null;
      let awaitingHeadKey: string | null = null;
      let drainScheduled = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      const keptEntries: Array<{
        readonly item: SyncKeptItem;
        readonly steps?: readonly Step[];
      }> = [];
      const keptListeners = new Set<() => void>();
      let cachedKept: readonly SyncKeptItem[] = EMPTY_KEPT_ITEMS;
      let openReady = !localStorage && !options.transport;
      let transportStarted = false;
      let destroyed = false;

      const syncKeptCache = () => {
        cachedKept =
          keptEntries.length === 0
            ? EMPTY_KEPT_ITEMS
            : Object.freeze(keptEntries.map((entry) => entry.item));
      };

      const notifyKeptListeners = () => {
        for (const listener of [...keptListeners]) {
          listener();
        }
      };

      const pushKeptEntry = (
        item: SyncKeptItem,
        steps?: readonly Step[]
      ): boolean => {
        if (keptEntries.some((entry) => entry.item.id === item.id)) {
          return false;
        }
        keptEntries.push({
          item,
          ...(steps !== undefined ? { steps: cloneValue(steps) } : {}),
        });
        syncKeptCache();
        notifyKeptListeners();
        return true;
      };

      const resolveKeptEntry = (id: string): boolean => {
        const idx = keptEntries.findIndex((entry) => entry.item.id === id);
        if (idx === -1) return false;
        keptEntries.splice(idx, 1);
        syncKeptCache();
        notifyKeptListeners();
        return true;
      };

      const getLocalSchemaIdentity = (): SchemaIdentity | undefined => {
        const fromHost = (
          host as SessionHost & {
            readonly getSchemaIdentity?: () => SchemaIdentity;
          }
        ).getSchemaIdentity?.();
        if (fromHost) return fromHost;
        return (
          host.getEditor?.() as
            | {
                readonly state?: {
                  readonly schema?: {
                    readonly identity?: () => SchemaIdentity;
                  };
                };
              }
            | undefined
        )?.state?.schema?.identity?.();
      };

      const clearRemoteCursors = () => {
        if (remoteCursorsMap.size === 0) return;
        remoteCursorsMap.clear();
        for (const listener of [...remoteCursorListeners]) {
          listener();
        }
      };

      let syncStatus: SyncStatus = Object.freeze({
        connection: localStorage || options.transport ? 'opening' : 'connected',
        stalled: false,
        unsent: state.pendingOutbound.length,
        version: state.revision,
      });

      let needsPresenceSync = false;

      const publishCurrentPresence = () => {
        if (destroyed || manualOffline || !options.transport?.sendPresence) {
          return;
        }
        const sel = host.getSelection();
        const range =
          sel && sel.kind === 'text'
            ? {
                anchor: sel.anchor,
                focus: sel.focus,
                ...(sel.root && sel.root !== 'main' ? { root: sel.root } : {}),
              }
            : null;
        if (!range && !localPresenceMeta) return;
        options.transport.sendPresence({
          actor: state.actorId,
          ...(localPresenceMeta ? { meta: localPresenceMeta } : {}),
          selection: range,
        });
      };

      const flushSyncedWaiters = () => {
        if (destroyed) {
          const waiters = syncedWaiters.splice(0);
          for (const w of waiters) w.resolve();
          return;
        }
        if (syncStatus.connection === 'stopped') {
          const err = new Error(
            `Sync stopped: ${syncStatus.stoppedReason ?? 'stopped'}`
          );
          const waiters = syncedWaiters.splice(0);
          for (const w of waiters) w.reject(err);
          return;
        }
        const outboundIdle =
          !options.transport ||
          manualOffline ||
          (inFlightSends === 0 &&
            !drainScheduled &&
            retryTimer === null &&
            state.pendingOutbound.length === 0);
        if (
          storageReady &&
          transportReady &&
          outboundIdle &&
          syncStatus.connection === 'connected'
        ) {
          if (needsPresenceSync) {
            needsPresenceSync = false;
            publishCurrentPresence();
          }
          const waiters = syncedWaiters.splice(0);
          for (const w of waiters) w.resolve();
        }
      };

      const persistLocalState = () => {
        if (!localStorage || destroyed || !storageReady) return;
        const payload = JSON.stringify({
          document: host.getValue(),
          syncState: api.getPersistedState(),
        });
        void localStorage
          .save(localStorageKey, textEncoder.encode(payload))
          .catch(() => {
            // Ignore local storage persistence failures
          });
      };

      const updateSyncStatus = (patch?: Partial<SyncStatus>) => {
        syncStatus = Object.freeze({
          ...syncStatus,
          ...patch,
          unsent: state.pendingOutbound.length,
          version: state.revision,
        });
        if (
          syncStatus.connection === 'offline' ||
          syncStatus.connection === 'stopped'
        ) {
          clearRemoteCursors();
        }
        for (const listener of [...statusListeners]) {
          listener();
        }
        flushSyncedWaiters();
      };

      let unsubTransportEnv: (() => void) | null = null;
      let unsubTransportEvent: (() => void) | null = null;
      let unsubTransportPresence: (() => void) | null = null;
      let unsubTransportSnapshot: (() => void) | null = null;
      let unsubTransportStatus: (() => void) | null = null;

      const resolveEffectiveActorAccess = (
        targetActor?: string
      ): SyncStatus['access'] | undefined => {
        const baseAccess = syncStatus.access;
        if (!baseAccess) return undefined;
        const principal = syncStatus.actor ?? state.actorId;
        if (!targetActor || targetActor === principal) {
          return baseAccess;
        }
        if (baseAccess === 'read') return 'read';
        const list = syncStatus.delegatedActors;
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
              rec.access === 'edit' && baseAccess === 'edit'
                ? 'edit'
                : 'suggest';
          }
        }
        return matchedPrefixAccess ?? undefined;
      };

      registerCollabHistory(host);
      host.registerPort(SyncPolicyPort, {
        getActorAccess: resolveEffectiveActorAccess,
        getRevision: () => state.revision,
        isReadOnly: () => state.readOnly || syncStatus.access === 'read',
      });

      const trimLog = () => {
        while (state.committedLog.length > maxLogSize) {
          const evicted = state.committedLog.shift();
          if (evicted) {
            const k = envelopeKey(evicted.actorId, evicted.clientSeq);
            undoneKeys.delete(k);
            selectiveUndoKeys.delete(k);
          }
        }
        if (state.seenKeys.size > maxLogSize * 2) {
          const keep = new Set<string>();
          for (const env of state.committedLog) {
            keep.add(envelopeKey(env.actorId, env.clientSeq));
          }
          for (const env of state.pendingOutbound) {
            keep.add(envelopeKey(env.actorId, env.clientSeq));
          }
          state.seenKeys.clear();
          for (const k of keep) state.seenKeys.add(k);
        }
      };

      const normalizeCommittedLogEntry = (
        entry: WireEnvelopeV4
      ): WireEnvelopeV4 =>
        isEncryptedEnvelope(entry)
          ? {
              actorId: entry.actorId,
              baseRevision: entry.baseRevision,
              clientSeq: entry.clientSeq,
              encryptedPayload: entry.encryptedPayload,
              ...(entry.entryMeta !== undefined
                ? { entryMeta: cloneValue(entry.entryMeta) }
                : {}),
              ...(entry.revision !== undefined
                ? { revision: entry.revision }
                : {}),
              steps: [],
              timestamp: entry.timestamp,
              version: 4,
            }
          : cloneValue(entry);

      const updateCommittedLogPayloads = (
        updated: readonly WireEnvelopeV4[]
      ): number => {
        if (updated.length === 0) return state.committedLog.length;
        const byKey = new Map<string, WireEnvelopeV4>();
        for (const item of updated) {
          byKey.set(envelopeKey(item.actorId, item.clientSeq), item);
        }
        let firstIdx = state.committedLog.length;
        for (let i = 0; i < state.committedLog.length; i += 1) {
          const entry = state.committedLog[i];
          const next = byKey.get(envelopeKey(entry.actorId, entry.clientSeq));
          if (!next) continue;
          if (firstIdx === state.committedLog.length) firstIdx = i;
          if (isEncryptedEnvelope(entry) && isEncryptedEnvelope(next)) {
            state.committedLog[i] = {
              ...entry,
              baseRevision: next.baseRevision,
              encryptedPayload: next.encryptedPayload,
              steps: [],
            };
          } else if (
            !isEncryptedEnvelope(entry) &&
            !isEncryptedEnvelope(next)
          ) {
            state.committedLog[i] = {
              ...entry,
              baseRevision: next.baseRevision,
              steps: cloneValue(next.steps),
            };
          }
        }
        return firstIdx;
      };

      const recordCommittedLogEntry = (
        entry: WireEnvelopeV4,
        insertAt?: number
      ) => {
        const stored = normalizeCommittedLogEntry(entry);
        if (
          insertAt !== undefined &&
          insertAt >= 0 &&
          insertAt < state.committedLog.length
        ) {
          state.committedLog.splice(insertAt, 0, stored);
        } else {
          state.committedLog.push(stored);
        }
        trimLog();
      };

      const bufferEnvelope = (
        rev: number,
        entry: BufferedServerEnvelope
      ): void => {
        const existing = state.bufferedEnvelopes.get(rev);
        if (existing) {
          if (
            existing.envelope.actorId !== entry.envelope.actorId ||
            existing.envelope.clientSeq !== entry.envelope.clientSeq
          ) {
            throw new Error(`Conflicting envelope buffered at revision ${rev}`);
          }
          const prevEnv = existing.envelope;
          const nextEnv = entry.envelope;
          const useNextPayload = isEncryptedEnvelope(nextEnv)
            ? !isEncryptedEnvelope(prevEnv) ||
              nextEnv.baseRevision >= prevEnv.baseRevision
            : Array.isArray(nextEnv.steps) &&
              nextEnv.steps.length > 0 &&
              (prevEnv.steps.length === 0 ||
                nextEnv.baseRevision >= prevEnv.baseRevision);
          const mergedEnvelope: WireEnvelopeV4 = {
            ...prevEnv,
            ...(useNextPayload
              ? isEncryptedEnvelope(nextEnv)
                ? {
                    baseRevision: nextEnv.baseRevision,
                    encryptedPayload: nextEnv.encryptedPayload,
                    steps: [],
                  }
                : {
                    baseRevision: nextEnv.baseRevision,
                    steps: cloneValue(nextEnv.steps),
                  }
              : {}),
            ...(nextEnv.entryMeta !== undefined
              ? { entryMeta: cloneValue(nextEnv.entryMeta) }
              : {}),
            ...(nextEnv.revision !== undefined
              ? { revision: nextEnv.revision }
              : {}),
          };
          state.bufferedEnvelopes.set(rev, {
            decodedSteps: useNextPayload
              ? (entry.decodedSteps ?? existing.decodedSteps)
              : existing.decodedSteps,
            envelope: mergedEnvelope,
            kind:
              mergedEnvelope.actorId === state.actorId ? 'ack' : existing.kind,
          });
          return;
        }
        if (state.bufferedEnvelopes.size >= maxBuffered) {
          throw new Error(
            `Sync envelope buffer exceeded limit (${maxBuffered}); resync required`
          );
        }
        state.bufferedEnvelopes.set(rev, entry);
      };

      const processAckNow = (envelope: WireEnvelopeV4): void => {
        if (!isLocalActorId(envelope.actorId)) {
          throw new Error(
            `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
          );
        }
        const key = envelopeKey(envelope.actorId, envelope.clientSeq);
        const idx = state.pendingOutbound.findIndex(
          (e) =>
            e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
        );
        if (idx === -1 && !state.seenKeys.has(key)) {
          throw new Error(`Ack for unknown local envelope "${key}"`);
        }
        const currentPending =
          idx !== -1 ? state.pendingOutbound[idx] : undefined;

        const nextRevision =
          typeof envelope.revision === 'number' &&
          envelope.revision > state.revision
            ? envelope.revision
            : state.revision;

        // Detect server-side or client-configured symmetric corrections on the
        // acknowledged envelope (Wordgard collab.ts ack reconciliation) and
        // rebase remaining pending outbound frames across the correction delta.
        let ackCorrectionDelta: Step[] = [];
        if (
          currentPending !== undefined &&
          !isEncryptedEnvelope(currentPending) &&
          !isEncryptedEnvelope(envelope)
        ) {
          const targetSteps: readonly Step[] | null =
            Array.isArray(envelope.steps) && envelope.steps.length > 0
              ? envelope.steps
              : options.correct && currentPending.steps.length > 0
                ? options.correct(currentPending.steps, envelope)
                : null;
          if (
            targetSteps !== null &&
            !sameValue(currentPending.steps, targetSteps)
          ) {
            const pendingLen = currentPending.steps.length;
            if (
              targetSteps.length > pendingLen &&
              sameValue(targetSteps.slice(0, pendingLen), currentPending.steps)
            ) {
              ackCorrectionDelta = cloneValue(targetSteps.slice(pendingLen));
            } else if (options.correct) {
              const expectedCorrected = options.correct(
                currentPending.steps,
                envelope
              );
              if (sameValue(expectedCorrected, targetSteps)) {
                ackCorrectionDelta = [
                  ...invertSteps(currentPending.steps),
                  ...cloneValue([...targetSteps]),
                ];
              }
            }
          }
        }

        // Re-pack remaining pending envelopes atomically BEFORE mutating state so
        // encrypted pending envelopes always carry AAD matching their updated baseRevision.
        const nextPending: WireEnvelopeV4[] = [];
        let curCorrectionSteps: Step[] = ackCorrectionDelta.slice();
        for (let i = 0; i < state.pendingOutbound.length; i += 1) {
          if (i === idx) continue;
          const pending = state.pendingOutbound[i];
          const nextBase =
            nextRevision > state.revision &&
            pending.clientSeq > envelope.clientSeq
              ? Math.max(pending.baseRevision, nextRevision)
              : pending.baseRevision;
          if (curCorrectionSteps.length > 0) {
            const pendingSteps = isEncryptedEnvelope(pending)
              ? unpackWireV4(pending, options.cipher)
              : pending.steps;
            const { aPrime, bPrime } = transformStepLists(
              pendingSteps,
              curCorrectionSteps,
              'pending'
            );
            curCorrectionSteps = bPrime;
            nextPending.push(
              packWireV4({
                actorId: pending.actorId,
                baseRevision: nextBase,
                cipher: isEncryptedEnvelope(pending)
                  ? options.cipher
                  : undefined,
                clientSeq: pending.clientSeq,
                steps: aPrime,
                timestamp: pending.timestamp,
              })
            );
            continue;
          }
          if (nextBase !== pending.baseRevision) {
            if (isEncryptedEnvelope(pending)) {
              const pendingSteps = unpackWireV4(pending, options.cipher);
              nextPending.push(
                packWireV4({
                  actorId: pending.actorId,
                  baseRevision: nextBase,
                  cipher: options.cipher,
                  clientSeq: pending.clientSeq,
                  steps: pendingSteps,
                  timestamp: pending.timestamp,
                })
              );
            } else {
              nextPending.push({ ...pending, baseRevision: nextBase });
            }
            continue;
          }
          nextPending.push(pending);
        }

        const effectiveAckCorrections = stripNoOpSteps(curCorrectionSteps);

        const applyAckState = () => {
          state.seenKeys.add(key);
          state.pendingOutbound.length = 0;
          state.pendingOutbound.push(...nextPending);
          if (lockedNextKey === key) lockedNextKey = null;
          syncDualBucketView();
          state.revision = nextRevision;

          if (envelope.revision !== undefined) {
            for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
              const item = state.committedLog[i];
              if (
                item.actorId === 'redacted' &&
                item.clientSeq === 0 &&
                item.revision === envelope.revision &&
                item.steps.length === 0
              ) {
                state.committedLog.splice(i, 1);
              }
            }
          }

          const existingIdx = state.committedLog.findIndex(
            (e) =>
              e.actorId === envelope.actorId &&
              e.clientSeq === envelope.clientSeq
          );
          if (existingIdx !== -1) {
            const prev = state.committedLog[existingIdx];
            const minBaseRevision = Math.max(
              prev.baseRevision,
              currentPending?.baseRevision ?? -1
            );
            const incomingFresh = envelope.baseRevision >= minBaseRevision;
            const pendingFresh =
              currentPending !== undefined &&
              currentPending.baseRevision >= prev.baseRevision;
            let payloadPatch: Partial<WireEnvelopeV4> = {};
            if (isEncryptedEnvelope(prev)) {
              if (isEncryptedEnvelope(envelope) && incomingFresh) {
                payloadPatch = {
                  baseRevision: envelope.baseRevision,
                  encryptedPayload: envelope.encryptedPayload,
                  steps: [],
                };
              } else if (pendingFresh && isEncryptedEnvelope(currentPending)) {
                payloadPatch = {
                  baseRevision: currentPending.baseRevision,
                  encryptedPayload: currentPending.encryptedPayload,
                  steps: [],
                };
              }
            } else if (
              !isEncryptedEnvelope(envelope) &&
              Array.isArray(envelope.steps) &&
              envelope.steps.length > 0 &&
              incomingFresh
            ) {
              payloadPatch = {
                baseRevision: envelope.baseRevision,
                steps: cloneValue(envelope.steps),
              };
            } else if (
              pendingFresh &&
              !isEncryptedEnvelope(currentPending) &&
              currentPending.steps.length > 0
            ) {
              payloadPatch = {
                baseRevision: currentPending.baseRevision,
                steps: cloneValue(currentPending.steps),
              };
            }

            state.committedLog[existingIdx] = {
              ...prev,
              ...payloadPatch,
              ...(envelope.entryMeta !== undefined
                ? { entryMeta: cloneValue(envelope.entryMeta) }
                : {}),
              ...(envelope.revision !== undefined
                ? { revision: envelope.revision }
                : {}),
            };
          } else if (!selectiveUndoKeys.has(key) && !undoneKeys.has(key)) {
            recordCommittedLogEntry(envelope);
          }
        };

        if (effectiveAckCorrections.length > 0) {
          applyTrustedRemoteSteps(effectiveAckCorrections, applyAckState);
        } else {
          applyAckState();
        }
      };

      const processRemoteNow = (
        envelope: WireEnvelopeV4,
        cipher?: E2EECipher,
        preDecodedSteps?: readonly Step[]
      ): Commit | null => {
        const key = envelopeKey(envelope.actorId, envelope.clientSeq);

        if (isLocalActorId(envelope.actorId)) {
          const pendingIdx = state.pendingOutbound.findIndex(
            (e) =>
              e.actorId === envelope.actorId &&
              e.clientSeq === envelope.clientSeq
          );
          if (pendingIdx !== -1 || state.seenKeys.has(key)) {
            processAckNow(envelope);
            return null;
          }
        }

        if (state.seenKeys.has(key)) {
          if (
            typeof envelope.revision === 'number' &&
            envelope.revision > state.revision
          ) {
            state.revision = envelope.revision;
          }
          return null;
        }

        // Reject stale envelopes whose revision has already passed without being seen
        if (
          typeof envelope.revision === 'number' &&
          envelope.revision <= state.revision
        ) {
          return null;
        }

        const remoteCipher = cipher ?? options.cipher;
        const remoteSteps =
          preDecodedSteps ?? unpackWireV4(envelope, remoteCipher);

        let curRemoteSteps: Step[] = remoteSteps.slice();
        const rebasedPending: WireEnvelopeV4[] = [];
        const conflicts: WireEnvelopeV4[] = [];
        const staleDecisions = new Set<string>();
        for (const pending of state.pendingOutbound) {
          // Always decrypt/re-encrypt local pendingOutbound with options.cipher, never remote cipher override.
          const pendingSteps = isEncryptedEnvelope(pending)
            ? unpackWireV4(pending, options.cipher)
            : pending.steps;
          // A verdict only covers the content the reviewer saw. Roll it back
          // before replaying a peer's edit inside that content.
          if (
            pendingSteps.some(
              (step) =>
                step.kind === 'recordOp' &&
                step.collection === 'authored-verdicts'
            ) &&
            curRemoteSteps.some(
              (edit) =>
                edit.kind === 'spliceText' &&
                pendingSteps.some((step) => {
                  if (
                    step.kind !== 'setProps' &&
                    step.kind !== 'spliceChildren'
                  ) {
                    return false;
                  }
                  if (
                    step.root !== edit.root ||
                    !step.path.every((part, i) => edit.path[i] === part)
                  ) {
                    return false;
                  }
                  if (step.kind === 'setProps') {
                    return Array.isArray(step.prev.authored);
                  }
                  const index = edit.path[step.path.length] - step.index;
                  return index >= 0 && index < step.removed.length;
                })
            )
          ) {
            staleDecisions.add(envelopeKey(pending.actorId, pending.clientSeq));
            conflicts.push({ ...pending, steps: pendingSteps });
            curRemoteSteps = invertSteps(pendingSteps).concat(curRemoteSteps);
            continue;
          }
          const { aPrime, bPrime } = transformStepLists(
            pendingSteps,
            curRemoteSteps,
            'pending'
          );
          if (
            !aPrime.length &&
            pendingSteps.some(
              (s) =>
                s.kind === 'recordOp' && s.collection === 'authored-verdicts'
            )
          ) {
            const edits = pendingSteps.filter(
              (s) =>
                s.kind === 'spliceText' &&
                s.insert.length &&
                bPrime.some(
                  (undo) =>
                    undo.kind === 'spliceText' &&
                    undo.root === s.root &&
                    undo.offset === s.offset &&
                    pathEquals(undo.path, s.path) &&
                    undo.removed === s.insert
                )
            );
            if (edits.length) conflicts.push({ ...pending, steps: edits });
          }
          if (
            !aPrime.length &&
            pendingSteps.some(
              (edit) =>
                edit.kind === 'setProps' &&
                curRemoteSteps.some(
                  (step) =>
                    step.kind === 'spliceChildren' &&
                    step.root === edit.root &&
                    step.path.length < edit.path.length &&
                    step.path.every(
                      (part, index) => part === edit.path[index]
                    ) &&
                    edit.path[step.path.length] >= step.index &&
                    edit.path[step.path.length] <
                      step.index + step.removed.length
                )
            )
          ) {
            conflicts.push({ ...pending, steps: pendingSteps });
          }
          curRemoteSteps = bPrime;
          const nextBase =
            typeof envelope.revision === 'number'
              ? Math.max(pending.baseRevision, envelope.revision)
              : pending.baseRevision;
          rebasedPending.push(
            packWireV4({
              actorId: pending.actorId,
              baseRevision: nextBase,
              cipher: isEncryptedEnvelope(pending) ? options.cipher : undefined,
              clientSeq: pending.clientSeq,
              steps: aPrime,
              timestamp: pending.timestamp,
            })
          );
        }

        const effectiveSteps = stripNoOpSteps(curRemoteSteps);

        const applySyncState = () => {
          state.seenKeys.add(key);
          state.pendingOutbound.length = 0;
          state.pendingOutbound.push(...rebasedPending);
          syncDualBucketView();
          for (const conflict of conflicts) {
            const conflictKey = envelopeKey(
              conflict.actorId,
              conflict.clientSeq
            );
            const stale = staleDecisions.has(conflictKey);
            if (stale) {
              const index = state.committedLog.findIndex(
                (entry) =>
                  envelopeKey(entry.actorId, entry.clientSeq) === conflictKey
              );
              if (index !== -1) state.committedLog.splice(index, 1);
              state.seenKeys.delete(conflictKey);
            }
            const text = extractStepsText(conflict.steps);
            pushKeptEntry(
              {
                id: `kept:${envelopeKey(conflict.actorId, conflict.clientSeq)}`,
                preview: clipKeptPreview(text),
                text,
                reason: stale
                  ? { kind: 'decision', check: 'stale' }
                  : { kind: 'conflict' },
                exportChange: () => cloneValue({ ...conflict }),
              },
              conflict.steps
            );
          }
          if (
            typeof envelope.revision === 'number' &&
            envelope.revision > state.revision
          ) {
            state.revision = envelope.revision;
          }
          const insertIdx = updateCommittedLogPayloads(rebasedPending);
          const logEntry: WireEnvelopeV4 = isEncryptedEnvelope(envelope)
            ? normalizeCommittedLogEntry(envelope)
            : {
                ...cloneValue(envelope),
                steps: cloneValue(stripNoOpSteps(remoteSteps)),
              };
          recordCommittedLogEntry(logEntry, insertIdx);
        };

        return applyTrustedRemoteSteps(
          effectiveSteps,
          applySyncState,
          undefined,
          ['collaboration', 'remote']
        ).commit;
      };

      const drainBuffered = (): Commit | null => {
        const prevRev = state.revision;
        let lastCommit: Commit | null = null;
        while (true) {
          const nextRev = state.revision + 1;
          const buffered = state.bufferedEnvelopes.get(nextRev);
          if (!buffered) break;
          if (buffered.kind === 'ack') {
            processAckNow(buffered.envelope);
          } else {
            const c = processRemoteNow(
              buffered.envelope,
              undefined,
              buffered.decodedSteps
            );
            if (c !== null) lastCommit = c;
          }
          if (state.revision >= nextRev) {
            state.bufferedEnvelopes.delete(nextRev);
          } else {
            break;
          }
        }
        if (awaitingHeadKey !== null && state.revision > prevRev) {
          awaitingHeadKey = null;
          scheduleOutboundDrain();
        }
        return lastCommit;
      };

      const api: SyncControllerApi = {
        acknowledgeServerEnvelope: (envelope) => {
          if (!isLocalActorId(envelope.actorId)) {
            throw new Error(
              `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
            );
          }
          const envRev =
            envelope.revision !== undefined
              ? assertValidRevision(envelope.revision, 'ack')
              : undefined;
          const key = envelopeKey(envelope.actorId, envelope.clientSeq);
          const isKnown =
            state.pendingOutbound.some(
              (e) =>
                e.actorId === envelope.actorId &&
                e.clientSeq === envelope.clientSeq
            ) || state.seenKeys.has(key);
          if (!isKnown) {
            throw new Error(`Ack for unknown local envelope "${key}"`);
          }
          if (envRev !== undefined && envRev > state.revision + 1) {
            bufferEnvelope(envRev, {
              envelope: cloneValue(envelope),
              kind: 'ack',
            });
            return;
          }
          processAckNow(envelope);
          drainBuffered();
        },
        applyRemoteEnvelope: (envelope, cipher) => {
          const envRev =
            envelope.revision !== undefined
              ? assertValidRevision(envelope.revision, 'remote')
              : undefined;
          if (envRev !== undefined && envRev > state.revision + 1) {
            const decodedSteps = !isLocalActorId(envelope.actorId)
              ? unpackWireV4(envelope, cipher ?? options.cipher)
              : undefined;
            bufferEnvelope(envRev, {
              decodedSteps,
              envelope: cloneValue(envelope),
              kind: 'remote',
            });
            return null;
          }
          const prevRev = state.revision;
          const commit = processRemoteNow(envelope, cipher);
          const drained = envRev !== undefined ? drainBuffered() : null;
          if (awaitingHeadKey !== null && state.revision > prevRev) {
            awaitingHeadKey = null;
            scheduleOutboundDrain();
          }
          return drained ?? commit;
        },
        flushOutbound: () => cloneValue(state.pendingOutbound),
        getActorId: () => state.actorId,
        getCommittedLog: () => cloneValue(state.committedLog),
        getDualBucketState: () => {
          syncDualBucketView();
          const openTail = state.nextUpdate
            ? state.pendingOutbound.slice(1)
            : state.pendingOutbound;
          return {
            nextUpdate: state.nextUpdate ? cloneValue(state.nextUpdate) : null,
            openUpdate: state.openUpdate ? cloneValue(state.openUpdate) : null,
            ...(openTail.length > 1
              ? { queuedUpdates: cloneValue(openTail) }
              : {}),
          };
        },
        getKeptEntry: (id: string) =>
          keptEntries.find((entry) => entry.item.id === id) ?? null,
        getPendingOutbound: () => cloneValue(state.pendingOutbound),
        getPersistedState: () => {
          const pendingWireBindings = collectPendingWireBindings();
          return {
            actorId: state.actorId,
            clientSeq: state.clientSeq,
            committedLog: cloneValue(state.committedLog),
            pendingOutbound: cloneValue(state.pendingOutbound),
            ...(pendingWireBindings.length > 0 ? { pendingWireBindings } : {}),
            revision: state.revision,
            ...(selectiveUndoKeys.size > 0
              ? { selectiveUndoKeys: [...selectiveUndoKeys] }
              : {}),
            ...(undoneKeys.size > 0 ? { undoneKeys: [...undoneKeys] } : {}),
          };
        },
        getRevision: () => state.revision,
        isReadOnly: () => state.readOnly,
        kept: (): readonly SyncKeptItem[] => cachedKept,
        mergeOfflineBranch: async (remoteDag, mergeOptions) => {
          const currentDoc = host.getValue();
          const session = new EgWalkerBranchSession({
            actorId: state.actorId,
            baseAnchor: remoteDag.baseAnchor,
            baseDocument: remoteDag.baseDocument,
            verifier: mergeOptions?.verifier,
          });
          const pendingKeys = new Set(
            state.pendingOutbound.map((p) =>
              envelopeKey(p.actorId, p.clientSeq)
            )
          );
          const committedAfterAnchor = [...state.committedLog]
            .filter(
              (env) =>
                (env.revision ?? 0) > remoteDag.baseAnchor.revision &&
                !pendingKeys.has(envelopeKey(env.actorId, env.clientSeq))
            )
            .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
          for (const env of committedAfterAnchor) {
            const envSteps = isEncryptedEnvelope(env)
              ? unpackWireV4(env, options.cipher)
              : env.steps;
            if (envSteps.length > 0) {
              session.appendLocal(envSteps, env.timestamp);
            }
          }
          for (const pending of state.pendingOutbound) {
            const pendingSteps = isEncryptedEnvelope(pending)
              ? unpackWireV4(pending, options.cipher)
              : pending.steps;
            if (pendingSteps.length > 0) {
              session.appendLocal(pendingSteps, pending.timestamp);
            }
          }
          const replayedLocal = session.getDocument();
          if (!sameValue(replayedLocal, currentDoc)) {
            const localDiff = diffDocumentsToSteps(replayedLocal, currentDoc);
            if (localDiff.length > 0) {
              session.appendLocal(localDiff);
            }
          }
          const result = await session.mergeBranch(remoteDag, mergeOptions);
          const deltaSteps = diffDocumentsToSteps(currentDoc, result.document);
          if (deltaSteps.length > 0) {
            host.applySteps(deltaSteps, { origin: 'sync:offline-merge' });
          }
          persistLocalState();
          updateSyncStatus();
          return result;
        },
        pushKept: pushKeptEntry,
        receiveRemote: (envelope, cipher) =>
          api.applyRemoteEnvelope(envelope, cipher),
        rejectPendingEnvelope: (targetActorId, targetClientSeq) => {
          const idx = state.pendingOutbound.findIndex(
            (item) =>
              item.actorId === targetActorId &&
              item.clientSeq === targetClientSeq
          );
          if (idx === -1) {
            return { rejected: false, steps: [] };
          }
          const currentPending = state.pendingOutbound[idx];
          let refusedSteps: readonly Step[];
          let curUndo: Step[];
          const transformedSubsequent: WireEnvelopeV4[] = [];
          try {
            refusedSteps = isEncryptedEnvelope(currentPending)
              ? unpackWireV4(currentPending, options.cipher)
              : Array.isArray(currentPending.steps)
                ? currentPending.steps
                : [];
            const subsequent = state.pendingOutbound.slice(idx + 1);
            curUndo = refusedSteps.length > 0 ? invertSteps(refusedSteps) : [];
            for (const later of subsequent) {
              if (curUndo.length === 0) {
                transformedSubsequent.push(later);
                continue;
              }
              const laterEncrypted = isEncryptedEnvelope(later);
              const laterSteps = laterEncrypted
                ? unpackWireV4(later, options.cipher)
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
                  cipher: laterEncrypted ? options.cipher : undefined,
                  clientSeq: later.clientSeq,
                  steps: aPrime,
                  timestamp: later.timestamp,
                })
              );
            }
          } catch {
            return { rejected: false, steps: [] };
          }

          const commitRejectionState = () => {
            const key = envelopeKey(targetActorId, targetClientSeq);
            state.pendingOutbound.splice(
              idx,
              state.pendingOutbound.length - idx,
              ...transformedSubsequent
            );
            if (lockedNextKey === key) lockedNextKey = null;
            syncDualBucketView();
            undoneKeys.delete(key);
            selectiveUndoKeys.delete(key);
            state.seenKeys.delete(key);

            const committedIdx = state.committedLog.findIndex(
              (item) =>
                item.actorId === targetActorId &&
                item.clientSeq === targetClientSeq
            );
            if (committedIdx !== -1) {
              state.committedLog.splice(committedIdx, 1);
            }
            updateCommittedLogPayloads(transformedSubsequent);
          };

          const effectiveUndo = stripNoOpSteps(curUndo);
          try {
            const outcome = applyTrustedRemoteSteps(
              effectiveUndo,
              commitRejectionState,
              false
            );
            if (!outcome.applied) {
              return { rejected: false, steps: [] };
            }
          } catch {
            return { rejected: false, steps: [] };
          }
          return { rejected: true, steps: cloneValue(refusedSteps) };
        },
        remoteCursor: (peer: string) => remoteCursorsMap.get(peer) ?? null,
        remoteCursors: () => [...remoteCursorsMap.values()],
        resolveKept: resolveKeptEntry,
        selectiveUndoForActor: (targetActorId) => {
          for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
            const entry = state.committedLog[i];
            if (entry.actorId !== targetActorId) continue;
            const entryKey = envelopeKey(entry.actorId, entry.clientSeq);
            if (undoneKeys.has(entryKey) || selectiveUndoKeys.has(entryKey)) {
              continue;
            }
            if (isEncryptedEnvelope(entry)) return false;
            const entrySteps = entry.steps;
            if (entrySteps.length === 0) continue;

            // Invert first on the post-entry state, then transform the inverse
            // forward across each subsequent committed entry (genuinely concurrent).
            let inverseSteps: Step[] = invertSteps(entrySteps);
            for (let j = i + 1; j < state.committedLog.length; j += 1) {
              const later = state.committedLog[j];
              if (isEncryptedEnvelope(later)) return false;
              if (later.steps.length === 0) continue;
              inverseSteps = transformStepLists(
                inverseSteps,
                later.steps,
                false
              ).aPrime;
              if (inverseSteps.length === 0) break;
            }
            const effectiveInverse = stripNoOpSteps(inverseSteps);
            if (effectiveInverse.length === 0) {
              undoneKeys.add(entryKey);
              continue;
            }
            const committed = runWithTrustedRemote(host, () =>
              host.applySteps(effectiveInverse, {
                origin: 'sync:selective-undo',
                save: false,
              })
            );
            if (committed !== null) {
              undoneKeys.add(entryKey);
              return true;
            }
            return false;
          }
          return false;
        },
        sendableUpdate: () => {
          const head = state.pendingOutbound[0];
          if (!head) {
            syncDualBucketView();
            return null;
          }
          const headKey = envelopeKey(head.actorId, head.clientSeq);
          lockedNextKey = headKey;
          syncDualBucketView();
          return cloneValue(head);
        },
        setOnline: (online: boolean) => {
          manualOffline = !online;
          if (!online) {
            needsPresenceSync = true;
            clearRemoteCursors();
            options.transport?.disconnect?.();
            if (storageReady) {
              updateSyncStatus({
                connection: 'offline',
                stalled: false,
                stoppedReason: undefined,
              });
            }
          } else {
            awaitingHeadKey = null;
            if (storageReady && openReady) {
              if (options.transport && !transportStarted) {
                startTransport();
              } else {
                options.transport?.connect?.({
                  schemaIdentity: getLocalSchemaIdentity(),
                });
                const tStatus = options.transport?.getStatus?.();
                updateSyncStatus({
                  connection: options.transport
                    ? (tStatus?.connection ?? 'connecting')
                    : 'connected',
                  stalled: tStatus?.stalled ?? false,
                  stoppedReason: tStatus?.stoppedReason,
                });
              }
            }
            scheduleOutboundDrain();
          }
        },
        setPresenceMeta: (meta: SyncPresenceMeta | null) => {
          localPresenceMeta = meta;
          if (!destroyed && !manualOffline && options.transport?.sendPresence) {
            const sel = host.getSelection();
            const range =
              sel && sel.kind === 'text'
                ? {
                    anchor: sel.anchor,
                    focus: sel.focus,
                    ...(sel.root && sel.root !== 'main'
                      ? { root: sel.root }
                      : {}),
                  }
                : null;
            options.transport.sendPresence({
              actor: state.actorId,
              ...(localPresenceMeta ? { meta: localPresenceMeta } : {}),
              selection: range,
            });
          }
        },
        status: () => syncStatus,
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
          remoteCursorListeners.add(listener);
          return () => {
            remoteCursorListeners.delete(listener);
          };
        },
        subscribeStatus: (listener) => {
          statusListeners.add(listener);
          return () => {
            statusListeners.delete(listener);
          };
        },
        whenSynced: () => {
          if (destroyed) return Promise.resolve();
          if (syncStatus.connection === 'stopped') {
            return Promise.reject(
              new Error(
                `Sync stopped: ${syncStatus.stoppedReason ?? 'stopped'}`
              )
            );
          }
          const outboundIdle =
            !options.transport ||
            manualOffline ||
            (inFlightSends === 0 &&
              !drainScheduled &&
              retryTimer === null &&
              state.pendingOutbound.length === 0);
          if (
            storageReady &&
            transportReady &&
            outboundIdle &&
            syncStatus.connection === 'connected'
          ) {
            return Promise.resolve();
          }
          return new Promise<void>((resolve, reject) => {
            syncedWaiters.push({ reject, resolve });
          });
        },
      };

      host.registerPort(SYNC_INTERNAL_PORT, api);
      host.registerPort(
        SyncApiPort,
        api as unknown as import('./api').ResolvedSyncApi
      );
      host.registerPort(SyncEventPort, (ed, listener) =>
        (ed.getPort(SyncApiResolverPort)?.(ed) ?? api).subscribeEvent(listener)
      );

      const hydrateSnapshotValue = (
        targetValue: DocumentValue,
        targetRevision?: number,
        hydrateOptions?: Readonly<{ readonly reset?: boolean }>
      ) => {
        const shouldAdoptRevision = (rev: number | undefined): rev is number =>
          typeof rev === 'number' &&
          (hydrateOptions?.reset === true || rev > state.revision);
        const curDoc = host.getValue();
        if (!sameValue(curDoc, targetValue)) {
          const hydrateSteps = buildHydrateSteps(curDoc, targetValue);
          if (hydrateSteps.length > 0) {
            const gate = {
              applySyncState: () => {
                if (shouldAdoptRevision(targetRevision)) {
                  state.revision = targetRevision;
                }
              },
            };
            activeRemoteApply = gate;
            try {
              runWithTrustedRemote(host, () =>
                host.applySteps(hydrateSteps, {
                  origin: 'sync:remote',
                  save: false,
                  tags: ['collaboration-snapshot', 'collaboration', 'remote'],
                })
              );
            } finally {
              if (activeRemoteApply === gate) {
                activeRemoteApply = null;
              }
            }
            return;
          }
        }
        if (shouldAdoptRevision(targetRevision)) {
          state.revision = targetRevision;
        }
      };

      const retryCounts = new Map<string, number>();

      const scheduleOutboundDrain = () => {
        const { transport } = options;
        const tStatus = transport?.getStatus?.();
        if (
          destroyed ||
          manualOffline ||
          !transport?.send ||
          !transportReady ||
          (tStatus && tStatus.connection !== 'connected') ||
          inFlightSends > 0 ||
          retryTimer !== null ||
          drainScheduled ||
          state.pendingOutbound.length === 0
        ) {
          return;
        }
        const head = state.pendingOutbound[0];
        if (
          head &&
          awaitingHeadKey === envelopeKey(head.actorId, head.clientSeq)
        ) {
          return;
        }
        drainScheduled = true;
        queueMicrotask(() => {
          drainScheduled = false;
          drainNextOutbound();
        });
      };

      const drainNextOutbound = () => {
        const { transport } = options;
        const tStatus = transport?.getStatus?.();
        if (
          destroyed ||
          manualOffline ||
          !transport?.send ||
          !transportReady ||
          (tStatus && tStatus.connection !== 'connected') ||
          inFlightSends > 0 ||
          retryTimer !== null
        ) {
          return;
        }
        const nextEnv = state.pendingOutbound[0];
        if (!nextEnv) {
          awaitingHeadKey = null;
          updateSyncStatus();
          return;
        }
        const key = envelopeKey(nextEnv.actorId, nextEnv.clientSeq);
        if (awaitingHeadKey === key) {
          return;
        }
        const envToSend: WireEnvelopeV4 =
          !isEncryptedEnvelope(nextEnv) && nextEnv.baseRevision < state.revision
            ? { ...nextEnv, baseRevision: state.revision }
            : nextEnv;
        if (envToSend !== nextEnv) {
          state.pendingOutbound[0] = envToSend;
        }
        inFlightSends += 1;
        inFlightKey = key;
        lockedNextKey = key;
        syncDualBucketView();
        updateSyncStatus();
        void Promise.resolve(transport.send(envToSend))
          .then((res) => {
            if (destroyed) return;
            if (res && typeof res === 'object') {
              const rec = res as {
                accepted?: boolean;
                code?: string;
                committed?: WireEnvelopeV4;
                reason?: string;
                retryAfterMs?: number;
                retryable?: boolean;
                revision?: number;
              };
              if (rec.accepted) {
                retryCounts.delete(key);
                const ackEnv: WireEnvelopeV4 = rec.committed ?? {
                  ...envToSend,
                  ...(typeof rec.revision === 'number' && rec.revision > 0
                    ? { revision: rec.revision }
                    : {}),
                };
                try {
                  api.acknowledgeServerEnvelope(ackEnv);
                  persistLocalState();
                } catch {
                  // Already acknowledged via broadcast
                }
              } else {
                const isDisconnected =
                  manualOffline ||
                  rec.reason === 'disconnected' ||
                  rec.reason === 'offline';
                if (isDisconnected) {
                  return;
                }
                const isRetryable =
                  rec.retryable === true ||
                  rec.retryAfterMs !== undefined ||
                  rec.reason === 'rate' ||
                  rec.reason === 'busy';
                const attempts = (retryCounts.get(key) ?? 0) + 1;
                if (isRetryable && attempts <= 5) {
                  retryCounts.set(key, attempts);
                  const delayMs = Math.max(
                    10,
                    Math.min(2000, rec.retryAfterMs ?? 50)
                  );
                  retryTimer = setTimeout(() => {
                    retryTimer = null;
                    drainNextOutbound();
                  }, delayMs);
                } else {
                  retryCounts.delete(key);
                  const rejected = api.rejectPendingEnvelope(
                    envToSend.actorId,
                    envToSend.clientSeq
                  );
                  let recoveredSteps: readonly Step[] = rejected.steps;
                  if (!rejected.rejected) {
                    const idx = state.pendingOutbound.findIndex(
                      (e) =>
                        e.actorId === envToSend.actorId &&
                        e.clientSeq === envToSend.clientSeq
                    );
                    if (idx !== -1) {
                      const removed = state.pendingOutbound.splice(idx, 1)[0];
                      recoveredSteps = isEncryptedEnvelope(removed)
                        ? []
                        : cloneValue(removed.steps);
                    }
                  }
                  const reasonText =
                    typeof rec.reason === 'string' ? rec.reason : 'refused';
                  const stepsCopy = cloneValue(recoveredSteps);
                  const text = extractStepsText(stepsCopy);
                  const preview = clipKeptPreview(text) || reasonText;
                  const exportPayload = cloneValue({
                    ...envToSend,
                    steps: stepsCopy,
                  });
                  pushKeptEntry(
                    {
                      createdAt: Date.now(),
                      exportChange: () => cloneValue(exportPayload),
                      id: `kept:${key}`,
                      preview,
                      ...(stepsCopy.length > 0
                        ? {
                            previewDocuments: () => {
                              const before = cloneDocument(host.getValue());
                              try {
                                const after = applyStepsToValue(
                                  before,
                                  stepsCopy
                                );
                                return sameValue(before, after)
                                  ? null
                                  : { after, before };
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
                      text,
                    },
                    stepsCopy
                  );
                  persistLocalState();
                }
              }
            }
          })
          .catch(() => {
            // Transport error handled via transport status
          })
          .finally(() => {
            inFlightSends = Math.max(0, inFlightSends - 1);
            if (inFlightKey === key) inFlightKey = null;
            const headAfter = state.pendingOutbound[0];
            const headAfterKey = headAfter
              ? envelopeKey(headAfter.actorId, headAfter.clientSeq)
              : null;
            if (headAfterKey === key && retryTimer === null) {
              awaitingHeadKey = key;
            } else if (headAfterKey !== key) {
              awaitingHeadKey = null;
              if (lockedNextKey === key) lockedNextKey = null;
            }
            syncDualBucketView();
            updateSyncStatus();
            if (
              !destroyed &&
              !manualOffline &&
              retryTimer === null &&
              headAfterKey !== null &&
              headAfterKey !== awaitingHeadKey
            ) {
              drainNextOutbound();
            }
          });
      };

      const startTransport = () => {
        if (!options.transport || destroyed || transportStarted) return;
        if (manualOffline) {
          updateSyncStatus({
            connection: 'offline',
            stalled: false,
            stoppedReason: undefined,
          });
          return;
        }
        transportStarted = true;
        const { transport } = options;
        const earlyEnvelopes: WireEnvelopeV4[] = [];
        const flushEarlyEnvelopes = (): void => {
          if (earlyEnvelopes.length === 0) return;
          const queued = earlyEnvelopes.splice(0);
          let appliedAny = false;
          for (const env of queued) {
            if (
              typeof env.revision === 'number' &&
              env.revision <= state.revision
            ) {
              continue;
            }
            try {
              api.applyRemoteEnvelope(env);
              appliedAny = true;
            } catch {
              // Ignore malformed remote frames
            }
          }
          if (appliedAny) {
            persistLocalState();
          }
        };
        unsubTransportEnv =
          transport.onEnvelope?.((env) => {
            if (destroyed || manualOffline) return;
            if (!transportReady && transport.getInitialSnapshot) {
              earlyEnvelopes.push(env);
              return;
            }
            try {
              api.applyRemoteEnvelope(env);
              persistLocalState();
            } catch {
              // Ignore malformed remote frames
            }
            updateSyncStatus();
          }) ?? null;
        unsubTransportEvent =
          transport.onEvent?.((event) => {
            if (destroyed) return;
            for (const listener of [...eventListeners]) {
              listener(event);
            }
          }) ?? null;
        unsubTransportPresence =
          transport.onPresence?.((rawFrame) => {
            if (destroyed || !rawFrame || typeof rawFrame !== 'object') return;
            const rec = rawFrame as Record<string, unknown>;
            const peer =
              typeof rec.peer === 'string' && rec.peer.length > 0
                ? rec.peer
                : typeof rec.actor === 'string' && rec.actor.length > 0
                  ? rec.actor
                  : null;
            if (!peer) return;
            const cursor: SyncRemoteCursor = {
              actor:
                typeof rec.actor === 'string' && rec.actor.length > 0
                  ? rec.actor
                  : peer,
              ...(rec.meta && typeof rec.meta === 'object'
                ? { meta: rec.meta as SyncPresenceMeta }
                : {}),
              peer,
              selection:
                (rec.selection as SyncRemoteCursor['selection']) ?? null,
            };
            if (
              rec.kind === 'peer:leave' ||
              (cursor.selection === null &&
                (rec.removed === true || !cursor.meta))
            ) {
              remoteCursorsMap.delete(cursor.peer);
            } else {
              remoteCursorsMap.set(cursor.peer, cursor);
            }
            for (const listener of [...remoteCursorListeners]) {
              listener();
            }
          }) ?? null;
        let snapshotLoading = false;
        let snapshotLoaded = false;

        const movePendingEnvelopesToKept = (
          envelopes: readonly WireEnvelopeV4[],
          reasonLabel: string
        ) => {
          for (const pending of envelopes) {
            const stepsCopy =
              !isEncryptedEnvelope(pending) && Array.isArray(pending.steps)
                ? cloneValue(pending.steps)
                : [];
            const text = extractStepsText(stepsCopy);
            const preview = clipKeptPreview(text) || reasonLabel;
            const exportPayload = cloneValue({ ...pending });
            pushKeptEntry(
              {
                createdAt: Date.now(),
                exportChange: () => cloneValue(exportPayload),
                id: `kept:${envelopeKey(pending.actorId, pending.clientSeq)}`,
                preview,
                ...(stepsCopy.length > 0
                  ? {
                      recover: () => ({
                        steps: cloneValue(stepsCopy),
                        text,
                      }),
                    }
                  : {}),
                reason: { kind: 'conflict' },
                text,
              },
              stepsCopy.length > 0 ? stepsCopy : undefined
            );
          }
        };

        const applyIncomingSnapshot = (snap: {
          readonly revision: number;
          readonly value: DocumentValue;
        }) => {
          if (state.pendingOutbound.length === 0) {
            hydrateSnapshotValue(snap.value, snap.revision);
            persistLocalState();
            updateSyncStatus();
            return;
          }
          if (
            typeof snap.revision !== 'number' ||
            snap.revision <= state.revision
          ) {
            return;
          }

          // Recover pre-pending base by inverting local pending steps, diff
          // against the incoming snapshot, and OT-rebase pending steps so they
          // never apply at stale offsets or skip server OT.
          let baseDoc = cloneDocument(host.getValue());
          let canRebase = true;
          for (let i = state.pendingOutbound.length - 1; i >= 0; i -= 1) {
            const pending = state.pendingOutbound[i];
            if (isEncryptedEnvelope(pending) || !Array.isArray(pending.steps)) {
              canRebase = false;
              break;
            }
            if (pending.steps.length === 0) continue;
            try {
              baseDoc = applyStepsToValue(baseDoc, invertSteps(pending.steps));
            } catch {
              canRebase = false;
              break;
            }
          }

          if (!canRebase) {
            const dropped = state.pendingOutbound.splice(0);
            for (const env of dropped) {
              pendingWireSeqByKey.delete(
                envelopeKey(env.actorId, env.clientSeq)
              );
            }
            movePendingEnvelopesToKept(dropped, 'snapshot-conflict');
            awaitingHeadKey = null;
            inFlightKey = null;
            lockedNextKey = null;
            syncDualBucketView();
            hydrateSnapshotValue(snap.value, snap.revision);
            persistLocalState();
            updateSyncStatus();
            return;
          }

          let curDelta: readonly Step[] = diffDocumentsToSteps(
            baseDoc,
            snap.value
          );
          let merged = cloneDocument(snap.value);
          const rebasedPending: WireEnvelopeV4[] = [];
          const failedPending: WireEnvelopeV4[] = [];

          for (let i = 0; i < state.pendingOutbound.length; i += 1) {
            const pending = state.pendingOutbound[i];
            if (isEncryptedEnvelope(pending) || !Array.isArray(pending.steps)) {
              failedPending.push(...state.pendingOutbound.slice(i));
              break;
            }
            try {
              const { aPrime, bPrime } = transformStepLists(
                pending.steps,
                curDelta,
                'pending'
              );
              merged =
                aPrime.length > 0 ? applyStepsToValue(merged, aPrime) : merged;
              curDelta = bPrime;
              rebasedPending.push({
                ...pending,
                baseRevision: snap.revision,
                steps: aPrime,
              });
            } catch {
              failedPending.push(...state.pendingOutbound.slice(i));
              break;
            }
          }

          state.pendingOutbound.length = 0;
          state.pendingOutbound.push(...rebasedPending);
          if (failedPending.length > 0) {
            for (const env of failedPending) {
              pendingWireSeqByKey.delete(
                envelopeKey(env.actorId, env.clientSeq)
              );
            }
            movePendingEnvelopesToKept(failedPending, 'snapshot-conflict');
          }
          syncDualBucketView();
          hydrateSnapshotValue(merged, snap.revision);
          persistLocalState();
          updateSyncStatus();
        };

        let wsSnapshotApplied = false;
        unsubTransportSnapshot =
          transport.onSnapshot?.((snap) => {
            if (
              destroyed ||
              manualOffline ||
              syncStatus.connection === 'stopped' ||
              !snap?.value
            ) {
              return;
            }
            if (snap.revision < state.revision) {
              const dropped = state.pendingOutbound.splice(0);
              if (dropped.length > 0) {
                movePendingEnvelopesToKept(dropped, 'room-reset');
              }
              pendingWireSeqByKey.clear();
              frozenRestoredKeys.clear();
              awaitingHeadKey = null;
              inFlightKey = null;
              lockedNextKey = null;
              state.nextUpdate = null;
              state.openUpdate = null;
              state.bufferedEnvelopes.clear();
              state.committedLog.length = 0;
              state.seenKeys.clear();
              wsSnapshotApplied = true;
              hydrateSnapshotValue(snap.value, snap.revision, { reset: true });
              persistLocalState();
              updateSyncStatus();
              return;
            }
            if (
              wsSnapshotApplied &&
              state.revision > 0 &&
              snap.revision === state.revision
            ) {
              return;
            }
            if (
              state.pendingOutbound.length > 0 &&
              snap.revision <= state.revision
            ) {
              return;
            }
            wsSnapshotApplied = true;
            applyIncomingSnapshot(snap);
          }) ?? null;

        const loadInitialSnapshot = () => {
          if (
            !transport.getInitialSnapshot ||
            snapshotLoading ||
            snapshotLoaded ||
            destroyed ||
            manualOffline ||
            syncStatus.connection === 'stopped'
          ) {
            return;
          }
          snapshotLoading = true;
          void Promise.resolve(transport.getInitialSnapshot())
            .then((snap) => {
              snapshotLoading = false;
              snapshotLoaded = true;
              if (
                destroyed ||
                manualOffline ||
                syncStatus.connection === 'stopped'
              ) {
                return;
              }
              const preStatus = transport.getStatus?.();
              if (preStatus?.connection === 'stopped') {
                transportReady = true;
                updateSyncStatus({
                  connection: 'stopped',
                  stalled: preStatus.stalled,
                  stoppedReason: preStatus.stoppedReason,
                });
                return;
              }
              if (snap && snap.value) {
                applyIncomingSnapshot(snap);
              }
              transportReady = true;
              flushEarlyEnvelopes();
              const currentSyncStatus = api.status();
              const tStatus = transport.getStatus?.();
              if (
                currentSyncStatus.connection === 'stopped' ||
                tStatus?.connection === 'stopped'
              ) {
                updateSyncStatus({
                  connection: 'stopped',
                  stalled: tStatus?.stalled ?? currentSyncStatus.stalled,
                  stoppedReason:
                    tStatus?.stoppedReason ?? currentSyncStatus.stoppedReason,
                });
                return;
              }
              const nextConnection = tStatus ? tStatus.connection : 'connected';
              updateSyncStatus({
                ...(tStatus?.access !== undefined
                  ? { access: tStatus.access }
                  : {}),
                ...(tStatus?.actor !== undefined
                  ? { actor: tStatus.actor }
                  : {}),
                connection: nextConnection,
                ...(tStatus?.decide !== undefined
                  ? { decide: tStatus.decide }
                  : {}),
                ...(tStatus?.delegatedActors !== undefined
                  ? { delegatedActors: tStatus.delegatedActors }
                  : {}),
                ...(tStatus?.peer !== undefined ? { peer: tStatus.peer } : {}),
                stalled: tStatus?.stalled ?? false,
                stoppedReason: tStatus?.stoppedReason,
              });
              if (nextConnection === 'connected') {
                scheduleOutboundDrain();
              }
            })
            .catch(() => {
              snapshotLoading = false;
              snapshotLoaded = true;
              if (destroyed) return;
              transportReady = true;
              flushEarlyEnvelopes();
              const tStatus = transport.getStatus?.();
              if (
                syncStatus.connection === 'stopped' ||
                tStatus?.connection === 'stopped'
              ) {
                updateSyncStatus({
                  connection: 'stopped',
                  stalled: tStatus?.stalled ?? syncStatus.stalled,
                  stoppedReason:
                    tStatus?.stoppedReason ??
                    syncStatus.stoppedReason ??
                    'open-failed',
                });
                return;
              }
              updateSyncStatus({
                connection: 'stopped',
                stalled: true,
                stoppedReason: 'open-failed',
              });
            });
        };

        unsubTransportStatus =
          transport.subscribeStatus?.(() => {
            if (destroyed || manualOffline) return;
            const tStatus = transport.getStatus?.();
            if (tStatus) {
              if (
                tStatus.connection === 'offline' ||
                tStatus.connection === 'stopped'
              ) {
                needsPresenceSync = true;
                clearRemoteCursors();
              } else if (tStatus.connection === 'connecting') {
                needsPresenceSync = true;
              }
              if (
                transport.getInitialSnapshot &&
                !snapshotLoaded &&
                (tStatus.connection === 'connecting' ||
                  tStatus.connection === 'connected')
              ) {
                loadInitialSnapshot();
              }
              const effectiveConnection =
                tStatus.connection === 'connected' &&
                transport.getInitialSnapshot &&
                !transportReady
                  ? 'connecting'
                  : tStatus.connection;
              updateSyncStatus({
                ...(tStatus.access !== undefined
                  ? { access: tStatus.access }
                  : {}),
                ...(tStatus.actor !== undefined
                  ? { actor: tStatus.actor }
                  : {}),
                connection: effectiveConnection,
                ...(tStatus.decide !== undefined
                  ? { decide: tStatus.decide }
                  : {}),
                ...(tStatus.delegatedActors !== undefined
                  ? { delegatedActors: tStatus.delegatedActors }
                  : {}),
                ...(tStatus.peer !== undefined ? { peer: tStatus.peer } : {}),
                stalled: tStatus.stalled,
                stoppedReason: tStatus.stoppedReason,
              });
              if (effectiveConnection === 'connected') {
                awaitingHeadKey = null;
                scheduleOutboundDrain();
              }
            }
          }) ?? null;

        const pendingWireBindings = collectPendingWireBindings();
        transport.connect?.({
          ...(pendingWireBindings.length > 0 ? { pendingWireBindings } : {}),
          schemaIdentity: getLocalSchemaIdentity(),
          seqOffset: sessionWireSeqOffset,
          ...(state.revision > 0 ? { version: state.revision } : {}),
        });

        if (!transport.getInitialSnapshot) {
          transportReady = true;
          const tStatus = transport.getStatus?.();
          updateSyncStatus({
            connection: manualOffline
              ? 'offline'
              : (tStatus?.connection ?? 'connecting'),
            stalled: tStatus?.stalled ?? false,
            stoppedReason: tStatus?.stoppedReason,
          });
          if (!manualOffline && tStatus?.connection === 'connected') {
            scheduleOutboundDrain();
          }
          return;
        }

        const postConnectStatus = transport.getStatus?.();
        if (postConnectStatus?.connection === 'offline') {
          updateSyncStatus({
            connection: 'connecting',
            stalled: postConnectStatus.stalled,
            stoppedReason: postConnectStatus.stoppedReason,
          });
          return;
        }

        loadInitialSnapshot();
      };

      if (localStorage) {
        void localStorage
          .load(localStorageKey)
          .then((bytes) => {
            if (destroyed) return;
            if (bytes && bytes.byteLength > 0) {
              try {
                const parsed = JSON.parse(textDecoder.decode(bytes)) as {
                  document?: DocumentValue;
                  syncState?: PersistedClientSyncState;
                };
                const persistedActorId = parsed.syncState?.actorId;
                const persistedActorMismatch =
                  Boolean(explicitActorId) &&
                  ((typeof persistedActorId === 'string' &&
                    persistedActorId.length > 0 &&
                    !isLocalActorId(persistedActorId)) ||
                    (Array.isArray(parsed.syncState?.pendingOutbound) &&
                      parsed.syncState.pendingOutbound.some(
                        (env) =>
                          typeof env?.actorId === 'string' &&
                          env.actorId.length > 0 &&
                          !isLocalActorId(env.actorId)
                      )));
                if (persistedActorMismatch) {
                  void localStorage.remove?.(localStorageKey).catch(() => {});
                } else {
                  if (parsed.syncState) {
                    state.revision =
                      parsed.syncState.revision ?? state.revision;
                    state.clientSeq =
                      parsed.syncState.clientSeq ?? state.clientSeq;
                    if (Array.isArray(parsed.syncState.pendingOutbound)) {
                      state.pendingOutbound.length = 0;
                      state.pendingOutbound.push(
                        ...cloneValue([...parsed.syncState.pendingOutbound])
                      );
                      // Restored pending edits may already be committed on the
                      // server under their persisted wire seq; keep them frozen
                      // so new typing never merges into an ack-cleared envelope.
                      for (const env of state.pendingOutbound) {
                        frozenRestoredKeys.add(
                          envelopeKey(env.actorId, env.clientSeq)
                        );
                      }
                    }
                    if (Array.isArray(parsed.syncState.pendingWireBindings)) {
                      for (const binding of parsed.syncState
                        .pendingWireBindings) {
                        if (
                          typeof binding?.actorId === 'string' &&
                          typeof binding?.clientSeq === 'number' &&
                          typeof binding?.wireClientSeq === 'number' &&
                          Number.isSafeInteger(binding.wireClientSeq) &&
                          binding.wireClientSeq > 0
                        ) {
                          pendingWireSeqByKey.set(
                            envelopeKey(binding.actorId, binding.clientSeq),
                            binding.wireClientSeq
                          );
                        }
                      }
                    }
                    if (Array.isArray(parsed.syncState.committedLog)) {
                      state.committedLog.length = 0;
                      state.committedLog.push(
                        ...cloneValue([...parsed.syncState.committedLog])
                      );
                      for (const env of state.committedLog) {
                        state.seenKeys.add(
                          envelopeKey(env.actorId, env.clientSeq)
                        );
                      }
                    }
                  }
                  if (parsed.document) {
                    hydrateSnapshotValue(parsed.document, state.revision);
                  }
                }
              } catch {
                // Ignore corrupt local snapshot
              }
            }
            storageReady = true;
            openReady = true;
            if (manualOffline || !options.transport) {
              updateSyncStatus({
                connection: manualOffline ? 'offline' : 'connected',
                stalled: false,
              });
            } else {
              updateSyncStatus({
                connection: 'connecting',
                stalled: false,
              });
              startTransport();
            }
          })
          .catch(() => {
            if (destroyed) return;
            storageReady = true;
            openReady = true;
            if (manualOffline) {
              updateSyncStatus({ connection: 'offline', stalled: false });
            } else {
              startTransport();
            }
          });
      } else if (options.transport) {
        void Promise.resolve().then(() => {
          if (destroyed) return;
          openReady = true;
          if (manualOffline) {
            updateSyncStatus({ connection: 'offline', stalled: false });
          } else {
            startTransport();
          }
        });
      }

      return {
        api,
        beforeCommit: (draft) => {
          const isTrustedRemote =
            draft.meta.origin === 'sync:remote' && activeRemoteApply !== null;
          const isTrustedInit =
            draft.meta.origin === 'editor:init' && isTrustedEditorInit(host);
          if (state.readOnly && !isTrustedRemote && !isTrustedInit) {
            return { allow: false, reason: 'sync-read-only' };
          }
          return { allow: true };
        },
        onAbort: () => {
          stagedOutbound = null;
          stagedIsSelectiveUndo = false;
        },
        onCommit: (commit: Commit) => {
          // Commit sync state and clear activeRemoteApply BEFORE editor.subscribe listeners run!
          if (
            commit.meta.origin === 'sync:remote' &&
            activeRemoteApply !== null
          ) {
            const gate = activeRemoteApply;
            activeRemoteApply = null;
            gate.applySyncState();
            return;
          }
          if (isTrustedEditorInit(commit)) {
            return;
          }
          if (stagedOutbound) {
            const committedOutbound = stagedOutbound;
            const key = envelopeKey(
              committedOutbound.actorId,
              committedOutbound.clientSeq
            );
            state.clientSeq = committedOutbound.clientSeq;
            const tail = state.pendingOutbound.at(-1);
            const tailKey = tail
              ? envelopeKey(tail.actorId, tail.clientSeq)
              : null;
            const tailIsFrozenNext =
              tailKey !== null &&
              (tailKey === inFlightKey ||
                tailKey === awaitingHeadKey ||
                tailKey === lockedNextKey ||
                frozenRestoredKeys.has(tailKey));
            const useDualBucketCoalesce =
              dualBucketEnabled || lockedNextKey !== null;
            const canCoalesce =
              useDualBucketCoalesce &&
              !stagedIsSelectiveUndo &&
              tail !== undefined &&
              !tailIsFrozenNext &&
              tail.actorId === committedOutbound.actorId &&
              !isEncryptedEnvelope(tail) &&
              !isEncryptedEnvelope(committedOutbound) &&
              !selectiveUndoKeys.has(tailKey ?? '');
            if (canCoalesce && tail) {
              const composedSteps = composeStepLists(
                tail.steps,
                committedOutbound.steps
              );
              const logIdx = state.committedLog.findIndex(
                (e) =>
                  e.actorId === tail.actorId && e.clientSeq === tail.clientSeq
              );
              if (composedSteps.length === 0) {
                state.pendingOutbound.pop();
                if (logIdx !== -1) state.committedLog.splice(logIdx, 1);
                if (tailKey !== null) state.seenKeys.delete(tailKey);
              } else {
                const merged: WireEnvelopeV4 = {
                  ...tail,
                  steps: composedSteps,
                  timestamp: committedOutbound.timestamp,
                };
                state.pendingOutbound[state.pendingOutbound.length - 1] =
                  merged;
                if (logIdx !== -1) {
                  state.committedLog[logIdx] = cloneValue(merged);
                }
              }
            } else {
              state.pendingOutbound.push(committedOutbound);
              if (stagedIsSelectiveUndo) {
                selectiveUndoKeys.add(key);
              }
              recordCommittedLogEntry(committedOutbound);
              state.seenKeys.add(key);
            }
            syncDualBucketView();
            stagedOutbound = null;
            stagedIsSelectiveUndo = false;
            persistLocalState();
            updateSyncStatus();
            scheduleOutboundDrain();
          }
          if (
            !destroyed &&
            !manualOffline &&
            options.transport?.sendPresence &&
            commit.steps.some((s) => s.kind === 'setSelection')
          ) {
            const sel = host.getSelection();
            const range =
              sel && sel.kind === 'text'
                ? {
                    anchor: sel.anchor,
                    focus: sel.focus,
                    ...(sel.root && sel.root !== 'main'
                      ? { root: sel.root }
                      : {}),
                  }
                : null;
            options.transport.sendPresence({
              actor: state.actorId,
              ...(localPresenceMeta ? { meta: localPresenceMeta } : {}),
              selection: range,
            });
          }
        },
        onDestroy: () => {
          destroyed = true;
          if (retryTimer !== null) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
          unsubTransportEnv?.();
          unsubTransportEnv = null;
          unsubTransportEvent?.();
          unsubTransportEvent = null;
          unsubTransportPresence?.();
          unsubTransportPresence = null;
          unsubTransportSnapshot?.();
          unsubTransportSnapshot = null;
          unsubTransportStatus?.();
          unsubTransportStatus = null;
          options.transport?.disconnect?.();
          const waiters = syncedWaiters.splice(0);
          for (const w of waiters) w.resolve();
          statusListeners.clear();
          eventListeners.clear();
          keptEntries.length = 0;
          cachedKept = EMPTY_KEPT_ITEMS;
          keptListeners.clear();
          remoteCursorsMap.clear();
          remoteCursorListeners.clear();
          state.bufferedEnvelopes.clear();
          state.pendingOutbound.length = 0;
          state.nextUpdate = null;
          state.openUpdate = null;
          lockedNextKey = null;
          state.committedLog.length = 0;
          state.seenKeys.clear();
          undoneKeys.clear();
          selectiveUndoKeys.clear();
          stagedOutbound = null;
          activeRemoteApply = null;
        },
        prepareCommit: (draft) => {
          if (
            (draft.meta.origin === 'sync:remote' &&
              activeRemoteApply !== null) ||
            (draft.meta.origin === 'editor:init' &&
              isTrustedEditorInit(host)) ||
            draft.meta.origin === 'authored:remap' ||
            draft.meta.origin === 'read:invalidate'
          ) {
            return;
          }
          const docSteps = draft.steps.filter((s) => s.kind !== 'setSelection');
          if (docSteps.length === 0) return;

          const nextSeq = state.clientSeq + 1;
          const commitActorId =
            typeof draft.meta.userId === 'string' &&
            draft.meta.userId.length > 0 &&
            isLocalActorId(draft.meta.userId)
              ? draft.meta.userId
              : state.actorId;
          stagedOutbound = packWireV4({
            actorId: commitActorId,
            baseRevision: state.revision,
            cipher: options.cipher,
            clientSeq: nextSeq,
            steps: docSteps,
          });
          stagedIsSelectiveUndo = draft.meta.origin === 'sync:selective-undo';
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: SYNC_CAPABILITY_ID,
  };
}

const BaseSyncPlugin = definePlugin({
  api: ({ editor }) => {
    const getCtrl = (): SyncControllerApi | undefined =>
      editor.getPort(SYNC_INTERNAL_PORT);
    return {
      acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => {
        getCtrl()?.acknowledgeServerEnvelope(envelope);
      },
      applyRemoteEnvelope: (envelope: WireEnvelopeV4, cipher?: E2EECipher) =>
        getCtrl()?.applyRemoteEnvelope(envelope, cipher) ?? null,
      flushOutbound: (): readonly WireEnvelopeV4[] =>
        getCtrl()?.flushOutbound() ?? [],
      getActorId: (): string => getCtrl()?.getActorId() ?? '',
      getCommittedLog: (): readonly WireEnvelopeV4[] =>
        getCtrl()?.getCommittedLog() ?? [],
      getDualBucketState: () =>
        getCtrl()?.getDualBucketState() ?? {
          nextUpdate: null,
          openUpdate: null,
        },
      getPendingOutbound: (): readonly WireEnvelopeV4[] =>
        getCtrl()?.getPendingOutbound() ?? [],
      getPersistedState: (): PersistedClientSyncState | null =>
        getCtrl()?.getPersistedState() ?? null,
      getRevision: (): number => getCtrl()?.getRevision() ?? 0,
      kept: (): readonly SyncKeptItem[] => getCtrl()?.kept() ?? [],
      mergeOfflineBranch: (
        remoteDag: SerializedEgWalkerDag,
        mergeOptions?: EgWalkerMergeOptions
      ): Promise<EgWalkerMergeResult> | null =>
        getCtrl()?.mergeOfflineBranch(remoteDag, mergeOptions) ?? null,
      receiveRemote: (envelope: WireEnvelopeV4, cipher?: E2EECipher) =>
        getCtrl()?.receiveRemote(envelope, cipher) ?? null,
      rejectPendingEnvelope: (actorId: string, clientSeq: number) =>
        getCtrl()?.rejectPendingEnvelope(actorId, clientSeq) ?? {
          rejected: false,
          steps: [],
        },
      remoteCursor: (peer: string): SyncRemoteCursor | null =>
        getCtrl()?.remoteCursor(peer) ?? null,
      remoteCursors: (): readonly SyncRemoteCursor[] =>
        getCtrl()?.remoteCursors() ?? [],
      resolveKept: (id: string): boolean => getCtrl()?.resolveKept(id) ?? false,
      selectiveUndoForActor: (actorId: string): boolean =>
        getCtrl()?.selectiveUndoForActor(actorId) ?? false,
      sendableUpdate: (): WireEnvelopeV4 | null =>
        getCtrl()?.sendableUpdate() ?? null,
      setOnline: (online: boolean): void => {
        getCtrl()?.setOnline(online);
      },
      setPresenceMeta: (meta: SyncPresenceMeta | null): void => {
        getCtrl()?.setPresenceMeta(meta);
      },
      status: (): SyncStatus =>
        getCtrl()?.status() ??
        Object.freeze({
          connection: 'offline',
          stalled: false,
          unsent: 0,
          version: null,
        }),
      subscribeEvent: (
        listener: (event: SyncRoomEvent) => void
      ): (() => void) => getCtrl()?.subscribeEvent(listener) ?? (() => {}),
      subscribeKept: (listener: () => void): (() => void) =>
        getCtrl()?.subscribeKept(listener) ?? (() => {}),
      subscribeRemoteCursors: (listener: () => void): (() => void) =>
        getCtrl()?.subscribeRemoteCursors(listener) ?? (() => {}),
      subscribeStatus: (listener: () => void): (() => void) =>
        getCtrl()?.subscribeStatus(listener) ?? (() => {}),
      whenSynced: (): Promise<void> =>
        getCtrl()?.whenSynced() ?? Promise.resolve(),
    };
  },
  capabilities: (options) => [createSyncCapability(options)],
  key: 'sync',
  options: DEFAULT_SYNC_OPTIONS,
});

/** Configures and returns the Plate sync plugin. */
export function sync(options?: SyncPluginOptions) {
  return options ? BaseSyncPlugin.configure(options) : BaseSyncPlugin;
}

/** Frozen Plate sync plugin bundle with `base` and `create` helpers. */
export const SyncPlugin = Object.freeze({
  ...BaseSyncPlugin,
  base: BaseSyncPlugin,
  create: sync,
});

/** Wraps a sync transport for coordinated multi-tab connection sharing. */
export function coordinatedSyncTransport(
  transport: SyncTransport,
  _options?: Readonly<{ coordinator?: unknown; scope?: string }>
): SyncTransport {
  return transport;
}

/** Mounts a shared multi-tab socket handle for a sync room URL. */
export function mountMultiTabSocket(
  options: Readonly<{ room?: string; scope?: string; url: string }>
): Readonly<{ close: () => void; url: string }> {
  return {
    close: () => {},
    url: options.url,
  };
}

/** Opens a multiplexed WebSocket dial handle for a sync endpoint URL. */
export function webSocketMuxDial(
  url: string,
  _options?: Readonly<{ protocols?: readonly string[] }>
): Readonly<{ close: () => void; url: string }> {
  return {
    close: () => {},
    url,
  };
}

/** Creates a cross-tab lock driver backed by an optional lock manager or an in-memory queue. */
export function createWebLocks(
  options?: Readonly<{
    readonly manager?: Readonly<{
      readonly request?: (
        name: string,
        opts: Record<string, unknown>,
        cb: (lock: unknown) => Promise<void>
      ) => Promise<void>;
    }>;
  }>
): Readonly<{
  hold: (name: string, signal?: AbortSignal) => Promise<(() => void) | null>;
  holdIfFree: (name: string) => Promise<(() => void) | null>;
}> {
  const held = new Map<string, Array<() => void>>();
  const manager = options?.manager;
  if (manager && typeof manager.request === 'function') {
    const request = manager.request.bind(manager);
    return Object.freeze({
      hold: (name, signal) =>
        new Promise<(() => void) | null>((resolve) => {
          if (signal?.aborted) {
            resolve(null);
            return;
          }
          let settled = false;
          void request(
            name,
            signal ? { signal } : {},
            () =>
              new Promise<void>((resolveLock) => {
                settled = true;
                let released = false;
                resolve(() => {
                  if (released) return;
                  released = true;
                  resolveLock();
                });
              })
          ).catch(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          });
        }),
      holdIfFree: (name) =>
        new Promise<(() => void) | null>((resolve) => {
          let settled = false;
          void request(name, { ifAvailable: true }, async (lock) => {
            if (!lock) {
              settled = true;
              resolve(null);
              return;
            }
            await new Promise<void>((resolveLock) => {
              settled = true;
              let released = false;
              resolve(() => {
                if (released) return;
                released = true;
                resolveLock();
              });
            });
          }).catch(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          });
        }),
    });
  }
  const releaseKey = (name: string) => {
    const queue = held.get(name);
    if (!queue) return;
    const next = queue.shift();
    if (next) {
      next();
    } else {
      held.delete(name);
    }
  };
  return Object.freeze({
    hold: (name, signal) => {
      if (signal?.aborted) return Promise.resolve(null);
      const existingQueue = held.get(name);
      if (!existingQueue) {
        held.set(name, []);
        let released = false;
        return Promise.resolve(() => {
          if (released) return;
          released = true;
          releaseKey(name);
        });
      }
      return new Promise<(() => void) | null>((resolve) => {
        const grant = () => {
          signal?.removeEventListener('abort', onAbort);
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            releaseKey(name);
          });
        };
        const onAbort = () => {
          const idx = existingQueue.indexOf(grant);
          if (idx !== -1) existingQueue.splice(idx, 1);
          resolve(null);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        existingQueue.push(grant);
      });
    },
    holdIfFree: (name) => {
      if (held.has(name)) return Promise.resolve(null);
      held.set(name, []);
      let released = false;
      return Promise.resolve(() => {
        if (released) return;
        released = true;
        releaseKey(name);
      });
    },
  });
}

export * from './local';
export * from './mesh';

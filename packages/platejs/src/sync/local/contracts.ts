import {
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type DocumentValue,
  type Editor,
  HOOK_ON_COMMIT,
  isSafeObjectKey,
  type PluginHandle,
  type PluginNode,
  provide,
  sameValue,
  type SessionHost,
  valueGet,
} from '../../core';
import { validateSharedStateRecords } from '../../core/persistence';
import { isTrustedEditorInit } from '../../core/trusted-remote';
import { LOCAL_SYNC_INTERNAL_PORT } from '../api';
import { buildDocumentDiffSteps } from '../ot';
import {
  BlindRelayCore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  mapRelayErrorToFailure,
} from './blind-relay-core';
import { cmpStr, createAsyncQueue, UTF8_DECODER, UTF8_ENCODER } from './crypto';
import {
  type BlindRelay,
  type BlindRelayEpochResult,
  type BlindRelayEvent,
  type BlindRelayOptions,
  type BlindRelayPublishResult,
  type BlindRelayTransport,
  decryptEnvelope,
  type DeviceIdentity,
  type E2eeMemberInput,
  type EncryptedEnvelope,
  encryptEnvelope,
  type KeyEpochId,
  type KeyEpochRecord,
  type LaggingWriterSummary,
  rotateKeyEpoch,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  type UnreadableEnvelope,
  unwrapEpochKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
  type VerifyKeyEpochGraphResult,
  type VersionVector,
} from './e2ee';
import { compareEpochsByDepth, type E2eeMemberRole } from './ratchet-geometry';
import { memoryStorageAdapter } from './storage-adapters';

/** A stored oplog chunk could not be decoded or admitted. */
export class LocalSyncError extends Error {
  readonly code: 'invalid-payload';

  constructor(code: 'invalid-payload', message: string) {
    super(message);
    this.code = code;
    this.name = 'LocalSyncError';
  }
}

/** Strategy for handling concurrent edits when importing offline oplog updates. */
export type ColdMergeStrategy = 'auto' | 'keep-conflicts';

/** Unique identifier for a local-first peer writing to an oplog. */
export type PeerId = string;

/** Globally unique operation identifier pairing a peer ID with a counter. */
export interface OpId {
  readonly counter: number;
  readonly peer: PeerId;
}

/** Causal frontier represented as the set of latest operation IDs. */
export type Frontiers = readonly OpId[];

/** Contiguous range of operation counters authored by a single peer. */
export interface OpSpan {
  readonly end: number;
  readonly peer: PeerId;
  readonly start: number;
}

/** Export format selector for serializing local oplog updates or snapshots. */
export type OplogExportMode =
  | Readonly<{ flushedOnly?: boolean; from?: VersionVector; mode: 'update' }>
  | Readonly<{ mode: 'updates-in-range'; spans: readonly OpSpan[] }>
  | Readonly<{ mode: 'snapshot' }>
  | Readonly<{ frontiers?: Frontiers; mode: 'shallow-snapshot' }>;

/** Policy controlling signature verification when importing local oplog payloads. */
export type OplogSignaturePolicy =
  | 'accept-all'
  | 'require-valid'
  | 'verify-if-present';

/** Options controlling merge strategy, conflict resolutions, and verification during oplog import. */
export interface OplogImportOptions {
  readonly markFlushed?: boolean;
  readonly maskRevoked?: boolean;
  readonly resolutions?: Readonly<Record<string, string>>;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly strategy?: ColdMergeStrategy;
}

/** Outcome returned after importing a batch of local oplog payloads. */
export type OplogImportResult =
  | Readonly<{
      appliedCount: number;
      document: DocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'imported';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: DocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'noop';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: DocumentValue;
      frontiers: Frontiers;
      missingDeps: Frontiers;
      pendingCount: number;
      status: 'pending';
      versionVector: VersionVector;
    }>
  | Readonly<{
      conflicts: readonly unknown[];
      document: DocumentValue;
      frontiers: Frontiers;
      mergeBase: DocumentValue;
      pendingCount: number;
      remoteDocument: DocumentValue;
      status: 'conflict';
      versionVector: VersionVector;
    }>
  | Readonly<{ message: string; status: 'invalid' }>;

/** Options controlling full or shallow compaction of a local oplog. */
export interface OplogCompactOptions {
  readonly frontiers?: Frontiers;
  readonly shallow?: boolean;
}

/** Summary of compacted snapshot keys and pruned chunks from oplog compaction. */
export interface OplogCompactResult {
  readonly frontiers: Frontiers;
  readonly removedKeys: readonly StorageKey[];
  readonly shallow: boolean;
  readonly snapshotKey: StorageKey;
}

/** End-to-end encryption configuration for a local-first oplog or plugin. */
export interface LocalE2eeConfig {
  readonly identity: DeviceIdentity;
  readonly initialEpochs: readonly [KeyEpochRecord, ...KeyEpochRecord[]];
  readonly maxEnvelopeBytes?: number;
  readonly relay?: BlindRelayTransport;
  readonly retentionBucket?: string;
  readonly spaceId: string;
  readonly trustedGenesisEpochId: KeyEpochId;
  readonly useShreddableDek?: boolean;
}

/** Configuration options for creating a standalone `LocalOplog` instance. */
export interface CreateLocalOplogOptions {
  readonly compactAfterOps?: number;
  readonly createEditor?: (initialValue?: DocumentValue) => Editor;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly editor?: Editor;
  readonly initialValue?: DocumentValue;
  readonly maxChunkBytes?: number;
  readonly mergeStrategy?: ColdMergeStrategy;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage?: StorageAdapter;
}

/** Local-first document oplog supporting persistence, compaction, export, and import. */
export interface LocalOplog {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly destroy: () => void;
  readonly document: () => DocumentValue;
  readonly export: (mode: OplogExportMode) => Promise<Uint8Array>;
  readonly flush: () => Promise<void>;
  readonly frontiers: () => Frontiers;
  readonly importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  readonly load: () => Promise<
    | { readonly document: DocumentValue; readonly status: 'loaded' }
    | { readonly status: 'empty' }
  >;
  readonly mergeCold: (options: {
    readonly base: DocumentValue;
    readonly remote: DocumentValue;
    readonly strategy?: ColdMergeStrategy;
  }) => OplogImportResult;
  readonly versionVector: () => VersionVector;
}

/** Membership and key rotation options when merging concurrent E2EE epochs. */
export interface MergeEpochsOptions {
  readonly addMembers?: readonly E2eeMemberInput[];
  readonly createdAt?: number;
  readonly revokeDeviceIds?: readonly string[];
  readonly revokedCutoff?: VersionVector;
  readonly rotateLeafKeys?: Readonly<Record<string, string>>;
  readonly updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
}

/** Reactive status snapshot exposed by the local sync plugin. */
export type LocalSyncStatus = Readonly<{
  activeEpochId: KeyEpochId | null;
  conflictCount: number;
  frontiers: Frontiers;
  headEpochIds: readonly KeyEpochId[];
  laggingWriterCount: number;
  needsEpochMerge: boolean;
  pendingDepsCount: number;
  unreadableCount: number;
}> &
  (
    | Readonly<{ error?: undefined; phase: 'hydrating' | 'ready' }>
    | Readonly<{ error: Error; phase: 'error' }>
  );

/** Configuration options for `LocalSyncPlugin`. */
export interface LocalSyncPluginOptions {
  readonly autoMergeEpochs?: boolean;
  readonly compactAfterOps?: number;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly mergeStrategy?: ColdMergeStrategy;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage: StorageAdapter;
}

/** Unresolved merge conflict recorded during offline local oplog import. */
export interface LocalSyncConflict {
  readonly base?: unknown;
  readonly id: string;
  readonly kind: 'property' | 'record' | 'root' | 'structure' | 'text-overlap';
  readonly local?: unknown;
  readonly path: readonly number[];
  readonly remote?: unknown;
  readonly summary?: string;
  readonly [key: string]: unknown;
}

/** Public editor API exposed by `LocalSyncPlugin` for local-first sync operations. */
export interface LocalSyncApi {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly conflicts: () => readonly LocalSyncConflict[];
  readonly export: (mode: OplogExportMode) => Promise<Uint8Array>;
  readonly flush: () => Promise<void>;
  readonly frontiers: () => Frontiers;
  readonly importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  readonly laggingWriters: () => readonly LaggingWriterSummary[];
  readonly mergeEpochs: (
    options?: MergeEpochsOptions
  ) => Promise<KeyEpochRecord | null>;
  readonly resolveConflicts: (
    resolutions: Readonly<Record<string, unknown>>
  ) => Promise<void>;
  readonly rotateEpoch: (record: KeyEpochRecord) => Promise<void>;
  readonly status: () => LocalSyncStatus;
  readonly subscribe: (listener: () => void) => () => void;
  readonly unreadable: () => readonly UnreadableEnvelope[];
  readonly versionVector: () => VersionVector;
  readonly whenReady: () => Promise<void>;
}

/** Creates an in-process blind relay storing and validating encrypted epochs and envelopes. */
export function createBlindRelay(options: BlindRelayOptions = {}): BlindRelay {
  const core = new BlindRelayCore({
    ...options,
    store: options.storage
      ? createStorageAdapterRelayStore(options.storage)
      : createMemoryRelayStore(),
  });
  const listeners = new Map<string, Set<(ev: BlindRelayEvent) => void>>();
  const sk = (s: string, d: string) =>
    `${JSON.stringify(s)}:${JSON.stringify(d)}`;
  const emit = (k: string, ev: BlindRelayEvent) => {
    for (const l of listeners.get(k) ?? []) l(ev);
  };

  return {
    listEnvelopes: (s, d, o) => core.listEnvelopes(sk(s, d), o),
    listEpochs: (s, d) => core.getEpochs(sk(s, d)),
    publishEnvelope: async (env) => {
      const k = sk(env?.spaceId ?? '', env?.docId ?? '');
      try {
        const r = await core.appendEnvelopeWithAudit(k, env);
        const id = `env-${r.seq}`;
        emit(k, { envelope: r.envelope, id, type: 'envelope' });
        return { audit: r.audit, envelopeId: id, ok: true };
      } catch (error) {
        return mapRelayErrorToFailure<
          Extract<BlindRelayPublishResult, { readonly ok: false }>['reason']
        >(error);
      }
    },
    publishEpoch: async (rec) => {
      const k = sk(rec?.spaceId ?? '', rec?.docId ?? '');
      try {
        const r = await core.appendEpochWithResult(k, rec);
        if (r.inserted) emit(k, { record: r.epoch, type: 'epoch' });
        return {
          hasConcurrentHeads: r.hasConcurrentHeads,
          headEpochIds: r.headEpochIds,
          ok: true,
        };
      } catch (error) {
        return mapRelayErrorToFailure<
          Extract<BlindRelayEpochResult, { readonly ok: false }>['reason']
        >(error);
      }
    },
    subscribe: (s, d, l) => {
      const k = sk(s, d);
      let set = listeners.get(k);
      if (!set) {
        set = new Set();
        listeners.set(k, set);
      }
      set.add(l);
      return () => {
        set?.delete(l);
        if (!set?.size) listeners.delete(k);
      };
    },
  };
}

/** Creates a scoped in-memory `BlindRelayTransport` backed by a `BlindRelay`. */
export function loopbackBlindRelayTransport(
  relay: BlindRelay,
  { docId, spaceId }: Readonly<{ docId: string; spaceId: string }>
): BlindRelayTransport {
  return {
    listEnvelopes: (o) => relay.listEnvelopes(spaceId, docId, o),
    listEpochs: () => relay.listEpochs(spaceId, docId),
    publishEnvelope: (e) => relay.publishEnvelope(e),
    publishEpoch: (r) => relay.publishEpoch(r),
    subscribe: (l) => relay.subscribe(spaceId, docId, l),
  };
}

type OplogState = Readonly<{
  counter: number;
  doc: DocumentValue;
  vv: VersionVector;
}>;
type StoredFrame = Readonly<{
  doc: DocumentValue;
  frontiers: Frontiers;
  kind: 'snapshot' | 'update';
  peer: PeerId;
  seq: number;
  versionVector: VersionVector;
}>;

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;
const isInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const noop = () => undefined;
const ENV_STR = [
  'ciphertext',
  'docId',
  'epochId',
  'iv',
  'sig',
  'spaceId',
] as const;

const isEnvLike = (v: unknown): v is EncryptedEnvelope =>
  isRec(v) &&
  v.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
  ENV_STR.every((k) => typeof v[k] === 'string');
const isDocLike = (v: unknown): v is DocumentValue =>
  isRec(v) && Array.isArray(v.children);
const isFrame = (v: unknown): v is StoredFrame =>
  isRec(v) &&
  (v.kind === 'snapshot' || v.kind === 'update') &&
  isDocLike(v.doc);

const vvSeq = (v: VersionVector | undefined, k: string): number =>
  v && isSafeObjectKey(k) && Object.hasOwn(v, k) && isInt(v[k]) ? v[k] : 0;

function mergeVv(target: Record<string, number>, inc?: VersionVector) {
  if (!inc) return;
  for (const [p, c] of Object.entries(inc)) {
    if (isSafeObjectKey(p) && isInt(c) && c > vvSeq(target, p)) target[p] = c;
  }
}

function vvDominates(
  inc: VersionVector | undefined,
  loc: Readonly<Record<string, number>>,
  strict: boolean
): boolean {
  if (!inc) return false;
  let hasIn = false;
  for (const [p, c] of Object.entries(inc)) {
    if (!isSafeObjectKey(p)) continue;
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) return false;
    if (c > 0) hasIn = true;
    if (c > vvSeq(loc, p)) return false;
  }
  return strict
    ? Object.entries(loc).some(
        ([p, c]) =>
          isSafeObjectKey(p) &&
          typeof c === 'number' &&
          c > 0 &&
          c > vvSeq(inc, p)
      )
    : hasIn ||
        Object.entries(loc).some(
          ([p, c]) => isSafeObjectKey(p) && typeof c === 'number' && c > 0
        );
}

const chunkSeq = (c: StorageChunk): number => {
  const last = c.key.at(-1) ?? '';
  const i = last.lastIndexOf(':');
  const n = i === -1 ? 0 : Number.parseInt(last.slice(i + 1), 10);
  return Number.isSafeInteger(n) ? n : 0;
};

function mergeColdFields(
  base: DocumentValue,
  local: DocumentValue,
  remote: DocumentValue,
  conflicts: LocalSyncConflict[]
): DocumentValue {
  const mergeMap = <T>(
    kind: LocalSyncConflict['kind'],
    b: Readonly<Record<string, T>> = {},
    l: Readonly<Record<string, T>> = {},
    r: Readonly<Record<string, T>> = {},
    col?: string
  ) => {
    const res = new Map(Object.entries(l));
    for (const k of new Set([...Object.keys(b), ...Object.keys(r)])) {
      const o = Object.hasOwn(b, k) ? b[k] : undefined;
      const v = Object.hasOwn(r, k) ? r[k] : undefined;
      const c = res.get(k);
      if (sameValue(v, o) || sameValue(v, c)) continue;
      if (!sameValue(c, o)) {
        conflicts.push({
          base: o,
          id: JSON.stringify([kind, col, k]),
          kind,
          local: c,
          path: [],
          remote: v,
        });
      } else if (v === undefined) res.delete(k);
      else res.set(k, v);
    }
    return Object.fromEntries(res);
  };
  const meta = mergeMap('property', base.meta, local.meta, remote.meta);
  const roots = mergeMap('root', base.roots, local.roots, remote.roots);
  const recs = new Map(Object.entries(local.records ?? {}));
  for (const name of new Set([
    ...Object.keys(base.records ?? {}),
    ...Object.keys(remote.records ?? {}),
  ])) {
    if (!isSafeObjectKey(name)) continue;
    const e = mergeMap(
      'record',
      base.records?.[name],
      local.records?.[name],
      remote.records?.[name],
      name
    );
    if (Object.keys(e).length) recs.set(name, e);
    else recs.delete(name);
  }
  return {
    children: local.children,
    ...(Object.keys(meta).length ? { meta } : {}),
    ...(recs.size ? { records: Object.fromEntries(recs) } : {}),
    ...(Object.keys(roots).length ? { roots } : {}),
  };
}

function mergeBlocks(
  base: DocumentValue,
  localDoc: DocumentValue,
  remoteDoc: DocumentValue
): readonly [LocalSyncConflict[], DocumentValue] {
  type Block = DocumentValue['children'][number];
  type BKey = string | number;
  const idx = (doc: DocumentValue) => {
    const m = new Map<BKey, Block>();
    doc.children.forEach((b, i) => {
      const id = 'id' in b ? b.id : undefined;
      m.set(typeof id === 'string' && id && !m.has(id) ? id : i, b);
    });
    return m;
  };
  const orig = idx(base);
  const loc = idx(localDoc);
  const rem = idx(remoteDoc);
  const lOrd = [...loc.keys()];
  const rOrd = [...rem.keys()];
  const ord = sameValue(lOrd, [...orig.keys()]) ? rOrd : lOrd;
  const prim = new Set(ord);
  const before = new Map<BKey, BKey[]>();
  let pend: BKey[] = [];
  for (const k of ord === lOrd ? rOrd : lOrd) {
    if (!prim.has(k)) pend.push(k);
    else if (pend.length) {
      before.set(k, pend);
      pend = [];
    }
  }
  const conflicts: LocalSyncConflict[] = [];
  const children: Block[] = [];
  for (const k of [
    ...ord.flatMap((ok) => [...(before.get(ok) ?? []), ok]),
    ...pend,
  ]) {
    const ln = loc.get(k);
    const rn = rem.get(k);
    const bn = orig.get(k);
    if (sameValue(ln, rn)) {
      if (ln !== undefined) children.push(cloneValue(ln));
      continue;
    }
    const lc = !sameValue(ln, bn);
    const rc = !sameValue(rn, bn);
    if (lc && rc) {
      const i = children.length;
      conflicts.push({
        base: cloneValue(bn),
        branchValue: cloneValue(rn),
        id: `conflict:${i}:${k}`,
        kind: 'text-overlap',
        local: cloneValue(ln),
        parentValue: cloneValue(ln),
        path: [i],
        reason: 'Concurrent edits to the same block',
        remote: cloneValue(rn),
      });
      if (ln !== undefined) children.push(cloneValue(ln));
    } else if (rc) {
      if (rn !== undefined) children.push(cloneValue(rn));
    } else if (ln !== undefined) {
      children.push(cloneValue(ln));
    }
  }
  return [
    conflicts,
    { ...localDoc, children: children.length ? children : localDoc.children },
  ];
}

interface InternalOplog extends LocalOplog {
  readonly addEpochs: (
    records: readonly KeyEpochRecord[]
  ) => Promise<VerifiedKeyEpochGraph>;
  readonly applyResolvedDocument: (nextDoc: DocumentValue) => void;
  readonly getEpochs: () => readonly KeyEpochRecord[];
  readonly hydrateFromStorage: () => Promise<boolean>;
  readonly recordSessionCommit: (nextDoc: DocumentValue) => void;
  readonly reseedInitialDocument: (nextDoc: DocumentValue) => void;
}

function createInternalLocalOplog(
  options: CreateLocalOplogOptions,
  host?: SessionHost
): InternalOplog {
  const storage = options.storage ?? memoryStorageAdapter();
  const ns = options.namespace ?? 'oplog';
  const { docId } = options;
  const peer = options.peerId ?? options.e2ee?.identity.deviceId ?? 'local';
  const readLive = (): DocumentValue | undefined =>
    host
      ? host.getValue()
      : options.editor
        ? valueGet(options.editor)
        : undefined;
  let currentDoc: DocumentValue = cloneValue(
    options.initialValue ??
      readLive() ?? { children: [{ children: [{ text: '' }], type: 'p' }] }
  );
  const validateDoc = (doc: DocumentValue) => {
    if (!isDocLike(doc)) {
      throw new LocalSyncError('invalid-payload', 'Invalid document');
    }
    validateSharedStateRecords(doc.records);
    options.editor?.state.schema.assertDocument(doc, { unknown: 'preserve' });
  };
  validateDoc(currentDoc);

  let initial: OplogState = { counter: 0, doc: cloneValue(currentDoc), vv: {} };
  let base: Pick<OplogState, 'doc' | 'vv'> = initial;
  let flushed = initial;
  let counter = 0;
  let storageSeq = 0;
  let localCommits = 0;
  let destroyed = false;
  let adopting = false;
  const pendingRelay: EncryptedEnvelope[] = [];
  const vv: Record<string, number> = {};
  const epochs: KeyEpochRecord[] = options.e2ee
    ? [...options.e2ee.initialEpochs]
    : [];
  const enqueueOp = createAsyncQueue();
  const snapKey: StorageKey = [ns, docId, 'snapshot'];
  const opsPrefix: StorageKey = [ns, docId, 'ops'];
  const { e2ee } = options;
  const e2eeScope = e2ee
    ? {
        docId,
        spaceId: e2ee.spaceId,
        trustedGenesisEpochId: e2ee.trustedGenesisEpochId,
      }
    : null;

  const adopt = (target: DocumentValue) => {
    const live = readLive();
    if (!live) return;
    const steps = buildDocumentDiffSteps(live, target);
    if (!steps.length) return;
    adopting = true;
    try {
      const m = { merge: false, origin: 'local-sync:hydrate', save: false };
      if (host) host.applySteps(steps, m);
      else options.editor?.applySteps(steps, m);
    } finally {
      adopting = false;
    }
  };

  const frontiersOf = (v: VersionVector = vv): Frontiers =>
    Object.entries(v)
      .filter(([, c]) => c > 0)
      .map(([p, c]) => ({ counter: c, peer: p }));

  const concWinner = (l: VersionVector, inc: VersionVector) => {
    let first: 'local' | 'remote' | undefined;
    for (const id of [
      ...new Set([...Object.keys(l), ...Object.keys(inc)]),
    ].sort()) {
      const d = vvSeq(l, id) - vvSeq(inc, id);
      if (!d) continue;
      const w = d > 0 ? 'local' : 'remote';
      if (first && w !== first) return first;
      first = w;
    }
    return undefined;
  };

  const verifyEpochs = (
    cands: readonly KeyEpochRecord[]
  ): Promise<VerifyKeyEpochGraphResult> =>
    e2eeScope
      ? verifyKeyEpochGraph(cands, e2eeScope)
      : Promise.resolve({ message: 'No E2EE', ok: false, reason: 'invalid' });

  const liveState = (): OplogState => ({
    counter,
    doc: cloneValue(readLive() ?? currentDoc),
    vv: { ...vv },
  });

  const exportState = (mode: OplogExportMode): OplogState => {
    if (mode.mode === 'update' && mode.flushedOnly) return flushed;
    const req =
      mode.mode === 'shallow-snapshot'
        ? mode.frontiers
        : mode.mode === 'updates-in-range'
          ? mode.spans.map(({ end, peer: w, start }) => {
              if (start !== 1) {
                throw new RangeError('Partial spans unavailable');
              }
              return { counter: end, peer: w };
            })
          : undefined;
    if (!req) return liveState();
    const eq = (v: VersionVector) =>
      req.length === Object.keys(v).length &&
      new Set(req.map((i) => i.peer)).size === req.length &&
      req.every((i) => i.counter > 0 && vvSeq(v, i.peer) === i.counter);
    if (eq(flushed.vv)) return flushed;
    if (eq(vv)) return liveState();
    throw new RangeError('History unavailable');
  };

  const encodeFrame = async (
    kind: 'snapshot' | 'update',
    st: OplogState
  ): Promise<Uint8Array> => {
    const plain = UTF8_ENCODER.encode(
      JSON.stringify({
        doc: st.doc,
        frontiers: frontiersOf(st.vv),
        kind,
        peer,
        seq: st.counter,
        versionVector: st.vv,
      } satisfies StoredFrame)
    );
    if (!e2ee || !e2eeScope) return plain;
    if (!epochs.length) throw new Error('No key epochs');
    const v = await verifyEpochs(epochs);
    if (!v.ok) throw new Error(v.message);
    if (!v.safeWriteHead) throw new Error('Concurrent heads');
    const u = await unwrapEpochKey(v.safeWriteHead, e2ee.identity, {
      expectedDocId: docId,
      expectedSpaceId: e2eeScope.spaceId,
      trustedGenesisEpochId: e2eeScope.trustedGenesisEpochId,
      verifiedGraph: v,
    });
    if (!u.ok || u.role === 'read') throw new Error('Cannot encrypt frame');
    return UTF8_ENCODER.encode(
      JSON.stringify(
        await encryptEnvelope({
          docId,
          epochKey: u.epochKey,
          epochRecord: v.safeWriteHead,
          identity: e2ee.identity,
          kind: kind === 'snapshot' ? 'snap' : 'inc',
          plaintext: plain,
          spaceId: e2eeScope.spaceId,
        })
      )
    );
  };

  const parseJson = (b: Uint8Array): unknown => {
    try {
      return JSON.parse(UTF8_DECODER.decode(b));
    } catch {
      return undefined;
    }
  };

  type Decoded = Readonly<{
    doc: DocumentValue;
    frameKind?: 'snapshot' | 'update';
    peer?: string;
    revoked?: true;
    seq?: number;
    vv?: VersionVector;
    writer?: string;
  }>;

  const decodePayload = async (
    payload: Uint8Array,
    activeVv: Readonly<Record<string, number>>
  ): Promise<readonly [true, Decoded] | readonly [false, string]> => {
    let raw = parseJson(payload);
    if (raw === undefined) return [false, 'Malformed payload'];
    let writer: string | undefined;
    let cutoff: VersionVector | undefined;

    if (e2ee && e2eeScope) {
      if (!isEnvLike(raw)) return [false, 'Unencrypted payload under E2EE'];
      const v = await verifyEpochs(epochs);
      const dec = await decryptEnvelope({
        allowRevokedWithCutoff: true,
        envelope: raw,
        epochs,
        expectedDocId: docId,
        expectedSpaceId: e2eeScope.spaceId,
        identity: e2ee.identity,
        trustedGenesisEpochId: e2eeScope.trustedGenesisEpochId,
        ...(v.ok ? { verifiedGraph: v } : {}),
      });
      if (!dec.ok) return [false, `Decrypt failed: ${dec.reason}`];
      writer = raw.writerDeviceId;
      cutoff = dec.revokedCutoff;
      raw = parseJson(dec.plaintext);
      if (raw === undefined) return [false, 'Malformed decrypted payload'];
    } else if (isEnvLike(raw)) {
      return [false, 'Encrypted payload without E2EE'];
    }

    const obj = raw;
    if (isEnvLike(obj)) return [false, 'Nested envelopes forbidden'];
    const docCand = isFrame(obj) ? obj.doc : isDocLike(obj) ? obj : null;
    if (docCand) {
      try {
        validateDoc(docCand);
      } catch (error) {
        return [false, error instanceof Error ? error.message : String(error)];
      }
    }
    if (!isFrame(obj)) {
      return writer !== undefined || cutoff
        ? [false, 'Expected structured frame']
        : isDocLike(obj)
          ? [true, { doc: cloneValue(obj) }]
          : [false, 'Unsupported payload'];
    }
    if (writer !== undefined && (obj.peer !== writer || !isInt(obj.seq))) {
      return [false, 'Invalid E2EE frame'];
    }
    if (cutoff && writer) {
      const lim = Object.hasOwn(cutoff, writer) ? cutoff[writer] : 0;
      const badCtr = (p: string, c: number, chkCut: boolean) =>
        p === writer
          ? c > lim
          : c > vvSeq(activeVv, p) ||
            (chkCut && Object.hasOwn(cutoff, p) && c > cutoff[p]);
      if (
        lim <= 0 ||
        obj.peer !== writer ||
        !isInt(obj.seq) ||
        obj.seq < 1 ||
        obj.seq > lim ||
        obj.seq <= vvSeq(activeVv, writer) ||
        (obj.versionVector !== undefined &&
          (!isRec(obj.versionVector) ||
            Array.isArray(obj.versionVector) ||
            Object.entries(obj.versionVector).some(
              ([p, c]) => !isSafeObjectKey(p) || !isInt(c) || badCtr(p, c, true)
            ))) ||
        (obj.frontiers !== undefined &&
          (!Array.isArray(obj.frontiers) ||
            obj.frontiers.some(
              (f) =>
                !isRec(f) ||
                typeof f.peer !== 'string' ||
                !isSafeObjectKey(f.peer) ||
                !isInt(f.counter) ||
                badCtr(f.peer, f.counter, false)
            )))
      ) {
        return [false, 'Rejected revoked writer payload'];
      }
    }
    return [
      true,
      {
        doc: cloneValue(obj.doc),
        frameKind: obj.kind,
        peer: typeof obj.peer === 'string' ? obj.peer : undefined,
        ...(cutoff ? { revoked: true as const } : {}),
        seq: isInt(obj.seq) ? obj.seq : undefined,
        vv: obj.versionVector,
        ...(writer !== undefined ? { writer } : {}),
      },
    ];
  };

  const recordLocal = (nextDoc: DocumentValue) => {
    if (destroyed || adopting) return;
    currentDoc = cloneValue(nextDoc);
    counter += 1;
    localCommits += 1;
    vv[peer] = Math.max(vvSeq(vv, peer), counter);
  };

  const unsubEditor =
    !host && options.editor
      ? options.editor.subscribe((c) => {
          if (options.editor && c?.meta?.origin !== 'local-sync:hydrate') {
            recordLocal(valueGet(options.editor));
          }
        })
      : null;

  const baseRes = () => ({
    document: currentDoc,
    frontiers: frontiersOf(),
    pendingCount: 0,
    versionVector: { ...vv },
  });
  const noopRes = (): OplogImportResult => ({ ...baseRes(), status: 'noop' });

  const srcVec = (d: Decoded) => {
    const s = { ...d.vv };
    const w = d.writer ?? d.peer;
    if (w && isSafeObjectKey(w) && d.seq) s[w] = Math.max(vvSeq(s, w), d.seq);
    return s;
  };

  type Staged = {
    counter: number;
    readonly delta: Record<string, number>;
    readonly vv: Record<string, number>;
  };

  const runFrames = async (
    payloads: readonly Uint8Array[],
    mode: 'hydrate' | 'import',
    onApply: (
      dec: Decoded,
      doc: DocumentValue | undefined,
      writePeer: string,
      reencode: boolean,
      payload: Uint8Array,
      preVv: VersionVector,
      st: Staged
    ) => Promise<void> | void
  ): Promise<readonly [true, Staged] | readonly [false, string | null]> => {
    const st: Staged = { counter, delta: {}, vv: { ...vv } };
    const bump = (k: string, n: number) => {
      if (!isSafeObjectKey(k) || n <= 0) return;
      const m = Math.max(vvSeq(st.vv, k), n);
      st.vv[k] = m;
      st.delta[k] = Math.max(vvSeq(st.delta, k), m);
      if (k === peer && m > st.counter) st.counter = m;
    };
    const mergeIn = (inc?: VersionVector) => {
      mergeVv(st.vv, inc);
      mergeVv(st.delta, inc);
      st.counter = Math.max(st.counter, vvSeq(st.vv, peer));
    };

    for (const payload of payloads) {
      const dec = await decodePayload(payload, st.vv);
      if (destroyed) return [false, null];
      if (!dec[0]) return [false, dec[1]];
      const d = dec[1];
      const preVv = mode === 'import' ? { ...st.vv } : st.vv;
      let doc: DocumentValue | undefined = d.doc;
      let writePeer = peer;
      let reencode = false;

      const w = d.writer ?? d.peer;
      if (d.revoked && w) {
        const seq = d.seq ?? 0;
        if (seq <= vvSeq(st.vv, w)) {
          if (mode === 'import') return [false, 'Replayed revoked payload'];
          continue;
        }
        if (
          localCommits > 0 ||
          Object.entries(st.vv).some(([p, c]) => p !== w && c > 0)
        ) {
          doc = undefined;
        }
        bump(w, seq);
        writePeer = w;
      } else if (options.e2ee && d.writer) {
        const vw = d.writer;
        const wSeq = Math.max(d.seq ?? 0, vvSeq(d.vv, vw));
        const lSeq = vvSeq(st.vv, vw);
        const zDom =
          wSeq === 0 &&
          (lSeq > 0 ||
            Object.entries(st.vv).some(
              ([p, c]) => isSafeObjectKey(p) && c > 0
            ));
        const sDom = (wSeq > 0 && wSeq <= lSeq) || zDom;
        if (mode === 'import') {
          if (sDom || (wSeq === 0 && vvDominates(d.vv, st.vv, false))) continue;
          bump(vw, wSeq || 1);
        } else {
          const dom =
            vw === peer ? zDom || vvDominates(d.vv, st.vv, true) : sDom;
          if (vw === peer && d.frameKind === 'snapshot') mergeIn(d.vv);
          bump(vw, vw === peer ? wSeq : wSeq || 1);
          if (dom) doc = undefined;
        }
        writePeer = vw;
      } else {
        const src = srcVec(d);
        if (mode === 'import' && vvDominates(src, st.vv, false)) continue;
        if (mode === 'hydrate' && vvDominates(src, st.vv, true)) {
          doc = undefined;
        }
        mergeIn(src);
        reencode = mode === 'import';
      }

      await onApply(d, doc, writePeer, reencode, payload, preVv, st);
      if (destroyed) return [false, null];
    }
    return [true, st];
  };

  const hydrateCore = () =>
    enqueueOp(async () => {
      const empty = { hydrated: false as const };
      if (destroyed) return empty;
      const startCommits = localCommits;
      const [snap, chunks] = await Promise.all([
        storage.load(snapKey),
        storage.loadRange(opsPrefix),
      ]);
      if (destroyed) return empty;
      const sorted = [...chunks].sort(
        (a, b) =>
          chunkSeq(a) - chunkSeq(b) ||
          cmpStr(a.key.join('\0'), b.key.join('\0'))
      );
      const payloads = [...(snap ? [snap] : []), ...sorted.map((c) => c.data)];
      if (!payloads.length) return empty;

      let hydrated = false;
      let loaded: DocumentValue | null = null;
      const res = await runFrames(payloads, 'hydrate', (_d, doc) => {
        if (doc) loaded = doc;
        hydrated = true;
      });
      if (!res[0]) {
        if (res[1] === null) return empty;
        throw new LocalSyncError('invalid-payload', res[1]);
      }
      for (const c of sorted) storageSeq = Math.max(storageSeq, chunkSeq(c));
      mergeVv(vv, res[1].delta);
      counter = Math.max(counter, res[1].counter);
      if (hydrated && loaded) {
        flushed = { counter: res[1].counter, doc: loaded, vv: res[1].vv };
        if (localCommits === startCommits) {
          currentDoc = loaded;
          adopt(currentDoc);
        } else {
          const live = readLive();
          if (live) currentDoc = cloneValue(live);
        }
        base = flushed;
      }
      return hydrated
        ? { document: cloneValue(currentDoc), hydrated: true as const }
        : empty;
    });

  const oplog: InternalOplog = {
    addEpochs: async (records) => {
      if (!options.e2ee) throw new Error('E2EE not configured');
      const toAdd: KeyEpochRecord[] = [];
      for (const rec of records) {
        const ex = epochs.find((e) => e.epochId === rec.epochId);
        if (ex) {
          if (!sameValue(ex, rec)) throw new Error('Conflicting key epoch');
        } else {
          toAdd.push(rec);
        }
      }
      const v = await verifyEpochs([...epochs, ...toAdd]);
      if (!v.ok) throw new Error(v.message);
      epochs.push(...toAdd);
      return v;
    },
    applyResolvedDocument: (nextDoc) => {
      if (destroyed) return;
      const cloned = cloneValue(nextDoc);
      adopt(cloned);
      currentDoc = cloned;
      counter = Math.max(counter, vvSeq(vv, peer)) + 1;
      localCommits += 1;
      vv[peer] = Math.max(vvSeq(vv, peer), counter);
      base = { doc: cloned, vv: { ...vv } };
    },
    compact: (opts) =>
      enqueueOp(async () => {
        const out = (removedKeys: StorageKey[] = []) => ({
          frontiers: frontiersOf(),
          removedKeys,
          shallow: opts?.shallow ?? false,
          snapshotKey: snapKey,
        });
        if (destroyed) return out();
        const snap = liveState();
        const [ops, bytes] = await Promise.all([
          storage.loadRange(opsPrefix),
          encodeFrame('snapshot', snap),
        ]);
        if (destroyed) return out();
        await storage.save(snapKey, bytes);
        flushed = snap;
        const removed: StorageKey[] = [];
        for (const c of ops) {
          if (destroyed) break;
          await storage.remove(c.key);
          removed.push(c.key);
        }
        return out(removed);
      }),
    destroy: () => {
      destroyed = true;
      unsubEditor?.();
    },
    document: () => currentDoc,
    export: async (mode) =>
      encodeFrame(
        mode.mode === 'snapshot' || mode.mode === 'shallow-snapshot'
          ? 'snapshot'
          : 'update',
        exportState(mode)
      ),
    flush: () =>
      enqueueOp(async () => {
        if (destroyed) return;
        const startCommits = localCommits;
        const live = readLive();
        const nextDoc = live ? cloneValue(live) : currentDoc;
        const nextCtr = Math.max(counter, vvSeq(vv, peer)) + 1;
        const next = {
          counter: nextCtr,
          doc: nextDoc,
          vv: { ...vv, [peer]: nextCtr },
        };
        const bytes = await encodeFrame('update', next);
        if (destroyed) return;
        await storage.save(
          [
            ...opsPrefix,
            `${peer}:${String((storageSeq += 1)).padStart(12, '0')}`,
          ],
          bytes
        );
        if (destroyed) return;
        flushed = next;
        if (localCommits === startCommits) currentDoc = nextDoc;
        counter = nextCtr + (localCommits - startCommits);
        vv[peer] = counter;
        const relay = options.e2ee?.relay;
        if (relay) {
          const parsed = parseJson(bytes);
          if (isEnvLike(parsed)) pendingRelay.push(parsed);
          while (pendingRelay.length) {
            if (destroyed) break;
            try {
              const r = await relay.publishEnvelope(pendingRelay[0]);
              if (r && typeof r === 'object' && 'ok' in r && !r.ok) break;
              pendingRelay.shift();
            } catch {
              break;
            }
          }
        }
      }),
    frontiers: () => frontiersOf(),
    getEpochs: () => [...epochs],
    hydrateFromStorage: () => hydrateCore().then((r) => r.hydrated),
    importBatch: (payloads, importOptions) =>
      enqueueOp(async () => {
        if (destroyed) return noopRes();
        const strategy =
          importOptions?.strategy ?? options.mergeStrategy ?? 'auto';
        const startCommits = localCommits;
        const localSnap = cloneValue(readLive() ?? currentDoc);
        let stagedDoc = localSnap;
        let updated = false;
        const conflicts: LocalSyncConflict[] = [];
        let remoteDoc: DocumentValue | undefined;
        let stagedBase = base;
        let mergeBase = base.doc;
        let appliedCount = 0;
        const writes: Array<readonly [string, Uint8Array]> = [];

        const res = await runFrames(
          payloads,
          'import',
          async (d, doc, writePeer, reencode, payload, preVv, st) => {
            if (doc) {
              const inc = srcVec(d);
              const w = concWinner(preVv, inc);
              if (w) {
                mergeBase =
                  [flushed, stagedBase].find((s) =>
                    vvDominates(s.vv, inc, false)
                  )?.doc ?? initial.doc;
                const [cs, merged] =
                  strategy === 'auto' && w === 'remote'
                    ? mergeBlocks(mergeBase, doc, stagedDoc)
                    : mergeBlocks(mergeBase, stagedDoc, doc);
                if (strategy === 'keep-conflicts' && cs.length) {
                  conflicts.push(...cs);
                  remoteDoc = doc;
                }
                stagedDoc = merged;
              } else {
                stagedDoc = doc;
              }
              stagedBase = { doc, vv: inc };
              updated = true;
            }
            const wState = { counter: st.counter, doc: stagedDoc, vv: st.vv };
            const bytes = reencode
              ? await encodeFrame('update', wState)
              : payload;
            if (destroyed) return;
            writes.push([writePeer, bytes]);
            if (options.e2ee && doc && !sameValue(stagedDoc, doc)) {
              writes.push([peer, await encodeFrame('snapshot', wState)]);
            }
            appliedCount += 1;
          }
        );

        if (!res[0]) {
          return res[1] === null
            ? noopRes()
            : { message: res[1], status: 'invalid' };
        }

        if (writes.length) {
          const written: StorageKey[] = [];
          const rollback = async () => {
            for (let i = written.length - 1; i >= 0; i -= 1) {
              await storage.remove(written[i]).catch(noop);
            }
          };
          try {
            for (const [wp, b] of writes) {
              if (destroyed) break;
              const k: StorageKey = [
                ...opsPrefix,
                `${wp}:${String((storageSeq += 1)).padStart(12, '0')}`,
              ];
              await storage.save(k, b);
              written.push(k);
            }
          } catch (error) {
            await rollback();
            throw error;
          }
          if (destroyed) {
            await rollback();
            return noopRes();
          }
        }

        mergeVv(vv, res[1].delta);
        counter = Math.max(counter, res[1].counter);
        if (updated) {
          flushed = { counter: res[1].counter, doc: stagedDoc, vv: res[1].vv };
          if (localCommits !== startCommits) {
            stagedDoc = mergeBlocks(
              localSnap,
              readLive() ?? currentDoc,
              stagedDoc
            )[1];
          }
          currentDoc = stagedDoc;
          adopt(stagedDoc);
          if (remoteDoc) {
            return {
              ...baseRes(),
              conflicts,
              mergeBase: cloneValue(mergeBase),
              remoteDocument: cloneValue(remoteDoc),
              status: 'conflict',
            };
          }
          base = stagedBase;
        }
        return appliedCount
          ? { ...baseRes(), appliedCount, status: 'imported' }
          : noopRes();
      }),
    load: async () => {
      const r = await hydrateCore();
      return r.hydrated
        ? { document: r.document, status: 'loaded' }
        : { status: 'empty' };
    },
    mergeCold: ({ base: anc, remote, strategy = options.mergeStrategy }) => {
      validateDoc(anc);
      validateDoc(remote);
      if (
        destroyed ||
        sameValue(anc, remote) ||
        sameValue(currentDoc, remote)
      ) {
        return noopRes();
      }
      const [conflicts, merged] = sameValue(anc, currentDoc)
        ? [[], remote]
        : mergeBlocks(anc, currentDoc, remote);
      const next =
        merged === remote
          ? remote
          : mergeColdFields(anc, merged, remote, conflicts);
      if (strategy === 'keep-conflicts' && conflicts.length) {
        return {
          ...baseRes(),
          conflicts,
          mergeBase: cloneValue(anc),
          remoteDocument: cloneValue(remote),
          status: 'conflict',
        };
      }
      if (sameValue(currentDoc, next)) return noopRes();
      validateDoc(next);
      oplog.applyResolvedDocument(next);
      return { ...baseRes(), appliedCount: 1, status: 'imported' };
    },
    recordSessionCommit: recordLocal,
    reseedInitialDocument: (nextDoc) => {
      if (
        destroyed ||
        adopting ||
        counter ||
        localCommits ||
        Object.keys(vv).length
      ) {
        return;
      }
      const next = cloneValue(nextDoc);
      validateDoc(next);
      currentDoc = next;
      initial = { counter: 0, doc: cloneValue(next), vv: {} };
      base = initial;
      flushed = initial;
    },
    versionVector: () => ({ ...vv }),
  };
  return oplog;
}

/** Creates a standalone `LocalOplog` instance for a document. */
export function createLocalOplog(options: CreateLocalOplogOptions): LocalOplog {
  return createInternalLocalOplog(options);
}

const LOCAL_SYNC_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.localSync');
/** Internal editor port token exposing the local-sync API. */
export { LOCAL_SYNC_INTERNAL_PORT };

function createDefaultLocalSyncApi(
  options?: LocalSyncPluginOptions,
  host?: SessionHost
) {
  const docId = options?.docId ?? 'doc';
  const oplog = createInternalLocalOplog(
    {
      compactAfterOps: options?.compactAfterOps,
      docId,
      e2ee: options?.e2ee,
      mergeStrategy: options?.mergeStrategy,
      namespace: options?.namespace ?? 'oplog',
      peerId: options?.peerId,
      signaturePolicy: options?.signaturePolicy,
      storage: options?.storage ?? memoryStorageAdapter(),
    },
    host
  );

  const listeners = new Set<() => void>();
  const conflictItems: LocalSyncConflict[] = [];
  const scope = options?.e2ee
    ? {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      }
    : undefined;

  let destroyed = false;
  let activeEpochId: KeyEpochId | null =
    oplog.getEpochs().at(-1)?.epochId ?? null;
  let headEpochIds: readonly KeyEpochId[] = activeEpochId
    ? [activeEpochId]
    : [];
  let needsEpochMerge = false;
  let phase: 'error' | 'hydrating' | 'ready' = 'hydrating';
  let phaseError: Error | undefined;
  const seenEnvs = new Set<string>();
  const enqueueRelay = createAsyncQueue();

  const buildStatus = (): LocalSyncStatus => {
    const common = {
      activeEpochId,
      conflictCount: conflictItems.length,
      frontiers: oplog.frontiers(),
      headEpochIds,
      laggingWriterCount: 0,
      needsEpochMerge,
      pendingDepsCount: 0,
      unreadableCount: 0,
    };
    return phase === 'error'
      ? {
          ...common,
          error: phaseError ?? new Error('LocalSync hydration failed'),
          phase: 'error',
        }
      : { ...common, phase };
  };

  let snap = buildStatus();
  const notify = () => {
    if (destroyed) return;
    snap = buildStatus();
    for (const l of [...listeners]) l();
  };

  const applyHeads = (v: VerifiedKeyEpochGraph) => {
    activeEpochId = v.latestEpoch.epochId;
    headEpochIds = v.heads.map((h) => h.epochId);
    needsEpochMerge = v.hasConcurrentHeads;
  };

  const commitEpoch = async (rec: KeyEpochRecord) => {
    const v = await oplog.addEpochs([rec]);
    await options?.e2ee?.relay?.publishEpoch(rec);
    applyHeads(v);
    notify();
  };

  const importCore = async (
    payloads: readonly Uint8Array[],
    opts?: OplogImportOptions
  ): Promise<OplogImportResult> => {
    const res = await oplog.importBatch(payloads, opts);
    if (destroyed) return res;
    if (res.status === 'conflict') {
      for (const c of res.conflicts as readonly LocalSyncConflict[]) {
        const i = conflictItems.findIndex((x) => x.id === c.id);
        if (i !== -1) conflictItems[i] = c;
        else conflictItems.push(c);
      }
    }
    notify();
    return res;
  };

  const ingestEpochs = async (remote: readonly KeyEpochRecord[]) => {
    if (destroyed || !remote.length) return false;
    const known = new Set(oplog.getEpochs().map((e) => e.epochId));
    const pending = remote
      .filter((r) => !known.has(r.epochId) && (known.add(r.epochId), true))
      .sort(compareEpochsByDepth);
    if (!pending.length) return false;
    try {
      const v = await oplog.addEpochs(pending);
      if (destroyed) return false;
      applyHeads(v);
      notify();
      return true;
    } catch {
      let added = false;
      for (const rec of pending) {
        if (destroyed) break;
        try {
          applyHeads(await oplog.addEpochs([rec]));
          added = true;
        } catch {
          continue;
        }
      }
      if (added) notify();
      return added;
    }
  };

  const ingestEnv = async (env: EncryptedEnvelope, id: string) => {
    if (destroyed || seenEnvs.has(id)) return;
    const r = await importCore([UTF8_ENCODER.encode(JSON.stringify(env))]);
    if (!destroyed && r.status !== 'invalid') seenEnvs.add(id);
  };

  const pullRelay = async () => {
    const relay = options?.e2ee?.relay;
    if (!relay || destroyed) return;
    try {
      const eps = await relay.listEpochs();
      if (destroyed) return;
      await ingestEpochs(eps);
      let cursor: string | undefined;
      do {
        const page = await relay.listEnvelopes(cursor ? { cursor } : undefined);
        if (destroyed) return;
        for (const item of page.envelopes) {
          if (destroyed) return;
          await ingestEnv(item.envelope, item.id);
        }
        cursor = page.nextCursor ?? undefined;
        if (destroyed) break;
      } while (cursor);
    } catch {
      noop();
    }
  };

  const readyP = (async () => {
    try {
      await oplog.hydrateFromStorage();
      const eps = oplog.getEpochs();
      if (eps.length) {
        const v = await verifyKeyEpochGraph(eps, scope);
        if (v.ok) applyHeads(v);
      }
      await pullRelay();
      phase = 'ready';
      phaseError = undefined;
      notify();
    } catch (error) {
      phase = 'error';
      phaseError = error instanceof Error ? error : new Error(String(error));
      notify();
      throw phaseError;
    }
  })();
  void readyP.catch(noop);

  const afterReady =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await readyP;
      return fn(...args);
    };

  const relayUnsub = options?.e2ee?.relay?.subscribe((ev) => {
    if (destroyed) return;
    if (
      ev.type === 'envelope' &&
      ev.envelope.writerDeviceId === options.e2ee?.identity.deviceId
    ) {
      seenEnvs.add(ev.id);
      return;
    }
    void enqueueRelay(async () => {
      await readyP.catch(noop);
      if (destroyed) return;
      if (ev.type === 'epoch') {
        if (!(await ingestEpochs([ev.record])) && !destroyed) await pullRelay();
      } else {
        await ingestEnv(ev.envelope, ev.id);
      }
    });
  });

  const api: LocalSyncApi = {
    compact: afterReady(async (o?: OplogCompactOptions) => {
      const r = await oplog.compact(o);
      notify();
      return r;
    }),
    conflicts: () => [...conflictItems],
    export: afterReady((m: OplogExportMode) => oplog.export(m)),
    flush: afterReady(async () => {
      await oplog.flush();
      await enqueueRelay(pullRelay);
      notify();
    }),
    frontiers: () => oplog.frontiers(),
    importBatch: afterReady(importCore),
    laggingWriters: () => [],
    mergeEpochs: afterReady(async (o?: MergeEpochsOptions) => {
      const eps = oplog.getEpochs();
      if (!options?.e2ee || !scope || !eps.length) return null;
      const v = await verifyKeyEpochGraph(eps, scope);
      if (!v.ok) return null;
      const rot = await rotateKeyEpoch({
        ...o,
        adminIdentity: options.e2ee.identity,
        parentEpochIds: v.heads.map((h) => h.epochId),
        previousEpochs: eps,
        trustedGenesisEpochId: scope.trustedGenesisEpochId,
      });
      await commitEpoch(rot.epochRecord);
      return rot.epochRecord;
    }),
    resolveConflicts: afterReady(
      async (resolutions: Readonly<Record<string, unknown>>) => {
        const keys = new Set(Object.keys(resolutions));
        const val = cloneValue(host ? host.getValue() : oplog.document());
        const kids = [...val.children];
        let touched = false;
        for (let i = conflictItems.length - 1; i >= 0; i -= 1) {
          const it = conflictItems[i];
          const id = typeof it?.id === 'string' ? it.id : String(i);
          if (keys.size && !keys.has(id)) continue;
          const c = resolutions[id];
          const chosen =
            c === 'branch' || c === 'remote'
              ? (it.branchValue ?? it.remote)
              : (it.parentValue ?? it.local);
          const idx = it.path?.[0];
          if (typeof idx === 'number' && idx >= 0) {
            if (chosen === undefined) {
              if (idx < kids.length) {
                kids.splice(idx, 1);
                touched = true;
              }
            } else {
              kids[idx] = cloneValue(
                chosen as DocumentValue['children'][number]
              );
              touched = true;
            }
          }
          conflictItems.splice(i, 1);
        }
        if (touched || keys.size) {
          oplog.applyResolvedDocument({
            ...val,
            children: kids.length
              ? kids
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          });
          await oplog.flush();
        }
        notify();
      }
    ),
    rotateEpoch: afterReady(commitEpoch),
    status: () => snap,
    subscribe: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    unreadable: () => [],
    versionVector: () => oplog.versionVector(),
    whenReady: () => readyP,
  };

  return {
    api,
    destroy: () => {
      destroyed = true;
      relayUnsub?.();
      oplog.destroy();
    },
    oplog,
  };
}

function createLocalSyncCapability(
  options?: LocalSyncPluginOptions
): CapabilitySlot<{ readonly oplog: InternalOplog }, LocalSyncApi> {
  return {
    createSessionState: (host) => {
      const { api, destroy, oplog } = createDefaultLocalSyncApi(options, host);
      host.registerPort(LOCAL_SYNC_INTERNAL_PORT, api);
      return {
        api,
        onCommit: (commit) => {
          if (
            commit.meta.origin === 'local-sync:hydrate' ||
            !commit.docChanged
          ) {
            return;
          }
          if (isTrustedEditorInit(commit)) {
            oplog.reseedInitialDocument(host.getValue());
          } else {
            oplog.recordSessionCommit(host.getValue());
          }
        },
        onDestroy: destroy,
        state: { oplog },
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: LOCAL_SYNC_CAPABILITY_ID,
    priority: 40,
  };
}

const baseLocalSyncPlugin =
  /*#__PURE__*/
  definePlugin<LocalSyncPluginOptions>({
    build: ({ options }) => [
      provide(capabilityFacet, createLocalSyncCapability(options)),
    ],
    key: 'localSync',
    options: {
      autoMergeEpochs: undefined,
      compactAfterOps: undefined,
      docId: undefined,
      e2ee: undefined,
      mergeStrategy: undefined,
      namespace: undefined,
      peerId: undefined,
      signaturePolicy: undefined,
      storage: undefined,
    } as unknown as LocalSyncPluginOptions,
  });

/** Frozen Plate local-sync plugin bundle with `base` and `create` helpers. */
export const LocalSyncPlugin: PluginHandle<LocalSyncPluginOptions> & {
  readonly base: PluginHandle<LocalSyncPluginOptions>;
  readonly create: (options: LocalSyncPluginOptions) => PluginNode;
} =
  /*#__PURE__*/
  Object.freeze({
    ...baseLocalSyncPlugin,
    base: baseLocalSyncPlugin,
    create: (options: LocalSyncPluginOptions) =>
      baseLocalSyncPlugin.configure(options),
  });

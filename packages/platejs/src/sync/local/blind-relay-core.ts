import { cloneValue, sameValue } from '../../core';
import { createAsyncQueue, UTF8_DECODER, UTF8_ENCODER } from './crypto';
import {
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  isValidRelayBaseVersionAnchor,
  type KeyEpochRecord,
  type StorageAdapter,
  verifyEnvelopeAuthAndAccess,
  verifyKeyEpochGraph,
} from './e2ee';

const DEFAULT_MAX_BYTES = 1024 * 1024;
const PREFIX = 'blind-relay';
const KINDS = new Set([
  'blob',
  'inc',
  'shallow',
  'snap',
  'snap-chunk',
  'snap-manifest',
]);
const ENV_KEYS = [
  'ciphertext',
  'docId',
  'epochId',
  'iv',
  'salt',
  'sig',
  'spaceId',
  'writerDeviceId',
] as const;

export const decodeUtf8 = (bytes: Uint8Array): string =>
  UTF8_DECODER.decode(bytes);
export const utf8ByteLength = (text: string): number =>
  UTF8_ENCODER.encode(text).byteLength;
export const pad12 = (n: number): string => String(n).padStart(12, '0');
export const parseTailIndex = (key: readonly string[]): number => {
  const n = Number.parseInt(key.at(-1) ?? '', 10);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

type SeqEnv = Readonly<{ envelope: EncryptedEnvelope; seq: number }>;

function paginate<T>(
  items: readonly T[],
  afterSeq: number,
  limit: number | undefined,
  getSeq: (item: T) => number,
  getEnv: (item: T) => EncryptedEnvelope
): Readonly<{ envelopes: readonly SeqEnv[]; hasMore: boolean }> {
  const envelopes: SeqEnv[] = [];
  for (const item of items) {
    const seq = getSeq(item);
    if (seq <= afterSeq) continue;
    if (limit !== undefined && envelopes.length >= limit) {
      return { envelopes, hasMore: true };
    }
    envelopes.push({ envelope: getEnv(item), seq });
  }
  return { envelopes, hasMore: false };
}

export interface BlindRelayStore {
  readonly appendEnvelope: (
    scope: string,
    env: EncryptedEnvelope,
    raw: string
  ) => Promise<number>;
  readonly appendEpoch: (
    scope: string,
    rec: KeyEpochRecord,
    raw: string
  ) => Promise<void>;
  readonly readEnvelopes: (
    scope: string,
    afterSeq: number,
    limit?: number
  ) => Promise<Readonly<{ envelopes: readonly SeqEnv[]; hasMore: boolean }>>;
  readonly readEpochs: (scope: string) => Promise<KeyEpochRecord[]>;
}

export function createMemoryRelayStore(): BlindRelayStore {
  const scopes = new Map<
    string,
    { envelopes: SeqEnv[]; epochs: KeyEpochRecord[]; seq: number }
  >();
  const get = (k: string) => {
    let s = scopes.get(k);
    if (!s) {
      s = { envelopes: [], epochs: [], seq: 0 };
      scopes.set(k, s);
    }
    return s;
  };
  return {
    appendEnvelope: (k, env) => {
      const s = get(k);
      s.envelopes.push({ envelope: cloneValue(env), seq: (s.seq += 1) });
      return Promise.resolve(s.seq);
    },
    appendEpoch: (k, rec) => {
      get(k).epochs.push(cloneValue(rec));
      return Promise.resolve();
    },
    readEnvelopes: (k, after, lim) => {
      const s = scopes.get(k);
      return Promise.resolve(
        s
          ? paginate(
              s.envelopes,
              after,
              lim,
              (i) => i.seq,
              (i) => cloneValue(i.envelope)
            )
          : { envelopes: [], hasMore: false }
      );
    },
    readEpochs: (k) =>
      Promise.resolve((scopes.get(k)?.epochs ?? []).map(cloneValue)),
  };
}

export function createStorageAdapterRelayStore(
  adapter: StorageAdapter
): BlindRelayStore {
  const cache = new Map<string, number>();
  const readSorted = async (k: string, kind: 'envelopes' | 'epochs') =>
    [...(await adapter.loadRange([PREFIX, k, kind]))].sort(
      (a, b) => parseTailIndex(a.key) - parseTailIndex(b.key)
    );
  const append = async (
    k: string,
    kind: 'envelopes' | 'epochs',
    raw: string
  ): Promise<number> => {
    const bytes = UTF8_ENCODER.encode(raw);
    const ck = `${kind}:${k}`;
    for (let i = 0; i < 8; i += 1) {
      let last = cache.get(ck);
      if (last === undefined) {
        last = 0;
        for (const c of await adapter.loadRange([PREFIX, k, kind])) {
          const idx = parseTailIndex(c.key);
          if (idx > last) last = idx;
        }
      }
      const next = last + 1;
      try {
        await adapter.save([PREFIX, k, kind, pad12(next)], bytes);
        cache.set(ck, next);
        return next;
      } catch (error) {
        const m = error instanceof Error ? error.message : String(error);
        if (
          i < 7 &&
          (m.includes('refuses overwriting') || m.includes('UNIQUE'))
        ) {
          cache.delete(ck);
          continue;
        }
        throw error;
      }
    }
    throw new Error('Relay sequence retry exhausted');
  };

  return {
    appendEnvelope: (k, _e, raw) => append(k, 'envelopes', raw),
    appendEpoch: async (k, _r, raw) => {
      await append(k, 'epochs', raw);
    },
    readEnvelopes: async (k, after, lim) =>
      paginate(
        await readSorted(k, 'envelopes'),
        after,
        lim,
        (c) => parseTailIndex(c.key),
        (c) => JSON.parse(decodeUtf8(c.data)) as EncryptedEnvelope
      ),
    readEpochs: async (k) => {
      const rows = await readSorted(k, 'epochs');
      return rows.map((c) => JSON.parse(decodeUtf8(c.data)) as KeyEpochRecord);
    },
  };
}

class BlindRelayError extends Error {
  readonly headEpochIds?: readonly string[];
  readonly reason: string;

  constructor(
    message: string,
    reason: string,
    headEpochIds?: readonly string[]
  ) {
    super(message);
    this.name = 'BlindRelayError';
    this.reason = reason;
    this.headEpochIds = headEpochIds;
  }
}

export function mapRelayErrorToFailure<TReason extends string>(
  error: unknown,
  isUnauthorized?: (err: unknown) => boolean
): Readonly<{
  headEpochIds?: readonly string[];
  message: string;
  ok: false;
  reason: TReason;
}> {
  if (error instanceof BlindRelayError) {
    return {
      ...(error.headEpochIds ? { headEpochIds: error.headEpochIds } : {}),
      message: error.message,
      ok: false,
      reason: error.reason as TReason,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const reason = isUnauthorized?.(error)
    ? 'unauthorized'
    : error instanceof RangeError
      ? 'size'
      : message.includes('unauthorized') || message.includes('denied')
        ? 'unauthorized'
        : 'invalid-epoch-chain';
  return { message, ok: false, reason: reason as TReason };
}

function isValidEnvShape(v: unknown): v is EncryptedEnvelope {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const ne = (x: unknown) => typeof x === 'string' && x.length > 0;
  return (
    (r.version === 1 || r.version === 2) &&
    r.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
    typeof r.kind === 'string' &&
    KINDS.has(r.kind) &&
    ENV_KEYS.every((k) => ne(r[k])) &&
    (r.baseAnchor === undefined ||
      isValidRelayBaseVersionAnchor(r.baseAnchor)) &&
    (r.version !== 2 || (ne(r.dekId) && ne(r.retentionBucket)))
  );
}

const cap = (raw: number | undefined, fb: number, min: number) =>
  raw !== undefined && Number.isFinite(raw)
    ? Math.max(min, Math.floor(raw))
    : fb;

const verifyOrThrow = async (
  records: readonly KeyEpochRecord[],
  docId: string,
  spaceId: string,
  trustedGenesisEpochId: string
) => {
  const v = await verifyKeyEpochGraph(records, {
    docId,
    spaceId,
    trustedGenesisEpochId,
  });
  if (!v.ok) throw new BlindRelayError(v.message, 'invalid-epoch-chain');
  return v;
};

export interface BlindRelayCoreConfig {
  readonly allowBootstrapGenesis?: boolean;
  readonly docId?: string;
  readonly maxConcurrentHeads?: number;
  readonly maxEnvelopeBytes?: number;
  readonly maxEpochBytes?: number;
  readonly maxPageLimit?: number;
  readonly maxStaleEpochLag?: number;
  readonly spaceId?: string;
  readonly store: BlindRelayStore;
  readonly trustedGenesisEpochId?: string;
}

export class BlindRelayCore {
  readonly maxEnvelopeBytes: number;
  readonly maxEpochBytes: number;
  readonly maxPageLimit: number;

  readonly #boot: boolean;
  readonly #boundDoc?: string;
  readonly #boundSpace?: string;
  readonly #gen?: string;
  readonly #maxH?: number;
  readonly #maxLag?: number;
  readonly #q = new Map<
    string,
    { n: number; run: ReturnType<typeof createAsyncQueue> }
  >();
  readonly #store: BlindRelayStore;

  constructor(cfg: BlindRelayCoreConfig) {
    const {
      allowBootstrapGenesis,
      docId,
      maxConcurrentHeads: mh,
      maxEnvelopeBytes: me,
      maxEpochBytes: mk,
      maxPageLimit: mp,
      maxStaleEpochLag: ml,
      spaceId,
      store,
      trustedGenesisEpochId: tg,
    } = cfg;
    this.#store = store;
    this.#boundDoc = docId;
    this.#boundSpace = spaceId;
    this.#gen = tg;
    this.#boot = allowBootstrapGenesis ?? tg === undefined;
    this.#maxH =
      mh !== undefined && Number.isFinite(mh)
        ? Math.max(1, Math.floor(mh))
        : undefined;
    this.#maxLag =
      ml !== undefined && Number.isFinite(ml)
        ? Math.max(0, Math.floor(ml))
        : undefined;
    this.maxEnvelopeBytes = cap(me, DEFAULT_MAX_BYTES, 1);
    this.maxEpochBytes = cap(mk, DEFAULT_MAX_BYTES, 1);
    this.maxPageLimit = cap(mp, 500, 1);
  }

  #assertBoundScope(spaceId: unknown, docId: unknown): void {
    if (
      (this.#boundSpace !== undefined && spaceId !== this.#boundSpace) ||
      (this.#boundDoc !== undefined && docId !== this.#boundDoc)
    ) {
      throw new BlindRelayError('Scope unauthorized', 'unauthorized');
    }
  }

  enqueue<T>(scope: string, fn: () => Promise<T>): Promise<T> {
    let e = this.#q.get(scope);
    if (!e) {
      e = { n: 0, run: createAsyncQueue() };
      this.#q.set(scope, e);
    }
    e.n += 1;
    return e.run(async () => {
      try {
        return await fn();
      } finally {
        e.n -= 1;
        if (e.n === 0 && this.#q.get(scope) === e) this.#q.delete(scope);
      }
    });
  }

  async appendEnvelopeUnqueued(
    scope: string,
    env: EncryptedEnvelope
  ): Promise<
    Readonly<{
      audit: EnvelopeAuditMetadata;
      envelope: EncryptedEnvelope;
      seq: number;
    }>
  > {
    if (
      typeof env === 'object' &&
      env !== null &&
      'version' in env &&
      (env as { version?: unknown }).version !== 1 &&
      (env as { version?: unknown }).version !== 2
    ) {
      throw new BlindRelayError('Unsupported version', 'unsupported-version');
    }
    if (!isValidEnvShape(env)) throw new TypeError('Malformed envelope');
    const raw = JSON.stringify(env);
    if (utf8ByteLength(raw) > this.maxEnvelopeBytes) {
      throw new RangeError('Envelope too large');
    }
    this.#assertBoundScope(env.spaceId, env.docId);

    const epochs = await this.#store.readEpochs(scope);
    const gen =
      this.#gen !== undefined
        ? epochs.find((e) => e.epochId === this.#gen)
        : epochs.find((e) => !e.parentEpochIds.length);
    if (!gen) {
      throw new BlindRelayError('Missing genesis', 'invalid-epoch-chain');
    }
    if (env.spaceId !== gen.spaceId || env.docId !== gen.docId) {
      throw new BlindRelayError('Scope unauthorized', 'unauthorized');
    }

    const v = await verifyOrThrow(epochs, gen.docId, gen.spaceId, gen.epochId);
    const auth = await verifyEnvelopeAuthAndAccess(env, v, 'invalid-signature');
    if (!auth[0]) throw new BlindRelayError(auth[2], auth[1], auth[3]);
    const [, access, targetEp] = auth;

    const conv = new Set(v.convergedMembers.map((m) => m.deviceId));
    const tMem = v.membersByEpochId.get(targetEp.epochId) ?? [];
    if (
      access.cutoffRequired ||
      tMem.some((m) => !conv.has(m.deviceId)) ||
      (this.#maxLag !== undefined && access.audit.epochLag > this.#maxLag)
    ) {
      throw new BlindRelayError(
        'Stale or revoked epoch',
        'stale-epoch',
        access.audit.headEpochIds
      );
    }

    const stored = cloneValue(env);
    const seq = await this.#store.appendEnvelope(scope, stored, raw);
    return {
      audit: access.audit,
      ...(stored.baseAnchor
        ? { baseAnchor: cloneValue(stored.baseAnchor) }
        : {}),
      envelope: stored,
      seq,
    };
  }

  appendEnvelopeWithAudit(scope: string, env: EncryptedEnvelope) {
    return this.enqueue(scope, () => this.appendEnvelopeUnqueued(scope, env));
  }

  async appendEpochUnqueued(
    scope: string,
    ep: KeyEpochRecord
  ): Promise<
    Readonly<{
      epoch: KeyEpochRecord;
      hasConcurrentHeads: boolean;
      headEpochIds: readonly string[];
      inserted: boolean;
    }>
  > {
    if (!ep || typeof ep !== 'object') throw new TypeError('Malformed epoch');
    const raw = JSON.stringify(ep);
    if (utf8ByteLength(raw) > this.maxEpochBytes) {
      throw new RangeError('Epoch too large');
    }
    if (
      typeof ep.spaceId === 'string' &&
      ep.spaceId.length > 0 &&
      typeof ep.docId === 'string' &&
      ep.docId.length > 0
    ) {
      this.#assertBoundScope(ep.spaceId, ep.docId);
    }

    const existing = await this.#store.readEpochs(scope);
    const existingGen = existing.find((e) => !e.parentEpochIds.length)?.epochId;
    const same = existing.find((e) => e.epochId === ep.epochId);
    if (same) {
      if (!sameValue(same, ep)) {
        throw new BlindRelayError('Conflicting epoch', 'epoch-conflict');
      }
      const g = this.#gen ?? existingGen;
      if (!g) {
        throw new BlindRelayError('Missing genesis', 'invalid-epoch-chain');
      }
      const v = await verifyOrThrow(existing, same.docId, same.spaceId, g);
      return {
        epoch: same,
        hasConcurrentHeads: v.hasConcurrentHeads,
        headEpochIds: v.heads.map((h) => h.epochId),
        inserted: false,
      };
    }

    if (ep.depth === 0 && existing.length > 0) {
      throw new BlindRelayError('Conflicting genesis', 'epoch-conflict');
    }
    const expGen =
      this.#gen ??
      existingGen ??
      (this.#boot &&
      !existing.length &&
      ep.depth === 0 &&
      Array.isArray(ep.parentEpochIds) &&
      !ep.parentEpochIds.length
        ? ep.epochId
        : undefined);
    if (!expGen) {
      throw new BlindRelayError('Unanchored genesis', 'invalid-epoch-chain');
    }

    const v = await verifyOrThrow(
      [...existing, ep],
      ep.docId,
      ep.spaceId,
      expGen
    );
    const headEpochIds = v.heads.map((h) => h.epochId);
    if (this.#maxH !== undefined && headEpochIds.length > this.#maxH) {
      throw new BlindRelayError(
        'Too many heads',
        'too-many-heads',
        headEpochIds
      );
    }

    const stored = cloneValue(ep);
    await this.#store.appendEpoch(scope, stored, raw);
    return {
      epoch: stored,
      hasConcurrentHeads: v.hasConcurrentHeads,
      headEpochIds,
      inserted: true,
    };
  }

  appendEpochWithResult(scope: string, ep: KeyEpochRecord) {
    return this.enqueue(scope, () => this.appendEpochUnqueued(scope, ep));
  }

  getEpochs(scope: string): Promise<readonly KeyEpochRecord[]> {
    return this.enqueue(scope, () => this.#store.readEpochs(scope));
  }

  listEnvelopes(
    scope: string,
    opts: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }> = {}
  ): Promise<
    Readonly<{
      envelopes: ReadonlyArray<
        Readonly<{ envelope: EncryptedEnvelope; id: string }>
      >;
      nextCursor: string | null;
    }>
  > {
    const start = Math.max(0, Number.parseInt(opts.cursor ?? '0', 10) || 0);
    const lim = Math.min(this.maxPageLimit, cap(opts.limit, 100, 1));
    const maxB = opts.maxResponseBytes;
    const capB =
      maxB && Number.isFinite(maxB) && maxB > 0 ? Math.floor(maxB) : undefined;

    return this.enqueue(scope, async () => {
      const page = await this.#store.readEnvelopes(scope, start, lim);
      const out: Array<Readonly<{ envelope: EncryptedEnvelope; id: string }>> =
        [];
      let used = 0;
      let trunc = false;
      let last = start;
      for (const item of page.envelopes) {
        if (capB !== undefined) {
          const b = utf8ByteLength(JSON.stringify(item.envelope));
          if (out.length && used + b > capB) {
            trunc = true;
            break;
          }
          used += b;
        }
        out.push({ envelope: item.envelope, id: `env-${item.seq}` });
        last = item.seq;
      }
      return {
        envelopes: out,
        nextCursor: (page.hasMore || trunc) && out.length ? String(last) : null,
      };
    });
  }
}

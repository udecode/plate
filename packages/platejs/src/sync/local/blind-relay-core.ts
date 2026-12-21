import { cloneValue, sameValue } from '../../core';
import { fromBase64Url, isAllZero, verifyEd25519 } from './crypto';
import { buildEnvelopeSigData } from './e2ee';

const DEFAULT_MAX_ENVELOPE_BYTES = 1024 * 1024;
const DEFAULT_MAX_EPOCH_BYTES = 1024 * 1024;
const DEFAULT_MAX_PAGE_LIMIT = 500;
const DEFAULT_PAGE_LIMIT = 100;
const RELAY_STORAGE_PREFIX = 'blind-relay';

const VALID_ENVELOPE_KINDS = new Set([
  'blob',
  'inc',
  'shallow',
  'snap',
  'snap-chunk',
  'snap-manifest',
]);

const createTextEncoder = () =>
  typeof TextEncoder === 'function' ? new TextEncoder() : null;
const createTextDecoder = () =>
  typeof TextDecoder === 'function' ? new TextDecoder() : null;

const textEncoder =
  /*#__PURE__*/
  createTextEncoder();
const textDecoder =
  /*#__PURE__*/
  createTextDecoder();

export function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      bytes += next >= 0xdc_00 && next <= 0xdf_ff ? ((i += 1), 4) : 3;
    } else bytes += 3;
  }
  return bytes;
}

export const encodeUtf8 = (text: string): Uint8Array =>
  textEncoder ? textEncoder.encode(text) : new Uint8Array(0);
export const decodeUtf8 = (bytes: Uint8Array): string =>
  textDecoder ? textDecoder.decode(bytes) : '';
export const pad12 = (n: number): string => String(n).padStart(12, '0');
export const parseTailIndex = (key: readonly string[]): number => {
  const parsed = Number.parseInt(key.at(-1) ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
};

interface RelayStorageAdapterLike {
  readonly load: (key: readonly string[]) => Promise<Uint8Array | null>;
  readonly loadRange: (
    keyPrefix: readonly string[]
  ) => Promise<
    ReadonlyArray<Readonly<{ data: Uint8Array; key: readonly string[] }>>
  >;
  readonly remove: (key: readonly string[]) => Promise<void>;
  readonly removeRange: (keyPrefix: readonly string[]) => Promise<void>;
  readonly save: (key: readonly string[], data: Uint8Array) => Promise<void>;
}

export function isRelayStorageAdapter(
  value: unknown
): value is RelayStorageAdapterLike {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.load === 'function' &&
    typeof v.loadRange === 'function' &&
    typeof v.save === 'function' &&
    typeof v.remove === 'function' &&
    typeof v.removeRange === 'function'
  );
}

/** Base-version anchor metadata linking an E2EE blind-relay envelope to a causal DAG checkpoint. */
export interface RelayBaseVersionAnchor {
  readonly baseFrontiers?: readonly string[];
  readonly dagDigest?: string;
  readonly revision?: number;
}

interface RelayEnvelopeLike {
  readonly algorithm: 'aes-256-gcm+hkdf+ed25519';
  readonly baseAnchor?: RelayBaseVersionAnchor;
  readonly ciphertext: string;
  readonly dekId?: string;
  readonly docId: string;
  readonly epochId: string;
  readonly iv: string;
  readonly kind: string;
  readonly retentionBucket?: string;
  readonly salt: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1 | 2;
  readonly writerDeviceId: string;
}

interface RelayEpochLike {
  readonly createdAt: number;
  readonly depth: number;
  readonly docId: string;
  readonly epochId: string;
  readonly parentEpochIds: readonly string[];
  readonly spaceId: string;
}

interface RelayAuditMetadataLike {
  readonly epochLag: number;
  readonly headEpochIds: readonly string[];
}

interface RelayVerifiedGraphLike<TEpoch extends RelayEpochLike> {
  readonly convergedMembers: ReadonlyArray<Readonly<{ deviceId: string }>>;
  readonly epochs: readonly TEpoch[];
  readonly excludedEpochIds: ReadonlySet<string>;
  readonly hasConcurrentHeads: boolean;
  readonly heads: readonly TEpoch[];
  readonly membersByEpochId: ReadonlyMap<
    string,
    ReadonlyArray<
      Readonly<{ deviceId: string; role: string; signingPublicKey: string }>
    >
  >;
  readonly ok: true;
}

interface BlindRelayVerifier<
  TEpoch extends RelayEpochLike,
  TEnvelope extends RelayEnvelopeLike,
  TAudit extends RelayAuditMetadataLike = RelayAuditMetadataLike,
  TVerified extends RelayVerifiedGraphLike<TEpoch> =
    RelayVerifiedGraphLike<TEpoch>,
> {
  readonly evaluateEnvelopeRevocationAccess: (
    envelope: TEnvelope,
    targetEpoch: TEpoch,
    verified: TVerified
  ) => Readonly<{
    audit: TAudit;
    cutoffRequired: boolean;
    missingCutoff: boolean;
    revokedCutoff?: Readonly<Record<string, number>>;
  }>;
  readonly verifyKeyEpochGraph: (
    records: readonly TEpoch[],
    options: Readonly<{
      docId: string;
      spaceId: string;
      trustedGenesisEpochId: string;
    }>
  ) => Promise<TVerified | Readonly<{ message: string; ok: false }>>;
}

export interface BlindRelayStore<
  TEpoch extends RelayEpochLike,
  TEnvelope extends RelayEnvelopeLike,
> {
  readonly appendEnvelope: (
    scopeKey: string,
    envelope: TEnvelope,
    serialized: string
  ) => Promise<number>;
  readonly appendEpoch: (
    scopeKey: string,
    record: TEpoch,
    serialized: string
  ) => Promise<void>;
  readonly readEnvelopes: (
    scopeKey: string,
    afterSeq: number,
    limit?: number
  ) => Promise<
    Readonly<{
      envelopes: ReadonlyArray<Readonly<{ envelope: TEnvelope; seq: number }>>;
      hasMore: boolean;
    }>
  >;
  readonly readEpochs: (scopeKey: string) => Promise<TEpoch[]>;
}

export function createMemoryRelayStore<
  TEpoch extends RelayEpochLike,
  TEnvelope extends RelayEnvelopeLike,
>(): BlindRelayStore<TEpoch, TEnvelope> {
  const scopes = new Map<
    string,
    {
      envelopes: Array<Readonly<{ envelope: TEnvelope; seq: number }>>;
      epochs: TEpoch[];
      nextSeq: number;
    }
  >();
  const getScope = (scopeKey: string) => {
    let entry = scopes.get(scopeKey);
    if (!entry) {
      entry = { envelopes: [], epochs: [], nextSeq: 0 };
      scopes.set(scopeKey, entry);
    }
    return entry;
  };
  return {
    appendEnvelope: (scopeKey, envelope) => {
      const scope = getScope(scopeKey);
      scope.nextSeq += 1;
      scope.envelopes.push({
        envelope: cloneValue(envelope),
        seq: scope.nextSeq,
      });
      return Promise.resolve(scope.nextSeq);
    },
    appendEpoch: (scopeKey, record) => {
      getScope(scopeKey).epochs.push(cloneValue(record));
      return Promise.resolve();
    },
    readEnvelopes: (scopeKey, afterSeq, limit) => {
      const scope = scopes.get(scopeKey);
      if (!scope) return Promise.resolve({ envelopes: [], hasMore: false });
      const matched: Array<Readonly<{ envelope: TEnvelope; seq: number }>> = [];
      let hasMore = false;
      for (const item of scope.envelopes) {
        if (item.seq <= afterSeq) continue;
        if (limit !== undefined && matched.length >= limit) {
          hasMore = true;
          break;
        }
        matched.push({ envelope: cloneValue(item.envelope), seq: item.seq });
      }
      return Promise.resolve({ envelopes: matched, hasMore });
    },
    readEpochs: (scopeKey) =>
      Promise.resolve(
        (scopes.get(scopeKey)?.epochs ?? []).map((e) => cloneValue(e))
      ),
  };
}

export function createStorageAdapterRelayStore<
  TEpoch extends RelayEpochLike,
  TEnvelope extends RelayEnvelopeLike,
>(adapter: RelayStorageAdapterLike): BlindRelayStore<TEpoch, TEnvelope> {
  const seqCache = new Map<string, number>();
  const epochIdxCache = new Map<string, number>();

  const peekNextIndex = async (
    scopeKey: string,
    kind: 'envelopes' | 'epochs',
    cache: Map<string, number>
  ): Promise<number> => {
    let last = cache.get(scopeKey);
    if (last === undefined) {
      const existing = await adapter.loadRange([
        RELAY_STORAGE_PREFIX,
        scopeKey,
        kind,
      ]);
      last = 0;
      for (const chunk of existing) {
        const idx = parseTailIndex(chunk.key);
        if (idx > last) last = idx;
      }
      cache.set(scopeKey, last);
    }
    return last + 1;
  };

  const appendWithRetry = async (
    scopeKey: string,
    kind: 'envelopes' | 'epochs',
    cache: Map<string, number>,
    serialized: string
  ): Promise<number> => {
    const bytes = encodeUtf8(serialized);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const nextIdx = await peekNextIndex(scopeKey, kind, cache);
      try {
        await adapter.save(
          [RELAY_STORAGE_PREFIX, scopeKey, kind, pad12(nextIdx)],
          bytes
        );
        cache.set(scopeKey, nextIdx);
        return nextIdx;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (
          attempt < 7 &&
          (msg.includes('refuses overwriting') || msg.includes('UNIQUE'))
        ) {
          cache.delete(scopeKey);
          continue;
        }
        throw error;
      }
    }
    throw new Error(`BlindRelay ${kind} sequence allocation retry exhausted.`);
  };

  return {
    appendEnvelope: (scopeKey, _envelope, serialized) =>
      appendWithRetry(scopeKey, 'envelopes', seqCache, serialized),
    appendEpoch: async (scopeKey, _record, serialized) => {
      await appendWithRetry(scopeKey, 'epochs', epochIdxCache, serialized);
    },
    readEnvelopes: async (scopeKey, afterSeq, limit) => {
      const chunks = await adapter.loadRange([
        RELAY_STORAGE_PREFIX,
        scopeKey,
        'envelopes',
      ]);
      const sorted = [...chunks].sort(
        (a, b) => parseTailIndex(a.key) - parseTailIndex(b.key)
      );
      const matched: Array<Readonly<{ envelope: TEnvelope; seq: number }>> = [];
      let hasMore = false;
      for (const chunk of sorted) {
        const seq = parseTailIndex(chunk.key);
        if (seq <= afterSeq) continue;
        if (limit !== undefined && matched.length >= limit) {
          hasMore = true;
          break;
        }
        matched.push({
          envelope: JSON.parse(decodeUtf8(chunk.data)) as TEnvelope,
          seq,
        });
      }
      return { envelopes: matched, hasMore };
    },
    readEpochs: async (scopeKey) => {
      const chunks = await adapter.loadRange([
        RELAY_STORAGE_PREFIX,
        scopeKey,
        'epochs',
      ]);
      const sorted = [...chunks].sort(
        (a, b) => parseTailIndex(a.key) - parseTailIndex(b.key)
      );
      return sorted.map((c) => JSON.parse(decodeUtf8(c.data)) as TEpoch);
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

function isValidBaseAnchor(value: unknown): value is RelayBaseVersionAnchor {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (
    rec.revision !== undefined &&
    (typeof rec.revision !== 'number' ||
      !Number.isSafeInteger(rec.revision) ||
      rec.revision < 0)
  ) {
    return false;
  }
  if (
    rec.dagDigest !== undefined &&
    (typeof rec.dagDigest !== 'string' || rec.dagDigest.length === 0)
  ) {
    return false;
  }
  if (
    rec.baseFrontiers !== undefined &&
    (!Array.isArray(rec.baseFrontiers) ||
      !rec.baseFrontiers.every((f) => typeof f === 'string' && f.length > 0))
  ) {
    return false;
  }
  return true;
}

function isValidEnvelopeShape(value: unknown): value is RelayEnvelopeLike {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  const nonEmpty = (v: unknown) => typeof v === 'string' && v.length > 0;
  if (
    (r.version !== 1 && r.version !== 2) ||
    r.algorithm !== 'aes-256-gcm+hkdf+ed25519' ||
    typeof r.kind !== 'string' ||
    !VALID_ENVELOPE_KINDS.has(r.kind) ||
    !nonEmpty(r.ciphertext) ||
    !nonEmpty(r.iv) ||
    !nonEmpty(r.salt) ||
    !nonEmpty(r.sig) ||
    !nonEmpty(r.epochId) ||
    !nonEmpty(r.writerDeviceId) ||
    !nonEmpty(r.spaceId) ||
    !nonEmpty(r.docId) ||
    (r.baseAnchor !== undefined && !isValidBaseAnchor(r.baseAnchor))
  ) {
    return false;
  }
  return r.version === 2
    ? nonEmpty(r.dekId) && nonEmpty(r.retentionBucket)
    : true;
}

function normalizeHoldTrustRoots(roots?: readonly string[]): readonly string[] {
  if (roots === undefined) return Object.freeze([]);
  if (!Array.isArray(roots)) {
    throw new TypeError('Invalid holdTrustRoots: expected array of strings.');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of roots) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new TypeError(
        'Invalid holdTrustRoots entry: expected non-empty string.'
      );
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return Object.freeze(out);
}

interface BlindRelayCoreConfig<
  TEpoch extends RelayEpochLike,
  TEnvelope extends RelayEnvelopeLike,
  TAudit extends RelayAuditMetadataLike = RelayAuditMetadataLike,
  TVerified extends RelayVerifiedGraphLike<TEpoch> =
    RelayVerifiedGraphLike<TEpoch>,
> {
  readonly allowBootstrapGenesis?: boolean;
  readonly boundDocId?: string;
  readonly boundSpaceId?: string;
  readonly holdTrustRoots?: readonly string[];
  readonly maxConcurrentHeads?: number;
  readonly maxEnvelopeBytes?: number;
  readonly maxEpochBytes?: number;
  readonly maxPageLimit?: number;
  readonly maxStaleEpochLag?: number;
  readonly store: BlindRelayStore<TEpoch, TEnvelope>;
  readonly trustedGenesisEpochId?: string;
  readonly verifier: BlindRelayVerifier<TEpoch, TEnvelope, TAudit, TVerified>;
}

const resolveCap = (raw: number | undefined, fallback: number, min: number) =>
  raw !== undefined && Number.isFinite(raw)
    ? Math.max(min, Math.floor(raw))
    : fallback;

export class BlindRelayCore<
  TEpoch extends RelayEpochLike,
  TEnvelope extends RelayEnvelopeLike,
  TAudit extends RelayAuditMetadataLike = RelayAuditMetadataLike,
  TVerified extends RelayVerifiedGraphLike<TEpoch> =
    RelayVerifiedGraphLike<TEpoch>,
> {
  readonly holdTrustRoots: readonly string[];
  readonly maxEnvelopeBytes: number;
  readonly maxEpochBytes: number;
  readonly maxPageLimit: number;

  readonly #allowBootstrapGenesis: boolean;
  readonly #boundDocId?: string;
  readonly #boundSpaceId?: string;
  readonly #maxConcurrentHeads?: number;
  readonly #maxStaleEpochLag?: number;
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #store: BlindRelayStore<TEpoch, TEnvelope>;
  readonly #trustedGenesisEpochId?: string;
  readonly #verifier: BlindRelayVerifier<TEpoch, TEnvelope, TAudit, TVerified>;

  constructor(
    config: BlindRelayCoreConfig<TEpoch, TEnvelope, TAudit, TVerified>
  ) {
    this.#store = config.store;
    this.#verifier = config.verifier;
    this.#boundDocId = config.boundDocId;
    this.#boundSpaceId = config.boundSpaceId;
    this.#trustedGenesisEpochId = config.trustedGenesisEpochId;
    this.#allowBootstrapGenesis =
      config.allowBootstrapGenesis ??
      config.trustedGenesisEpochId === undefined;
    this.holdTrustRoots = normalizeHoldTrustRoots(config.holdTrustRoots);
    this.#maxConcurrentHeads =
      config.maxConcurrentHeads !== undefined &&
      Number.isFinite(config.maxConcurrentHeads)
        ? Math.max(1, Math.floor(config.maxConcurrentHeads))
        : undefined;
    this.#maxStaleEpochLag =
      config.maxStaleEpochLag !== undefined &&
      Number.isFinite(config.maxStaleEpochLag)
        ? Math.max(0, Math.floor(config.maxStaleEpochLag))
        : undefined;
    this.maxEnvelopeBytes = resolveCap(
      config.maxEnvelopeBytes,
      DEFAULT_MAX_ENVELOPE_BYTES,
      1
    );
    this.maxEpochBytes = resolveCap(
      config.maxEpochBytes,
      DEFAULT_MAX_EPOCH_BYTES,
      1
    );
    this.maxPageLimit = resolveCap(
      config.maxPageLimit,
      DEFAULT_MAX_PAGE_LIMIT,
      1
    );
  }

  enqueue<T>(scopeKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#queues.get(scopeKey) ?? Promise.resolve();
    const task = prev.then(fn);
    const settled = task.then(
      () => undefined,
      () => undefined
    );
    this.#queues.set(scopeKey, settled);
    void settled.then(() => {
      if (this.#queues.get(scopeKey) === settled) {
        this.#queues.delete(scopeKey);
      }
    });
    return task;
  }

  appendEnvelopeWithAudit(
    scopeKey: string,
    envelope: TEnvelope,
    hooks?: Readonly<{
      afterAppend?: (
        res: Readonly<{
          audit: TAudit;
          envelope: TEnvelope;
          seq: number;
        }>
      ) => Promise<void> | void;
      beforeAppend?: () => Promise<void> | void;
    }>
  ): Promise<
    Readonly<{
      audit: TAudit;
      envelope: TEnvelope;
      seq: number;
    }>
  > {
    return this.enqueue(scopeKey, async () => {
      await hooks?.beforeAppend?.();
      if (
        typeof envelope === 'object' &&
        envelope !== null &&
        'version' in envelope &&
        (envelope as { version?: unknown }).version !== 1 &&
        (envelope as { version?: unknown }).version !== 2
      ) {
        throw new BlindRelayError(
          `Unsupported envelope version "${String((envelope as { version?: unknown }).version)}".`,
          'unsupported-version'
        );
      }
      if (!isValidEnvelopeShape(envelope)) {
        throw new TypeError('Malformed EncryptedEnvelope payload.');
      }
      const serialized = JSON.stringify(envelope);
      const byteLength = utf8ByteLength(serialized);
      if (byteLength > this.maxEnvelopeBytes) {
        throw new RangeError(
          `Envelope size ${byteLength} bytes exceeds maxEnvelopeBytes (${this.maxEnvelopeBytes}).`
        );
      }
      if (
        (this.#boundSpaceId !== undefined &&
          envelope.spaceId !== this.#boundSpaceId) ||
        (this.#boundDocId !== undefined && envelope.docId !== this.#boundDocId)
      ) {
        throw new BlindRelayError(
          'Envelope scope does not match bound room.',
          'unauthorized'
        );
      }

      const existingEpochs = await this.#store.readEpochs(scopeKey);
      const genesisRecord =
        this.#trustedGenesisEpochId !== undefined
          ? existingEpochs.find(
              (e) => e.epochId === this.#trustedGenesisEpochId
            )
          : existingEpochs.find((e) => e.parentEpochIds.length === 0);
      if (!genesisRecord) {
        throw new BlindRelayError(
          'BlindRelay refuses envelopes before a verified genesis key epoch is established.',
          'invalid-epoch-chain'
        );
      }
      if (
        envelope.spaceId !== genesisRecord.spaceId ||
        envelope.docId !== genesisRecord.docId
      ) {
        throw new BlindRelayError(
          'Envelope scope does not match room genesis epoch.',
          'unauthorized'
        );
      }

      const verified = await this.#verifier.verifyKeyEpochGraph(
        existingEpochs,
        {
          docId: genesisRecord.docId,
          spaceId: genesisRecord.spaceId,
          trustedGenesisEpochId: genesisRecord.epochId,
        }
      );
      if (!verified.ok) {
        throw new BlindRelayError(
          `Invalid key epoch graph: ${verified.message}`,
          'invalid-epoch-chain'
        );
      }

      const headEpochIds = verified.heads.map((h) => h.epochId);
      const targetEpoch = verified.epochs.find(
        (e) => e.epochId === envelope.epochId
      );
      if (!targetEpoch) {
        throw new BlindRelayError(
          `Envelope references unknown key epoch "${envelope.epochId}".`,
          'key-pending',
          headEpochIds
        );
      }
      if (verified.excludedEpochIds.has(targetEpoch.epochId)) {
        throw new BlindRelayError(
          `Envelope targets excluded key epoch "${envelope.epochId}".`,
          'unauthorized',
          headEpochIds
        );
      }

      const writer = verified.membersByEpochId
        .get(targetEpoch.epochId)
        ?.find((m) => m.deviceId === envelope.writerDeviceId);
      if (!writer || writer.role === 'read') {
        throw new BlindRelayError(
          `Envelope writer "${envelope.writerDeviceId}" is not authorized in epoch "${envelope.epochId}".`,
          'unauthorized',
          headEpochIds
        );
      }

      let iv: Uint8Array;
      let salt: Uint8Array;
      try {
        iv = fromBase64Url(envelope.iv);
        salt = fromBase64Url(envelope.salt);
        fromBase64Url(envelope.ciphertext);
      } catch {
        throw new BlindRelayError(
          'Envelope contains invalid base64url encoding.',
          'invalid-signature',
          headEpochIds
        );
      }
      if (iv.byteLength !== 12 || salt.byteLength !== 16 || isAllZero(salt)) {
        throw new BlindRelayError(
          'Envelope IV or HKDF salt is invalid.',
          'invalid-signature',
          headEpochIds
        );
      }

      const sigValid = await verifyEd25519(
        writer.signingPublicKey,
        envelope.sig,
        buildEnvelopeSigData(envelope)
      );
      if (!sigValid) {
        throw new BlindRelayError(
          `Envelope signature verification failed for writer "${envelope.writerDeviceId}".`,
          'invalid-signature',
          headEpochIds
        );
      }

      const access = this.#verifier.evaluateEnvelopeRevocationAccess(
        envelope,
        targetEpoch,
        verified
      );
      if (access.cutoffRequired) {
        throw new BlindRelayError(
          `Writer "${envelope.writerDeviceId}" lost write access or targeted a revoked branch.`,
          'stale-epoch',
          access.audit.headEpochIds
        );
      }
      const convergedIds = new Set(
        verified.convergedMembers.map((m) => m.deviceId)
      );
      const targetMembers =
        verified.membersByEpochId.get(targetEpoch.epochId) ?? [];
      if (targetMembers.some((m) => !convergedIds.has(m.deviceId))) {
        throw new BlindRelayError(
          `Epoch "${targetEpoch.epochId}" includes a device revoked on a concurrent branch; merge epochs before publishing.`,
          'stale-epoch',
          access.audit.headEpochIds
        );
      }
      if (
        this.#maxStaleEpochLag !== undefined &&
        access.audit.epochLag > this.#maxStaleEpochLag
      ) {
        throw new BlindRelayError(
          `Envelope epoch lag ${access.audit.epochLag} exceeds maxStaleEpochLag (${this.#maxStaleEpochLag}).`,
          'stale-epoch',
          access.audit.headEpochIds
        );
      }

      const storedEnvelope = cloneValue(envelope);
      const seq = await this.#store.appendEnvelope(
        scopeKey,
        storedEnvelope,
        serialized
      );
      const result = {
        audit: access.audit,
        ...(storedEnvelope.baseAnchor !== undefined
          ? { baseAnchor: cloneValue(storedEnvelope.baseAnchor) }
          : {}),
        envelope: storedEnvelope,
        seq,
      };
      await hooks?.afterAppend?.(result);
      return result;
    });
  }

  appendEpochWithResult(
    scopeKey: string,
    epoch: TEpoch,
    hooks?: Readonly<{
      afterAppend?: (
        res: Readonly<{
          epoch: TEpoch;
          hasConcurrentHeads: boolean;
          headEpochIds: readonly string[];
          inserted: boolean;
        }>
      ) => Promise<void> | void;
      beforeAppend?: () => Promise<void> | void;
    }>
  ): Promise<
    Readonly<{
      epoch: TEpoch;
      hasConcurrentHeads: boolean;
      headEpochIds: readonly string[];
      inserted: boolean;
    }>
  > {
    return this.enqueue(scopeKey, async () => {
      await hooks?.beforeAppend?.();
      if (!epoch || typeof epoch !== 'object') {
        throw new TypeError('Malformed KeyEpochRecord payload.');
      }
      const serialized = JSON.stringify(epoch);
      const byteLength = utf8ByteLength(serialized);
      if (byteLength > this.maxEpochBytes) {
        throw new RangeError(
          `Key epoch size ${byteLength} bytes exceeds maxEpochBytes (${this.maxEpochBytes}).`
        );
      }
      if (
        (this.#boundSpaceId !== undefined &&
          epoch.spaceId !== this.#boundSpaceId) ||
        (this.#boundDocId !== undefined && epoch.docId !== this.#boundDocId)
      ) {
        throw new BlindRelayError(
          'Key epoch scope does not match bound room.',
          'unauthorized'
        );
      }

      const existingEpochs = await this.#store.readEpochs(scopeKey);
      const existingSame = existingEpochs.find(
        (e) => e.epochId === epoch.epochId
      );
      if (existingSame) {
        if (!sameValue(existingSame, epoch)) {
          throw new BlindRelayError(
            `Key epoch "${epoch.epochId}" conflicts with an existing epoch record.`,
            'epoch-conflict'
          );
        }
        const existingGenesis =
          this.#trustedGenesisEpochId ??
          existingEpochs.find((e) => e.parentEpochIds.length === 0)?.epochId;
        if (!existingGenesis) {
          throw new BlindRelayError(
            'BlindRelay missing trusted genesis epoch.',
            'invalid-epoch-chain'
          );
        }
        const verifiedExisting = await this.#verifier.verifyKeyEpochGraph(
          existingEpochs,
          {
            docId: existingSame.docId,
            spaceId: existingSame.spaceId,
            trustedGenesisEpochId: existingGenesis,
          }
        );
        if (!verifiedExisting.ok) {
          throw new BlindRelayError(
            `BlindRelay invalid key epoch graph: ${verifiedExisting.message}`,
            'invalid-epoch-chain'
          );
        }
        return {
          epoch: existingSame,
          hasConcurrentHeads: verifiedExisting.hasConcurrentHeads,
          headEpochIds: verifiedExisting.heads.map((h) => h.epochId),
          inserted: false,
        };
      }

      // Conflicting genesis at depth 0 is always a hard conflict (409 epoch-conflict).
      if (epoch.depth === 0 && existingEpochs.length > 0) {
        throw new BlindRelayError(
          'Conflicting genesis KeyEpochRecord at depth 0.',
          'epoch-conflict'
        );
      }

      const existingGenesis = existingEpochs.find(
        (e) => e.parentEpochIds.length === 0
      )?.epochId;
      const expectedGenesis =
        this.#trustedGenesisEpochId ??
        existingGenesis ??
        (this.#allowBootstrapGenesis &&
        existingEpochs.length === 0 &&
        epoch.depth === 0 &&
        Array.isArray(epoch.parentEpochIds) &&
        epoch.parentEpochIds.length === 0
          ? epoch.epochId
          : undefined);
      if (!expectedGenesis) {
        throw new BlindRelayError(
          'BlindRelay refused unanchored genesis key epoch.',
          'invalid-epoch-chain'
        );
      }

      const verified = await this.#verifier.verifyKeyEpochGraph(
        [...existingEpochs, epoch],
        {
          docId: epoch.docId,
          spaceId: epoch.spaceId,
          trustedGenesisEpochId: expectedGenesis,
        }
      );
      if (!verified.ok) {
        throw new BlindRelayError(
          `BlindRelay rejected invalid key epoch: ${verified.message}`,
          'invalid-epoch-chain'
        );
      }
      if (
        this.#maxConcurrentHeads !== undefined &&
        verified.heads.length > this.#maxConcurrentHeads
      ) {
        throw new BlindRelayError(
          `Concurrent key epoch heads (${verified.heads.length}) exceed maxConcurrentHeads (${this.#maxConcurrentHeads}).`,
          'too-many-heads',
          verified.heads.map((h) => h.epochId)
        );
      }

      const storedEpoch = cloneValue(epoch);
      await this.#store.appendEpoch(scopeKey, storedEpoch, serialized);
      const result = {
        epoch: storedEpoch,
        hasConcurrentHeads: verified.hasConcurrentHeads,
        headEpochIds: verified.heads.map((h) => h.epochId),
        inserted: true,
      };
      await hooks?.afterAppend?.(result);
      return result;
    });
  }

  getEpochs(scopeKey: string): Promise<readonly TEpoch[]> {
    return this.enqueue(scopeKey, () => this.#store.readEpochs(scopeKey));
  }

  fetchEnvelopes(
    scopeKey: string,
    sinceSeq = 0
  ): Promise<readonly TEnvelope[]> {
    const floor =
      typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)
        ? Math.max(0, Math.floor(sinceSeq))
        : 0;
    return this.enqueue(scopeKey, async () => {
      const result = await this.#store.readEnvelopes(scopeKey, floor);
      return result.envelopes.map((item) => item.envelope);
    });
  }

  listEnvelopes(
    scopeKey: string,
    options: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }> = {}
  ): Promise<
    Readonly<{
      envelopes: ReadonlyArray<Readonly<{ envelope: TEnvelope; id: string }>>;
      nextCursor: string | null;
    }>
  > {
    const parsedCursor = options.cursor
      ? Number.parseInt(options.cursor, 10)
      : 0;
    const start =
      Number.isFinite(parsedCursor) && parsedCursor > 0 ? parsedCursor : 0;
    const limit = Math.max(
      1,
      Math.min(
        this.maxPageLimit,
        options.limit !== undefined && Number.isFinite(options.limit)
          ? Math.floor(options.limit)
          : DEFAULT_PAGE_LIMIT
      )
    );
    const maxBytes =
      options.maxResponseBytes !== undefined &&
      Number.isFinite(options.maxResponseBytes) &&
      options.maxResponseBytes > 0
        ? Math.floor(options.maxResponseBytes)
        : undefined;

    return this.enqueue(scopeKey, async () => {
      const page = await this.#store.readEnvelopes(scopeKey, start, limit);
      const out: Array<Readonly<{ envelope: TEnvelope; id: string }>> = [];
      let usedBytes = 0;
      let truncatedByBytes = false;
      let lastSeq = start;
      for (const item of page.envelopes) {
        if (maxBytes !== undefined) {
          const itemBytes = utf8ByteLength(JSON.stringify(item.envelope));
          if (out.length > 0 && usedBytes + itemBytes > maxBytes) {
            truncatedByBytes = true;
            break;
          }
          usedBytes += itemBytes;
        }
        out.push({ envelope: item.envelope, id: `env-${item.seq}` });
        lastSeq = item.seq;
      }
      return {
        envelopes: out,
        nextCursor:
          (page.hasMore || truncatedByBytes) && out.length > 0
            ? String(lastSeq)
            : null,
      };
    });
  }
}

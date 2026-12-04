import { isRecord } from '../../core/change/json';
import { SYNC_MAX_MESSAGE_BYTES } from '../wire/protocol';
import type { StorageAdapter } from '../wire/storage-adapter';
import {
  canonicalJsonString,
  decodeJsonBytes,
  encodeJsonBytes,
  type EncryptedEnvelope,
  envelopeIdOf,
  isValidKeyEpochId,
  type KeyEpochId,
  type KeyEpochRecord,
  verifyEnvelopeSignature,
  verifyKeyEpochChain,
} from './crypto';
import { memoryStorageAdapter } from './storage';

const UTF8_ENCODER = new TextEncoder();
const RELAY_NAMESPACE = 'blind-relay';

/** Result of publishing an encrypted envelope to a `BlindRelay`. */
export type BlindRelayPublishResult =
  | Readonly<{ envelopeId: string; ok: true }>
  | Readonly<{
      message: string;
      ok: false;
      reason:
        | 'invalid-epoch-chain'
        | 'invalid-signature'
        | 'key-pending'
        | 'size'
        | 'stale-epoch'
        | 'unauthorized'
        | 'unsupported-version';
    }>;

/** Result of publishing a signed `KeyEpochRecord` to a `BlindRelay`. */
export type BlindRelayEpochResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      headEpochId?: KeyEpochId;
      headSeq?: number;
      message: string;
      ok: false;
      reason: 'epoch-conflict' | 'invalid-epoch-chain' | 'unauthorized';
    }>;

/** Live event pushed to `BlindRelay` subscribers. */
export type BlindRelayEvent =
  | Readonly<{ envelope: EncryptedEnvelope; id: string; type: 'envelope' }>
  | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>;

/** Paginated page returned by `BlindRelay.listEnvelopes`. */
export type BlindRelayEnvelopePage = Readonly<{
  envelopes: ReadonlyArray<
    Readonly<{ envelope: EncryptedEnvelope; id: string }>
  >;
  nextCursor: string | null;
}>;

/** Options for `createBlindRelay`. */
export type BlindRelayOptions = Readonly<{
  maxEnvelopeBytes?: number;
  rejectStaleEpochWrites?: boolean;
  storage?: StorageAdapter;
}>;

/**
 * Content-blind zero-knowledge relay authority (Automerge Keyhive `relay` tier).
 * Verifies hash-chained `KeyEpochRecord` admin signatures, writer membership/role,
 * stale-epoch write policy, and envelope Ed25519 signatures without ever holding a DEK
 * or reading plaintext document content.
 *
 * Threat-model note: provides document-content confidentiality and cryptographic write
 * authenticity; by construction the relay observes routing and epoch metadata
 * (`spaceId`, `docId`, `epochId`, `members`/`roles`, `writerDeviceId`, envelope byte size).
 */
export type BlindRelay = Readonly<{
  listEnvelopes: (
    spaceId: string,
    docId: string,
    options?: Readonly<{ cursor?: string; limit?: number }>
  ) => Promise<BlindRelayEnvelopePage>;
  listEpochs: (
    spaceId: string,
    docId: string
  ) => Promise<readonly KeyEpochRecord[]>;
  publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  publishEpoch: (record: KeyEpochRecord) => Promise<BlindRelayEpochResult>;
  subscribe: (
    spaceId: string,
    docId: string,
    listener: (event: BlindRelayEvent) => void
  ) => () => void;
}>;

/** Scoped transport binding a `LocalOplog` / `localSync` client to one `(spaceId, docId)` on a `BlindRelay`. */
export type BlindRelayTransport = Readonly<{
  listEnvelopes: (
    options?: Readonly<{ cursor?: string; limit?: number }>
  ) => Promise<BlindRelayEnvelopePage>;
  listEpochs: () => Promise<readonly KeyEpochRecord[]>;
  publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  publishEpoch: (record: KeyEpochRecord) => Promise<BlindRelayEpochResult>;
  subscribe: (listener: (event: BlindRelayEvent) => void) => () => void;
}>;

/** Creates a pure-TS zero-knowledge `BlindRelay` backed by any lock-free `StorageAdapter`. */
export const createBlindRelay = (
  options: BlindRelayOptions = {}
): BlindRelay => {
  const storage = options.storage ?? memoryStorageAdapter();
  const maxEnvelopeBytes = options.maxEnvelopeBytes ?? SYNC_MAX_MESSAGE_BYTES;
  const rejectStaleEpochWrites = options.rejectStaleEpochWrites ?? true;
  const docQueues = new Map<string, Promise<void>>();
  const listeners = new Map<string, Set<(event: BlindRelayEvent) => void>>();

  const scopeKeyOf = (spaceId: string, docId: string): string =>
    `${JSON.stringify(spaceId)}:${JSON.stringify(docId)}`;

  const serializeDoc = <T>(
    spaceId: string,
    docId: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const scope = scopeKeyOf(spaceId, docId);
    const prev = docQueues.get(scope) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.then(
      () => undefined,
      () => undefined
    );

    docQueues.set(scope, tail);
    void tail.finally(() => {
      if (docQueues.get(scope) === tail) {
        docQueues.delete(scope);
      }
    });

    return next;
  };

  const emit = (
    spaceId: string,
    docId: string,
    event: BlindRelayEvent
  ): void => {
    const bucket = listeners.get(scopeKeyOf(spaceId, docId));

    if (!bucket) return;
    for (const listener of [...bucket]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const loadEpochs = async (
    spaceId: string,
    docId: string
  ): Promise<KeyEpochRecord[]> => {
    const chunks = await storage.loadRange([
      RELAY_NAMESPACE,
      spaceId,
      docId,
      'epochs',
    ]);
    const records: KeyEpochRecord[] = [];

    for (const chunk of chunks) {
      const parsed = decodeJsonBytes(chunk.data);

      if (isRecord(parsed) && isValidKeyEpochId(parsed.epochId)) {
        records.push(parsed as unknown as KeyEpochRecord);
      }
    }
    records.sort((a, b) => a.seq - b.seq);

    return records;
  };

  return Object.freeze({
    listEnvelopes: async (spaceId, docId, listOptions = {}) => {
      const chunks = await storage.loadRange([
        RELAY_NAMESPACE,
        spaceId,
        docId,
        'envelopes',
      ]);
      const items: Array<
        Readonly<{ cursorKey: string; envelope: EncryptedEnvelope; id: string }>
      > = [];

      for (const chunk of chunks) {
        const parsed = decodeJsonBytes(chunk.data);
        const seqKey = chunk.key[4];
        const envId = chunk.key[5] ?? seqKey;

        if (!seqKey || !envId || !isRecord(parsed)) continue;
        items.push(
          Object.freeze({
            cursorKey: seqKey,
            envelope: parsed as unknown as EncryptedEnvelope,
            id: envId,
          })
        );
      }

      let startIndex = 0;

      const { cursor } = listOptions;

      if (cursor !== undefined) {
        startIndex = items.findIndex((item) => item.cursorKey > cursor);
        if (startIndex === -1) startIndex = items.length;
      }

      const limit =
        listOptions.limit !== undefined && listOptions.limit > 0
          ? Math.floor(listOptions.limit)
          : items.length;
      const page = items.slice(startIndex, startIndex + limit);
      const hasMore = startIndex + page.length < items.length;

      return Object.freeze({
        envelopes: Object.freeze(
          page.map((item) =>
            Object.freeze({ envelope: item.envelope, id: item.id })
          )
        ),
        nextCursor: hasMore ? (page.at(-1)?.cursorKey ?? null) : null,
      });
    },
    listEpochs: async (spaceId, docId) =>
      Object.freeze(await loadEpochs(spaceId, docId)),
    publishEnvelope: async (envelope) => {
      if (
        !isRecord(envelope) ||
        envelope.version !== 1 ||
        envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519' ||
        typeof envelope.spaceId !== 'string' ||
        typeof envelope.docId !== 'string' ||
        typeof envelope.epochId !== 'string' ||
        typeof envelope.writerDeviceId !== 'string' ||
        (envelope.kind !== 'inc' &&
          envelope.kind !== 'snap' &&
          envelope.kind !== 'shallow' &&
          envelope.kind !== 'blob') ||
        typeof envelope.salt !== 'string' ||
        typeof envelope.iv !== 'string' ||
        typeof envelope.ciphertext !== 'string' ||
        typeof envelope.sig !== 'string'
      ) {
        return Object.freeze({
          message: 'Unsupported envelope version, algorithm, or shape.',
          ok: false,
          reason: 'unsupported-version',
        });
      }

      // Whitelist canonical fields so unsigned extra properties can never be persisted or hashed.
      const canonicalEnvelope: EncryptedEnvelope = Object.freeze({
        algorithm: envelope.algorithm,
        ciphertext: envelope.ciphertext,
        docId: envelope.docId,
        epochId: envelope.epochId,
        iv: envelope.iv,
        kind: envelope.kind,
        salt: envelope.salt,
        sig: envelope.sig,
        spaceId: envelope.spaceId,
        version: envelope.version,
        writerDeviceId: envelope.writerDeviceId,
      });
      const bytes = UTF8_ENCODER.encode(canonicalJsonString(canonicalEnvelope));

      if (bytes.byteLength > maxEnvelopeBytes) {
        return Object.freeze({
          message: `Envelope exceeds maxEnvelopeBytes (${maxEnvelopeBytes}).`,
          ok: false,
          reason: 'size',
        });
      }

      return serializeDoc(
        canonicalEnvelope.spaceId,
        canonicalEnvelope.docId,
        async () => {
          const epochs = await loadEpochs(
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId
          );

          if (epochs.length === 0) {
            return Object.freeze({
              message: 'No KeyEpochRecord published for document.',
              ok: false,
              reason: 'key-pending',
            });
          }

          const latestEpoch = epochs.at(-1);

          if (!latestEpoch) {
            return Object.freeze({
              message: 'No KeyEpochRecord published for document.',
              ok: false,
              reason: 'key-pending',
            });
          }
          const targetEpoch = epochs.find(
            (e) => e.epochId === canonicalEnvelope.epochId
          );

          if (!targetEpoch) {
            return Object.freeze({
              message: `Unknown epochId ${canonicalEnvelope.epochId}.`,
              ok: false,
              reason: 'key-pending',
            });
          }

          const sigCheck = await verifyEnvelopeSignature(
            canonicalEnvelope,
            targetEpoch
          );

          if (!sigCheck.ok) {
            return Object.freeze({
              message: `Envelope rejected: ${sigCheck.reason}.`,
              ok: false,
              reason: sigCheck.reason,
            });
          }

          // Reject revoked or read-downgraded writers regardless of rejectStaleEpochWrites.
          for (const later of epochs) {
            if (later.seq <= targetEpoch.seq) continue;
            const laterMember = later.members.find(
              (m) => m.deviceId === canonicalEnvelope.writerDeviceId
            );

            if (
              later.revokedDeviceIds.includes(
                canonicalEnvelope.writerDeviceId
              ) ||
              !laterMember ||
              laterMember.role === 'read'
            ) {
              return Object.freeze({
                message: `Writer "${canonicalEnvelope.writerDeviceId}" lost write access in epoch seq ${later.seq}.`,
                ok: false,
                reason: 'stale-epoch',
              });
            }
          }

          if (rejectStaleEpochWrites && targetEpoch.seq < latestEpoch.seq) {
            return Object.freeze({
              message: `Envelope targets superseded epoch seq ${targetEpoch.seq} (head seq ${latestEpoch.seq}).`,
              ok: false,
              reason: 'stale-epoch',
            });
          }

          const envId = await envelopeIdOf(canonicalEnvelope);
          const dedupKey = [
            RELAY_NAMESPACE,
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId,
            'envelope-index',
            envId,
          ] as const;
          const alreadyStored = await storage.load(dedupKey);

          if (alreadyStored !== null) {
            return Object.freeze({ envelopeId: envId, ok: true });
          }

          const existingEnvelopes = await storage.loadRange([
            RELAY_NAMESPACE,
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId,
            'envelopes',
          ]);
          let maxSeq = 0;

          for (const chunk of existingEnvelopes) {
            const parsedSeq = Number.parseInt(chunk.key[4] ?? '', 10);

            if (Number.isSafeInteger(parsedSeq) && parsedSeq > maxSeq) {
              maxSeq = parsedSeq;
            }
          }
          const nextSeqKey = String(maxSeq + 1).padStart(12, '0');
          const envKey = [
            RELAY_NAMESPACE,
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId,
            'envelopes',
            nextSeqKey,
            envId,
          ] as const;

          await storage.save(envKey, bytes);
          await storage.save(dedupKey, UTF8_ENCODER.encode(nextSeqKey));
          emit(canonicalEnvelope.spaceId, canonicalEnvelope.docId, {
            envelope: canonicalEnvelope,
            id: envId,
            type: 'envelope',
          });

          return Object.freeze({ envelopeId: envId, ok: true });
        }
      );
    },
    publishEpoch: (record) =>
      serializeDoc(record.spaceId, record.docId, async () => {
        const existing = await loadEpochs(record.spaceId, record.docId);

        // Idempotent retry of identical epoch record
        const sameSeq = existing.find((e) => e.seq === record.seq);

        if (sameSeq) {
          if (
            sameSeq.epochId === record.epochId &&
            canonicalJsonString(sameSeq) === canonicalJsonString(record)
          ) {
            return Object.freeze({ ok: true });
          }
          const head = existing.at(-1) ?? sameSeq;

          return Object.freeze({
            headEpochId: head.epochId,
            headSeq: head.seq,
            message: `Concurrent epoch conflict at seq ${record.seq}.`,
            ok: false,
            reason: 'epoch-conflict',
          });
        }

        const candidate = [...existing, record];
        const genesisId =
          existing.length > 0 ? existing[0].epochId : record.epochId;

        if (!isValidKeyEpochId(genesisId)) {
          return Object.freeze({
            message: 'Malformed genesis epochId.',
            ok: false,
            reason: 'invalid-epoch-chain',
          });
        }

        const verified = await verifyKeyEpochChain(candidate, {
          docId: record.docId,
          spaceId: record.spaceId,
          trustedGenesisEpochId: genesisId,
        });

        if (!verified.ok) {
          return Object.freeze({
            message:
              verified.reason === 'epoch-fork'
                ? `Epoch fork at seq ${verified.seq}.`
                : verified.message,
            ok: false,
            reason:
              verified.reason === 'epoch-fork'
                ? 'epoch-conflict'
                : 'invalid-epoch-chain',
          });
        }

        await storage.save(
          [
            RELAY_NAMESPACE,
            record.spaceId,
            record.docId,
            'epochs',
            String(record.seq).padStart(10, '0'),
          ],
          encodeJsonBytes(record)
        );
        emit(record.spaceId, record.docId, { record, type: 'epoch' });

        return Object.freeze({ ok: true });
      }),
    subscribe: (spaceId, docId, listener) => {
      const scope = scopeKeyOf(spaceId, docId);
      let bucket = listeners.get(scope);

      if (!bucket) {
        bucket = new Set();
        listeners.set(scope, bucket);
      }
      bucket.add(listener);

      return () => {
        const current = listeners.get(scope);

        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(scope);
      };
    },
  });
};

/** Binds a `BlindRelay` directly in-process to one `(spaceId, docId)` as a `BlindRelayTransport`. */
export const loopbackBlindRelayTransport = (
  relay: BlindRelay,
  options: Readonly<{ docId: string; spaceId: string }>
): BlindRelayTransport =>
  Object.freeze({
    listEnvelopes: (listOptions) =>
      relay.listEnvelopes(options.spaceId, options.docId, listOptions),
    listEpochs: () => relay.listEpochs(options.spaceId, options.docId),
    publishEnvelope: (envelope) => relay.publishEnvelope(envelope),
    publishEpoch: (record) => relay.publishEpoch(record),
    subscribe: (listener) =>
      relay.subscribe(options.spaceId, options.docId, listener),
  });

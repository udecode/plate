import { isValidPeerId } from '../local/coordinates';
import {
  type EncryptedEnvelope,
  isValidDekId,
  isValidKeyEpochId,
  isValidRetentionBucket,
  type KeyEpochId,
  type KeyEpochRecord,
  type VerifyKeyEpochGraphResult,
  verifyKeyEpochGraph,
} from '../local/crypto';
import {
  type BlindRelay,
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayEvent,
  type BlindRelayPublishResult,
  createBlindRelay,
} from '../local/relay';
import { RELAY_NAMESPACE } from '../local/relay-compliance';
import {
  createWireChunkBudget,
  createWireChunkReceiver,
  createWireChunkSender,
  encodeChunkAbort,
  isChunkFrame,
  parseChunkFrame,
  SYNC_DEFAULT_CHUNK_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  utf8ByteLength,
  type WireChunkReceiver,
  type WireChunkSender,
} from '../wire/chunking';
import {
  decodeStorageKey,
  encodeStorageKey,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  storageKeyPrefixBounds,
  validateStorageKey,
} from '../wire/storage-adapter';
import type { RoomSocket, RoomState, RoomStorage } from './platform';

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;

/** Wire subprotocol identifier negotiated on v2 causal BeeKEM blind-relay WebSockets and `/health`. */
export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

const AUTH_SUBPROTOCOL_PREFIX = 'relay-auth.';
const DEFAULT_MAX_ENVELOPE_BYTES = SYNC_DEFAULT_MAX_DOCUMENT_BYTES;
const DEFAULT_MAX_EPOCH_BYTES = 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_HEADS = 16;
const DEFAULT_MAX_PAGE_LIMIT = 500;
const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024;
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_TABLE_NAME = '_blind_relay_chunks';
const SQLITE_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const META_RELAY_ALARM = 'relay_alarm';
const META_EXTERNAL_ALARM = 'external_alarm';

const ALLOWED_ENVELOPE_KEYS = new Set([
  'algorithm',
  'ciphertext',
  'dekId',
  'docId',
  'epochId',
  'iv',
  'kind',
  'retentionBucket',
  'salt',
  'sig',
  'spaceId',
  'version',
  'writerDeviceId',
]);

const ALLOWED_EPOCH_KEYS = new Set([
  'checkpointEnvelopeId',
  'conflictResolutions',
  'createdAt',
  'depth',
  'docId',
  'epochId',
  'membersHash',
  'ops',
  'parentEpochIds',
  'revokedCutoff',
  'revokedDeviceIds',
  'sig',
  'signerDeviceId',
  'spaceId',
  'tree',
  'version',
]);

const ALLOWED_TREE_KEYS = new Set([
  'activeRootIndex',
  'capacity',
  'path',
  'senderLeafIndex',
  'senderWrap',
  'treeHash',
]);

const ALLOWED_PATH_ENTRY_KEYS = new Set([
  'ciphertexts',
  'derivedFromChild',
  'nodeIndex',
  'publicKey',
  'secretCommit',
]);

const ALLOWED_CIPHERTEXT_KEYS = new Set([
  'ciphertext',
  'ephemeralPublicKey',
  'iv',
  'targetNodeEpochId',
  'targetNodeIndex',
]);

const ALLOWED_MEMBER_INPUT_KEYS = new Set([
  'agreementPublicKey',
  'deviceId',
  'role',
  'signingPublicKey',
]);

const ALLOWED_CONFLICT_RESOLUTION_KEYS = new Set([
  'deviceId',
  'kind',
  'winningEpochId',
]);

const VALID_CONFLICT_RESOLUTION_KINDS = new Set([
  'compromised-admin-branch-excluded',
  'leaf-slot-relocated',
  'mutual-admin-tiebreak',
  'revoke-beats-add',
  'role-downgrade-wins',
]);

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  'children',
  'content',
  'dek',
  'document',
  'epochKey',
  'plaintext',
  'privateKey',
  'secret',
  'value',
]);

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/** Hibernation-safe attachment persisted on each authenticated blind-relay WebSocket. */
export type BlindRelaySocketAttachment = Readonly<{
  access: 'edit' | 'read' | 'suggest';
  actor: string;
  /** Token expiration timestamp in Unix seconds. */
  exp: number;
  jti?: string;
  version: 1;
}>;

/** Session returned by `BlindRelayRoomHostOptions.authorize`. */
export type BlindRelayAuthorizedSession = Readonly<{
  access: 'edit' | 'read' | 'suggest';
  actor: string;
  /** Token expiration timestamp in Unix seconds. */
  exp: number;
  jti?: string;
}>;

/** Request context supplied to `BlindRelayRoomHostOptions.authorize`. */
export type BlindRelayAuthorizeContext = Readonly<{
  docId: string;
  documentId: string;
  isWebSocketUpgrade: boolean;
  request: Request;
  spaceId: string;
  token: string | null;
}>;

/** Options for `appendOnlySqliteStorage`. */
export type AppendOnlySqliteStorageOptions = Readonly<{
  tableName?: string;
}>;

/** Options for `BlindRelayRoomHost`. */
export type BlindRelayRoomHostOptions = Readonly<{
  /**
   * Allowed browser origins for CORS and DNS-rebinding defense.
   * When omitted, any request carrying an `Origin` header returns HTTP 403.
   */
  allowedOrigins?:
    | readonly string[]
    | ((origin: string, request: Request) => boolean);
  /** Whether a fresh room without `trustedGenesisEpochId` may accept its first genesis epoch (defaults to `true` when `trustedGenesisEpochId` is omitted, `false` otherwise). */
  allowBootstrapGenesis?: boolean;
  /**
   * Required fail-closed authorizer evaluated on every HTTP request and WebSocket upgrade.
   * Returning `null` or throwing denies with HTTP 401.
   */
  authorize: (
    context: BlindRelayAuthorizeContext
  ) =>
    | BlindRelayAuthorizedSession
    | null
    | Promise<BlindRelayAuthorizedSession | null>;
  /** Custom 101 WebSocket response builder for non-workerd test harnesses. */
  createUpgradeResponse?: (client: unknown, headers: Headers) => Response;
  /** Custom WebSocketPair factory for non-workerd test harnesses. */
  createWebSocketPair?: () => Readonly<{ client: unknown; server: RoomSocket }>;
  /** E2EE document ID pinned to this Durable Object instance. */
  docId?: string;
  /** Application document ID bound to this DO (defaults to `state.id.name ?? docId`). */
  documentId?: string;
  /**
   * Optional revocation hook checked on HTTP requests, WebSocket messages, fan-out, and alarms.
   * When configured, every authorized session MUST carry a non-empty `jti` (fail-closed).
   */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Maximum concurrent causal DAG heads admitted before requiring a merge epoch (defaults to `16`). */
  maxConcurrentHeads?: number;
  /** Maximum canonical UTF-8 byte length of one stored `EncryptedEnvelope` (defaults to `256 KiB`). */
  maxEnvelopeBytes?: number;
  /** Maximum canonical UTF-8 byte length of one stored `KeyEpochRecord` (defaults to `1 MiB`). */
  maxEpochBytes?: number;
  /** Maximum envelopes returned per cursor page (defaults to `500`). */
  maxPageLimit?: number;
  /** Maximum streaming HTTP or WebSocket message byte length (defaults to `1 MiB`). */
  maxRequestBytes?: number;
  /** Maximum allowed causal depth lag for non-revoked writers (defaults to `0`). */
  maxStaleEpochLag?: number;
  /** E2EE workspace/space ID pinned to this Durable Object instance (defaults to `'default'`). */
  spaceId?: string;
  /** Optional SQLite table name for append-only blind relay chunks. */
  tableName?: string;
  /** Optional pinned genesis `KeyEpochId` enforced on first epoch publication and integrity checks. */
  trustedGenesisEpochId?: KeyEpochId;
}>;

/** Options or per-instance factory accepted by `blindRelayRoom(options)`. */
export type BlindRelayRoomOptions<TEnv = unknown> =
  | BlindRelayRoomHostOptions
  | ((state: RoomState, env: TEnv) => BlindRelayRoomHostOptions);

type BlindRelayWsClientMessage =
  | Readonly<{ requestId?: string; type: 'ping' }>
  | Readonly<{ requestId?: string; type: 'list-epochs' }>
  | Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
      requestId?: string;
      type: 'list-envelopes';
    }>
  | Readonly<{
      record: unknown;
      requestId?: string;
      type: 'publish-epoch';
    }>
  | Readonly<{
      envelope: unknown;
      requestId?: string;
      type: 'publish-envelope';
    }>;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buf = new ArrayBuffer(bytes.byteLength);

  new Uint8Array(buf).set(bytes);

  return buf;
};

const toUint8Array = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);

    copy.set(value);

    return copy;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength
    );
    const copy = new Uint8Array(view.byteLength);

    copy.set(view);

    return copy;
  }
  throw new Error('Durable Object SQLite returned a non-binary BLOB payload.');
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

const validateTableName = (tableName: string): void => {
  if (!SQLITE_TABLE_PATTERN.test(tableName)) {
    throw new Error(
      `Invalid SQLite tableName "${tableName}": expected ${SQLITE_TABLE_PATTERN.source}.`
    );
  }
};

/**
 * Creates a strictly append-only `StorageAdapter` backed by Cloudflare Durable Object SQLite.
 * Uses a single `transactionSync` (`INSERT OR IGNORE` + `SELECT` byte-equality check) so
 * concurrent saves can never overwrite an existing key with different bytes, and deletions fail closed.
 */
const APPEND_ONLY_PART_BYTES = 2 * 1024 * 1024;
const APPEND_ONLY_CHUNKED_MAGIC = new Uint8Array([
  0x50, 0x4c, 0x43, 0x48, 0x4b, 0x31, 0x00, 0xff,
]);

const isChunkedMarker = (data: Uint8Array): boolean =>
  data.byteLength === APPEND_ONLY_CHUNKED_MAGIC.byteLength &&
  bytesEqual(data, APPEND_ONLY_CHUNKED_MAGIC);

/**
 * Creates a Cloudflare Durable Object SQLite `StorageAdapter` for append-only
 * blind-relay epochs and chunked multi-part encrypted envelopes.
 */
export const appendOnlySqliteStorage = (
  storage: RoomStorage,
  options: AppendOnlySqliteStorageOptions = {}
): StorageAdapter => {
  const tableName = options.tableName ?? DEFAULT_TABLE_NAME;
  const partsTableName = `${tableName}_parts`;

  validateTableName(tableName);

  let initialized = false;
  const ensureTable = (): void => {
    if (initialized) return;
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL)`
    );
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${partsTableName}" (storage_key TEXT NOT NULL COLLATE BINARY, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (storage_key, part))`
    );
    initialized = true;
  };

  const readRowData = (encodedKey: string, raw: unknown): Uint8Array => {
    const direct = toUint8Array(raw);

    if (!isChunkedMarker(direct)) return direct;
    const partRows = storage.sql
      .exec(
        `SELECT data FROM "${partsTableName}" WHERE storage_key = ? ORDER BY part ASC`,
        encodedKey
      )
      .toArray();
    const parts = partRows.map((r) => toUint8Array(r.data));
    let total = 0;

    for (const part of parts) total += part.byteLength;
    const combined = new Uint8Array(total);
    let offset = 0;

    for (const part of parts) {
      combined.set(part, offset);
      offset += part.byteLength;
    }

    return combined;
  };

  return Object.freeze({
    load: (key: StorageKey): Promise<Uint8Array | null> => {
      try {
        validateStorageKey(key, false);
        ensureTable();
        const encodedKey = encodeStorageKey(key);
        const rows = storage.sql
          .exec(
            `SELECT data FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
            encodedKey
          )
          .toArray();
        const row = rows[0];

        return Promise.resolve(row ? readRowData(encodedKey, row.data) : null);
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    },
    loadRange: (keyPrefix: StorageKey): Promise<readonly StorageChunk[]> => {
      try {
        validateStorageKey(keyPrefix, true);
        ensureTable();
        const bounds = storageKeyPrefixBounds(keyPrefix);
        const rows =
          bounds === null
            ? storage.sql
                .exec(
                  `SELECT storage_key, data FROM "${tableName}" ORDER BY storage_key ASC`
                )
                .toArray()
            : storage.sql
                .exec(
                  `SELECT storage_key, data FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key ASC`,
                  bounds.start,
                  bounds.end
                )
                .toArray();

        return Promise.resolve(
          Object.freeze(
            rows.map((row) => {
              if (typeof row.storage_key !== 'string') {
                throw new Error(
                  'Durable Object SQLite returned a non-string storage_key.'
                );
              }

              return Object.freeze({
                data: readRowData(row.storage_key, row.data),
                key: decodeStorageKey(row.storage_key),
              });
            })
          )
        );
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    },
    remove: (key: StorageKey): Promise<void> => {
      try {
        validateStorageKey(key, false);
        // Only shreddable DEK slots may be deleted (#41 NIST SP 800-88 Rev. 2);
        // epochs, envelopes, and WORM compliance ledger records remain strictly append-only.
        if (
          key.length !== 7 ||
          key[0] !== RELAY_NAMESPACE ||
          key[3] !== 'deks'
        ) {
          return Promise.reject(
            new Error('Append-only BlindRelay storage refuses key deletion.')
          );
        }
        ensureTable();
        const encodedKey = encodeStorageKey(key);

        storage.transactionSync(() => {
          storage.sql.exec(
            `DELETE FROM "${partsTableName}" WHERE storage_key = ?`,
            encodedKey
          );
          storage.sql.exec(
            `DELETE FROM "${tableName}" WHERE storage_key = ?`,
            encodedKey
          );
        });

        return Promise.resolve();
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    },
    removeRange: () =>
      Promise.reject(
        new Error('Append-only BlindRelay storage refuses range deletion.')
      ),
    save: (key: StorageKey, data: Uint8Array): Promise<void> => {
      try {
        validateStorageKey(key, false);
        const encodedKey = encodeStorageKey(key);
        const needsParts = data.byteLength > APPEND_ONLY_PART_BYTES;

        ensureTable();
        storage.transactionSync(() => {
          const existingRows = storage.sql
            .exec(
              `SELECT data FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
              encodedKey
            )
            .toArray();

          if (existingRows[0]) {
            const existingBytes = readRowData(encodedKey, existingRows[0].data);

            if (!bytesEqual(existingBytes, data)) {
              throw new Error(
                'Append-only BlindRelay storage refuses overwriting an existing key.'
              );
            }

            return;
          }

          if (!needsParts) {
            storage.sql.exec(
              `INSERT INTO "${tableName}" (storage_key, data) VALUES (?, ?)`,
              encodedKey,
              toArrayBuffer(data)
            );

            return;
          }

          for (
            let start = 0, part = 0;
            start < data.byteLength;
            start += APPEND_ONLY_PART_BYTES, part += 1
          ) {
            const slice = data.subarray(
              start,
              Math.min(data.byteLength, start + APPEND_ONLY_PART_BYTES)
            );

            storage.sql.exec(
              `INSERT INTO "${partsTableName}" (storage_key, part, data) VALUES (?, ?, ?)`,
              encodedKey,
              part,
              toArrayBuffer(slice)
            );
          }
          storage.sql.exec(
            `INSERT INTO "${tableName}" (storage_key, data) VALUES (?, ?)`,
            encodedKey,
            toArrayBuffer(APPEND_ONLY_CHUNKED_MAGIC)
          );
        });

        return Promise.resolve();
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    },
  });
};

const isOriginAllowed = (
  origin: string,
  request: Request,
  allowedOrigins: BlindRelayRoomHostOptions['allowedOrigins']
): boolean => {
  if (!origin || origin === 'null') return false;
  if (!allowedOrigins) return false;
  if (typeof allowedOrigins === 'function') {
    return Boolean(allowedOrigins(origin, request));
  }

  return allowedOrigins.includes(origin);
};

const buildHeaders = (
  allowedOrigin: string | null,
  extra?: Readonly<Record<string, string>>
): Headers => {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    Vary: allowedOrigin ? 'Authorization, Origin' : 'Authorization',
    ...extra,
  });

  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
  }

  return headers;
};

const jsonResponse = (
  body: unknown,
  status: number,
  allowedOrigin: string | null
): Response =>
  Response.json(body, {
    headers: buildHeaders(allowedOrigin, {
      'Content-Type': 'application/json; charset=utf-8',
    }),
    status,
  });

const extractBearerHeader = (request: Request): string | null => {
  const header = request.headers.get('authorization');

  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();

  return token && token.length > 0 ? token : null;
};

const extractWebSocketSubprotocolToken = (
  request: Request
): Readonly<{
  hasRelayProtocol: boolean;
  token: string | null;
}> => {
  const raw = request.headers.get('sec-websocket-protocol');

  if (!raw) return { hasRelayProtocol: false, token: null };
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  let hasRelayProtocol = false;
  let token: string | null = null;

  for (const part of parts) {
    if (part === BLIND_RELAY_PROTOCOL) {
      hasRelayProtocol = true;
    } else if (part.startsWith(AUTH_SUBPROTOCOL_PREFIX)) {
      const candidate = part.slice(AUTH_SUBPROTOCOL_PREFIX.length).trim();

      if (candidate.length > 0) token = candidate;
    }
  }

  return { hasRelayProtocol, token };
};

const readBoundedText = async (
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false }> => {
  const contentLength = request.headers.get('content-length');

  if (contentLength !== null) {
    const parsed = Number.parseInt(contentLength, 10);

    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false };
    }
  }

  if (!request.body) {
    return { ok: true, text: '' };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);

        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: textDecoder.decode(combined) };
};

const validateAllowedKeys = (
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string
): string | null => {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key) || !allowed.has(key)) {
      return `Rejected unsupported ${context} field "${key}".`;
    }
  }

  return null;
};

const validateCiphertextEntry = (raw: unknown): string | null => {
  if (!isPlainRecord(raw)) {
    return 'TreePathCiphertext must be a JSON object.';
  }
  const keyErr = validateAllowedKeys(
    raw,
    ALLOWED_CIPHERTEXT_KEYS,
    'TreePathCiphertext'
  );

  if (keyErr) return keyErr;
  if (
    typeof raw.ciphertext !== 'string' ||
    typeof raw.ephemeralPublicKey !== 'string' ||
    typeof raw.iv !== 'string' ||
    typeof raw.targetNodeIndex !== 'number' ||
    !Number.isSafeInteger(raw.targetNodeIndex) ||
    raw.targetNodeIndex < 0 ||
    (raw.targetNodeEpochId !== 'leaf' &&
      raw.targetNodeEpochId !== 'self' &&
      !isValidKeyEpochId(raw.targetNodeEpochId))
  ) {
    return 'Malformed TreePathCiphertext entry.';
  }

  return null;
};

const validateRatchetTreeUpdate = (raw: unknown): string | null => {
  if (!isPlainRecord(raw)) {
    return 'KeyEpochRecord.tree must be a JSON object.';
  }
  const treeErr = validateAllowedKeys(
    raw,
    ALLOWED_TREE_KEYS,
    'RatchetTreeUpdate'
  );

  if (treeErr) return treeErr;
  if (
    typeof raw.activeRootIndex !== 'number' ||
    !Number.isSafeInteger(raw.activeRootIndex) ||
    raw.activeRootIndex < 0 ||
    typeof raw.capacity !== 'number' ||
    !Number.isSafeInteger(raw.capacity) ||
    raw.capacity < 1 ||
    typeof raw.senderLeafIndex !== 'number' ||
    !Number.isSafeInteger(raw.senderLeafIndex) ||
    raw.senderLeafIndex < 0 ||
    typeof raw.treeHash !== 'string' ||
    raw.treeHash.length === 0 ||
    !Array.isArray(raw.path)
  ) {
    return 'Malformed RatchetTreeUpdate payload.';
  }
  if (raw.senderWrap !== undefined) {
    const wrapErr = validateCiphertextEntry(raw.senderWrap);

    if (wrapErr) return wrapErr;
  }
  for (const entry of raw.path) {
    if (!isPlainRecord(entry)) {
      return 'RatchetTreePathEntry must be a JSON object.';
    }
    const entryErr = validateAllowedKeys(
      entry,
      ALLOWED_PATH_ENTRY_KEYS,
      'RatchetTreePathEntry'
    );

    if (entryErr) return entryErr;
    if (
      typeof entry.nodeIndex !== 'number' ||
      !Number.isSafeInteger(entry.nodeIndex) ||
      entry.nodeIndex < 0 ||
      typeof entry.publicKey !== 'string' ||
      entry.publicKey.length === 0 ||
      typeof entry.secretCommit !== 'string' ||
      entry.secretCommit.length === 0 ||
      !Array.isArray(entry.ciphertexts) ||
      (entry.derivedFromChild !== undefined &&
        (typeof entry.derivedFromChild !== 'number' ||
          !Number.isSafeInteger(entry.derivedFromChild) ||
          entry.derivedFromChild < 0))
    ) {
      return 'Malformed RatchetTreePathEntry payload.';
    }
    for (const ct of entry.ciphertexts) {
      const ctErr = validateCiphertextEntry(ct);

      if (ctErr) return ctErr;
    }
  }

  return null;
};

const validateEpochOp = (raw: unknown): string | null => {
  if (!isPlainRecord(raw) || typeof raw.kind !== 'string') {
    return 'EpochMembershipOp must be a JSON object with kind.';
  }

  switch (raw.kind) {
    case 'add': {
      const err = validateAllowedKeys(
        raw,
        new Set(['kind', 'member']),
        'EpochMembershipOp'
      );

      if (err) return err;
      if (!isPlainRecord(raw.member)) {
        return 'Add EpochMembershipOp requires member object.';
      }
      const memberErr = validateAllowedKeys(
        raw.member,
        ALLOWED_MEMBER_INPUT_KEYS,
        'E2eeMemberInput'
      );

      if (memberErr) return memberErr;
      if (
        typeof raw.member.deviceId !== 'string' ||
        raw.member.deviceId.length === 0 ||
        typeof raw.member.signingPublicKey !== 'string' ||
        typeof raw.member.agreementPublicKey !== 'string' ||
        (raw.member.role !== 'admin' &&
          raw.member.role !== 'edit' &&
          raw.member.role !== 'read')
      ) {
        return 'Malformed E2eeMemberInput in add op.';
      }

      return null;
    }
    case 'revoke': {
      const err = validateAllowedKeys(
        raw,
        new Set(['deviceId', 'kind']),
        'EpochMembershipOp'
      );

      if (err) return err;
      if (typeof raw.deviceId !== 'string' || raw.deviceId.length === 0) {
        return 'Malformed revoke op.';
      }

      return null;
    }
    case 'set-role': {
      const err = validateAllowedKeys(
        raw,
        new Set(['deviceId', 'kind', 'role']),
        'EpochMembershipOp'
      );

      if (err) return err;
      if (
        typeof raw.deviceId !== 'string' ||
        raw.deviceId.length === 0 ||
        (raw.role !== 'admin' && raw.role !== 'edit' && raw.role !== 'read')
      ) {
        return 'Malformed set-role op.';
      }

      return null;
    }
    case 'rotate-leaf-key': {
      const err = validateAllowedKeys(
        raw,
        new Set(['agreementPublicKey', 'deviceId', 'kind']),
        'EpochMembershipOp'
      );

      if (err) return err;
      if (
        typeof raw.deviceId !== 'string' ||
        raw.deviceId.length === 0 ||
        typeof raw.agreementPublicKey !== 'string' ||
        raw.agreementPublicKey.length === 0
      ) {
        return 'Malformed rotate-leaf-key op.';
      }

      return null;
    }
    default: {
      return `Unsupported EpochMembershipOp kind "${raw.kind}".`;
    }
  }
};

const validateEnvelopeInput = (
  raw: unknown,
  expectedSpaceId: string,
  expectedDocId: string
):
  | Readonly<{ envelope: EncryptedEnvelope; ok: true }>
  | Readonly<{
      message: string;
      ok: false;
      reason: 'unauthorized' | 'unsupported-version';
    }> => {
  if (!isPlainRecord(raw)) {
    return {
      message: 'Encrypted envelope must be a JSON object.',
      ok: false,
      reason: 'unsupported-version',
    };
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key) || !ALLOWED_ENVELOPE_KEYS.has(key)) {
      return {
        message: `Rejected non-encrypted or unsupported envelope field "${key}".`,
        ok: false,
        reason: 'unsupported-version',
      };
    }
  }

  const isV1 =
    raw.version === 1 &&
    raw.dekId === undefined &&
    raw.retentionBucket === undefined;
  const isV2 =
    raw.version === 2 &&
    isValidDekId(raw.dekId) &&
    isValidRetentionBucket(raw.retentionBucket);

  if (
    (!isV1 && !isV2) ||
    raw.algorithm !== 'aes-256-gcm+hkdf+ed25519' ||
    typeof raw.spaceId !== 'string' ||
    typeof raw.docId !== 'string' ||
    !isValidKeyEpochId(raw.epochId) ||
    typeof raw.writerDeviceId !== 'string' ||
    raw.writerDeviceId.length === 0 ||
    (raw.kind !== 'inc' &&
      raw.kind !== 'snap' &&
      raw.kind !== 'shallow' &&
      raw.kind !== 'snap-chunk' &&
      raw.kind !== 'snap-manifest' &&
      raw.kind !== 'blob') ||
    typeof raw.salt !== 'string' ||
    raw.salt.length === 0 ||
    typeof raw.iv !== 'string' ||
    raw.iv.length === 0 ||
    typeof raw.ciphertext !== 'string' ||
    raw.ciphertext.length === 0 ||
    typeof raw.sig !== 'string' ||
    raw.sig.length === 0
  ) {
    return {
      message:
        'Payload is not a valid v1/v2 aes-256-gcm+hkdf+ed25519 envelope.',
      ok: false,
      reason: 'unsupported-version',
    };
  }

  if (raw.spaceId !== expectedSpaceId || raw.docId !== expectedDocId) {
    return {
      message:
        'Envelope (spaceId, docId) does not match this blind relay room.',
      ok: false,
      reason: 'unauthorized',
    };
  }

  const envelope: EncryptedEnvelope = isV2
    ? Object.freeze({
        algorithm: raw.algorithm,
        ciphertext: raw.ciphertext,
        dekId: raw.dekId as string,
        docId: raw.docId,
        epochId: raw.epochId,
        iv: raw.iv,
        kind: raw.kind,
        retentionBucket: raw.retentionBucket as string,
        salt: raw.salt,
        sig: raw.sig,
        spaceId: raw.spaceId,
        version: 2 as const,
        writerDeviceId: raw.writerDeviceId,
      })
    : Object.freeze({
        algorithm: raw.algorithm,
        ciphertext: raw.ciphertext,
        docId: raw.docId,
        epochId: raw.epochId,
        iv: raw.iv,
        kind: raw.kind,
        salt: raw.salt,
        sig: raw.sig,
        spaceId: raw.spaceId,
        version: 1 as const,
        writerDeviceId: raw.writerDeviceId,
      });

  return {
    envelope,
    ok: true,
  };
};

const validateEpochInput = (
  raw: unknown,
  expectedSpaceId: string,
  expectedDocId: string
):
  | Readonly<{ ok: true; record: KeyEpochRecord }>
  | Readonly<{
      message: string;
      ok: false;
      reason: 'invalid-epoch-chain' | 'unauthorized';
    }> => {
  if (!isPlainRecord(raw)) {
    return {
      message: 'KeyEpochRecord must be a JSON object.',
      ok: false,
      reason: 'invalid-epoch-chain',
    };
  }

  const topErr = validateAllowedKeys(raw, ALLOWED_EPOCH_KEYS, 'KeyEpochRecord');

  if (topErr) {
    return {
      message: topErr,
      ok: false,
      reason: 'invalid-epoch-chain',
    };
  }

  if (
    raw.version !== 2 ||
    typeof raw.spaceId !== 'string' ||
    typeof raw.docId !== 'string' ||
    !isValidKeyEpochId(raw.epochId) ||
    typeof raw.depth !== 'number' ||
    !Number.isSafeInteger(raw.depth) ||
    raw.depth < 0 ||
    typeof raw.createdAt !== 'number' ||
    !Number.isFinite(raw.createdAt) ||
    typeof raw.membersHash !== 'string' ||
    raw.membersHash.length === 0 ||
    typeof raw.signerDeviceId !== 'string' ||
    raw.signerDeviceId.length === 0 ||
    typeof raw.sig !== 'string' ||
    raw.sig.length === 0 ||
    !Array.isArray(raw.parentEpochIds) ||
    !raw.parentEpochIds.every((id) => isValidKeyEpochId(id)) ||
    !Array.isArray(raw.ops) ||
    !Array.isArray(raw.revokedDeviceIds) ||
    !raw.revokedDeviceIds.every((id) => typeof id === 'string' && id.length > 0)
  ) {
    return {
      message: 'Malformed v2 KeyEpochRecord payload.',
      ok: false,
      reason: 'invalid-epoch-chain',
    };
  }

  if (
    raw.checkpointEnvelopeId !== undefined &&
    (typeof raw.checkpointEnvelopeId !== 'string' ||
      raw.checkpointEnvelopeId.length === 0)
  ) {
    return {
      message: 'Malformed checkpointEnvelopeId on KeyEpochRecord.',
      ok: false,
      reason: 'invalid-epoch-chain',
    };
  }

  // Validate revokedCutoff as a peerId -> positive safe int map without applying
  // FORBIDDEN_PLAINTEXT_KEYS to peer IDs (preventing false positives on peer IDs).
  if (raw.revokedCutoff !== undefined) {
    if (!isPlainRecord(raw.revokedCutoff)) {
      return {
        message: 'KeyEpochRecord.revokedCutoff must be a plain object.',
        ok: false,
        reason: 'invalid-epoch-chain',
      };
    }
    for (const [peer, counter] of Object.entries(raw.revokedCutoff)) {
      if (
        !isValidPeerId(peer) ||
        typeof counter !== 'number' ||
        !Number.isSafeInteger(counter) ||
        counter < 0
      ) {
        return {
          message: `Malformed revokedCutoff entry for peer "${peer}".`,
          ok: false,
          reason: 'invalid-epoch-chain',
        };
      }
    }
  }

  if (raw.conflictResolutions !== undefined) {
    if (!Array.isArray(raw.conflictResolutions)) {
      return {
        message: 'KeyEpochRecord.conflictResolutions must be an array.',
        ok: false,
        reason: 'invalid-epoch-chain',
      };
    }
    for (const item of raw.conflictResolutions) {
      if (!isPlainRecord(item)) {
        return {
          message: 'EpochConflictResolution must be a JSON object.',
          ok: false,
          reason: 'invalid-epoch-chain',
        };
      }
      const itemErr = validateAllowedKeys(
        item,
        ALLOWED_CONFLICT_RESOLUTION_KEYS,
        'EpochConflictResolution'
      );

      if (itemErr) {
        return {
          message: itemErr,
          ok: false,
          reason: 'invalid-epoch-chain',
        };
      }
      if (
        typeof item.deviceId !== 'string' ||
        item.deviceId.length === 0 ||
        typeof item.kind !== 'string' ||
        !VALID_CONFLICT_RESOLUTION_KINDS.has(item.kind) ||
        !isValidKeyEpochId(item.winningEpochId)
      ) {
        return {
          message: 'Malformed EpochConflictResolution entry.',
          ok: false,
          reason: 'invalid-epoch-chain',
        };
      }
    }
  }

  for (const op of raw.ops) {
    const opErr = validateEpochOp(op);

    if (opErr) {
      return {
        message: opErr,
        ok: false,
        reason: 'invalid-epoch-chain',
      };
    }
  }

  const treeErr = validateRatchetTreeUpdate(raw.tree);

  if (treeErr) {
    return {
      message: treeErr,
      ok: false,
      reason: 'invalid-epoch-chain',
    };
  }

  if (raw.spaceId !== expectedSpaceId || raw.docId !== expectedDocId) {
    return {
      message:
        'KeyEpochRecord (spaceId, docId) does not match this blind relay room.',
      ok: false,
      reason: 'unauthorized',
    };
  }

  return {
    ok: true,
    record: raw as unknown as KeyEpochRecord,
  };
};

const normalizeEndpoint = (pathname: string): string => {
  const trimmed = pathname.replace(/\/+$/, '') || '/';

  if (trimmed === '/health') return '/health';
  if (trimmed === '/epochs' || trimmed.endsWith('/epochs')) return '/epochs';
  if (trimmed === '/envelopes' || trimmed.endsWith('/envelopes')) {
    return '/envelopes';
  }
  if (trimmed === '/ws' || trimmed.endsWith('/ws')) return '/ws';

  return trimmed;
};

const statusForPublishEnvelopeResult = (
  result: BlindRelayPublishResult
): number => {
  if (result.ok) return 200;
  switch (result.reason) {
    case 'size': {
      return 413;
    }
    case 'unauthorized': {
      return 403;
    }
    case 'key-pending':
    case 'stale-epoch': {
      return 409;
    }
    default: {
      return 400;
    }
  }
};

const statusForPublishEpochResult = (result: BlindRelayEpochResult): number => {
  if (result.ok) return 200;
  switch (result.reason) {
    case 'epoch-conflict':
    case 'stale-heads':
    case 'too-many-heads': {
      return 409;
    }
    case 'size': {
      return 413;
    }
    case 'unauthorized': {
      return 403;
    }
    default: {
      return 400;
    }
  }
};

const readSocketAttachment = (
  ws: RoomSocket
): BlindRelaySocketAttachment | null => {
  try {
    const raw = ws.deserializeAttachment();

    if (!isPlainRecord(raw)) return null;
    if (
      raw.version !== 1 ||
      typeof raw.actor !== 'string' ||
      !raw.actor ||
      (raw.access !== 'read' &&
        raw.access !== 'suggest' &&
        raw.access !== 'edit') ||
      typeof raw.exp !== 'number' ||
      !Number.isSafeInteger(raw.exp)
    ) {
      return null;
    }

    return {
      access: raw.access,
      actor: raw.actor,
      exp: raw.exp,
      ...(typeof raw.jti === 'string' && raw.jti ? { jti: raw.jti } : {}),
      version: 1,
    };
  } catch {
    return null;
  }
};

const createDefaultWebSocketPair = (): Readonly<{
  client: unknown;
  server: RoomSocket;
}> => {
  if (typeof WebSocketPair !== 'function') {
    throw new Error(
      'WebSocketPair is unavailable in this runtime. Pass options.createWebSocketPair in non-workerd tests.'
    );
  }
  const pair = new WebSocketPair();

  return { client: pair[0], server: pair[1] };
};

/**
 * First-class Cloudflare Durable Object host for zero-knowledge E2EE blind relay rooms.
 * Stores only signed v2 causal BeeKEM `KeyEpochRecord`s and ciphertext `EncryptedEnvelope`s
 * in append-only DO SQLite, enforces fail-closed authorization and revocation checks,
 * manages hibernatable WebSockets with alarm-driven expiry (preserving external alarms),
 * and never receives, derives, or persists any plaintext or DEK.
 */
export class BlindRelayRoomHost {
  readonly docId: string;
  readonly documentId: string;
  readonly relay: BlindRelay;
  readonly spaceId: string;

  #alarmChain: Promise<void> = Promise.resolve();
  #alarmEpoch = 0;
  readonly #allowedOrigins: BlindRelayRoomHostOptions['allowedOrigins'];
  readonly #authorize: BlindRelayRoomHostOptions['authorize'];
  readonly #createUpgradeResponse: BlindRelayRoomHostOptions['createUpgradeResponse'];
  readonly #createWebSocketPair: BlindRelayRoomHostOptions['createWebSocketPair'];
  #fanoutChain: Promise<void> = Promise.resolve();
  readonly #chunkBudget: ReturnType<typeof createWireChunkBudget>;
  readonly #chunkBytes: number;
  readonly #isRevoked?: (jti: string) => boolean | Promise<boolean>;
  readonly #maxInboundLogicalBytes: number;
  readonly #maxPageLimit: number;
  readonly #maxRequestBytes: number;
  #metaTableReady = false;
  readonly #metaTableName: string;
  readonly #socketReceivers = new Map<RoomSocket, WireChunkReceiver>();
  readonly #socketSenders = new Map<RoomSocket, WireChunkSender>();
  readonly #state: RoomState;
  readonly #trustedGenesisEpochId?: KeyEpochId;
  readonly #unsubscribeRelay: () => void;

  constructor(state: RoomState, options: BlindRelayRoomHostOptions) {
    if (typeof options.authorize !== 'function') {
      throw new Error(
        'BlindRelayRoomHost requires an authorize callback (fail-closed).'
      );
    }

    const resolvedDocumentId =
      options.documentId ?? state.id.name ?? options.docId;

    if (!resolvedDocumentId) {
      throw new Error(
        'BlindRelayRoomHost requires state.id.name, options.documentId, or options.docId.'
      );
    }

    const tableName = options.tableName ?? DEFAULT_TABLE_NAME;

    validateTableName(tableName);

    this.documentId = resolvedDocumentId;
    this.docId = options.docId ?? resolvedDocumentId;
    this.spaceId = options.spaceId ?? 'default';
    this.#state = state;
    this.#authorize = options.authorize;
    this.#allowedOrigins = options.allowedOrigins;
    this.#isRevoked = options.isRevoked;
    this.#trustedGenesisEpochId = options.trustedGenesisEpochId;
    this.#metaTableName = `${tableName}_meta`;
    this.#maxPageLimit = Math.max(
      1,
      Math.floor(options.maxPageLimit ?? DEFAULT_MAX_PAGE_LIMIT)
    );
    this.#createWebSocketPair = options.createWebSocketPair;
    this.#createUpgradeResponse = options.createUpgradeResponse;

    const explicitMaxRequestBytes =
      options.maxRequestBytes === undefined
        ? undefined
        : Math.max(1024, Math.floor(options.maxRequestBytes));
    const maxEnvelopeBytes = Math.max(
      1024,
      Math.floor(
        options.maxEnvelopeBytes ??
          (explicitMaxRequestBytes !== undefined
            ? Math.min(explicitMaxRequestBytes, DEFAULT_MAX_ENVELOPE_BYTES)
            : DEFAULT_MAX_ENVELOPE_BYTES)
      )
    );
    this.#maxRequestBytes =
      explicitMaxRequestBytes ??
      Math.max(DEFAULT_MAX_REQUEST_BYTES, maxEnvelopeBytes + 64 * 1024);
    this.#maxInboundLogicalBytes =
      explicitMaxRequestBytes ??
      Math.max(this.#maxRequestBytes, maxEnvelopeBytes + 64 * 1024);
    this.#chunkBudget = createWireChunkBudget(
      Math.max(SYNC_DEFAULT_MAX_DOCUMENT_BYTES * 2, maxEnvelopeBytes * 2)
    );
    this.#chunkBytes = Math.min(
      SYNC_DEFAULT_CHUNK_BYTES,
      Math.max(1024, this.#maxRequestBytes - 1024)
    );
    const maxEpochBytes = Math.max(
      1024,
      Math.floor(
        options.maxEpochBytes ??
          Math.min(this.#maxRequestBytes, DEFAULT_MAX_EPOCH_BYTES)
      )
    );

    const storage = appendOnlySqliteStorage(state.storage, { tableName });

    this.relay = createBlindRelay({
      ...(options.allowBootstrapGenesis !== undefined
        ? { allowBootstrapGenesis: options.allowBootstrapGenesis }
        : {}),
      maxConcurrentHeads:
        options.maxConcurrentHeads ?? DEFAULT_MAX_CONCURRENT_HEADS,
      maxEnvelopeBytes,
      maxEpochBytes,
      ...(options.maxStaleEpochLag !== undefined
        ? { maxStaleEpochLag: options.maxStaleEpochLag }
        : {}),
      storage,
      ...(options.trustedGenesisEpochId !== undefined
        ? { trustedGenesisEpochId: options.trustedGenesisEpochId }
        : {}),
    });

    this.#unsubscribeRelay = this.relay.subscribe(
      this.spaceId,
      this.docId,
      (event) => {
        this.#enqueueFanout(event);
      }
    );
  }

  listEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.relay.listEpochs(this.spaceId, this.docId);
  }

  listEnvelopes(
    options: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }> = {}
  ): Promise<BlindRelayEnvelopePage> {
    const requestedLimit =
      options.limit !== undefined && Number.isFinite(options.limit)
        ? Math.max(1, Math.min(this.#maxPageLimit, Math.floor(options.limit)))
        : DEFAULT_PAGE_LIMIT;

    return this.relay.listEnvelopes(this.spaceId, this.docId, {
      ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      limit: requestedLimit,
      ...(options.maxResponseBytes !== undefined &&
      Number.isFinite(options.maxResponseBytes) &&
      options.maxResponseBytes > 0
        ? { maxResponseBytes: Math.floor(options.maxResponseBytes) }
        : {}),
    });
  }

  async publishEpoch(record: unknown): Promise<BlindRelayEpochResult> {
    const validated = validateEpochInput(record, this.spaceId, this.docId);

    if (!validated.ok) {
      return Object.freeze({
        message: validated.message,
        ok: false,
        reason: validated.reason,
      });
    }

    const result = await this.relay.publishEpoch(validated.record);

    if (result.ok) {
      await this.#fanoutChain;
    }

    return result;
  }

  async publishEnvelope(envelope: unknown): Promise<BlindRelayPublishResult> {
    const validated = validateEnvelopeInput(envelope, this.spaceId, this.docId);

    if (!validated.ok) {
      return Object.freeze({
        message: validated.message,
        ok: false,
        reason: validated.reason,
      });
    }

    const result = await this.relay.publishEnvelope(validated.envelope);

    if (result.ok) {
      await this.#fanoutChain;
    }

    return result;
  }

  subscribe(listener: (event: BlindRelayEvent) => void): () => void {
    return this.relay.subscribe(this.spaceId, this.docId, listener);
  }

  /** Verifies the persisted SQLite causal `KeyEpochRecord` DAG against genesis. */
  async verifyEpochIntegrity(): Promise<
    | VerifyKeyEpochGraphResult
    | Readonly<{ epochs: readonly KeyEpochRecord[]; ok: true }>
  > {
    const epochs = await this.listEpochs();

    if (epochs.length === 0) {
      return Object.freeze({ epochs: Object.freeze([]), ok: true });
    }
    const genesis = epochs.find((e) => e.depth === 0);

    if (!genesis) {
      return Object.freeze({
        message: 'Persisted epoch set is missing genesis (depth 0).',
        ok: false,
        reason: 'invalid' as const,
      });
    }

    return verifyKeyEpochGraph(epochs, {
      docId: this.docId,
      spaceId: this.spaceId,
      trustedGenesisEpochId: this.#trustedGenesisEpochId ?? genesis.epochId,
    });
  }

  /**
   * Enforces hibernatable WebSocket token expirations (`4401`) and rearms the next
   * earliest socket deadline without clobbering an earlier external/subclass alarm.
   */
  async alarm(): Promise<void> {
    const scanStartEpoch = this.#alarmEpoch;
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    let nextExpiryMs: number | null = null;

    for (const socket of this.#state.getWebSockets()) {
      const attachment = readSocketAttachment(socket);

      if (!attachment || attachment.exp <= nowSec) {
        this.#safeClose(socket, 4401, 'Token expired');
        continue;
      }
      if (this.#isRevoked) {
        if (!attachment.jti) {
          this.#safeClose(socket, 4401, 'Unauthorized');
          continue;
        }
        try {
          if (await this.#isRevoked(attachment.jti)) {
            this.#safeClose(socket, 4401, 'Token revoked');
            continue;
          }
        } catch {
          this.#safeClose(socket, 4401, 'Revocation check failed');
          continue;
        }
      }
      const expMs = attachment.exp * 1000;

      if (nextExpiryMs === null || expMs < nextExpiryMs) {
        nextExpiryMs = expMs;
      }
    }

    await this.#rearmAfterAlarm(nowMs, nextExpiryMs, scanStartEpoch);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const endpoint = normalizeEndpoint(url.pathname);

    const origin = request.headers.get('origin');
    let allowedOrigin: string | null = null;

    if (origin !== null) {
      if (!isOriginAllowed(origin, request, this.#allowedOrigins)) {
        return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
      }
      allowedOrigin = origin;
    }

    if (request.method === 'OPTIONS') {
      if (!allowedOrigin) {
        return jsonResponse({ error: 'Origin not allowed.' }, 403, null);
      }

      return new Response(null, {
        headers: buildHeaders(allowedOrigin, {
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        }),
        status: 204,
      });
    }

    if (url.searchParams.has('token')) {
      return jsonResponse(
        {
          error:
            'Query-string tokens are forbidden; pass Authorization: Bearer or Sec-WebSocket-Protocol.',
        },
        400,
        allowedOrigin
      );
    }

    if (request.method === 'GET' && endpoint === '/health') {
      return jsonResponse(
        {
          ok: true,
          protocol: BLIND_RELAY_PROTOCOL,
          zeroKnowledge: true,
        },
        200,
        allowedOrigin
      );
    }

    const isWebSocketUpgrade =
      request.method === 'GET' &&
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';

    const session = await this.#authorizeRequest(request, isWebSocketUpgrade);

    if (!session) {
      return jsonResponse({ error: 'Unauthorized.' }, 401, allowedOrigin);
    }

    if (isWebSocketUpgrade) {
      return this.#handleWebSocketUpgrade(request, session, allowedOrigin);
    }

    if (endpoint === '/epochs') {
      if (request.method === 'GET') {
        const epochs = await this.listEpochs();

        return jsonResponse({ epochs }, 200, allowedOrigin);
      }
      if (request.method === 'POST') {
        if (session.access !== 'edit') {
          return jsonResponse(
            { error: 'Epoch publication requires edit access.' },
            403,
            allowedOrigin
          );
        }
        const body = await this.#readJsonBody(request, allowedOrigin);

        if (!body.ok) return body.response;
        const result = await this.publishEpoch(body.value);

        return jsonResponse(
          result,
          statusForPublishEpochResult(result),
          allowedOrigin
        );
      }

      return jsonResponse({ error: 'Method not allowed.' }, 405, allowedOrigin);
    }

    if (endpoint === '/envelopes') {
      if (request.method === 'GET') {
        const cursor = url.searchParams.get('cursor') ?? undefined;
        const rawLimit = url.searchParams.get('limit');
        const rawMaxResponseBytes = url.searchParams.get('maxResponseBytes');
        let limit: number | undefined;
        let maxResponseBytes: number | undefined;

        if (rawLimit !== null) {
          const parsed = Number.parseInt(rawLimit, 10);

          if (!Number.isSafeInteger(parsed) || parsed <= 0) {
            return jsonResponse(
              { error: 'Invalid limit parameter.' },
              400,
              allowedOrigin
            );
          }
          limit = parsed;
        }
        if (rawMaxResponseBytes !== null) {
          const parsed = Number.parseInt(rawMaxResponseBytes, 10);

          if (!Number.isSafeInteger(parsed) || parsed <= 0) {
            return jsonResponse(
              { error: 'Invalid maxResponseBytes parameter.' },
              400,
              allowedOrigin
            );
          }
          maxResponseBytes = parsed;
        }
        const page = await this.listEnvelopes({
          cursor,
          limit,
          ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
        });

        return jsonResponse(page, 200, allowedOrigin);
      }
      if (request.method === 'POST') {
        if (session.access === 'read') {
          return jsonResponse(
            { error: 'Read-only token cannot publish envelopes.' },
            403,
            allowedOrigin
          );
        }
        const body = await this.#readJsonBody(request, allowedOrigin);

        if (!body.ok) return body.response;
        const result = await this.publishEnvelope(body.value);

        return jsonResponse(
          result,
          statusForPublishEnvelopeResult(result),
          allowedOrigin
        );
      }

      return jsonResponse({ error: 'Method not allowed.' }, 405, allowedOrigin);
    }

    return jsonResponse({ error: 'Not found.' }, 404, allowedOrigin);
  }

  async webSocketMessage(
    ws: RoomSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    const attachment = readSocketAttachment(ws);

    if (!attachment) {
      this.#safeClose(ws, 4401, 'Unauthorized');

      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);

    if (attachment.exp <= nowSec) {
      this.#safeClose(ws, 4401, 'Token expired');

      return;
    }

    if (this.#isRevoked) {
      if (!attachment.jti) {
        this.#safeClose(ws, 4401, 'Unauthorized');

        return;
      }
      try {
        if (await this.#isRevoked(attachment.jti)) {
          this.#safeClose(ws, 4401, 'Token revoked');

          return;
        }
      } catch {
        this.#safeClose(ws, 4401, 'Revocation check failed');

        return;
      }
    }

    const byteLength =
      typeof message === 'string'
        ? textEncoder.encode(message).byteLength
        : message.byteLength;

    if (byteLength > this.#maxRequestBytes) {
      this.#safeSend(ws, {
        error: 'Message exceeds maxRequestBytes.',
        type: 'error',
      });

      return;
    }

    const rawText =
      typeof message === 'string' ? message : textDecoder.decode(message);

    let logicalText = rawText;

    if (isChunkFrame(rawText)) {
      const parsedChunk = parseChunkFrame(rawText);

      if (!parsedChunk) {
        this.#safeSend(ws, { error: 'Invalid chunk frame.', type: 'error' });

        return;
      }
      const sender = this.#getOrCreateSender(ws);

      if (parsedChunk.kind === 'ack') {
        if (!sender.onAck(parsedChunk.transferId, parsedChunk.ackedIndex)) {
          try {
            ws.send(encodeChunkAbort(parsedChunk.transferId, 'wake'));
          } catch {
            this.#safeClose(ws);
          }
        }

        return;
      }
      if (parsedChunk.kind === 'abort') {
        if (!sender.onPeerAbort(parsedChunk.transferId, parsedChunk.reason)) {
          this.#getOrCreateReceiver(ws).receive(rawText);
        }

        return;
      }
      const received = this.#getOrCreateReceiver(ws).receive(rawText);

      if (received.kind === 'progress') {
        if (received.ackFrame) {
          try {
            ws.send(received.ackFrame);
          } catch {
            this.#safeClose(ws);
          }
        }

        return;
      }
      if (received.kind === 'aborted') {
        if (received.abortFrame) {
          try {
            ws.send(received.abortFrame);
          } catch {
            this.#safeClose(ws);
          }
        }
        if (received.reason === 'size') {
          this.#safeSend(ws, {
            error: 'Message exceeds maxEnvelopeBytes.',
            type: 'error',
          });
        }

        return;
      }
      if (received.kind !== 'complete') return;
      try {
        ws.send(received.ackFrame);
      } catch {
        this.#safeClose(ws);

        return;
      }
      logicalText = received.payload;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(logicalText);
    } catch {
      this.#safeSend(ws, { error: 'Invalid JSON frame.', type: 'error' });

      return;
    }
    if (!isPlainRecord(parsed) || typeof parsed.type !== 'string') {
      this.#safeSend(ws, { error: 'Invalid message shape.', type: 'error' });

      return;
    }

    const msg = parsed as BlindRelayWsClientMessage;
    const requestId =
      typeof parsed.requestId === 'string' ? parsed.requestId : undefined;

    switch (msg.type) {
      case 'ping': {
        this.#safeSend(ws, {
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'pong',
        });

        return;
      }
      case 'list-epochs': {
        const epochs = await this.listEpochs();

        this.#safeSend(ws, {
          epochs,
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'epochs',
        });

        return;
      }
      case 'list-envelopes': {
        const page = await this.listEnvelopes({
          cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
          limit: typeof msg.limit === 'number' ? msg.limit : undefined,
          maxResponseBytes:
            typeof msg.maxResponseBytes === 'number'
              ? msg.maxResponseBytes
              : undefined,
        });

        this.#safeSend(ws, {
          ...page,
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'envelopes',
        });

        return;
      }
      case 'publish-epoch': {
        if (attachment.access !== 'edit') {
          this.#safeSend(ws, {
            ...(requestId !== undefined ? { requestId } : {}),
            result: {
              message: 'Epoch publication requires edit access.',
              ok: false,
              reason: 'unauthorized',
            },
            type: 'epoch-result',
          });

          return;
        }
        const result = await this.publishEpoch(msg.record);

        this.#safeSend(ws, {
          ...(requestId !== undefined ? { requestId } : {}),
          result,
          type: 'epoch-result',
        });

        return;
      }
      case 'publish-envelope': {
        if (attachment.access === 'read') {
          this.#safeSend(ws, {
            ...(requestId !== undefined ? { requestId } : {}),
            result: {
              message: 'Read-only token cannot publish envelopes.',
              ok: false,
              reason: 'unauthorized',
            },
            type: 'envelope-result',
          });

          return;
        }
        const result = await this.publishEnvelope(msg.envelope);

        this.#safeSend(ws, {
          ...(requestId !== undefined ? { requestId } : {}),
          result,
          type: 'envelope-result',
        });

        return;
      }
      default: {
        this.#safeSend(ws, {
          error: 'Unsupported message type.',
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'error',
        });
      }
    }
  }

  webSocketClose(ws: RoomSocket): void {
    this.#safeClose(ws);
  }

  webSocketError(ws: RoomSocket): void {
    this.#safeClose(ws);
  }

  dispose(): void {
    this.#unsubscribeRelay();
  }

  async #authorizeRequest(
    request: Request,
    isWebSocketUpgrade: boolean
  ): Promise<BlindRelayAuthorizedSession | null> {
    const bearerToken = extractBearerHeader(request);
    const subproto = isWebSocketUpgrade
      ? extractWebSocketSubprotocolToken(request)
      : { hasRelayProtocol: false, token: null };
    const token = bearerToken ?? subproto.token;

    try {
      const session = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade,
        request,
        spaceId: this.spaceId,
        token,
      });

      if (!session) return null;
      const nowSec = Math.floor(Date.now() / 1000);

      if (
        !session.actor.trim() ||
        (session.access !== 'read' &&
          session.access !== 'suggest' &&
          session.access !== 'edit') ||
        !Number.isSafeInteger(session.exp) ||
        session.exp <= nowSec
      ) {
        return null;
      }
      if (this.#isRevoked) {
        if (!session.jti || !session.jti.trim()) {
          return null;
        }
        if (await this.#isRevoked(session.jti)) {
          return null;
        }
      }

      return session;
    } catch {
      return null;
    }
  }

  async #readJsonBody(
    request: Request,
    allowedOrigin: string | null
  ): Promise<
    | Readonly<{ ok: true; value: unknown }>
    | Readonly<{ ok: false; response: Response }>
  > {
    const contentType = request.headers.get('content-type') ?? '';

    if (!contentType.toLowerCase().includes('application/json')) {
      return {
        ok: false,
        response: jsonResponse(
          { error: 'Content-Type must be application/json.' },
          415,
          allowedOrigin
        ),
      };
    }

    const bounded = await readBoundedText(request, this.#maxRequestBytes);

    if (!bounded.ok) {
      return {
        ok: false,
        response: jsonResponse(
          {
            error: `Payload exceeds maxRequestBytes (${this.#maxRequestBytes}).`,
            ok: false,
            reason: 'size',
          },
          413,
          allowedOrigin
        ),
      };
    }

    try {
      return { ok: true, value: JSON.parse(bounded.text) };
    } catch {
      return {
        ok: false,
        response: jsonResponse(
          { error: 'Invalid JSON request body.' },
          400,
          allowedOrigin
        ),
      };
    }
  }

  async #handleWebSocketUpgrade(
    request: Request,
    session: BlindRelayAuthorizedSession,
    allowedOrigin: string | null
  ): Promise<Response> {
    const { client, server } = this.#createWebSocketPair
      ? this.#createWebSocketPair()
      : createDefaultWebSocketPair();

    const attachment: BlindRelaySocketAttachment = {
      access: session.access,
      actor: session.actor,
      exp: session.exp,
      ...(session.jti ? { jti: session.jti } : {}),
      version: 1,
    };

    this.#state.acceptWebSocket(server);
    server.serializeAttachment(attachment);
    await this.#ensureAlarm(session.exp * 1000);

    const subproto = extractWebSocketSubprotocolToken(request);
    const headers = buildHeaders(
      allowedOrigin,
      subproto.hasRelayProtocol
        ? { 'Sec-WebSocket-Protocol': BLIND_RELAY_PROTOCOL }
        : undefined
    );

    if (this.#createUpgradeResponse) {
      return this.#createUpgradeResponse(client, headers);
    }

    const init = {
      headers,
      status: 101,
      webSocket: client,
    } as ResponseInit;

    return new Response(null, init);
  }

  #enqueueFanout(event: BlindRelayEvent): void {
    this.#fanoutChain = this.#fanoutChain
      .catch(() => undefined)
      .then(() => this.#fanoutEvent(event));
  }

  async #fanoutEvent(event: BlindRelayEvent): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const frame = JSON.stringify(event);
    const sockets = this.#state.getWebSockets();

    await Promise.all(
      sockets.map(async (socket) => {
        const attachment = readSocketAttachment(socket);

        if (!attachment || attachment.exp <= nowSec) {
          this.#safeClose(socket, 4401, 'Token expired');

          return;
        }
        if (this.#isRevoked) {
          if (!attachment.jti) {
            this.#safeClose(socket, 4401, 'Unauthorized');

            return;
          }
          try {
            const revoked = await new Promise<boolean>((resolve, reject) => {
              const timer = setTimeout(() => {
                reject(new Error('Revocation check timed out.'));
              }, 5000);

              Promise.resolve(this.#isRevoked?.(attachment.jti ?? '')).then(
                (val) => {
                  clearTimeout(timer);
                  resolve(Boolean(val));
                },
                (error: unknown) => {
                  clearTimeout(timer);
                  reject(
                    error instanceof Error ? error : new Error(String(error))
                  );
                }
              );
            });

            if (revoked) {
              this.#safeClose(socket, 4401, 'Token revoked');

              return;
            }
          } catch {
            this.#safeClose(socket, 4401, 'Revocation check failed');

            return;
          }
        }
        this.#sendRawText(socket, frame);
      })
    );
  }

  #ensureMetaTable(): void {
    if (this.#metaTableReady) return;
    this.#state.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${this.#metaTableName}" (key TEXT PRIMARY KEY, value INTEGER)`
    );
    this.#metaTableReady = true;
  }

  #getMeta(key: string): number | null {
    try {
      this.#ensureMetaTable();
      const rows = this.#state.storage.sql
        .exec(
          `SELECT value FROM "${this.#metaTableName}" WHERE key = ? LIMIT 1`,
          key
        )
        .toArray();
      const val = rows[0]?.value;

      return typeof val === 'number' && Number.isFinite(val) ? val : null;
    } catch {
      return null;
    }
  }

  #setMeta(key: string, value: number | null): void {
    try {
      this.#ensureMetaTable();
      if (value === null) {
        this.#state.storage.sql.exec(
          `DELETE FROM "${this.#metaTableName}" WHERE key = ?`,
          key
        );
      } else {
        this.#state.storage.sql.exec(
          `INSERT INTO "${this.#metaTableName}" (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          key,
          value
        );
      }
    } catch {
      // Best-effort metadata persistence.
    }
  }

  #runAlarmStep(step: () => Promise<void>): Promise<void> {
    const next = this.#alarmChain.catch(() => undefined).then(step);

    this.#alarmChain = next.then(
      () => undefined,
      () => undefined
    );

    return next;
  }

  #ensureAlarm(deadlineMs: number): Promise<void> {
    if (typeof this.#state.storage.setAlarm !== 'function') {
      return Promise.resolve();
    }

    return this.#runAlarmStep(async () => {
      try {
        const lastRelayAlarm = this.#getMeta(META_RELAY_ALARM);
        const current = await this.#state.storage.getAlarm?.();

        if (
          current !== null &&
          current !== undefined &&
          current !== lastRelayAlarm
        ) {
          this.#setMeta(META_EXTERNAL_ALARM, current);
        }
        if (current === null || current === undefined || deadlineMs < current) {
          await this.#state.storage.setAlarm?.(deadlineMs);
          this.#setMeta(META_RELAY_ALARM, deadlineMs);
          this.#alarmEpoch += 1;
        }
      } catch {
        // Best-effort alarm scheduling; never fail an upgrade turn.
      }
    });
  }

  #rearmAfterAlarm(
    nowMs: number,
    nextExpiryMs: number | null,
    scanStartEpoch: number
  ): Promise<void> {
    if (typeof this.#state.storage.setAlarm !== 'function') {
      return Promise.resolve();
    }

    return this.#runAlarmStep(async () => {
      try {
        const lastRelayAlarm = this.#getMeta(META_RELAY_ALARM);
        const savedExternal = this.#getMeta(META_EXTERNAL_ALARM);
        const current = await this.#state.storage.getAlarm?.();
        let effectiveNextExpiryMs = nextExpiryMs;

        // Preserve any earlier relay alarm installed by a concurrent upgrade while
        // `alarm()` was awaiting revocation checks.
        if (
          this.#alarmEpoch !== scanStartEpoch &&
          lastRelayAlarm !== null &&
          lastRelayAlarm > nowMs &&
          (effectiveNextExpiryMs === null ||
            lastRelayAlarm < effectiveNextExpiryMs)
        ) {
          effectiveNextExpiryMs = lastRelayAlarm;
        }

        let futureExternal: number | null = null;

        if (savedExternal !== null && savedExternal > nowMs) {
          futureExternal = savedExternal;
        }
        if (
          current !== null &&
          current !== undefined &&
          current > nowMs &&
          current !== lastRelayAlarm
        ) {
          futureExternal = current;
        }

        if (
          effectiveNextExpiryMs !== null &&
          (futureExternal === null || effectiveNextExpiryMs <= futureExternal)
        ) {
          this.#setMeta(META_EXTERNAL_ALARM, futureExternal);
          await this.#state.storage.setAlarm?.(effectiveNextExpiryMs);
          this.#setMeta(META_RELAY_ALARM, effectiveNextExpiryMs);
        } else if (futureExternal !== null) {
          await this.#state.storage.setAlarm?.(futureExternal);
          this.#setMeta(META_EXTERNAL_ALARM, null);
          this.#setMeta(META_RELAY_ALARM, null);
        } else {
          this.#setMeta(META_EXTERNAL_ALARM, null);
          this.#setMeta(META_RELAY_ALARM, null);
        }
      } catch {
        // Best-effort alarm re-arming.
      }
    });
  }

  #getOrCreateReceiver(ws: RoomSocket): WireChunkReceiver {
    let receiver = this.#socketReceivers.get(ws);

    if (!receiver) {
      receiver = createWireChunkReceiver({
        budget: this.#chunkBudget,
        maxBytes: this.#maxInboundLogicalBytes,
        maxChunkBytes: this.#maxRequestBytes,
      });
      this.#socketReceivers.set(ws, receiver);
    }

    return receiver;
  }

  #getOrCreateSender(ws: RoomSocket): WireChunkSender {
    let sender = this.#socketSenders.get(ws);

    if (!sender) {
      sender = createWireChunkSender({
        chunkBytes: this.#chunkBytes,
        idPrefix: 'br',
        onQueueOverflow: () => {
          this.#socketSenders.delete(ws);
          sender?.clear('slow');
          this.#safeClose(ws, 1008, 'Slow consumer');
        },
        sendFrame: (frame) => {
          try {
            ws.send(frame);
          } catch {
            this.#safeClose(ws);
          }
        },
      });
      this.#socketSenders.set(ws, sender);
    }

    return sender;
  }

  #sendRawText(ws: RoomSocket, text: string): void {
    try {
      if (utf8ByteLength(text, this.#chunkBytes) < 0) {
        this.#getOrCreateSender(ws).enqueue({ payload: text });
      } else {
        const sender = this.#socketSenders.get(ws);

        if (sender && !sender.isIdle()) {
          sender.enqueue({ payload: text });
        } else {
          ws.send(text);
        }
      }
    } catch {
      this.#safeClose(ws);
    }
  }

  #safeSend(ws: RoomSocket, payload: unknown): void {
    this.#sendRawText(ws, JSON.stringify(payload));
  }

  #safeClose(ws: RoomSocket, code?: number, reason?: string): void {
    const receiver = this.#socketReceivers.get(ws);

    if (receiver) {
      receiver.reset();
      this.#socketReceivers.delete(ws);
    }
    const sender = this.#socketSenders.get(ws);

    if (sender) {
      sender.clear();
      this.#socketSenders.delete(ws);
    }
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already-closed sockets.
    }
  }
}

/**
 * Creates a Cloudflare Durable Object class backed by append-only DO SQLite storage
 * and hibernatable WebSockets for one zero-knowledge E2EE blind-relay room.
 */
export const blindRelayRoom = <TEnv = unknown>(
  options: BlindRelayRoomOptions<TEnv>
): new (state: RoomState, env: TEnv) => BlindRelayRoomHost =>
  class BlindRelayRoom extends BlindRelayRoomHost {
    constructor(state: RoomState, env: TEnv) {
      const resolved =
        typeof options === 'function' ? options(state, env) : options;

      super(state, resolved);
    }
  };

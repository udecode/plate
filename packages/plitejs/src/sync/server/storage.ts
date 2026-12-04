import type { DocumentChangeJson } from '../../core/change/document-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import type { SyncEntry } from '../wire/protocol';

/** Logged sync entry persisted with its server commit timestamp `at` and optional provenance. */
export type StoredEntry = SyncEntry &
  Readonly<{
    at: number;
    entryMeta?: Readonly<Record<string, unknown>>;
    principal?: string;
  }>;

/** The room's document after the entry at `version`, written at `at`. */
export type Checkpoint = Readonly<{
  at: number;
  document: JsonEditorValue;
  version: number;
}>;

/** Metadata for one stored checkpoint without loading its document payload. */
export type CheckpointMeta = Readonly<{
  at: number;
  version: number;
}>;

/** Composite idempotency key identifying one submitted batch in a room epoch. */
export type ReceiptKey = Readonly<{
  epoch: string;
  seq: number;
  writer: string;
}>;

/** Persisted settlement receipt returned on duplicate or retried submits. */
export type StoredReceipt = Readonly<{
  digest: string;
  key: ReceiptKey;
  /** The change the room appended, when its bytes differ from the batch. */
  published?: DocumentChangeJson;
  status: 'accepted' | 'satisfied';
  txId?: string;
  version: number;
}>;

/** Binds a writer to the actor whose batch it first settled. */
export type WriterMark = Readonly<{ actor: string; writer: string }>;

export type ChangeOwner = Readonly<{ author: string | null; change: string }>;

/**
 * Durable allocation scope watermark. Once `writer` is bound (or `null` for an
 * initial-load scope), it never changes; `maxCounter` advances monotonically
 * and is never compacted.
 */
export type ScopeRecord = Readonly<{
  maxCounter: number;
  scope: string;
  writer: string | null;
}>;

/**
 * Durable record of a deleted or joined-away element ID, used to authorize
 * undo/take-back restores. Compacted at `version <= floor` and bounded by
 * `DELETED_IDS_MAX_ROWS` and `DELETED_IDS_MAX_BYTES`.
 */
export type DeletedIdRecord = Readonly<{
  deletedBy: string;
  id: string;
  kind: 'joined' | 'removed';
  nodeHash: string | null;
  targetId: string | null;
  version: number;
}>;

/** Optional row and byte caps for retained deleted-ID records in sync storage. */
export type SyncStorageLimits = Readonly<{
  maxDeletedIdBytes?: number;
  maxDeletedIdRows?: number;
}>;

export const DELETED_IDS_MAX_ROWS = 64_000;
export const DELETED_IDS_MAX_BYTES = 4 * 1024 * 1024;

const utf8Encoder = new TextEncoder();

export const deletedIdRecordBytes = (record: DeletedIdRecord): number =>
  utf8Encoder.encode(record.id).length +
  record.kind.length +
  (record.nodeHash ? utf8Encoder.encode(record.nodeHash).length : 0) +
  (record.targetId ? utf8Encoder.encode(record.targetId).length : 0) +
  utf8Encoder.encode(record.deletedBy).length +
  64;

/** Expected durable room state for compare-and-swap mutations. */
export type SyncStorageExpected = Readonly<{
  epoch: string;
  head: number;
  revision: number;
}>;

/** Returned when a CAS-fenced storage mutation observed a newer or missing room state. */
export type SyncStorageConflict = Readonly<{
  actual: StoredRoom | null;
  ok: false;
}>;

/** Outcome of an atomic `SyncStorage.settle` transaction. */
export type SyncSettleResult =
  | Readonly<{ floor: number; ok: true; revision: number }>
  | SyncStorageConflict;

/** Outcome of an atomic `SyncStorage.updateSchema` or `SyncStorage.reset` transaction. */
export type SyncRoomUpdateResult =
  | Readonly<{ ok: true; room: StoredRoom }>
  | SyncStorageConflict;

/** In-place schema promotion payload committed under CAS. */
export type SyncSchemaUpdate = Readonly<{
  expected: SyncStorageExpected;
  expectedSchema: string;
  rules: number;
  schema: string;
  schemaIdentity: EditorSchemaIdentity;
  upgradeVersion: number;
}>;

/** Initial room payload written when creating a room that storage has not seen before. */
export type SyncStorageInit = Readonly<{
  checkpoint: Checkpoint;
  owners: () => readonly ChangeOwner[];
  rules: number;
  schema: string;
  schemaIdentity: EditorSchemaIdentity;
  scopes?: () => readonly ScopeRecord[];
}>;

/** Atomic batch settlement payload committed in one storage transaction. */
export type Settlement = Readonly<{
  expected: SyncStorageExpected;
  mark: WriterMark;
}> &
  (
    | Readonly<{
        /**
         * The document after `entry`, saved as the checkpoint at its version
         * and time. When `compactThrough` is set, storage advances `floor` to
         * the newest checkpoint at or below `compactThrough`, drops entries and
         * deleted IDs at or below the new floor, and clears `receipts.published`
         * at or below the new floor while keeping every receipt key, mark,
         * change owner, and allocation scope.
         */
        checkpoint?: Readonly<{
          compactThrough?: number;
          document: JsonEditorValue;
        }>;
        deletedIds?: readonly DeletedIdRecord[];
        entry: StoredEntry & Readonly<{ bytes: number }>;
        owners: readonly ChangeOwner[];
        receipt: StoredReceipt & Readonly<{ status: 'accepted' }>;
        restoredIds?: readonly string[];
        scopes?: readonly ScopeRecord[];
      }>
    | Readonly<{
        checkpoint?: undefined;
        deletedIds?: undefined;
        entry?: undefined;
        owners?: undefined;
        receipt: StoredReceipt & Readonly<{ status: 'satisfied' }>;
        restoredIds?: undefined;
        scopes?: undefined;
      }>
  );

/** Durable metadata header for a stored sync room. */
export type StoredRoom = Readonly<{
  epoch: string;
  /** Entries after `floor` are kept; compaction dropped the rest. */
  floor: number;
  head: number;
  /** Monotonic durable mutation counter incremented on every settle and schema update. */
  revision: number;
  rules: number;
  schema: string;
  schemaIdentity: EditorSchemaIdentity | null;
  /** Version fence below which pre-upgrade bases are rejected as expired. */
  upgradeVersion: number;
}>;

/** Consistent room header, checkpoint, bounded contiguous log, and logged bytes read in one transaction. */
export type StoredSnapshot = Readonly<{
  checkpoint: Checkpoint;
  entries: readonly StoredEntry[];
  logged: number;
  room: StoredRoom;
}>;

/**
 * A room's durable state. `settle`, `updateSchema`, and `reset` are atomic
 * compare-and-swap transactions fenced by `{ epoch, head, revision }`, and
 * `readSnapshot` reads a consistent room header, checkpoint, and contiguous log
 * slice in one transaction. Storage never overwrites a stored writer mark,
 * receipt, change owner, or scope writer.
 */
export type SyncStorage = Readonly<{
  /** The newest checkpoint at or below `version`. */
  checkpoint: (room: string, version: number) => Promise<Checkpoint | null>;
  /**
   * Metadata (`{ at, version }`) of the newest checkpoint at or below `version`
   * and of every later checkpoint, oldest first. It reads no document.
   */
  checkpoints: (
    room: string,
    version: number
  ) => Promise<readonly CheckpointMeta[]>;
  /** Stored deleted-ID records for `ids` that are still retained. */
  deletedIds: (
    room: string,
    ids: readonly string[]
  ) => Promise<readonly DeletedIdRecord[]>;
  /**
   * The entries after `version` (and at or below `throughVersion` when given),
   * oldest first.
   */
  entries: (
    room: string,
    version: number,
    throughVersion?: number
  ) => Promise<readonly StoredEntry[]>;
  /**
   * The highest settled `seq` for `writer` in the room's current epoch, or 0
   * when none is stored.
   */
  lastSeq: (room: string, writer: string) => Promise<number>;
  /**
   * The stored room. A room storage has never held is created with a new
   * epoch, `schema`, `schemaIdentity`, `rules`, `revision = 0`, `upgradeVersion`,
   * its first checkpoint, the owners `owners` returns and the scopes `scopes`
   * returns; a stored room ignores `create` and never calls `owners` or `scopes`.
   */
  load: (room: string, create: SyncStorageInit) => Promise<StoredRoom>;
  /**
   * The sum of the `bytes` stored with the entries after `version`. It reads
   * every one of them, so a room asks it only from its newest checkpoint,
   * whose later entries the room's checkpoint rule keeps under its read bound.
   */
  logged: (room: string, version: number) => Promise<number>;
  mark: (room: string, writer: string) => Promise<WriterMark | null>;
  owners: (
    room: string,
    changes: readonly string[]
  ) => Promise<readonly ChangeOwner[]>;
  /** Reads the stored room header without creating a room if absent. */
  peek: (room: string) => Promise<StoredRoom | null>;
  /**
   * The oldest version at or above the floor whose later entries hold at most
   * `limit` bytes, or the floor when every entry fits. It reads the entries'
   * `bytes` newest first and stops once their sum passes `limit`, so
   * `logged(version) <= limit` holds exactly when `version >= reach(limit)`.
   */
  reach: (room: string, limit: number) => Promise<number>;
  /**
   * Atomically reads the room header, the newest checkpoint at or below
   * `version ?? room.head`, all entries in `(checkpoint.version, target]`, and
   * the byte count after that checkpoint. Returns `null` if the room does not
   * exist or `version` falls outside `[floor, head]`.
   */
  readSnapshot: (
    room: string,
    version?: number
  ) => Promise<StoredSnapshot | null>;
  receipt: (room: string, key: ReceiptKey) => Promise<StoredReceipt | null>;
  /**
   * Atomically wipes the room's stored state and initializes a fresh epoch
   * with `create`. When `expected` is given, fails with a conflict unless the
   * stored room matches `{ epoch, head, revision }`.
   */
  reset: (
    room: string,
    create: SyncStorageInit,
    expected?: SyncStorageExpected
  ) => Promise<SyncRoomUpdateResult>;
  /** Stored allocation scopes for `scopes`. */
  scopes: (
    room: string,
    scopes: readonly string[]
  ) => Promise<readonly ScopeRecord[]>;
  /**
   * Atomically verifies `expected` CAS state and immutable mark/receipt
   * bindings, commits the settlement, advances `revision`, and returns the new
   * `floor` and `revision` or a CAS conflict.
   */
  settle: (room: string, settlement: Settlement) => Promise<SyncSettleResult>;
  /**
   * Atomically updates a room's schema metadata in place under CAS, advancing
   * `revision` without wiping history or changing `epoch`.
   */
  updateSchema: (
    room: string,
    update: SyncSchemaUpdate
  ) => Promise<SyncRoomUpdateResult>;
}>;

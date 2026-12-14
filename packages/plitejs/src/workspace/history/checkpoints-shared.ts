import { ContextValidationError } from '../../context';
import { canonicalDocumentDigest } from '../../core/canonical-digest';
import type { DocumentChange } from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import {
  isEnvelopeInput,
  isPersistedDocument,
  isValidDocumentValueContainers,
} from '../../core/document-shape';
import type { EditorDocumentValue, PersistedDocument } from '../../interfaces';
import type { Frontiers, OpId } from '../../sync/wire/coordinates';
import type {
  StorageAdapter,
  StorageKey,
} from '../../sync/wire/storage-adapter';
import type { DocId } from '../types';
import type {
  CausalCheckpointOplog,
  CausalCheckpointOplogEntry,
  CheckpointBranch,
  CheckpointRestoreMode,
  NamedCheckpoint,
} from './checkpoints-types';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const digestCache = new WeakMap<EditorDocumentValue, string>();

/** Memoizes canonical SHA-256 digests per immutable `EditorDocumentValue` reference. */
export const memoizedDocumentDigest = (doc: EditorDocumentValue): string => {
  const cached = digestCache.get(doc);

  if (cached !== undefined) return cached;
  const computed = canonicalDocumentDigest(doc);

  digestCache.set(doc, computed);

  return computed;
};

const opIdKey = (id: OpId): string => `${id.peer}:${id.counter}`;

const computeStrictCausalDescendants = (
  baseFrontiers: Frontiers,
  addedEntries: readonly CausalCheckpointOplogEntry[]
): readonly OpId[] => {
  if (baseFrontiers.length === 0) {
    return addedEntries.map((entry) => entry.id);
  }

  const reachable = new Set<string>(baseFrontiers.map(opIdKey));
  const descendants: OpId[] = [];
  const remaining = [...addedEntries];
  let progressed = true;

  while (progressed && remaining.length > 0) {
    progressed = false;
    for (let i = 0; i < remaining.length;) {
      const entry = remaining[i];

      if (!entry) break;
      if (entry.deps.some((dep) => reachable.has(opIdKey(dep)))) {
        reachable.add(opIdKey(entry.id));
        descendants.push(entry.id);
        remaining.splice(i, 1);
        progressed = true;
      } else {
        i += 1;
      }
    }
  }

  return descendants;
};

export const frontiersEqual = (a: Frontiers, b: Frontiers): boolean => {
  if (a.length !== b.length) return false;
  const setA = new Set<string>(a.map(opIdKey));

  if (setA.size !== b.length) return false;
  for (const id of b) {
    if (!setA.has(opIdKey(id))) return false;
  }

  return true;
};

export const validateNonEmptyId = (id: string, label: string): string => {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new ContextValidationError(`${label} must be a non-empty string.`);
  }

  return id;
};

export const validatePositiveVersion = (
  version: number | undefined
): number | undefined => {
  if (version === undefined) return undefined;
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw new ContextValidationError(
      `Checkpoint version must be a positive integer; received ${String(version)}.`
    );
  }

  return version;
};

export const sortCheckpointOrder = (
  order: string[],
  records: ReadonlyMap<string, NamedCheckpoint>
): void => {
  order.sort((aId, bId) => {
    const a = records.get(aId);
    const b = records.get(bId);

    if (!a && !b) return aId.localeCompare(bId);
    if (!a) return 1;
    if (!b) return -1;

    return (
      a.createdAt - b.createdAt ||
      (a.version ?? 0) - (b.version ?? 0) ||
      a.id.localeCompare(b.id)
    );
  });
};

export const resolveAutoParentCheckpointId = (
  order: readonly string[],
  records: ReadonlyMap<string, NamedCheckpoint>,
  branches: ReadonlyMap<string, CheckpointBranch>,
  branchId: string | undefined,
  explicitParent: string | null | undefined
): string | undefined => {
  if (explicitParent === null) return undefined;
  if (explicitParent !== undefined) {
    validateNonEmptyId(explicitParent, 'parentCheckpointId');
    if (!records.has(explicitParent)) {
      throw new ContextValidationError(
        `Parent checkpoint "${explicitParent}" was not found.`
      );
    }

    return explicitParent;
  }

  if (branchId !== undefined) {
    for (let i = order.length - 1; i >= 0; i -= 1) {
      const id = order[i];
      const rec = id !== undefined ? records.get(id) : undefined;

      if (rec?.branchId === branchId) return rec.id;
    }

    const branch = branches.get(branchId);

    if (branch?.baseCheckpointId && records.has(branch.baseCheckpointId)) {
      return branch.baseCheckpointId;
    }

    return undefined;
  }

  for (let i = order.length - 1; i >= 0; i -= 1) {
    const id = order[i];
    const rec = id !== undefined ? records.get(id) : undefined;

    if (rec && rec.branchId === undefined) return rec.id;
  }

  return undefined;
};

const storageKeyFor = (namespace: string, id: string): StorageKey => [
  namespace,
  'cp',
  id,
];

const snapshotKeyFor = (
  namespace: string,
  checkpointId: string,
  docId: DocId
): StorageKey => [namespace, 'snap', checkpointId, docId];

export const persistCheckpointRecord = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  record: NamedCheckpoint
): Promise<void> => {
  if (!storage) return;
  const bytes = utf8Encoder.encode(JSON.stringify(record));

  await storage.save(storageKeyFor(namespace, record.id), bytes);
};

export const removeCheckpointRecord = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  id: string
): Promise<void> => {
  if (!storage) return;
  await storage.remove(storageKeyFor(namespace, id));
};

export type CheckpointSnapshot = PersistedDocument | EditorDocumentValue;

/**
 * Keeps the `PersistedDocument` envelope for named schemas so restores fail
 * closed across breaking schema changes, while storing raw documents for
 * derived schemas so additive plugin changes do not strand checkpoints.
 */
export const captureCheckpointSnapshot = (
  envelope: PersistedDocument
): CheckpointSnapshot =>
  cloneJson(envelope.schema.kind === 'named' ? envelope : envelope.document);

export const unwrapCheckpointSnapshotDocument = (
  snapshot: CheckpointSnapshot
): EditorDocumentValue =>
  isEnvelopeInput(snapshot) ? snapshot.document : snapshot;

export const persistCheckpointSnapshot = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  checkpointId: string,
  docId: DocId,
  snapshot: CheckpointSnapshot
): Promise<void> => {
  if (!storage) return;
  const bytes = utf8Encoder.encode(JSON.stringify(snapshot));

  await storage.save(snapshotKeyFor(namespace, checkpointId, docId), bytes);
};

export const loadCheckpointSnapshot = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  checkpointId: string,
  docId: DocId
): Promise<CheckpointSnapshot | undefined> => {
  if (!storage) return undefined;
  const bytes = await storage.load(
    snapshotKeyFor(namespace, checkpointId, docId)
  );

  if (!bytes) return undefined;
  try {
    const parsed: unknown = JSON.parse(utf8Decoder.decode(bytes));

    if (isEnvelopeInput(parsed)) {
      return isPersistedDocument(parsed) ? parsed : undefined;
    }
    if (isValidDocumentValueContainers(parsed)) {
      return parsed as EditorDocumentValue;
    }
  } catch {
    // Ignore corrupt snapshot bytes fail-closed.
  }

  return undefined;
};

export const removeCheckpointSnapshots = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  checkpointId: string,
  docIds: readonly DocId[]
): Promise<void> => {
  if (!storage) return;
  for (const docId of docIds) {
    await storage.remove(snapshotKeyFor(namespace, checkpointId, docId));
  }
};

const isValidNamedCheckpoint = (value: unknown): value is NamedCheckpoint => {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;

  if (
    typeof rec.id !== 'string' ||
    rec.id.trim().length === 0 ||
    typeof rec.name !== 'string' ||
    rec.name.trim().length === 0 ||
    typeof rec.createdAt !== 'number' ||
    !Number.isFinite(rec.createdAt) ||
    !rec.docs ||
    typeof rec.docs !== 'object' ||
    Array.isArray(rec.docs)
  ) {
    return false;
  }
  if (rec.bookmarked !== undefined && typeof rec.bookmarked !== 'boolean') {
    return false;
  }
  if (
    rec.branchId !== undefined &&
    (typeof rec.branchId !== 'string' || rec.branchId.trim().length === 0)
  ) {
    return false;
  }
  if (
    rec.parentCheckpointId !== undefined &&
    (typeof rec.parentCheckpointId !== 'string' ||
      rec.parentCheckpointId.trim().length === 0)
  ) {
    return false;
  }
  if (
    rec.version !== undefined &&
    (typeof rec.version !== 'number' ||
      !Number.isInteger(rec.version) ||
      rec.version < 1)
  ) {
    return false;
  }

  return true;
};

export const loadCheckpointRecords = async (
  storage: StorageAdapter | undefined,
  namespace: string
): Promise<readonly NamedCheckpoint[]> => {
  if (!storage) return [];
  const chunks = await storage.loadRange([namespace, 'cp']);
  const loaded: NamedCheckpoint[] = [];

  for (const chunk of chunks) {
    if (!chunk.data) continue;
    try {
      const parsed: unknown = JSON.parse(utf8Decoder.decode(chunk.data));

      if (isValidNamedCheckpoint(parsed)) {
        loaded.push(parsed);
      }
    } catch {
      // Ignore corrupt storage entries fail-closed.
    }
  }

  loaded.sort(
    (a, b) =>
      a.createdAt - b.createdAt ||
      (a.version ?? 0) - (b.version ?? 0) ||
      a.id.localeCompare(b.id)
  );

  return loaded;
};

export const collectBranchBaseCheckpointIds = (
  branches: ReadonlyMap<string, CheckpointBranch>
): ReadonlySet<string> => {
  const pinned = new Set<string>();

  for (const branch of branches.values()) {
    if (branch.baseCheckpointId !== undefined) {
      pinned.add(branch.baseCheckpointId);
    }
  }

  return pinned;
};

export const selectCheckpointEvictionIndex = (
  order: readonly string[],
  records: ReadonlyMap<string, NamedCheckpoint>,
  referencedIds: ReadonlySet<string>,
  protectedId?: string,
  pinnedIds?: ReadonlySet<string>
): number => {
  const isProtected = (id: string): boolean =>
    (protectedId !== undefined && id === protectedId && order.length > 1) ||
    Boolean(pinnedIds?.has(id));

  for (let i = 0; i < order.length; i += 1) {
    const id = order[i];

    if (id === undefined || isProtected(id)) continue;
    const rec = records.get(id);

    if (!rec?.bookmarked && !referencedIds.has(id)) return i;
  }

  for (let i = 0; i < order.length; i += 1) {
    const id = order[i];

    if (id === undefined || isProtected(id)) continue;

    if (!referencedIds.has(id)) return i;
  }

  for (let i = 0; i < order.length; i += 1) {
    const id = order[i];

    if (id === undefined || isProtected(id)) continue;
    const rec = records.get(id);

    if (!rec?.bookmarked) return i;
  }

  for (let i = 0; i < order.length; i += 1) {
    const id = order[i];

    if (id === undefined || isProtected(id)) continue;

    return i;
  }

  return -1;
};

/**
 * Shared 4-tier bookmark- and branch-aware FIFO eviction enforcing the
 * `maxCheckpoints` ceiling without dangling active branch base pointers:
 * 1. Oldest unbookmarked checkpoint not referenced as a branch base/head (excluding `protectedId` and `pinnedIds`).
 * 2. Oldest bookmarked checkpoint not referenced as a branch base/head (excluding `protectedId` and `pinnedIds`).
 * 3. Oldest unbookmarked non-pinned checkpoint (excluding `protectedId` and `pinnedIds`).
 * 4. Oldest remaining non-pinned checkpoint (excluding `protectedId` and `pinnedIds`).
 */
export const evictExcessCheckpoints = async (params: {
  maxCheckpoints: number;
  namespace: string;
  onEvict?: (id: string, record: NamedCheckpoint | undefined) => void;
  order: string[];
  pinnedIds?: ReadonlySet<string>;
  protectedId?: string;
  records: Map<string, NamedCheckpoint>;
  referencedIds: ReadonlySet<string>;
  storage: StorageAdapter | undefined;
}): Promise<readonly string[]> => {
  const {
    maxCheckpoints,
    namespace,
    onEvict,
    order,
    pinnedIds,
    protectedId,
    records,
    referencedIds,
    storage,
  } = params;
  const evicted: string[] = [];

  while (order.length > maxCheckpoints) {
    const idx = selectCheckpointEvictionIndex(
      order,
      records,
      referencedIds,
      protectedId,
      pinnedIds
    );

    if (idx < 0) break;
    const victimId = order[idx];

    if (victimId === undefined) break;
    const record = records.get(victimId);

    await removeCheckpointRecord(storage, namespace, victimId);

    const currentIdx = order.indexOf(victimId);

    if (currentIdx !== -1) order.splice(currentIdx, 1);
    records.delete(victimId);
    onEvict?.(victimId, record);
    if (record) {
      await removeCheckpointSnapshots(
        storage,
        namespace,
        victimId,
        Object.keys(record.docs) as DocId[]
      );
    }
    evicted.push(victimId);
  }

  return evicted;
};

export type CheckpointOplogRestorePlan =
  | Readonly<{ change: DocumentChange; status: 'apply' }>
  | Readonly<{ status: 'empty' }>
  | Readonly<{
      message: string;
      status: 'blocked' | 'compacted' | 'unsupported';
    }>;

export const planCheckpointOplogRestore = (
  oplog: CausalCheckpointOplog,
  pointerFrontiers: Frontiers,
  headFrontiers: Frontiers,
  mode: CheckpointRestoreMode,
  options: Readonly<{ author?: string; docLabel?: string; origin: string }>
): CheckpointOplogRestorePlan => {
  const suffix = options.docLabel ? ` for "${options.docLabel}"` : '';

  if (mode === 'selective-revert') {
    if (!oplog.revert) {
      return {
        message: `Oplog${suffix} does not support selective-revert.`,
        status: 'unsupported',
      };
    }

    const forward = oplog.diff(pointerFrontiers, headFrontiers);

    if (forward.status !== 'ok') {
      return {
        message: `Oplog diff failed${suffix} (${forward.status}).`,
        status: 'compacted',
      };
    }

    const descendants = computeStrictCausalDescendants(
      pointerFrontiers,
      forward.added
    );

    if (descendants.length === 0) {
      return { status: 'empty' };
    }

    const preview = oplog.revert(
      { kind: 'opIds', opIds: descendants },
      {
        dryRun: true,
        ...(options.author !== undefined
          ? { revertAuthor: options.author }
          : {}),
        revertOrigin: options.origin,
      }
    );

    if (preview.status === 'empty') {
      return { status: 'empty' };
    }
    if (preview.status === 'preview' || preview.status === 'applied') {
      return { change: preview.change, status: 'apply' };
    }

    return {
      message:
        'reason' in preview && preview.reason
          ? preview.reason
          : `Selective revert blocked${suffix} (${preview.status}).`,
      status:
        preview.status === 'before-shallow-root' ||
        preview.status === 'missing-frontiers'
          ? 'compacted'
          : 'blocked',
    };
  }

  const rewind = oplog.diff(headFrontiers, pointerFrontiers);

  if (rewind.status !== 'ok') {
    return {
      message: `Oplog diff failed${suffix} (${rewind.status}).`,
      status: 'compacted',
    };
  }

  return { change: rewind.change, status: 'apply' };
};

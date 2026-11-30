import { lockOf, type SyncLocks } from './claim';
import type { OutboxRecord } from './outbox';

export const LEGACY_OUTBOX_DB = 'editor-sync-outbox-v1';
const LEGACY_STORE = 'outboxes';
const LEGACY_ROOM_INDEX = 'by-room';

export type LegacyOutboxTarget = Readonly<{
  clearImportMarker: (writer: string) => Promise<void>;
  hasWriter: (writer: string) => Promise<boolean>;
  listImportMarkers: () => Promise<readonly string[]>;
  writeImported: (record: OutboxRecord) => Promise<void>;
}>;

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB request failed.'));
    });
  });

const txDone = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => {
      resolve();
    });
    tx.addEventListener('error', () => {
      reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    });
    tx.addEventListener('abort', () => {
      reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    });
  });

const hasLegacyDatabase = async (factory: IDBFactory): Promise<boolean> => {
  if (typeof factory.databases !== 'function') return true;
  try {
    const list = await factory.databases();

    return list.some((entry) => entry.name === LEGACY_OUTBOX_DB);
  } catch {
    return true;
  }
};

const openExistingLegacyDb = (
  factory: IDBFactory,
  dbName: string
): Promise<
  | Readonly<{ db: IDBDatabase; kind: 'open' }>
  | Readonly<{ kind: 'absent' | 'error' }>
> =>
  new Promise((resolve) => {
    let created = false;
    let request: IDBOpenDBRequest;

    try {
      request = factory.open(dbName, 1);
    } catch {
      resolve({ kind: 'error' });

      return;
    }

    request.addEventListener('upgradeneeded', () => {
      created = true;
    });
    request.addEventListener('success', () => {
      const db = request.result;

      if (created || !db.objectStoreNames.contains(LEGACY_STORE)) {
        db.close();
        if (created) {
          try {
            factory.deleteDatabase(dbName);
          } catch {
            // Best-effort cleanup if a probe opened an absent legacy DB.
          }
        }
        resolve({ kind: 'absent' });

        return;
      }
      resolve({ db, kind: 'open' });
    });
    request.addEventListener('error', () => {
      resolve({ kind: 'error' });
    });
    request.addEventListener('blocked', () => {
      resolve({ kind: 'error' });
    });
  });

const deleteLegacyRow = async (
  db: IDBDatabase,
  writer: string
): Promise<void> => {
  const tx = db.transaction(LEGACY_STORE, 'readwrite');
  const done = txDone(tx);

  tx.objectStore(LEGACY_STORE).delete(writer);
  await done;
};

/**
 * Crash-safe lock-gated importer from `editor-sync-outbox-v1` into
 * `editor-sync-outbox-v2`:
 * 1. Finishes any interrupted prior imports recorded in v2's `imports` store.
 * 2. Skips any v1 database when `indexedDB.databases?.()` reports it absent.
 * 3. Acquires each v1 writer's Web Lock non-blockingly so active v1 tabs are
 *    never disturbed.
 * 4. Fences the v1 row with `head.stopped = true` before copying to v2 +
 *    `imports` marker, then deletes the v1 row and clears the marker.
 */
export const importLegacyOutboxes = async ({
  actor,
  dbName = LEGACY_OUTBOX_DB,
  factory = typeof indexedDB === 'undefined' ? undefined : indexedDB,
  locks,
  room,
  target,
}: Readonly<{
  actor: string;
  dbName?: string;
  factory?: IDBFactory;
  locks: SyncLocks;
  room: string;
  target: LegacyOutboxTarget;
}>): Promise<void> => {
  if (!factory) return;

  const markers = await target.listImportMarkers().catch(() => []);
  const shouldInspect =
    markers.length > 0 ||
    dbName !== LEGACY_OUTBOX_DB ||
    (await hasLegacyDatabase(factory));

  if (!shouldInspect) return;

  const opened = await openExistingLegacyDb(factory, dbName);

  if (opened.kind !== 'open') {
    if (opened.kind === 'absent') {
      for (const writer of markers) {
        await target.clearImportMarker(writer).catch(() => {});
      }
    }

    return;
  }

  const { db } = opened;

  try {
    // Finish any prior crash between v2 copy and v1 delete.
    for (const writer of markers) {
      const release = await locks.holdIfFree(lockOf(writer));

      if (!release) continue;
      try {
        await deleteLegacyRow(db, writer);
        await target.clearImportMarker(writer);
      } finally {
        release();
      }
    }

    const listTx = db.transaction(LEGACY_STORE, 'readonly');
    const listDone = txDone(listTx);
    const legacyStore = listTx.objectStore(LEGACY_STORE);
    const rows = (await requestToPromise(
      legacyStore.indexNames.contains(LEGACY_ROOM_INDEX)
        ? legacyStore.index(LEGACY_ROOM_INDEX).getAll(room)
        : legacyStore.getAll()
    )) as OutboxRecord[];

    await listDone;

    for (const candidate of rows) {
      if (candidate.head?.room !== room || candidate.head?.actor !== actor) {
        continue;
      }

      const { writer } = candidate.head;
      const release = await locks.holdIfFree(lockOf(writer));

      if (!release) continue;

      try {
        const readTx = db.transaction(LEGACY_STORE, 'readonly');
        const readDone = txDone(readTx);
        const current = (await requestToPromise(
          readTx.objectStore(LEGACY_STORE).get(writer)
        )) as
          | (OutboxRecord &
              Readonly<{ importedToV2?: true; originalStopped?: boolean }>)
          | undefined;

        await readDone;

        if (!current) continue;
        if (current.batches.length === 0) {
          await deleteLegacyRow(db, writer);
          continue;
        }
        if (current.importedToV2 && (await target.hasWriter(writer))) {
          await deleteLegacyRow(db, writer);
          await target.clearImportMarker(writer).catch(() => {});
          continue;
        }

        const originalStopped = current.importedToV2
          ? (current.originalStopped ?? true)
          : current.head.stopped;

        if (!current.importedToV2) {
          // Fence the v1 row first so a crash after v2 copy never resends from v1.
          const fenceTx = db.transaction(LEGACY_STORE, 'readwrite');
          const fenceDone = txDone(fenceTx);

          fenceTx.objectStore(LEGACY_STORE).put({
            ...current,
            head: { ...current.head, stopped: true },
            importedToV2: true,
            originalStopped,
          });
          await fenceDone;
        }

        // Copy original record (with preserved `head.stopped`) + `imports` marker atomically into v2.
        await target.writeImported({
          batches: current.batches,
          confirmed: current.confirmed,
          head: { ...current.head, stopped: originalStopped },
          rebuilds: current.rebuilds ?? [],
        });

        // Delete the fenced v1 row, then clear the v2 import marker.
        await deleteLegacyRow(db, writer);
        await target.clearImportMarker(writer);
      } finally {
        release();
      }
    }
  } finally {
    db.close();
  }
};

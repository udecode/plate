import type { WorkspaceValue as Value } from '../value-utils.internal';
import { cloneStoredJson } from '../values';

/** Server or live snapshot of a shared synced root. */
export type SyncedRootSnapshot = {
  readonly content: Value;
  readonly id: string;
  readonly lastWriteId?: string | null;
  readonly revision: number;
};

/** Cached synced root entry tracking dirty edits and server revision. */
export type SyncedRootCacheEntry = {
  readonly dirty: boolean;
  readonly liveVersion: number;
  readonly serverRevision: number;
  readonly snapshot: SyncedRootSnapshot;
  readonly sourceDocId?: string;
};

/** Winning content and snapshot produced by synced-root reconciliation. */
export type SyncedRootReconciliation = {
  readonly content: Value;
  readonly snapshot: SyncedRootSnapshot;
};

/** Bounded global-LRU single-tab cache for live and server-backed synced roots. */
export class SyncedRootCache {
  private readonly max: number;
  private readonly map = new Map<
    string,
    { entry: SyncedRootCacheEntry; scope: string }
  >();
  private live = 0;

  constructor(options?: { readonly maxEntries?: number }) {
    this.max = Math.max(1, options?.maxEntries ?? 200);
  }

  private k(scope: string, id: string) {
    return `${JSON.stringify(scope)}:${id}`;
  }
  private put(scope: string, id: string, entry: SyncedRootCacheEntry) {
    const key = this.k(scope, id);
    this.map.delete(key);
    this.map.set(key, { entry, scope });
    while (this.map.size > this.max) {
      const drop =
        [...this.map].find(([, v]) => !v.entry.dirty)?.[0] ??
        this.map.keys().next().value;
      if (!drop) break;
      this.map.delete(drop);
    }
    return cloneStoredJson(entry);
  }
  get(scope: string | null | undefined, id: string) {
    return this.getEntry(scope, id)?.snapshot;
  }
  getEntry(
    scope: string | null | undefined,
    id: string
  ): SyncedRootCacheEntry | undefined {
    if (!scope) return undefined;
    const key = this.k(scope, id);
    const item = this.map.get(key);
    if (!item) return undefined;
    this.map.delete(key);
    this.map.set(key, item);
    return cloneStoredJson(item.entry);
  }
  set(scope: string | null | undefined, s: SyncedRootSnapshot) {
    if (!scope) return;
    this.markSaved(scope, s);
  }
  merge(
    scope: string | null | undefined,
    inc: SyncedRootSnapshot
  ): SyncedRootSnapshot {
    if (!scope) {
      return cloneStoredJson({ ...inc, lastWriteId: inc.lastWriteId ?? null });
    }
    const prev = this.map.get(this.k(scope, inc.id))?.entry;
    const stale =
      prev &&
      (prev.dirty
        ? inc.revision <= prev.serverRevision
        : inc.revision < prev.serverRevision);
    if (stale) return cloneStoredJson(prev.snapshot);
    const saved = this.markSaved(scope, inc);
    return saved ? saved.snapshot : cloneStoredJson(inc);
  }
  upsertLive(
    scope: string | null | undefined,
    id: string,
    content: Value,
    sourceDocId?: string
  ): SyncedRootSnapshot | undefined {
    if (!scope) return undefined;
    const prev = this.map.get(this.k(scope, id))?.entry;
    const rev = prev?.serverRevision ?? 0;
    this.live += 1;
    const snapshot = {
      content: cloneStoredJson(content),
      id,
      lastWriteId: prev?.snapshot.lastWriteId ?? null,
      revision: Math.max(prev?.snapshot.revision ?? 0, rev) + 1,
    };
    return this.put(scope, id, {
      dirty: true,
      liveVersion: this.live,
      serverRevision: rev,
      snapshot,
      ...(sourceDocId ? { sourceDocId } : {}),
    }).snapshot;
  }
  markSaved(
    scope: string | null | undefined,
    saved: SyncedRootSnapshot,
    expectedLive?: number
  ): SyncedRootCacheEntry | undefined {
    if (!scope) return undefined;
    const prev = this.map.get(this.k(scope, saved.id))?.entry;
    if (
      prev?.dirty &&
      expectedLive !== undefined &&
      prev.liveVersion !== expectedLive
    ) {
      const serverRevision = Math.max(prev.serverRevision, saved.revision);
      const lastWriteId =
        saved.lastWriteId ?? prev.snapshot.lastWriteId ?? null;
      const snapshot = {
        ...prev.snapshot,
        lastWriteId,
        revision: Math.max(prev.snapshot.revision, serverRevision + 1),
      };
      return this.put(scope, saved.id, { ...prev, serverRevision, snapshot });
    }
    const snapshot = cloneStoredJson({
      ...saved,
      lastWriteId: saved.lastWriteId ?? null,
    });
    return this.put(scope, saved.id, {
      dirty: false,
      liveVersion: prev?.liveVersion ?? this.live,
      serverRevision: snapshot.revision,
      snapshot,
    });
  }
  delete(scope: string | null | undefined, id: string) {
    return scope ? this.map.delete(this.k(scope, id)) : false;
  }
  clearScope(scope: string | null | undefined) {
    if (!scope) return;
    for (const [k, v] of this.map) {
      if (v.scope === scope) this.map.delete(k);
    }
  }
  clear() {
    this.map.clear();
  }
}

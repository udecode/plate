import {
  DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  detachTransclusionPortal,
  isTransclusionEditorMutable,
  mergeTransclusionHosts,
  parseTransclusionRootKey,
  readTransclusionPortal,
  stripTransclusionRoots,
  toTransclusionRootKey,
  type TransclusionNodeConfig,
  type WorkspaceTransclusionHost,
} from '../../workspace/transclusion';
import type { Editor, ElementNode, Path, Value } from '../root';

export {
  isTransclusionEditorMutable,
  stripTransclusionRoots,
  type TransclusionNodeConfig,
};

const ROOT_UPDATE = 'synced-root-update';
const UNSYNC_ALL = 'synced-root-unsync-all';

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
/** Inputs passed to a synced-root reconciliation resolver. */
export type SyncedRootReconciliationInput = {
  readonly activeDocumentId: string;
  readonly cached: SyncedRootCacheEntry | undefined;
  readonly roomContent: Value | undefined;
  readonly serverRow: SyncedRootSnapshot | null | undefined;
};
/** Active workspace host entry describing a synced root and its hosting documents. */
export type WorkspaceTransclusionHostEntry = {
  readonly content: Value;
  readonly hosts: ReadonlyArray<WorkspaceTransclusionHost<string>>;
  readonly revision: number;
  readonly syncedId: string;
};
/** Multi-tab peer coordinator contract used to broadcast synced root updates and host presence. */
export type WorkspaceTransclusionPeerCoordinator = {
  readonly close: () => Promise<void> | void;
  readonly peers?: () => ReadonlyArray<{ state: unknown; tabId: string }>;
  readonly publish: (topic: string, payload: unknown) => void;
  readonly setPeerState: (state: unknown) => void;
  readonly subscribe: (
    topic: string,
    listener: (message: { readonly payload: unknown }) => void
  ) => () => void;
  readonly subscribePeers: (
    listener: (peers: ReadonlyArray<{ state: unknown; tabId: string }>) => void
  ) => () => void;
};
/** Mutable context fields updated on an active workspace transclusion binding. */
export type WorkspaceTransclusionContextPatch = {
  readonly activeTitle?: string;
  readonly normalizeContent?: (content: Value) => Value;
  readonly onRootReconciled?: (s: SyncedRootSnapshot, v: Value) => void;
  readonly readSyncedRoot?: (p: {
    hostDocumentId: string;
    id: string;
  }) => Promise<SyncedRootSnapshot | null | undefined>;
  readonly resolveReconciliation?: (
    input: SyncedRootReconciliationInput
  ) => SyncedRootReconciliation | null;
  readonly scope?: string | null;
  readonly syncConnected?: boolean;
};
/** Editor binding input attaching a document editor to a workspace transclusion host. */
export type WorkspaceTransclusionEditorBinding =
  WorkspaceTransclusionContextPatch & {
    readonly activeTitle: string;
    readonly documentId: string;
    readonly editor: Editor;
  };
/** Configuration options for `createWorkspaceTransclusionHost`. */
export type WorkspaceTransclusionHostOptions = Pick<
  WorkspaceTransclusionContextPatch,
  'normalizeContent' | 'onRootReconciled' | 'resolveReconciliation'
> & {
  readonly cache?: SyncedRootCache;
  readonly config?: TransclusionNodeConfig;
  readonly coordinator?: WorkspaceTransclusionPeerCoordinator | null;
};
/** Controller returned by `createWorkspaceTransclusionHost`. */
export type WorkspaceTransclusionHostController = ReturnType<
  typeof createWorkspaceTransclusionHost
>;

type Binding = {
  cacheIds: Set<string>;
  ctx: WorkspaceTransclusionEditorBinding;
  inFlight: Set<string>;
  serverIds: Set<string>;
  tracked: Map<string, Value>;
  unsub: () => void;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const isNodeVal = (v: unknown): v is Value =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((n) => isRec(n) && Array.isArray(n.children));
const validId = (id: unknown, cfg?: TransclusionNodeConfig): id is string =>
  typeof id === 'string' &&
  id.length > 0 &&
  parseTransclusionRootKey(
    `${cfg?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX}${id}`,
    cfg
  ) === id;
const eq = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  }
  if (!isRec(a) || !isRec(b)) return false;
  const ks = Object.keys(a);
  return (
    ks.length === Object.keys(b).length &&
    ks.every((k) => Object.hasOwn(b, k) && eq(a[k], b[k]))
  );
};
const readRoots = (
  roots: Readonly<Record<string, Value>> | undefined,
  cfg?: TransclusionNodeConfig
) => {
  const out = new Map<string, Value>();
  for (const [k, v] of Object.entries(roots ?? {})) {
    const id = parseTransclusionRootKey(k, cfg);
    if (id && Array.isArray(v)) out.set(id, v);
  }
  return out;
};
const findPortals = (
  ed: Editor,
  cfg: TransclusionNodeConfig | undefined,
  named: boolean
) => {
  const type = cfg?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE;
  const out: Array<{ node: ElementNode; path: Path; root?: string }> = [];
  const walk = (nodes: readonly unknown[], base: Path, root?: string) =>
    nodes.forEach((n, i) => {
      if (!isRec(n)) return;
      const path = [...base, i];
      if (n.type === type) out.push({ node: n as ElementNode, path, root });
      else if (Array.isArray(n.children)) walk(n.children, path, root);
    });
  const val = ed.read.value();
  walk(val.children, []);
  if (named && val.roots) {
    for (const [k, nodes] of Object.entries(val.roots)) {
      if (parseTransclusionRootKey(k, cfg) === null && Array.isArray(nodes)) {
        walk(nodes, [], k);
      }
    }
  }
  return out;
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
    return clone(entry);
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
    return clone(item.entry);
  }
  set(scope: string | null | undefined, s: SyncedRootSnapshot) {
    if (!scope) return;
    this.markSaved(scope, s);
  }
  merge(
    scope: string | null | undefined,
    inc: SyncedRootSnapshot
  ): SyncedRootSnapshot {
    if (!scope) return clone({ ...inc, lastWriteId: inc.lastWriteId ?? null });
    const prev = this.map.get(this.k(scope, inc.id))?.entry;
    const stale =
      prev &&
      (prev.dirty
        ? inc.revision <= prev.serverRevision
        : inc.revision < prev.serverRevision);
    if (stale) return clone(prev.snapshot);
    const saved = this.markSaved(scope, inc);
    return saved ? saved.snapshot : clone(inc);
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
      content: clone(content),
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
    const snapshot = clone({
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

/** Creates the single-tab SPA rehydration, peer-tab relay, and reconciliation host. */
export function createWorkspaceTransclusionHost(
  options: WorkspaceTransclusionHostOptions = {}
) {
  const cache = options.cache ?? new SyncedRootCache();
  const { config } = options;
  const listeners = new Set<() => void>();
  const peers = new Map<
    string,
    { documentId: string; syncedIds: readonly string[]; title: string }
  >();
  let active: Binding | null = null;
  let coord: WorkspaceTransclusionPeerCoordinator | null = null;
  let coordUnsubs: Array<() => void> = [];
  let applyingRemote = false;
  let destroyed = false;
  let snapshot = {
    entries: new Map<string, WorkspaceTransclusionHostEntry>() as ReadonlyMap<
      string,
      WorkspaceTransclusionHostEntry
    >,
    revision: 0,
  };

  const applyRoot = (b: Binding, id: string, raw: Value): Value | null => {
    const ed = b.ctx.editor;
    if (!validId(id, config) || !isTransclusionEditorMutable(ed)) return null;
    const key = toTransclusionRootKey(id, config);
    const cur = ed.read.root(key);
    if (!cur) return null;
    const norm = b.ctx.normalizeContent ?? options.normalizeContent;
    const content = norm ? norm(clone(raw)) : clone(raw);
    if (eq(cur, content)) {
      b.tracked.set(id, cur);
      return null;
    }
    applyingRemote = true;
    try {
      ed.update({ history: 'skip', tags: ['transclusion-remote'] }, (tx) =>
        tx.roots.replace(key, content)
      );
    } finally {
      applyingRemote = false;
    }
    const applied = ed.read.root(key) ?? content;
    b.tracked.set(id, applied);
    return applied;
  };

  const reconcileOne = (
    b: Binding,
    id: string,
    cached: SyncedRootCacheEntry | undefined,
    room: Value | undefined,
    srv: SyncedRootSnapshot | undefined
  ) => {
    const norm = b.ctx.normalizeContent ?? options.normalizeContent;
    const custom = b.ctx.resolveReconciliation ?? options.resolveReconciliation;
    let res: SyncedRootReconciliation | null = null;
    if (custom) {
      res = custom({
        activeDocumentId: b.ctx.documentId,
        cached,
        roomContent: room,
        serverRow: srv,
      });
    } else {
      const win = cached?.dirty
        ? srv && srv.revision > cached.serverRevision
          ? srv
          : cached.snapshot
        : cached && (!srv || cached.serverRevision > srv.revision)
          ? cached.snapshot
          : srv;
      const ext = Boolean(
        cached?.dirty ||
        srv ||
        (cached?.sourceDocId && cached.sourceDocId !== b.ctx.documentId)
      );
      if (win && (ext || !room)) {
        const content = norm ? norm(win.content) : win.content;
        if (!room || !eq(room, content)) res = { content, snapshot: win };
      }
    }
    const applied = res ? applyRoot(b, id, res.content) : null;
    if (!res || !applied) return false;
    (b.ctx.onRootReconciled ?? options.onRootReconciled)?.(
      res.snapshot,
      applied
    );
    return true;
  };

  const announce = () =>
    coord?.setPeerState(
      active
        ? {
            documentId: active.ctx.documentId,
            syncedIds: [...active.tracked.keys()],
            title: active.ctx.activeTitle,
          }
        : null
    );

  const rebuild = () => {
    if (destroyed) return;
    const next = new Map<string, WorkspaceTransclusionHostEntry>();
    if (active && active.tracked.size > 0) {
      const b = active;
      const origins = new Map<string, { id?: string; title?: string }>();
      for (const { node } of findPortals(b.ctx.editor, config, false)) {
        const p = readTransclusionPortal(node, b.ctx.documentId, config);
        if (p && !origins.has(p.id)) {
          origins.set(p.id, { id: p.originDocId, title: p.sourceTitle });
        }
      }
      const self = { documentId: b.ctx.documentId, title: b.ctx.activeTitle };
      for (const [id, content] of b.tracked) {
        const o = origins.get(id);
        const list = [...peers.values()]
          .filter((p) => p.syncedIds.includes(id))
          .map((p) => ({ documentId: p.documentId, title: p.title }));
        const orig =
          o?.id && o.id !== b.ctx.documentId
            ? { origin: { documentId: o.id, title: o.title } }
            : {};
        const hosts = mergeTransclusionHosts<string>(list, {
          active: self,
          ...orig,
        });
        next.set(id, {
          content,
          hosts,
          revision:
            (b.ctx.scope ? cache.get(b.ctx.scope, id)?.revision : 0) ?? 0,
          syncedId: id,
        });
      }
    }
    if (
      next.size === snapshot.entries.size &&
      [...next].every(([id, n]) => {
        const p = snapshot.entries.get(id);
        return (
          p &&
          p.content === n.content &&
          p.revision === n.revision &&
          eq(p.hosts, n.hosts)
        );
      })
    ) {
      return;
    }
    snapshot = { entries: next, revision: snapshot.revision + 1 };
    for (const l of listeners) l();
  };

  const reconcileBinding = async (b: Binding): Promise<void> => {
    const { scope } = b.ctx;
    if (destroyed || active !== b || !b.ctx.syncConnected || !scope) return;
    b.tracked = readRoots(b.ctx.editor.read.value().roots, config);
    if (b.tracked.size === 0) return;
    let changed = false;
    for (const [id, room] of b.tracked) {
      if (b.cacheIds.has(id)) continue;
      b.cacheIds.add(id);
      const cached = cache.getEntry(scope, id);
      if (cached && reconcileOne(b, id, cached, room, undefined)) {
        changed = true;
      }
    }
    if (changed) rebuild();
    const reader = b.ctx.readSyncedRoot;
    if (!reader) return;
    const pending = [...b.tracked.keys()].filter(
      (id) => !b.serverIds.has(id) && !b.inFlight.has(id)
    );
    for (const id of pending) b.inFlight.add(id);
    await Promise.all(
      pending.map(async (id) => {
        try {
          const row = await reader({ hostDocumentId: b.ctx.documentId, id });
          b.inFlight.delete(id);
          if (destroyed || active !== b) return;
          b.serverIds.add(id);
          if (!row) return;
          const prev = cache.getEntry(scope, id);
          const merged = cache.merge(scope, row);
          const srv =
            prev?.dirty && row.revision <= prev.serverRevision
              ? undefined
              : merged;
          if (
            reconcileOne(
              b,
              id,
              prev,
              b.ctx.editor.read.root(toTransclusionRootKey(id, config)),
              srv
            )
          ) {
            rebuild();
          }
        } catch {
          b.inFlight.delete(id);
        }
      })
    );
  };

  const detachPortals = (b: Binding, id: string) => {
    if (!isTransclusionEditorMutable(b.ctx.editor)) return;
    const key = toTransclusionRootKey(id, config);
    const slot = config?.rootSlot ?? 'body';
    const locs = findPortals(b.ctx.editor, config, true).filter(
      ({ node }) =>
        isRec(node.childRoots) &&
        Object.hasOwn(node.childRoots, slot) &&
        node.childRoots[slot] === key
    );
    if (locs.length === 0) return;
    applyingRemote = true;
    try {
      for (const l of locs.reverse()) {
        detachTransclusionPortal(
          b.ctx.editor,
          l.root ? { path: l.path, root: l.root } : l.path,
          { config, skipHistory: true }
        );
      }
    } finally {
      applyingRemote = false;
    }
    b.tracked = readRoots(b.ctx.editor.read.value().roots, config);
    announce();
    rebuild();
  };

  const detachCoord = () => {
    for (const u of coordUnsubs) u();
    coordUnsubs = [];
    coord = null;
    const had = peers.size > 0;
    peers.clear();
    if (had && !destroyed) rebuild();
  };

  const attachCoordinator = (
    next: WorkspaceTransclusionPeerCoordinator | null
  ) => {
    detachCoord();
    if (!next || destroyed) return () => {};
    coord = next;
    const syncPeers = (
      list: ReadonlyArray<{ state: unknown; tabId: string }>
    ) => {
      peers.clear();
      for (const p of list) {
        if (!isRec(p.state)) continue;
        const { documentId, syncedIds, title } = p.state;
        if (
          typeof documentId === 'string' &&
          typeof title === 'string' &&
          Array.isArray(syncedIds)
        ) {
          peers.set(p.tabId, {
            documentId,
            syncedIds: syncedIds.filter(
              (s): s is string => typeof s === 'string'
            ),
            title,
          });
        }
      }
      rebuild();
    };
    coordUnsubs = [
      next.subscribePeers(syncPeers),
      next.subscribe(ROOT_UPDATE, ({ payload: p }) => {
        if (
          !isRec(p) ||
          !active ||
          !validId(p.syncedId, config) ||
          !isNodeVal(p.content)
        ) {
          return;
        }
        if (active.ctx.scope) {
          cache.upsertLive(
            active.ctx.scope,
            p.syncedId,
            p.content,
            typeof p.sourceDocId === 'string' ? p.sourceDocId : undefined
          );
        }
        if (applyRoot(active, p.syncedId, p.content)) rebuild();
      }),
      next.subscribe(UNSYNC_ALL, ({ payload: p }) => {
        if (!isRec(p) || !active || !validId(p.syncedId, config)) return;
        if (active.ctx.scope) cache.delete(active.ctx.scope, p.syncedId);
        detachPortals(active, p.syncedId);
      }),
    ];
    if (next.peers) syncPeers(next.peers());
    if (active) announce();
    return () => {
      if (coord === next) detachCoord();
    };
  };

  const broadcast = (
    scope: string | null | undefined,
    id: string,
    content: Value,
    sourceDocId: string
  ) => {
    if (scope) cache.upsertLive(scope, id, content, sourceDocId);
    coord?.publish(ROOT_UPDATE, {
      content: clone(content),
      sourceDocId,
      syncedId: id,
    });
  };

  if (options.coordinator) attachCoordinator(options.coordinator);

  return {
    attachCoordinator,
    bindEditor: (input: WorkspaceTransclusionEditorBinding) => {
      active?.unsub();
      const b: Binding = {
        cacheIds: new Set(),
        ctx: {
          ...input,
          scope: input.scope ?? null,
          syncConnected: Boolean(input.syncConnected),
        },
        inFlight: new Set(),
        serverIds: new Set(),
        tracked: readRoots(input.editor.read.value().roots, config),
        unsub: () => {},
      };
      b.unsub = input.editor.subscribeCommit((commit) => {
        if (destroyed || active !== b) return;
        const cur = readRoots(b.ctx.editor.read.value().roots, config);
        if (applyingRemote) {
          b.tracked = cur;
          return;
        }
        let idsChanged = b.tracked.size !== cur.size;
        const changed: Array<[string, Value]> = [];
        for (const [id, val] of cur) {
          const old = b.tracked.get(id);
          if (old === undefined) {
            idsChanged = true;
            changed.push([id, val]);
          } else if (old !== val && !eq(old, val)) changed.push([id, val]);
        }
        b.tracked = cur;
        const tags = commit.tags ?? [];
        if (tags.includes('collaboration-snapshot')) {
          for (const [id] of changed) b.cacheIds.delete(id);
          if (idsChanged) announce();
          if (changed.length > 0 || idsChanged) {
            rebuild();
            void reconcileBinding(b);
          }
          return;
        }
        if (tags.includes('collaboration') || tags.includes('remote')) {
          if (idsChanged) announce();
          if (changed.length > 0 || idsChanged) rebuild();
          return;
        }
        if (!idsChanged && changed.length === 0) return;
        for (const [id, val] of changed) {
          broadcast(b.ctx.scope, id, val, b.ctx.documentId);
        }
        if (idsChanged) {
          announce();
          if (b.ctx.syncConnected) void reconcileBinding(b);
        }
        rebuild();
      });
      active = b;
      announce();
      rebuild();
      if (b.ctx.syncConnected) void reconcileBinding(b);
      return () => {
        b.unsub();
        if (active === b) {
          active = null;
          rebuild();
        }
      };
    },
    destroy: () => {
      destroyed = true;
      active?.unsub();
      active = null;
      detachCoord();
      listeners.clear();
    },
    getSnapshot: () => snapshot,
    publishRoot: (id: string, content: Value, sourceId?: string) => {
      if (!active || !validId(id, config)) return;
      broadcast(
        active.ctx.scope,
        id,
        content,
        sourceId ?? active.ctx.documentId
      );
      rebuild();
    },
    reconcile: async () => {
      if (active) await reconcileBinding(active);
    },
    registerPortalAttached: (id: string, content: Value) => {
      if (!active || !validId(id, config)) return;
      active.tracked = readRoots(active.ctx.editor.read.value().roots, config);
      if (active.ctx.scope) {
        cache.upsertLive(active.ctx.scope, id, content, active.ctx.documentId);
      }
      announce();
      rebuild();
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    unsyncAll: (id: string) => {
      if (!active || !validId(id, config)) return;
      if (active.ctx.scope) cache.delete(active.ctx.scope, id);
      detachPortals(active, id);
      coord?.publish(UNSYNC_ALL, { syncedId: id });
    },
    updateContext: (patch: WorkspaceTransclusionContextPatch) => {
      if (!active) return;
      const prev = active.ctx;
      const scope = 'scope' in patch ? (patch.scope ?? null) : prev.scope;
      active.ctx = {
        ...prev,
        ...patch,
        activeTitle: patch.activeTitle ?? prev.activeTitle,
        scope,
        syncConnected: patch.syncConnected ?? prev.syncConnected,
      };
      const scopeChanged = prev.scope !== scope;
      if (scopeChanged) {
        active.cacheIds.clear();
        active.serverIds.clear();
      }
      if (
        prev.activeTitle !== active.ctx.activeTitle &&
        active.tracked.size > 0
      ) {
        announce();
        rebuild();
      }
      if (
        active.ctx.syncConnected &&
        ((!prev.syncConnected && Boolean(active.ctx.syncConnected)) ||
          (!prev.readSyncedRoot && Boolean(active.ctx.readSyncedRoot)) ||
          scopeChanged)
      ) {
        void reconcileBinding(active);
      }
    },
  };
}

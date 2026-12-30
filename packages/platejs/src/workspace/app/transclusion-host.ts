import { rootsReplace, valueOf } from '../../core';
import {
  detachTransclusionPortal,
  isTransclusionEditorMutable,
  toTransclusionRootKey,
} from '../transclusion';
import {
  readRootChildren,
  sameValue,
  type WorkspaceValue as Value,
} from '../value-utils.internal';
import { cloneStoredJson, isRecord } from '../values';
import {
  SyncedRootCache,
  type SyncedRootCacheEntry,
  type SyncedRootSnapshot,
} from './synced-root-cache';
import {
  type TransclusionPeerRecord,
  type WorkspaceTransclusionContextPatch,
  type WorkspaceTransclusionEditorBinding,
  type WorkspaceTransclusionHostEntry,
  type WorkspaceTransclusionHostOptions,
  type WorkspaceTransclusionPeerCoordinator,
  buildHostEntries,
  findTransclusionPortals,
  isNodeValue,
  isValidTransclusionId,
  parseTransclusionPeers,
  readTransclusionRoots,
  resolveRootReconciliation,
  sameHostEntries,
} from './transclusion-host-helpers';

export type {
  SyncedRootReconciliationInput,
  WorkspaceTransclusionContextPatch,
  WorkspaceTransclusionEditorBinding,
  WorkspaceTransclusionHostEntry,
  WorkspaceTransclusionHostOptions,
  WorkspaceTransclusionPeerCoordinator,
} from './transclusion-host-helpers';

const ROOT_UPDATE = 'synced-root-update';
const UNSYNC_ALL = 'synced-root-unsync-all';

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

/** Creates the single-tab SPA rehydration, peer-tab relay, and reconciliation host. */
export function createWorkspaceTransclusionHost(
  options: WorkspaceTransclusionHostOptions = {}
) {
  const cache = options.cache ?? new SyncedRootCache();
  const { config } = options;
  const listeners = new Set<() => void>();
  const peers = new Map<string, TransclusionPeerRecord>();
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
    if (
      !isValidTransclusionId(id, config) ||
      !isTransclusionEditorMutable(ed)
    ) {
      return null;
    }
    const key = toTransclusionRootKey(id, config);
    const cur = readRootChildren(ed, key);
    if (!cur) return null;
    const norm = b.ctx.normalizeContent ?? options.normalizeContent;
    const copy = cloneStoredJson(raw);
    const content = norm ? norm(copy) : copy;
    if (sameValue(cur, content)) {
      b.tracked.set(id, cur);
      return null;
    }
    applyingRemote = true;
    try {
      ed.update((tx) => rootsReplace(tx, key, content), {
        save: false,
        tags: ['transclusion-remote'],
      });
    } finally {
      applyingRemote = false;
    }
    const applied = readRootChildren(ed, key) ?? content;
    b.tracked.set(id, applied);
    return applied;
  };

  const reconcileOne = (
    b: Binding,
    id: string,
    cached: SyncedRootCacheEntry | undefined,
    room: Value | undefined,
    serverRow: SyncedRootSnapshot | undefined
  ) => {
    const res = resolveRootReconciliation({
      activeDocumentId: b.ctx.documentId,
      cached,
      customResolver:
        b.ctx.resolveReconciliation ?? options.resolveReconciliation,
      normalizeContent: b.ctx.normalizeContent ?? options.normalizeContent,
      room,
      serverRow,
    });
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
    const next = active
      ? buildHostEntries({
          activeTitle: active.ctx.activeTitle,
          cache,
          config,
          documentId: active.ctx.documentId,
          editor: active.ctx.editor,
          peers,
          scope: active.ctx.scope,
          tracked: active.tracked,
        })
      : new Map<string, WorkspaceTransclusionHostEntry>();
    if (sameHostEntries(snapshot.entries, next)) return;
    snapshot = { entries: next, revision: snapshot.revision + 1 };
    for (const l of listeners) l();
  };

  const reconcileBinding = async (b: Binding): Promise<void> => {
    const { scope } = b.ctx;
    if (destroyed || active !== b || !b.ctx.syncConnected || !scope) return;
    b.tracked = readTransclusionRoots(valueOf(b.ctx.editor).roots, config);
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
              readRootChildren(b.ctx.editor, toTransclusionRootKey(id, config)),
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
    const locs = findTransclusionPortals(b.ctx.editor, config, true).filter(
      ({ node }) =>
        isRecord(node.childRoots) &&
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
    b.tracked = readTransclusionRoots(valueOf(b.ctx.editor).roots, config);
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
      parseTransclusionPeers(list, peers);
      rebuild();
    };
    coordUnsubs = [
      next.subscribePeers(syncPeers),
      next.subscribe(ROOT_UPDATE, ({ payload: p }) => {
        if (
          !isRecord(p) ||
          !active ||
          !isValidTransclusionId(p.syncedId, config) ||
          !isNodeValue(p.content)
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
        if (
          !isRecord(p) ||
          !active ||
          !isValidTransclusionId(p.syncedId, config)
        ) {
          return;
        }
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
      content: cloneStoredJson(content),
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
        tracked: readTransclusionRoots(valueOf(input.editor).roots, config),
        unsub: () => {},
      };
      b.unsub = input.editor.subscribe((receipt) => {
        if (destroyed || active !== b) return;
        const cur = readTransclusionRoots(valueOf(b.ctx.editor).roots, config);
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
          } else if (old !== val && !sameValue(old, val)) {
            changed.push([id, val]);
          }
        }
        b.tracked = cur;
        const { origin, tags } = receipt.change;
        if (tags.includes('collaboration-snapshot')) {
          for (const [id] of changed) b.cacheIds.delete(id);
          if (idsChanged) announce();
          if (changed.length > 0 || idsChanged) {
            rebuild();
            void reconcileBinding(b);
          }
          return;
        }
        if (
          origin === 'remote' ||
          tags.includes('collaboration') ||
          tags.includes('remote')
        ) {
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
      if (!active || !isValidTransclusionId(id, config)) return;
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
      if (!active || !isValidTransclusionId(id, config)) return;
      active.tracked = readTransclusionRoots(
        valueOf(active.ctx.editor).roots,
        config
      );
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
      if (!active || !isValidTransclusionId(id, config)) return;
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

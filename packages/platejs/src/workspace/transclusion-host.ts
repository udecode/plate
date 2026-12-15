import {
  DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  detachTransclusionPortal,
  extractTransclusionIds,
  injectTransclusionRoots,
  isTransclusionEditorMutable,
  mergeTransclusionHosts,
  parseTransclusionRootKey,
  readTransclusionPortal,
  stripTransclusionRoots,
  toTransclusionRootKey,
  type TransclusionDocumentInput,
  type TransclusionNodeConfig,
} from 'plitejs/workspace/transclusion';

import {
  type Editor,
  type EditorDocumentValue,
  ElementApi,
  type PersistedDocument,
  PLUGINS,
  type Value,
} from '../core';

const ROOT_UPDATE_TOPIC = 'root-update';
const UNSYNC_ALL_TOPIC = 'unsync-all';

export type { TransclusionNodeConfig };

/** Stored or live snapshot of one synced transclusion root. */
export type SyncedRootSnapshot = Readonly<{
  content: Value;
  detached?: boolean;
  id: string;
  /** Write token shared with the host document that last persisted this root. */
  lastWriteId?: string | null;
  revision: number;
}>;

/** Raw serialized row shape accepted by `deserializeSyncedRootSnapshots`. */
export type SerializedSyncedRootRow = Readonly<{
  content: unknown;
  id: string;
  lastWriteId?: string | null;
  revision: number;
}>;

/** Pending persistence payload emitted by `SyncedRootSaveTracker.prepareSave`. */
export type SyncedRootWrite = Readonly<{
  baseRevision: number;
  content: Value;
  id: string;
}>;

/** Scoped in-memory entry held by `SyncedRootCache`. */
export type SyncedRootCacheEntry = Readonly<{
  /** The snapshot holds a live edit that server persistence has not confirmed. */
  dirty: boolean;
  /** Revision of the last server row seen; live edits never advance it. */
  serverRevision: number;
  snapshot: SyncedRootSnapshot;
  /** Document ID whose editor produced the live edit. */
  sourceDocId: string | null;
}>;

/** Reconciliation outcome telling the host to replace a stale room root. */
export type SyncedRootReconciliation = Readonly<{
  content: Value;
  snapshot: SyncedRootSnapshot;
}>;

/** Diff produced by comparing committed transclusion roots against tracked roots. */
export type SyncedRootCommitDiff = Readonly<{
  changed: ReadonlyArray<readonly [syncedId: string, content: Value]>;
  idsChanged: boolean;
}>;

/** Portal role and optional origin metadata discovered while walking a document. */
export type TransclusionPortalSummary = Readonly<{
  isSource: boolean;
  origin?: Readonly<{ documentId: string; title?: string }>;
}>;

/** Host document entry shown for a synced transclusion root. */
export type WorkspaceTransclusionHostInfo = Readonly<{
  documentId: string;
  isOriginal?: boolean;
  title: string;
}>;

/** Live peer tab state advertising hosted transclusion root IDs. */
export type WorkspaceTransclusionHostPeer = Readonly<{
  documentId: string;
  syncedIds: readonly string[];
  tabId: string;
  title: string;
}>;

/** Rendered workspace entry for one synced transclusion root. */
export type WorkspaceTransclusionHostEntry = Readonly<{
  content: Value;
  hosts: readonly WorkspaceTransclusionHostInfo[];
  revision: number;
  syncedId: string;
}>;

/** Immutable snapshot returned by `WorkspaceTransclusionHostController.snapshot()`. */
export type WorkspaceTransclusionHostSnapshot = Readonly<{
  entries: ReadonlyMap<string, WorkspaceTransclusionHostEntry>;
  revision: number;
}>;

/** Server read response consumed during Phase 2 transclusion reconciliation. */
export type WorkspaceTransclusionReadResult = Readonly<{
  hostLastWriteId?: string | null;
  syncedBlock: SerializedSyncedRootRow | null;
}>;

/** Structural multi-tab coordinator contract compatible with `MultiTabCoordinator`. */
export type WorkspaceTransclusionPeerCoordinator = Readonly<{
  close: () => Promise<void> | void;
  peers: <TState = unknown>() => ReadonlyArray<
    Readonly<{ state: TState | null; tabId: string }>
  >;
  publish: <TPayload = unknown>(topic: string, payload: TPayload) => void;
  setPeerState: <TState = unknown>(state: TState | null) => void;
  subscribe: <TPayload = unknown>(
    topic: string,
    listener: (message: Readonly<{ payload: TPayload }>) => void
  ) => () => void;
  subscribePeers: <TState = unknown>(
    listener: (
      peers: ReadonlyArray<Readonly<{ state: TState | null; tabId: string }>>
    ) => void
  ) => () => void;
}>;

/** Options configuring `SyncedRootSaveTracker`. */
export type SyncedRootSaveTrackerOptions = Readonly<{
  cache?: SyncedRootCache;
  config?: TransclusionNodeConfig;
  normalizeContent?: (value: Value) => Value;
  scope?: string | null;
  serverRows?: readonly SyncedRootSnapshot[];
  stored: TransclusionDocumentInput;
}>;

/** Options configuring `createWorkspaceTransclusionHost`. */
export type WorkspaceTransclusionHostOptions = Readonly<{
  cache: SyncedRootCache;
  config?: TransclusionNodeConfig;
  coordinator?: WorkspaceTransclusionPeerCoordinator | null;
  defaultTitle?: string;
  normalizeContent?: (value: Value) => Value;
  paragraphType?: string;
  scope: string | null | undefined;
}>;

/** Active editor binding passed to `WorkspaceTransclusionHostController.bindEditor`. */
export type WorkspaceTransclusionEditorBinding = Readonly<{
  activeTitle: string;
  documentId: string;
  documentLastWriteId?: string | null;
  editor: Editor;
  normalizeContent?: (value: Value) => Value;
  onRootReconciled?: (snapshot: SyncedRootSnapshot, rootValue: Value) => void;
  readSyncedRoot?: (
    input: Readonly<{ hostDocumentId: string; id: string }>
  ) => Promise<WorkspaceTransclusionReadResult | null>;
  syncConnected: boolean;
}>;

/** Mutable context patch accepted by `WorkspaceTransclusionHostController.updateContext`. */
export type WorkspaceTransclusionContextPatch = Partial<
  Pick<
    WorkspaceTransclusionEditorBinding,
    | 'activeTitle'
    | 'documentLastWriteId'
    | 'normalizeContent'
    | 'onRootReconciled'
    | 'readSyncedRoot'
    | 'syncConnected'
  >
>;

/** Single-tab SPA rehydration and multi-tab peer coordinator for transclusion roots. */
export type WorkspaceTransclusionHostController = Readonly<{
  announceHosts: () => void;
  attachCoordinator: (
    coordinator: WorkspaceTransclusionPeerCoordinator
  ) => () => void;
  bindEditor: (binding: WorkspaceTransclusionEditorBinding) => () => void;
  destroy: () => void;
  publishRoot: (syncedId: string, content: Value) => void;
  rebuildEntries: () => void;
  reconcile: () => void;
  registerPortalAttached: (syncedId: string, content: Value) => void;
  snapshot: () => WorkspaceTransclusionHostSnapshot;
  subscribe: (listener: () => void) => () => void;
  unsyncAll: (syncedId: string) => void;
  updateContext: (patch: WorkspaceTransclusionContextPatch) => void;
}>;

type PeerHostState = Readonly<{
  documentId: string;
  syncedIds: readonly string[];
  title: string;
}>;

type RootUpdatePayload = Readonly<{
  content: Value;
  sourceDocId: string;
  syncedId: string;
}>;

type UnsyncAllPayload = Readonly<{
  syncedId: string;
}>;

type TrackedSyncedRoot = {
  lastSavedContent: Value;
  revision: number;
};

type MutablePortalSummary = {
  isSource: boolean;
  origin?: Readonly<{ documentId: string; title?: string }>;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNodeValue = (value: unknown): value is Value =>
  Array.isArray(value) && value.length > 0 && value.every(isPlainObject);

const identityValue = (value: Value): Value => value;

const readRootValue = (
  roots: Readonly<Record<string, Value>> | undefined,
  key: string
): Value | undefined =>
  roots && Object.hasOwn(roots, key) ? roots[key] : undefined;

const cloneJsonData = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonData(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(value)) {
      out[key] = cloneJsonData(entry);
    }

    return out as T;
  }

  return value;
};

/**
 * Zero-allocation structural equality for synced root values. Sync acks and
 * cross-tab replays re-mint unchanged roots as fresh object references.
 */
export const areSyncedRootValuesEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => areSyncedRootValuesEqual(item, b[index]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) => Object.hasOwn(b, key) && areSyncedRootValuesEqual(a[key], b[key])
  );
};

/** Validates raw serialized synced-root rows into typed `SyncedRootSnapshot` items. */
export const deserializeSyncedRootSnapshots = (
  rows: readonly SerializedSyncedRootRow[] | undefined
): SyncedRootSnapshot[] => {
  if (!rows) return [];

  const snapshots: SyncedRootSnapshot[] = [];

  for (const row of rows) {
    if (!isNodeValue(row.content)) continue;

    snapshots.push({
      content: row.content,
      id: row.id,
      ...(row.lastWriteId === undefined
        ? {}
        : { lastWriteId: row.lastWriteId }),
      revision: row.revision,
    });
  }

  return snapshots;
};

/**
 * Scoped in-memory cache coordinating live single-tab SPA edits and server
 * revisions for shared transclusion roots.
 */
export class SyncedRootCache {
  private readonly entries = new Map<string, SyncedRootCacheEntry>();

  private key(scope: string, id: string): string {
    return `${scope}:${id}`;
  }

  getEntry(
    scope: string | null | undefined,
    id: string
  ): SyncedRootCacheEntry | undefined {
    if (!scope) return undefined;

    return this.entries.get(this.key(scope, id));
  }

  get(
    scope: string | null | undefined,
    id: string
  ): SyncedRootSnapshot | undefined {
    return this.getEntry(scope, id)?.snapshot;
  }

  /** Stores a server-confirmed snapshot. */
  set(scope: string | null | undefined, snapshot: SyncedRootSnapshot): void {
    if (!scope) return;

    this.entries.set(this.key(scope, snapshot.id), {
      dirty: false,
      serverRevision: snapshot.revision,
      snapshot,
      sourceDocId: null,
    });
  }

  /** Records an unconfirmed live edit from an active editor without advancing `serverRevision`. */
  upsertLive(
    scope: string | null | undefined,
    id: string,
    content: Value,
    sourceDocId?: string
  ): SyncedRootSnapshot | undefined {
    if (!scope) return undefined;

    const cached = this.getEntry(scope, id);
    const snapshot: SyncedRootSnapshot = {
      content,
      id,
      revision: (cached?.snapshot.revision ?? 0) + 1,
    };

    this.entries.set(this.key(scope, id), {
      dirty: true,
      serverRevision: cached?.serverRevision ?? 0,
      snapshot,
      sourceDocId: sourceDocId ?? null,
    });

    return snapshot;
  }

  /** Merges a server row while preserving fresher unconfirmed local edits until the server advances. */
  merge(
    scope: string | null | undefined,
    serverRow: SyncedRootSnapshot
  ): SyncedRootSnapshot {
    if (!scope) return serverRow;

    const cached = this.getEntry(scope, serverRow.id);

    if (
      cached &&
      serverRow.revision <= cached.serverRevision &&
      (cached.dirty ||
        serverRow.revision < cached.serverRevision ||
        serverRow.lastWriteId === cached.snapshot.lastWriteId)
    ) {
      return cached.snapshot;
    }

    this.set(scope, serverRow);

    return serverRow;
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Picks fresher synced-root content that must replace a page's stale room root,
 * or returns `null` when the room already owns the latest state.
 */
export const resolveSyncedRootReconciliation = ({
  activeDocumentId,
  cached,
  documentLastWriteId,
  normalizeContent = identityValue,
  roomContent,
  serverRow,
}: Readonly<{
  activeDocumentId: string;
  cached: SyncedRootCacheEntry | undefined;
  documentLastWriteId: string | null | undefined;
  normalizeContent?: (value: Value) => Value;
  roomContent: Value | undefined;
  serverRow: SyncedRootSnapshot | null | undefined;
}>): SyncedRootReconciliation | null => {
  const writtenElsewhere = (row: SyncedRootSnapshot | null | undefined) =>
    Boolean(row?.lastWriteId && row.lastWriteId !== documentLastWriteId);
  const liveElsewhere =
    cached?.dirty &&
    cached.sourceDocId &&
    cached.sourceDocId !== activeDocumentId &&
    (!serverRow || serverRow.revision <= cached.serverRevision);
  const candidate = liveElsewhere
    ? cached.snapshot
    : writtenElsewhere(serverRow)
      ? serverRow
      : cached && !cached.dirty && writtenElsewhere(cached.snapshot)
        ? cached.snapshot
        : null;

  if (!candidate) return null;

  const content = normalizeContent(candidate.content);

  if (areSyncedRootValuesEqual(roomContent, content)) return null;

  return { content, snapshot: { ...candidate, content } };
};

/**
 * Hydrates persisted documents with cached or server synced roots, tracks save
 * baselines, and strips shared roots back out during document save preparation.
 */
export class SyncedRootSaveTracker {
  private baselineSynced = false;
  private readonly cache: SyncedRootCache;
  private readonly config: TransclusionNodeConfig | undefined;
  private readonly normalizeContent: (value: Value) => Value;
  private readonly rows = new Map<string, TrackedSyncedRoot>();
  private readonly scope: string | null;
  private readonly unavailable = new Set<string>();

  constructor({
    cache = new SyncedRootCache(),
    config,
    normalizeContent = identityValue,
    scope,
    serverRows = [],
    stored,
  }: SyncedRootSaveTrackerOptions) {
    this.cache = cache;
    this.config = config;
    this.normalizeContent = normalizeContent;
    this.scope = scope || null;

    const serverById = new Map<string, SyncedRootSnapshot>();

    for (const row of serverRows) {
      serverById.set(row.id, row);
    }

    for (const id of extractTransclusionIds(stored, config)) {
      const serverRow = serverById.get(id);
      const resolved = serverRow
        ? this.cache.merge(this.scope, serverRow)
        : this.cache.get(this.scope, id);

      if (resolved) {
        this.rows.set(id, {
          lastSavedContent: resolved.content,
          revision: resolved.revision,
        });
      } else {
        this.unavailable.add(id);
      }
    }
  }

  get unavailableIds(): ReadonlySet<string> {
    return this.unavailable;
  }

  isUnavailable = (id: string): boolean => this.unavailable.has(id);

  hydrate(persisted: PersistedDocument): PersistedDocument {
    if (this.rows.size === 0) return persisted;

    const contents = new Map<string, Value>();

    for (const [id, state] of this.rows) {
      contents.set(id, this.normalizeContent(state.lastSavedContent));
    }

    return injectTransclusionRoots(persisted, contents, this.config);
  }

  syncBaseline(roots: Readonly<Record<string, Value>> | undefined): void {
    if (this.baselineSynced) return;
    this.baselineSynced = true;

    if (!roots) return;

    for (const [id, state] of this.rows) {
      const rootValue = readRootValue(
        roots,
        toTransclusionRootKey(id, this.config)
      );

      if (rootValue !== undefined) {
        state.lastSavedContent = rootValue;
      }
    }
  }

  trackLoadedRow(snapshot: SyncedRootSnapshot, rootValue: Value): void {
    const normalizedRoot = this.normalizeContent(rootValue);

    this.unavailable.delete(snapshot.id);
    this.rows.set(snapshot.id, {
      lastSavedContent: normalizedRoot,
      revision: snapshot.revision,
    });

    const cached = this.cache.getEntry(this.scope, snapshot.id);

    // Keep an unconfirmed live edit dirty so its local keystroke counter never
    // poses as a server-confirmed revision.
    if (
      !cached ||
      (!cached.dirty && snapshot.revision >= cached.snapshot.revision)
    ) {
      this.cache.set(this.scope, {
        ...snapshot,
        content: normalizedRoot,
      });
    }
  }

  prepareSave(persisted: PersistedDocument): {
    persisted: PersistedDocument;
    syncedBlocks: SyncedRootWrite[];
  } {
    const { roots } = persisted.document;
    const syncedBlocks: SyncedRootWrite[] = [];

    if (roots) {
      for (const [key, rootValue] of Object.entries(roots)) {
        const id = parseTransclusionRootKey(key, this.config);

        if (!id || this.unavailable.has(id)) continue;

        const tracked = this.rows.get(id);

        if (!tracked) {
          syncedBlocks.push({
            baseRevision: 0,
            content: rootValue,
            id,
          });
        } else if (rootValue !== tracked.lastSavedContent) {
          syncedBlocks.push({
            baseRevision: tracked.revision,
            content: rootValue,
            id,
          });
        }
      }
    }

    return {
      persisted: stripTransclusionRoots(persisted, this.config),
      syncedBlocks,
    };
  }

  commitSaved(
    sentWrites: readonly SyncedRootWrite[],
    savedRevisions: Readonly<Record<string, number>> | undefined
  ): void {
    for (const write of sentWrites) {
      const nextRevision = savedRevisions?.[write.id] ?? write.baseRevision + 1;

      this.rows.set(write.id, {
        lastSavedContent: write.content,
        revision: nextRevision,
      });
      this.cache.set(this.scope, {
        content: write.content,
        id: write.id,
        revision: nextRevision,
      });
    }
  }

  snapshotsFor(persisted: PersistedDocument): SyncedRootSnapshot[] {
    const snapshots: SyncedRootSnapshot[] = [];

    for (const id of extractTransclusionIds(persisted, this.config)) {
      const tracked = this.rows.get(id);

      if (!tracked) continue;

      snapshots.push({
        content: tracked.lastSavedContent,
        id,
        revision: tracked.revision,
      });
    }

    return snapshots;
  }
}

const walkPortalNodes = (
  nodes: readonly unknown[],
  parentPath: readonly number[],
  portals: Map<string, MutablePortalSummary>,
  options: Readonly<{
    activeDocumentId?: string;
    config?: TransclusionNodeConfig;
    defaultTitle: string;
    elementType: string;
    matchingPaths?: { id: string; paths: number[][] };
  }>
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!ElementApi.isElement(node)) continue;
    const path = [...parentPath, i];

    if (node.type === options.elementType) {
      const parsed = readTransclusionPortal(
        node,
        options.activeDocumentId,
        options.config
      );

      if (parsed) {
        const info = portals.get(parsed.id) ?? { isSource: false };

        if (parsed.role === 'source') info.isSource = true;
        if (
          !info.origin &&
          parsed.originDocId &&
          parsed.originDocId !== options.activeDocumentId
        ) {
          info.origin = {
            documentId: parsed.originDocId,
            title: parsed.sourceTitle || options.defaultTitle,
          };
        }
        portals.set(parsed.id, info);
        if (options.matchingPaths && parsed.id === options.matchingPaths.id) {
          options.matchingPaths.paths.push(path);
        }
      }
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      walkPortalNodes(node.children, path, portals, options);
    }
  }
};

/**
 * Walks a document value once to collect transclusion portal roles/origins,
 * named transclusion roots, and optional matching portal paths for one ID.
 */
export const collectTransclusionPortals = (
  value: EditorDocumentValue,
  options?: Readonly<{
    activeDocumentId?: string;
    config?: TransclusionNodeConfig;
    defaultTitle?: string;
    matchId?: string;
  }>
): Readonly<{
  matchingPaths: number[][];
  portals: ReadonlyMap<string, TransclusionPortalSummary>;
  roots: ReadonlyMap<string, Value>;
}> => {
  const portals = new Map<string, MutablePortalSummary>();
  const roots = new Map<string, Value>();
  const matchingPaths: number[][] = [];

  walkPortalNodes(value.children, [], portals, {
    activeDocumentId: options?.activeDocumentId,
    config: options?.config,
    defaultTitle: options?.defaultTitle ?? 'Untitled',
    elementType:
      options?.config?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
    ...(options?.matchId !== undefined
      ? { matchingPaths: { id: options.matchId, paths: matchingPaths } }
      : {}),
  });

  for (const [rootKey, rootValue] of Object.entries(value.roots ?? {})) {
    const syncedId = parseTransclusionRootKey(rootKey, options?.config);

    if (syncedId) {
      roots.set(syncedId, rootValue);
    }
  }

  return { matchingPaths, portals, roots };
};

/**
 * Advances `tracked` to `roots` and reports synced roots whose content changed
 * or whose membership was added/removed.
 */
export const diffSyncedRootCommit = (
  tracked: Map<string, Value>,
  roots: ReadonlyMap<string, Value>
): SyncedRootCommitDiff => {
  const changed: Array<readonly [string, Value]> = [];
  let idsChanged = false;

  for (const [syncedId, content] of roots) {
    const previous = tracked.get(syncedId);

    tracked.set(syncedId, content);
    if (previous === undefined) {
      idsChanged = true;
    } else if (!areSyncedRootValuesEqual(previous, content)) {
      changed.push([syncedId, content]);
    }
  }

  for (const syncedId of [...tracked.keys()]) {
    if (!roots.has(syncedId)) {
      tracked.delete(syncedId);
      idsChanged = true;
    }
  }

  return { changed, idsChanged };
};

/**
 * Advances `tracked` on a commit and returns only local mutations to broadcast.
 * Collaboration commits carry room snapshots or peer edits and must not
 * overwrite fresher local cache entries.
 */
export const diffLocalSyncedRootCommit = (
  commit: Readonly<{ tags: readonly string[] }>,
  tracked: Map<string, Value>,
  roots: ReadonlyMap<string, Value>
): SyncedRootCommitDiff => {
  const diff = diffSyncedRootCommit(tracked, roots);

  return commit.tags.includes('collaboration')
    ? { ...diff, changed: [] }
    : diff;
};

/**
 * Applies a synced root from another tab or load-time reconciliation when this
 * editor hosts the root, is mutable, and holds different content.
 */
export const applyRemoteSyncedRoot = (
  editor: Editor,
  tracked: Map<string, Value>,
  syncedId: string,
  content: Value,
  options?: Readonly<{
    config?: TransclusionNodeConfig;
    skipHistory?: boolean;
  }>
): boolean => {
  const rootKey = toTransclusionRootKey(syncedId, options?.config);
  const current = readRootValue(editor.read.value().roots, rootKey);

  if (current === undefined || !isTransclusionEditorMutable(editor)) {
    return false;
  }
  if (areSyncedRootValuesEqual(current, content)) {
    tracked.set(syncedId, current);

    return false;
  }

  editor.update(
    options?.skipHistory
      ? {
          origin: 'workspace-transclusion',
          tags: ['history-skip', 'history-foreign-writer'],
        }
      : {},
    (tx) => {
      tx.roots.replace(rootKey, cloneJsonData(content));
    }
  );

  const updated = readRootValue(editor.read.value().roots, rootKey);

  if (updated !== undefined) tracked.set(syncedId, updated);

  return true;
};

/** Merges active document, portal origin, and peer-tab hosts for every hosted transclusion root. */
export const buildTransclusionHostEntries = ({
  activeDocumentId,
  activeTitle,
  activeValue,
  config,
  defaultTitle = 'Untitled',
  peerHosts,
  revision,
}: Readonly<{
  activeDocumentId: string;
  activeTitle: string;
  activeValue: EditorDocumentValue;
  config?: TransclusionNodeConfig;
  defaultTitle?: string;
  peerHosts: ReadonlyMap<string, WorkspaceTransclusionHostPeer>;
  revision: number;
}>): ReadonlyMap<string, WorkspaceTransclusionHostEntry> => {
  const { portals, roots } = collectTransclusionPortals(activeValue, {
    activeDocumentId,
    config,
    defaultTitle,
  });
  const entries = new Map<string, WorkspaceTransclusionHostEntry>();

  for (const [syncedId, content] of roots) {
    const portal = portals.get(syncedId);
    const peerList: WorkspaceTransclusionHostInfo[] = [];

    for (const peer of peerHosts.values()) {
      if (!peer.syncedIds.includes(syncedId)) continue;
      peerList.push({
        documentId: peer.documentId,
        title: peer.title || defaultTitle,
      });
    }

    const hosts = mergeTransclusionHosts<string>(peerList, {
      active: {
        documentId: activeDocumentId,
        isOriginal: portal?.isSource && !portal.origin,
        title: activeTitle || defaultTitle,
      },
      ...(portal?.origin ? { origin: portal.origin } : {}),
    });

    entries.set(syncedId, {
      content,
      hosts,
      revision,
      syncedId,
    });
  }

  return entries;
};

/**
 * Creates a reusable workspace transclusion host coordinator that manages
 * immediate single-tab SPA cache rehydration (Phase 1 synchronous cache apply +
 * Phase 2 non-blocking server check), local commit broadcasting, portal
 * attachment, and multi-tab peer host synchronization.
 */
export const createWorkspaceTransclusionHost = ({
  cache,
  config,
  coordinator = null,
  defaultTitle = 'Untitled',
  normalizeContent = identityValue,
  paragraphType = PLUGINS.paragraph,
  scope,
}: WorkspaceTransclusionHostOptions): WorkspaceTransclusionHostController => {
  const listeners = new Set<() => void>();
  let activeCoordinator: WorkspaceTransclusionPeerCoordinator | null = null;
  let detachCoordinator: (() => void) | null = null;
  let peerHosts = new Map<string, WorkspaceTransclusionHostPeer>();
  let prevRoots = new Map<string, Value>();
  let cacheReconciledIds = new Set<string>();
  let serverReconciledIds = new Set<string>();
  let applyingRemoteRoot = false;
  let destroyed = false;
  let revision = 1;
  let currentSnapshot: WorkspaceTransclusionHostSnapshot = Object.freeze({
    entries: new Map(),
    revision,
  });
  let activeBinding: {
    activeTitle: string;
    documentId: string;
    documentLastWriteId?: string | null;
    editor: Editor;
    normalizeContent?: (value: Value) => Value;
    onRootReconciled?: (snapshot: SyncedRootSnapshot, rootValue: Value) => void;
    readSyncedRoot?: (
      input: Readonly<{ hostDocumentId: string; id: string }>
    ) => Promise<WorkspaceTransclusionReadResult | null>;
    syncConnected: boolean;
  } | null = null;
  let unbindEditorCommit: (() => void) | null = null;

  const notify = () => {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
  };

  const rebuildEntries = () => {
    if (destroyed) return;
    if (!activeBinding) {
      if (currentSnapshot.entries.size === 0) return;
      revision += 1;
      currentSnapshot = Object.freeze({
        entries: new Map(),
        revision,
      });
      notify();
      return;
    }

    const activeValue = activeBinding.editor.read.value();
    const entries = buildTransclusionHostEntries({
      activeDocumentId: activeBinding.documentId,
      activeTitle: activeBinding.activeTitle.trim() || defaultTitle,
      activeValue,
      config,
      defaultTitle,
      peerHosts,
      revision: revision + 1,
    });

    if (entries.size === 0 && currentSnapshot.entries.size === 0) return;

    revision += 1;
    currentSnapshot = Object.freeze({ entries, revision });
    notify();
  };

  const broadcastSyncedRoot = (syncedId: string, content: Value) => {
    if (!activeBinding || !scope) return;

    cache.upsertLive(scope, syncedId, content, activeBinding.documentId);
    activeCoordinator?.publish<RootUpdatePayload>(ROOT_UPDATE_TOPIC, {
      content,
      sourceDocId: activeBinding.documentId,
      syncedId,
    });
  };

  const announceHosts = () => {
    if (destroyed || !activeCoordinator) return;
    if (!activeBinding || !scope) {
      activeCoordinator.setPeerState(null);
      return;
    }

    const { roots } = collectTransclusionPortals(
      activeBinding.editor.read.value(),
      { config, defaultTitle }
    );

    activeCoordinator.setPeerState<PeerHostState>({
      documentId: activeBinding.documentId,
      syncedIds: [...roots.keys()],
      title: activeBinding.activeTitle.trim() || defaultTitle,
    });
  };

  const applyRootValue = (
    editor: Editor,
    syncedId: string,
    content: Value
  ): boolean => {
    applyingRemoteRoot = true;
    try {
      return applyRemoteSyncedRoot(editor, prevRoots, syncedId, content, {
        config,
        skipHistory: true,
      });
    } finally {
      applyingRemoteRoot = false;
    }
  };

  const reconcile = () => {
    if (destroyed || !activeBinding || !activeBinding.syncConnected) return;

    const binding = activeBinding;
    const { documentId, editor } = binding;
    const resolveNormalize = () => binding.normalizeContent ?? normalizeContent;
    const roomRoots = collectTransclusionPortals(editor.read.value(), {
      config,
      defaultTitle,
    }).roots;

    if (roomRoots.size === 0) return;

    // Phase 1: synchronously apply any fresher single-tab SPA edit or cached
    // server row from another page before waiting on any network round-trip.
    if (isTransclusionEditorMutable(editor)) {
      let appliedPhase1 = false;

      for (const [syncedId, roomContent] of roomRoots) {
        if (cacheReconciledIds.has(syncedId)) continue;
        cacheReconciledIds.add(syncedId);

        const reconciled = resolveSyncedRootReconciliation({
          activeDocumentId: documentId,
          cached: cache.getEntry(scope, syncedId),
          documentLastWriteId: binding.documentLastWriteId,
          normalizeContent: resolveNormalize(),
          roomContent,
          serverRow: undefined,
        });

        if (!reconciled) continue;
        if (!applyRootValue(editor, syncedId, reconciled.content)) continue;

        const updatedRoot = readRootValue(
          editor.read.value().roots,
          toTransclusionRootKey(syncedId, config)
        );

        if (updatedRoot) {
          binding.onRootReconciled?.(reconciled.snapshot, updatedRoot);
        }
        appliedPhase1 = true;
      }

      if (appliedPhase1) rebuildEntries();
    }

    // Phase 2: fetch authoritative server rows in the background to pick up
    // edits written on other devices or browser sessions.
    const { readSyncedRoot } = binding;
    if (!readSyncedRoot || !scope) return;

    const pendingServerIds = [...roomRoots.keys()].filter(
      (id) => !serverReconciledIds.has(id)
    );

    if (pendingServerIds.length === 0) return;

    const expectedAfterPhase1 = new Map<string, Value | undefined>();
    const postPhase1Roots = editor.read.value().roots;

    for (const id of pendingServerIds) {
      serverReconciledIds.add(id);
      expectedAfterPhase1.set(
        id,
        readRootValue(postPhase1Roots, toTransclusionRootKey(id, config))
      );
    }

    void Promise.allSettled(
      pendingServerIds.map((id) =>
        readSyncedRoot({ hostDocumentId: documentId, id })
      )
    ).then((reads) => {
      if (destroyed || activeBinding?.editor !== editor) return;

      let appliedPhase2 = false;

      for (const [index, syncedId] of pendingServerIds.entries()) {
        const read = reads[index];
        const result = read?.status === 'fulfilled' ? read.value : null;
        const [serverRow] = deserializeSyncedRootSnapshots(
          result?.syncedBlock ? [result.syncedBlock] : []
        );

        if (serverRow) cache.merge(scope, serverRow);

        const rootKey = toTransclusionRootKey(syncedId, config);
        const currentContent = readRootValue(
          editor.read.value().roots,
          rootKey
        );

        // Preserve any local edit made while the server read was in flight.
        if (
          !areSyncedRootValuesEqual(
            expectedAfterPhase1.get(syncedId),
            currentContent
          )
        ) {
          continue;
        }

        const reconciled = resolveSyncedRootReconciliation({
          activeDocumentId: documentId,
          cached: cache.getEntry(scope, syncedId),
          documentLastWriteId: result
            ? result.hostLastWriteId
            : activeBinding.documentLastWriteId,
          normalizeContent: activeBinding.normalizeContent ?? normalizeContent,
          roomContent: currentContent,
          serverRow,
        });

        if (!reconciled) continue;
        if (!applyRootValue(editor, syncedId, reconciled.content)) continue;

        const updatedRoot = readRootValue(editor.read.value().roots, rootKey);

        if (updatedRoot) {
          activeBinding.onRootReconciled?.(reconciled.snapshot, updatedRoot);
        }
        appliedPhase2 = true;
      }

      if (appliedPhase2) rebuildEntries();
    });
  };

  const attachCoordinator = (
    nextCoordinator: WorkspaceTransclusionPeerCoordinator
  ): (() => void) => {
    detachCoordinator?.();
    detachCoordinator = null;

    if (destroyed) return () => {};

    activeCoordinator = nextCoordinator;

    const applyPeers = (
      peers: ReadonlyArray<
        Readonly<{ state: PeerHostState | null; tabId: string }>
      >
    ) => {
      if (destroyed || activeCoordinator !== nextCoordinator) return;
      const nextHosts = new Map<string, WorkspaceTransclusionHostPeer>();

      for (const peer of peers) {
        const { state } = peer;

        if (!state || typeof state !== 'object') continue;
        nextHosts.set(peer.tabId, {
          documentId: state.documentId,
          syncedIds: state.syncedIds,
          tabId: peer.tabId,
          title: state.title,
        });
      }
      peerHosts = nextHosts;
      rebuildEntries();
    };

    const unsubPeers =
      nextCoordinator.subscribePeers<PeerHostState>(applyPeers);

    applyPeers(nextCoordinator.peers<PeerHostState>());

    const unsubRootUpdate = nextCoordinator.subscribe<RootUpdatePayload>(
      ROOT_UPDATE_TOPIC,
      (message) => {
        if (destroyed || activeCoordinator !== nextCoordinator) return;
        const msg = message.payload;

        if (!msg) return;
        cache.upsertLive(scope, msg.syncedId, msg.content, msg.sourceDocId);

        if (!activeBinding) return;
        if (applyRootValue(activeBinding.editor, msg.syncedId, msg.content)) {
          rebuildEntries();
        }
      }
    );

    const unsubUnsyncAll = nextCoordinator.subscribe<UnsyncAllPayload>(
      UNSYNC_ALL_TOPIC,
      (message) => {
        if (
          destroyed ||
          activeCoordinator !== nextCoordinator ||
          !activeBinding
        ) {
          return;
        }
        const msg = message.payload;

        if (!msg) return;
        const currentEditor = activeBinding.editor;

        if (!isTransclusionEditorMutable(currentEditor)) return;

        const { matchingPaths } = collectTransclusionPortals(
          currentEditor.read.value(),
          { config, defaultTitle, matchId: msg.syncedId }
        );

        for (const path of matchingPaths.reverse()) {
          detachTransclusionPortal(currentEditor, path, {
            config,
            paragraphType,
            skipHistory: true,
          });
        }
        rebuildEntries();
      }
    );

    announceHosts();

    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true;
      unsubPeers();
      unsubRootUpdate();
      unsubUnsyncAll();
      if (activeCoordinator === nextCoordinator) {
        activeCoordinator = null;
        detachCoordinator = null;
        peerHosts = new Map();
        rebuildEntries();
      }
      void nextCoordinator.close();
    };

    detachCoordinator = detach;

    return detach;
  };

  if (coordinator) {
    attachCoordinator(coordinator);
  }

  const bindEditor = (binding: WorkspaceTransclusionEditorBinding) => {
    unbindEditorCommit?.();
    unbindEditorCommit = null;

    if (destroyed) return () => {};

    activeBinding = { ...binding };
    cacheReconciledIds = new Set();
    serverReconciledIds = new Set();

    const initialRoots = collectTransclusionPortals(
      binding.editor.read.value(),
      { config, defaultTitle }
    ).roots;

    prevRoots = new Map(initialRoots);

    const unsubscribeCommit = binding.editor.subscribeCommit((commit) => {
      if (destroyed || activeBinding?.editor !== binding.editor) return;

      const currentRoots = collectTransclusionPortals(
        binding.editor.read.value(),
        { config, defaultTitle }
      ).roots;
      const isCollab = commit.tags.includes('collaboration');
      const { changed, idsChanged } = diffLocalSyncedRootCommit(
        commit,
        prevRoots,
        currentRoots
      );

      if (!applyingRemoteRoot) {
        for (const [syncedId, content] of changed) {
          broadcastSyncedRoot(syncedId, content);
        }
      }
      if (idsChanged) {
        announceHosts();
        rebuildEntries();
      }
      // A collaboration snapshot arriving after connection can overwrite or
      // introduce a synced root with stale room content; re-run cache check.
      if (isCollab && activeBinding.syncConnected && currentRoots.size > 0) {
        for (const syncedId of currentRoots.keys()) {
          cacheReconciledIds.delete(syncedId);
        }
        reconcile();
      }
    });

    unbindEditorCommit = unsubscribeCommit;
    announceHosts();
    rebuildEntries();
    if (activeBinding.syncConnected) {
      reconcile();
    }

    return () => {
      if (unbindEditorCommit === unsubscribeCommit) {
        unbindEditorCommit();
        unbindEditorCommit = null;
      }
      if (activeBinding?.editor === binding.editor) {
        activeBinding = null;
        prevRoots = new Map();
        cacheReconciledIds = new Set();
        serverReconciledIds = new Set();
        activeCoordinator?.setPeerState(null);
      }
    };
  };

  const updateContext = (patch: WorkspaceTransclusionContextPatch) => {
    if (destroyed || !activeBinding) return;

    const prevTitle = activeBinding.activeTitle.trim() || defaultTitle;
    const wasConnected = activeBinding.syncConnected;

    activeBinding = { ...activeBinding, ...patch };

    const nextTitle = activeBinding.activeTitle.trim() || defaultTitle;

    if (prevTitle !== nextTitle) {
      announceHosts();
      rebuildEntries();
    }
    if (
      activeBinding.syncConnected &&
      (!wasConnected || patch.readSyncedRoot !== undefined)
    ) {
      reconcile();
    }
  };

  const registerPortalAttached = (syncedId: string, content: Value) => {
    if (destroyed) return;
    prevRoots.set(syncedId, content);
    cacheReconciledIds.add(syncedId);
    serverReconciledIds.add(syncedId);
    announceHosts();
    rebuildEntries();
  };

  const publishRoot = (syncedId: string, content: Value) => {
    if (destroyed || !activeBinding) return;
    const currentRoot = readRootValue(
      activeBinding.editor.read.value().roots,
      toTransclusionRootKey(syncedId, config)
    );

    prevRoots.set(syncedId, currentRoot ?? content);
    broadcastSyncedRoot(syncedId, content);
    rebuildEntries();
  };

  const unsyncAll = (syncedId: string) => {
    if (destroyed) return;
    if (scope) {
      activeCoordinator?.publish<UnsyncAllPayload>(UNSYNC_ALL_TOPIC, {
        syncedId,
      });
    }
    rebuildEntries();
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    unbindEditorCommit?.();
    unbindEditorCommit = null;
    activeBinding = null;
    detachCoordinator?.();
    detachCoordinator = null;
    peerHosts = new Map();
    prevRoots = new Map();
    cacheReconciledIds = new Set();
    serverReconciledIds = new Set();
    listeners.clear();
  };

  return {
    announceHosts,
    attachCoordinator,
    bindEditor,
    destroy,
    publishRoot,
    rebuildEntries,
    reconcile,
    registerPortalAttached,
    snapshot: () => currentSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unsyncAll,
    updateContext,
  };
};

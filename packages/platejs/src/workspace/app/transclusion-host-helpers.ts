import { type Editor, type ElementNode, valueOf } from '../../core';
import {
  DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  mergeTransclusionHosts,
  parseTransclusionRootKey,
  readTransclusionPortal,
  type TransclusionNodeConfig,
  type WorkspaceTransclusionHost,
} from '../transclusion';
import {
  sameValue,
  type WorkspaceValue as Value,
} from '../value-utils.internal';
import { isRecord } from '../values';
import type {
  SyncedRootCache,
  SyncedRootCacheEntry,
  SyncedRootReconciliation,
  SyncedRootSnapshot,
} from './synced-root-cache';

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

export type TransclusionPeerRecord = {
  documentId: string;
  syncedIds: readonly string[];
  title: string;
};

export const isNodeValue = (v: unknown): v is Value =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((n) => isRecord(n) && Array.isArray(n.children));

export const isValidTransclusionId = (
  id: unknown,
  cfg?: TransclusionNodeConfig
): id is string =>
  typeof id === 'string' &&
  id.length > 0 &&
  parseTransclusionRootKey(
    `${cfg?.rootPrefix ?? DEFAULT_TRANSCLUSION_ROOT_PREFIX}${id}`,
    cfg
  ) === id;

export const readTransclusionRoots = (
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

export const findTransclusionPortals = (
  ed: Editor,
  cfg: TransclusionNodeConfig | undefined,
  named: boolean
) => {
  const type = cfg?.elementType ?? DEFAULT_TRANSCLUSION_ELEMENT_TYPE;
  const out: Array<{
    node: ElementNode;
    path: readonly number[];
    root?: string;
  }> = [];
  const walk = (
    nodes: readonly unknown[],
    base: readonly number[],
    root?: string
  ) =>
    nodes.forEach((n, i) => {
      if (!isRecord(n)) return;
      const path = [...base, i];
      if (n.type === type) out.push({ node: n as ElementNode, path, root });
      else if (Array.isArray(n.children)) walk(n.children, path, root);
    });
  const val = valueOf(ed);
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

export const resolveRootReconciliation = ({
  activeDocumentId,
  cached,
  customResolver,
  normalizeContent,
  room,
  serverRow,
}: Readonly<{
  activeDocumentId: string;
  cached: SyncedRootCacheEntry | undefined;
  customResolver?: (
    input: SyncedRootReconciliationInput
  ) => SyncedRootReconciliation | null;
  normalizeContent?: (content: Value) => Value;
  room: Value | undefined;
  serverRow: SyncedRootSnapshot | undefined;
}>): SyncedRootReconciliation | null => {
  if (customResolver) {
    return customResolver({
      activeDocumentId,
      cached,
      roomContent: room,
      serverRow,
    });
  }

  const win = cached?.dirty
    ? serverRow && serverRow.revision > cached.serverRevision
      ? serverRow
      : cached.snapshot
    : cached && (!serverRow || cached.serverRevision > serverRow.revision)
      ? cached.snapshot
      : serverRow;
  const ext = Boolean(
    cached?.dirty ||
    serverRow ||
    (cached?.sourceDocId && cached.sourceDocId !== activeDocumentId)
  );
  if (!win || (!ext && room)) return null;

  const content = normalizeContent
    ? normalizeContent(win.content)
    : win.content;
  if (room && sameValue(room, content)) return null;
  return { content, snapshot: win };
};

export const parseTransclusionPeers = (
  list: ReadonlyArray<{ state: unknown; tabId: string }>,
  peers: Map<string, TransclusionPeerRecord>
) => {
  peers.clear();
  for (const p of list) {
    if (!isRecord(p.state)) continue;
    const { documentId, syncedIds, title } = p.state;
    if (
      typeof documentId === 'string' &&
      typeof title === 'string' &&
      Array.isArray(syncedIds)
    ) {
      peers.set(p.tabId, {
        documentId,
        syncedIds: syncedIds.filter((s): s is string => typeof s === 'string'),
        title,
      });
    }
  }
};

export const buildHostEntries = ({
  activeTitle,
  cache,
  config,
  documentId,
  editor,
  peers,
  scope,
  tracked,
}: Readonly<{
  activeTitle: string;
  cache: SyncedRootCache;
  config?: TransclusionNodeConfig;
  documentId: string;
  editor: Editor;
  peers: ReadonlyMap<string, TransclusionPeerRecord>;
  scope: string | null | undefined;
  tracked: ReadonlyMap<string, Value>;
}>): Map<string, WorkspaceTransclusionHostEntry> => {
  const next = new Map<string, WorkspaceTransclusionHostEntry>();
  if (tracked.size === 0) return next;

  const origins = new Map<string, { id?: string; title?: string }>();
  for (const { node } of findTransclusionPortals(editor, config, false)) {
    const p = readTransclusionPortal(node, documentId, config);
    if (p && !origins.has(p.id)) {
      origins.set(p.id, { id: p.originDocId, title: p.sourceTitle });
    }
  }

  const self = { documentId, title: activeTitle };
  for (const [id, content] of tracked) {
    const o = origins.get(id);
    const list = [...peers.values()]
      .filter((p) => p.syncedIds.includes(id))
      .map((p) => ({ documentId: p.documentId, title: p.title }));
    const orig =
      o?.id && o.id !== documentId
        ? { origin: { documentId: o.id, title: o.title } }
        : {};
    const hosts = mergeTransclusionHosts<string>(list, {
      active: self,
      ...orig,
    });
    next.set(id, {
      content,
      hosts,
      revision: (scope ? cache.get(scope, id)?.revision : 0) ?? 0,
      syncedId: id,
    });
  }

  return next;
};

export const sameHostEntries = (
  prev: ReadonlyMap<string, WorkspaceTransclusionHostEntry>,
  next: ReadonlyMap<string, WorkspaceTransclusionHostEntry>
): boolean =>
  next.size === prev.size &&
  [...next].every(([id, n]) => {
    const p = prev.get(id);
    return (
      p !== undefined &&
      p.content === n.content &&
      p.revision === n.revision &&
      sameValue(p.hosts, n.hosts)
    );
  });

import {
  type DocumentChange,
  rebaseDocumentChange,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { isInternalRecordSet } from '../core/change/v4/types';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  setEditorRuntime,
} from '../core/editor-runtime';
import { AUTHORED_INTERNAL_RECORD_SETS } from '../core/record-policy';
import { recordOpsBetween, type RecordStore } from '../core/record-store';
import type { EditorBranch } from '../interfaces/branch';
import type {
  Editor,
  EditorDocumentValue,
  PersistedDocument,
} from '../interfaces/editor';
import type { EditorIndex } from '../interfaces/index-engine';
import type { EditorLens } from '../interfaces/lens';
import { SYNC_REBASE } from '../sync/wire/protocol';
import type { createDocumentSkeletonView } from './skeleton-view';
import type {
  DocHandle,
  DocHandleSnapshot,
  DocHandleStatus,
  DocId,
  DocSummary,
  DocSummaryInput,
  DocUrl,
  ShapeCursor,
  ShapeSpec,
  ShapeSubscriptionStatus,
  StagedDoc,
  WorkspaceCommit,
  WorkspaceLinkRef,
  WorkspaceRecordDelta,
  WorkspaceShapeSnapshot,
  WorkspaceShapeSubscription,
  WorkspaceSubmitCreateEntry,
  WorkspaceSubmitReceipt,
} from './types';

export type InternalSkeletonView = ReturnType<
  typeof createDocumentSkeletonView
>;

export type PreparedWorkspaceDispatch = Readonly<{
  commit: WorkspaceCommit;
  indexListeners: ReadonlyArray<() => void>;
  updatedShapeSubs: readonly InternalShapeSub[];
}>;

export const DEFAULT_MAX_OPEN_DOCS = 64;
export const UNCHANGED_RECORD_DELTA: WorkspaceRecordDelta = Object.freeze({
  kind: 'unchanged',
});
export const REPLACE_RECORD_DELTA: WorkspaceRecordDelta = Object.freeze({
  kind: 'replace',
});

export const extractPublicRecordDelta = (
  before: RecordStore,
  after: RecordStore
): WorkspaceRecordDelta => {
  if (before === after) return UNCHANGED_RECORD_DELTA;
  const ops = recordOpsBetween(before, after);

  if (ops.size === 0) return UNCHANGED_RECORD_DELTA;

  let out: Record<string, Readonly<Record<string, string | null>>> | null =
    null;

  for (const [setName, writes] of ops) {
    if (
      isInternalRecordSet(setName) ||
      AUTHORED_INTERNAL_RECORD_SETS.has(setName)
    ) {
      continue;
    }

    const setWrites: Record<string, string | null> = Object.create(null);
    let count = 0;

    for (const [id, text] of writes) {
      setWrites[id] = text;
      count += 1;
    }

    if (count > 0) {
      out ??= Object.create(null);
      if (out !== null) {
        out[setName] = Object.freeze(setWrites);
      }
    }
  }

  return out === null
    ? UNCHANGED_RECORD_DELTA
    : Object.freeze({ kind: 'ops', ops: Object.freeze(out) });
};
export const DEFAULT_RESOLVE_MAX_DOCS = 32;
export const CREATE_WORKSPACE_ALLOWED_KEYS = new Set([
  'coordinator',
  'createEditor',
  'createId',
  'maxOpenDocs',
  'projection',
  'transport',
]);
export const OPEN_WORKSPACE_ALLOWED_KEYS = new Set([
  'coordinator',
  'createEditor',
  'createId',
  'maxOpenDocs',
  'namespace',
  'projection',
  'storage',
  'transport',
]);
export const CREATE_DOC_ALLOWED_KEYS = new Set([
  'id',
  'initialValue',
  'summary',
]);
export const OPEN_DOC_ALLOWED_KEYS = new Set(['lens', 'resolve', 'signal']);
export const OPEN_SKELETON_ALLOWED_KEYS = new Set([
  'defaultBlockHeight',
  'layoutKey',
  'limit',
  'localSource',
  'maxCachedBlocks',
  'signal',
  'start',
]);
export const SHAPE_SPEC_ALLOWED_KEYS = new Set(['where']);
export const MERGE_ALLOWED_KEYS = new Set([
  'author',
  'dryRun',
  'origin',
  'resolutions',
  'strategy',
  'txid',
  'validate',
]);
export const REBASE_ALLOWED_KEYS = new Set([
  'dryRun',
  'resolutions',
  'strategy',
]);
const BLOCKED_STAGED_DOC_KEYS = new Set<PropertyKey>([
  'checkpoint',
  'destroy',
  'merge',
  'rebase',
  'restore',
]);

export const rebasePendingDocChanges = (
  remoteChange: DocumentChange,
  baseDoc: EditorDocumentValue,
  pendingRefs: ReadonlyArray<{ change?: DocumentChange }>
): Readonly<{
  curRemote: DocumentChange;
  nextChanges: readonly DocumentChange[];
}> | null => {
  let curRemote = remoteChange;
  let docBase = baseDoc as unknown as JsonEditorValue;
  const nextChanges: DocumentChange[] = [];

  try {
    for (const ref of pendingRefs) {
      if (!ref.change) return null;
      const rebased = rebaseDocumentChange(
        curRemote,
        ref.change,
        docBase,
        SYNC_REBASE
      );

      if (rebased.kind !== 'pair') return null;
      docBase = ref.change.apply(docBase);
      nextChanges.push(rebased.b);
      curRemote = rebased.a;
    }

    return { curRemote, nextChanges };
  } catch {
    return null;
  }
};

export const toAbortError = (signal: AbortSignal, fallback: string): Error =>
  signal.reason instanceof Error ? signal.reason : new Error(fallback);

export const createConfinedStagedDoc = <TEditor extends EditorRuntimeCarrier>(
  branch: EditorBranch<TEditor>
): StagedDoc<TEditor> => {
  const proxy = new Proxy(branch, {
    get(target, prop) {
      if (BLOCKED_STAGED_DOC_KEYS.has(prop)) return undefined;

      return Reflect.get(target, prop, target);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (BLOCKED_STAGED_DOC_KEYS.has(prop)) return undefined;

      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      if (BLOCKED_STAGED_DOC_KEYS.has(prop)) return false;

      return Reflect.has(target, prop);
    },
    ownKeys(target) {
      return Reflect.ownKeys(target).filter(
        (key) => !BLOCKED_STAGED_DOC_KEYS.has(key)
      );
    },
  });

  const rawBranch = branch as unknown as Editor;

  setEditorRuntime(
    proxy as unknown as Editor,
    getEditorRuntime(rawBranch),
    getEditorRuntimeOwner(rawBranch),
    getEditorRuntimeRoot(rawBranch)
  );

  return proxy;
};

export type InternalHandle<TEditor extends EditorRuntimeCarrier> = {
  appliedLenses?: WeakSet<EditorLens>;
  baseSummaryMeta?: DocSummaryInput;
  confirmedDoc?: EditorDocumentValue;
  dirty: boolean;
  editor: TEditor | null;
  evictedDocument?: PersistedDocument;
  generation: number;
  grantGeneration: number;
  handle: DocHandle<TEditor>;
  incarnation: number;
  lastAuthoritativeDoc?: EditorDocumentValue;
  transportBlocked?: boolean;
  id: DocId;
  lens?: EditorLens;
  listeners: Set<() => void>;
  pendingWaiters: Array<
    Readonly<{
      reject: (error: Error) => void;
      resolve: (handle: DocHandle<TEditor>) => void;
    }>
  >;
  retainCount: number;
  serverVersion: number;
  skipNextCommitCount: number;
  snapshot: DocHandleSnapshot<TEditor>;
  status: DocHandleStatus;
  stopEditorSub: (() => void) | null;
  summary: DocSummary | null;
  summaryIndex: EditorIndex<DocSummaryInput> | null;
  url: DocUrl;
};

export type InternalShapeSub = {
  closed: boolean;
  cursor: ShapeCursor | null;
  id: string;
  listeners: Set<() => void>;
  liveWaiters: Array<
    Readonly<{ reject: (error: Error) => void; resolve: () => void }>
  >;
  matchedSummaries: Map<DocId, DocSummary>;
  snapshot: WorkspaceShapeSnapshot;
  spec: ShapeSpec;
  status: ShapeSubscriptionStatus;
  subscription: WorkspaceShapeSubscription;
};

export type QueuedSubmit = {
  creates: readonly WorkspaceSubmitCreateEntry[];
  deleteWasReady: ReadonlyMap<DocId, boolean>;
  deletes: readonly DocId[];
  docs: Array<{ change: DocumentChange; docId: DocId }>;
  grantGeneration: number;
  onRefused?: (
    receipt: Extract<WorkspaceSubmitReceipt, { status: 'refused' }>
  ) => void;
  txid: string;
};

export const makeInitialSnapshot = <TEditor extends EditorRuntimeCarrier>(
  status: DocHandleStatus,
  summary: DocSummary | null,
  editor: TEditor | null
): DocHandleSnapshot<TEditor> => {
  if (status === 'ready' && editor !== null && summary !== null) {
    return Object.freeze({ editor, status: 'ready', summary });
  }
  if (status === 'opening') {
    return Object.freeze({ editor: null, status: 'opening', summary });
  }
  if (status === 'unavailable') {
    return Object.freeze({
      editor: null,
      status: 'unavailable',
      summary: null,
    });
  }

  return Object.freeze({ editor: null, status: 'idle', summary });
};

export const makeShapeSnapshot = (
  status: ShapeSubscriptionStatus,
  cursor: ShapeCursor | null,
  matchedSummaries: ReadonlyMap<DocId, DocSummary>
): WorkspaceShapeSnapshot => {
  const docs = [...matchedSummaries.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  );

  return Object.freeze({
    cursor,
    docs: Object.freeze(docs),
    status,
  });
};

const linkIdentityKey = (link: WorkspaceLinkRef): string =>
  link.resolved
    ? `r|${link.targetId}|${link.kind}|${link.root ?? ''}|${link.blockId ?? ''}|${link.sourceBlockId ?? ''}`
    : `u|${link.unresolvedTarget}|${link.kind}|${link.root ?? ''}|${link.blockId ?? ''}|${link.sourceBlockId ?? ''}|${link.label ?? ''}`;

const mergeSummaryLinks = (
  projectedLinks: readonly WorkspaceLinkRef[] | undefined,
  baseLinks: readonly WorkspaceLinkRef[] | undefined
): readonly WorkspaceLinkRef[] | undefined => {
  if (!baseLinks || baseLinks.length === 0) return projectedLinks;
  if (!projectedLinks || projectedLinks.length === 0) return baseLinks;

  const seen = new Set<string>();
  const merged: WorkspaceLinkRef[] = [];

  for (const link of baseLinks) {
    const key = linkIdentityKey(link);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(link);
    }
  }
  for (const link of projectedLinks) {
    const key = linkIdentityKey(link);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(link);
    }
  }

  return merged;
};

export const mergeSummaryMeta = (
  projected: DocSummaryInput,
  baseMeta?: DocSummaryInput
): DocSummaryInput => {
  if (!baseMeta) return projected;

  return {
    aliases:
      projected.aliases !== undefined ? projected.aliases : baseMeta.aliases,
    collection: projected.collection ?? baseMeta.collection,
    links: mergeSummaryLinks(projected.links, baseMeta.links),
    properties:
      projected.properties !== undefined
        ? { ...baseMeta.properties, ...projected.properties }
        : baseMeta.properties,
    tags: projected.tags !== undefined ? projected.tags : baseMeta.tags,
    title: projected.title !== undefined ? projected.title : baseMeta.title,
  };
};

/**
 * Creates a neutral, pure-TypeScript multi-document `Workspace` managing lazy
 * `DocHandle` lifecycles, bounded LRU editor eviction, early-cutoff `#2`
 * summary projections, incremental backlink graphs, reactive cross-document
 * indexes, Electric-style Shape partial sync, and atomic multi-document branches.
 */

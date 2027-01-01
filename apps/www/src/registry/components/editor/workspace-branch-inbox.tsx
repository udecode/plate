'use client';

import { cn } from 'cn';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  ClipboardCopy,
  Columns2,
  FileText,
  GitBranch,
  Layers,
  Lock,
  MessageSquareText,
  Pencil,
  Redo2,
  RefreshCw,
  Search,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import { type DocumentJSON, type Plugin, valueOf } from 'platejs';
import type { HistoryCoordinator } from 'platejs/history';
import {
  type DocId,
  type DocSummary,
  type DocSummaryInput,
  extractPlateDocProjection,
} from 'platejs/labs/workspace';
import {
  applyFileDisposition,
  type BranchDocChangeKind,
  type BranchFileDisposition,
  type BranchFolderNode,
  type BranchInboxFileEntry,
  type BranchReviewComment,
  type BranchWriteSetPolicy,
  buildBranchFolderTree,
  decideAllBranchFiles,
  evaluateBranchWriteSet,
  formatBranchReviewFeedback,
  inspectLockedBlockIntegrity,
  planWorkspaceRefactor,
  reconcileBranchFilePins,
  triageBranchComments,
  type WorkspaceRefactorDocInput,
  type WorkspaceRefactorPlan,
  type WorkspaceRefactorQuery,
  type WorkspaceRefactorSkipReason,
} from 'platejs/labs/workspace/branch-inbox';
import {
  EditorRoot,
  PlateView,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import * as React from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import { DocumentDiff } from '@/registry/components/editor/diff';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  type BranchExcerpt,
  type BranchExcerptEditRefusal,
  type BranchInboxDocSnapshot,
  type BranchInboxMultiBuffer,
  createBranchInboxMultiBuffer,
  diffBranchBlocks,
  digestBranchDocument,
  isPrivateDoc,
} from '@/registry/components/editor/workspace-branch-excerpts';
import {
  type DocumentBranch,
  type DocumentBranchChange,
  type DocumentBranchRebaseChoice,
  replaceDocument,
} from '@/registry/lib/document-branch';
import type { OpenDocuments } from '@/registry/lib/open-documents';

export type SelectiveBranchMergeResult =
  | Readonly<{ mergedDocIds: readonly string[]; status: 'merged' }>
  | Readonly<{ message: string; status: 'blocked' }>
  | Readonly<{
      conflictDocIds: readonly string[];
      message: string;
      status: 'rebase-required';
    }>
  | Readonly<{ status: 'empty' }>;

export type RebaseApprovedResult =
  | Readonly<{ rebasedDocIds: readonly string[]; status: 'rebased' }>
  | Readonly<{ message: string; status: 'blocked' }>
  | Readonly<{
      conflictDocIds: readonly string[];
      message: string;
      status: 'rebase-required';
    }>;

export type BranchInboxViewMode = 'diff' | 'multibuffer';

export type BranchInboxDecisionDisposition =
  | 'approved'
  | 'merged'
  | 'pending'
  | 'rejected';

export type BranchInboxDecisionDrift = 'branch-head' | 'live-base' | null;

export interface BranchInboxDecisionEvidenceContext {
  readonly comments: readonly BranchReviewComment[];
  readonly decision: BranchInboxDecision;
  readonly disposition: BranchInboxDecisionDisposition;
  readonly drift: BranchInboxDecisionDrift;
  readonly editOpen: boolean;
  readonly onCloseEdit: () => void;
  readonly onUpdateDoc: (
    docId: string,
    next: DocumentJSON,
    options?: Readonly<{ notice?: string; rePin?: boolean }>
  ) => void;
  readonly snapshotsById: ReadonlyMap<string, BranchInboxDocSnapshot>;
  readonly statusesById: ReadonlyMap<string, BranchInboxDecisionDisposition>;
  /** Prerequisites from `dependsOn` that are neither approved nor merged yet. */
  readonly waitingOn: readonly BranchInboxDecision[];
}

export interface BranchInboxDecision {
  readonly agent: string;
  /** Decision ids that must be approved or merged before this one can be. */
  readonly dependsOn?: readonly string[];
  readonly docIds: readonly string[];
  readonly editable?: boolean;
  readonly evidenceIcon?: React.ReactNode;
  readonly evidenceLabel: string;
  readonly human: string;
  readonly id: string;
  readonly rank: number;
  readonly rankingReason: string;
  readonly renderEvidence: (
    context: BranchInboxDecisionEvidenceContext
  ) => React.ReactNode;
  /** Title for the compact switcher on small screens. Defaults to `title`. */
  readonly shortTitle?: string;
  readonly title: string;
}

export interface WorkspaceBranchInboxProps {
  branchId: string;
  /** Trailing toolbar content, such as a start-over button. */
  actions?: React.ReactNode;
  branchTitle?: string;
  className?: string;
  currentUserId?: string;
  /** Ranked agent decisions. Adds a Decisions mode beside the branch files. */
  decisions?: readonly BranchInboxDecision[];
  defaultComments?: readonly BranchReviewComment[];
  defaultPanel?: InboxPanel | null;
  defaultRefactorQuery?: Partial<WorkspaceRefactorQuery>;
  /** Initial main-pane mode (`'multibuffer'` live excerpts by default). */
  defaultView?: BranchInboxViewMode;
  /** Plugins installed on the composite MultiBuffer editor and `<DocumentDiff>`. */
  plugins?: readonly Plugin[];
  policy?: BranchWriteSetPolicy;
  /** Docs the find/replace panel scans. Defaults to every branch head. */
  refactorDocs?: readonly WorkspaceRefactorDocInput[];
  snapshots: readonly BranchInboxDocSnapshot[];
  /** Called whenever the selected decision changes. */
  onActiveDecisionChange?: (decisionId: string) => void;
  onCommentsChange?: (comments: readonly BranchReviewComment[]) => void;
  /** Called with updated branch heads after MultiBuffer edits, workspace undo/redo, or staged refactors. */
  onEditDocs?: (updates: Readonly<Record<string, DocumentJSON>>) => void;
  onMerge?: (
    files: readonly BranchInboxFileEntry[]
  ) => Promise<SelectiveBranchMergeResult> | SelectiveBranchMergeResult;
  onRebase?: (
    files: readonly BranchInboxFileEntry[]
  ) => Promise<RebaseApprovedResult> | RebaseApprovedResult;
  /** Called when a decision with live-base drift clicks Refresh diff to rebase onto live. */
  onRefreshDecision?: (
    decision: BranchInboxDecision
  ) => Promise<RebaseApprovedResult> | RebaseApprovedResult | void;
  onStageRefactor?: (plan: WorkspaceRefactorPlan) => void;
  /** Optional host action beside the decision revision badge (e.g. simulating a live edit). */
  onTriggerDecisionDrift?: (decisionId: string) => void;
}

type InboxMode = 'decisions' | 'files';
type InboxPanel = 'comments' | 'refactor';
type InboxFilter = 'all' | 'blocked' | 'comments' | 'pending';
type InboxNotice = Readonly<{
  message: string;
  rebase?: boolean;
  tone: 'error' | 'success';
}>;

interface ExcerptHeaderSnapshot {
  readonly canApprove: boolean;
  readonly file: BranchInboxFileEntry;
  readonly hasRequestChange: boolean;
  readonly isSelected: boolean;
  readonly totalBlocks: number;
  readonly waitingOnLabel: string | null;
}

const DEFERRED_DISPOSAL_TIMERS = new WeakMap<
  object,
  ReturnType<typeof setTimeout>
>();

const destroyDisposable = (target: { readonly destroy: () => void }) =>
  target.destroy();

const disposeMultiBufferSession = (target: BranchInboxMultiBuffer) =>
  target.dispose();

function useDeferredDispose<T extends object>(
  target: T,
  dispose: (target: T) => void
) {
  React.useEffect(() => {
    const pendingTimer = DEFERRED_DISPOSAL_TIMERS.get(target);
    if (pendingTimer !== undefined) {
      clearTimeout(pendingTimer);
      DEFERRED_DISPOSAL_TIMERS.delete(target);
    }
    return () => {
      DEFERRED_DISPOSAL_TIMERS.set(
        target,
        setTimeout(() => {
          DEFERRED_DISPOSAL_TIMERS.delete(target);
          dispose(target);
        }, 0)
      );
    };
  }, [dispose, target]);
}
const EMPTY_DOC: DocumentJSON = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};
const EMPTY_POLICY: BranchWriteSetPolicy = {};
const EMPTY_COMMENTS: readonly BranchReviewComment[] = [];
const FILTERS: ReadonlyArray<readonly [InboxFilter, string]> = [
  ['all', 'All'],
  ['pending', 'Pending'],
  ['blocked', 'Blocked'],
  ['comments', 'Comments'],
];
const KIND_LETTER: Record<BranchDocChangeKind, string> = {
  created: 'A',
  deleted: 'D',
  modified: 'M',
};
const SKIP_LABEL: Record<WorkspaceRefactorSkipReason, string> = {
  'cloud-safe-private': 'Private',
  'locked-block': 'Locked clause',
  'locked-doc': 'Locked doc',
  'read-only': 'Read-only',
};

/**
 * Reads every staged create, delete and modification of `branch` into inbox
 * snapshots. Documents whose branch head already landed in the live documents
 * drop out, so the inbox only lists work that still needs a decision.
 */
export function readBranchInboxSnapshots({
  branch,
  createdSummaries = {},
  documents,
}: Readonly<{
  branch: DocumentBranch;
  /** Path and title to show for created documents. It cannot lift a restriction. */
  createdSummaries?: Readonly<Record<string, DocSummaryInput>>;
  documents: OpenDocuments;
}>): readonly BranchInboxDocSnapshot[] {
  const diff = branch.diff();
  const snapshots: BranchInboxDocSnapshot[] = [];
  const liveSummaries = new Map<string, DocSummary>(
    documents.list().map((entry) => [entry.id, entry])
  );
  /** The first summary that has a path or title wins. A document is private or locked when any of them says so. */
  const describe = (
    docId: DocId,
    after: DocumentJSON | null,
    ...summaries: ReadonlyArray<DocSummaryInput | undefined>
  ) => {
    const all = after
      ? [...summaries, extractPlateDocProjection(after)]
      : summaries;
    const valuesOf = (key: string) =>
      all.map((summary) => summary?.properties?.[key]);
    return {
      cloudSafePrivate: valuesOf('cloudSafePrivate').includes(true),
      docId,
      locked: valuesOf('locked').includes(true),
      path:
        valuesOf('path').find((path) => typeof path === 'string') ??
        `${docId}.md`,
      title: all.find((summary) => summary?.title)?.title ?? docId,
    };
  };

  for (const [docId, { head, summary }] of diff.created) {
    snapshots.push({
      ...describe(docId, head, createdSummaries[docId], summary),
      after: head,
      baseRevision: 'new',
      before: null,
      changeKind: 'created',
      headDigest: digestBranchDocument(head),
      liveRevision: 'none',
      parentChanged: false,
    });
  }
  const pinOf = ({
    base,
    live,
    parentChanged,
  }: Omit<DocumentBranchChange, 'head'>) => {
    const baseDigest = digestBranchDocument(base);
    const liveRevision = digestBranchDocument(live);
    return {
      baseRevision: parentChanged
        ? `${baseDigest}:${liveRevision}`
        : baseDigest,
      before: base,
      liveRevision,
      parentChanged,
    };
  };
  for (const [docId, change] of diff.deleted) {
    snapshots.push({
      ...describe(docId, null, liveSummaries.get(docId)),
      ...pinOf(change),
      after: null,
      changeKind: 'deleted',
      headDigest: 'deleted',
    });
  }
  for (const [docId, change] of diff.modified) {
    snapshots.push({
      ...describe(docId, change.head, liveSummaries.get(docId)),
      ...pinOf(change),
      after: change.head,
      changeKind: 'modified',
      headDigest: digestBranchDocument(change.head),
    });
  }
  return snapshots.sort((a, b) => a.path.localeCompare(b.path));
}

const approvedDocIds = (files: readonly BranchInboxFileEntry[]) =>
  new Set(
    files
      .filter((file) => file.disposition === 'approved')
      .map((file) => file.docId)
  );

/**
 * Lands only the approved, non-blocked files of `sourceBranch`. It refuses to
 * overwrite documents that changed live since the branch forked, heads that
 * changed after their approval, edits to locked blocks, and links into
 * documents that will not exist after the merge.
 */
export function executeSelectiveBranchMerge({
  files,
  snapshots,
  sourceBranch,
}: Readonly<{
  files: readonly BranchInboxFileEntry[];
  snapshots: readonly BranchInboxDocSnapshot[];
  sourceBranch: DocumentBranch;
}>): SelectiveBranchMergeResult {
  const approvedIds = approvedDocIds(files);
  if (approvedIds.size === 0) return { status: 'empty' };
  const snapshotById = new Map(snapshots.map((snap) => [snap.docId, snap]));
  const pathOf = (docId: string) => snapshotById.get(docId)?.path ?? docId;
  const { created, deleted, modified } = sourceBranch.diff();

  const heads = new Map<string, DocumentJSON>();
  for (const file of files) {
    const docId = file.docId as DocId;
    if (!approvedIds.has(docId)) continue;
    const isDelete = file.changeKind === 'deleted';
    const change = isDelete ? deleted.get(docId) : modified.get(docId);
    // The merge itself refuses a document that changed live.
    if (change?.parentChanged) continue;
    const head = (created.get(docId) ?? modified.get(docId))?.head;
    // A delete has no head, so its approval is for the content that it removes.
    const reviewed = isDelete ? change?.base : head;
    const pin = isDelete ? file.baseRevision : file.headDigest;
    if (!reviewed || digestBranchDocument(reviewed) !== pin) {
      return {
        message: `${file.path} changed after it was approved. Review it again.`,
        status: 'blocked',
      };
    }
    if (head) heads.set(docId, head);
  }
  for (const [docId, { base, head }] of modified) {
    if (!approvedIds.has(docId)) continue;
    const [violation] = inspectLockedBlockIntegrity(
      base,
      head,
      snapshotById.get(docId)?.lockedBlockIds
    ).violations;
    if (violation) {
      return {
        message: `Locked block "${violation.blockId}" in ${pathOf(docId)} was ${violation.kind}.`,
        status: 'blocked',
      };
    }
  }

  const unlandedIds = new Set(
    files
      .filter(
        ({ changeKind, docId }) =>
          changeKind === (approvedIds.has(docId) ? 'deleted' : 'created')
      )
      .map(({ docId }) => docId)
  );
  for (const [docId, head] of heads) {
    const dangling = extractPlateDocProjection(head).links?.find(
      (link) => link.resolved && unlandedIds.has(link.targetId)
    );
    if (dangling?.resolved) {
      return {
        message: `${pathOf(docId)} links to ${pathOf(dangling.targetId)}, which will not exist after this merge.`,
        status: 'blocked',
      };
    }
  }

  const result = sourceBranch.merge(approvedIds);
  if (result.status !== 'conflict') {
    return {
      mergedDocIds:
        result.status === 'merged'
          ? [...result.created, ...result.deleted, ...result.modified]
          : [],
      status: 'merged',
    };
  }
  const blocked = result.conflicts.find(
    ({ reason }) => reason !== 'live-changed'
  );
  if (blocked) {
    return {
      message:
        blocked.reason === 'id-taken'
          ? `${pathOf(blocked.id)} uses the ID of a document that already exists. Create it again with another ID.`
          : `${pathOf(blocked.id)} does not accept this change, as when it goes over a locked block.`,
      status: 'blocked',
    };
  }
  const conflictDocIds = result.conflicts.map(({ id }) => id).sort();
  return {
    conflictDocIds,
    message: `${conflictDocIds.length} approved ${conflictDocIds.length === 1 ? 'doc changed' : 'docs changed'} live since the branch forked. Rebase before merging.`,
    status: 'rebase-required',
  };
}

const rebaseBranch = async (
  branch: DocumentBranch,
  docs: ReadonlyMap<DocId, DocumentBranchRebaseChoice>
): Promise<RebaseApprovedResult> => {
  const result = await branch.rebase(docs);
  if (result.status === 'rebased') {
    return { rebasedDocIds: result.rebased, status: 'rebased' };
  }
  const conflictDocIds = result.conflicts.map(({ id }) => id);
  return {
    conflictDocIds,
    message: `${conflictDocIds.length === 1 ? 'A doc conflicts' : `${conflictDocIds.length} docs conflict`} with live edits. Resolve by hand.`,
    status: 'rebase-required',
  };
};

/**
 * Merges the live edits into the documents of `sourceBranch` that they reached.
 * Conflicts on rejected, pending or blocked docs resolve to the live version; a
 * conflict on an approved doc stops the rebase so a person decides it.
 */
export function rebaseApprovedBranchFiles({
  files,
  sourceBranch,
}: Readonly<{
  files: readonly BranchInboxFileEntry[];
  sourceBranch: DocumentBranch;
}>): Promise<RebaseApprovedResult> {
  const approvedIds = approvedDocIds(files);
  const { deleted, modified } = sourceBranch.diff();
  return rebaseBranch(
    sourceBranch,
    new Map(
      [...deleted.keys(), ...modified.keys()].map((docId) => [
        docId,
        approvedIds.has(docId) ? 'stop' : 'live',
      ])
    )
  );
}

export interface WorkspaceBranchReviewState {
  readonly branch: DocumentBranch;
  readonly documents: OpenDocuments;
}

/**
 * Manages the live documents and their branch, StrictMode-safe disposal,
 * snapshots, edits, selective merges, and rebases for `<WorkspaceBranchInbox>`.
 */
export function useWorkspaceBranchInbox({
  create,
  createdSummaries,
}: Readonly<{
  create: () => WorkspaceBranchReviewState;
  createdSummaries?: Readonly<Record<string, DocSummaryInput>>;
}>) {
  const [review, setReview] = React.useState(create);
  const [snapshots, setSnapshots] = React.useState(() =>
    readBranchInboxSnapshots({ ...review, createdSummaries })
  );
  const [round, setRound] = React.useState(0);

  useDeferredDispose(review.documents, destroyDisposable);
  useDeferredDispose(review.branch, destroyDisposable);

  const refresh = React.useCallback(
    (current: WorkspaceBranchReviewState = review) =>
      setSnapshots(readBranchInboxSnapshots({ ...current, createdSummaries })),
    [createdSummaries, review]
  );

  const onEditDocs = React.useCallback(
    (updates: Readonly<Record<string, DocumentJSON>>) => {
      let changed = false;
      for (const [docId, update] of Object.entries(updates)) {
        const staged = review.branch.doc(docId as DocId);
        const current = valueOf(staged);
        const next = { ...current, ...update };
        if (digestBranchDocument(current) === digestBranchDocument(next)) {
          continue;
        }
        replaceDocument(staged, next);
        changed = true;
      }
      if (changed) refresh();
    },
    [refresh, review.branch]
  );

  const onMerge = React.useCallback(
    (files: readonly BranchInboxFileEntry[]) => {
      const result = executeSelectiveBranchMerge({
        files,
        snapshots,
        sourceBranch: review.branch,
      });
      refresh();
      return result;
    },
    [refresh, review.branch, snapshots]
  );

  const onRebase = React.useCallback(
    async (files: readonly BranchInboxFileEntry[]) => {
      const result = await rebaseApprovedBranchFiles({
        files,
        sourceBranch: review.branch,
      });
      refresh();
      return result;
    },
    [refresh, review.branch]
  );

  // The proposal stays where both sides changed a block, because the person who refreshed reviews it again.
  const onRefreshDecision = React.useCallback(
    async ({ docIds }: BranchInboxDecision) => {
      const result = await rebaseBranch(
        review.branch,
        new Map(docIds.map((docId) => [docId as DocId, 'branch']))
      );
      refresh();
      return result;
    },
    [refresh, review.branch]
  );

  const reset = React.useCallback(() => {
    const next = create();
    setReview(next);
    refresh(next);
    setRound((current) => current + 1);
  }, [create, refresh]);

  return {
    ...review,
    inboxProps: {
      onEditDocs,
      onMerge,
      onRebase,
      onRefreshDecision,
      snapshots,
    },
    refresh,
    reset,
    round,
  };
}

const REFUSAL_MESSAGE: Readonly<
  Record<BranchExcerptEditRefusal['reason'], string>
> = {
  'cross-excerpt-boundary':
    'Edits cannot merge across separate documents in the branch.',
  'lens-denied': 'Locked clause cannot be edited in branch review.',
  'read-only': 'Blocked or read-only document cannot be edited.',
};

const toInboxEntry = (snap: BranchInboxDocSnapshot): BranchInboxFileEntry => {
  const { addedCount, hunkCount, removedCount } = diffBranchBlocks(
    snap.before,
    snap.after
  );
  return {
    addedCount,
    baseRevision: snap.baseRevision ?? digestBranchDocument(snap.before),
    changeKind: snap.changeKind,
    cloudSafePrivate: snap.cloudSafePrivate,
    disposition: 'pending',
    docId: snap.docId,
    headDigest: snap.headDigest ?? digestBranchDocument(snap.after),
    hunkCount,
    locked: snap.locked,
    path: snap.path,
    readOnly: snap.readOnly,
    removedCount,
    title: snap.title,
  };
};

const flattenTree = (
  node: BranchFolderNode,
  collapsed: ReadonlySet<string>,
  out: BranchInboxFileEntry[] = []
) => {
  for (const folder of node.folders) {
    if (!collapsed.has(folder.path)) flattenTree(folder, collapsed, out);
  }
  out.push(...node.files);
  return out;
};

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const focusFileButton = (rail: HTMLElement | null, docId: string) =>
  rail
    ?.querySelector<HTMLButtonElement>(`[data-doc-id="${CSS.escape(docId)}"]`)
    ?.focus();

const dispositionBadge = (
  file: BranchInboxFileEntry,
  hasRequestChange: boolean
): Readonly<{ className: string; label: string }> | null => {
  if (file.disposition === 'blocked') {
    return {
      className: 'bg-destructive/10 text-destructive',
      label: 'Blocked',
    };
  }
  if (file.disposition === 'approved') {
    return {
      className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
      label: 'Approved',
    };
  }
  if (file.disposition === 'rejected') {
    return {
      className: 'bg-muted text-muted-foreground line-through',
      label: 'Rejected',
    };
  }
  if (hasRequestChange) {
    return {
      className: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
      label: 'Changes',
    };
  }
  return null;
};

interface ExcerptHeaderStore {
  readonly get: (docId: string) => ExcerptHeaderSnapshot | undefined;
  readonly onDecide: (
    docId: string,
    disposition: Exclude<BranchFileDisposition, 'blocked'>
  ) => void;
  readonly onExpand: (docId: string) => void;
  readonly onInspectDiff: (docId: string) => void;
  readonly onMount: (docId: string) => void;
  readonly publish: (
    entries: ReadonlyMap<string, ExcerptHeaderSnapshot>,
    handlers: Readonly<{
      onDecide: (
        docId: string,
        disposition: Exclude<BranchFileDisposition, 'blocked'>
      ) => void;
      onExpand: (docId: string) => void;
      onInspectDiff: (docId: string) => void;
      onMount: (docId: string) => void;
    }>
  ) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

const createExcerptHeaderStore = (): ExcerptHeaderStore => {
  let entries: ReadonlyMap<string, ExcerptHeaderSnapshot> = new Map();
  let handlers = {
    onDecide: (
      _docId: string,
      _disposition: Exclude<BranchFileDisposition, 'blocked'>
    ) => {},
    onExpand: (_docId: string) => {},
    onInspectDiff: (_docId: string) => {},
    onMount: (_docId: string) => {},
  };
  const listeners = new Set<() => void>();

  return {
    get: (docId) => entries.get(docId),
    onDecide: (docId, disposition) => handlers.onDecide(docId, disposition),
    onExpand: (docId) => handlers.onExpand(docId),
    onInspectDiff: (docId) => handlers.onInspectDiff(docId),
    onMount: (docId) => handlers.onMount(docId),
    publish: (nextEntries, nextHandlers) => {
      entries = nextEntries;
      handlers = nextHandlers;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

function KindMark({ kind }: { kind: BranchDocChangeKind }) {
  return (
    <span
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-sm font-mono text-xs font-semibold',
        kind === 'created' &&
          'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
        kind === 'deleted' && 'bg-destructive/10 text-destructive',
        kind === 'modified' &&
          'bg-amber-500/10 text-amber-700 dark:text-amber-400'
      )}
      data-slot="branch-inbox-kind"
      title={kind}
    >
      {KIND_LETTER[kind]}
    </span>
  );
}

function ExcerptHeaderWidget({
  excerpt,
  store,
}: {
  excerpt: BranchExcerpt;
  store: ExcerptHeaderStore;
}) {
  const { docId } = excerpt;
  const header = React.useSyncExternalStore(
    store.subscribe,
    () => store.get(docId),
    () => store.get(docId)
  );
  const mounted = header !== undefined;
  React.useEffect(() => {
    if (mounted) store.onMount(docId);
  }, [docId, mounted, store]);
  if (!header) return null;

  const { file, hasRequestChange, isSelected, totalBlocks, waitingOnLabel } =
    header;
  const badge = dispositionBadge(file, hasRequestChange);
  const canExpand = !excerpt.isFull && excerpt.blockCount < totalBlocks;

  return (
    <div
      className={cn(
        'mb-1.5 flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1.5 text-xs select-none',
        excerpt.startBlockIndex > 0 ? 'mt-4' : 'mt-0',
        isSelected && 'border-primary/40 bg-accent/50'
      )}
      data-active={isSelected ? 'true' : undefined}
      data-doc-id={file.docId}
      data-excerpt-id={excerpt.id}
      data-slot="branch-inbox-excerpt-header"
      data-state={file.disposition}
    >
      <KindMark kind={file.changeKind} />
      <MiddleTruncate className="font-mono font-medium text-foreground">
        {file.path}
      </MiddleTruncate>
      <span className="tabular-nums">
        <span className="text-emerald-700 dark:text-emerald-400">
          +{file.addedCount}
        </span>{' '}
        <span className="text-destructive">-{file.removedCount}</span>
      </span>
      {excerpt.readOnly && (
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-px text-muted-foreground">
          <Lock className="size-3" />
          Read-only
        </span>
      )}
      {waitingOnLabel && file.disposition === 'pending' && (
        <span className="inline-flex items-center rounded-full bg-muted px-2 py-px font-medium text-muted-foreground">
          {waitingOnLabel}
        </span>
      )}
      {badge && (
        <span
          className={cn(
            'rounded-full px-1.5 py-px font-medium',
            badge.className
          )}
        >
          {badge.label}
        </span>
      )}
      <div className="ml-auto flex items-center gap-1">
        {canExpand && (
          <Button
            aria-label={`Show full ${file.path}`}
            onClick={() => store.onExpand(docId)}
            size="xs"
            variant="ghost"
          >
            <ChevronsUpDown />
            Full doc
          </Button>
        )}
        {file.disposition !== 'blocked' && (
          <Button
            aria-label={
              file.disposition === 'approved'
                ? `Unapprove ${file.path}`
                : `Approve ${file.path}`
            }
            disabled={
              Boolean(waitingOnLabel) && file.disposition !== 'approved'
            }
            onClick={() =>
              store.onDecide(
                file.docId,
                file.disposition === 'approved' ? 'pending' : 'approved'
              )
            }
            size="xs"
            title={
              waitingOnLabel && file.disposition !== 'approved'
                ? `Approve ${waitingOnLabel.replace(/^After /u, '')} first`
                : undefined
            }
            variant={file.disposition === 'approved' ? 'secondary' : 'outline'}
          >
            <Check />
            {file.disposition === 'approved' ? 'Approved' : 'Approve'}
          </Button>
        )}
      </div>
    </div>
  );
}

function FolderBranch({
  collapsed,
  depth,
  node,
  requestChangeDocIds,
  selectedDocId,
  waitingOnLabelByDocId,
  onKeyDown,
  onSelect,
  onToggle,
}: {
  collapsed: ReadonlySet<string>;
  depth: number;
  node: BranchFolderNode;
  requestChangeDocIds: ReadonlySet<string>;
  selectedDocId: string | null;
  waitingOnLabelByDocId?: ReadonlyMap<string, string>;
  onKeyDown: (event: React.KeyboardEvent) => void;
  onSelect: (docId: string) => void;
  onToggle: (path: string) => void;
}) {
  const indent = { paddingLeft: `${depth * 12 + 8}px` };
  return (
    <>
      {node.folders.map((folder) => {
        const open = !collapsed.has(folder.path);
        return (
          <li key={folder.path}>
            <button
              aria-expanded={open}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              onClick={() => onToggle(folder.path)}
              onKeyDown={onKeyDown}
              style={indent}
              type="button"
            >
              {open ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              <span className="truncate">{folder.name}</span>
              <span className="ml-auto tabular-nums">{folder.totalFiles}</span>
            </button>
            {open && (
              <ul>
                <FolderBranch
                  collapsed={collapsed}
                  depth={depth + 1}
                  node={folder}
                  onKeyDown={onKeyDown}
                  onSelect={onSelect}
                  onToggle={onToggle}
                  requestChangeDocIds={requestChangeDocIds}
                  selectedDocId={selectedDocId}
                  waitingOnLabelByDocId={waitingOnLabelByDocId}
                />
              </ul>
            )}
          </li>
        );
      })}
      {node.files.map((file) => {
        const badge = dispositionBadge(
          file,
          requestChangeDocIds.has(file.docId)
        );
        const waitingOnLabel =
          file.disposition === 'pending'
            ? waitingOnLabelByDocId?.get(file.docId)
            : undefined;
        return (
          <li key={file.docId}>
            <button
              aria-current={file.docId === selectedDocId || undefined}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs hover:bg-accent aria-current:bg-accent aria-current:font-medium"
              data-doc-id={file.docId}
              data-slot="branch-inbox-file"
              data-state={file.disposition}
              onClick={() => onSelect(file.docId)}
              onKeyDown={onKeyDown}
              style={indent}
              type="button"
            >
              <KindMark kind={file.changeKind} />
              <MiddleTruncate>{fileName(file.path)}</MiddleTruncate>
              {badge ? (
                <span
                  className={cn(
                    'ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-xs font-medium',
                    badge.className
                  )}
                >
                  {file.disposition === 'blocked' && (
                    <Lock className="size-2.5 shrink-0" />
                  )}
                  {badge.label}
                </span>
              ) : waitingOnLabel ? (
                <span className="ml-auto inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 py-px text-xs text-muted-foreground">
                  {waitingOnLabel}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </>
  );
}

function ToggleChip({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      aria-pressed={checked}
      className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground aria-pressed:border-primary/40 aria-pressed:bg-primary/10 aria-pressed:text-foreground"
      onClick={() => onChange(!checked)}
      type="button"
    >
      {label}
    </button>
  );
}

function RefactorPanel({
  docs,
  initialQuery,
  onStage,
}: {
  docs: readonly WorkspaceRefactorDocInput[];
  initialQuery?: Partial<WorkspaceRefactorQuery>;
  onStage?: (plan: WorkspaceRefactorPlan) => void;
}) {
  const [query, setQuery] = React.useState<WorkspaceRefactorQuery>({
    caseSensitive: false,
    find: '',
    regex: false,
    replace: '',
    wholeWord: false,
    ...initialQuery,
  });
  const plan = React.useMemo(
    () =>
      query.find
        ? planWorkspaceRefactor(docs, { ...query, allowRegex: query.regex })
        : null,
    [docs, query]
  );
  const update = (patch: Partial<WorkspaceRefactorQuery>) =>
    setQuery((prev) => ({ ...prev, ...patch }));
  const stageable = plan?.ok === true && plan.totalMatches > 0;

  return (
    <section
      aria-label="Workspace find and replace"
      className="flex flex-col gap-2 border-b border-border bg-muted/30 px-3 py-2.5"
      data-slot="branch-inbox-refactor"
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Find"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onChange={(event) => update({ find: event.target.value })}
          placeholder="Find in branch"
          value={query.find}
        />
        <input
          aria-label="Replace with"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onChange={(event) => update({ replace: event.target.value })}
          placeholder="Replace with"
          value={query.replace}
        />
        <div className="flex items-center gap-1">
          <ToggleChip
            checked={query.caseSensitive === true}
            label="Aa"
            onChange={(caseSensitive) => update({ caseSensitive })}
          />
          <ToggleChip
            checked={query.wholeWord === true}
            label="Word"
            onChange={(wholeWord) => update({ wholeWord })}
          />
          <ToggleChip
            checked={query.regex === true}
            label=".*"
            onChange={(regex) => update({ regex })}
          />
        </div>
        <Button
          disabled={!stageable || !onStage}
          onClick={() => plan && onStage?.(plan)}
          size="sm"
        >
          <Search />
          Stage into branch
        </Button>
      </div>
      {plan && (
        <div aria-live="polite" className="flex flex-col gap-1.5 text-xs">
          {plan.ok ? (
            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              <span className="font-medium text-foreground tabular-nums">
                {plan.totalMatches}{' '}
                {plan.totalMatches === 1 ? 'match' : 'matches'}
              </span>
              <span>
                in {plan.docs.filter((doc) => doc.matchCount > 0).length} docs
              </span>
              {plan.skipped.map((skip) => (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-px"
                  key={skip.docId}
                >
                  {skip.reason === 'cloud-safe-private' ? (
                    <TriangleAlert className="size-3" />
                  ) : (
                    <Lock className="size-3" />
                  )}
                  {fileName(skip.path)} · {SKIP_LABEL[skip.reason]}
                  {skip.skippedCount > 0 && ` (${skip.skippedCount} skipped)`}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-destructive">{plan.error ?? 'Invalid query.'}</p>
          )}
          {plan.docs
            .filter((doc) => doc.previews.length > 0)
            .map((doc) => (
              <div className="flex min-w-0 flex-col gap-0.5" key={doc.docId}>
                <span className="font-medium">
                  {fileName(doc.path)}{' '}
                  <span className="text-muted-foreground tabular-nums">
                    ({doc.matchCount})
                  </span>
                </span>
                {doc.previews.slice(0, 2).map((preview, index) => (
                  <span className="truncate text-muted-foreground" key={index}>
                    <span className="rounded-xs bg-destructive/15 px-0.5 text-destructive line-through">
                      {preview.matchedText}
                    </span>{' '}
                    {preview.afterSnippet}
                  </span>
                ))}
              </div>
            ))}
        </div>
      )}
    </section>
  );
}

function CommentsPanel({
  className,
  comments,
  currentUserId,
  focusDoc,
  onChange,
  onSelectDoc,
}: {
  className?: string;
  comments: readonly BranchReviewComment[];
  currentUserId: string;
  focusDoc: BranchInboxFileEntry | null;
  onChange: (comments: readonly BranchReviewComment[]) => void;
  onSelectDoc: (docId: string) => void;
}) {
  const [showResolved, setShowResolved] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [replyTo, setReplyTo] = React.useState<string | null>(null);
  const [reply, setReply] = React.useState('');
  const triage = triageBranchComments(comments, {
    status: showResolved ? 'all' : 'open',
  });

  const add = (
    base: Pick<BranchReviewComment, 'blockId' | 'docId' | 'docPath'>,
    body: string,
    decision: BranchReviewComment['decision'],
    now: number
  ) => {
    onChange([
      ...comments,
      {
        ...base,
        authorId: currentUserId,
        body,
        createdAt: now,
        decision,
        id: `c-${now.toString(36)}-${comments.length}`,
        status: 'open',
        updatedAt: now,
      },
    ]);
  };
  const resolve = (id: string, now: number) =>
    onChange(
      comments.map((comment) =>
        comment.id === id
          ? { ...comment, status: 'resolved', updatedAt: now }
          : comment
      )
    );

  return (
    <section
      aria-label="Branch comments"
      className={cn(
        'flex flex-col gap-2 border-b border-border bg-muted/30 px-3 py-2.5 text-sm',
        className
      )}
      data-slot="branch-inbox-comments"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs whitespace-nowrap text-muted-foreground">
        <span className="font-medium text-foreground">
          {triage.openCount} open
        </span>
        {triage.requestChangeCount > 0 && (
          <span>
            · {countLabel(triage.requestChangeCount, 'change request')}
          </span>
        )}
        <ToggleChip
          checked={showResolved}
          label="Show resolved"
          onChange={setShowResolved}
        />
      </div>
      {triage.groups.map((group) => (
        <div className="flex flex-col gap-1.5" key={group.docId}>
          <button
            className="self-start text-xs font-medium hover:underline"
            onClick={() => onSelectDoc(group.docId)}
            type="button"
          >
            {group.docPath}
          </button>
          {group.comments.map((comment) => (
            <div
              className="flex flex-col gap-1 rounded-md border border-border bg-background px-2.5 py-2 data-[state=resolved]:opacity-60"
              data-state={comment.status}
              key={comment.id}
            >
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                  {comment.authorId}
                </span>
                {comment.decision === 'request-change' && (
                  <span className="rounded-full bg-amber-500/10 px-1.5 py-px text-xs font-medium text-amber-700 dark:text-amber-400">
                    Change request
                  </span>
                )}
                {comment.status === 'open' && (
                  <span className="ml-auto flex gap-1">
                    <Button
                      onClick={() =>
                        setReplyTo(replyTo === comment.id ? null : comment.id)
                      }
                      size="xs"
                      variant="ghost"
                    >
                      Reply
                    </Button>
                    <Button
                      onClick={() => resolve(comment.id, Date.now())}
                      size="xs"
                      variant="ghost"
                    >
                      <Check />
                      Resolve
                    </Button>
                  </span>
                )}
              </div>
              {comment.quote && (
                <p className="border-l-2 border-border pl-2 text-xs text-muted-foreground">
                  {comment.quote}
                </p>
              )}
              <p>{comment.body}</p>
              {replyTo === comment.id && (
                <form
                  className="flex gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!reply.trim()) return;
                    add(comment, reply.trim(), 'comment', Date.now());
                    setReply('');
                    setReplyTo(null);
                  }}
                >
                  <input
                    aria-label="Reply"
                    className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    onChange={(event) => setReply(event.target.value)}
                    value={reply}
                  />
                  <Button size="xs" type="submit">
                    Send
                  </Button>
                </form>
              )}
            </div>
          ))}
        </div>
      ))}
      {focusDoc && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.trim()) return;
            add(
              { docId: focusDoc.docId, docPath: focusDoc.path },
              draft.trim(),
              'request-change',
              Date.now()
            );
            setDraft('');
          }}
        >
          <textarea
            aria-label={`Request changes on ${focusDoc.path}`}
            className="min-h-14 rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            data-slot="branch-inbox-request-change"
            onChange={(event) => setDraft(event.target.value)}
            placeholder={`What should change in ${fileName(focusDoc.path)}?`}
            value={draft}
          />
          <Button
            className="self-end"
            disabled={!draft.trim()}
            size="sm"
            type="submit"
            variant="outline"
          >
            Request changes
          </Button>
        </form>
      )}
    </section>
  );
}

function MultiBufferUndoControls({
  history,
  onNotice,
}: {
  history: HistoryCoordinator;
  onNotice: (notice: InboxNotice) => void;
}) {
  const subscribe = React.useCallback(
    (listener: () => void) => history.subscribe(listener),
    [history]
  );
  const canUndo = React.useSyncExternalStore(
    subscribe,
    history.canUndo,
    () => false
  );
  const canRedo = React.useSyncExternalStore(
    subscribe,
    history.canRedo,
    () => false
  );

  const run = async (action: 'redo' | 'undo') => {
    const { entry, status } = await history[action]();
    if (status !== 'applied') return;
    onNotice({
      message: `${action === 'undo' ? 'Undid' : 'Redid'} changes across ${entry?.label}.`,
      tone: 'success',
    });
  };

  return (
    <div className="flex items-center gap-0.5" data-slot="branch-inbox-undo">
      <Button
        aria-label="Undo workspace edit"
        disabled={!canUndo}
        onClick={() => void run('undo')}
        size="sm"
        title="Undo cross-doc branch edit"
        variant="ghost"
      >
        <Undo2 />
      </Button>
      <Button
        aria-label="Redo workspace edit"
        disabled={!canRedo}
        onClick={() => void run('redo')}
        size="sm"
        title="Redo cross-doc branch edit"
        variant="ghost"
      >
        <Redo2 />
      </Button>
    </div>
  );
}

function BranchMultiBufferSurface({
  containerRef,
  readOnly,
  session,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  readOnly: boolean;
  session: BranchInboxMultiBuffer;
}) {
  const excerpts = React.useSyncExternalStore(
    session.subscribe,
    session.excerpts,
    session.excerpts
  );
  const blockCount = excerpts.reduce(
    (count, excerpt) => count + excerpt.blockCount,
    0
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3"
      data-block-count={blockCount}
      data-excerpt-count={excerpts.length}
      data-slot="branch-inbox-multibuffer"
      ref={containerRef}
    >
      {blockCount === 0 ? (
        <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
          No editable excerpts in this filter.
        </div>
      ) : (
        <EditorRoot editor={session.editor} readOnly={readOnly}>
          <PlateView
            aria-label="Branch live excerpts"
            className={cn(
              'min-h-full w-full space-y-1.5 text-sm leading-relaxed outline-none',
              '[&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:rounded-r-xs! [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:border-l-2! [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:border-l-transparent [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:pl-2.5! [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:pr-2!',
              '[&_[data-locked=true]]:mx-0! [&_[data-locked=true]]:bg-muted/50! [&_[data-locked=true]]:text-muted-foreground',
              '[&_[data-branch-diff=added]]:rounded-r-xs! [&_[data-branch-diff=added]]:border-l-emerald-500/70! [&_[data-branch-diff=added]]:bg-emerald-500/6',
              '[&_[data-branch-diff=modified]]:rounded-r-xs! [&_[data-branch-diff=modified]]:border-l-foreground/60! [&_[data-branch-diff=modified]]:bg-foreground/[0.03]',
              '[&_[data-branch-diff=locked]]:rounded-r-xs! [&_[data-branch-diff=locked]]:border-l-muted-foreground/45! [&_[data-branch-diff=locked]]:bg-muted/50! [&_[data-branch-diff=locked]]:text-muted-foreground'
            )}
          />
        </EditorRoot>
      )}
    </div>
  );
}

type DecisionFilter = 'all' | 'decided' | 'needs-you';
type ReviewDisposition = Exclude<BranchFileDisposition, 'blocked'>;

interface DecisionPin {
  readonly headDigest: string;
  readonly liveRevision: string;
}

interface DecisionHistoryEntry {
  readonly decisionId: string;
  readonly pinKey: string;
  readonly previousDispositions: Readonly<Record<string, ReviewDisposition>>;
}

interface ComputedDecisionItem {
  readonly decision: BranchInboxDecision;
  readonly disposition: BranchInboxDecisionDisposition;
  readonly drift: BranchInboxDecisionDrift;
  readonly pinKey: string;
  readonly revision: DecisionPin & {
    readonly activeDocCount: number;
    readonly parentChanged: boolean;
  };
  /** Prerequisites that are neither approved nor merged yet. */
  readonly waitingOn: readonly BranchInboxDecision[];
}

const EMPTY_DECISIONS: readonly BranchInboxDecision[] = [];

const computeDecisionRevision = (
  decision: BranchInboxDecision,
  snapshotById: ReadonlyMap<string, BranchInboxDocSnapshot>
): DecisionPin & {
  readonly activeDocCount: number;
  readonly parentChanged: boolean;
} => {
  let activeDocCount = 0;
  let parentChanged = false;
  const liveParts: string[] = [];
  const headParts: string[] = [];

  for (const docId of decision.docIds) {
    const snap = snapshotById.get(docId);
    if (!snap) continue;
    activeDocCount += 1;
    if (snap.parentChanged) parentChanged = true;
    liveParts.push(
      `${docId}:${snap.liveRevision ?? snap.baseRevision ?? digestBranchDocument(snap.before)}`
    );
    headParts.push(
      `${docId}:${snap.headDigest ?? digestBranchDocument(snap.after)}`
    );
  }

  return {
    activeDocCount,
    headDigest: headParts.join('|'),
    liveRevision: liveParts.join('|'),
    parentChanged,
  };
};

const createInitialDecisionPins = (
  decisions: readonly BranchInboxDecision[],
  snapshots: readonly BranchInboxDocSnapshot[]
): Readonly<Record<string, DecisionPin>> => {
  const byId = new Map(snapshots.map((snap) => [snap.docId, snap]));
  const pins: Record<string, DecisionPin> = {};
  for (const decision of decisions) {
    const rev = computeDecisionRevision(decision, byId);
    pins[decision.id] = {
      headDigest: rev.headDigest,
      liveRevision: rev.liveRevision,
    };
  }
  return pins;
};

const RANK_LIST = new Intl.ListFormat('en', { type: 'conjunction' });

const formatRanks = (decisions: readonly BranchInboxDecision[]) =>
  RANK_LIST.format(decisions.map((decision) => `#${decision.rank}`));

const countLabel = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

const summarizeDecisions = (items: readonly ComputedDecisionItem[]) =>
  (['pending', 'approved', 'rejected', 'merged'] as const)
    .flatMap((disposition) => {
      const count = items.filter(
        (item) => item.disposition === disposition
      ).length;
      return count > 0 ? [`${count} ${disposition}`] : [];
    })
    .join(' · ');

const shortRevisionHash = (value: string) => {
  const segment = value.split(':')[1] ?? value;
  return segment.slice(0, 6);
};

const DECISION_BADGE: Record<
  BranchInboxDecisionDisposition | 'stale',
  Readonly<{ className: string; dot: string; label: string }>
> = {
  approved: {
    className: 'lg:bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
    dot: 'bg-emerald-500',
    label: 'Approved',
  },
  merged: {
    className: 'lg:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
    dot: 'bg-emerald-700 dark:bg-emerald-300',
    label: 'Merged',
  },
  pending: {
    className: 'lg:bg-primary/10 text-primary',
    dot: 'bg-muted-foreground/40',
    label: 'Pending',
  },
  rejected: {
    className: 'lg:bg-muted text-muted-foreground line-through',
    dot: 'bg-destructive',
    label: 'Rejected',
  },
  stale: {
    className: 'lg:bg-amber-500/15 text-amber-800 dark:text-amber-300',
    dot: 'bg-amber-500',
    label: 'Stale',
  },
};

const applyDocDispositions = (
  files: readonly BranchInboxFileEntry[],
  updates: Readonly<Record<string, ReviewDisposition>>,
  pinChecked = false
): readonly BranchInboxFileEntry[] => {
  let next = files;
  for (const [docId, disposition] of Object.entries(updates)) {
    const target = next.find((file) => file.docId === docId);
    if (!target || target.disposition === 'blocked') continue;
    next = applyFileDisposition(
      next,
      docId,
      disposition,
      pinChecked
        ? { baseRevision: target.baseRevision, headDigest: target.headDigest }
        : undefined
    );
  }
  return next;
};

const toDocDispositionMap = (
  docIds: readonly string[],
  disposition: ReviewDisposition
): Record<string, ReviewDisposition> =>
  Object.fromEntries(docIds.map((id) => [id, disposition]));

/** A status dot in the compact switcher, a labelled badge in the full queue. */
function DecisionStatusBadge({
  disposition,
  isStale,
}: {
  disposition: BranchInboxDecisionDisposition;
  isStale: boolean;
}) {
  const state = isStale ? 'stale' : disposition;
  const badge = DECISION_BADGE[state];
  return (
    <span
      className={cn(
        'ml-auto shrink-0 rounded-full text-xs font-medium lg:px-1.5 lg:py-0.5',
        badge.className
      )}
      data-slot="decision-status-badge"
      data-state={state}
    >
      <span
        aria-hidden
        className={cn('block size-2 rounded-full lg:hidden', badge.dot)}
      />
      <span className="max-lg:sr-only">{badge.label}</span>
    </span>
  );
}

function ReviewerNote({ comment }: { comment: BranchReviewComment }) {
  const requestsChange = comment.decision === 'request-change';
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs',
        requestsChange
          ? 'border-amber-500/30 bg-amber-500/8 text-amber-800 dark:text-amber-300'
          : 'border-border bg-muted/40 text-muted-foreground'
      )}
      data-slot="decision-reviewer-note"
    >
      <MessageSquareText className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">
        <span className="font-medium text-foreground">{comment.authorId}</span>
        {requestsChange ? ' requested changes: ' : ': '}
        {comment.body}
      </span>
    </p>
  );
}

export interface BranchDecisionMetricRow {
  readonly after: string;
  readonly before: string;
  readonly delta: string;
  readonly field: string;
  readonly source: string;
}

export function BranchDecisionTableEvidence({
  comments = EMPTY_COMMENTS,
  rows,
}: {
  comments?: readonly BranchReviewComment[];
  rows: readonly BranchDecisionMetricRow[];
}) {
  return (
    <div className="flex flex-col gap-2.5" data-slot="decision-evidence-table">
      <ul className="divide-y divide-border rounded-lg border border-border text-xs sm:hidden">
        {rows.map((row) => (
          <li className="flex flex-col gap-0.5 px-3 py-2" key={row.field}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium text-foreground">{row.field}</span>
              <span className="truncate text-muted-foreground">
                {row.source}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 font-mono tabular-nums">
              <span>
                <span className="text-muted-foreground line-through">
                  {row.before}
                </span>
                <span className="text-muted-foreground"> → </span>
                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                  {row.after}
                </span>
              </span>
              <span className="ml-auto font-medium text-foreground">
                {row.delta}
              </span>
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-hidden rounded-lg border border-border sm:block">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-border bg-muted/50 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Metric</th>
              <th className="px-3 py-2 font-medium">Live</th>
              <th className="px-3 py-2 font-medium">Proposed</th>
              <th className="px-3 py-2 text-right font-medium">Delta</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.field}>
                <td className="px-3 py-2">
                  <div className="font-medium text-foreground">{row.field}</div>
                  <div className="text-xs text-muted-foreground">
                    {row.source}
                  </div>
                </td>
                <td className="px-3 py-2 font-mono text-muted-foreground tabular-nums line-through">
                  {row.before}
                </td>
                <td className="bg-emerald-500/8 px-3 py-2 font-mono font-medium text-emerald-700 tabular-nums dark:text-emerald-400">
                  {row.after}
                </td>
                <td className="px-3 py-2 text-right font-mono font-medium text-foreground tabular-nums">
                  {row.delta}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {comments.map((comment) => (
        <ReviewerNote comment={comment} key={comment.id} />
      ))}
    </div>
  );
}

/** Redline of every document a decision changes, one document at a time. */
export function BranchDecisionRedlineEvidence({
  comments = EMPTY_COMMENTS,
  docs,
  lockedBlockIds,
  plugins,
}: {
  comments?: readonly BranchReviewComment[];
  docs: readonly BranchInboxDocSnapshot[];
  lockedBlockIds?: readonly string[];
  plugins?: readonly Plugin[];
}) {
  const [openDocId, setOpenDocId] = React.useState<string | null>(null);
  const doc = docs.find((entry) => entry.docId === openDocId) ?? docs[0];
  if (!doc) return null;

  const before = doc.before ?? EMPTY_DOC;
  const after = doc.after ?? EMPTY_DOC;
  const lockIntact = inspectLockedBlockIntegrity(
    before,
    after,
    lockedBlockIds
  ).ok;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-slot="decision-evidence-redline"
    >
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <DocumentDiff
          after={after}
          afterLabel="Proposed"
          before={before}
          beforeLabel="Live"
          compactHeader
          headerPrefix={
            docs.length > 1 ? (
              <div
                aria-label="Changed document"
                className="flex items-center gap-0.5"
                role="group"
              >
                {docs.map((entry) => (
                  <button
                    aria-pressed={entry.docId === doc.docId}
                    className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-foreground"
                    key={entry.docId}
                    onClick={() => setOpenDocId(entry.docId)}
                    type="button"
                  >
                    {fileName(entry.path)}
                  </button>
                ))}
              </div>
            ) : (
              <span className="text-xs font-medium">{fileName(doc.path)}</span>
            )
          }
          hideSingleHunkNav
          key={`${digestBranchDocument(before)}:${digestBranchDocument(after)}`}
          plugins={plugins}
          scrollOnMount={false}
          unifiedContentClassName="px-4 py-3 text-sm [&_[data-locked=true]]:-ml-[10px]! [&_[data-locked=true]]:-mr-[6px]! [&_[data-locked=true]]:mt-1.5 [&_[data-locked=true]]:rounded-md! [&_[data-locked=true]]:border-l-2 [&_[data-locked=true]]:border-l-muted-foreground/45 [&_[data-locked=true]]:bg-muted/50! [&_[data-locked=true]]:pl-[8px]! [&_[data-locked=true]]:pr-[6px]! [&_[data-locked=true]]:text-muted-foreground"
          variant="frameless"
        />
      </div>
      {lockedBlockIds && (
        <p
          className={cn(
            'flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium',
            lockIntact
              ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-400'
              : 'border-destructive/30 bg-destructive/10 text-destructive'
          )}
        >
          <Lock className="mt-px size-3.5 shrink-0" />
          {lockIntact
            ? `Locked clause intact (${lockedBlockIds.join(', ')})`
            : 'Locked clause changed'}
        </p>
      )}
      {comments.map((comment) => (
        <ReviewerNote comment={comment} key={comment.id} />
      ))}
    </div>
  );
}

export interface BranchDecisionRolloutStep {
  readonly detail: string;
  /** Marks the step as settled, so its number becomes a check. */
  readonly done?: boolean;
  readonly label: string;
  readonly state: string;
}

export interface BranchDecisionRolloutMetric {
  readonly label: string;
  readonly value: string;
}

export function BranchDecisionRolloutEvidence({
  draftLabel = 'Release announcement draft',
  editOpen,
  metrics,
  noteText,
  onCancelEdit,
  onSaveDraft,
  steps,
}: {
  draftLabel?: string;
  editOpen: boolean;
  metrics: readonly BranchDecisionRolloutMetric[];
  noteText: string;
  onCancelEdit: () => void;
  onSaveDraft: (nextText: string) => void;
  steps: readonly BranchDecisionRolloutStep[];
}) {
  const [draft, setDraft] = React.useState(noteText);
  const [seenNote, setSeenNote] = React.useState(noteText);
  const draftId = React.useId();
  if (seenNote !== noteText) {
    setSeenNote(noteText);
    setDraft(noteText);
  }

  return (
    <div
      className="flex flex-col gap-3 text-xs"
      data-slot="decision-evidence-rollout"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="font-medium text-foreground">Review the plan</h4>
        <span className="text-muted-foreground">
          {countLabel(steps.length, 'step')}
        </span>
      </div>
      <ol className="divide-y divide-border rounded-lg border border-border">
        {steps.map((step, index) => (
          <li className="flex items-start gap-2.5 px-3 py-2.5" key={step.label}>
            <span
              className={cn(
                'inline-flex size-5 shrink-0 items-center justify-center rounded-full font-mono font-medium',
                step.done
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                  : 'bg-muted text-foreground'
              )}
            >
              {step.done ? <Check className="size-3" /> : index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">{step.label}</div>
              <div className="text-muted-foreground">{step.detail}</div>
            </div>
            <span
              className={cn(
                'shrink-0 rounded-full px-2 py-0.5 font-medium',
                step.done
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                  : 'bg-muted text-muted-foreground'
              )}
              data-slot="decision-rollout-state"
            >
              {step.state}
            </span>
          </li>
        ))}
      </ol>
      <dl className="grid grid-cols-1 divide-y divide-border rounded-lg border border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {metrics.map((metric) => (
          <div
            className="flex items-baseline justify-between gap-2 px-3 py-2 sm:block"
            key={metric.label}
          >
            <dt className="text-muted-foreground">{metric.label}</dt>
            <dd className="font-medium text-foreground tabular-nums">
              {metric.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="rounded-lg border border-border">
        <label
          className="block border-b border-border bg-muted/20 px-3 py-2 font-medium text-foreground"
          htmlFor={editOpen ? draftId : undefined}
        >
          {draftLabel}
        </label>
        {editOpen ? (
          <div className="flex flex-col gap-2 p-3">
            <textarea
              autoFocus
              className="min-h-20 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              id={draftId}
              onChange={(event) => setDraft(event.target.value)}
              value={draft}
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button
                onClick={() => {
                  setDraft(noteText);
                  onCancelEdit();
                }}
                size="xs"
                variant="ghost"
              >
                Cancel
              </Button>
              <Button
                disabled={!draft.trim()}
                onClick={() => onSaveDraft(draft.trim())}
                size="xs"
                variant="secondary"
              >
                Save draft
              </Button>
            </div>
          </div>
        ) : (
          <p className="px-3 py-2.5 text-sm text-pretty text-foreground">
            {noteText}
          </p>
        )}
      </div>
    </div>
  );
}

function DecisionQueue({
  activeId,
  filter,
  items,
  onFilterChange,
  onSelect,
}: {
  activeId: string;
  filter: DecisionFilter;
  items: readonly ComputedDecisionItem[];
  onFilterChange: (filter: DecisionFilter) => void;
  onSelect: (decisionId: string) => void;
}) {
  const pending = items.filter((item) => item.disposition === 'pending');
  const decided = items.filter((item) => item.disposition !== 'pending');
  const visible =
    filter === 'needs-you' ? pending : filter === 'decided' ? decided : items;

  return (
    <nav
      aria-label="Agent decisions"
      className="flex shrink-0 flex-col border-b border-border bg-muted/20 lg:w-80 lg:border-r lg:border-b-0"
    >
      <div
        aria-label="Decision queue filter"
        className={cn(
          'flex shrink-0 items-center gap-0.5 border-b border-border p-2',
          filter === 'all' && 'max-lg:hidden'
        )}
        role="tablist"
      >
        {(
          [
            ['all', `All (${items.length})`],
            ['needs-you', `Needs you (${pending.length})`],
            ['decided', `Decided (${decided.length})`],
          ] as const
        ).map(([value, label]) => (
          <button
            aria-selected={filter === value}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-selected:bg-accent aria-selected:font-medium aria-selected:text-foreground"
            key={value}
            onClick={() => onFilterChange(value)}
            role="tab"
            type="button"
          >
            {label}
          </button>
        ))}
      </div>

      <ul
        aria-label="Ranked agent decisions"
        className="flex overflow-x-auto lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-y-auto"
        data-slot="decision-queue"
      >
        {visible.map(({ decision, disposition, drift, waitingOn }) => (
          <li
            className="min-w-28 flex-1 border-border max-lg:border-r max-lg:last:border-r-0 lg:flex-none lg:border-b"
            key={decision.id}
          >
            <button
              aria-current={decision.id === activeId ? 'true' : undefined}
              className="flex h-full w-full flex-col gap-1 px-3 py-2 text-left hover:bg-accent/50 aria-current:bg-background aria-current:shadow-[inset_0_-2px_0_var(--primary)] lg:gap-1.5 lg:py-3 lg:aria-current:shadow-[inset_2px_0_0_var(--primary)]"
              data-decision-id={decision.id}
              data-slot="decision-queue-item"
              data-state={drift ? 'stale' : disposition}
              onClick={() => onSelect(decision.id)}
              type="button"
            >
              <span className="flex w-full items-center gap-1.5 lg:items-start">
                <span className="font-mono text-xs text-muted-foreground lg:mt-0.5">
                  #{decision.rank}
                </span>
                <span className="hidden min-w-0 flex-1 text-sm font-medium tracking-tight text-foreground lg:line-clamp-2">
                  {decision.title}
                </span>
                <DecisionStatusBadge
                  disposition={disposition}
                  isStale={drift !== null}
                />
              </span>
              <span className="w-full truncate text-xs font-medium text-foreground lg:hidden">
                {decision.shortTitle ?? decision.title}
              </span>
              <span
                className="hidden text-xs text-muted-foreground lg:block"
                data-slot="decision-ranking-reason"
              >
                {decision.rankingReason}
              </span>
              <span className="hidden w-full items-center gap-2 text-xs text-muted-foreground lg:flex">
                <span
                  className="text-foreground"
                  data-slot="decision-attribution"
                >
                  {decision.agent} via {decision.human}
                </span>
                <span className="ml-auto inline-flex items-center gap-1">
                  {waitingOn.length > 0 ? (
                    <span className="rounded-full bg-muted px-1.5 py-px text-muted-foreground">
                      After {formatRanks(waitingOn)}
                    </span>
                  ) : (
                    <>
                      {decision.evidenceIcon}
                      {decision.evidenceLabel}
                    </>
                  )}
                </span>
              </span>
            </button>
          </li>
        ))}
        {visible.length === 0 && (
          <li className="px-3 py-6 text-center text-xs text-muted-foreground max-lg:flex-1">
            No decisions in this filter.
          </li>
        )}
      </ul>

      <p
        aria-live="polite"
        className="flex h-[53px] shrink-0 items-center border-t border-border px-3 text-xs text-muted-foreground tabular-nums max-lg:sr-only"
        data-slot="decision-counts"
      >
        {summarizeDecisions(items)}
      </p>
    </nav>
  );
}

function DecisionStage({
  children,
  docs,
  editOpen,
  item,
  onDecide,
  onEditToggle,
  onInspectDoc,
  onRefresh,
  onSelectDecision,
  onTriggerDrift,
}: {
  children: React.ReactNode;
  docs: ReadonlyArray<
    Readonly<{ docId: string; inBranch: boolean; path: string }>
  >;
  editOpen: boolean;
  item: ComputedDecisionItem;
  onDecide: (disposition: ReviewDisposition) => void;
  onEditToggle: () => void;
  onInspectDoc: (docId: string) => void;
  onRefresh: () => void;
  onSelectDecision: (decisionId: string) => void;
  onTriggerDrift?: () => void;
}) {
  const { decision, disposition, drift, revision, waitingOn } = item;
  const merged = disposition === 'merged';
  const [nextPrerequisite] = waitingOn;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-decision-id={decision.id}
      data-slot="decision-stage"
    >
      <div
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-4"
        key={decision.id}
      >
        <div className="flex flex-col gap-x-3 gap-y-1.5 lg:flex-row lg:items-center">
          <h3 className="min-w-0 flex-1 text-sm font-semibold text-foreground sm:text-base">
            <span className="mr-2 font-mono text-xs font-normal text-muted-foreground">
              #{decision.rank}
            </span>
            {decision.title}
          </h3>
          <div className="flex items-center gap-1.5 text-xs">
            <span
              className="min-w-0 truncate text-muted-foreground lg:hidden"
              data-slot="decision-stage-attribution"
            >
              {decision.agent} via {decision.human}
            </span>
            <span
              className={cn(
                'shrink-0 max-lg:ml-auto',
                drift
                  ? 'rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-800 dark:text-amber-300'
                  : merged
                    ? 'rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-400'
                    : 'font-mono text-muted-foreground'
              )}
              data-slot="decision-revision-badge"
              data-stale={drift ? 'true' : 'false'}
            >
              {drift
                ? 'Stale revision'
                : merged
                  ? 'Merged'
                  : `rev ${shortRevisionHash(revision.headDigest)}`}
            </span>
            {onTriggerDrift && !merged && (
              <Button
                aria-label={`Simulate live edit on ${decision.title}`}
                className="text-muted-foreground"
                data-slot="decision-trigger-drift"
                onClick={onTriggerDrift}
                size="xs"
                variant="ghost"
              >
                <RefreshCw />
                Simulate live edit
              </Button>
            )}
          </div>
        </div>

        {drift && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
            data-slot="decision-drift-banner"
            role="alert"
          >
            <div className="flex min-w-0 items-center gap-2">
              <TriangleAlert className="size-4 shrink-0" />
              <span>
                {drift === 'live-base'
                  ? 'The live document changed since this decision opened. Refresh the diff before approving.'
                  : 'The branch draft changed since this decision opened. Refresh the diff before approving.'}
              </span>
            </div>
            <Button
              data-slot="decision-refresh-revision"
              onClick={onRefresh}
              size="xs"
              variant="outline"
            >
              <RefreshCw />
              Refresh diff
            </Button>
          </div>
        )}

        {children}
      </div>

      {nextPrerequisite && disposition === 'pending' && (
        <div
          className="flex shrink-0 items-center gap-2 border-t border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground sm:px-4"
          data-slot="decision-prerequisites"
        >
          <span className="min-w-0 flex-1">
            Approve {formatRanks(waitingOn)} before approving this decision.
          </span>
        </div>
      )}

      <footer
        className="flex shrink-0 flex-col gap-2 border-t border-border bg-muted/20 px-3 py-2.5 sm:flex-row sm:items-center sm:px-4"
        data-slot="decision-footer"
      >
        <div
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground"
          data-slot="decision-docs"
        >
          <FileText className="size-3.5 shrink-0" />
          {docs.map((doc, index) => (
            <React.Fragment key={doc.docId}>
              {index > 0 && <span aria-hidden>·</span>}
              {doc.inBranch ? (
                <button
                  className="underline decoration-border underline-offset-3 hover:text-foreground hover:decoration-current"
                  onClick={() => onInspectDoc(doc.docId)}
                  title="Open in Branch files"
                  type="button"
                >
                  {doc.path}
                </button>
              ) : (
                <span>{doc.path}</span>
              )}
            </React.Fragment>
          ))}
        </div>

        <div className="flex items-center gap-1.5 max-sm:*:flex-1">
          {decision.editable && !merged && (
            <Button
              aria-pressed={editOpen}
              data-slot="decision-edit-plan"
              onClick={onEditToggle}
              size="sm"
              variant="outline"
            >
              <Pencil />
              Edit
            </Button>
          )}
          <Button
            aria-pressed={disposition === 'rejected'}
            data-slot="decision-reject"
            disabled={merged}
            onClick={() =>
              onDecide(disposition === 'rejected' ? 'pending' : 'rejected')
            }
            size="sm"
            variant={disposition === 'rejected' ? 'secondary' : 'outline'}
          >
            <X />
            {disposition === 'rejected' ? 'Rejected' : 'Reject'}
          </Button>
          {nextPrerequisite && disposition === 'pending' ? (
            <Button
              data-slot="decision-review-prerequisite"
              onClick={() => onSelectDecision(nextPrerequisite.id)}
              size="sm"
              variant="default"
            >
              Review #{nextPrerequisite.rank}
            </Button>
          ) : (
            <Button
              aria-pressed={disposition === 'approved'}
              data-slot="decision-approve"
              data-stale={drift ? 'true' : 'false'}
              disabled={drift !== null || merged || waitingOn.length > 0}
              onClick={() =>
                onDecide(disposition === 'approved' ? 'pending' : 'approved')
              }
              size="sm"
              variant={
                disposition === 'pending' && !drift && waitingOn.length === 0
                  ? 'default'
                  : 'secondary'
              }
            >
              <Check />
              {merged
                ? 'Merged'
                : disposition === 'approved'
                  ? 'Approved'
                  : 'Approve'}
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}

export function WorkspaceBranchInbox({
  actions,
  branchId,
  branchTitle,
  className,
  currentUserId = 'reviewer',
  decisions = EMPTY_DECISIONS,
  defaultComments = EMPTY_COMMENTS,
  defaultPanel = null,
  defaultRefactorQuery,
  defaultView = 'multibuffer',
  plugins,
  policy = EMPTY_POLICY,
  refactorDocs,
  snapshots,
  onActiveDecisionChange,
  onCommentsChange,
  onEditDocs,
  onMerge,
  onRebase,
  onRefreshDecision,
  onStageRefactor,
  onTriggerDecisionDrift,
}: WorkspaceBranchInboxProps) {
  const evaluation = React.useMemo(
    () => evaluateBranchWriteSet(snapshots.map(toInboxEntry), policy),
    [snapshots, policy]
  );
  const [files, setFiles] = React.useState(evaluation.files);
  const [seenEvaluation, setSeenEvaluation] = React.useState(evaluation);
  if (seenEvaluation !== evaluation) {
    setSeenEvaluation(evaluation);
    setFiles(reconcileBranchFilePins(files, evaluation.files));
  }

  const [decisionPins, setDecisionPins] = React.useState(() =>
    createInitialDecisionPins(decisions, snapshots)
  );
  const [pendingRepinIds, setPendingRepinIds] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const [landedSnapshotsById, setLandedSnapshotsById] = React.useState<
    ReadonlyMap<string, BranchInboxDocSnapshot>
  >(() => new Map());
  const [seenSnapshots, setSeenSnapshots] = React.useState(snapshots);
  if (seenSnapshots !== snapshots) {
    setSeenSnapshots(snapshots);
    if (pendingRepinIds.size > 0 && decisions.length > 0) {
      const byId = new Map(snapshots.map((snap) => [snap.docId, snap]));
      let pinsChanged = false;
      const nextPins: Record<string, DecisionPin> = { ...decisionPins };
      const remaining = new Set(pendingRepinIds);
      for (const decision of decisions) {
        if (!remaining.has(decision.id)) continue;
        const rev = computeDecisionRevision(decision, byId);
        if (!rev.parentChanged || rev.activeDocCount === 0) {
          nextPins[decision.id] = {
            headDigest: rev.headDigest,
            liveRevision: rev.liveRevision,
          };
          remaining.delete(decision.id);
          pinsChanged = true;
        }
      }
      if (pinsChanged) {
        setDecisionPins(nextPins);
        setPendingRepinIds(remaining);
      }
    }
  }

  const [selectedDecisionId, setSelectedDecisionId] = React.useState<
    string | null
  >(() => decisions[0]?.id ?? null);
  const [decisionFilter, setDecisionFilter] =
    React.useState<DecisionFilter>('all');
  const [decisionHistory, setDecisionHistory] = React.useState<
    readonly DecisionHistoryEntry[]
  >([]);
  const [editingDecisionId, setEditingDecisionId] = React.useState<
    string | null
  >(null);

  const [mode, setMode] = React.useState<InboxMode>('decisions');
  const [comments, setComments] = React.useState(defaultComments);
  const [filter, setFilter] = React.useState<InboxFilter>('all');
  const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(
    new Set()
  );
  const [panel, setPanel] = React.useState<InboxPanel | null>(defaultPanel);
  const [viewMode, setViewMode] =
    React.useState<BranchInboxViewMode>(defaultView);
  const [fenceOpen, setFenceOpen] = React.useState(false);
  const [notice, setNotice] = React.useState<InboxNotice | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [headerStore] = React.useState(createExcerptHeaderStore);
  const railRef = React.useRef<HTMLUListElement>(null);
  const multiBufferRef = React.useRef<HTMLDivElement>(null);
  const revealDocIdRef = React.useRef<string | null>(null);

  const triage = React.useMemo(
    () => triageBranchComments(comments, { status: 'open' }),
    [comments]
  );
  const { commentDocIds, requestChangeDocIds } = React.useMemo(
    () => ({
      commentDocIds: new Set(triage.comments.map((comment) => comment.docId)),
      requestChangeDocIds: new Set(
        triage.comments
          .filter((comment) => comment.decision === 'request-change')
          .map((comment) => comment.docId)
      ),
    }),
    [triage]
  );
  const visibleFiles = React.useMemo(
    () =>
      files.filter((file) => {
        if (filter === 'pending') return file.disposition === 'pending';
        if (filter === 'blocked') return file.disposition === 'blocked';
        if (filter === 'comments') return commentDocIds.has(file.docId);
        return true;
      }),
    [commentDocIds, files, filter]
  );
  const visibleDocIds = React.useMemo(
    () => new Set(visibleFiles.map((file) => file.docId)),
    [visibleFiles]
  );
  const visibleSnapshots = snapshots.filter((snap) =>
    visibleDocIds.has(snap.docId)
  );

  const tree = buildBranchFolderTree(visibleFiles);
  const order = flattenTree(tree, collapsed);
  const selected =
    files.find((file) => file.docId === selectedId) ??
    files.find((file) => file.disposition !== 'blocked') ??
    files[0] ??
    null;
  const snapshot = snapshots.find((snap) => snap.docId === selected?.docId);
  const counts = {
    approved: files.filter((file) => file.disposition === 'approved').length,
    blocked: files.filter((file) => file.disposition === 'blocked').length,
    pending: files.filter((file) => file.disposition === 'pending').length,
  };
  const defaultRefactorDocs = React.useMemo(
    () =>
      snapshots.flatMap((snap): WorkspaceRefactorDocInput[] =>
        snap.after
          ? [
              {
                cloudSafePrivate: snap.cloudSafePrivate,
                docId: snap.docId,
                document: snap.after,
                locked: snap.locked,
                lockedBlockIds: snap.lockedBlockIds,
                path: snap.path,
                readOnly: snap.readOnly,
                title: snap.title,
              },
            ]
          : []
      ),
    [snapshots]
  );

  const canEditMultiBuffer = Boolean(onEditDocs);

  const session = React.useMemo(
    () =>
      createBranchInboxMultiBuffer({
        plugins,
        renderExcerptHeader: (excerpt) => (
          <ExcerptHeaderWidget excerpt={excerpt} store={headerStore} />
        ),
      }),
    [headerStore, plugins]
  );

  useDeferredDispose(session, disposeMultiBufferSession);

  const snapshotById = React.useMemo(
    () => new Map(snapshots.map((snap) => [snap.docId, snap])),
    [snapshots]
  );
  const evidenceSnapshotsById = React.useMemo(() => {
    const merged = new Map(landedSnapshotsById);
    for (const snap of snapshots) {
      merged.set(snap.docId, snap);
    }
    return merged;
  }, [landedSnapshotsById, snapshots]);
  const fileById = React.useMemo(
    () => new Map(files.map((file) => [file.docId, file])),
    [files]
  );
  const decisionItems: readonly ComputedDecisionItem[] = React.useMemo(() => {
    const items = decisions.map((decision) => {
      const revision = computeDecisionRevision(decision, snapshotById);
      const pin = decisionPins[decision.id];
      const pinKey = `${revision.liveRevision}##${revision.headDigest}`;

      if (revision.activeDocCount === 0) {
        return {
          decision,
          disposition: 'merged' as const,
          drift: null,
          pinKey,
          revision,
        };
      }

      let drift: BranchInboxDecisionDrift = null;
      if (
        revision.parentChanged ||
        (pin && revision.liveRevision !== pin.liveRevision)
      ) {
        drift = 'live-base';
      } else if (pin && revision.headDigest !== pin.headDigest) {
        drift = 'branch-head';
      }

      const activeFiles = decision.docIds
        .map((docId) => fileById.get(docId))
        .filter((entry): entry is BranchInboxFileEntry => Boolean(entry));

      let disposition: BranchInboxDecisionDisposition;
      if (drift !== null) {
        disposition = 'pending';
      } else if (activeFiles.some((file) => file.disposition === 'rejected')) {
        disposition = 'rejected';
      } else if (
        activeFiles.length > 0 &&
        activeFiles.every((file) => file.disposition === 'approved')
      ) {
        disposition = 'approved';
      } else {
        disposition = 'pending';
      }

      return {
        decision,
        disposition,
        drift,
        pinKey,
        revision,
      };
    });
    const settledIds = new Set(
      items
        .filter(
          ({ disposition }) =>
            disposition === 'approved' || disposition === 'merged'
        )
        .map(({ decision }) => decision.id)
    );
    return items.map((item) => ({
      ...item,
      waitingOn:
        item.disposition === 'merged'
          ? []
          : decisions.filter(
              ({ id }) =>
                item.decision.dependsOn?.includes(id) && !settledIds.has(id)
            ),
    }));
  }, [decisionPins, decisions, fileById, snapshotById]);

  const { docWaitingOnById, waitingOnLabelByDocId } = React.useMemo(() => {
    const byId = new Map<string, readonly BranchInboxDecision[]>();
    const labels = new Map<string, string>();
    for (const item of decisionItems) {
      if (item.waitingOn.length === 0) continue;
      const label = `After ${formatRanks(item.waitingOn)}`;
      for (const docId of item.decision.docIds) {
        byId.set(docId, item.waitingOn);
        labels.set(docId, label);
      }
    }
    return { docWaitingOnById: byId, waitingOnLabelByDocId: labels };
  }, [decisionItems]);

  const decideDoc = React.useCallback(
    (docId: string, disposition: Exclude<BranchFileDisposition, 'blocked'>) => {
      if (disposition === 'approved') {
        const waitingOn = docWaitingOnById.get(docId);
        if (waitingOn && waitingOn.length > 0) {
          setNotice({
            message: `Approve ${formatRanks(waitingOn)} before approving this file.`,
            tone: 'error',
          });
          return;
        }
      }
      setFiles((prev) => {
        const target = prev.find((file) => file.docId === docId);
        if (!target) return prev;
        return applyFileDisposition(prev, target.docId, disposition, {
          baseRevision: target.baseRevision,
          headDigest: target.headDigest,
        });
      });
      setNotice(null);
    },
    [docWaitingOnById]
  );

  React.useEffect(() => {
    session.sync({
      files,
      onActiveDocChange: (docId) => setSelectedId(docId),
      onEditDocs,
      onEditRefused: (refusal) =>
        setNotice({
          message: REFUSAL_MESSAGE[refusal.reason],
          tone: 'error',
        }),
      readOnly: !canEditMultiBuffer,
      snapshots,
      visibleDocIds,
    });
  }, [
    canEditMultiBuffer,
    files,
    onEditDocs,
    session,
    snapshots,
    visibleDocIds,
  ]);

  React.useEffect(() => {
    const snapById = new Map(snapshots.map((snap) => [snap.docId, snap]));
    const nextEntries = new Map<string, ExcerptHeaderSnapshot>();
    for (const file of files) {
      nextEntries.set(file.docId, {
        canApprove:
          file.disposition !== 'blocked' &&
          !waitingOnLabelByDocId.has(file.docId),
        file,
        hasRequestChange: requestChangeDocIds.has(file.docId),
        isSelected: selected?.docId === file.docId,
        totalBlocks: snapById.get(file.docId)?.after?.children.length ?? 0,
        waitingOnLabel: waitingOnLabelByDocId.get(file.docId) ?? null,
      });
    }
    headerStore.publish(nextEntries, {
      onDecide: decideDoc,
      onExpand: session.expand,
      onInspectDiff: (docId) => {
        setSelectedId(docId);
        setViewMode('diff');
      },
      onMount: (docId) => {
        if (revealDocIdRef.current !== docId) return;
        revealDocIdRef.current = null;
        session.focusDoc(docId, multiBufferRef.current);
        focusFileButton(railRef.current, docId);
      },
    });
  }, [
    decideDoc,
    files,
    headerStore,
    requestChangeDocIds,
    selected?.docId,
    session,
    snapshots,
    waitingOnLabelByDocId,
  ]);

  const changeComments = (next: readonly BranchReviewComment[]) => {
    setComments(next);
    onCommentsChange?.(next);
  };
  const select = (docId: string) => {
    setSelectedId(docId);
    if (viewMode === 'multibuffer') {
      session.focusDoc(docId, multiBufferRef.current);
    }
    focusFileButton(railRef.current, docId);
  };
  const decide = (disposition: Exclude<BranchFileDisposition, 'blocked'>) => {
    if (!selected) return;
    decideDoc(selected.docId, disposition);
  };
  const onRailKeyDown = (event: React.KeyboardEvent) => {
    const step =
      event.key === 'j' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'k' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0 || order.length === 0) return;
    event.preventDefault();
    const index = order.findIndex((file) => file.docId === selected?.docId);
    const next = order[Math.min(order.length - 1, Math.max(0, index + step))];
    if (next) select(next.docId);
  };
  const copyFeedback = async () => {
    const packet = formatBranchReviewFeedback({
      branchId,
      branchTitle,
      comments,
      files,
    });
    try {
      await navigator.clipboard.writeText(packet.markdown);
      setNotice({
        message: 'Review feedback copied for the agent.',
        tone: 'success',
      });
    } catch {
      setNotice({
        message: 'Clipboard is unavailable in this browser.',
        tone: 'error',
      });
    }
  };
  const recordMergedSnapshots = (
    mergedDocIds: readonly string[],
    preMergeSnapshots: readonly BranchInboxDocSnapshot[]
  ) => {
    if (mergedDocIds.length === 0) return;
    const mergedSet = new Set(mergedDocIds);
    setLandedSnapshotsById((prev) => {
      const next = new Map(prev);
      for (const snap of preMergeSnapshots) {
        if (mergedSet.has(snap.docId)) next.set(snap.docId, snap);
      }
      return next;
    });
    if (decisions.length > 0) {
      const mergedDecisionIds = new Set(
        decisions
          .filter((d) => d.docIds.some((id) => mergedSet.has(id)))
          .map((d) => d.id)
      );
      if (mergedDecisionIds.size > 0) {
        setDecisionHistory((prev) =>
          prev.filter((entry) => !mergedDecisionIds.has(entry.decisionId))
        );
      }
    }
  };

  const rebase = async () => {
    if (!onRebase) return;
    const result = await onRebase(files);
    if (result.status === 'rebased') {
      session.history.clear();
    }
    setNotice(
      result.status === 'rebased'
        ? {
            message: 'Rebased onto live. Re-review the updated docs.',
            tone: 'success',
          }
        : { message: result.message, tone: 'error' }
    );
  };

  const decisionItemById = React.useMemo(
    () => new Map(decisionItems.map((item) => [item.decision.id, item])),
    [decisionItems]
  );
  const decisionStatusesById = React.useMemo(
    () =>
      new Map(
        decisionItems.map((item) => [item.decision.id, item.disposition])
      ),
    [decisionItems]
  );

  // Approval of a dependent decision lapses with its prerequisites, whichever
  // mode, undo or drift took them away, so a merge can never land it early.
  const lapsedDecisions = decisionItems.flatMap(({ decision, waitingOn }) => {
    const docIds = decision.docIds.filter(
      (docId) => fileById.get(docId)?.disposition === 'approved'
    );
    return waitingOn.length > 0 && docIds.length > 0
      ? [{ decision, docIds, waitingOn }]
      : [];
  });
  const [lapsed] = lapsedDecisions;
  if (lapsed) {
    const lapsedIds = new Set(
      lapsedDecisions.map(({ decision }) => decision.id)
    );
    setFiles((prev) =>
      applyDocDispositions(
        prev,
        toDocDispositionMap(
          lapsedDecisions.flatMap(({ docIds }) => docIds),
          'pending'
        )
      )
    );
    setDecisionHistory((prev) =>
      prev.filter((entry) => !lapsedIds.has(entry.decisionId))
    );
    setNotice({
      message: `"${lapsed.decision.title}" needs ${formatRanks(lapsed.waitingOn)} approved first.`,
      tone: 'error',
    });
  }

  const selectDecision = (decisionId: string) => {
    setSelectedDecisionId(decisionId);
    setEditingDecisionId(null);
    setNotice(null);
    onActiveDecisionChange?.(decisionId);
  };

  const decideDecision = (decisionId: string, next: ReviewDisposition) => {
    const item = decisionItemById.get(decisionId);
    if (!item || item.disposition === 'merged') return;
    if (item.disposition === next && item.drift === null) return;

    const activeFiles = item.decision.docIds.flatMap((docId) => {
      const file = fileById.get(docId);
      return file ? [file] : [];
    });
    if (
      next === 'approved' &&
      activeFiles.some((file) => file.disposition === 'blocked')
    ) {
      setNotice({
        message: 'Blocked files in this decision cannot be approved.',
        tone: 'error',
      });
      return;
    }

    const previousDispositions: Record<string, ReviewDisposition> = {};
    for (const file of activeFiles) {
      if (file.disposition !== 'blocked') {
        previousDispositions[file.docId] = file.disposition;
      }
    }

    setFiles((prev) =>
      applyDocDispositions(
        prev,
        toDocDispositionMap(item.decision.docIds, next),
        true
      )
    );
    setDecisionHistory((prev) => [
      ...prev,
      { decisionId, pinKey: item.pinKey, previousDispositions },
    ]);
    setNotice(null);
  };

  const undoLastDecision = () => {
    const entry = decisionHistory.at(-1);
    const item = entry && decisionItemById.get(entry.decisionId);
    if (!entry || !item) return;

    selectDecision(entry.decisionId);
    const restoresApproval = Object.values(entry.previousDispositions).includes(
      'approved'
    );
    if (
      restoresApproval &&
      (item.drift !== null || entry.pinKey !== item.pinKey)
    ) {
      setDecisionHistory((prev) =>
        prev.filter(({ decisionId }) => decisionId !== entry.decisionId)
      );
      setFiles((prev) =>
        applyDocDispositions(
          prev,
          toDocDispositionMap(item.decision.docIds, 'pending')
        )
      );
      setNotice({
        message:
          'Revision changed since that decision. Refresh the diff before approving.',
        tone: 'error',
      });
      return;
    }

    setFiles((prev) =>
      applyDocDispositions(prev, entry.previousDispositions, true)
    );
    setDecisionHistory((prev) => prev.slice(0, -1));
  };

  const refreshDecision = async (decisionId: string) => {
    const item = decisionItemById.get(decisionId);
    if (!item || item.disposition === 'merged') return;

    setFiles((prev) =>
      applyDocDispositions(
        prev,
        toDocDispositionMap(item.decision.docIds, 'pending')
      )
    );
    setDecisionHistory((prev) =>
      prev.filter((entry) => entry.decisionId !== decisionId)
    );

    if (item.revision.parentChanged && onRefreshDecision) {
      session.history.clear();
      setPendingRepinIds((prev) => new Set(prev).add(decisionId));
      const result = await onRefreshDecision(item.decision);
      if (result && result.status !== 'rebased') {
        setNotice({ message: result.message, tone: 'error' });
        return;
      }
    } else {
      setDecisionPins((prev) => ({
        ...prev,
        [decisionId]: {
          headDigest: item.revision.headDigest,
          liveRevision: item.revision.liveRevision,
        },
      }));
    }

    setNotice({
      message: `Refreshed "${item.decision.title}" to the latest revision.`,
      tone: 'success',
    });
  };

  const updateDecisionDoc = (
    decisionId: string,
    docId: string,
    nextDoc: DocumentJSON,
    options?: Readonly<{ notice?: string; rePin?: boolean }>
  ) => {
    const currentSnap = snapshotById.get(docId);
    const changed =
      !currentSnap || digestBranchDocument(nextDoc) !== currentSnap.headDigest;
    if (options?.rePin && changed) {
      setPendingRepinIds((prev) => new Set(prev).add(decisionId));
    }
    setFiles((prev) => applyFileDisposition(prev, docId, 'pending'));
    setDecisionHistory((prev) =>
      prev.filter((entry) => entry.decisionId !== decisionId)
    );
    onEditDocs?.({ [docId]: nextDoc });
    setEditingDecisionId(null);
    if (options?.notice) {
      setNotice({ message: options.notice, tone: 'success' });
    }
  };
  const handleStageRefactor =
    onEditDocs || onStageRefactor
      ? (plan: WorkspaceRefactorPlan) => {
          if (onEditDocs) {
            session.stageRefactor(plan);
          } else {
            onStageRefactor?.(plan);
          }
          setNotice({
            message: `Staged ${plan.totalMatches} replacements into the branch. Changed docs need review again.`,
            tone: 'success',
          });
        }
      : undefined;

  const inboxRef = React.useRef<HTMLDivElement>(null);
  const activeDecisionItem =
    decisionItemById.get(selectedDecisionId ?? '') ?? decisionItems.at(0);
  const hasDecisions = activeDecisionItem !== undefined;
  const showFiles = !hasDecisions || mode === 'files';

  useGlobalHistoryShortcuts({
    enabled: !busy && (canEditMultiBuffer || !showFiles),
    scope: inboxRef,
    target: showFiles
      ? session.history
      : {
          canRedo: () => false,
          canUndo: () => decisionHistory.length > 0,
          redo: () => false,
          undo: undoLastDecision,
        },
  });

  const togglePanel = (next: InboxPanel) =>
    setPanel(panel === next ? null : next);
  const inspectDoc = (docId: string) => {
    setFenceOpen(false);
    if (showFiles) {
      select(docId);
      return;
    }
    const file = files.find((item) => item.docId === docId);
    // A blocked doc has no excerpt to scroll to.
    revealDocIdRef.current = file?.disposition === 'blocked' ? null : docId;
    flushSync(() => {
      setFilter('all');
      setSelectedId(docId);
      setViewMode('multibuffer');
      setMode('files');
      setNotice(null);
    });
    focusFileButton(railRef.current, docId);
  };

  const approvedDecisions = decisionItems.filter(
    (item) => item.disposition === 'approved'
  );
  const mergeCount = showFiles ? counts.approved : approvedDecisions.length;
  const merge = async () => {
    if (!onMerge) return;
    const decisionDocIds = new Set(
      approvedDecisions.flatMap((item) => item.decision.docIds)
    );
    const mergeFiles = showFiles
      ? files
      : files.map((file) =>
          file.disposition === 'approved' && !decisionDocIds.has(file.docId)
            ? { ...file, disposition: 'pending' as const }
            : file
        );
    setBusy(true);
    try {
      const result = await onMerge(mergeFiles);
      if (result.status === 'merged') {
        recordMergedSnapshots(result.mergedDocIds, snapshots);
        const docs = result.mergedDocIds.length;
        const mergedDecisions = approvedDecisions.filter((item) =>
          item.decision.docIds.some((id) => result.mergedDocIds.includes(id))
        ).length;
        setNotice({
          message: showFiles
            ? `Merged ${docs} approved ${docs === 1 ? 'doc' : 'docs'} in one commit.`
            : `Merged ${countLabel(mergedDecisions, 'approved decision')} (${countLabel(docs, 'doc')}) in one commit.`,
          tone: 'success',
        });
      } else if (result.status === 'empty') {
        setNotice({
          message: 'Approve at least one doc first.',
          tone: 'error',
        });
      } else {
        setNotice({
          message: result.message,
          rebase: result.status === 'rebase-required',
          tone: 'error',
        });
      }
    } finally {
      setBusy(false);
    }
  };
  const mergeButton = (
    <Button
      className={cn(
        hasDecisions &&
          'max-lg:col-span-full max-lg:row-start-3 max-lg:w-full lg:ml-auto'
      )}
      disabled={busy || mergeCount === 0 || !onMerge}
      onClick={() => void merge()}
      size="sm"
      variant={
        !showFiles && activeDecisionItem.disposition === 'pending'
          ? 'outline'
          : 'default'
      }
    >
      <GitBranch />
      <span>Merge approved ({mergeCount})</span>
    </Button>
  );

  const hidePrivate =
    selected?.disposition === 'blocked' && selected.cloudSafePrivate;
  const showSingleDiff =
    viewMode === 'diff' || selected?.changeKind === 'deleted';
  const commentTarget = showFiles
    ? selected
    : (activeDecisionItem.decision.docIds
        .map((docId) => fileById.get(docId))
        .find(Boolean) ?? null);
  const commentsPanel = panel === 'comments' && (
    <CommentsPanel
      className={cn(
        hasDecisions &&
          'overflow-y-auto max-lg:order-first max-lg:max-h-72 max-lg:shrink-0 lg:w-72 lg:shrink-0 lg:border-b-0 lg:border-l'
      )}
      comments={comments}
      currentUserId={currentUserId}
      focusDoc={commentTarget?.disposition === 'blocked' ? null : commentTarget}
      onChange={changeComments}
      onSelectDoc={inspectDoc}
    />
  );

  return (
    <div
      className={cn(
        'flex min-h-[560px] w-full flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs',
        className
      )}
      data-slot="workspace-branch-inbox"
      ref={inboxRef}
    >
      <header
        className={cn(
          'shrink-0 items-center gap-2 border-b border-border px-3 py-2',
          hasDecisions
            ? 'grid grid-cols-[minmax(0,1fr)_auto_auto] lg:flex'
            : 'flex flex-wrap'
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-semibold">
            {branchTitle ?? branchId}
          </span>
          {!hasDecisions && (
            <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
              {counts.approved} approved · {counts.pending} pending
            </span>
          )}
        </div>
        {hasDecisions && (
          <div
            aria-label="Review mode"
            className="inline-flex shrink-0 items-center justify-self-start rounded-md border border-border bg-muted/40 p-0.5 max-lg:col-span-2 max-lg:col-start-1 max-lg:row-start-2"
            data-slot="branch-inbox-mode"
            role="group"
          >
            {(
              [
                ['decisions', 'Decisions', decisionItems.length],
                ['files', 'Branch files', files.length],
              ] as const
            ).map(([value, label, count]) => (
              <button
                aria-pressed={mode === value}
                className="rounded-xs px-2 py-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-2xs"
                key={value}
                onClick={() => {
                  setMode(value);
                  setNotice(null);
                }}
                type="button"
              >
                {label} ({count})
              </button>
            ))}
          </div>
        )}
        {counts.blocked > 0 && (
          <button
            aria-expanded={fenceOpen}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full border border-destructive/25 bg-destructive/10 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-destructive hover:bg-destructive/15',
              hasDecisions &&
                'max-lg:col-start-3 max-lg:row-start-2 max-lg:justify-self-end'
            )}
            data-slot="branch-inbox-fence"
            onClick={() => setFenceOpen(!fenceOpen)}
            title={`${counts.blocked} blocked by write set`}
            type="button"
          >
            <Lock className="size-3 shrink-0" />
            {hasDecisions ? (
              counts.blocked === 1 ? (
                <>
                  <span className="hidden sm:inline">
                    {fileName(
                      files.find((f) => f.disposition === 'blocked')?.path ??
                        '1 file'
                    )}{' '}
                    blocked
                  </span>
                  <span className="sm:hidden">1 blocked</span>
                </>
              ) : (
                <>
                  {counts.blocked} blocked
                  <span className="hidden sm:inline"> files</span>
                </>
              )
            ) : (
              `${counts.blocked} blocked by write set`
            )}
          </button>
        )}
        {hasDecisions && mergeCount > 0 && mergeButton}
        <div
          className={cn(
            'flex items-center gap-1',
            !(hasDecisions && mergeCount > 0) && 'lg:ml-auto',
            !hasDecisions && 'ml-auto flex-wrap',
            hasDecisions &&
              (showFiles
                ? 'max-lg:col-span-full max-lg:row-start-4'
                : 'max-lg:col-start-3 max-lg:row-start-1')
          )}
        >
          {!showFiles && (
            <Button
              aria-label="Undo last decision"
              data-slot="decision-undo-last"
              disabled={busy || decisionHistory.length === 0}
              onClick={undoLastDecision}
              size="sm"
              variant="ghost"
            >
              <Undo2 />
              <span className="hidden lg:inline">Undo</span>
            </Button>
          )}
          {showFiles && canEditMultiBuffer && (
            <MultiBufferUndoControls
              onNotice={setNotice}
              history={session.history}
            />
          )}
          {showFiles && (
            <Button
              aria-label="Find & Replace"
              aria-pressed={panel === 'refactor'}
              onClick={() => togglePanel('refactor')}
              size="sm"
              variant={panel === 'refactor' ? 'secondary' : 'ghost'}
            >
              <Search />
              <span
                className={cn(
                  'hidden',
                  hasDecisions ? 'xl:inline' : 'sm:inline'
                )}
              >
                Find &amp; Replace
              </span>
            </Button>
          )}
          <Button
            aria-label={`Comments (${triage.openCount})`}
            aria-pressed={panel === 'comments'}
            onClick={() => togglePanel('comments')}
            size="sm"
            variant={panel === 'comments' ? 'secondary' : 'ghost'}
          >
            <MessageSquareText />
            <span className="tabular-nums">{triage.openCount}</span>
          </Button>
          {showFiles && (
            <Button
              aria-label="Copy feedback"
              onClick={copyFeedback}
              size="sm"
              variant="ghost"
            >
              <ClipboardCopy />
              {!hasDecisions && (
                <span className="hidden md:inline">Copy feedback</span>
              )}
            </Button>
          )}
          {actions}
          {!hasDecisions && mergeButton}
        </div>
      </header>

      {fenceOpen && (
        <ul className="flex shrink-0 flex-col gap-1 border-b border-border bg-destructive/5 px-3 py-2 text-xs">
          {evaluation.violations.map((violation) => (
            <li className="flex items-start gap-2" key={violation.docId}>
              <Lock className="mt-px size-3.5 shrink-0 text-destructive" />
              <span className="min-w-0 flex-1">{violation.message}</span>
              <Button
                onClick={() => inspectDoc(violation.docId)}
                size="xs"
                variant="outline"
              >
                Inspect
              </Button>
            </li>
          ))}
        </ul>
      )}
      {showFiles && panel === 'refactor' && (
        <RefactorPanel
          docs={refactorDocs ?? defaultRefactorDocs}
          initialQuery={defaultRefactorQuery}
          onStage={handleStageRefactor}
        />
      )}
      {!hasDecisions && commentsPanel}
      {notice && (
        <div
          aria-live="polite"
          className={cn(
            'flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs',
            notice.tone === 'success'
              ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
          )}
          data-slot="branch-inbox-notice"
          role="status"
        >
          <span className="flex-1">{notice.message}</span>
          {notice.rebase && onRebase && (
            <Button onClick={rebase} size="xs" variant="outline">
              <RefreshCw />
              Rebase
            </Button>
          )}
        </div>
      )}

      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          hasDecisions ? 'lg:flex-row' : 'md:flex-row'
        )}
      >
        {showFiles ? (
          <>
            <nav
              aria-label="Branch files"
              className="flex shrink-0 flex-col gap-2 border-b border-border p-2 md:w-64 md:border-r md:border-b-0"
            >
              <div className="flex items-center gap-0.5" role="tablist">
                {FILTERS.map(([value, label]) => (
                  <button
                    aria-selected={filter === value}
                    className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-selected:bg-accent aria-selected:font-medium aria-selected:text-foreground"
                    key={value}
                    onClick={() => setFilter(value)}
                    role="tab"
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <ul
                className="flex max-h-48 flex-col overflow-y-auto md:max-h-none"
                ref={railRef}
              >
                <FolderBranch
                  collapsed={collapsed}
                  depth={0}
                  node={tree}
                  onKeyDown={onRailKeyDown}
                  onSelect={select}
                  onToggle={(path) =>
                    setCollapsed((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(path)) next.add(path);
                      return next;
                    })
                  }
                  requestChangeDocIds={requestChangeDocIds}
                  selectedDocId={selected?.docId ?? null}
                  waitingOnLabelByDocId={waitingOnLabelByDocId}
                />
                {visibleFiles.length === 0 && (
                  <li className="px-2 py-3 text-xs text-muted-foreground">
                    No files here.
                  </li>
                )}
              </ul>
              {(hidePrivate || showSingleDiff) && (
                <Button
                  className="mt-auto hidden md:inline-flex"
                  disabled={counts.pending === 0}
                  onClick={() =>
                    setFiles(decideAllBranchFiles(files, 'approved'))
                  }
                  size="xs"
                  variant="ghost"
                >
                  Approve all allowed
                </Button>
              )}
            </nav>

            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              {selected && snapshot ? (
                <>
                  {hidePrivate || showSingleDiff ? (
                    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <MiddleTruncate className="font-mono text-sm">
                        {selected.path}
                      </MiddleTruncate>
                      <span className="text-xs tabular-nums">
                        <span className="text-emerald-700 dark:text-emerald-400">
                          +{selected.addedCount}
                        </span>{' '}
                        <span className="text-destructive">
                          -{selected.removedCount}
                        </span>
                      </span>
                      <div className="ml-auto flex flex-wrap items-center gap-1">
                        <div
                          aria-label="Review view mode"
                          className="mr-1 inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
                          data-slot="branch-inbox-view-mode"
                          role="group"
                        >
                          <button
                            aria-pressed={viewMode === 'multibuffer'}
                            className="inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-2xs"
                            onClick={() => setViewMode('multibuffer')}
                            type="button"
                          >
                            <Layers className="size-3" />
                            Excerpts
                          </button>
                          <button
                            aria-pressed={viewMode === 'diff'}
                            className="inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-2xs"
                            onClick={() => setViewMode('diff')}
                            type="button"
                          >
                            <Columns2 className="size-3" />
                            Diff
                          </button>
                        </div>
                        <Button
                          disabled={
                            selected.disposition === 'blocked' ||
                            (selected.disposition !== 'approved' &&
                              waitingOnLabelByDocId.has(selected.docId))
                          }
                          onClick={() =>
                            decide(
                              selected.disposition === 'approved'
                                ? 'pending'
                                : 'approved'
                            )
                          }
                          size="sm"
                          variant={
                            selected.disposition === 'approved'
                              ? 'secondary'
                              : 'default'
                          }
                        >
                          <Check />
                          {selected.disposition === 'approved'
                            ? 'Approved'
                            : 'Approve'}
                        </Button>
                        <Button
                          disabled={selected.disposition === 'blocked'}
                          onClick={() =>
                            decide(
                              selected.disposition === 'rejected'
                                ? 'pending'
                                : 'rejected'
                            )
                          }
                          size="sm"
                          variant={
                            selected.disposition === 'rejected'
                              ? 'secondary'
                              : 'ghost'
                          }
                        >
                          <X />
                          {selected.disposition === 'rejected'
                            ? 'Rejected'
                            : 'Reject'}
                        </Button>
                        <Button
                          disabled={selected.disposition === 'blocked'}
                          onClick={() => {
                            decide('pending');
                            setPanel('comments');
                          }}
                          size="sm"
                          variant="ghost"
                        >
                          Request changes
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                      <Layers className="size-4 shrink-0 text-muted-foreground" />
                      <span className="text-xs font-medium text-muted-foreground tabular-nums">
                        Live branch editor (
                        {
                          visibleSnapshots.filter(
                            (snap) =>
                              snap.after &&
                              !isPrivateDoc(snap, fileById.get(snap.docId))
                          ).length
                        }{' '}
                        {visibleSnapshots.filter(
                          (snap) =>
                            snap.after &&
                            !isPrivateDoc(snap, fileById.get(snap.docId))
                        ).length === 1
                          ? 'excerpt'
                          : 'excerpts'}
                        )
                      </span>
                      <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        <div
                          aria-label="Review view mode"
                          className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5"
                          data-slot="branch-inbox-view-mode"
                          role="group"
                        >
                          <button
                            aria-pressed
                            className="inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-2xs"
                            onClick={() => setViewMode('multibuffer')}
                            type="button"
                          >
                            <Layers className="size-3" />
                            Excerpts
                          </button>
                          <button
                            aria-pressed={false}
                            className="inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-2xs"
                            onClick={() => setViewMode('diff')}
                            type="button"
                          >
                            <Columns2 className="size-3" />
                            Diff
                          </button>
                        </div>
                        <Button
                          disabled={counts.pending === 0}
                          onClick={() =>
                            setFiles(decideAllBranchFiles(files, 'approved'))
                          }
                          size="sm"
                          variant={counts.pending > 0 ? 'default' : 'outline'}
                        >
                          <Check />
                          Approve all allowed
                        </Button>
                      </div>
                    </div>
                  )}
                  {selected.disposition === 'blocked' && (
                    <p className="flex items-start gap-2 border-b border-border bg-amber-500/8 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                      <Lock className="mt-px size-3.5 shrink-0" />
                      {selected.blockReason} This file can't be approved or
                      merged.
                    </p>
                  )}
                  {showSingleDiff &&
                    selected.disposition !== 'blocked' &&
                    selected.disposition !== 'approved' &&
                    waitingOnLabelByDocId.has(selected.docId) && (
                      <p className="flex items-start gap-2 border-b border-border bg-amber-500/8 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                        <Lock className="mt-px size-3.5 shrink-0" />
                        Approve{' '}
                        {formatRanks(
                          docWaitingOnById.get(selected.docId) ?? []
                        )}{' '}
                        before approving this file.
                      </p>
                    )}
                  {hidePrivate ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
                      <Lock className="size-5" />
                      Content hidden. Private documents never render in branch
                      review.
                    </div>
                  ) : showSingleDiff ? (
                    <DocumentDiff
                      after={snapshot.after ?? EMPTY_DOC}
                      afterLabel="Branch"
                      before={snapshot.before ?? EMPTY_DOC}
                      beforeLabel="Live"
                      className="min-h-0 flex-1 p-3"
                      key={`${selected.docId}:${selected.headDigest}`}
                      plugins={plugins}
                    />
                  ) : (
                    <BranchMultiBufferSurface
                      containerRef={multiBufferRef}
                      readOnly={!canEditMultiBuffer}
                      session={session}
                    />
                  )}
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
                  Nothing left to review on this branch.
                </div>
              )}
            </main>
          </>
        ) : (
          <>
            <DecisionQueue
              activeId={activeDecisionItem.decision.id}
              filter={decisionFilter}
              items={decisionItems}
              onFilterChange={setDecisionFilter}
              onSelect={selectDecision}
            />
            <DecisionStage
              docs={activeDecisionItem.decision.docIds.map((docId) => ({
                docId,
                inBranch: fileById.has(docId),
                path: evidenceSnapshotsById.get(docId)?.path ?? docId,
              }))}
              editOpen={editingDecisionId === activeDecisionItem.decision.id}
              item={activeDecisionItem}
              onDecide={(next) =>
                decideDecision(activeDecisionItem.decision.id, next)
              }
              onEditToggle={() =>
                setEditingDecisionId((current) =>
                  current ? null : activeDecisionItem.decision.id
                )
              }
              onInspectDoc={inspectDoc}
              onRefresh={() => refreshDecision(activeDecisionItem.decision.id)}
              onSelectDecision={selectDecision}
              onTriggerDrift={
                onTriggerDecisionDrift &&
                (() => {
                  setNotice(null);
                  onTriggerDecisionDrift(activeDecisionItem.decision.id);
                })
              }
            >
              {activeDecisionItem.decision.renderEvidence({
                comments,
                decision: activeDecisionItem.decision,
                disposition: activeDecisionItem.disposition,
                drift: activeDecisionItem.drift,
                editOpen: editingDecisionId === activeDecisionItem.decision.id,
                onCloseEdit: () => setEditingDecisionId(null),
                onUpdateDoc: (docId, nextDoc, options) =>
                  updateDecisionDoc(
                    activeDecisionItem.decision.id,
                    docId,
                    nextDoc,
                    options
                  ),
                snapshotsById: evidenceSnapshotsById,
                statusesById: decisionStatusesById,
                waitingOn: activeDecisionItem.waitingOn,
              })}
            </DecisionStage>
          </>
        )}
        {hasDecisions && commentsPanel}
      </div>
    </div>
  );
}

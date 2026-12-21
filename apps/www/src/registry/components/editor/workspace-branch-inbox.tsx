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
  ListChecks,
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
import {
  canonicalDocumentDigest,
  createEditor as createCoreEditor,
  type Decoration,
  type DecorationSource,
  defineLens,
  type Editor as CoreEditor,
  type EditorDocumentValue,
  HistoryPlugin,
  type PluginReference,
  type ReadElement,
} from 'platejs';
import {
  createEditor as createReactEditor,
  definePlugin,
  EditorContent,
  EditorRoot,
  hiddenBoundaries,
  nestedRoots,
  overlays,
  type Editor as ReactEditor,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import {
  createWorkspace,
  type DocId,
  type DocSummaryInput,
  extractPlateDocProjection,
  parseDocId,
  type Workspace,
  createWorkspaceBranch,
  createWorkspaceUndoManager,
  type WorkspaceBranch,
  type WorkspaceUndoManager,
  createMultiBuffer,
  type ExcerptInput,
  type ExcerptRange,
  type MultiBuffer,
  type MultiBufferEditRefusal,
  type MultiBufferExcerpt,
  WORKSPACE_MULTIBUFFER_ORIGIN,
} from 'platejs/workspace';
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
} from 'platejs/workspace/branch-inbox';
import {
  createMultiBufferDecorationSource,
  resolveMultiBufferAnchorTarget,
  useMultiBuffer,
} from 'platejs/workspace/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { DocumentDiff } from '@/registry/components/editor/diff';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

/** One changed document in a workspace branch, as the inbox reviews it. */
export interface BranchInboxDocSnapshot {
  /** Branch head. `null` when the branch deletes the document. */
  readonly after: EditorDocumentValue | null;
  readonly baseRevision?: string;
  /** Live base. `null` when the branch creates the document. */
  readonly before: EditorDocumentValue | null;
  readonly changeKind: BranchDocChangeKind;
  readonly cloudSafePrivate?: boolean;
  readonly docId: string;
  readonly headDigest?: string;
  readonly liveRevision?: string;
  readonly locked?: boolean;
  readonly lockedBlockIds?: readonly string[];
  readonly parentChanged?: boolean;
  readonly path: string;
  readonly readOnly?: boolean;
  /** Summary a created document lands with. */
  readonly summary?: DocSummaryInput;
  readonly title: string;
}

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
  | 'accepted'
  | 'merged'
  | 'pending'
  | 'rejected';

export type BranchInboxDecisionDrift = 'branch-head' | 'live-base' | null;

export interface BranchInboxDecisionEvidenceContext {
  readonly blockedFiles: readonly BranchInboxFileEntry[];
  readonly comments: readonly BranchReviewComment[];
  readonly decision: BranchInboxDecision;
  readonly disposition: BranchInboxDecisionDisposition;
  readonly drift: BranchInboxDecisionDrift;
  readonly editOpen: boolean;
  readonly onCloseEdit: () => void;
  readonly onUpdateDoc: (
    docId: string,
    next: EditorDocumentValue,
    options?: Readonly<{ notice?: string; rePin?: boolean }>
  ) => void;
  readonly snapshotsById: ReadonlyMap<string, BranchInboxDocSnapshot>;
  readonly statusesById: ReadonlyMap<string, BranchInboxDecisionDisposition>;
}

export interface BranchInboxDecision {
  readonly agent: string;
  readonly docIds: readonly string[];
  readonly editable?: boolean;
  readonly evidenceIcon?: React.ReactNode;
  readonly evidenceLabel: string;
  readonly human: string;
  readonly id: string;
  readonly primaryPath: string;
  readonly rank: number;
  readonly rankingReason: string;
  readonly renderEvidence: (
    context: BranchInboxDecisionEvidenceContext
  ) => React.ReactNode;
  readonly title: string;
}

export interface WorkspaceBranchInboxProps {
  branchId: string;
  /** Trailing toolbar content, such as a start-over button. */
  actions?: React.ReactNode;
  branchTitle?: string;
  className?: string;
  currentUserId?: string;
  /** Optional ranked agent decision queue unified with the branch file state machine. */
  decisions?: readonly BranchInboxDecision[];
  defaultComments?: readonly BranchReviewComment[];
  defaultPanel?: InboxPanel | null;
  defaultRefactorQuery?: Partial<WorkspaceRefactorQuery>;
  /** Initial main-pane mode (`'multibuffer'` live excerpts by default). */
  defaultView?: BranchInboxViewMode;
  /** Plugins installed on the composite MultiBuffer editor and `<DocumentDiff>`. */
  plugins?: readonly PluginReference[];
  policy?: BranchWriteSetPolicy;
  /** Docs the find/replace panel scans. Defaults to every branch head. */
  refactorDocs?: readonly WorkspaceRefactorDocInput[];
  snapshots: readonly BranchInboxDocSnapshot[];
  onCommentsChange?: (comments: readonly BranchReviewComment[]) => void;
  /** Called with updated branch heads after MultiBuffer edits, workspace undo/redo, or staged refactors. */
  onEditDocs?: (updates: Readonly<Record<string, EditorDocumentValue>>) => void;
  onMerge?: (
    files: readonly BranchInboxFileEntry[]
  ) => Promise<SelectiveBranchMergeResult> | SelectiveBranchMergeResult;
  onRebase?: (
    files: readonly BranchInboxFileEntry[]
  ) => Promise<RebaseApprovedResult> | RebaseApprovedResult;
  /** Called when a decision with live-base drift clicks Refresh diff to rebase onto live. */
  onRefreshDecision?: (decision: BranchInboxDecision) => void;
  onStageRefactor?: (plan: WorkspaceRefactorPlan) => void;
  /** Optional host action beside the decision revision badge (e.g. simulating a live edit). */
  onTriggerDecisionDrift?: (decisionId: string) => string | null | undefined;
}

export interface CreateBranchInboxMultiBufferOptions {
  readonly author?: string;
  readonly onActiveDocChange?: (docId: string) => void;
  readonly onEditDocs?: (
    updates: Readonly<Record<string, EditorDocumentValue>>
  ) => void;
  readonly onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  readonly plugins?: readonly PluginReference[];
  readonly readOnly?: boolean;
  readonly renderExcerptHeader?: (
    excerpt: MultiBufferExcerpt
  ) => React.ReactNode;
}

export interface BranchInboxMultiBufferSyncInput {
  readonly files: readonly BranchInboxFileEntry[];
  readonly onActiveDocChange?: (docId: string) => void;
  readonly onEditDocs?: (
    updates: Readonly<Record<string, EditorDocumentValue>>
  ) => void;
  readonly onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  readonly readOnly?: boolean;
  readonly snapshots: readonly BranchInboxDocSnapshot[];
}

export interface BranchInboxMultiBuffer {
  readonly decorations: ReadonlyArray<
    DecorationSource<ReactEditor, React.ReactNode>
  >;
  readonly diffDecorations: DecorationSource<ReactEditor, React.ReactNode>;
  readonly dispose: () => void;
  readonly excerptDecorations: DecorationSource<ReactEditor, React.ReactNode>;
  readonly focusDoc: (docId: string, container?: HTMLElement | null) => boolean;
  readonly getRawDocId: (workspaceDocId: DocId) => string;
  readonly multiBuffer: MultiBuffer;
  readonly stageRefactor: (plan: WorkspaceRefactorPlan) => readonly string[];
  readonly sync: (input: BranchInboxMultiBufferSyncInput) => void;
  readonly undoManager: WorkspaceUndoManager;
  readonly workspace: Workspace;
}

type InboxPanel = 'comments' | 'refactor';
type InboxFilter = 'all' | 'blocked' | 'comments' | 'pending';
type BlockDiffStatus = 'added' | 'locked' | 'modified';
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
}

const BRANCH_INBOX_SYNC_ORIGIN = 'branch-inbox-sync';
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
const EMPTY_DOC: EditorDocumentValue = {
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

const isPrivateDoc = (
  snap: BranchInboxDocSnapshot,
  file?: BranchInboxFileEntry
) =>
  snap.cloudSafePrivate === true ||
  file?.cloudSafePrivate === true ||
  file?.violationCode === 'cloud-safe-private';

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const prop = (value as Record<string, unknown>)[key];
      if (prop !== undefined) out[key] = canonicalizeValue(prop);
    }
    return out;
  }
  return value;
};

/** Stable canonical digest of a document's content, used to pin reviews. */
export function digestBranchDocument(doc: EditorDocumentValue | null): string {
  return doc
    ? canonicalDocumentDigest(canonicalizeValue(doc) as EditorDocumentValue)
    : 'none';
}

const readProperty = (
  summary: DocSummaryInput | null | undefined,
  key: string
) => summary?.properties?.[key];

/**
 * Reads every staged create, delete and modification of `branch` into inbox
 * snapshots. Documents whose branch head already landed in the live workspace
 * drop out, so the inbox only lists work that still needs a decision.
 */
export function readBranchInboxSnapshots({
  branch,
  createdSummaries = {},
  workspace,
}: Readonly<{
  branch: WorkspaceBranch;
  createdSummaries?: Readonly<Record<string, DocSummaryInput>>;
  workspace: Workspace;
}>): readonly BranchInboxDocSnapshot[] {
  const diff = branch.diff();
  const snapshots: BranchInboxDocSnapshot[] = [];
  const describe = (docId: DocId, summary: DocSummaryInput | null) => {
    const path = readProperty(summary, 'path');
    return {
      cloudSafePrivate: readProperty(summary, 'cloudSafePrivate') === true,
      docId,
      locked: readProperty(summary, 'locked') === true,
      path: typeof path === 'string' ? path : `${docId}.md`,
      title: summary?.title ?? docId,
    };
  };
  const liveValue = (docId: DocId) =>
    workspace.doc(docId).editor()?.read.value() ?? null;

  for (const docId of diff.created) {
    const live = workspace.doc(docId).snapshot();
    if (live.status === 'ready') continue;
    const after = branch.doc(docId).read.value();
    const summary = createdSummaries[docId] ?? null;
    snapshots.push({
      ...describe(docId, summary),
      after,
      baseRevision: 'new',
      before: null,
      changeKind: 'created',
      headDigest: digestBranchDocument(after),
      liveRevision: 'none',
      parentChanged: false,
      summary: summary ?? undefined,
    });
  }
  for (const docId of diff.deleted) {
    const before = liveValue(docId);
    if (!before) continue;
    const baseRevision = digestBranchDocument(before);
    snapshots.push({
      ...describe(docId, workspace.doc(docId).summary()),
      after: null,
      baseRevision,
      before,
      changeKind: 'deleted',
      headDigest: 'deleted',
      liveRevision: baseRevision,
      parentChanged: false,
    });
  }
  for (const [docId, docDiff] of diff.modified) {
    if (docDiff.empty) continue;
    const liveRevision = digestBranchDocument(liveValue(docId));
    const headDigest = digestBranchDocument(docDiff.head);
    if (liveRevision === headDigest) continue;
    const baseDigest = digestBranchDocument(docDiff.base);
    snapshots.push({
      ...describe(docId, workspace.doc(docId).summary()),
      after: docDiff.head,
      baseRevision: docDiff.parentChanged
        ? `${baseDigest}:${liveRevision}`
        : baseDigest,
      before: docDiff.base,
      changeKind: 'modified',
      headDigest,
      liveRevision,
      parentChanged: docDiff.parentChanged,
    });
  }
  return snapshots.sort((a, b) => a.path.localeCompare(b.path));
}

const conflictDocIdsFor = (
  approvedIds: ReadonlySet<string>,
  conflicts: ReadonlyArray<Readonly<{ docId: DocId }>>
) =>
  [...new Set(conflicts.map((c) => c.docId))].filter((id) =>
    approvedIds.has(id)
  );

/**
 * Lands only the approved, non-blocked files of `sourceBranch` as one atomic
 * workspace commit. It dry-runs the source branch first and refuses to
 * overwrite documents that changed live since the branch forked. The approved
 * heads replay into a fresh cohort branch, whose merge re-checks membership,
 * locked blocks and links into documents that will not exist after the merge.
 */
export async function executeSelectiveBranchMerge({
  files,
  snapshots,
  sourceBranch,
  workspace,
}: Readonly<{
  files: readonly BranchInboxFileEntry[];
  snapshots: readonly BranchInboxDocSnapshot[];
  sourceBranch: WorkspaceBranch;
  workspace: Workspace;
}>): Promise<SelectiveBranchMergeResult> {
  const approved = files.filter((file) => file.disposition === 'approved');
  if (approved.length === 0) return { status: 'empty' };
  const approvedIds = new Set(approved.map((file) => file.docId));
  const snapshotById = new Map(snapshots.map((snap) => [snap.docId, snap]));
  const diff = sourceBranch.diff();

  const conflictIds = new Set<string>();
  for (const [docId, docDiff] of diff.modified) {
    if (approvedIds.has(docId) && docDiff.parentChanged) conflictIds.add(docId);
  }
  const dryRun = sourceBranch.merge({ dryRun: true });
  if (dryRun.status === 'conflict') {
    for (const id of conflictDocIdsFor(approvedIds, dryRun.conflicts)) {
      conflictIds.add(id);
    }
  }
  if (conflictIds.size > 0) {
    return {
      conflictDocIds: [...conflictIds].sort(),
      message: `${conflictIds.size} approved ${conflictIds.size === 1 ? 'doc changed' : 'docs changed'} live since the branch forked. Rebase before merging.`,
      status: 'rebase-required',
    };
  }
  if (
    dryRun.status === 'blocked' &&
    (!dryRun.docId || approvedIds.has(dryRun.docId))
  ) {
    return { message: dryRun.message, status: 'blocked' };
  }

  const heads = new Map<string, EditorDocumentValue>();
  for (const file of approved) {
    if (file.changeKind === 'deleted') continue;
    const head =
      file.changeKind === 'created'
        ? sourceBranch.doc(file.docId as DocId).read.value()
        : diff.modified.get(file.docId as DocId)?.head;
    if (!head || digestBranchDocument(head) !== file.headDigest) {
      return {
        message: `${file.path} changed after it was approved. Review it again.`,
        status: 'blocked',
      };
    }
    heads.set(file.docId, head);
  }

  const unlandedIds = new Set<string>();
  for (const file of files) {
    if (file.changeKind === 'created' && !approvedIds.has(file.docId)) {
      unlandedIds.add(file.docId);
    }
    if (file.changeKind === 'deleted' && approvedIds.has(file.docId)) {
      unlandedIds.add(file.docId);
    }
  }

  const cohort = createWorkspaceBranch(workspace);
  try {
    for (const file of approved) {
      const docId = file.docId as DocId;
      const head = heads.get(file.docId);
      if (file.changeKind === 'deleted') {
        cohort.delete(docId);
      } else if (file.changeKind === 'created' && head) {
        cohort.create({
          id: docId,
          initialValue: head,
          summary: snapshotById.get(file.docId)?.summary,
        });
      } else if (head) {
        const staged = await cohort.open(docId);
        staged.update.value.replace(head);
      }
    }

    const result = cohort.merge({
      validate: (staged) => {
        const stagedDiff = staged.diff();
        const touched = [
          ...stagedDiff.created,
          ...stagedDiff.deleted,
          ...stagedDiff.modified.keys(),
        ];
        const stray = touched.filter((id) => !approvedIds.has(id));
        if (stray.length > 0) {
          return {
            message: `Unapproved docs in cohort: ${stray.join(', ')}`,
            ok: false,
          };
        }
        for (const [docId, docDiff] of stagedDiff.modified) {
          const integrity = inspectLockedBlockIntegrity(
            docDiff.base,
            docDiff.head,
            snapshotById.get(docId)?.lockedBlockIds
          );
          const violation = integrity.violations[0];
          if (violation) {
            return {
              message: `Locked block "${violation.blockId}" in ${snapshotById.get(docId)?.path ?? docId} was ${violation.kind}.`,
              ok: false,
            };
          }
        }
        for (const [docId, head] of heads) {
          const projection = extractPlateDocProjection(head);
          const dangling = projection.links?.find(
            (link) => link.resolved && unlandedIds.has(link.targetId)
          );
          if (dangling && dangling.resolved) {
            return {
              message: `${snapshotById.get(docId)?.path ?? docId} links to ${snapshotById.get(dangling.targetId)?.path ?? dangling.targetId}, which will not exist after this merge.`,
              ok: false,
            };
          }
        }
        return { ok: true };
      },
    });

    if (result.status === 'merged') {
      return {
        mergedDocIds: [
          ...result.created,
          ...result.deleted,
          ...result.modified,
        ],
        status: 'merged',
      };
    }
    if (result.status === 'unchanged') {
      return { mergedDocIds: [], status: 'merged' };
    }
    if (result.status === 'conflict') {
      const ids = conflictDocIdsFor(approvedIds, result.conflicts);
      return {
        conflictDocIds: ids,
        message:
          'The live workspace moved during the merge. Rebase and try again.',
        status: 'rebase-required',
      };
    }
    return { message: result.message, status: 'blocked' };
  } finally {
    cohort.destroy();
  }
}

/**
 * Rebases `branch` onto the current live `workspace` while preserving modified
 * heads, created docs, and deleted docs. Destroys the replaced branch.
 */
export function rebaseBranchOntoLive<TEditor extends CoreEditor = CoreEditor>({
  branch,
  createdSummaries = {},
  workspace,
}: Readonly<{
  branch: WorkspaceBranch<TEditor>;
  createdSummaries?: Readonly<Record<string, DocSummaryInput>>;
  workspace: Workspace<TEditor>;
}>): WorkspaceBranch<TEditor> {
  const prevDiff = branch.diff();
  const modifiedHeads = new Map<DocId, EditorDocumentValue>();
  for (const [docId, docDiff] of prevDiff.modified) {
    modifiedHeads.set(docId, docDiff.head);
  }
  const createdDocs = prevDiff.created.map((docId) => ({
    doc: branch.doc(docId).read.value(),
    docId,
  }));
  const deletedDocIds = [...prevDiff.deleted];
  branch.destroy();

  const nextBranch = createWorkspaceBranch(workspace);
  for (const [docId, head] of modifiedHeads) {
    nextBranch.doc(docId).update.value.replace(head);
  }
  for (const { doc, docId } of createdDocs) {
    nextBranch.create({
      id: docId,
      initialValue: doc,
      summary: createdSummaries[docId],
    });
  }
  for (const docId of deletedDocIds) {
    nextBranch.delete(docId);
  }
  return nextBranch;
}

/**
 * Rebases `sourceBranch` onto the live workspace. Conflicts on rejected,
 * pending or blocked docs resolve to the live version; a conflict on an
 * approved doc stops the rebase so a person decides it.
 */
export function rebaseApprovedBranchFiles({
  files,
  sourceBranch,
}: Readonly<{
  files: readonly BranchInboxFileEntry[];
  sourceBranch: WorkspaceBranch;
}>): RebaseApprovedResult {
  const approvedIds = new Set(
    files
      .filter((file) => file.disposition === 'approved')
      .map((file) => file.docId)
  );
  const preview = sourceBranch.rebase({ dryRun: true });
  if (preview.status === 'blocked') {
    return { message: preview.message, status: 'blocked' };
  }
  if (preview.status === 'conflict') {
    const ids = conflictDocIdsFor(approvedIds, preview.conflicts);
    if (ids.length > 0) {
      return {
        conflictDocIds: ids,
        message: `Approved ${ids.length === 1 ? 'doc conflicts' : 'docs conflict'} with live edits. Resolve by hand.`,
        status: 'rebase-required',
      };
    }
  }
  const result = sourceBranch.rebase({ strategy: 'parent' });
  if (result.status === 'conflict') {
    return {
      conflictDocIds: conflictDocIdsFor(approvedIds, result.conflicts),
      message: 'Rebase hit new conflicts. Try again.',
      status: 'rebase-required',
    };
  }
  if (result.status === 'blocked') {
    return { message: result.message, status: 'blocked' };
  }
  return { rebasedDocIds: result.rebased, status: 'rebased' };
}

export interface WorkspaceBranchReviewState<
  TEditor extends CoreEditor = CoreEditor,
> {
  readonly branch: WorkspaceBranch<TEditor>;
  readonly workspace: Workspace<TEditor>;
}

/**
 * Manages live `Workspace` + `WorkspaceBranch` state, StrictMode-safe disposal,
 * snapshots, edits, selective merges, and rebases for `<WorkspaceBranchInbox>`.
 */
export function useWorkspaceBranchInbox<
  TEditor extends CoreEditor = CoreEditor,
>({
  create,
  createdSummaries,
}: Readonly<{
  create: () => WorkspaceBranchReviewState<TEditor>;
  createdSummaries?: Readonly<Record<string, DocSummaryInput>>;
}>) {
  const [review, setReview] = React.useState(create);
  const [snapshots, setSnapshots] = React.useState(() =>
    readBranchInboxSnapshots({
      branch: review.branch,
      createdSummaries,
      workspace: review.workspace,
    })
  );
  const [round, setRound] = React.useState(0);

  useDeferredDispose(review.workspace, destroyDisposable);
  useDeferredDispose(review.branch, destroyDisposable);

  const refresh = React.useCallback(
    (current: WorkspaceBranchReviewState<TEditor> = review) =>
      setSnapshots(
        readBranchInboxSnapshots({
          branch: current.branch,
          createdSummaries,
          workspace: current.workspace,
        })
      ),
    [createdSummaries, review]
  );

  const onEditDocs = React.useCallback(
    (updates: Readonly<Record<string, EditorDocumentValue>>) => {
      let changed = false;
      for (const [docId, next] of Object.entries(updates)) {
        const current = review.branch.doc(docId as DocId).read.value();
        if (digestBranchDocument(current) === digestBranchDocument(next)) {
          continue;
        }
        review.branch.doc(docId as DocId).update.value.replace(next);
        changed = true;
      }
      if (changed) refresh();
    },
    [refresh, review.branch]
  );

  const onMerge = React.useCallback(
    async (files: readonly BranchInboxFileEntry[]) => {
      const result = await executeSelectiveBranchMerge({
        files,
        snapshots,
        sourceBranch: review.branch,
        workspace: review.workspace,
      });
      refresh();
      return result;
    },
    [refresh, review.branch, review.workspace, snapshots]
  );

  const onRebase = React.useCallback(
    (files: readonly BranchInboxFileEntry[]) => {
      const result = rebaseApprovedBranchFiles({
        files,
        sourceBranch: review.branch,
      });
      refresh();
      return result;
    },
    [refresh, review.branch]
  );

  const onRefreshDecision = React.useCallback(() => {
    const nextBranch = rebaseBranchOntoLive({
      branch: review.branch,
      createdSummaries,
      workspace: review.workspace,
    });
    const nextReview = { branch: nextBranch, workspace: review.workspace };
    setReview(nextReview);
    refresh(nextReview);
  }, [createdSummaries, refresh, review.branch, review.workspace]);

  const reset = React.useCallback(() => {
    const next = create();
    setReview(next);
    refresh(next);
    setRound((current) => current + 1);
  }, [create, refresh]);

  return {
    branch: review.branch,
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
    workspace: review.workspace,
  };
}

const blockIdOf = (block: unknown): string | null =>
  typeof block === 'object' &&
  block !== null &&
  'id' in block &&
  typeof (block as { id?: unknown }).id === 'string' &&
  (block as { id: string }).id.length > 0
    ? (block as { id: string }).id
    : null;

const isLockedElement = (
  block: unknown,
  extraLockedIds?: ReadonlySet<string>
): boolean => {
  if (typeof block !== 'object' || block === null) return false;
  if ('locked' in block && (block as { locked?: unknown }).locked === true) {
    return true;
  }
  const id = blockIdOf(block);
  return id !== null && extraLockedIds?.has(id) === true;
};

const diffBranchBlocks = (
  before: EditorDocumentValue | null,
  after: EditorDocumentValue | null,
  lockedBlockIds?: readonly string[]
) => {
  const beforeChildren = before?.children ?? [];
  const afterChildren = after?.children ?? [];
  const remaining = new Map<string, number>();
  const beforeById = new Map<string, string>();
  const extraLocked = lockedBlockIds ? new Set(lockedBlockIds) : undefined;

  for (const block of beforeChildren) {
    const serialized = JSON.stringify(canonicalizeValue(block));
    remaining.set(serialized, (remaining.get(serialized) ?? 0) + 1);
    const id = blockIdOf(block);
    if (id) beforeById.set(id, serialized);
  }

  let addedCount = 0;
  const changedIndices: number[] = [];
  const statusByIndex = new Map<number, BlockDiffStatus>();
  const statusById = new Map<string, BlockDiffStatus>();

  for (let index = 0; index < afterChildren.length; index += 1) {
    const block = afterChildren[index];
    const serialized = JSON.stringify(canonicalizeValue(block));
    const id = blockIdOf(block);
    const count = remaining.get(serialized) ?? 0;

    if (count > 0) {
      remaining.set(serialized, count - 1);
      if (isLockedElement(block, extraLocked)) {
        statusByIndex.set(index, 'locked');
        if (id) statusById.set(id, 'locked');
      }
      continue;
    }

    addedCount += 1;
    changedIndices.push(index);
    const status: BlockDiffStatus =
      before === null || (id !== null && !beforeById.has(id))
        ? 'added'
        : 'modified';
    statusByIndex.set(index, status);
    if (id) statusById.set(id, status);
  }

  let removedCount = 0;
  for (const count of remaining.values()) removedCount += count;

  let excerptRange: ExcerptRange = { kind: 'full' };
  if (
    before !== null &&
    afterChildren.length > 0 &&
    changedIndices.length > 0
  ) {
    const firstIdx = changedIndices[0];
    const lastIdx = changedIndices.at(-1);
    if (firstIdx !== undefined && lastIdx !== undefined) {
      const coversAll = firstIdx <= 1 && lastIdx >= afterChildren.length - 2;
      const startBlockId = blockIdOf(afterChildren[firstIdx]);
      const endBlockId = blockIdOf(afterChildren[lastIdx]);
      if (!coversAll && startBlockId && endBlockId) {
        excerptRange = {
          contextAfter: 1,
          contextBefore: 1,
          endBlockId,
          kind: 'blocks',
          startBlockId,
        };
      }
    }
  }

  return {
    addedCount,
    excerptRange,
    hunkCount: Math.max(addedCount, removedCount),
    removedCount,
    statusById,
    statusByIndex,
  };
};

const createLockedBlockLens = (lockedBlockIds?: readonly string[]) => {
  const extraLocked = new Set(lockedBlockIds);
  const locked = (block: ReadElement) => isLockedElement(block, extraLocked);

  return defineLens({
    blocks: {
      canRemove: (block) => !locked(block),
      writable: (block) => !locked(block),
    },
    name: 'branch-inbox-locked-blocks',
  });
};

const describeMultiBufferRefusal = (refusal: MultiBufferEditRefusal) => {
  switch (refusal.reason) {
    case 'cross-excerpt-boundary': {
      return 'Edits cannot merge across separate documents in the branch.';
    }
    case 'lens-denied': {
      return 'Locked clause cannot be edited in branch review.';
    }
    case 'read-only': {
      return 'Blocked or read-only document cannot be edited.';
    }
    default: {
      return refusal.message;
    }
  }
};

/**
 * Creates a live `#16` `MultiBuffer` review session backed by an isolated
 * staging `#6` `Workspace`, `#14` `WorkspaceUndoManager`, `#4` locked-block
 * lenses, and `#5`/`#23` decorations. Private `cloudSafePrivate` docs never
 * enter the staging workspace or composite editor.
 */
export function createBranchInboxMultiBuffer(
  options: CreateBranchInboxMultiBufferOptions = {}
): BranchInboxMultiBuffer {
  const rawToWsId = new Map<string, DocId>();
  const wsToRawId = new Map<DocId, string>();
  const syncedDigests = new Map<DocId, string>();
  const snapshotByWsId = new Map<DocId, BranchInboxDocSnapshot>();
  const blockDiffByWsId = new Map<DocId, ReturnType<typeof diffBranchBlocks>>();
  const diffListeners = new Set<() => void>();

  let nextSyntheticId = 0;
  let lastExcerptKey = '';
  let lastActiveDocId: string | null = null;
  let disposed = false;
  let currentReadOnly = options.readOnly === true;
  let { onEditDocs } = options;
  let { onEditRefused } = options;
  let { onActiveDocChange } = options;

  const toWsDocId = (rawId: string): DocId => {
    const existing = rawToWsId.get(rawId);
    if (existing) return existing;
    const direct = parseDocId(rawId);
    const assigned =
      direct && !wsToRawId.has(direct)
        ? direct
        : (parseDocId(`branch-doc-${(nextSyntheticId += 1)}`) as DocId);
    rawToWsId.set(rawId, assigned);
    wsToRawId.set(assigned, rawId);
    return assigned;
  };

  const plugins = options.plugins ?? [];
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createCoreEditor({
        initialValue,
        plugins: [...plugins],
      }),
  });

  const undoManager = createWorkspaceUndoManager(workspace, {
    ignoredOrigins: [BRANCH_INBOX_SYNC_ORIGIN],
    mergeWindowMs: 400,
  });

  let excerptDecorationsRef: DecorationSource<
    ReactEditor,
    React.ReactNode
  > | null = null;
  let diffDecorationsRef: DecorationSource<
    ReactEditor,
    React.ReactNode
  > | null = null;

  const BranchInboxExcerptsPlugin = definePlugin('branchInboxExcerpts', {
    decorate: {
      observe: ({ editor, refresh }) => {
        let active = true;
        const stop =
          excerptDecorationsRef?.observe?.({ editor, refresh }) ?? (() => {});
        if (multiBuffer.excerpts().length > 0) {
          queueMicrotask(() => {
            if (active && !disposed) refresh({ nodeKeys: 'all' });
          });
        }
        return () => {
          active = false;
          stop();
        };
      },
      read: ({ editor, entry }) =>
        excerptDecorationsRef?.read({ editor, entry }) ?? [],
      static: false,
    },
  });

  const BranchInboxDiffPlugin = definePlugin('branchInboxBlockDiff', {
    decorate: {
      observe: ({ editor, refresh }) => {
        let active = true;
        const stop =
          diffDecorationsRef?.observe?.({ editor, refresh }) ?? (() => {});
        if (multiBuffer.excerpts().length > 0) {
          queueMicrotask(() => {
            if (active && !disposed) refresh({ nodeKeys: 'all' });
          });
        }
        return () => {
          active = false;
          stop();
        };
      },
      read: ({ editor, entry }) =>
        diffDecorationsRef?.read({ editor, entry }) ?? [],
      static: false,
    },
  });

  const multiBuffer = createMultiBuffer(workspace, {
    author: options.author,
    autoOpen: false,
    createEditor: ({ plugins: bridgePlugins }): ReactEditor => {
      const flatBridgePlugins: PluginReference[] = [];
      const pushPlugin = (entry: unknown) => {
        if (Array.isArray(entry)) {
          for (const nested of entry) pushPlugin(nested);
        } else if (entry && typeof entry === 'object') {
          flatBridgePlugins.push(entry);
        }
      };
      for (const entry of bridgePlugins) pushPlugin(entry);

      return createReactEditor({
        plugins: [
          ...plugins,
          HistoryPlugin.configure({ enabled: false }),
          ...flatBridgePlugins,
          BranchInboxExcerptsPlugin,
          BranchInboxDiffPlugin,
        ],
      });
    },
    onEditRefused: (refusal) => onEditRefused?.(refusal),
    origin: WORKSPACE_MULTIBUFFER_ORIGIN,
    readOnly: currentReadOnly,
    undoManager,
  });

  const notifyDiffListeners = () => {
    for (const listener of [...diffListeners]) listener();
  };

  const stopDeltaSub = workspace.subscribeDeltas((delta) => {
    if (disposed || delta.origin === BRANCH_INBOX_SYNC_ORIGIN) return;
    const updates: Record<string, EditorDocumentValue> = {};
    let changed = false;

    for (const entry of delta.entries) {
      if (entry.kind !== 'upsert' || !entry.bodyChanged) continue;
      const liveDoc = workspace.doc(entry.docId).editor()?.read.value();
      if (!liveDoc) continue;
      const digest = digestBranchDocument(liveDoc);
      syncedDigests.set(entry.docId, digest);
      const rawId = wsToRawId.get(entry.docId) ?? entry.docId;
      const prevSnap = snapshotByWsId.get(entry.docId);
      if (prevSnap) {
        snapshotByWsId.set(entry.docId, {
          ...prevSnap,
          after: liveDoc,
          headDigest: digest,
        });
        blockDiffByWsId.set(
          entry.docId,
          diffBranchBlocks(prevSnap.before, liveDoc, prevSnap.lockedBlockIds)
        );
      }
      updates[rawId] = liveDoc;
      changed = true;
    }

    if (changed) {
      notifyDiffListeners();
      onEditDocs?.(updates);
    }
  });

  const stopEditorSub = multiBuffer.editor.subscribeCommit(() => {
    if (disposed) return;
    const selection = multiBuffer.editor.read.selection();
    if (!selection || !('focus' in selection)) return;
    const blockIndex = selection.focus.path[0];
    if (typeof blockIndex !== 'number') return;
    const loc = multiBuffer.locateBlock(blockIndex);
    if (!loc) return;
    const rawId = wsToRawId.get(loc.docId) ?? loc.docId;
    if (rawId !== lastActiveDocId) {
      lastActiveDocId = rawId;
      onActiveDocChange?.(rawId);
    }
  });

  const excerptDecorations = createMultiBufferDecorationSource(multiBuffer, {
    id: 'branch-inbox-excerpts',
    renderExcerptHeader: options.renderExcerptHeader,
  });
  excerptDecorationsRef = excerptDecorations;

  const diffDecorations: DecorationSource<ReactEditor, React.ReactNode> =
    Object.freeze({
      id: 'branch-inbox-block-diff',
      observe: ({ refresh }) => {
        const trigger = () => refresh({ nodeKeys: 'all' });
        diffListeners.add(trigger);
        const stopMb = multiBuffer.subscribe(trigger);
        return () => {
          diffListeners.delete(trigger);
          stopMb();
        };
      },
      read: ({ entry }) => {
        if (entry[1].length !== 1) return [];
        const [blockIndex] = entry[1];
        if (blockIndex === undefined) return [];
        const loc = multiBuffer.locateBlock(blockIndex);
        if (!loc) return [];
        const blockDiff = blockDiffByWsId.get(loc.docId);
        if (!blockDiff) return [];
        const status =
          (loc.sourceBlockId
            ? blockDiff.statusById.get(loc.sourceBlockId)
            : undefined) ??
          blockDiff.statusByIndex.get(loc.sourcePath[0] ?? -1);
        if (!status) return [];

        const decoration: Decoration<React.ReactNode> = {
          at: [blockIndex],
          attributes: { 'data-branch-diff': status },
          key: `branch-diff:${loc.compositeBlockId || String(blockIndex)}`,
          kind: 'node',
        };
        return [decoration];
      },
    });
  diffDecorationsRef = diffDecorations;

  const decorations = Object.freeze([excerptDecorations, diffDecorations]);

  const sync = (input: BranchInboxMultiBufferSyncInput) => {
    if (disposed) return;
    ({ onActiveDocChange, onEditDocs, onEditRefused } = input);
    currentReadOnly = input.readOnly === true;

    const fileById = new Map(input.files.map((file) => [file.docId, file]));
    const activeWsIds = new Set<DocId>();
    const nextExcerpts: ExcerptInput[] = [];
    const excerptSigParts: string[] = [];

    for (const snap of input.snapshots) {
      const file = fileById.get(snap.docId);
      if (!snap.after || isPrivateDoc(snap, file)) continue;

      const wsId = toWsDocId(snap.docId);
      activeWsIds.add(wsId);
      snapshotByWsId.set(wsId, snap);

      const incomingDigest =
        snap.headDigest ?? digestBranchDocument(snap.after);
      const handle = workspace.doc(wsId);
      const existingEditor = handle.editor();

      if (!existingEditor) {
        workspace.create({
          id: wsId,
          initialValue: snap.after,
          summary: {
            properties: { path: snap.path },
            title: snap.title,
          },
        });
        syncedDigests.set(wsId, incomingDigest);
      } else if (syncedDigests.get(wsId) !== incomingDigest) {
        const nextDoc = snap.after;
        const branch = createWorkspaceBranch(workspace);
        try {
          branch.doc(wsId).update.value.replace(nextDoc);
          const merged = branch.merge({ origin: BRANCH_INBOX_SYNC_ORIGIN });
          if (merged.status === 'conflict' || merged.status === 'blocked') {
            throw new Error(
              `Branch inbox sync merge failed with status "${merged.status}".`
            );
          }
        } finally {
          branch.destroy();
        }
        syncedDigests.set(wsId, incomingDigest);
      }

      const excerptReadOnly =
        currentReadOnly ||
        snap.readOnly === true ||
        snap.locked === true ||
        file?.disposition === 'blocked';
      const lockedSig = (snap.lockedBlockIds ?? []).join(',');
      const blockDiff = diffBranchBlocks(
        snap.before,
        snap.after,
        snap.lockedBlockIds
      );
      blockDiffByWsId.set(wsId, blockDiff);

      nextExcerpts.push({
        doc: wsId,
        id: `excerpt:${snap.docId}`,
        lens: createLockedBlockLens(snap.lockedBlockIds),
        meta: {
          docId: snap.docId,
          path: snap.path,
          title: snap.title,
        },
        range: blockDiff.excerptRange,
        readOnly: excerptReadOnly,
      });
      excerptSigParts.push(
        `${snap.docId}:${excerptReadOnly ? 'ro' : 'rw'}:${lockedSig}`
      );
    }

    for (const wsId of [...syncedDigests.keys()]) {
      if (activeWsIds.has(wsId)) continue;
      workspace.delete(wsId);
      syncedDigests.delete(wsId);
      snapshotByWsId.delete(wsId);
      blockDiffByWsId.delete(wsId);
    }

    const nextKey = excerptSigParts.join('|');
    if (
      nextKey !== lastExcerptKey ||
      multiBuffer.excerpts().length !== nextExcerpts.length
    ) {
      lastExcerptKey = nextKey;
      multiBuffer.setExcerpts(nextExcerpts);
    }
    notifyDiffListeners();
  };

  const stageRefactor = (plan: WorkspaceRefactorPlan): readonly string[] => {
    if (disposed || !plan.ok) return [];
    const appliedDocIds: string[] = [];
    const stagedTargets: Array<
      Readonly<{ next: EditorDocumentValue; rawId: string; wsId: DocId }>
    > = [];
    const extraUpdates: Record<string, EditorDocumentValue> = {};

    for (const planned of plan.docs) {
      if (planned.matchCount === 0) continue;
      const next = planned.nextDocument as EditorDocumentValue;
      const wsId = rawToWsId.get(planned.docId);
      if (wsId && workspace.doc(wsId).editor()) {
        stagedTargets.push({ next, rawId: planned.docId, wsId });
      } else {
        extraUpdates[planned.docId] = next;
      }
      appliedDocIds.push(planned.docId);
    }

    if (stagedTargets.length > 0) {
      const branch = createWorkspaceBranch(workspace);
      try {
        for (const target of stagedTargets) {
          branch.doc(target.wsId).update.value.replace(target.next);
        }
        const merged = branch.merge({
          author: options.author,
          origin: WORKSPACE_MULTIBUFFER_ORIGIN,
        });
        if (merged.status === 'conflict' || merged.status === 'blocked') {
          throw new Error(
            `Branch inbox refactor merge failed with status "${merged.status}".`
          );
        }
      } finally {
        branch.destroy();
      }
    }

    if (Object.keys(extraUpdates).length > 0) {
      onEditDocs?.(extraUpdates);
    }

    return appliedDocIds;
  };

  const focusDoc = (docId: string, container?: HTMLElement | null): boolean => {
    if (disposed) return false;
    const excerptId = `excerpt:${docId}`;
    const target = resolveMultiBufferAnchorTarget(multiBuffer, excerptId);
    const blockIndex = multiBuffer.toCompositeBlockIndex(excerptId, 0);
    if (!target || blockIndex === null) return false;

    lastActiveDocId = docId;
    if (container) {
      const headerEl = container.querySelector<HTMLElement>(
        `[data-slot="branch-inbox-excerpt-header"][data-doc-id="${CSS.escape(docId)}"]`
      );
      headerEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    multiBuffer.setSelection({
      anchor: { offset: 0, path: [blockIndex, 0] },
      focus: { offset: 0, path: [blockIndex, 0] },
      kind: 'text',
    });
    return true;
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopDeltaSub();
    stopEditorSub();
    diffListeners.clear();
    multiBuffer.destroy();
    undoManager.destroy();
    workspace.destroy();
  };

  return {
    decorations,
    diffDecorations,
    dispose,
    excerptDecorations,
    focusDoc,
    getRawDocId: (wsId) => wsToRawId.get(wsId) ?? wsId,
    multiBuffer,
    stageRefactor,
    sync,
    undoManager,
    workspace,
  };
}

const toInboxEntry = (snap: BranchInboxDocSnapshot): BranchInboxFileEntry => {
  const { addedCount, hunkCount, removedCount } = diffBranchBlocks(
    snap.before,
    snap.after,
    snap.lockedBlockIds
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
  readonly onExpand: (excerptId: string) => void;
  readonly onInspectDiff: (docId: string) => void;
  readonly publish: (
    entries: ReadonlyMap<string, ExcerptHeaderSnapshot>,
    handlers: Readonly<{
      onDecide: (
        docId: string,
        disposition: Exclude<BranchFileDisposition, 'blocked'>
      ) => void;
      onExpand: (excerptId: string) => void;
      onInspectDiff: (docId: string) => void;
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
    onExpand: (_excerptId: string) => {},
    onInspectDiff: (_docId: string) => {},
  };
  const listeners = new Set<() => void>();

  return {
    get: (docId) => entries.get(docId),
    onDecide: (docId, disposition) => handlers.onDecide(docId, disposition),
    onExpand: (excerptId) => handlers.onExpand(excerptId),
    onInspectDiff: (docId) => handlers.onInspectDiff(docId),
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
  excerpt: MultiBufferExcerpt;
  store: ExcerptHeaderStore;
}) {
  const docId =
    typeof excerpt.meta.docId === 'string' ? excerpt.meta.docId : excerpt.docId;
  const header = React.useSyncExternalStore(
    store.subscribe,
    () => store.get(docId),
    () => store.get(docId)
  );
  if (!header) return null;

  const { file, hasRequestChange, isSelected, totalBlocks } = header;
  const badge = dispositionBadge(file, hasRequestChange);
  const canExpand =
    excerpt.range.kind === 'blocks' && excerpt.blockCount < totalBlocks;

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
            onClick={() => store.onExpand(excerpt.id)}
            size="xs"
            variant="ghost"
          >
            <ChevronsUpDown />
            Full doc
          </Button>
        )}
        <Button
          aria-label={`Inspect diff for ${file.path}`}
          onClick={() => store.onInspectDiff(file.docId)}
          size="xs"
          variant="ghost"
        >
          <Columns2 />
          Diff
        </Button>
        {file.disposition !== 'blocked' && (
          <Button
            aria-label={
              file.disposition === 'approved'
                ? `Unapprove ${file.path}`
                : `Approve ${file.path}`
            }
            onClick={() =>
              store.onDecide(
                file.docId,
                file.disposition === 'approved' ? 'pending' : 'approved'
              )
            }
            size="xs"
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
  onKeyDown,
  onSelect,
  onToggle,
}: {
  collapsed: ReadonlySet<string>;
  depth: number;
  node: BranchFolderNode;
  requestChangeDocIds: ReadonlySet<string>;
  selectedDocId: string | null;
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
        return (
          <li key={file.docId}>
            <button
              aria-current={file.docId === selectedDocId || undefined}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-sm hover:bg-accent aria-current:bg-accent aria-current:font-medium"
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
              {badge && (
                <span
                  className={cn(
                    'ml-auto shrink-0 rounded-full px-1.5 py-px text-xs font-medium',
                    badge.className
                  )}
                >
                  {badge.label}
                </span>
              )}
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
  comments,
  currentUserId,
  focusDoc,
  onChange,
  onSelectDoc,
}: {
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
      className="flex flex-col gap-2 border-b border-border bg-muted/30 px-3 py-2.5 text-sm"
      data-slot="branch-inbox-comments"
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {triage.openCount} open
        </span>
        <span>· {triage.requestChangeCount} change requests</span>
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
  onNotice,
  undoManager,
}: {
  onNotice: (notice: InboxNotice) => void;
  undoManager: WorkspaceUndoManager;
}) {
  const canUndo = React.useSyncExternalStore(
    undoManager.subscribe,
    () => undoManager.canUndo(),
    () => false
  );
  const canRedo = React.useSyncExternalStore(
    undoManager.subscribe,
    () => undoManager.canRedo(),
    () => false
  );

  const run = async (action: 'redo' | 'undo') => {
    const result =
      action === 'undo' ? await undoManager.undo() : await undoManager.redo();
    if (result.status === 'applied') {
      onNotice({
        message: `${action === 'undo' ? 'Undid' : 'Redid'} changes across ${result.docIds.length} ${result.docIds.length === 1 ? 'doc' : 'docs'}.`,
        tone: 'success',
      });
    } else if (result.status === 'blocked') {
      onNotice({
        message: `Workspace ${action} was blocked by a concurrent change.`,
        tone: 'error',
      });
    }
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

const viewStages = [overlays(), nestedRoots(), hiddenBoundaries()];

function BranchMultiBufferSurface({
  containerRef,
  readOnly,
  session,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  readOnly: boolean;
  session: BranchInboxMultiBuffer;
}) {
  const snapshot = useMultiBuffer(session.multiBuffer);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3"
      data-block-count={snapshot.blockCount}
      data-excerpt-count={snapshot.excerptCount}
      data-slot="branch-inbox-multibuffer"
      ref={containerRef}
    >
      {snapshot.blockCount === 0 ? (
        <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
          No editable excerpts in this filter.
        </div>
      ) : (
        <EditorRoot editor={session.multiBuffer.editor} readOnly={readOnly}>
          <EditorContent
            aria-label="Branch live excerpts"
            stages={viewStages}
            className={cn(
              'min-h-full w-full text-sm leading-relaxed outline-none',
              '[&_[data-branch-diff=added]]:rounded-r-xs [&_[data-branch-diff=added]]:border-l-2 [&_[data-branch-diff=added]]:border-l-emerald-500/70 [&_[data-branch-diff=added]]:bg-emerald-500/6 [&_[data-branch-diff=added]]:pl-2.5',
              '[&_[data-branch-diff=modified]]:rounded-r-xs [&_[data-branch-diff=modified]]:border-l-2 [&_[data-branch-diff=modified]]:border-l-amber-500/70 [&_[data-branch-diff=modified]]:bg-amber-500/6 [&_[data-branch-diff=modified]]:pl-2.5',
              '[&_[data-branch-diff=locked]]:rounded-r-xs [&_[data-branch-diff=locked]]:border-l-2 [&_[data-branch-diff=locked]]:border-l-muted-foreground/40 [&_[data-branch-diff=locked]]:bg-muted/40 [&_[data-branch-diff=locked]]:pl-2.5 [&_[data-branch-diff=locked]]:text-muted-foreground'
            )}
          />
        </EditorRoot>
      )}
    </div>
  );
}

type DecisionFilter = 'all' | 'decided' | 'needs-you';

interface DecisionPin {
  readonly headDigest: string;
  readonly liveRevision: string;
}

interface DecisionHistoryEntry {
  readonly decisionId: string;
  readonly nextStatus: 'accepted' | 'pending' | 'rejected';
  readonly pinKey: string;
  readonly previousDispositions: Readonly<
    Record<string, Exclude<BranchFileDisposition, 'blocked'>>
  >;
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

const isDecisionNeedsYou = (item: ComputedDecisionItem) =>
  item.disposition === 'pending';

const isDecisionDecided = (item: ComputedDecisionItem) =>
  item.disposition !== 'pending';

const shortRevisionHash = (value: string) => {
  const segment = value.split(':')[1] ?? value;
  return segment.slice(0, 6);
};

const DECISION_BADGE: Record<
  BranchInboxDecisionDisposition | 'stale',
  Readonly<{ className: string; label: string }>
> = {
  accepted: {
    className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
    label: 'Accepted',
  },
  merged: {
    className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
    label: 'Merged',
  },
  pending: { className: 'bg-primary/10 text-primary', label: 'Pending' },
  rejected: {
    className: 'bg-muted text-muted-foreground line-through',
    label: 'Rejected',
  },
  stale: {
    className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    label: 'Stale',
  },
};

const applyDocDispositions = (
  files: readonly BranchInboxFileEntry[],
  updates: Readonly<Record<string, Exclude<BranchFileDisposition, 'blocked'>>>,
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
  disposition: Exclude<BranchFileDisposition, 'blocked'>
): Record<string, Exclude<BranchFileDisposition, 'blocked'>> =>
  Object.fromEntries(docIds.map((id) => [id, disposition]));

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
        'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
        badge.className
      )}
      data-slot="decision-status-badge"
      data-state={state}
    >
      {badge.label}
    </span>
  );
}

export interface BranchDecisionMetricRow {
  readonly after: string;
  readonly before: string;
  readonly delta: string;
  readonly field: string;
  readonly source: string;
}

const EMPTY_FILES: readonly BranchInboxFileEntry[] = [];

export function BranchDecisionTableEvidence({
  blockedFiles = EMPTY_FILES,
  comments = EMPTY_COMMENTS,
  rows,
}: {
  blockedFiles?: readonly BranchInboxFileEntry[];
  comments?: readonly BranchReviewComment[];
  rows: readonly BranchDecisionMetricRow[];
}) {
  return (
    <div className="flex flex-col gap-3" data-slot="decision-evidence-table">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[320px] border-collapse text-left text-xs">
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
      {(comments.length > 0 || blockedFiles.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {comments.map((comment) => (
            <span
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/8 px-2 py-1 text-amber-800 dark:text-amber-300"
              key={comment.id}
            >
              {comment.authorId} requested: {comment.body}
            </span>
          ))}
          {blockedFiles.map((file) => (
            <span
              className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1"
              key={file.docId}
            >
              <Lock className="size-3 shrink-0" />
              {file.path} fenced out
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function BranchDecisionRedlineEvidence({
  after,
  before,
  lockedBlockIds,
  note,
  plugins,
}: {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  lockedBlockIds?: readonly string[];
  note?: BranchReviewComment;
  plugins?: readonly PluginReference[];
}) {
  const integrity = inspectLockedBlockIntegrity(before, after, lockedBlockIds);
  const lockedLabel = lockedBlockIds?.join(', ');

  return (
    <div
      className="flex flex-col gap-2.5"
      data-slot="decision-evidence-redline"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium',
            integrity.ok
              ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-400'
              : 'border-destructive/30 bg-destructive/10 text-destructive'
          )}
        >
          <Lock className="size-3 shrink-0" />
          {integrity.ok
            ? `Locked clause intact${lockedLabel ? ` (${lockedLabel})` : ''}`
            : 'Locked clause changed'}
        </span>
        {note && (
          <span className="text-muted-foreground">
            {note.authorId}: {note.body}
          </span>
        )}
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <DocumentDiff
          after={after}
          afterLabel="Proposed"
          before={before}
          beforeLabel="Live"
          className="max-h-[260px] overflow-y-auto p-3"
          key={`${digestBranchDocument(before)}:${digestBranchDocument(after)}`}
          plugins={plugins}
        />
      </div>
    </div>
  );
}

export interface BranchDecisionRolloutStep {
  readonly detail: string;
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
  if (seenNote !== noteText) {
    setSeenNote(noteText);
    setDraft(noteText);
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3"
      data-slot="decision-evidence-rollout"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-tight text-foreground">
          Review the plan
        </span>
        <span className="rounded-full border border-border bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
          {steps.length} steps
        </span>
      </div>
      <ol className="flex flex-col gap-2">
        {steps.map((step, index) => (
          <li
            className="flex items-start gap-2.5 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
            key={step.detail}
          >
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-xs font-semibold text-foreground">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">{step.label}</div>
              <div className="text-xs text-muted-foreground">{step.detail}</div>
            </div>
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {step.state}
            </span>
          </li>
        ))}
      </ol>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {metrics.map((metric) => (
          <div
            className="rounded-md border border-border bg-background px-2.5 py-2"
            key={metric.label}
          >
            <div className="text-xs text-muted-foreground">{metric.label}</div>
            <div className="text-xs font-medium text-foreground tabular-nums">
              {metric.value}
            </div>
          </div>
        ))}
      </div>
      {editOpen ? (
        <div className="flex flex-col gap-2 rounded-md border border-primary/30 bg-background p-2.5">
          <label
            className="text-xs font-medium text-foreground"
            htmlFor="rollout-note-editor"
          >
            {draftLabel}
          </label>
          <textarea
            className="min-h-16 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            id="rollout-note-editor"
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
            >
              Save draft
            </Button>
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-border bg-background px-2.5 py-2 text-xs">
          <div className="mb-0.5 text-xs font-medium text-muted-foreground">
            Release note copy
          </div>
          <p className="text-foreground">{noteText}</p>
        </div>
      )}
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
  const [decisionNotice, setDecisionNotice] =
    React.useState<InboxNotice | null>(null);
  const [editingDecisionId, setEditingDecisionId] = React.useState<
    string | null
  >(null);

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
  const visibleSnapshots = React.useMemo(() => {
    const visibleIds = new Set(visibleFiles.map((file) => file.docId));
    return snapshots.filter((snap) => visibleIds.has(snap.docId));
  }, [snapshots, visibleFiles]);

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
        author: currentUserId,
        plugins,
        readOnly: !canEditMultiBuffer,
        renderExcerptHeader: (excerpt) => (
          <ExcerptHeaderWidget excerpt={excerpt} store={headerStore} />
        ),
      }),
    [canEditMultiBuffer, currentUserId, headerStore, plugins]
  );

  useDeferredDispose(session, disposeMultiBufferSession);

  const decideDoc = React.useCallback(
    (docId: string, disposition: Exclude<BranchFileDisposition, 'blocked'>) => {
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
    []
  );

  React.useEffect(() => {
    session.sync({
      files,
      onActiveDocChange: (docId) => setSelectedId(docId),
      onEditDocs,
      onEditRefused: (refusal) =>
        setNotice({
          message: describeMultiBufferRefusal(refusal),
          tone: 'error',
        }),
      readOnly: !canEditMultiBuffer,
      snapshots: visibleSnapshots,
    });
  }, [canEditMultiBuffer, files, onEditDocs, session, visibleSnapshots]);

  React.useEffect(() => {
    const snapById = new Map(snapshots.map((snap) => [snap.docId, snap]));
    const nextEntries = new Map<string, ExcerptHeaderSnapshot>();
    for (const file of files) {
      nextEntries.set(file.docId, {
        canApprove: file.disposition !== 'blocked',
        file,
        hasRequestChange: requestChangeDocIds.has(file.docId),
        isSelected: selected?.docId === file.docId,
        totalBlocks: snapById.get(file.docId)?.after?.children.length ?? 0,
      });
    }
    headerStore.publish(nextEntries, {
      onDecide: decideDoc,
      onExpand: (excerptId) => {
        session.multiBuffer.updateExcerpt(excerptId, {
          range: { kind: 'full' },
        });
      },
      onInspectDiff: (docId) => {
        setSelectedId(docId);
        setViewMode('diff');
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
    railRef.current
      ?.querySelector<HTMLButtonElement>(`[data-doc-id="${CSS.escape(docId)}"]`)
      ?.focus();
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

  const runMerge = async (
    mergeFiles: readonly BranchInboxFileEntry[],
    onResult: (result: SelectiveBranchMergeResult) => void
  ) => {
    if (!onMerge) return;
    const preMergeSnapshots = snapshots;
    setBusy(true);
    try {
      const result = await onMerge(mergeFiles);
      if (result.status === 'merged') {
        recordMergedSnapshots(result.mergedDocIds, preMergeSnapshots);
      }
      onResult(result);
    } finally {
      setBusy(false);
    }
  };

  const merge = () =>
    runMerge(files, (result) => {
      if (result.status === 'merged') {
        setNotice({
          message: `Merged ${result.mergedDocIds.length} approved ${result.mergedDocIds.length === 1 ? 'doc' : 'docs'} in one commit.`,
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
    });
  const rebase = async () => {
    if (!onRebase) return;
    const result = await onRebase(files);
    if (result.status === 'rebased') {
      session.undoManager.clear();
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
  const blockedFiles = React.useMemo(
    () => files.filter((file) => file.disposition === 'blocked'),
    [files]
  );

  const decisionItems: readonly ComputedDecisionItem[] = React.useMemo(
    () =>
      decisions.map((decision) => {
        const revision = computeDecisionRevision(decision, snapshotById);
        const pin = decisionPins[decision.id];
        const pinKey = `${revision.liveRevision}##${revision.headDigest}`;

        if (revision.activeDocCount === 0) {
          return {
            decision,
            disposition: 'merged',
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
        } else if (
          activeFiles.some((file) => file.disposition === 'rejected')
        ) {
          disposition = 'rejected';
        } else if (
          activeFiles.length > 0 &&
          activeFiles.every((file) => file.disposition === 'approved')
        ) {
          disposition = 'accepted';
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
      }),
    [decisionPins, decisions, fileById, snapshotById]
  );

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

  const decisionCounts = {
    accepted: decisionItems.filter((item) => item.disposition === 'accepted')
      .length,
    decided: decisionItems.filter(isDecisionDecided).length,
    merged: decisionItems.filter((item) => item.disposition === 'merged')
      .length,
    pending: decisionItems.filter(isDecisionNeedsYou).length,
    rejected: decisionItems.filter((item) => item.disposition === 'rejected')
      .length,
  };

  const visibleDecisionItems = decisionItems.filter((item) => {
    if (decisionFilter === 'needs-you') return isDecisionNeedsYou(item);
    if (decisionFilter === 'decided') return isDecisionDecided(item);
    return true;
  });

  const activeDecisionItem =
    (selectedDecisionId
      ? decisionItemById.get(selectedDecisionId)
      : undefined) ??
    decisionItems[0] ??
    null;

  const decideDecision = (
    decisionId: string,
    nextStatus: 'accepted' | 'pending' | 'rejected'
  ) => {
    const item = decisionItemById.get(decisionId);
    if (!item || item.disposition === 'merged') return;
    if (nextStatus === 'accepted' && item.drift !== null) {
      setDecisionNotice({
        message:
          'Stale revision detected. Refresh the diff before approving this decision.',
        tone: 'error',
      });
      return;
    }

    const activeFiles = item.decision.docIds
      .map((docId) => fileById.get(docId))
      .filter((entry): entry is BranchInboxFileEntry => Boolean(entry));
    if (
      nextStatus === 'accepted' &&
      activeFiles.some((file) => file.disposition === 'blocked')
    ) {
      setDecisionNotice({
        message: 'Blocked files in this decision cannot be approved.',
        tone: 'error',
      });
      return;
    }

    if (item.disposition === nextStatus && item.drift === null) return;

    const previousDispositions: Record<
      string,
      Exclude<BranchFileDisposition, 'blocked'>
    > = {};
    for (const file of activeFiles) {
      if (file.disposition !== 'blocked') {
        previousDispositions[file.docId] = file.disposition;
      }
    }

    const fileDisposition: Exclude<BranchFileDisposition, 'blocked'> =
      nextStatus === 'accepted'
        ? 'approved'
        : nextStatus === 'rejected'
          ? 'rejected'
          : 'pending';

    setFiles((prev) =>
      applyDocDispositions(
        prev,
        toDocDispositionMap(item.decision.docIds, fileDisposition),
        true
      )
    );
    setDecisionHistory((prev) => [
      ...prev,
      {
        decisionId,
        nextStatus,
        pinKey: item.pinKey,
        previousDispositions,
      },
    ]);
    setDecisionNotice({
      message:
        nextStatus === 'accepted'
          ? `Accepted "${item.decision.title}".`
          : nextStatus === 'rejected'
            ? `Rejected "${item.decision.title}".`
            : `Restored "${item.decision.title}" to pending.`,
      tone: 'success',
    });
  };

  const undoDecision = (decisionId?: string) => {
    const targetEntry = decisionId
      ? [...decisionHistory]
          .reverse()
          .find((entry) => entry.decisionId === decisionId)
      : decisionHistory.at(-1);

    if (!targetEntry) {
      if (decisionId) {
        const item = decisionItemById.get(decisionId);
        if (
          item &&
          item.disposition !== 'pending' &&
          item.disposition !== 'merged'
        ) {
          setFiles((prev) =>
            applyDocDispositions(
              prev,
              toDocDispositionMap(item.decision.docIds, 'pending')
            )
          );
          setDecisionNotice({
            message: `Undid decision on "${item.decision.title}".`,
            tone: 'success',
          });
        }
      }
      return;
    }

    const idx = decisionHistory.lastIndexOf(targetEntry);
    const item = decisionItemById.get(targetEntry.decisionId);
    if (!item || item.disposition === 'merged') {
      setDecisionHistory((prev) => prev.filter((_, index) => index !== idx));
      return;
    }

    const restoresApproval = Object.values(
      targetEntry.previousDispositions
    ).includes('approved');
    if (
      restoresApproval &&
      (item.drift !== null || targetEntry.pinKey !== item.pinKey)
    ) {
      setDecisionHistory((prev) =>
        prev.filter((entry) => entry.decisionId !== targetEntry.decisionId)
      );
      setFiles((prev) =>
        applyDocDispositions(
          prev,
          toDocDispositionMap(item.decision.docIds, 'pending')
        )
      );
      setDecisionNotice({
        message:
          'Revision changed since that decision. Refresh the diff before approving.',
        tone: 'error',
      });
      return;
    }

    setFiles((prev) =>
      applyDocDispositions(prev, targetEntry.previousDispositions, true)
    );
    setDecisionHistory((prev) => prev.filter((_, index) => index !== idx));
    setDecisionNotice({
      message: `Undid ${targetEntry.nextStatus} on "${item.decision.title}".`,
      tone: 'success',
    });
  };

  const refreshDecision = (decisionId: string) => {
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
      session.undoManager.clear();
      setPendingRepinIds((prev) => {
        const next = new Set(prev);
        next.add(decisionId);
        return next;
      });
      onRefreshDecision(item.decision);
    } else {
      setDecisionPins((prev) => ({
        ...prev,
        [decisionId]: {
          headDigest: item.revision.headDigest,
          liveRevision: item.revision.liveRevision,
        },
      }));
    }

    setDecisionNotice({
      message: `Refreshed "${item.decision.title}" to latest revision. Ready to review.`,
      tone: 'success',
    });
  };

  const triggerDecisionDrift = (decisionId: string) => {
    if (!onTriggerDecisionDrift) return;
    const message = onTriggerDecisionDrift(decisionId);
    if (typeof message === 'string' && message.length > 0) {
      setDecisionNotice({ message, tone: 'error' });
    }
  };

  const applyAcceptedDecisions = () => {
    const accepted = decisionItems.filter(
      (item) => item.disposition === 'accepted'
    );
    if (accepted.length === 0) {
      setDecisionNotice({
        message: 'Accept at least one fresh decision first.',
        tone: 'error',
      });
      return;
    }

    const acceptedDocIds = new Set(
      accepted.flatMap((item) => item.decision.docIds)
    );
    const mergeFiles = files.map((file) =>
      file.disposition === 'approved' && !acceptedDocIds.has(file.docId)
        ? { ...file, disposition: 'pending' as const }
        : file
    );

    void runMerge(mergeFiles, (result) => {
      if (result.status === 'merged') {
        setDecisionNotice({
          message: `Applied ${accepted.length} accepted ${accepted.length === 1 ? 'decision' : 'decisions'} (${result.mergedDocIds.length} ${result.mergedDocIds.length === 1 ? 'doc' : 'docs'} merged).`,
          tone: 'success',
        });
      } else if (result.status === 'empty') {
        setDecisionNotice({
          message: 'Selected decisions are already merged.',
          tone: 'success',
        });
      } else {
        setDecisionNotice({ message: result.message, tone: 'error' });
      }
    });
  };

  const updateDecisionDoc = (
    decisionId: string,
    docId: string,
    nextDoc: EditorDocumentValue,
    options?: Readonly<{ notice?: string; rePin?: boolean }>
  ) => {
    const currentSnap = snapshotById.get(docId);
    const changed =
      !currentSnap || digestBranchDocument(nextDoc) !== currentSnap.headDigest;
    if (options?.rePin && changed) {
      setPendingRepinIds((prev) => {
        const next = new Set(prev);
        next.add(decisionId);
        return next;
      });
    }
    setFiles((prev) => applyFileDisposition(prev, docId, 'pending'));
    setDecisionHistory((prev) =>
      prev.filter((entry) => entry.decisionId !== decisionId)
    );
    onEditDocs?.({ [docId]: nextDoc });
    setEditingDecisionId(null);
    if (options?.notice) {
      setDecisionNotice({ message: options.notice, tone: 'success' });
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

  useGlobalHistoryShortcuts({
    enabled: canEditMultiBuffer && !busy,
    scope: inboxRef,
    target: session.undoManager,
  });

  const togglePanel = (next: InboxPanel) =>
    setPanel(panel === next ? null : next);
  const hidePrivate =
    selected?.disposition === 'blocked' && selected.cloudSafePrivate;
  const showSingleDiff =
    viewMode === 'diff' || selected?.changeKind === 'deleted';

  const inboxCard = (
    <div
      className={cn(
        'flex min-h-[560px] w-full flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs',
        className
      )}
      data-slot="workspace-branch-inbox"
      ref={inboxRef}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-semibold">
            {branchTitle ?? branchId}
          </span>
          <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
            {counts.approved} approved · {counts.pending} pending
          </span>
        </div>
        {counts.blocked > 0 && (
          <button
            aria-expanded={fenceOpen}
            className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive hover:bg-destructive/15"
            data-slot="branch-inbox-fence"
            onClick={() => setFenceOpen(!fenceOpen)}
            type="button"
          >
            <TriangleAlert className="size-3.5" />
            {counts.blocked} blocked by write set
          </button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {canEditMultiBuffer && (
            <MultiBufferUndoControls
              onNotice={setNotice}
              undoManager={session.undoManager}
            />
          )}
          <Button
            aria-pressed={panel === 'refactor'}
            onClick={() => togglePanel('refactor')}
            size="sm"
            variant={panel === 'refactor' ? 'secondary' : 'ghost'}
          >
            <Search />
            <span className="hidden sm:inline">Find &amp; Replace</span>
          </Button>
          <Button
            aria-pressed={panel === 'comments'}
            onClick={() => togglePanel('comments')}
            size="sm"
            variant={panel === 'comments' ? 'secondary' : 'ghost'}
          >
            <MessageSquareText />
            <span className="tabular-nums">{triage.openCount}</span>
          </Button>
          <Button
            aria-label="Copy feedback"
            onClick={copyFeedback}
            size="sm"
            variant="ghost"
          >
            <ClipboardCopy />
            <span className="hidden md:inline">Copy feedback</span>
          </Button>
          {actions}
          <Button
            disabled={busy || counts.approved === 0 || !onMerge}
            onClick={merge}
            size="sm"
          >
            <GitBranch />
            Merge approved ({counts.approved})
          </Button>
        </div>
      </header>

      {fenceOpen && (
        <ul className="flex flex-col gap-1 border-b border-border bg-destructive/5 px-3 py-2 text-xs">
          {evaluation.violations.map((violation) => (
            <li className="flex items-start gap-2" key={violation.docId}>
              <TriangleAlert className="mt-px size-3.5 shrink-0 text-destructive" />
              <span className="min-w-0 flex-1">{violation.message}</span>
              <Button
                onClick={() => select(violation.docId)}
                size="xs"
                variant="outline"
              >
                Inspect
              </Button>
            </li>
          ))}
        </ul>
      )}
      {panel === 'refactor' && (
        <RefactorPanel
          docs={refactorDocs ?? defaultRefactorDocs}
          initialQuery={defaultRefactorQuery}
          onStage={handleStageRefactor}
        />
      )}
      {panel === 'comments' && (
        <CommentsPanel
          comments={comments}
          currentUserId={currentUserId}
          focusDoc={selected?.disposition === 'blocked' ? null : selected}
          onChange={changeComments}
          onSelectDoc={select}
        />
      )}
      {notice && (
        <div
          aria-live="polite"
          className={cn(
            'flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs',
            notice.tone === 'success'
              ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
              : 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
          )}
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

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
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
            />
            {visibleFiles.length === 0 && (
              <li className="px-2 py-3 text-xs text-muted-foreground">
                No files here.
              </li>
            )}
          </ul>
          <Button
            className="mt-auto hidden md:inline-flex"
            disabled={counts.pending === 0}
            onClick={() => setFiles(decideAllBranchFiles(files, 'approved'))}
            size="xs"
            variant="ghost"
          >
            Approve all allowed
          </Button>
        </nav>

        <main className="flex min-w-0 flex-1 flex-col">
          {selected && snapshot ? (
            <>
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
                    disabled={selected.disposition === 'blocked'}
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
                        : 'outline'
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
              {selected.disposition === 'blocked' && (
                <p className="flex items-start gap-2 border-b border-border bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  <TriangleAlert className="mt-px size-3.5 shrink-0" />
                  {selected.blockReason} This file can't be approved or merged.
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
      </div>
    </div>
  );

  if (!activeDecisionItem) {
    return inboxCard;
  }

  const activeDecision = activeDecisionItem.decision;
  const activeDrift = activeDecisionItem.drift;
  const activeStatus = activeDecisionItem.disposition;
  const activeRevision = activeDecisionItem.revision;

  return (
    <div className="flex w-full flex-col gap-4">
      <section
        aria-label="Visual agent decision inbox"
        className="flex shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs"
        data-slot="agent-decision-inbox"
      >
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <ListChecks className="size-4 shrink-0 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Agent decision inbox</h2>
            <span
              className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium whitespace-nowrap text-muted-foreground tabular-nums"
              data-slot="decision-counts"
            >
              {decisionCounts.pending} pending · {decisionCounts.accepted}{' '}
              accepted · {decisionCounts.rejected} rejected
              {decisionCounts.merged > 0
                ? ` · ${decisionCounts.merged} merged`
                : ''}
            </span>
          </div>

          <div
            aria-label="Decision queue filter"
            className="flex items-center gap-1"
            role="tablist"
          >
            {(
              [
                ['all', `All (${decisionItems.length})`],
                ['needs-you', `Needs you (${decisionCounts.pending})`],
                ['decided', `Decided (${decisionCounts.decided})`],
              ] as const
            ).map(([value, label]) => (
              <button
                aria-selected={decisionFilter === value}
                className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-selected:bg-accent aria-selected:font-medium aria-selected:text-foreground"
                key={value}
                onClick={() => setDecisionFilter(value)}
                role="tab"
                type="button"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              aria-label="Undo last decision"
              data-slot="decision-undo-last"
              disabled={decisionHistory.length === 0}
              onClick={() => undoDecision()}
              size="sm"
              variant="outline"
            >
              <Undo2 />
              Undo
            </Button>
            <Button
              data-slot="decision-apply-accepted"
              disabled={busy || decisionCounts.accepted === 0 || !onMerge}
              onClick={applyAcceptedDecisions}
              size="sm"
            >
              <GitBranch />
              Apply accepted ({decisionCounts.accepted})
            </Button>
          </div>
        </header>

        {decisionNotice && (
          <div
            aria-live="polite"
            className={cn(
              'flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs',
              decisionNotice.tone === 'success'
                ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
                : 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
            )}
            data-slot="decision-inbox-notice"
            role="status"
          >
            <span className="min-w-0 flex-1">{decisionNotice.message}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          <ul
            aria-label="Ranked pending decisions"
            className="flex flex-col divide-y divide-border border-b border-border lg:border-r lg:border-b-0"
            data-slot="decision-queue"
          >
            {visibleDecisionItems.map((item) => {
              const isStale = item.drift !== null;
              const isSelected = activeDecision.id === item.decision.id;

              return (
                <li key={item.decision.id}>
                  <button
                    aria-current={isSelected ? 'true' : undefined}
                    className={cn(
                      'flex w-full flex-col gap-1.5 px-3 py-2.5 text-left transition-colors hover:bg-accent/50',
                      isSelected && 'bg-accent/70'
                    )}
                    data-decision-id={item.decision.id}
                    data-slot="decision-queue-item"
                    data-state={isStale ? 'stale' : item.disposition}
                    onClick={() => {
                      setSelectedDecisionId(item.decision.id);
                      if (editingDecisionId !== item.decision.id) {
                        setEditingDecisionId(null);
                      }
                    }}
                    type="button"
                  >
                    <div className="flex items-center gap-2">
                      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted font-mono text-xs font-semibold text-foreground">
                        #{item.decision.rank}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {item.decision.title}
                      </span>
                      <DecisionStatusBadge
                        disposition={item.disposition}
                        isStale={isStale}
                      />
                    </div>
                    <p
                      className="line-clamp-1 text-xs text-muted-foreground"
                      data-slot="decision-ranking-reason"
                    >
                      {item.decision.rankingReason}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 font-mono text-foreground"
                        data-slot="decision-attribution"
                      >
                        {item.decision.agent} via {item.decision.human}
                      </span>
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        {item.decision.evidenceIcon}
                        {item.decision.evidenceLabel}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
            {visibleDecisionItems.length === 0 && (
              <li className="px-3 py-6 text-center text-xs text-muted-foreground">
                No decisions in this filter.
              </li>
            )}
          </ul>

          <div
            className="flex min-w-0 flex-col justify-between"
            data-decision-id={activeDecision.id}
            data-slot="decision-stage"
          >
            <div className="flex flex-col gap-3 p-3 sm:p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">
                      #{activeDecision.rank}
                    </span>
                    <h3 className="text-sm font-semibold text-foreground">
                      {activeDecision.title}
                    </h3>
                    <span
                      className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs whitespace-nowrap text-foreground"
                      data-slot="decision-stage-attribution"
                    >
                      {activeDecision.agent} via {activeDecision.human}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {activeDecision.rankingReason}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'rounded-md border px-2 py-0.5 font-mono text-xs',
                      activeDrift
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                        : activeStatus === 'merged'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'border-border bg-muted/40 text-muted-foreground'
                    )}
                    data-slot="decision-revision-badge"
                    data-stale={activeDrift ? 'true' : 'false'}
                  >
                    {activeDrift
                      ? 'Stale revision'
                      : activeStatus === 'merged'
                        ? 'Merged'
                        : `rev ${shortRevisionHash(activeRevision.headDigest)}`}
                  </span>
                  {onTriggerDecisionDrift && activeStatus !== 'merged' && (
                    <Button
                      aria-label={`Pull live edit on ${activeDecision.title}`}
                      data-slot="decision-trigger-drift"
                      onClick={() => triggerDecisionDrift(activeDecision.id)}
                      size="xs"
                      variant="outline"
                    >
                      <RefreshCw />
                      Pull live edit
                    </Button>
                  )}
                </div>
              </div>

              {activeDrift && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                  data-slot="decision-drift-banner"
                  role="alert"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <TriangleAlert className="size-4 shrink-0" />
                    <span>
                      {activeDrift === 'live-base'
                        ? 'Live base revision moved since this decision opened. Approval is blocked until you refresh.'
                        : 'Branch draft changed since this decision opened. Approval is blocked until you refresh.'}
                    </span>
                  </div>
                  <Button
                    data-slot="decision-refresh-revision"
                    onClick={() => refreshDecision(activeDecision.id)}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCw />
                    Refresh diff
                  </Button>
                </div>
              )}

              {activeDecision.renderEvidence({
                blockedFiles,
                comments,
                decision: activeDecision,
                disposition: activeStatus,
                drift: activeDrift,
                editOpen: editingDecisionId === activeDecision.id,
                onCloseEdit: () => setEditingDecisionId(null),
                onUpdateDoc: (docId, nextDoc, options) =>
                  updateDecisionDoc(activeDecision.id, docId, nextDoc, options),
                snapshotsById: evidenceSnapshotsById,
                statusesById: decisionStatusesById,
              })}
            </div>

            <footer
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-3 py-2.5 sm:px-4"
              data-slot="decision-footer"
            >
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                {activeDecision.editable && activeStatus !== 'merged' ? (
                  <Button
                    data-slot="decision-edit-plan"
                    onClick={() =>
                      setEditingDecisionId((current) =>
                        current === activeDecision.id ? null : activeDecision.id
                      )
                    }
                    size="sm"
                    variant="outline"
                  >
                    <Pencil />
                    Edit
                  </Button>
                ) : (
                  <MiddleTruncate className="max-w-[200px] font-mono text-xs text-muted-foreground">
                    {activeDecision.primaryPath}
                  </MiddleTruncate>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {activeStatus !== 'pending' &&
                  activeStatus !== 'merged' &&
                  !activeDrift && (
                    <Button
                      data-slot="decision-undo"
                      onClick={() => undoDecision(activeDecision.id)}
                      size="sm"
                      variant="ghost"
                    >
                      <Undo2 />
                      Undo
                    </Button>
                  )}
                <Button
                  data-slot="decision-reject"
                  disabled={activeStatus === 'merged'}
                  onClick={() => decideDecision(activeDecision.id, 'rejected')}
                  size="sm"
                  variant={
                    activeStatus === 'rejected' ? 'secondary' : 'outline'
                  }
                >
                  <X />
                  {activeStatus === 'rejected' ? 'Rejected' : 'Reject'}
                </Button>
                <Button
                  data-slot="decision-approve"
                  data-stale={activeDrift ? 'true' : 'false'}
                  disabled={activeDrift !== null || activeStatus === 'merged'}
                  onClick={() => decideDecision(activeDecision.id, 'accepted')}
                  size="sm"
                  variant={
                    activeStatus === 'accepted' ? 'secondary' : 'default'
                  }
                >
                  <Check />
                  {activeStatus === 'merged'
                    ? 'Merged'
                    : activeStatus === 'accepted'
                      ? 'Approved'
                      : 'Approve'}
                </Button>
              </div>
            </footer>
          </div>
        </div>
      </section>

      {inboxCard}
    </div>
  );
}

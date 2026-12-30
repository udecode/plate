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
import {
  type Block,
  createEditor as createCoreEditor,
  decorationFacet,
  definePlugin,
  type DocumentJSON,
  type Editor as CoreEditor,
  type ElementNode,
  elementOf,
  HistoryPlugin,
  type NodeKey,
  type Plugin,
  point,
  provide,
  rangeOf,
  rootsReplace,
  selectionOf,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import { defineLens } from 'platejs/labs/lens';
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
  createMultiBufferDecorationSource,
  resolveMultiBufferAnchorTarget,
  useMultiBuffer,
} from 'platejs/labs/workspace/react';
import {
  createEditor as createReactEditor,
  type Editor as ReactEditor,
  EditorRoot,
  PlateView,
  useGlobalHistoryShortcuts,
  widgetView,
} from 'platejs/react';
import * as React from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import { DocumentDiff } from '@/registry/components/editor/diff';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

/** One changed document in a workspace branch, as the inbox reviews it. */
export interface BranchInboxDocSnapshot {
  /** Branch head. `null` when the branch deletes the document. */
  readonly after: DocumentJSON | null;
  readonly baseRevision?: string;
  /** Live base. `null` when the branch creates the document. */
  readonly before: DocumentJSON | null;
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
  onRefreshDecision?: (decision: BranchInboxDecision) => void;
  onStageRefactor?: (plan: WorkspaceRefactorPlan) => void;
  /** Optional host action beside the decision revision badge (e.g. simulating a live edit). */
  onTriggerDecisionDrift?: (decisionId: string) => void;
}

export interface CreateBranchInboxMultiBufferOptions {
  readonly author?: string;
  readonly onActiveDocChange?: (docId: string) => void;
  readonly onEditDocs?: (
    updates: Readonly<Record<string, DocumentJSON>>
  ) => void;
  readonly onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  readonly plugins?: readonly Plugin[];
  readonly readOnly?: boolean;
  readonly renderExcerptHeader?: (
    excerpt: MultiBufferExcerpt
  ) => React.ReactNode;
}

export interface BranchInboxMultiBufferSyncInput {
  readonly files: readonly BranchInboxFileEntry[];
  readonly onActiveDocChange?: (docId: string) => void;
  readonly onEditDocs?: (
    updates: Readonly<Record<string, DocumentJSON>>
  ) => void;
  readonly onEditRefused?: (refusal: MultiBufferEditRefusal) => void;
  readonly readOnly?: boolean;
  readonly snapshots: readonly BranchInboxDocSnapshot[];
}

export type BranchInboxDecorationSource = Readonly<{
  id: string;
  observe: (ctx: {
    readonly editor?: ReactEditor;
    readonly refresh: (arg?: unknown) => void;
  }) => () => void;
  read: (ctx?: {
    readonly editor?: ReactEditor;
    readonly entry?: readonly [unknown, readonly number[]];
  }) => readonly unknown[];
}>;

export interface BranchInboxMultiBuffer {
  readonly decorations: readonly BranchInboxDecorationSource[];
  readonly diffDecorations: BranchInboxDecorationSource;
  readonly dispose: () => void;
  readonly excerptDecorations: BranchInboxDecorationSource;
  readonly focusDoc: (docId: string, container?: HTMLElement | null) => boolean;
  readonly getRawDocId: (workspaceDocId: DocId) => string;
  readonly multiBuffer: MultiBuffer;
  readonly stageRefactor: (plan: WorkspaceRefactorPlan) => readonly string[];
  readonly sync: (input: BranchInboxMultiBufferSyncInput) => void;
  readonly undoManager: WorkspaceUndoManager;
  readonly workspace: Workspace;
}

const blocksOf = (reader: CoreEditor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

type InboxMode = 'decisions' | 'files';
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
  readonly waitingOnLabel: string | null;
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

const hashCanonicalJson = (input: string): string => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2_654_435_761);
    h2 = Math.imul(h2 ^ ch, 1_597_334_677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
};

/** Stable canonical digest of a document's content, used to pin reviews. */
export function digestBranchDocument(doc: DocumentJSON | null): string {
  return doc
    ? hashCanonicalJson(JSON.stringify(canonicalizeValue(doc)))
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
  const liveValue = (docId: DocId) => {
    const docEditor = workspace.doc(docId).editor();
    return docEditor ? valueOf(docEditor) : null;
  };

  for (const docId of diff.created) {
    const live = workspace.doc(docId).snapshot();
    if (live.status === 'ready') continue;
    const after = valueOf(branch.doc(docId));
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

  const heads = new Map<string, DocumentJSON>();
  for (const file of approved) {
    if (file.changeKind === 'deleted') continue;
    const head =
      file.changeKind === 'created'
        ? valueOf(sourceBranch.doc(file.docId as DocId))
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
        staged.update((tx) => {
          rootsReplace(tx, 'main', head.children);
        });
      }
    }

    const txid = `branch-inbox-merge-${crypto.randomUUID()}`;
    const result = cohort.merge({
      txid,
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
      // The merge rewrites a doc by removing every block, which LockPlugin
      // vetoes without failing the merge. `validate` proved the locked blocks
      // are unchanged, so replace those docs in place, in the same transaction.
      const landed = result.modified.filter((docId) => {
        const head = heads.get(docId);
        const live = workspace.doc(docId).editor();
        if (!head || !live) return false;
        const isLive = () =>
          digestBranchDocument(valueOf(live)) === digestBranchDocument(head);
        if (!isLive()) {
          live.update(
            (tx) => {
              rootsReplace(tx, 'main', head.children);
            },
            {
              merge: false,
              tags: ['workspace:branch-merge', txid],
            }
          );
        }
        return isLive();
      });
      return {
        mergedDocIds: [...result.created, ...result.deleted, ...landed],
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
  const modifiedHeads = new Map<DocId, DocumentJSON>();
  for (const [docId, docDiff] of prevDiff.modified) {
    modifiedHeads.set(docId, docDiff.head);
  }
  const createdDocs = prevDiff.created.map((docId) => ({
    doc: valueOf(branch.doc(docId)),
    docId,
  }));
  const deletedDocIds = [...prevDiff.deleted];
  branch.destroy();

  const nextBranch = createWorkspaceBranch(workspace);
  for (const [docId, head] of modifiedHeads) {
    nextBranch.doc(docId).update((tx) => {
      rootsReplace(tx, 'main', head.children);
    });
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
    (updates: Readonly<Record<string, DocumentJSON>>) => {
      let changed = false;
      for (const [docId, next] of Object.entries(updates)) {
        const current = valueOf(review.branch.doc(docId as DocId));
        if (digestBranchDocument(current) === digestBranchDocument(next)) {
          continue;
        }
        review.branch.doc(docId as DocId).update((tx) => {
          rootsReplace(tx, 'main', next.children);
        });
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
  before: DocumentJSON | null,
  after: DocumentJSON | null,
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
  const locked = (block: ElementNode) => isLockedElement(block, extraLocked);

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

  let excerptDecorationsRef: ReturnType<
    typeof createMultiBufferDecorationSource<ReactEditor>
  > | null = null;
  const BranchInboxExcerptWidgetView = ({ widget }: { widget: string }) => {
    const src = excerptDecorationsRef;
    const itemKey = widget.startsWith('branch-inbox-excerpt:')
      ? widget.slice('branch-inbox-excerpt:'.length)
      : widget;
    const item = src?.getDecorations().find((entry) => entry.key === itemKey);
    return item?.render?.() ?? null;
  };
  const BranchInboxExcerptsPlugin = definePlugin({
    key: 'branchInboxExcerpts',
    build() {
      return [
        widgetView({
          component: BranchInboxExcerptWidgetView,
          name: 'branch-inbox-excerpt',
        }),
        provide(decorationFacet, {
          decorate: ({ editor }) => {
            const src = excerptDecorationsRef;
            if (!src) return [];
            const topBlocks = blocksOf(editor);
            return src.getDecorations().flatMap((item) => {
              const blk = topBlocks[item.blockIndex];
              if (!blk) return [];
              return [
                {
                  at: point(item.side < 0 ? blk.at : blk.end + 1, blk.root),
                  block: true,
                  key: `branch-inbox-excerpt:${item.key}`,
                  kind: 'widget' as const,
                },
              ];
            });
          },
          observe: ({ refresh }) => {
            let active = true;
            const stop =
              excerptDecorationsRef?.observe({ refresh }) ?? (() => {});
            if (multiBuffer.excerpts().length > 0) {
              queueMicrotask(() => {
                if (active && !disposed) refresh();
              });
            }
            return () => {
              active = false;
              stop();
            };
          },
          pluginKey: 'branchInboxExcerpts',
        }),
      ];
    },
  });

  const BranchInboxDiffPlugin = definePlugin({
    key: 'branchInboxBlockDiff',
    build() {
      return [
        provide(decorationFacet, {
          decorate: ({ editor }) => {
            const topBlocks = blocksOf(editor);
            const out: Array<{
              readonly attrs: Readonly<Record<string, string>>;
              readonly kind: 'node';
              readonly node: NodeKey;
            }> = [];
            for (
              let blockIndex = 0;
              blockIndex < topBlocks.length;
              blockIndex += 1
            ) {
              const blk = topBlocks[blockIndex];
              const loc = multiBuffer.locateBlock(blockIndex);
              if (!loc) continue;
              const blockDiff = blockDiffByWsId.get(loc.docId);
              if (!blockDiff) continue;
              const status =
                (loc.sourceBlockId
                  ? blockDiff.statusById.get(loc.sourceBlockId)
                  : undefined) ??
                blockDiff.statusByIndex.get(loc.sourcePath[0] ?? -1);
              if (!status) continue;
              out.push({
                attrs: { 'data-branch-diff': status },
                kind: 'node',
                node: blk.key,
              });
            }
            return out;
          },
          observe: ({ refresh }) => {
            let active = true;
            const trigger = () => refresh();
            diffListeners.add(trigger);
            const stopMb = multiBuffer.subscribe(trigger);
            if (multiBuffer.excerpts().length > 0) {
              queueMicrotask(() => {
                if (active && !disposed) refresh();
              });
            }
            return () => {
              active = false;
              diffListeners.delete(trigger);
              stopMb();
            };
          },
          pluginKey: 'branchInboxBlockDiff',
        }),
      ];
    },
  });

  const multiBuffer = createMultiBuffer(workspace, {
    author: options.author,
    autoOpen: false,
    createEditor: ({ plugins: bridgePlugins }): ReactEditor => {
      const flatBridgePlugins: Plugin[] = [];
      const pushPlugin = (entry: unknown) => {
        if (Array.isArray(entry)) {
          for (const nested of entry) pushPlugin(nested);
        } else if (entry && typeof entry === 'object') {
          flatBridgePlugins.push(entry as Plugin);
        }
      };
      for (const entry of bridgePlugins) pushPlugin(entry);

      const compositePlugins = plugins.filter(
        (plugin) => (plugin as { key?: string })?.key !== 'lock'
      );
      return createReactEditor({
        plugins: [
          ...compositePlugins,
          HistoryPlugin.configure({ enabled: false }),
          ...flatBridgePlugins,
          BranchInboxExcerptsPlugin,
          BranchInboxDiffPlugin,
        ] as readonly Plugin[],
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
    const updates: Record<string, DocumentJSON> = {};
    let changed = false;

    for (const entry of delta.entries) {
      if (entry.kind !== 'upsert' || !entry.bodyChanged) continue;
      const liveEditor = workspace.doc(entry.docId).editor();
      const liveDoc = liveEditor ? valueOf(liveEditor) : undefined;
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

  const stopEditorSub = multiBuffer.editor.subscribe(() => {
    if (disposed) return;
    const selRange = rangeOf(selectionOf(multiBuffer.editor));
    if (!selRange) return;
    const blockIndex = blocksOf(multiBuffer.editor).findIndex(
      (blk) => selRange.focus.pos >= blk.at && selRange.focus.pos <= blk.end + 1
    );
    if (blockIndex === -1) return;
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

  const diffDecorations: BranchInboxDecorationSource = Object.freeze({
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
    read: (ctx) => {
      const entry = ctx?.entry;
      if (!entry || entry[1].length !== 1) return [];
      const [blockIndex] = entry[1];
      if (blockIndex === undefined) return [];
      const loc = multiBuffer.locateBlock(blockIndex);
      if (!loc) return [];
      const blockDiff = blockDiffByWsId.get(loc.docId);
      if (!blockDiff) return [];
      const status =
        (loc.sourceBlockId
          ? blockDiff.statusById.get(loc.sourceBlockId)
          : undefined) ?? blockDiff.statusByIndex.get(loc.sourcePath[0] ?? -1);
      if (!status) return [];

      return [
        {
          at: [blockIndex],
          attributes: { 'data-branch-diff': status },
          key: `branch-diff:${loc.compositeBlockId || String(blockIndex)}`,
          kind: 'node',
        },
      ];
    },
  });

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
          branch.doc(wsId).update((tx) => {
            rootsReplace(tx, 'main', nextDoc.children);
          });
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
      Readonly<{ next: DocumentJSON; rawId: string; wsId: DocId }>
    > = [];
    const extraUpdates: Record<string, DocumentJSON> = {};

    for (const planned of plan.docs) {
      if (planned.matchCount === 0) continue;
      const next = planned.nextDocument as DocumentJSON;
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
          branch.doc(target.wsId).update((tx) => {
            rootsReplace(tx, 'main', target.next.children);
          });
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
    const blk = blocksOf(multiBuffer.editor)[blockIndex];
    if (blk) {
      multiBuffer.setSelection({
        kind: 'text',
        range: span(blk.start, blk.start, blk.root),
      });
    }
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
  readonly onExpand: (excerptId: string) => void;
  readonly onInspectDiff: (docId: string) => void;
  readonly onMount: (docId: string) => void;
  readonly publish: (
    entries: ReadonlyMap<string, ExcerptHeaderSnapshot>,
    handlers: Readonly<{
      onDecide: (
        docId: string,
        disposition: Exclude<BranchFileDisposition, 'blocked'>
      ) => void;
      onExpand: (excerptId: string) => void;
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
    onExpand: (_excerptId: string) => {},
    onInspectDiff: (_docId: string) => {},
    onMount: (_docId: string) => {},
  };
  const listeners = new Set<() => void>();

  return {
    get: (docId) => entries.get(docId),
    onDecide: (docId, disposition) => handlers.onDecide(docId, disposition),
    onExpand: (excerptId) => handlers.onExpand(excerptId),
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
  const mounted = header !== undefined;
  React.useEffect(() => {
    if (mounted) store.onMount(docId);
  }, [docId, mounted, store]);
  if (!header) return null;

  const { file, hasRequestChange, isSelected, totalBlocks, waitingOnLabel } =
    header;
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
            onClick={() => store.onExpand(excerpt.id)}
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
          <PlateView
            aria-label="Branch live excerpts"
            className={cn(
              'min-h-full w-full space-y-1.5 text-sm leading-relaxed outline-none',
              '[&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:rounded-r-xs! [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:border-l-2! [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:border-l-transparent [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:pl-2.5! [&_[data-editor-node=element]:not([data-editor-inline]):not(a)]:pr-2!',
              '[&_[data-locked=true]]:mx-0! [&_[data-locked=true]]:bg-muted/50! [&_[data-locked=true]]:text-muted-foreground',
              '[&_[data-branch-diff=added]:not(:has([data-multibuffer-slot=header]))]:rounded-r-xs! [&_[data-branch-diff=added]:not(:has([data-multibuffer-slot=header]))]:border-l-emerald-500/70! [&_[data-branch-diff=added]:not(:has([data-multibuffer-slot=header]))]:bg-emerald-500/6',
              '[&_[data-branch-diff=added]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:border-l-emerald-500/70! [&_[data-branch-diff=added]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:bg-emerald-500/6',
              '[&_[data-branch-diff=modified]:not(:has([data-multibuffer-slot=header]))]:rounded-r-xs! [&_[data-branch-diff=modified]:not(:has([data-multibuffer-slot=header]))]:border-l-foreground/60! [&_[data-branch-diff=modified]:not(:has([data-multibuffer-slot=header]))]:bg-foreground/[0.03]',
              '[&_[data-branch-diff=modified]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:border-l-foreground/60! [&_[data-branch-diff=modified]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:bg-foreground/[0.03]',
              '[&_[data-branch-diff=locked]:not(:has([data-multibuffer-slot=header]))]:rounded-r-xs! [&_[data-branch-diff=locked]:not(:has([data-multibuffer-slot=header]))]:border-l-muted-foreground/45! [&_[data-branch-diff=locked]:not(:has([data-multibuffer-slot=header]))]:bg-muted/50! [&_[data-branch-diff=locked]:not(:has([data-multibuffer-slot=header]))]:text-muted-foreground',
              '[&_[data-branch-diff=locked]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:border-l-muted-foreground/45! [&_[data-branch-diff=locked]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:bg-muted/50! [&_[data-branch-diff=locked]:has([data-multibuffer-slot=header])_[data-editor-node=element]]:text-muted-foreground'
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
      onExpand: (excerptId) => {
        session.multiBuffer.updateExcerpt(excerptId, {
          range: { kind: 'full' },
        });
      },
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
      setPendingRepinIds((prev) => new Set(prev).add(decisionId));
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
      ? session.undoManager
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
              undoManager={session.undoManager}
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

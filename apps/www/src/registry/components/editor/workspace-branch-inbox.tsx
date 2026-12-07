'use client';

import { cn } from 'cn';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  FileText,
  GitBranch,
  Lock,
  MessageSquareText,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { EditorDocumentValue, PluginReference } from 'platejs';
import {
  type DocId,
  type DocSummaryInput,
  parseDocUrl,
  type Workspace,
  type WorkspaceBranch,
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
  readonly locked?: boolean;
  readonly lockedBlockIds?: readonly string[];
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

export interface WorkspaceBranchInboxProps {
  branchId: string;
  /** Trailing toolbar content, such as a start-over button. */
  actions?: React.ReactNode;
  branchTitle?: string;
  className?: string;
  currentUserId?: string;
  defaultComments?: readonly BranchReviewComment[];
  defaultPanel?: InboxPanel | null;
  defaultRefactorQuery?: Partial<WorkspaceRefactorQuery>;
  /** Isolated render plugins for `<DocumentDiff>`. */
  plugins?: readonly PluginReference[];
  policy?: BranchWriteSetPolicy;
  /** Docs the find/replace panel scans. Defaults to every branch head. */
  refactorDocs?: readonly WorkspaceRefactorDocInput[];
  snapshots: readonly BranchInboxDocSnapshot[];
  onCommentsChange?: (comments: readonly BranchReviewComment[]) => void;
  onMerge?: (
    files: readonly BranchInboxFileEntry[]
  ) => Promise<SelectiveBranchMergeResult> | SelectiveBranchMergeResult;
  onRebase?: (
    files: readonly BranchInboxFileEntry[]
  ) => Promise<RebaseApprovedResult> | RebaseApprovedResult;
  onStageRefactor?: (plan: WorkspaceRefactorPlan) => void;
}

type InboxPanel = 'comments' | 'refactor';
type InboxFilter = 'all' | 'blocked' | 'comments' | 'pending';
type InboxNotice = Readonly<{
  message: string;
  rebase?: boolean;
  tone: 'error' | 'success';
}>;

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

const canonicalSerialize = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSerialize(item)).join(',')}]`;
  }
  const entries = Object.keys(value)
    .sort()
    .flatMap((key) => {
      const entry = (value as Record<string, unknown>)[key];
      return entry === undefined
        ? []
        : [`${JSON.stringify(key)}:${canonicalSerialize(entry)}`];
    });
  return `{${entries.join(',')}}`;
};

/** Stable canonical FNV-1a digest of a document's content, used to pin reviews. */
export function digestBranchDocument(doc: EditorDocumentValue | null): string {
  if (!doc) return 'none';
  const source = canonicalSerialize([doc.children, doc.roots ?? null]);
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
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
      summary: summary ?? undefined,
    });
  }
  for (const docId of diff.deleted) {
    const before = liveValue(docId);
    if (!before) continue;
    snapshots.push({
      ...describe(docId, workspace.doc(docId).summary()),
      after: null,
      baseRevision: digestBranchDocument(before),
      before,
      changeKind: 'deleted',
      headDigest: 'deleted',
    });
  }
  for (const [docId, docDiff] of diff.modified) {
    if (docDiff.empty) continue;
    const headDigest = digestBranchDocument(docDiff.head);
    if (digestBranchDocument(liveValue(docId)) === headDigest) continue;
    snapshots.push({
      ...describe(docId, workspace.doc(docId).summary()),
      after: docDiff.head,
      baseRevision: digestBranchDocument(docDiff.base),
      before: docDiff.base,
      changeKind: 'modified',
      headDigest,
    });
  }
  return snapshots.sort((a, b) => a.path.localeCompare(b.path));
}

const collectDocLinkTargets = (value: unknown, out: Set<string>, depth = 0) => {
  if (depth > 64 || typeof value !== 'object' || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) collectDocLinkTargets(item, out, depth + 1);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'url' || key === 'docUrl') && typeof child === 'string') {
      const parsed = parseDocUrl(child);
      if (parsed) out.add(parsed.id);
    } else {
      collectDocLinkTargets(child, out, depth + 1);
    }
  }
};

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

  const cohort = workspace.branch();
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
          const targets = new Set<string>();
          collectDocLinkTargets(head, targets);
          const dangling = [...targets].find((id) => unlandedIds.has(id));
          if (dangling) {
            return {
              message: `${snapshotById.get(docId)?.path ?? docId} links to ${snapshotById.get(dangling)?.path ?? dangling}, which will not exist after this merge.`,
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

const countBlockChanges = (
  before: EditorDocumentValue | null,
  after: EditorDocumentValue | null
) => {
  const remaining = new Map<string, number>();
  for (const block of before?.children ?? []) {
    const key = JSON.stringify(block);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let addedCount = 0;
  for (const block of after?.children ?? []) {
    const key = JSON.stringify(block);
    const count = remaining.get(key) ?? 0;
    if (count > 0) remaining.set(key, count - 1);
    else addedCount += 1;
  }
  let removedCount = 0;
  for (const count of remaining.values()) removedCount += count;
  return {
    addedCount,
    hunkCount: Math.max(addedCount, removedCount),
    removedCount,
  };
};

const toInboxEntry = (snap: BranchInboxDocSnapshot): BranchInboxFileEntry => ({
  ...countBlockChanges(snap.before, snap.after),
  baseRevision: snap.baseRevision ?? digestBranchDocument(snap.before),
  changeKind: snap.changeKind,
  cloudSafePrivate: snap.cloudSafePrivate,
  disposition: 'pending',
  docId: snap.docId,
  headDigest: snap.headDigest ?? digestBranchDocument(snap.after),
  locked: snap.locked,
  path: snap.path,
  readOnly: snap.readOnly,
  title: snap.title,
});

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

export function WorkspaceBranchInbox({
  actions,
  branchId,
  branchTitle,
  className,
  currentUserId = 'reviewer',
  defaultComments = EMPTY_COMMENTS,
  defaultPanel = null,
  defaultRefactorQuery,
  plugins,
  policy = EMPTY_POLICY,
  refactorDocs,
  snapshots,
  onCommentsChange,
  onMerge,
  onRebase,
  onStageRefactor,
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

  const [comments, setComments] = React.useState(defaultComments);
  const [filter, setFilter] = React.useState<InboxFilter>('all');
  const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(
    new Set()
  );
  const [panel, setPanel] = React.useState<InboxPanel | null>(defaultPanel);
  const [fenceOpen, setFenceOpen] = React.useState(false);
  const [notice, setNotice] = React.useState<InboxNotice | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const railRef = React.useRef<HTMLUListElement>(null);

  const triage = triageBranchComments(comments, { status: 'open' });
  const commentDocIds = new Set(
    triage.comments.map((comment) => comment.docId)
  );
  const requestChangeDocIds = new Set(
    triage.comments
      .filter((comment) => comment.decision === 'request-change')
      .map((comment) => comment.docId)
  );
  const visibleFiles = files.filter((file) => {
    if (filter === 'pending') return file.disposition === 'pending';
    if (filter === 'blocked') return file.disposition === 'blocked';
    if (filter === 'comments') return commentDocIds.has(file.docId);
    return true;
  });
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

  const changeComments = (next: readonly BranchReviewComment[]) => {
    setComments(next);
    onCommentsChange?.(next);
  };
  const select = (docId: string) => {
    setSelectedId(docId);
    railRef.current
      ?.querySelector<HTMLButtonElement>(`[data-doc-id="${CSS.escape(docId)}"]`)
      ?.focus();
  };
  const decide = (disposition: Exclude<BranchFileDisposition, 'blocked'>) => {
    if (!selected) return;
    setFiles(
      applyFileDisposition(files, selected.docId, disposition, {
        baseRevision: selected.baseRevision,
        headDigest: selected.headDigest,
      })
    );
    setNotice(null);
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
  const merge = async () => {
    if (!onMerge) return;
    setBusy(true);
    try {
      const result = await onMerge(files);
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
    } finally {
      setBusy(false);
    }
  };
  const rebase = async () => {
    if (!onRebase) return;
    const result = await onRebase(files);
    setNotice(
      result.status === 'rebased'
        ? {
            message: 'Rebased onto live. Re-review the updated docs.',
            tone: 'success',
          }
        : { message: result.message, tone: 'error' }
    );
  };
  const togglePanel = (next: InboxPanel) =>
    setPanel(panel === next ? null : next);
  const hidePrivate =
    selected?.disposition === 'blocked' && selected.cloudSafePrivate;

  return (
    <div
      className={cn(
        'flex min-h-[560px] w-full flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs',
        className
      )}
      data-slot="workspace-branch-inbox"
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
          onStage={
            onStageRefactor &&
            ((plan) => {
              onStageRefactor(plan);
              setNotice({
                message: `Staged ${plan.totalMatches} replacements into the branch. Changed docs need review again.`,
                tone: 'success',
              });
            })
          }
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
                <div className="ml-auto flex items-center gap-1">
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
              ) : (
                <DocumentDiff
                  after={snapshot.after ?? EMPTY_DOC}
                  afterLabel="Branch"
                  before={snapshot.before ?? EMPTY_DOC}
                  beforeLabel="Live"
                  className="min-h-0 flex-1 p-3"
                  key={`${selected.docId}:${selected.headDigest}`}
                  plugins={plugins}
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
}

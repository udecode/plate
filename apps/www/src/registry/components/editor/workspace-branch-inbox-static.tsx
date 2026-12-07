import { cn } from 'cn';
import {
  type BranchDocChangeKind,
  type BranchFolderNode,
  type BranchInboxFileEntry,
  type BranchReviewComment,
  type BranchWriteSetPolicy,
  buildBranchFolderTree,
  evaluateBranchWriteSet,
  triageBranchComments,
} from 'platejs/workspace/branch-inbox';

import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

export interface WorkspaceBranchInboxStaticProps {
  branchId: string;
  files: readonly BranchInboxFileEntry[];
  branchTitle?: string;
  className?: string;
  comments?: readonly BranchReviewComment[];
  /** Re-evaluates the write-set fence on the server before rendering. */
  policy?: BranchWriteSetPolicy;
}

const EMPTY_COMMENTS: readonly BranchReviewComment[] = [];

const KIND_LETTER: Record<BranchDocChangeKind, string> = {
  created: 'A',
  deleted: 'D',
  modified: 'M',
};

const DISPOSITION_LABEL: Record<BranchInboxFileEntry['disposition'], string> = {
  approved: 'Approved',
  blocked: 'Blocked',
  pending: 'Pending',
  rejected: 'Rejected',
};

function FolderList({ node }: { node: BranchFolderNode }) {
  return (
    <ul className="flex flex-col gap-0.5 pl-3 first:pl-0">
      {node.folders.map((folder) => (
        <li key={folder.path}>
          <details open>
            <summary className="cursor-default list-none py-0.5 text-xs font-medium text-muted-foreground">
              {folder.name}/{' '}
              <span className="tabular-nums">({folder.totalFiles})</span>
            </summary>
            <FolderList node={folder} />
          </details>
        </li>
      ))}
      {node.files.map((file) => (
        <li
          className="flex items-center gap-1.5 py-0.5 text-sm"
          data-slot="branch-inbox-static-file"
          data-state={file.disposition}
          key={file.docId}
        >
          <span
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded-sm font-mono text-xs font-semibold',
              file.changeKind === 'created' &&
                'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
              file.changeKind === 'deleted' &&
                'bg-destructive/10 text-destructive',
              file.changeKind === 'modified' &&
                'bg-amber-500/10 text-amber-700 dark:text-amber-400'
            )}
          >
            {KIND_LETTER[file.changeKind]}
          </span>
          <MiddleTruncate>
            {file.path.slice(file.path.lastIndexOf('/') + 1)}
          </MiddleTruncate>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            +{file.addedCount} -{file.removedCount}
          </span>
          <span
            className={cn(
              'shrink-0 rounded-full px-1.5 py-px text-xs font-medium',
              file.disposition === 'approved' &&
                'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
              file.disposition === 'blocked' &&
                'bg-destructive/10 text-destructive',
              file.disposition === 'pending' &&
                'bg-muted text-muted-foreground',
              file.disposition === 'rejected' &&
                'bg-muted text-muted-foreground line-through'
            )}
          >
            {DISPOSITION_LABEL[file.disposition]}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function WorkspaceBranchInboxStatic({
  branchId,
  branchTitle,
  className,
  comments = EMPTY_COMMENTS,
  files,
  policy,
}: WorkspaceBranchInboxStaticProps) {
  const evaluation = policy ? evaluateBranchWriteSet(files, policy) : null;
  const reviewed = evaluation?.files ?? files;
  const violations =
    evaluation?.violations ??
    reviewed
      .filter((file) => file.disposition === 'blocked')
      .map((file) => ({
        docId: file.docId,
        message:
          file.blockReason ?? `${file.path} is outside the branch's write set.`,
      }));
  const tree = buildBranchFolderTree(reviewed);
  const triage = triageBranchComments(comments, { status: 'open' });

  return (
    <section
      aria-label={`Review summary for ${branchTitle ?? branchId}`}
      className={cn(
        'flex w-full flex-col gap-3 rounded-xl border border-border bg-background p-4 text-foreground shadow-xs',
        className
      )}
      data-slot="workspace-branch-inbox-static"
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{branchTitle ?? branchId}</h3>
        <p className="text-xs text-muted-foreground tabular-nums">
          {tree.totalFiles} files · {tree.approvedCount} approved ·{' '}
          {tree.pendingCount} pending · {tree.rejectedCount} rejected ·{' '}
          {tree.blockedCount} blocked
        </p>
      </header>

      <FolderList node={tree} />

      {violations.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <span className="font-medium">Write-set fence</span>
          <ul className="flex flex-col gap-0.5">
            {violations.map((violation) => (
              <li key={violation.docId}>{violation.message}</li>
            ))}
          </ul>
        </div>
      )}

      {triage.groups.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <span className="text-xs text-muted-foreground">
            {triage.openCount} open comments · {triage.requestChangeCount}{' '}
            change requests
          </span>
          {triage.groups.map((group) => (
            <div className="flex flex-col gap-1" key={group.docId}>
              <span className="font-mono text-xs font-medium">
                {group.docPath}
              </span>
              {group.comments.map((comment) => (
                <p className="text-sm" key={comment.id}>
                  <span className="font-medium">{comment.authorId}</span>
                  {comment.decision === 'request-change' && (
                    <span className="ml-1.5 rounded-full bg-amber-500/10 px-1.5 py-px text-xs font-medium text-amber-700 dark:text-amber-400">
                      Change request
                    </span>
                  )}{' '}
                  <span className="text-muted-foreground">{comment.body}</span>
                </p>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

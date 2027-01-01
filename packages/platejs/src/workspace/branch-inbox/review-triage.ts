import { compareStrings } from '../../internal/engine-kit';
import type { BranchInboxFileEntry } from './review';

/** Interface defining branch review comment in the workspace branch review inbox and diff summary engine. */
export interface BranchReviewComment {
  readonly assignee?: string;
  readonly authorId: string;
  readonly blockId?: string;
  readonly body: string;
  readonly createdAt: number;
  readonly decision?: 'comment' | 'request-change';
  readonly docId: string;
  readonly docPath: string;
  readonly id: string;
  readonly quote?: string;
  readonly status: 'open' | 'resolved';
  readonly updatedAt: number;
  readonly visibility?: 'internal' | 'shared';
}

/** Interface defining branch comment filter in the workspace branch review inbox and diff summary engine. */
export interface BranchCommentFilter {
  readonly assignee?: string;
  readonly decision?: 'comment' | 'request-change';
  readonly docId?: string;
  readonly status?: 'all' | 'open' | 'resolved';
}

/** Interface defining branch comment doc group in the workspace branch review inbox and diff summary engine. */
export interface BranchCommentDocGroup {
  readonly comments: readonly BranchReviewComment[];
  readonly docId: string;
  readonly docPath: string;
  readonly openCount: number;
  readonly requestChangeCount: number;
}

/** Interface defining branch comment triage result in the workspace branch review inbox and diff summary engine. */
export interface BranchCommentTriageResult {
  readonly comments: readonly BranchReviewComment[];
  readonly groups: readonly BranchCommentDocGroup[];
  readonly openCount: number;
  readonly requestChangeCount: number;
  readonly resolvedCount: number;
  readonly totalCount: number;
}

/** Interface defining format branch review feedback input in the workspace branch review inbox and diff summary engine. */
export interface FormatBranchReviewFeedbackInput {
  readonly branchId: string;
  readonly branchTitle?: string;
  readonly comments: readonly BranchReviewComment[];
  readonly files: readonly BranchInboxFileEntry[];
  readonly summaryNote?: string;
}

/** Interface defining branch review feedback packet in the workspace branch review inbox and diff summary engine. */
export interface BranchReviewFeedbackPacket {
  readonly approvedDocIds: readonly string[];
  readonly blockedDocIds: readonly string[];
  readonly branchId: string;
  readonly markdown: string;
  readonly openCommentCount: number;
  readonly pendingDocIds: readonly string[];
  readonly rejectedDocIds: readonly string[];
  readonly requestChangeCount: number;
}

const isOpen = ({ status }: BranchReviewComment): boolean => status === 'open';
const isOpenRequest = (comment: BranchReviewComment): boolean =>
  isOpen(comment) && comment.decision === 'request-change';
const countOpen = (comments: readonly BranchReviewComment[]) => ({
  openCount: comments.filter(isOpen).length,
  requestChangeCount: comments.filter(isOpenRequest).length,
});

/**
 * Filters and groups cross-doc branch review comments deterministically.
 */
export function triageBranchComments(
  comments: readonly BranchReviewComment[],
  { assignee, decision, docId, status }: BranchCommentFilter = {}
): BranchCommentTriageResult {
  const wantedStatus = status === 'all' ? undefined : status;
  const filtered = comments
    .filter(
      (comment) =>
        (!docId || comment.docId === docId) &&
        (!assignee || comment.assignee === assignee) &&
        (!decision || comment.decision === decision) &&
        (!wantedStatus || comment.status === wantedStatus)
    )
    .sort(
      (a, b) =>
        compareStrings(a.docId, b.docId) ||
        compareStrings(a.blockId ?? '', b.blockId ?? '') ||
        a.createdAt - b.createdAt ||
        compareStrings(a.id, b.id)
    );
  const commentsByDoc = new Map<string, BranchReviewComment[]>();
  for (const comment of filtered) {
    const list = commentsByDoc.get(comment.docId) ?? [];
    list.push(comment);
    commentsByDoc.set(comment.docId, list);
  }
  const groups = Array.from(commentsByDoc, ([id, list]) => ({
    comments: list,
    docId: id,
    docPath: list[0].docPath,
    ...countOpen(list),
  })).sort((a, b) => compareStrings(a.docPath, b.docPath));
  const counts = countOpen(filtered);
  return {
    comments: filtered,
    groups,
    ...counts,
    resolvedCount: filtered.length - counts.openCount,
    totalCount: filtered.length,
  };
}

/**
 * Formats Plannotator-style structured review feedback for coding agents
 * (Claude Code, Cursor, T3 Code) with per-file dispositions and inline comments.
 */
export function formatBranchReviewFeedback({
  branchId,
  branchTitle = branchId,
  comments,
  files,
  summaryNote,
}: FormatBranchReviewFeedbackInput): BranchReviewFeedbackPacket {
  const sorted = [...files].sort((a, b) => compareStrings(a.path, b.path));
  const findIds = (disposition: BranchInboxFileEntry['disposition']) =>
    sorted
      .filter((file) => file.disposition === disposition)
      .map(({ docId }) => docId);
  const approvedDocIds = findIds('approved');
  const blockedDocIds = findIds('blocked');
  const pendingDocIds = findIds('pending');
  const rejectedDocIds = findIds('rejected');
  const describe = (name: string, ids: readonly string[]) =>
    `- ${name} (${ids.length}): ${ids.join(', ') || 'none'}`;
  const lines = [
    `# Branch Review Feedback: ${branchTitle}`,
    `Branch ID: ${branchId}`,
    ...(summaryNote ? ['', summaryNote.trim()] : []),
    '',
    '## File Decisions',
    describe('Approved', approvedDocIds),
    describe('Rejected', rejectedDocIds),
    describe('Blocked by policy', blockedDocIds),
    describe('Pending', pendingDocIds),
  ];

  if (blockedDocIds.length > 0) lines.push('', '## Policy Violations');
  for (const file of sorted) {
    if (file.disposition !== 'blocked') continue;
    const {
      blockReason = 'Blocked by write-set fence.',
      path,
      violationCode = 'blocked',
    } = file;
    lines.push(`- \`${path}\` (${violationCode}): ${blockReason}`);
  }

  const triage = triageBranchComments(comments, { status: 'open' });
  if (triage.groups.length > 0) lines.push('', '## Open Review Comments');
  for (const group of triage.groups) {
    lines.push('', `### ${group.docPath}`);
    for (const comment of group.comments) {
      const { authorId, blockId, body, quote } = comment;
      const tag = isOpenRequest(comment) ? 'REQUEST CHANGE' : 'COMMENT';
      const anchor = blockId ? ` (block \`${blockId}\`)` : '';
      lines.push(`- [${tag}]${anchor} @${authorId}: ${body}`);
      if (quote) lines.push(`  > ${quote}`);
    }
  }
  return {
    approvedDocIds,
    blockedDocIds,
    branchId,
    markdown: lines.join('\n'),
    openCommentCount: triage.openCount,
    pendingDocIds,
    rejectedDocIds,
    requestChangeCount: triage.requestChangeCount,
  };
}

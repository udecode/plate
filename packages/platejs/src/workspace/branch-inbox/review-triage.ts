import { compareStrings } from '../values';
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

/**
 * Filters and groups cross-doc branch review comments deterministically.
 */
export function triageBranchComments(
  comments: readonly BranchReviewComment[],
  filter?: BranchCommentFilter
): BranchCommentTriageResult {
  const filtered = comments
    .filter((comment) => {
      if (filter?.docId && comment.docId !== filter.docId) return false;
      if (filter?.assignee && comment.assignee !== filter.assignee) {
        return false;
      }
      if (filter?.decision && comment.decision !== filter.decision) {
        return false;
      }
      if (
        filter?.status &&
        filter.status !== 'all' &&
        comment.status !== filter.status
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const docCmp = compareStrings(a.docId, b.docId);
      if (docCmp !== 0) return docCmp;
      const blockCmp = compareStrings(a.blockId ?? '', b.blockId ?? '');
      if (blockCmp !== 0) return blockCmp;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return compareStrings(a.id, b.id);
    });

  const groupMap = new Map<
    string,
    {
      comments: BranchReviewComment[];
      docId: string;
      docPath: string;
      openCount: number;
      requestChangeCount: number;
    }
  >();

  let openCount = 0;
  let resolvedCount = 0;
  let requestChangeCount = 0;

  for (const comment of filtered) {
    if (comment.status === 'open') openCount += 1;
    else resolvedCount += 1;
    if (comment.status === 'open' && comment.decision === 'request-change') {
      requestChangeCount += 1;
    }

    let group = groupMap.get(comment.docId);
    if (!group) {
      group = {
        comments: [],
        docId: comment.docId,
        docPath: comment.docPath,
        openCount: 0,
        requestChangeCount: 0,
      };
      groupMap.set(comment.docId, group);
    }
    group.comments.push(comment);
    if (comment.status === 'open') {
      group.openCount += 1;
      if (comment.decision === 'request-change') {
        group.requestChangeCount += 1;
      }
    }
  }

  const groups: BranchCommentDocGroup[] = [...groupMap.values()].sort((a, b) =>
    compareStrings(a.docPath, b.docPath)
  );

  return {
    comments: filtered,
    groups,
    openCount,
    requestChangeCount,
    resolvedCount,
    totalCount: filtered.length,
  };
}

/**
 * Formats Plannotator-style structured review feedback for coding agents
 * (Claude Code, Cursor, T3 Code) with per-file dispositions and inline comments.
 */
export function formatBranchReviewFeedback(
  input: FormatBranchReviewFeedbackInput
): BranchReviewFeedbackPacket {
  const approvedDocIds: string[] = [];
  const rejectedDocIds: string[] = [];
  const blockedDocIds: string[] = [];
  const pendingDocIds: string[] = [];

  const sortedFiles = [...input.files].sort((a, b) =>
    compareStrings(a.path, b.path)
  );
  for (const file of sortedFiles) {
    if (file.disposition === 'approved') approvedDocIds.push(file.docId);
    else if (file.disposition === 'rejected') rejectedDocIds.push(file.docId);
    else if (file.disposition === 'blocked') blockedDocIds.push(file.docId);
    else pendingDocIds.push(file.docId);
  }

  const triage = triageBranchComments(input.comments, { status: 'open' });
  const lines: string[] = [
    `# Branch Review Feedback: ${input.branchTitle ?? input.branchId}`,
    `Branch ID: ${input.branchId}`,
  ];
  if (input.summaryNote) {
    lines.push('', input.summaryNote.trim());
  }

  lines.push(
    '',
    '## File Decisions',
    `- Approved (${approvedDocIds.length}): ${approvedDocIds.length > 0 ? approvedDocIds.join(', ') : 'none'}`,
    `- Rejected (${rejectedDocIds.length}): ${rejectedDocIds.length > 0 ? rejectedDocIds.join(', ') : 'none'}`,
    `- Blocked by policy (${blockedDocIds.length}): ${blockedDocIds.length > 0 ? blockedDocIds.join(', ') : 'none'}`,
    `- Pending (${pendingDocIds.length}): ${pendingDocIds.length > 0 ? pendingDocIds.join(', ') : 'none'}`
  );

  if (blockedDocIds.length > 0) {
    lines.push('', '## Policy Violations');
    for (const file of sortedFiles) {
      if (file.disposition === 'blocked') {
        lines.push(
          `- \`${file.path}\` (${file.violationCode ?? 'blocked'}): ${file.blockReason ?? 'Blocked by write-set fence.'}`
        );
      }
    }
  }

  if (triage.groups.length > 0) {
    lines.push('', '## Open Review Comments');
    for (const group of triage.groups) {
      lines.push('', `### ${group.docPath}`);
      for (const comment of group.comments) {
        const tag =
          comment.decision === 'request-change'
            ? '[REQUEST CHANGE]'
            : '[COMMENT]';
        const anchor = comment.blockId ? ` (block \`${comment.blockId}\`)` : '';
        lines.push(`- ${tag}${anchor} @${comment.authorId}: ${comment.body}`);
        if (comment.quote) {
          lines.push(`  > ${comment.quote}`);
        }
      }
    }
  }

  return {
    approvedDocIds,
    blockedDocIds,
    branchId: input.branchId,
    markdown: lines.join('\n'),
    openCommentCount: triage.openCount,
    pendingDocIds,
    rejectedDocIds,
    requestChangeCount: triage.requestChangeCount,
  };
}

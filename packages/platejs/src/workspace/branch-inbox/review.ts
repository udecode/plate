import { compareStrings } from '../values';

/** Allowed branch doc change kind values ('created' | 'deleted' | 'modified') in the workspace branch review inbox and diff summary engine. */
export type BranchDocChangeKind = 'created' | 'deleted' | 'modified';

/** Allowed branch file disposition values ('approved' | 'blocked' | 'pending' | 'rejected') in the workspace branch review inbox and diff summary engine. */
export type BranchFileDisposition =
  | 'approved'
  | 'blocked'
  | 'pending'
  | 'rejected';

/** Allowed branch write set violation code values ('cloud-safe-private' | 'create-denied' | 'delete-denied' | 'doc-limit-exceeded' | 'doc-locked' (8 variants)) in the workspace branch review inbox and diff summary engine. */
export type BranchWriteSetViolationCode =
  | 'cloud-safe-private'
  | 'create-denied'
  | 'delete-denied'
  | 'doc-limit-exceeded'
  | 'doc-locked'
  | 'locked-block-tamper'
  | 'out-of-scope'
  | 'refactor-limit-exceeded';

/** Interface defining branch inbox file entry in the workspace branch review inbox and diff summary engine. */
export interface BranchInboxFileEntry {
  readonly addedCount: number;
  readonly baseRevision?: string;
  readonly blockReason?: string;
  readonly changeKind: BranchDocChangeKind;
  readonly cloudSafePrivate?: boolean;
  readonly disposition: BranchFileDisposition;
  readonly docId: string;
  readonly headDigest?: string;
  readonly hunkCount: number;
  readonly locked?: boolean;
  readonly path: string;
  readonly readOnly?: boolean;
  readonly removedCount: number;
  readonly title: string;
  readonly violationCode?: BranchWriteSetViolationCode;
}

/** Interface defining branch folder node in the workspace branch review inbox and diff summary engine. */
export interface BranchFolderNode {
  readonly approvedCount: number;
  readonly blockedCount: number;
  readonly files: readonly BranchInboxFileEntry[];
  readonly folders: readonly BranchFolderNode[];
  readonly name: string;
  readonly path: string;
  readonly pendingCount: number;
  readonly rejectedCount: number;
  readonly totalFiles: number;
}

/** Interface defining branch write set policy in the workspace branch review inbox and diff summary engine. */
export interface BranchWriteSetPolicy {
  readonly allowCreate?: boolean;
  readonly allowDelete?: boolean;
  readonly allowedDocIds?: readonly string[];
  readonly lockedDocIds?: readonly string[];
  readonly maxDocs?: number;
  readonly maxRefactorReplacements?: number;
  readonly privateDocIds?: readonly string[];
}

/** Interface defining branch write set violation in the workspace branch review inbox and diff summary engine. */
export interface BranchWriteSetViolation {
  readonly code: BranchWriteSetViolationCode;
  readonly docId: string;
  readonly message: string;
  readonly path: string;
}

/** Interface defining branch write set evaluation in the workspace branch review inbox and diff summary engine. */
export interface BranchWriteSetEvaluation {
  readonly blockedDocIds: readonly string[];
  readonly eligibleDocIds: readonly string[];
  readonly files: readonly BranchInboxFileEntry[];
  readonly ok: boolean;
  readonly violations: readonly BranchWriteSetViolation[];
}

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

export function normalizePath(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return 'untitled.md';
  return cleaned
    .split('/')
    .filter(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
    )
    .join('/');
}

/**
 * Builds a deterministic, sorted collapsible folder tree over branch file entries.
 */
export function buildBranchFolderTree(
  files: readonly BranchInboxFileEntry[]
): BranchFolderNode {
  interface MutableFolder {
    files: BranchInboxFileEntry[];
    folders: Map<string, MutableFolder>;
    name: string;
    path: string;
  }

  const root: MutableFolder = {
    files: [],
    folders: new Map(),
    name: '',
    path: '',
  };

  const sortedFiles = [...files].sort((a, b) => {
    const pathCmp = compareStrings(
      normalizePath(a.path),
      normalizePath(b.path)
    );
    if (pathCmp !== 0) return pathCmp;
    return compareStrings(a.docId, b.docId);
  });

  for (const file of sortedFiles) {
    const normalized = normalizePath(file.path);
    const segments = normalized.split('/');
    let cursor = root;
    let currentPath = '';
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      if (!seg) continue;
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      let child = cursor.folders.get(seg);
      if (!child) {
        child = {
          files: [],
          folders: new Map(),
          name: seg,
          path: currentPath,
        };
        cursor.folders.set(seg, child);
      }
      cursor = child;
    }
    cursor.files.push({ ...file, path: normalized });
  }

  const finalize = (folder: MutableFolder): BranchFolderNode => {
    const childFolders = [...folder.folders.values()]
      .sort((a, b) => compareStrings(a.name, b.name))
      .map(finalize);

    let approvedCount = 0;
    let blockedCount = 0;
    let pendingCount = 0;
    let rejectedCount = 0;
    let totalFiles = folder.files.length;

    for (const file of folder.files) {
      if (file.disposition === 'approved') approvedCount += 1;
      else if (file.disposition === 'blocked') blockedCount += 1;
      else if (file.disposition === 'rejected') rejectedCount += 1;
      else pendingCount += 1;
    }
    for (const child of childFolders) {
      approvedCount += child.approvedCount;
      blockedCount += child.blockedCount;
      pendingCount += child.pendingCount;
      rejectedCount += child.rejectedCount;
      totalFiles += child.totalFiles;
    }

    return {
      approvedCount,
      blockedCount,
      files: folder.files,
      folders: childFolders,
      name: folder.name,
      path: folder.path,
      pendingCount,
      rejectedCount,
      totalFiles,
    };
  };

  return finalize(root);
}

/**
 * Advisory write-set evaluation for MIT UI display and Pro prechecks.
 * Authoritative enforcement runs in Business `policy.workspaceSync`.
 */
export function evaluateBranchWriteSet(
  files: readonly BranchInboxFileEntry[],
  policy: BranchWriteSetPolicy
): BranchWriteSetEvaluation {
  const allowedSet =
    policy.allowedDocIds !== undefined ? new Set(policy.allowedDocIds) : null;
  const lockedSet = new Set(policy.lockedDocIds);
  const privateSet = new Set(policy.privateDocIds);
  const violations: BranchWriteSetViolation[] = [];
  const eligibleDocIds: string[] = [];
  const blockedDocIds: string[] = [];
  const evaluatedFiles: BranchInboxFileEntry[] = [];

  const overDocLimit =
    policy.maxDocs !== undefined &&
    Number.isFinite(policy.maxDocs) &&
    files.length > policy.maxDocs;

  for (const file of files) {
    let violationCode: BranchWriteSetViolationCode | undefined;
    let blockReason: string | undefined;

    if (file.cloudSafePrivate === true || privateSet.has(file.docId)) {
      violationCode = 'cloud-safe-private';
      blockReason = `CloudSafe private document "${file.path}" cannot be modified by an agent branch.`;
    } else if (file.locked === true || lockedSet.has(file.docId)) {
      violationCode = 'doc-locked';
      blockReason = `Locked document "${file.path}" cannot be modified in this branch.`;
    } else if (file.changeKind === 'created' && policy.allowCreate === false) {
      violationCode = 'create-denied';
      blockReason = `Agent branch creation of "${file.path}" is denied by write-set policy.`;
    } else if (file.changeKind === 'deleted' && policy.allowDelete === false) {
      violationCode = 'delete-denied';
      blockReason = `Agent branch deletion of "${file.path}" is denied by write-set policy.`;
    } else if (allowedSet !== null && !allowedSet.has(file.docId)) {
      violationCode = 'out-of-scope';
      blockReason = `"${file.path}" is outside the branch's authorized write set.`;
    } else if (overDocLimit) {
      violationCode = 'doc-limit-exceeded';
      blockReason = `Branch touches ${files.length} docs, exceeding maxDocs (${policy.maxDocs}).`;
    }

    if (violationCode && blockReason) {
      violations.push({
        code: violationCode,
        docId: file.docId,
        message: blockReason,
        path: file.path,
      });
      blockedDocIds.push(file.docId);
      evaluatedFiles.push({
        ...file,
        blockReason,
        disposition: 'blocked',
        violationCode,
      });
    } else {
      eligibleDocIds.push(file.docId);
      evaluatedFiles.push({
        ...file,
        disposition:
          file.disposition === 'blocked' ? 'pending' : file.disposition,
      });
    }
  }

  return {
    blockedDocIds: blockedDocIds.sort(compareStrings),
    eligibleDocIds: eligibleDocIds.sort(compareStrings),
    files: evaluatedFiles,
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Applies a reviewer disposition to one non-blocked file, optionally requiring
 * its `(baseRevision, headDigest)` pin to match the reviewed version.
 */
export function applyFileDisposition(
  files: readonly BranchInboxFileEntry[],
  docId: string,
  disposition: Exclude<BranchFileDisposition, 'blocked'>,
  expectedPin?: Readonly<{ baseRevision?: string; headDigest?: string }>
): readonly BranchInboxFileEntry[] {
  return files.map((file) => {
    if (file.docId !== docId) return file;
    if (file.disposition === 'blocked') return file;
    if (
      expectedPin?.baseRevision !== undefined &&
      file.baseRevision !== expectedPin.baseRevision
    ) {
      return { ...file, disposition: 'pending' };
    }
    if (
      expectedPin?.headDigest !== undefined &&
      file.headDigest !== expectedPin.headDigest
    ) {
      return { ...file, disposition: 'pending' };
    }
    return { ...file, disposition };
  });
}

/**
 * Applies a bulk disposition across all non-blocked files, never approving
 * files blocked by write-set fences.
 */
export function decideAllBranchFiles(
  files: readonly BranchInboxFileEntry[],
  disposition: 'approved' | 'pending' | 'rejected'
): readonly BranchInboxFileEntry[] {
  return files.map((file) => {
    if (file.disposition === 'blocked') return file;
    return { ...file, disposition };
  });
}

/**
 * Reconciles reviewer dispositions when branch files refresh: any file whose
 * `baseRevision`, `headDigest`, or `changeKind` changed resets to `'pending'`.
 */
export function reconcileBranchFilePins(
  previous: readonly BranchInboxFileEntry[],
  next: readonly BranchInboxFileEntry[]
): readonly BranchInboxFileEntry[] {
  const prevById = new Map<string, BranchInboxFileEntry>();
  for (const file of previous) {
    prevById.set(file.docId, file);
  }
  return next.map((file) => {
    if (file.disposition === 'blocked') return file;
    const prev = prevById.get(file.docId);
    if (!prev || prev.disposition === 'blocked') {
      return { ...file, disposition: 'pending' };
    }
    const unchangedPin =
      prev.changeKind === file.changeKind &&
      prev.baseRevision === file.baseRevision &&
      prev.headDigest === file.headDigest;
    return unchangedPin
      ? { ...file, disposition: prev.disposition }
      : { ...file, disposition: 'pending' };
  });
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

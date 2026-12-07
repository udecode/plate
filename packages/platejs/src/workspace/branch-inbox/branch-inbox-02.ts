import {
  type BranchCommentDocGroup,
  type BranchCommentFilter,
  type BranchCommentTriageResult,
  type BranchFileDisposition,
  type BranchFolderNode,
  type BranchInboxFileEntry,
  type BranchReviewComment,
  type BranchReviewFeedbackPacket,
  type BranchRootedDocument,
  type BranchWriteSetEvaluation,
  type BranchWriteSetPolicy,
  type BranchWriteSetViolation,
  type BranchWriteSetViolationCode,
  type FormatBranchReviewFeedbackInput,
  type LockedBlockIntegrityResult,
  type LockedBlockViolation,
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  MAX_PATTERN_LENGTH,
  type WorkspaceRefactorQuery,
  collectLockedSnapshot,
  compareStrings,
  indexAfterDocument,
  isElementNode,
  isTextLeaf,
  normalizePath,
  normalizeRootedDocument,
} from './branch-inbox-01';

/**
 * Verifies that every locked block (explicit `locked: true`, inherited via
 * ancestor or `childRoots`, or listed in `extraLockedBlockIds`) survives in
 * `after` in the same root/parent with intact canonical subtree, lock flag,
 * and relative sibling order. Fails closed when AST depth/node bounds exceed.
 */
export function inspectLockedBlockIntegrity(
  before: BranchRootedDocument,
  after: BranchRootedDocument,
  extraLockedBlockIds?: readonly string[]
): LockedBlockIntegrityResult {
  const extraSet = new Set(
    (extraLockedBlockIds ?? []).filter(
      (id) => typeof id === 'string' && id.length > 0
    )
  );
  const beforeSnap = collectLockedSnapshot(before, extraSet);
  const afterSnap = indexAfterDocument(after);
  const violations: LockedBlockViolation[] = [];

  if (beforeSnap.nodeCountExceeded || afterSnap.nodeCountExceeded) {
    violations.push({
      blockId: '<ast-limit-exceeded>',
      kind: 'modified',
      rootName: 'primary',
    });
    return { ok: false, violations };
  }

  for (const [id, beforeNode] of beforeSnap.byId.entries()) {
    const afterNode = afterSnap.byId.get(id);
    if (!afterNode) {
      violations.push({
        blockId: id,
        kind: 'deleted',
        rootName: beforeNode.rootName,
      });
      continue;
    }
    if (
      afterNode.rootName !== beforeNode.rootName ||
      afterNode.parentKey !== beforeNode.parentKey
    ) {
      violations.push({
        blockId: id,
        kind: 'reparented',
        rootName: beforeNode.rootName,
      });
      continue;
    }
    if (beforeNode.originallyLockedFlag && !afterNode.lockedFlag) {
      violations.push({
        blockId: id,
        kind: 'lock-flag-removed',
        rootName: beforeNode.rootName,
      });
      continue;
    }
    if (afterNode.canonical !== beforeNode.canonical) {
      const childRootChanged =
        beforeNode.canonical.includes('"$resolvedChildRoots"') ||
        afterNode.canonical.includes('"$resolvedChildRoots"');
      violations.push({
        blockId: id,
        kind: childRootChanged ? 'child-root-modified' : 'modified',
        rootName: beforeNode.rootName,
      });
    }
  }

  for (const [
    ,
    orderedIds,
  ] of beforeSnap.lockedSiblingOrderByParent.entries()) {
    if (orderedIds.length < 2) continue;
    let prevIndex = -1;
    for (const id of orderedIds) {
      const afterNode = afterSnap.byId.get(id);
      const beforeNode = beforeSnap.byId.get(id);
      if (
        !afterNode ||
        !beforeNode ||
        afterNode.parentKey !== beforeNode.parentKey
      ) {
        continue;
      }
      if (afterNode.siblingIndex < prevIndex) {
        violations.push({
          blockId: id,
          kind: 'reordered',
          rootName: beforeNode.rootName,
        });
      }
      prevIndex = afterNode.siblingIndex;
    }
  }

  for (const [
    scopedParent,
    beforeMultiset,
  ] of beforeSnap.idlessByParent.entries()) {
    const rootName = scopedParent.split('::')[0] ?? 'primary';
    const afterMultiset = afterSnap.idlessByParent.get(scopedParent);
    let idx = 0;
    for (const [canonical, beforeCount] of beforeMultiset.entries()) {
      const afterCount = afterMultiset?.get(canonical) ?? 0;
      if (afterCount < beforeCount) {
        violations.push({
          blockId: `unided:${scopedParent}:${idx}`,
          kind: 'modified',
          rootName,
        });
      }
      idx += 1;
    }
  }

  violations.sort((a, b) => {
    const rootCmp = compareStrings(a.rootName, b.rootName);
    if (rootCmp !== 0) return rootCmp;
    const idCmp = compareStrings(a.blockId, b.blockId);
    if (idCmp !== 0) return idCmp;
    return compareStrings(a.kind, b.kind);
  });

  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Counts deterministic text-leaf edits between `before` and `after` rooted
 * documents so server gates can independently bound atomic workspace refactors.
 */
export function countDocumentTextReplacements(
  before: BranchRootedDocument,
  after: BranchRootedDocument
): number {
  const collectLeaves = (doc: BranchRootedDocument): string[] => {
    const normalized = normalizeRootedDocument(doc);
    const texts: string[] = [];
    let count = 0;
    const walk = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      depth: number
    ): void => {
      if (depth > MAX_AST_DEPTH || count > MAX_AST_NODES) return;
      for (const node of nodes) {
        count += 1;
        if (count > MAX_AST_NODES) return;
        if (isTextLeaf(node)) {
          texts.push(node.text);
        } else if (isElementNode(node)) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(normalized.children, 0);
    for (const rootNodes of normalized.roots.values()) {
      walk(rootNodes, 0);
    }
    return texts;
  };

  const beforeLeaves = collectLeaves(before);
  const afterLeaves = collectLeaves(after);
  const maxLen = Math.max(beforeLeaves.length, afterLeaves.length);
  let changed = 0;
  for (let i = 0; i < maxLen; i += 1) {
    if ((beforeLeaves[i] ?? '') !== (afterLeaves[i] ?? '')) {
      changed += 1;
    }
  }
  return changed;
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

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasUnsafeRegexConstructs(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return `Regex pattern exceeds ${MAX_PATTERN_LENGTH} characters.`;
  }
  if (/\\[1-9]|\\k</.test(pattern)) {
    return 'Backreferences are not allowed in workspace refactor regexes.';
  }
  if (/\(\?<[=!]/.test(pattern)) {
    return 'Lookbehind assertions are not allowed in workspace refactor regexes.';
  }
  // Reject nested quantifiers such as `(a+)+`, `(a*)*`, `(a{1,5})+`, `([a-z]+)+`
  if (/\([^()]*[+*?}][^()]*\)\s*[+*?{]/.test(pattern)) {
    return 'Nested quantifiers are rejected to prevent catastrophic backtracking.';
  }
  return null;
}

export function compileSafeRefactorMatcher(
  query: WorkspaceRefactorQuery
):
  | Readonly<{ ok: true; regex: RegExp }>
  | Readonly<{ error: string; ok: false }> {
  if (typeof query.find !== 'string' || query.find.length === 0) {
    return { error: 'Find query must be a non-empty string.', ok: false };
  }
  if (query.find.length > MAX_PATTERN_LENGTH) {
    return {
      error: `Find query exceeds ${MAX_PATTERN_LENGTH} characters.`,
      ok: false,
    };
  }
  if (query.regex === true && query.allowRegex === false) {
    return {
      error: 'Regular expression refactors are disabled by server policy.',
      ok: false,
    };
  }

  const flags = query.caseSensitive ? 'gu' : 'giu';
  let source: string;
  if (query.regex === true) {
    const unsafeReason = hasUnsafeRegexConstructs(query.find);
    if (unsafeReason) {
      return { error: unsafeReason, ok: false };
    }
    source = query.find;
  } else {
    source = escapeRegExp(query.find);
  }

  if (query.wholeWord === true) {
    source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  }

  let regex: RegExp;
  try {
    regex = new RegExp(source, flags);
  } catch {
    return { error: 'Invalid regular expression syntax.', ok: false };
  }

  if (regex.test('')) {
    return {
      error: 'Zero-width patterns are rejected in workspace refactors.',
      ok: false,
    };
  }
  regex.lastIndex = 0;
  return { ok: true, regex };
}

export interface TextRunSpan {
  readonly end: number;
  readonly leafIndex: number;
  readonly start: number;
}

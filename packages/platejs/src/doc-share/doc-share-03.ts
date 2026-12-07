import {
  type CommentThreadUpsertDecision,
  computeMemberDisableExport,
  DEFAULT_VERSION_CLUSTER_WINDOW_MS,
  DOC_SHARE_TASK_DATA_KEY,
  type DocComparisonSummary,
  type DocVersionGroup,
  type DocVersionRecord,
  EMPTY_VERSION_HISTORY_DIGEST_SHA256,
  type EvaluateCommentThreadUpsertInput,
  type EvaluateTwoDocCompareInput,
  type EvaluateVersionRestoreInput,
  type GroupDocVersionsOptions,
  isFiniteTimestamp,
  isNonEmptyString,
  isRecordObject,
  matchesScope,
  type ProjectedVersionHistoryResult,
  type ProjectVersionHistoryInput,
  type TwoDocCompareDecision,
  type VersionRestoreDecision,
} from './doc-share-01';
import {
  attachCommentTaskToThreadData,
  canonicalJsonStringify,
  evaluateCommentTaskMutation,
  isCommentTaskRecordLike,
  stripTaskKey,
} from './doc-share-02';

/** Validates comment thread upserts so callers cannot smuggle unauthorized task transitions or sibling fields. */
export function evaluateCommentThreadUpsert(
  input: EvaluateCommentThreadUpsertInput
): CommentThreadUpsertDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isNonEmptyString(input.threadId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole === 'none' || input.actorRole === 'viewer') {
    return { allowed: false, code: 'task-mutation-denied' };
  }

  const prevSiblings = stripTaskKey(input.previousData);
  const nextSiblings = stripTaskKey(input.nextData);
  if (
    input.preserveSiblingKeys &&
    canonicalJsonStringify(prevSiblings) !==
      canonicalJsonStringify(nextSiblings)
  ) {
    return { allowed: false, code: 'sibling-data-tampered' };
  }

  const prevRaw = input.previousData?.[DOC_SHARE_TASK_DATA_KEY];
  const nextRaw = input.nextData?.[DOC_SHARE_TASK_DATA_KEY];
  const prevTask = isCommentTaskRecordLike(prevRaw) ? prevRaw : null;

  if (nextRaw === undefined && prevRaw === undefined) {
    return {
      allowed: true,
      data: nextSiblings,
      task: null,
      taskChanged: false,
    };
  }
  if (
    prevTask !== null &&
    nextRaw !== undefined &&
    canonicalJsonStringify(prevTask) === canonicalJsonStringify(nextRaw)
  ) {
    return {
      allowed: true,
      data: attachCommentTaskToThreadData(nextSiblings, prevTask),
      task: prevTask,
      taskChanged: false,
    };
  }

  if (nextRaw === undefined || nextRaw === null) {
    const decision = evaluateCommentTaskMutation({
      action: 'unassign',
      actorId: input.actorId,
      actorRole: input.actorRole,
      docId: input.docId,
      existingTask: prevTask,
      expectedRevision: input.expectedTaskRevision,
      nowMs: input.nowMs,
      spaceId: input.spaceId,
      tenantId: input.tenantId,
      threadId: input.threadId,
    });
    if (!decision.allowed) {
      return { allowed: false, code: decision.code };
    }
    return {
      allowed: true,
      data: attachCommentTaskToThreadData(nextSiblings, null),
      task: null,
      taskChanged: true,
    };
  }

  if (!isRecordObject(nextRaw)) {
    return { allowed: false, code: 'task-field-forged' };
  }

  // Reject client forging server-stamped attribution fields on create or transition.
  if (
    nextRaw.assignedBy !== undefined &&
    nextRaw.assignedBy !== input.actorId &&
    nextRaw.assignedBy !== prevTask?.assignedBy
  ) {
    return { allowed: false, code: 'task-field-forged' };
  }
  if (
    nextRaw.completedBy !== undefined &&
    nextRaw.completedBy !== input.actorId &&
    nextRaw.completedBy !== prevTask?.completedBy
  ) {
    return { allowed: false, code: 'task-field-forged' };
  }
  if (prevTask === null && nextRaw.status === 'done') {
    return { allowed: false, code: 'task-field-forged' };
  }

  const assigneeId =
    typeof nextRaw.assigneeId === 'string' ? nextRaw.assigneeId : undefined;
  const { status } = nextRaw;

  let action: 'assign' | 'reassign' | 'complete' | 'reopen';
  if (prevTask === null) {
    action = 'assign';
  } else if (status === 'done' && prevTask.status === 'open') {
    action = 'complete';
  } else if (status === 'open' && prevTask.status === 'done') {
    action = 'reopen';
  } else {
    action = 'reassign';
  }

  const eligible =
    action === 'assign' || action === 'reassign'
      ? Boolean(assigneeId && input.isEligibleAssignee?.(assigneeId))
      : undefined;

  const decision = evaluateCommentTaskMutation({
    action,
    actorId: input.actorId,
    actorRole: input.actorRole,
    assigneeId,
    assigneeName:
      typeof nextRaw.assigneeName === 'string'
        ? nextRaw.assigneeName
        : undefined,
    docId: input.docId,
    dueAtMs: isFiniteTimestamp(nextRaw.dueAtMs) ? nextRaw.dueAtMs : undefined,
    existingTask: prevTask,
    expectedRevision: input.expectedTaskRevision,
    isEligibleAssignee: eligible,
    nowMs: input.nowMs,
    spaceId: input.spaceId,
    summary: typeof nextRaw.summary === 'string' ? nextRaw.summary : undefined,
    taskId:
      typeof nextRaw.taskId === 'string' && nextRaw.taskId.trim().length > 0
        ? nextRaw.taskId
        : `task_${input.threadId}`,
    tenantId: input.tenantId,
    threadId: input.threadId,
  });

  if (!decision.allowed) {
    return { allowed: false, code: decision.code };
  }

  return {
    allowed: true,
    data: attachCommentTaskToThreadData(nextSiblings, decision.task),
    task: decision.task,
    taskChanged: true,
  };
}

/** Clusters consecutive version records into named milestones and autosave groups. */
export function groupDocVersions(
  versions: readonly DocVersionRecord[],
  options: GroupDocVersionsOptions = {}
): DocVersionGroup[] {
  const clusterWindowMs =
    options.clusterWindowMs ?? DEFAULT_VERSION_CLUSTER_WINDOW_MS;
  const filter = options.filter ?? 'all';
  const recentLimit = options.recentLimit ?? 25;

  let filtered = [...versions].sort(
    (a, b) => b.createdAtMs - a.createdAtMs || b.revision - a.revision
  );
  if (filter === 'named') {
    filtered = filtered.filter((v) => v.isNamed);
  } else if (filter === 'recent') {
    filtered = filtered.slice(0, Math.max(1, recentLimit));
  }

  const groups: DocVersionGroup[] = [];
  let bucket: DocVersionRecord[] = [];

  const flushBucket = () => {
    if (bucket.length === 0) return;
    const latest = bucket[0];
    const earliest = bucket.at(-1);
    if (!latest || !earliest) return;
    const authors: string[] = [];
    for (const item of bucket) {
      const authorLabel = item.authorName ?? item.authorId;
      if (!authors.includes(authorLabel)) authors.push(authorLabel);
    }
    const namedVersion = bucket.find((item) => item.isNamed);
    groups.push({
      authors,
      endAtMs: latest.createdAtMs,
      groupId: `grp_${latest.versionId}`,
      hasNamedVersion: Boolean(namedVersion),
      label:
        namedVersion?.name ??
        (bucket.length === 1
          ? `Revision ${latest.revision}`
          : `${bucket.length} edits (r${earliest.revision}-r${latest.revision})`),
      latestVersionId: latest.versionId,
      startAtMs: earliest.createdAtMs,
      versions: bucket,
    });
    bucket = [];
  };

  for (const version of filtered) {
    if (version.isNamed) {
      flushBucket();
      bucket = [version];
      flushBucket();
      continue;
    }
    if (bucket.length === 0) {
      bucket = [version];
      continue;
    }
    const previous = bucket.at(-1);
    if (
      previous &&
      previous.createdAtMs - version.createdAtMs <= clusterWindowMs
    ) {
      bucket.push(version);
    } else {
      flushBucket();
      bucket = [version];
    }
  }
  flushBucket();

  return groups;
}

/** Computes a lowercase hexadecimal SHA-256 digest of a UTF-8 string using WebCrypto. */
export async function sha256HexUtf8(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Generates a 256-bit cryptographically random URL-safe guest share link token via WebCrypto. */
export function generateShareLinkToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `pdl_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** Hashes a raw guest share link token with SHA-256 so servers store only irreversible token digests. */
export async function hashShareLinkTokenSha256(token: string): Promise<string> {
  if (!isNonEmptyString(token)) {
    throw new Error('Share link token must be a non-empty string.');
  }
  return sha256HexUtf8(token);
}

/** Computes the canonical SHA-256 content digest of a serialized document snapshot. */
export async function computeDocContentSha256(value: unknown): Promise<string> {
  return sha256HexUtf8(canonicalJsonStringify(value));
}

/** Projects filtered, grouped version history and its canonical digest when the actor is authorized to view history. */
export async function projectAuthorizedVersionHistory(
  input: ProjectVersionHistoryInput
): Promise<ProjectedVersionHistoryResult> {
  const canViewHistory =
    input.docExists &&
    input.access.allowed &&
    matchesScope(input.policy, input) &&
    input.policy.allowVersionHistoryForRoles.includes(input.access.role);

  if (!canViewHistory) {
    return {
      allowed: false,
      code: 'doc-unavailable',
      groups: [],
      historyDigestSha256: EMPTY_VERSION_HISTORY_DIGEST_SHA256,
      snapshotDownloadAllowed: false,
      versions: [],
    };
  }

  const scopedVersions = input.versions.filter((v) => matchesScope(v, input));
  const groups = groupDocVersions(scopedVersions, {
    clusterWindowMs: input.clusterWindowMs,
    filter: input.filter,
    recentLimit: input.recentLimit,
  });
  const projectedVersions = groups.flatMap((g) => g.versions);
  const snapshotDownloadAllowed = !input.access.disableExport;

  const sanitizedVersions: DocVersionRecord[] = snapshotDownloadAllowed
    ? projectedVersions
    : projectedVersions.map((v) => {
        const { snapshotRef: _omit, ...metaOnly } = v;
        return metaOnly;
      });

  const historyDigestSha256 = await sha256HexUtf8(
    canonicalJsonStringify(
      sanitizedVersions.map((v) => ({
        authorId: v.authorId,
        contentSha256: v.contentSha256,
        createdAtMs: v.createdAtMs,
        isNamed: v.isNamed,
        name: v.name ?? null,
        revision: v.revision,
        versionId: v.versionId,
      }))
    )
  );

  const sanitizedGroups = groupDocVersions(sanitizedVersions, {
    clusterWindowMs: input.clusterWindowMs,
    filter: input.filter,
    recentLimit: input.recentLimit,
  });

  return {
    allowed: true,
    groups: sanitizedGroups,
    historyDigestSha256,
    snapshotDownloadAllowed,
    versions: sanitizedVersions,
  };
}

/** Authorizes restoring a document to a historical version based on effective role and document availability. */
export function evaluateVersionRestore(
  input: EvaluateVersionRestoreInput
): VersionRestoreDecision {
  if (!input.docExists || !input.access.allowed) {
    return { allowed: false, code: 'doc-unavailable' };
  }
  if (input.access.role !== 'editor' && input.access.role !== 'owner') {
    return { allowed: false, code: 'version-restore-denied' };
  }
  if (input.version === null || !matchesScope(input.version, input)) {
    return { allowed: false, code: 'doc-unavailable' };
  }
  return { allowed: true, version: input.version };
}

/** Authorizes comparing two documents without leaking existence across tenant, space, or role boundaries. */
export function evaluateTwoDocCompare(
  input: EvaluateTwoDocCompareInput
): TwoDocCompareDecision {
  if (
    (input.sourceTenantId !== undefined ||
      input.targetTenantId !== undefined) &&
    (!isNonEmptyString(input.sourceTenantId) ||
      !isNonEmptyString(input.targetTenantId) ||
      input.sourceTenantId !== input.targetTenantId)
  ) {
    return { allowed: false, code: 'cross-tenant-compare-denied' };
  }

  if (
    input.sourceSpaceId === input.targetSpaceId &&
    input.sourceDocId === input.targetDocId
  ) {
    return { allowed: false, code: 'compare-same-document' };
  }

  if (
    !input.sourceDocExists ||
    !input.sourceAccess.allowed ||
    !input.targetDocExists ||
    !input.targetAccess.allowed
  ) {
    return { allowed: false, code: 'doc-unavailable' };
  }

  if (
    !matchesScope(input.sourcePolicy, {
      docId: input.sourceDocId,
      spaceId: input.sourceSpaceId,
      tenantId: input.sourceTenantId,
    }) ||
    !matchesScope(input.targetPolicy, {
      docId: input.targetDocId,
      spaceId: input.targetSpaceId,
      tenantId: input.targetTenantId,
    })
  ) {
    return { allowed: false, code: 'doc-unavailable' };
  }

  if (
    input.orgCeiling?.allowTwoDocCompare === false ||
    !input.sourcePolicy.allowTwoDocCompare ||
    !input.targetPolicy.allowTwoDocCompare
  ) {
    return { allowed: false, code: 'compare-disabled' };
  }

  // Cross-document compare exports source content into target; enforce source disableExport.
  if (
    input.sourceAccess.disableExport ||
    computeMemberDisableExport(
      input.sourceAccess.role,
      input.sourcePolicy,
      input.orgCeiling
    )
  ) {
    return { allowed: false, code: 'source-export-disabled' };
  }

  if (input.requestedMode === 'preview') {
    return {
      allowed: true,
      authoredIntent: 'propose',
      canDecide: false,
      mode: 'preview',
      writePolicy: 'read-only',
    };
  }

  if (
    input.targetAccess.role !== 'commenter' &&
    input.targetAccess.role !== 'editor' &&
    input.targetAccess.role !== 'owner'
  ) {
    return { allowed: false, code: 'target-write-denied' };
  }

  return {
    allowed: true,
    authoredIntent: 'propose',
    canDecide:
      input.targetAccess.role === 'editor' ||
      input.targetAccess.role === 'owner',
    mode: 'propose-suggestions',
    writePolicy: 'propose-only',
  };
}

/** Computes added, removed, and changed line counts between two line arrays. */
export function summarizeDocComparison(
  beforeLines: readonly string[],
  afterLines: readonly string[]
): DocComparisonSummary {
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  let addedLines = 0;
  let removedLines = 0;
  let changedLines = 0;
  let unchangedLines = 0;

  for (let i = 0; i < maxLen; i += 1) {
    const before = beforeLines[i];
    const after = afterLines[i];
    if (before === undefined && after !== undefined) {
      addedLines += 1;
    } else if (before !== undefined && after === undefined) {
      removedLines += 1;
    } else if (before === after) {
      unchangedLines += 1;
    } else {
      changedLines += 1;
    }
  }

  return { addedLines, changedLines, removedLines, unchangedLines };
}

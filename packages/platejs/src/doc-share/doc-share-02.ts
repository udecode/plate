import {
  type CommentTaskMutationDecision,
  type CommentThreadLike,
  computeMemberDisableExport,
  DEFAULT_MAX_SHARE_LINKS_PER_DOC,
  DOC_SERVER_EXPORT_FORMAT_SET,
  DOC_SHARE_TASK_DATA_KEY,
  type DocCommentTaskRecord,
  type DocExportDecision,
  type DocMemberMutationDecision,
  type DocServerExportFormat,
  type DocSharePolicyUpdateDecision,
  type DocShareRedemptionRecord,
  type DocShareStoredRole,
  type EffectiveDocAccessResult,
  type EvaluateCommentTaskMutationInput,
  type EvaluateDocExportInput,
  type EvaluateDocMemberMutationInput,
  type EvaluateDocSharePolicyUpdateInput,
  type EvaluateShareLinkCreateInput,
  type EvaluateShareLinkRedeemInput,
  formatGuestActorId,
  isFiniteTimestamp,
  isGrantDocShareRole,
  isNonEmptyString,
  isRecordObject,
  isStoredDocShareRole,
  matchesScope,
  minDocShareRole,
  parseGuestActorId,
  type ResolveEffectiveDocAccessInput,
  ROLE_RANK,
  roleToSyncAccess,
  SAFE_ID_PATTERN,
  type ShareLinkCreateDecision,
  type ShareLinkRedeemDecision,
  validateLinkActive,
} from './doc-share-01';

/** Resolves an actor's effective role, sync grant, and export restriction from membership, guest link, policy, and org ceiling. */
export function resolveEffectiveDocAccess(
  input: ResolveEffectiveDocAccessInput
): EffectiveDocAccessResult {
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }
  if (!matchesScope(input.policy, input)) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }

  const member = input.member ?? null;
  if (member !== null) {
    if (member.actorId !== input.actorId || !matchesScope(member, input)) {
      return { allowed: false, code: 'invalid-scope', role: 'none' };
    }
    if (member.revokedAtMs !== undefined) {
      return { allowed: false, code: 'member-revoked', role: 'none' };
    }
    if (!isStoredDocShareRole(member.role)) {
      return { allowed: false, code: 'invalid-scope', role: 'none' };
    }
    const sync = roleToSyncAccess(member.role);
    if (!sync) {
      return { allowed: false, code: 'doc-access-denied', role: 'none' };
    }
    const memberDisableExport = computeMemberDisableExport(
      member.role,
      input.policy,
      input.orgCeiling
    );
    const link = input.shareLink ?? null;
    if (link !== null) {
      const linkCheck = validateLinkActive(link, input);
      if (!linkCheck.ok) {
        return { allowed: false, code: linkCheck.code, role: 'none' };
      }
      return {
        allowed: true,
        decide: sync.decide,
        disableExport: memberDisableExport || link.disableExport,
        expiresAtMs: link.expiresAtMs,
        role: member.role,
        shareLinkId: link.linkId,
        syncAccess: sync.access,
        via: 'member',
      };
    }
    return {
      allowed: true,
      decide: sync.decide,
      disableExport: memberDisableExport,
      role: member.role,
      syncAccess: sync.access,
      via: 'member',
    };
  }

  const link = input.shareLink ?? null;
  if (link === null) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  const redemption = input.redemption ?? null;
  if (redemption === null) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  if (!matchesScope(redemption, input) || redemption.linkId !== link.linkId) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }
  const parsedGuest = parseGuestActorId(input.actorId);
  if (
    parsedGuest !== null &&
    (parsedGuest.linkId !== link.linkId ||
      parsedGuest.redemptionId !== redemption.redemptionId)
  ) {
    return { allowed: false, code: 'invalid-scope', role: 'none' };
  }
  if (
    redemption.actorId !== undefined &&
    redemption.actorId !== input.actorId
  ) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  if (parsedGuest === null && redemption.actorId !== input.actorId) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }

  const linkCheck = validateLinkActive(link, input);
  if (!linkCheck.ok) {
    return { allowed: false, code: linkCheck.code, role: 'none' };
  }
  const sync = roleToSyncAccess(linkCheck.clampedRole);
  if (!sync) {
    return { allowed: false, code: 'doc-access-denied', role: 'none' };
  }
  const disableExport =
    link.disableExport ||
    computeMemberDisableExport(
      linkCheck.clampedRole,
      input.policy,
      input.orgCeiling
    );

  return {
    allowed: true,
    decide: sync.decide,
    disableExport,
    expiresAtMs: link.expiresAtMs,
    role: linkCheck.clampedRole,
    shareLinkId: link.linkId,
    syncAccess: sync.access,
    via: 'link',
  };
}

/** Validates a proposed `DocSharePolicy` mutation against caller authority and organization ceilings. */
export function evaluateDocSharePolicyUpdate(
  input: EvaluateDocSharePolicyUpdateInput
): DocSharePolicyUpdateDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !isFiniteTimestamp(input.nowMs) ||
    !matchesScope(input.current, {
      docId: input.current.docId,
      spaceId: input.current.spaceId,
      tenantId: input.tenantId,
    })
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole !== 'owner') {
    return { allowed: false, code: 'policy-update-denied' };
  }
  if (input.expectedRevision !== input.current.revision) {
    return { allowed: false, code: 'policy-revision-conflict' };
  }

  const nextAllowGuestLinks =
    input.patch.allowGuestLinks ?? input.current.allowGuestLinks;
  const nextAllowTwoDocCompare =
    input.patch.allowTwoDocCompare ?? input.current.allowTwoDocCompare;
  const nextDefaultLinkRole =
    input.patch.defaultLinkRole ?? input.current.defaultLinkRole;
  const nextDisableExportVC =
    input.patch.disableExportForViewerCommenter ??
    input.current.disableExportForViewerCommenter;
  const nextLockDisableExport =
    input.patch.lockDisableExport ?? input.current.lockDisableExport;
  const nextMaxGuestRole =
    input.patch.maxGuestRole ?? input.current.maxGuestRole;
  const nextMaxLinkTtlMs =
    input.patch.maxLinkTtlMs ?? input.current.maxLinkTtlMs;
  const nextHistoryRoles =
    input.patch.allowVersionHistoryForRoles ??
    input.current.allowVersionHistoryForRoles;

  if (
    !isGrantDocShareRole(nextMaxGuestRole) ||
    (nextDefaultLinkRole !== 'none' &&
      nextDefaultLinkRole !== 'viewer' &&
      nextDefaultLinkRole !== 'commenter') ||
    !Number.isSafeInteger(nextMaxLinkTtlMs) ||
    nextMaxLinkTtlMs < 60_000 ||
    !Array.isArray(nextHistoryRoles) ||
    !nextHistoryRoles.every(isStoredDocShareRole)
  ) {
    return { allowed: false, code: 'invalid-policy-value' };
  }

  const ceiling = input.orgCeiling;
  if (ceiling) {
    if (ceiling.allowGuestLinks === false && nextAllowGuestLinks) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (ceiling.allowTwoDocCompare === false && nextAllowTwoDocCompare) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (ceiling.forceDisableExport === true && !nextLockDisableExport) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (
      ceiling.maxGuestRole &&
      ROLE_RANK[nextMaxGuestRole] > ROLE_RANK[ceiling.maxGuestRole]
    ) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
    if (
      ceiling.maxLinkTtlMs !== undefined &&
      nextMaxLinkTtlMs > ceiling.maxLinkTtlMs
    ) {
      return { allowed: false, code: 'org-ceiling-violation' };
    }
  }

  const dedupedRoles: DocShareStoredRole[] = [];
  for (const role of nextHistoryRoles) {
    if (!dedupedRoles.includes(role)) {
      dedupedRoles.push(role);
    }
  }

  return {
    allowed: true,
    next: {
      ...input.current,
      allowGuestLinks: nextAllowGuestLinks,
      allowTwoDocCompare: nextAllowTwoDocCompare,
      allowVersionHistoryForRoles: dedupedRoles,
      defaultLinkRole: nextDefaultLinkRole,
      disableExportForViewerCommenter: nextDisableExportVC,
      lockDisableExport: nextLockDisableExport,
      maxGuestRole: nextMaxGuestRole,
      maxLinkTtlMs: nextMaxLinkTtlMs,
      revision: input.current.revision + 1,
      updatedAtMs: input.nowMs,
      updatedBy: input.actorId,
    },
  };
}

/** Authorizes inviting, updating, or removing a collaborator while preventing last-owner lockouts. */
export function evaluateDocMemberMutation(
  input: EvaluateDocMemberMutationInput
): DocMemberMutationDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.targetActorId) ||
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole !== 'owner' && input.actorRole !== 'editor') {
    return { allowed: false, code: 'member-mutation-denied' };
  }

  const existing = input.existingMember ?? null;
  if (existing !== null && !matchesScope(existing, input)) {
    return { allowed: false, code: 'invalid-scope' };
  }

  if (input.action === 'remove') {
    if (existing === null) {
      return { allowed: false, code: 'member-not-found' };
    }
    if (existing.role === 'owner') {
      if (input.actorRole !== 'owner') {
        return { allowed: false, code: 'owner-role-restricted' };
      }
      if (input.existingOwnerCount <= 1) {
        return { allowed: false, code: 'cannot-remove-last-owner' };
      }
    }
    return {
      allowed: true,
      record: {
        ...existing,
        revokedAtMs: input.nowMs,
        revokedBy: input.actorId,
      },
    };
  }

  if (!isStoredDocShareRole(input.targetRole)) {
    return { allowed: false, code: 'invalid-member-role' };
  }
  if (input.targetRole === 'owner' && input.actorRole !== 'owner') {
    return { allowed: false, code: 'owner-role-restricted' };
  }
  if (existing?.role === 'owner' && existing.revokedAtMs === undefined) {
    if (input.actorRole !== 'owner') {
      return { allowed: false, code: 'owner-role-restricted' };
    }
    if (input.targetRole !== 'owner' && input.existingOwnerCount <= 1) {
      return { allowed: false, code: 'cannot-remove-last-owner' };
    }
  }
  if (input.action === 'update' && existing === null) {
    return { allowed: false, code: 'member-not-found' };
  }

  return {
    allowed: true,
    record: {
      actorId: input.targetActorId,
      docId: input.docId,
      ...((input.targetEmail ?? existing?.email)
        ? { email: input.targetEmail ?? existing?.email }
        : {}),
      grantedAtMs: input.nowMs,
      grantedBy: input.actorId,
      ...((input.targetName ?? existing?.name)
        ? { name: input.targetName ?? existing?.name }
        : {}),
      role: input.targetRole,
      spaceId: input.spaceId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
    },
  };
}

/** Validates share link creation parameters against role permissions, TTL caps, and active-link limits. */
export function evaluateShareLinkCreate(
  input: EvaluateShareLinkCreateInput
): ShareLinkCreateDecision {
  if (
    !isNonEmptyString(input.actorId) ||
    !SAFE_ID_PATTERN.test(input.linkId) ||
    !isFiniteTimestamp(input.nowMs) ||
    !matchesScope(input.policy, {
      docId: input.policy.docId,
      spaceId: input.policy.spaceId,
      tenantId: input.tenantId,
    })
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  if (input.actorRole !== 'owner' && input.actorRole !== 'editor') {
    return { allowed: false, code: 'link-create-denied' };
  }
  if (
    !input.policy.allowGuestLinks ||
    input.orgCeiling?.allowGuestLinks === false
  ) {
    return { allowed: false, code: 'guest-links-disabled' };
  }
  if (!isGrantDocShareRole(input.role)) {
    return { allowed: false, code: 'invalid-link-role' };
  }
  const ceilingMax = input.orgCeiling?.maxGuestRole ?? 'editor';
  const effectiveMaxRole = minDocShareRole(
    input.policy.maxGuestRole,
    ceilingMax
  );
  if (ROLE_RANK[input.role] > ROLE_RANK[effectiveMaxRole]) {
    return { allowed: false, code: 'role-exceeds-ceiling' };
  }

  const maxTtlMs = Math.min(
    input.policy.maxLinkTtlMs,
    input.orgCeiling?.maxLinkTtlMs ?? input.policy.maxLinkTtlMs
  );
  if (
    !isFiniteTimestamp(input.expiresAtMs) ||
    input.expiresAtMs <= input.nowMs ||
    input.expiresAtMs - input.nowMs > maxTtlMs
  ) {
    return { allowed: false, code: 'invalid-expiry' };
  }
  if (
    input.maxUses !== undefined &&
    (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1)
  ) {
    return { allowed: false, code: 'invalid-max-uses' };
  }
  if (!/^[a-f0-9]{64}$/.test(input.tokenHashSha256)) {
    return { allowed: false, code: 'invalid-token-hash' };
  }
  const maxLinks = input.maxLinksPerDoc ?? DEFAULT_MAX_SHARE_LINKS_PER_DOC;
  if (
    input.activeLinkCount !== undefined &&
    input.activeLinkCount >= maxLinks
  ) {
    return { allowed: false, code: 'link-limit-reached' };
  }

  const forceDisableExport =
    input.policy.lockDisableExport ||
    Boolean(input.orgCeiling?.forceDisableExport) ||
    (input.policy.disableExportForViewerCommenter &&
      (input.role === 'viewer' || input.role === 'commenter'));

  return {
    allowed: true,
    record: {
      createdAtMs: input.nowMs,
      createdBy: input.actorId,
      disableExport: Boolean(input.disableExport) || forceDisableExport,
      docId: input.policy.docId,
      expiresAtMs: input.expiresAtMs,
      ...(input.label ? { label: input.label.trim().slice(0, 120) } : {}),
      linkId: input.linkId,
      ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
      role: input.role,
      spaceId: input.policy.spaceId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
      tokenHashSha256: input.tokenHashSha256,
      useCount: 0,
    },
  };
}

/** Authorizes redeeming a guest share link while enforcing expiry, revocation, and atomic usage caps. */
export function evaluateShareLinkRedeem(
  input: EvaluateShareLinkRedeemInput
): ShareLinkRedeemDecision {
  if (!SAFE_ID_PATTERN.test(input.redemptionId)) {
    return { allowed: false, code: 'invalid-redemption-id' };
  }
  if (
    !isNonEmptyString(input.docId) ||
    !isNonEmptyString(input.spaceId) ||
    !isFiniteTimestamp(input.nowMs)
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
  const link = input.shareLink;
  if (link === null) {
    return { allowed: false, code: 'doc-access-denied' };
  }
  if (!SAFE_ID_PATTERN.test(link.linkId)) {
    return { allowed: false, code: 'invalid-scope' };
  }

  const guestActorId = formatGuestActorId(link.linkId, input.redemptionId);
  const actorId = isNonEmptyString(input.actorId)
    ? input.actorId
    : guestActorId;

  const redemption: DocShareRedemptionRecord = {
    actorId,
    docId: input.docId,
    linkId: link.linkId,
    redeemedAtMs: input.nowMs,
    redemptionId: input.redemptionId,
    spaceId: input.spaceId,
    ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
  };

  const effective = resolveEffectiveDocAccess({
    actorId,
    docId: input.docId,
    isLinkRevoked: input.isLinkRevoked,
    member: input.member ?? null,
    nowMs: input.nowMs,
    orgCeiling: input.orgCeiling,
    policy: input.policy,
    redemption,
    shareLink: link,
    spaceId: input.spaceId,
    tenantId: input.tenantId,
  });

  if (!effective.allowed) {
    return { allowed: false, code: effective.code };
  }

  const alreadyClaimed = input.alreadyClaimedRedemption === true;
  if (
    !alreadyClaimed &&
    link.maxUses !== undefined &&
    link.useCount >= link.maxUses
  ) {
    return { allowed: false, code: 'link-exhausted' };
  }

  return {
    access: effective,
    allowed: true,
    guestActorId,
    incrementUseCount: !alreadyClaimed,
    linkId: link.linkId,
    redemption,
  };
}

/** Enforces `disableExport` and org export ceilings on server-side document export requests. */
export function evaluateDocExport(
  input: EvaluateDocExportInput
): DocExportDecision {
  if (!DOC_SERVER_EXPORT_FORMAT_SET.has(input.format)) {
    return { allowed: false, code: 'invalid-export-format' };
  }
  if (!input.access.allowed) {
    return { allowed: false, code: 'doc-access-denied' };
  }
  const format = input.format as DocServerExportFormat;
  const disabled =
    input.access.disableExport ||
    computeMemberDisableExport(
      input.access.role,
      input.policy,
      input.orgCeiling
    );
  if (disabled) {
    return { allowed: false, code: 'export-disabled' };
  }
  return { allowed: true, format };
}

export function isCommentTaskRecordLike(
  value: unknown
): value is DocCommentTaskRecord {
  if (!isRecordObject(value)) return false;
  return (
    isNonEmptyString(value.taskId) &&
    isNonEmptyString(value.docId) &&
    isNonEmptyString(value.spaceId) &&
    isNonEmptyString(value.threadId) &&
    isNonEmptyString(value.assigneeId) &&
    isNonEmptyString(value.assignedBy) &&
    isFiniteTimestamp(value.assignedAtMs) &&
    (value.status === 'open' || value.status === 'done') &&
    typeof value.summary === 'string' &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) >= 1
  );
}

/** Extracts valid `DocCommentTaskRecord` items embedded inside comment thread metadata. */
export function extractCommentTasksFromThreads(
  threads: readonly CommentThreadLike[]
): DocCommentTaskRecord[] {
  const tasks: DocCommentTaskRecord[] = [];
  for (const thread of threads) {
    const raw = thread.data?.[DOC_SHARE_TASK_DATA_KEY];
    if (isCommentTaskRecordLike(raw) && raw.threadId === thread.id) {
      tasks.push(raw);
    }
  }
  return tasks;
}

/** Returns updated thread metadata with a comment task attached or cleanly removed. */
export function attachCommentTaskToThreadData(
  data: Record<string, unknown> | undefined,
  task: DocCommentTaskRecord | null
): Record<string, unknown> {
  const next: Record<string, unknown> = data ? { ...data } : {};
  if (task === null) {
    delete next[DOC_SHARE_TASK_DATA_KEY];
  } else {
    next[DOC_SHARE_TASK_DATA_KEY] = task;
  }
  return next;
}

/** Authorizes assigning, reassigning, completing, reopening, or clearing a comment-attached task. */
export function evaluateCommentTaskMutation(
  input: EvaluateCommentTaskMutationInput
): CommentTaskMutationDecision {
  if (
    input.action !== 'assign' &&
    input.action !== 'reassign' &&
    input.action !== 'complete' &&
    input.action !== 'reopen' &&
    input.action !== 'unassign'
  ) {
    return { allowed: false, code: 'invalid-scope' };
  }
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
  if (
    input.actorRole !== 'commenter' &&
    input.actorRole !== 'editor' &&
    input.actorRole !== 'owner'
  ) {
    return { allowed: false, code: 'task-mutation-denied' };
  }

  const existing = input.existingTask ?? null;
  if (existing !== null) {
    if (
      !matchesScope(existing, input) ||
      existing.threadId !== input.threadId
    ) {
      return { allowed: false, code: 'invalid-scope' };
    }
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== existing.revision
    ) {
      return { allowed: false, code: 'task-revision-conflict' };
    }
  }

  const isPrivileged =
    input.actorRole === 'editor' || input.actorRole === 'owner';

  if (input.action === 'unassign') {
    if (existing === null) {
      return { allowed: false, code: 'task-not-found' };
    }
    if (!isPrivileged && existing.assignedBy !== input.actorId) {
      return { allowed: false, code: 'task-mutation-denied' };
    }
    return { allowed: true, task: null };
  }

  if (input.action === 'complete' || input.action === 'reopen') {
    if (existing === null) {
      return { allowed: false, code: 'task-not-found' };
    }
    if (
      !isPrivileged &&
      existing.assigneeId !== input.actorId &&
      existing.assignedBy !== input.actorId
    ) {
      return { allowed: false, code: 'task-mutation-denied' };
    }
    if (input.action === 'complete') {
      return {
        allowed: true,
        task: {
          ...existing,
          completedAtMs: input.nowMs,
          completedBy: input.actorId,
          revision: existing.revision + 1,
          status: 'done',
        },
      };
    }
    const reopened: DocCommentTaskRecord = {
      assignedAtMs: existing.assignedAtMs,
      assignedBy: existing.assignedBy,
      assigneeId: existing.assigneeId,
      ...(existing.assigneeName ? { assigneeName: existing.assigneeName } : {}),
      docId: existing.docId,
      ...(existing.dueAtMs !== undefined ? { dueAtMs: existing.dueAtMs } : {}),
      revision: existing.revision + 1,
      spaceId: existing.spaceId,
      status: 'open',
      summary: existing.summary,
      taskId: existing.taskId,
      ...(existing.tenantId !== undefined
        ? { tenantId: existing.tenantId }
        : {}),
      threadId: existing.threadId,
    };
    return { allowed: true, task: reopened };
  }

  if (
    !isNonEmptyString(input.assigneeId) ||
    input.isEligibleAssignee !== true
  ) {
    return { allowed: false, code: 'assignee-not-allowed' };
  }
  if (input.action === 'reassign' && existing === null) {
    return { allowed: false, code: 'task-not-found' };
  }
  if (
    existing !== null &&
    !isPrivileged &&
    existing.assignedBy !== input.actorId &&
    existing.assigneeId !== input.actorId
  ) {
    return { allowed: false, code: 'task-mutation-denied' };
  }

  const taskId = existing?.taskId ?? input.taskId;
  if (!isNonEmptyString(taskId)) {
    return { allowed: false, code: 'invalid-scope' };
  }

  const nextRevision = existing ? existing.revision + 1 : 1;
  const summary = (input.summary ?? existing?.summary ?? '')
    .trim()
    .slice(0, 280);

  return {
    allowed: true,
    task: {
      assignedAtMs: input.nowMs,
      assignedBy: input.actorId,
      assigneeId: input.assigneeId,
      ...(input.assigneeName ? { assigneeName: input.assigneeName } : {}),
      docId: input.docId,
      ...(input.dueAtMs !== undefined
        ? { dueAtMs: input.dueAtMs }
        : existing?.dueAtMs !== undefined
          ? { dueAtMs: existing.dueAtMs }
          : {}),
      revision: nextRevision,
      spaceId: input.spaceId,
      status: 'open',
      summary,
      taskId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
      threadId: input.threadId,
    },
  };
}

/** Serializes a JSON value with deterministically sorted object keys for digest calculations. */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'boolean' || type === 'number') {
    return JSON.stringify(value);
  }
  if (type === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJsonStringify(item))).join(',')}]`;
  }
  if (type === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
  }
  return 'null';
}

export function stripTaskKey(
  data: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!data) return {};
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k !== DOC_SHARE_TASK_DATA_KEY && v !== undefined) {
      copy[k] = v;
    }
  }
  return copy;
}

import { isRecord, canonicalJsonStringify } from '../internal/engine-kit';
import {
  type DocShareRole,
  isNonEmptyString,
  isFiniteTimestamp,
  matchesScope,
} from './access';

/** Key under a comment thread's `data` object where `DocCommentTaskRecord` state is stored. */
export const DOC_SHARE_TASK_DATA_KEY = 'docShareTask';

/** Completion status (`open` or `done`) of a comment-attached action item. */
export type DocCommentTaskStatus = 'open' | 'done';

/** Structured `@assignee` task state stored on a comment thread. */
export interface DocCommentTaskRecord {
  readonly assignedAtMs: number;
  readonly assignedBy: string;
  readonly assigneeId: string;
  readonly assigneeName?: string;
  readonly completedAtMs?: number;
  readonly completedBy?: string;
  readonly docId: string;
  readonly dueAtMs?: number;
  readonly revision: number;
  readonly spaceId: string;
  readonly status: DocCommentTaskStatus;
  readonly summary: string;
  readonly taskId: string;
  readonly tenantId?: string;
  readonly threadId: string;
}

/** Minimal comment thread shape inspected when extracting or validating comment tasks. */
export interface CommentThreadLike {
  readonly data?: Record<string, unknown>;
  readonly id: string;
  readonly resolved?: boolean;
}

/** Inputs for authorizing assign, reassign, complete, reopen, or unassign actions on a comment task. */
export interface EvaluateCommentTaskMutationInput {
  readonly action: 'assign' | 'reassign' | 'complete' | 'reopen' | 'unassign';
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly assigneeId?: string;
  readonly assigneeName?: string;
  readonly docId: string;
  readonly dueAtMs?: number;
  readonly existingTask?: DocCommentTaskRecord | null;
  readonly expectedRevision?: number;
  readonly isEligibleAssignee?: boolean;
  readonly nowMs: number;
  readonly spaceId: string;
  readonly summary?: string;
  readonly taskId?: string;
  readonly tenantId?: string;
  readonly threadId: string;
}

/** Decision payload approving a comment task update or returning a denial code. */
export type CommentTaskMutationDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'assignee-not-allowed'
        | 'invalid-scope'
        | 'task-mutation-denied'
        | 'task-not-found'
        | 'task-revision-conflict';
    }
  | {
      readonly allowed: true;
      readonly task: DocCommentTaskRecord | null;
    };

/** Inputs for validating a comment thread upsert so untrusted clients cannot forge task metadata. */
export interface EvaluateCommentThreadUpsertInput {
  readonly actorId: string;
  readonly actorRole: DocShareRole;
  readonly docId: string;
  readonly expectedTaskRevision?: number;
  readonly isEligibleAssignee?: (assigneeId: string) => boolean;
  readonly nextData: Record<string, unknown> | undefined;
  readonly nowMs: number;
  readonly preserveSiblingKeys?: boolean;
  readonly previousData: Record<string, unknown> | undefined;
  readonly spaceId: string;
  readonly tenantId?: string;
  readonly threadId: string;
}

/** Decision payload approving a comment thread upsert with sanitized task data or returning a denial code. */
export type CommentThreadUpsertDecision =
  | {
      readonly allowed: false;
      readonly code:
        | 'assignee-not-allowed'
        | 'invalid-scope'
        | 'sibling-data-tampered'
        | 'task-field-forged'
        | 'task-mutation-denied'
        | 'task-not-found'
        | 'task-revision-conflict';
    }
  | {
      readonly allowed: true;
      readonly data: Record<string, unknown>;
      readonly task: DocCommentTaskRecord | null;
      readonly taskChanged: boolean;
    };

function isCommentTaskRecordLike(
  value: unknown
): value is DocCommentTaskRecord {
  if (!isRecord(value)) return false;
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

function stripTaskKey(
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

  if (!isRecord(nextRaw)) {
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

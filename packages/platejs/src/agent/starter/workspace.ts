import {
  type StarterQuestionnaireSpec,
  type StarterQuestionnaireSubmission,
  validateQuestionnaireSubmission,
} from './questionnaire';
import {
  isStarterId,
  sanitizeStarterThreadTitle,
  stripControls,
} from './validation';

/** How many checkpoints an artifact keeps. */
const MAX_CHECKPOINTS = 20;

/** The kinds of artifact that a thread can hold. */
export type AgentStarterArtifactKind = 'board' | 'doc' | 'ink' | 'table';

/** What a person lets the chat do to an artifact. */
export type AgentStarterAccessMode = 'direct' | 'propose' | 'read';

/** The access of a sync room. */
export type StarterSyncAccess = 'edit' | 'read' | 'suggest';

/** The schema version of stored artifacts. */
export const STARTER_SCHEMA_VERSION = 1 as const;

/** A model that the server offers. */
export interface AgentStarterModelSpec {
  readonly id: string;
  readonly label: string;
  readonly maxOutputTokens: number;
  readonly provider: string;
}

export interface StarterAttachmentRef {
  readonly dataUrl?: string;
  readonly id: string;
  readonly kind: 'file' | 'image' | 'paste';
  readonly mediaType: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly textPreview?: string;
}

/** An earlier state of an artifact, to go back to. */
export interface StarterArtifactCheckpoint {
  readonly id: string;
  readonly createdAtMs: number;
  readonly label: string;
  readonly payload: string;
  readonly revision: number;
}

interface StarterArtifactCheckpointRef {
  readonly id: string;
  readonly createdAtMs: number;
  readonly label: string;
  readonly roomRevision: number;
}

/** An artifact whose content is in the workspace itself. */
export interface SnapshotOwnedArtifactRecord {
  readonly checkpoints: readonly StarterArtifactCheckpoint[];
  readonly id: string;
  readonly kind: AgentStarterArtifactKind;
  readonly owner: 'snapshot';
  readonly payload: string;
  readonly revision: number;
  readonly schemaVersion: typeof STARTER_SCHEMA_VERSION;
  readonly title: string;
  readonly updatedAtMs: number;
}

/** An artifact whose content is in a sync room. */
export interface RoomOwnedArtifactRecord {
  readonly checkpoints: readonly StarterArtifactCheckpointRef[];
  readonly id: string;
  readonly kind: AgentStarterArtifactKind;
  readonly latestCheckpointRev: number;
  readonly owner: 'room';
  readonly roomDocumentId: string;
  readonly schemaVersion: typeof STARTER_SCHEMA_VERSION;
  readonly title: string;
  readonly updatedAtMs: number;
}

/** An artifact, which has exactly one owner of its content. */
export type StarterArtifactRecord =
  | RoomOwnedArtifactRecord
  | SnapshotOwnedArtifactRecord;

/** A card of a board artifact. */
export interface StarterBoardCard {
  readonly color: 'amber' | 'blue' | 'emerald' | 'neutral' | 'rose';
  readonly id: string;
  readonly note: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
}

/** The content of a board artifact. */
export interface StarterBoardPayload {
  readonly cards: readonly StarterBoardCard[];
  readonly frameTitle: string;
}

/** A stroke of an ink artifact. */
export interface StarterInkStroke {
  readonly color: string;
  readonly id: string;
  readonly label?: string;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly targetText?: string;
}

/** The content of an ink artifact. */
export interface StarterInkPayload {
  readonly passage: string;
  readonly strokes: readonly StarterInkStroke[];
}

/** A row of a table artifact. */
export interface StarterTableRow {
  readonly id: string;
  readonly metric: string;
  readonly owner: string;
  readonly q1: number;
  readonly q2: number;
  readonly status: 'At Risk' | 'Done' | 'On Track';
}

/** The content of a table artifact, and how it shows. */
export interface StarterTablePayload {
  readonly rows: readonly StarterTableRow[];
  readonly view: 'chart' | 'table';
}

/** The questions that a message asks, with the answers once they are in. */
export interface StarterPendingQuestionnaire {
  readonly assistantMessageId: string;
  readonly createdAtMs: number;
  readonly resolvedAtMs?: number;
  readonly spec: StarterQuestionnaireSpec;
  readonly status: 'pending' | 'resolved';
  readonly submission?: StarterQuestionnaireSubmission;
  readonly toolCallId: string;
}

/** One tool call that an assistant message made. */
export interface StarterChatTraceEntry {
  readonly actor: string;
  readonly affectedBlockIds?: readonly string[];
  readonly changeId?: string;
  readonly durationMs?: number;
  readonly errorCode?: string;
  readonly inputKeys: readonly string[];
  readonly policyCode?: string;
  readonly reason?: string;
  readonly status: 'denied' | 'done' | 'error' | 'running';
  readonly summary?: string;
  readonly threadId?: string;
  readonly tool: string;
  readonly ts: number;
}

/** What a message changed in an artifact. */
export interface StarterChatTurnMeta {
  readonly artifactId: string;
  readonly blockId?: string;
  readonly changeIds?: readonly string[];
  readonly checkpointId?: string;
  readonly checkpointVersion?: number;
  readonly tier?: 'auto' | 'propose-only' | 'supervised';
}

/** A message of a thread. */
export interface StarterChatMessage {
  readonly attachments?: readonly StarterAttachmentRef[];
  readonly createdAtMs: number;
  readonly id: string;
  readonly modelId?: string;
  readonly pendingQuestionnaire?: StarterPendingQuestionnaire;
  readonly role: 'assistant' | 'user';
  readonly steer?: boolean;
  readonly text: string;
  readonly traces?: readonly StarterChatTraceEntry[];
  readonly traceSummary?: string;
  readonly turn?: StarterChatTurnMeta;
}

/** A conversation with its artifacts and its model. */
export interface AgentStarterThread {
  readonly activeArtifactId: string;
  readonly artifacts: readonly StarterArtifactRecord[];
  readonly createdAtMs: number;
  readonly id: string;
  readonly messages: readonly StarterChatMessage[];
  readonly modelId: string;
  readonly title: string;
  readonly updatedAtMs: number;
}

/** All threads, and the one that is open. */
export interface AgentStarterWorkspaceState {
  readonly activeThreadId: string;
  readonly threads: readonly AgentStarterThread[];
}

/** A change to the workspace. */
export type AgentStarterWorkspaceAction =
  | {
      readonly thread: AgentStarterThread;
      readonly type: 'create-thread';
    }
  | {
      readonly threadId: string;
      readonly type: 'select-thread';
    }
  | {
      readonly threadId: string;
      readonly title: string;
      readonly type: 'rename-thread';
      readonly updatedAtMs: number;
    }
  | {
      readonly modelId: string;
      readonly threadId: string;
      readonly type: 'set-thread-model';
      readonly updatedAtMs: number;
    }
  | {
      readonly message: StarterChatMessage;
      readonly threadId: string;
      readonly type: 'append-message';
    }
  | {
      readonly artifactId: string;
      readonly threadId: string;
      readonly type: 'select-artifact';
    }
  | {
      readonly artifactId: string;
      readonly checkpointLabel?: string;
      readonly expectedRevision: number;
      readonly payload: string;
      readonly threadId: string;
      readonly type: 'update-snapshot-artifact';
      readonly updatedAtMs: number;
    }
  | {
      readonly artifactId: string;
      readonly checkpointId: string;
      readonly expectedRevision: number;
      readonly threadId: string;
      readonly type: 'rewind-snapshot-artifact';
      readonly updatedAtMs: number;
    }
  | {
      readonly resolvedAtMs: number;
      readonly submission: StarterQuestionnaireSubmission;
      readonly threadId: string;
      readonly type: 'resolve-questionnaire';
    };

type StarterWorkspaceReduceResult =
  | {
      readonly ok: true;
      readonly state: AgentStarterWorkspaceState;
    }
  | {
      readonly code:
        | 'already-resolved'
        | 'invalid-submission'
        | 'invalid-transition'
        | 'not-found'
        | 'revision-conflict'
        | 'room-owned';
      readonly currentRevision?: number;
      readonly ok: false;
    };

/** The id of a sync room. Neither part can hold the colon, so two tenants never share one. */
export function deriveTenantRoomDocumentId(
  tenantId: string,
  artifactId: string
): string {
  for (const [name, id] of Object.entries({ tenantId, artifactId })) {
    if (!isStarterId(id)) {
      throw new Error(`Invalid ${name} for room document derivation`);
    }
  }

  return `${tenantId}:${artifactId}`;
}

/** The room access behind an access mode. An agent can only ever suggest. */
export function mapStarterAccessToSyncAccess(
  access: AgentStarterAccessMode,
  isAgent: boolean
): { readonly access: StarterSyncAccess; readonly decide: boolean } {
  if (isAgent || access === 'propose') {
    return { access: 'suggest', decide: false };
  }

  return access === 'direct'
    ? { access: 'edit', decide: true }
    : { access: 'read', decide: false };
}

/** Checks whether a value is a starter workspace access mode. */
export const isAgentStarterAccessMode = (
  value: unknown
): value is AgentStarterAccessMode =>
  value === 'read' || value === 'propose' || value === 'direct';

/** Checks whether a value is a starter workspace artifact kind. */
export const isAgentStarterArtifactKind = (
  value: unknown
): value is AgentStarterArtifactKind =>
  value === 'doc' || value === 'board' || value === 'ink' || value === 'table';

/** Finds the model that a client asks for among those that the server offers. */
export function resolveAgentStarterModel(
  modelId: unknown,
  allowedModels: readonly AgentStarterModelSpec[]
):
  | { readonly model: AgentStarterModelSpec; readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'invalid-model' | 'model-not-allowed';
    } {
  const id = typeof modelId === 'string' ? modelId.trim() : '';

  if (!id || id.length > 160 || stripControls(id) !== id) {
    return { ok: false, reason: 'invalid-model' };
  }
  const model = allowedModels.find((item) => item.id === id);

  return model
    ? { model, ok: true }
    : { ok: false, reason: 'model-not-allowed' };
}

/** Opens a workspace on a thread of the seed, by default its first. */
export function createInitialStarterWorkspace({
  activeThreadId,
  threads,
}: {
  readonly activeThreadId?: string;
  readonly threads: readonly AgentStarterThread[];
}): AgentStarterWorkspaceState {
  if (!threads.length) {
    throw new Error('Starter workspace requires at least one initial thread');
  }
  const active = threads.find(({ id }) => id === activeThreadId) ?? threads[0];

  return { activeThreadId: active.id, threads };
}

type ArtifactAction = Extract<
  AgentStarterWorkspaceAction,
  { type: 'rewind-snapshot-artifact' | 'update-snapshot-artifact' }
>;
type ReduceFailure = Extract<StarterWorkspaceReduceResult, { ok: false }>;

/** Writes the next revision of an artifact. A rewind is one more revision, so no state is lost. */
function reviseArtifact(
  artifact: StarterArtifactRecord,
  action: ArtifactAction
): ReduceFailure | SnapshotOwnedArtifactRecord {
  if (artifact.owner !== 'snapshot') return { code: 'room-owned', ok: false };
  if (artifact.revision !== action.expectedRevision) {
    return {
      code: 'revision-conflict',
      currentRevision: artifact.revision,
      ok: false,
    };
  }
  const { updatedAtMs } = action;
  const revision = artifact.revision + 1;
  let label: string;
  let payload: string;

  if (action.type === 'rewind-snapshot-artifact') {
    const target = artifact.checkpoints.find(
      ({ id }) => id === action.checkpointId
    );

    if (!target) return { code: 'not-found', ok: false };
    label = `Rewind to ${target.label}`;
    ({ payload } = target);
  } else {
    label = action.checkpointLabel ?? `Revision ${revision}`;
    ({ payload } = action);
  }

  return {
    ...artifact,
    checkpoints: [
      ...artifact.checkpoints.slice(1 - MAX_CHECKPOINTS),
      {
        createdAtMs: updatedAtMs,
        id: `cp-${artifact.id}-r${revision}`,
        label,
        payload,
        revision,
      },
    ],
    payload,
    revision,
    updatedAtMs,
  };
}

/** Applies a change to the workspace, or says why it does not fit the current state. */
export function reduceAgentStarterWorkspace(
  state: AgentStarterWorkspaceState,
  action: AgentStarterWorkspaceAction
): StarterWorkspaceReduceResult {
  const fail = (code: ReduceFailure['code']): ReduceFailure => ({
    code,
    ok: false,
  });

  if (action.type === 'create-thread') {
    const { thread } = action;

    return state.threads.some(({ id }) => id === thread.id)
      ? fail('invalid-transition')
      : {
          ok: true,
          state: {
            activeThreadId: thread.id,
            threads: [thread, ...state.threads],
          },
        };
  }
  const { threadId } = action;
  const thread = state.threads.find(({ id }) => id === threadId);
  const patch = (
    fields: Partial<AgentStarterThread>
  ): StarterWorkspaceReduceResult => ({
    ok: true,
    state: {
      ...state,
      threads: state.threads.map((item) =>
        item === thread ? { ...item, ...fields } : item
      ),
    },
  });

  if (!thread) return fail('not-found');
  switch (action.type) {
    case 'append-message': {
      return patch({
        messages: [...thread.messages, action.message],
        updatedAtMs: action.message.createdAtMs,
      });
    }
    case 'rename-thread': {
      return patch({
        title: sanitizeStarterThreadTitle(action.title, thread.title),
        updatedAtMs: action.updatedAtMs,
      });
    }
    case 'resolve-questionnaire': {
      const { resolvedAtMs, submission } = action;
      const message = thread.messages.find(
        (item) =>
          item.pendingQuestionnaire?.toolCallId === submission.toolCallId
      );
      const pending = message?.pendingQuestionnaire;

      if (!pending) return fail('not-found');
      const answered = validateQuestionnaireSubmission(
        pending.spec,
        submission
      );

      if (!answered.ok) return fail('invalid-submission');
      if (pending.status === 'resolved' && pending.submission) {
        const earlier = validateQuestionnaireSubmission(
          pending.spec,
          pending.submission
        );

        return earlier.ok && earlier.answerDigest === answered.answerDigest
          ? { ok: true, state }
          : fail('already-resolved');
      }

      return patch({
        messages: thread.messages.map((item) =>
          item === message
            ? {
                ...item,
                pendingQuestionnaire: {
                  ...pending,
                  resolvedAtMs,
                  status: 'resolved',
                  submission: answered.submission,
                },
              }
            : item
        ),
        updatedAtMs: resolvedAtMs,
      });
    }
    case 'rewind-snapshot-artifact':
    case 'update-snapshot-artifact': {
      const artifact = thread.artifacts.find(
        ({ id }) => id === action.artifactId
      );

      if (!artifact) return fail('not-found');
      const next = reviseArtifact(artifact, action);

      return 'code' in next
        ? next
        : patch({
            artifacts: thread.artifacts.map((item) =>
              item === artifact ? next : item
            ),
            updatedAtMs: action.updatedAtMs,
          });
    }
    case 'select-artifact': {
      return thread.artifacts.some(({ id }) => id === action.artifactId)
        ? patch({ activeArtifactId: action.artifactId })
        : fail('not-found');
    }
    case 'select-thread': {
      return { ok: true, state: { ...state, activeThreadId: threadId } };
    }
    case 'set-thread-model': {
      return patch({
        modelId: action.modelId,
        updatedAtMs: action.updatedAtMs,
      });
    }
    default: {
      return fail('invalid-transition');
    }
  }
}

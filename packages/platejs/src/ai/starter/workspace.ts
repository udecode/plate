import {
  type StarterQuestionnaireSpec,
  type StarterQuestionnaireSubmission,
  validateQuestionnaireSubmission,
} from './questionnaire';
import {
  validateStarterId,
  hasControlChars,
  sanitizeStarterThreadTitle,
} from './validation';

/** Supported artifact canvas types inside the Agent Starter workspace. */
export type AgentStarterArtifactKind = 'board' | 'doc' | 'ink' | 'table';

/** Document collaboration permission tier exposed by the starter workspace UI. */
export type AgentStarterAccessMode = 'direct' | 'propose' | 'read';

/** Underlying sync room permission mapped from a starter access mode. */
export type StarterSyncAccess = 'edit' | 'read' | 'suggest';

/** Schema version tag stamped on serialized starter workspace records. */
export const STARTER_SCHEMA_VERSION = 1 as const;

/** Allowlisted AI model descriptor with provider metadata and output token ceiling. */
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

/** Immutable snapshot checkpoint captured on a snapshot-owned starter artifact. */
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

/** Starter artifact whose canonical state lives directly in workspace snapshots. */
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

/** Starter artifact whose canonical state is owned by a collaborative sync room. */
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

/** Discriminated union enforcing single-owner state across snapshot and room artifacts. */
export type StarterArtifactRecord =
  | RoomOwnedArtifactRecord
  | SnapshotOwnedArtifactRecord;

/** Card item stored inside a starter board artifact payload. */
export interface StarterBoardCard {
  readonly color: 'amber' | 'blue' | 'emerald' | 'neutral' | 'rose';
  readonly id: string;
  readonly note: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
}

/** Structured kanban/frame board data rendered by the starter board artifact. */
export interface StarterBoardPayload {
  readonly cards: readonly StarterBoardCard[];
  readonly frameTitle: string;
}

/** Freehand annotation stroke stored inside a starter ink artifact. */
export interface StarterInkStroke {
  readonly color: string;
  readonly id: string;
  readonly label?: string;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly targetText?: string;
}

/** Passage text and freehand strokes rendered by the starter ink artifact. */
export interface StarterInkPayload {
  readonly passage: string;
  readonly strokes: readonly StarterInkStroke[];
}

/** Metric row stored inside a starter table/chart artifact. */
export interface StarterTableRow {
  readonly id: string;
  readonly metric: string;
  readonly owner: string;
  readonly q1: number;
  readonly q2: number;
  readonly status: 'At Risk' | 'Done' | 'On Track';
}

/** Tabular dataset and active display mode for a starter table artifact. */
export interface StarterTablePayload {
  readonly rows: readonly StarterTableRow[];
  readonly view: 'chart' | 'table';
}

/** Lifecycle record tracking an open or resolved ask_user questionnaire inside a thread. */
export interface StarterPendingQuestionnaire {
  readonly assistantMessageId: string;
  readonly createdAtMs: number;
  readonly resolvedAtMs?: number;
  readonly spec: StarterQuestionnaireSpec;
  readonly status: 'pending' | 'resolved';
  readonly submission?: StarterQuestionnaireSubmission;
  readonly toolCallId: string;
}

/** Bounded tool execution trace step persisted on an assistant starter message. */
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

/** Persisted artifact edit metadata linking an assistant message to room changes and checkpoints. */
export interface StarterChatTurnMeta {
  readonly artifactId: string;
  readonly blockId?: string;
  readonly changeIds?: readonly string[];
  readonly checkpointId?: string;
  readonly checkpointVersion?: number;
  readonly tier?: 'auto' | 'propose-only' | 'supervised';
}

/** Single user, assistant, or tool chat turn stored inside a starter thread. */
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

/** Conversation thread bundling messages, artifacts, model selection, and active artifact focus. */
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

/** Top-level starter workspace state containing all threads and the active thread selection. */
export interface AgentStarterWorkspaceState {
  readonly activeThreadId: string;
  readonly threads: readonly AgentStarterThread[];
}

interface StarterWorkspaceSeed {
  readonly activeThreadId?: string;
  readonly threads: readonly AgentStarterThread[];
}

/** Reducer action union driving thread creation, messaging, artifact updates, and checkpoints. */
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

interface MitChatbotTemplateUpgradeStep {
  readonly command?: string;
  readonly detail: string;
  readonly id: string;
  readonly title: string;
}

/** Injectively derives a tenant-scoped sync room document ID so tenants can never collide. */
export function deriveTenantRoomDocumentId(
  tenantId: string,
  artifactId: string
): string {
  const tenantCheck = validateStarterId(tenantId);
  if (!tenantCheck.ok) {
    throw new Error('Invalid tenantId for room document derivation');
  }
  const artifactCheck = validateStarterId(artifactId);
  if (!artifactCheck.ok) {
    throw new Error('Invalid artifactId for room document derivation');
  }
  return `${tenantCheck.id}:${artifactCheck.id}`;
}

/** Maps starter UI access modes to sync room permissions while restricting agents to suggest or read. */
export function mapStarterAccessToSyncAccess(
  access: AgentStarterAccessMode,
  isAgent: boolean
): { readonly access: StarterSyncAccess; readonly decide: boolean } {
  if (isAgent) {
    return { access: 'suggest', decide: false };
  }
  if (access === 'direct') {
    return { access: 'edit', decide: true };
  }
  if (access === 'propose') {
    return { access: 'suggest', decide: false };
  }
  return { access: 'read', decide: false };
}

/** Type guard verifying a value is a recognized starter access mode. */
export function isAgentStarterAccessMode(
  value: unknown
): value is AgentStarterAccessMode {
  return value === 'read' || value === 'propose' || value === 'direct';
}

/** Type guard verifying a value is a supported starter artifact kind. */
export function isAgentStarterArtifactKind(
  value: unknown
): value is AgentStarterArtifactKind {
  return (
    value === 'doc' || value === 'board' || value === 'ink' || value === 'table'
  );
}

/** Resolves a requested model ID strictly against the server allowlist. */
export function resolveAgentStarterModel(
  modelId: unknown,
  allowedModels: readonly AgentStarterModelSpec[]
):
  | { readonly model: AgentStarterModelSpec; readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'invalid-model' | 'model-not-allowed';
    } {
  if (typeof modelId !== 'string') {
    return { ok: false, reason: 'invalid-model' };
  }
  const trimmed = modelId.trim();
  if (!trimmed || trimmed.length > 160 || hasControlChars(trimmed)) {
    return { ok: false, reason: 'invalid-model' };
  }
  const found = allowedModels.find((m) => m.id === trimmed);
  if (!found) {
    return { ok: false, reason: 'model-not-allowed' };
  }
  return { model: found, ok: true };
}

/** Initializes a validated starter workspace state from seed threads and artifacts. */
export function createInitialStarterWorkspace(
  seed: StarterWorkspaceSeed
): AgentStarterWorkspaceState {
  if (seed.threads.length === 0) {
    throw new Error('Starter workspace requires at least one initial thread');
  }
  const activeThreadId =
    seed.activeThreadId &&
    seed.threads.some((t) => t.id === seed.activeThreadId)
      ? seed.activeThreadId
      : seed.threads[0].id;
  return {
    activeThreadId,
    threads: seed.threads,
  };
}

/** Applies CAS-checked state transitions to starter threads, artifacts, and checkpoints. */
export function reduceAgentStarterWorkspace(
  state: AgentStarterWorkspaceState,
  action: AgentStarterWorkspaceAction
): StarterWorkspaceReduceResult {
  if (action.type === 'create-thread') {
    if (state.threads.some((t) => t.id === action.thread.id)) {
      return { code: 'invalid-transition', ok: false };
    }
    return {
      ok: true,
      state: {
        activeThreadId: action.thread.id,
        threads: [action.thread, ...state.threads],
      },
    };
  }

  if (action.type === 'select-thread') {
    if (!state.threads.some((t) => t.id === action.threadId)) {
      return { code: 'not-found', ok: false };
    }
    return {
      ok: true,
      state: {
        ...state,
        activeThreadId: action.threadId,
      },
    };
  }

  const threadIndex = state.threads.findIndex((t) => t.id === action.threadId);
  if (threadIndex === -1) {
    return { code: 'not-found', ok: false };
  }
  const thread = state.threads[threadIndex];

  const replaceThread = (
    nextThread: AgentStarterThread
  ): StarterWorkspaceReduceResult => ({
    ok: true,
    state: {
      ...state,
      threads: state.threads.map((t, idx) =>
        idx === threadIndex ? nextThread : t
      ),
    },
  });

  if (action.type === 'rename-thread') {
    return replaceThread({
      ...thread,
      title: sanitizeStarterThreadTitle(action.title, thread.title),
      updatedAtMs: action.updatedAtMs,
    });
  }

  if (action.type === 'set-thread-model') {
    return replaceThread({
      ...thread,
      modelId: action.modelId,
      updatedAtMs: action.updatedAtMs,
    });
  }

  if (action.type === 'append-message') {
    return replaceThread({
      ...thread,
      messages: [...thread.messages, action.message],
      updatedAtMs: action.message.createdAtMs,
    });
  }

  if (action.type === 'select-artifact') {
    if (!thread.artifacts.some((a) => a.id === action.artifactId)) {
      return { code: 'not-found', ok: false };
    }
    return replaceThread({
      ...thread,
      activeArtifactId: action.artifactId,
    });
  }

  if (action.type === 'update-snapshot-artifact') {
    const artifact = thread.artifacts.find((a) => a.id === action.artifactId);
    if (!artifact) {
      return { code: 'not-found', ok: false };
    }
    if (artifact.owner !== 'snapshot') {
      return { code: 'room-owned', ok: false };
    }
    if (artifact.revision !== action.expectedRevision) {
      return {
        code: 'revision-conflict',
        currentRevision: artifact.revision,
        ok: false,
      };
    }
    const nextRevision = artifact.revision + 1;
    const nextCheckpoint: StarterArtifactCheckpoint = {
      createdAtMs: action.updatedAtMs,
      id: `cp-${artifact.id}-r${nextRevision}`,
      label: action.checkpointLabel ?? `Revision ${nextRevision}`,
      payload: action.payload,
      revision: nextRevision,
    };
    const nextArtifact: SnapshotOwnedArtifactRecord = {
      ...artifact,
      checkpoints: [...artifact.checkpoints.slice(-19), nextCheckpoint],
      payload: action.payload,
      revision: nextRevision,
      updatedAtMs: action.updatedAtMs,
    };
    return replaceThread({
      ...thread,
      artifacts: thread.artifacts.map((a) =>
        a.id === artifact.id ? nextArtifact : a
      ),
      updatedAtMs: action.updatedAtMs,
    });
  }

  if (action.type === 'rewind-snapshot-artifact') {
    const artifact = thread.artifacts.find((a) => a.id === action.artifactId);
    if (!artifact) {
      return { code: 'not-found', ok: false };
    }
    if (artifact.owner !== 'snapshot') {
      return { code: 'room-owned', ok: false };
    }
    if (artifact.revision !== action.expectedRevision) {
      return {
        code: 'revision-conflict',
        currentRevision: artifact.revision,
        ok: false,
      };
    }
    const checkpoint = artifact.checkpoints.find(
      (cp) => cp.id === action.checkpointId
    );
    if (!checkpoint) {
      return { code: 'not-found', ok: false };
    }
    const nextRevision = artifact.revision + 1;
    const rewindCheckpoint: StarterArtifactCheckpoint = {
      createdAtMs: action.updatedAtMs,
      id: `cp-${artifact.id}-r${nextRevision}`,
      label: `Rewind to ${checkpoint.label}`,
      payload: checkpoint.payload,
      revision: nextRevision,
    };
    const nextArtifact: SnapshotOwnedArtifactRecord = {
      ...artifact,
      checkpoints: [...artifact.checkpoints.slice(-19), rewindCheckpoint],
      payload: checkpoint.payload,
      revision: nextRevision,
      updatedAtMs: action.updatedAtMs,
    };
    return replaceThread({
      ...thread,
      artifacts: thread.artifacts.map((a) =>
        a.id === artifact.id ? nextArtifact : a
      ),
      updatedAtMs: action.updatedAtMs,
    });
  }

  if (action.type === 'resolve-questionnaire') {
    const msgIndex = thread.messages.findIndex(
      (m) => m.pendingQuestionnaire?.toolCallId === action.submission.toolCallId
    );
    if (msgIndex === -1) {
      return { code: 'not-found', ok: false };
    }
    const targetMsg = thread.messages[msgIndex];
    const pending = targetMsg.pendingQuestionnaire;
    if (!pending) {
      return { code: 'not-found', ok: false };
    }
    const validation = validateQuestionnaireSubmission(
      pending.spec,
      action.submission
    );
    if (!validation.ok) {
      return { code: 'invalid-submission', ok: false };
    }
    if (pending.status === 'resolved' && pending.submission) {
      const existingCheck = validateQuestionnaireSubmission(
        pending.spec,
        pending.submission
      );
      if (
        existingCheck.ok &&
        existingCheck.answerDigest === validation.answerDigest
      ) {
        return { ok: true, state };
      }
      return { code: 'already-resolved', ok: false };
    }
    const resolvedPending: StarterPendingQuestionnaire = {
      ...pending,
      resolvedAtMs: action.resolvedAtMs,
      status: 'resolved',
      submission: validation.submission,
    };
    return replaceThread({
      ...thread,
      messages: thread.messages.map((m, idx) =>
        idx === msgIndex ? { ...m, pendingQuestionnaire: resolvedPending } : m
      ),
      updatedAtMs: action.resolvedAtMs,
    });
  }

  return { code: 'invalid-transition', ok: false };
}

/** Returns the ordered CLI upgrade steps migrating an MIT chatbot template into a full starter. */
export function buildMitChatbotTemplateUpgradePlan(): readonly MitChatbotTemplateUpgradeStep[] {
  return [
    {
      command: 'npx shadcn@latest add @plate/agent-starter',
      detail:
        'Installs PromptEditor, multi-question Questionnaire card, AgentTraceDrawer, and the live Docs/Board/Ink/Table workspace shell.',
      id: 'install-agent-starter',
      title: 'Add copied MIT agent-starter block',
    },
    {
      detail:
        'Replace the plain InputGroupTextarea and static react-markdown renderer in components/chat.tsx with AgentStarterWorkspace.',
      id: 'swap-chat-shell',
      title: 'Swap plain textarea for AgentStarterWorkspace',
    },
    {
      detail:
        'Replace the unauthenticated app/api/chat/route.ts endpoint with an authenticated server-owned transcript route before deploying.',
      id: 'guard-api-chat',
      title: 'Protect app/api/chat/route.ts with session auth',
    },
  ];
}

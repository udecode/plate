/** Supported artifact canvas types inside the Agent Starter workspace. */
export type AgentStarterArtifactKind = 'board' | 'doc' | 'ink' | 'table';

/** Document collaboration permission tier exposed by the starter workspace UI. */
export type AgentStarterAccessMode = 'direct' | 'propose' | 'read';

/** Underlying sync room permission mapped from a starter access mode. */
export type StarterSyncAccess = 'edit' | 'read' | 'suggest';

/** Schema version tag stamped on serialized starter workspace records. */
export const STARTER_SCHEMA_VERSION = 1 as const;

const SAFE_STARTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isDisallowedControlCode(code: number): boolean {
  return (
    (code >= 0x00 && code <= 0x08) ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f
  );
}

function hasControlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    if (isDisallowedControlCode(input.charCodeAt(i))) return true;
  }
  return false;
}

export const FORBIDDEN_CLIENT_IDENTITY_KEYS = new Set([
  'actorId',
  'isAdmin',
  'isAgent',
  'ownerPrincipal',
  'principal',
  'role',
  'roles',
  'tenantId',
  'userId',
]);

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

interface StarterQuestionnaireOption {
  readonly description?: string;
  readonly label: string;
  readonly value: string;
}

interface StarterQuestionnaireQuestion {
  readonly allowFreeText?: boolean;
  readonly description?: string;
  readonly id: string;
  readonly mode: 'multi' | 'single';
  readonly options: readonly StarterQuestionnaireOption[];
  readonly question: string;
  readonly required?: boolean;
}

/** Multi-question human-in-the-loop prompt specification produced by the ask_user tool. */
export interface StarterQuestionnaireSpec {
  readonly questions: readonly StarterQuestionnaireQuestion[];
  readonly title?: string;
}

export interface StarterQuestionnaireAnswerItem {
  readonly freeText?: string;
  readonly questionId: string;
  readonly selectedValues: readonly string[];
}

/** Validated user answers submitted to resolve a pending ask_user tool call. */
export interface StarterQuestionnaireSubmission {
  readonly answers: readonly StarterQuestionnaireAnswerItem[];
  readonly toolCallId: string;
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

/** Validated request union distinguishing user messages from questionnaire answer submissions. */
export type StarterChatTurnRequest =
  | {
      readonly attachments?: readonly StarterAttachmentRef[];
      readonly kind: 'user-message';
      readonly messageId?: string;
      readonly modelId?: string;
      readonly refIds?: readonly string[];
      readonly requestedAccess?: AgentStarterAccessMode;
      readonly skillIds?: readonly string[];
      readonly text: string;
    }
  | {
      readonly kind: 'retry-turn';
      readonly modelId?: string;
      readonly turnId: string;
    }
  | {
      readonly answers: readonly StarterQuestionnaireAnswerItem[];
      readonly kind: 'questionnaire-answer';
      readonly toolCallId: string;
    };

export interface StarterTurnValidationOptions {
  readonly allowedModels: readonly AgentStarterModelSpec[];
  readonly defaultModelId?: string;
  readonly maxAttachments?: number;
  readonly maxAttachmentBytes?: number;
  readonly maxTextChars?: number;
}

export type StarterTurnValidationResult =
  | {
      readonly model?: AgentStarterModelSpec;
      readonly ok: true;
      readonly request: StarterChatTurnRequest;
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'attachment-limit-exceeded'
        | 'client-identity-forbidden'
        | 'invalid-access'
        | 'invalid-id'
        | 'invalid-model'
        | 'invalid-request'
        | 'model-not-allowed'
        | 'text-too-long';
    };

export interface StarterWorkspaceSeed {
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

export type StarterWorkspaceReduceResult =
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

export interface MitChatbotTemplateUpgradeStep {
  readonly command?: string;
  readonly detail: string;
  readonly id: string;
  readonly title: string;
}

export function stripControlChars(input: string): string {
  if (!hasControlChars(input)) return input;
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    if (!isDisallowedControlCode(input.charCodeAt(i))) {
      out += input[i];
    }
  }
  return out;
}

/** Strips control characters and bounds thread titles, falling back when empty. */
export function sanitizeStarterThreadTitle(
  value: string,
  fallback = 'New agent thread'
): string {
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 96 ? `${cleaned.slice(0, 93)}...` : cleaned;
}

/** Validates tenant, thread, and artifact identifiers against strict path-safe syntax. */
export function validateStarterId(
  value: unknown
):
  | { readonly id: string; readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid-id' } {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'invalid-id' };
  }
  if (
    value === '.' ||
    value === '..' ||
    value.includes('..') ||
    !SAFE_STARTER_ID_RE.test(value)
  ) {
    return { ok: false, reason: 'invalid-id' };
  }
  return { id: value, ok: true };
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

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Serializes starter payloads into deterministic key-sorted JSON for digest verification. */
export function canonicalizeStarterJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeStarterJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalizeStarterJson(obj[k])}`)
    .join(',')}}`;
}

/** Computes an async Web Crypto SHA-256 hex digest over canonicalized starter payloads. */
export async function computeCanonicalSha256Hex(
  value: unknown
): Promise<string> {
  const bytes = new TextEncoder().encode(
    typeof value === 'string' ? value : canonicalizeStarterJson(value)
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

export function computeSyncFnvHex(input: string): string {
  let h1 = 0x81_1c_9d_c5;
  let h2 = 0x9e_37_79_b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01_00_01_93);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01_00_01_93);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

export function validateQuestionnaireSpec(
  input: unknown
):
  | { readonly ok: true; readonly spec: StarterQuestionnaireSpec }
  | { readonly ok: false; readonly reason: string } {
  if (!isPlainRecord(input)) {
    return { ok: false, reason: 'invalid-questionnaire-spec' };
  }
  if (!Array.isArray(input.questions)) {
    return { ok: false, reason: 'questions-must-be-array' };
  }
  if (input.questions.length === 0 || input.questions.length > 16) {
    return { ok: false, reason: 'questions-count-out-of-range' };
  }
  const seenQuestionIds = new Set<string>();
  const questions: StarterQuestionnaireQuestion[] = [];
  for (const rawQ of input.questions) {
    if (!isPlainRecord(rawQ)) {
      return { ok: false, reason: 'invalid-question-entry' };
    }
    const idCheck = validateStarterId(rawQ.id);
    if (!idCheck.ok || seenQuestionIds.has(idCheck.id)) {
      return { ok: false, reason: 'invalid-or-duplicate-question-id' };
    }
    seenQuestionIds.add(idCheck.id);
    if (typeof rawQ.question !== 'string') {
      return { ok: false, reason: 'invalid-question-text' };
    }
    const questionText = stripControlChars(rawQ.question).trim();
    if (!questionText || questionText.length > 500) {
      return { ok: false, reason: 'question-text-out-of-range' };
    }
    const mode =
      rawQ.mode === 'multi'
        ? 'multi'
        : rawQ.mode === 'single'
          ? 'single'
          : null;
    if (!mode) {
      return { ok: false, reason: 'invalid-question-mode' };
    }
    if (
      !Array.isArray(rawQ.options) ||
      rawQ.options.length === 0 ||
      rawQ.options.length > 20
    ) {
      return { ok: false, reason: 'options-count-out-of-range' };
    }
    const seenOptionValues = new Set<string>();
    const options: StarterQuestionnaireOption[] = [];
    for (const rawOpt of rawQ.options) {
      if (!isPlainRecord(rawOpt)) {
        return { ok: false, reason: 'invalid-option-entry' };
      }
      if (
        typeof rawOpt.value !== 'string' ||
        typeof rawOpt.label !== 'string'
      ) {
        return { ok: false, reason: 'invalid-option-fields' };
      }
      const optValue = stripControlChars(rawOpt.value).trim();
      const optLabel = stripControlChars(rawOpt.label).trim();
      if (
        !optValue ||
        optValue.length > 120 ||
        !optLabel ||
        optLabel.length > 200
      ) {
        return { ok: false, reason: 'option-length-out-of-range' };
      }
      if (seenOptionValues.has(optValue)) {
        return { ok: false, reason: 'duplicate-option-value' };
      }
      seenOptionValues.add(optValue);
      const description =
        typeof rawOpt.description === 'string'
          ? stripControlChars(rawOpt.description).trim().slice(0, 280)
          : undefined;
      options.push({
        ...(description ? { description } : {}),
        label: optLabel,
        value: optValue,
      });
    }
    const description =
      typeof rawQ.description === 'string'
        ? stripControlChars(rawQ.description).trim().slice(0, 400)
        : undefined;
    questions.push({
      allowFreeText: rawQ.allowFreeText === true,
      ...(description ? { description } : {}),
      id: idCheck.id,
      mode,
      options,
      question: questionText,
      required: rawQ.required !== false,
    });
  }
  const title =
    typeof input.title === 'string'
      ? stripControlChars(input.title).trim().slice(0, 160)
      : undefined;
  return {
    ok: true,
    spec: {
      questions,
      ...(title ? { title } : {}),
    },
  };
}

/** Validates and normalizes raw ask_user tool call arguments into a questionnaire specification. */
export function fromAskUserToolInput(
  input: unknown
):
  | { readonly ok: true; readonly spec: StarterQuestionnaireSpec }
  | { readonly ok: false; readonly reason: string } {
  if (!isPlainRecord(input) || !Array.isArray(input.questions)) {
    return { ok: false, reason: 'invalid-ask-user-input' };
  }
  const converted = input.questions.map((item, idx) => {
    if (!isPlainRecord(item)) return null;
    const rawChoices = Array.isArray(item.choices) ? item.choices : null;
    if (!rawChoices) return null;
    return {
      allowFreeText: item.allowFreeText === true,
      description:
        typeof item.description === 'string' ? item.description : undefined,
      id: typeof item.id === 'string' ? item.id : `q_${idx + 1}`,
      mode: item.mode === 'multi' ? 'multi' : 'single',
      options: rawChoices.map((choice) =>
        typeof choice === 'string' ? { label: choice, value: choice } : choice
      ),
      question: item.question,
      required: item.required !== false,
    };
  });
  return validateQuestionnaireSpec({
    questions: converted,
    title: typeof input.title === 'string' ? input.title : undefined,
  });
}

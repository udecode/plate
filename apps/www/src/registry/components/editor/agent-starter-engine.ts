export type AgentStarterArtifactKind = 'board' | 'doc' | 'ink' | 'table';

export type AgentStarterAccessMode = 'direct' | 'propose' | 'read';

export type StarterSyncAccess = 'edit' | 'read' | 'suggest';

export const ASK_USER_TOOL_NAME = 'ask_user' as const;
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

const FORBIDDEN_CLIENT_IDENTITY_KEYS = new Set([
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

export interface AgentStarterModelSpec {
  readonly id: string;
  readonly label: string;
  readonly maxOutputTokens: number;
  readonly provider: string;
}

export interface StarterAttachmentRef {
  readonly id: string;
  readonly kind: 'file' | 'image' | 'paste';
  readonly mediaType: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly textPreview?: string;
}

export interface StarterArtifactCheckpoint {
  readonly id: string;
  readonly createdAtMs: number;
  readonly label: string;
  readonly payload: string;
  readonly revision: number;
}

export interface StarterArtifactCheckpointRef {
  readonly id: string;
  readonly createdAtMs: number;
  readonly label: string;
  readonly roomRevision: number;
}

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

export type StarterArtifactRecord =
  | RoomOwnedArtifactRecord
  | SnapshotOwnedArtifactRecord;

export interface StarterBoardCard {
  readonly color: 'amber' | 'blue' | 'emerald' | 'neutral' | 'rose';
  readonly id: string;
  readonly note: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
}

export interface StarterBoardPayload {
  readonly cards: readonly StarterBoardCard[];
  readonly frameTitle: string;
}

export interface StarterInkStroke {
  readonly color: string;
  readonly id: string;
  readonly label?: string;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

export interface StarterInkPayload {
  readonly passage: string;
  readonly strokes: readonly StarterInkStroke[];
}

export interface StarterTableRow {
  readonly id: string;
  readonly metric: string;
  readonly owner: string;
  readonly q1: number;
  readonly q2: number;
  readonly status: 'At Risk' | 'Done' | 'On Track';
}

export interface StarterTablePayload {
  readonly rows: readonly StarterTableRow[];
  readonly view: 'chart' | 'table';
}

export interface StarterQuestionnaireOption {
  readonly description?: string;
  readonly label: string;
  readonly value: string;
}

export interface StarterQuestionnaireQuestion {
  readonly allowFreeText?: boolean;
  readonly description?: string;
  readonly id: string;
  readonly mode: 'multi' | 'single';
  readonly options: readonly StarterQuestionnaireOption[];
  readonly question: string;
  readonly required?: boolean;
}

export interface StarterQuestionnaireSpec {
  readonly questions: readonly StarterQuestionnaireQuestion[];
  readonly title?: string;
}

export interface StarterQuestionnaireAnswerItem {
  readonly freeText?: string;
  readonly questionId: string;
  readonly selectedValues: readonly string[];
}

export interface StarterQuestionnaireSubmission {
  readonly answers: readonly StarterQuestionnaireAnswerItem[];
  readonly toolCallId: string;
}

export interface StarterPendingQuestionnaire {
  readonly assistantMessageId: string;
  readonly createdAtMs: number;
  readonly resolvedAtMs?: number;
  readonly spec: StarterQuestionnaireSpec;
  readonly status: 'pending' | 'resolved';
  readonly submission?: StarterQuestionnaireSubmission;
  readonly toolCallId: string;
}

export interface StarterChatMessage {
  readonly attachments?: readonly StarterAttachmentRef[];
  readonly createdAtMs: number;
  readonly id: string;
  readonly modelId?: string;
  readonly pendingQuestionnaire?: StarterPendingQuestionnaire;
  readonly role: 'assistant' | 'user';
  readonly steer?: boolean;
  readonly text: string;
  readonly traceSummary?: string;
}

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

export interface AgentStarterWorkspaceState {
  readonly activeThreadId: string;
  readonly threads: readonly AgentStarterThread[];
}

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

export function sanitizeStarterThreadTitle(
  value: string,
  fallback = 'New agent thread'
): string {
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 96 ? `${cleaned.slice(0, 93)}...` : cleaned;
}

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

export function isAgentStarterAccessMode(
  value: unknown
): value is AgentStarterAccessMode {
  return value === 'read' || value === 'propose' || value === 'direct';
}

export function isAgentStarterArtifactKind(
  value: unknown
): value is AgentStarterArtifactKind {
  return (
    value === 'doc' || value === 'board' || value === 'ink' || value === 'table'
  );
}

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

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

function computeSyncFnvHex(input: string): string {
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

export function validateQuestionnaireSubmission(
  spec: StarterQuestionnaireSpec,
  input: unknown
):
  | {
      readonly answerDigest: string;
      readonly ok: true;
      readonly submission: StarterQuestionnaireSubmission;
    }
  | { readonly ok: false; readonly reason: string } {
  const specCheck = validateQuestionnaireSpec(spec);
  if (!specCheck.ok) {
    return specCheck;
  }
  if (!isPlainRecord(input)) {
    return { ok: false, reason: 'invalid-submission' };
  }
  const toolCallCheck = validateStarterId(input.toolCallId);
  if (!toolCallCheck.ok) {
    return { ok: false, reason: 'invalid-tool-call-id' };
  }
  if (!Array.isArray(input.answers)) {
    return { ok: false, reason: 'answers-must-be-array' };
  }

  const questionMap = new Map(
    specCheck.spec.questions.map((q) => [q.id, q] as const)
  );
  const seen = new Set<string>();
  const normalizedAnswers: StarterQuestionnaireAnswerItem[] = [];

  for (const rawItem of input.answers) {
    if (!isPlainRecord(rawItem)) {
      return { ok: false, reason: 'invalid-answer-entry' };
    }
    const qIdCheck = validateStarterId(rawItem.questionId);
    if (!qIdCheck.ok || !questionMap.has(qIdCheck.id)) {
      return { ok: false, reason: 'unknown-question-id' };
    }
    if (seen.has(qIdCheck.id)) {
      return { ok: false, reason: 'duplicate-question-answer' };
    }
    seen.add(qIdCheck.id);

    const question = questionMap.get(qIdCheck.id);
    if (!question) {
      return { ok: false, reason: 'unknown-question-id' };
    }
    if (!Array.isArray(rawItem.selectedValues)) {
      return { ok: false, reason: 'selected-values-must-be-array' };
    }
    const allowedValues = new Set(question.options.map((o) => o.value));
    const selectedSet = new Set<string>();
    for (const rawVal of rawItem.selectedValues) {
      if (typeof rawVal !== 'string' || !allowedValues.has(rawVal)) {
        return { ok: false, reason: 'disallowed-option-value' };
      }
      selectedSet.add(rawVal);
    }
    const selectedValues = [...selectedSet].sort();

    if (question.mode === 'single' && selectedValues.length > 1) {
      return { ok: false, reason: 'single-select-cardinality-exceeded' };
    }

    let freeText: string | undefined;
    if (rawItem.freeText !== undefined) {
      if (typeof rawItem.freeText !== 'string') {
        return { ok: false, reason: 'invalid-free-text' };
      }
      const trimmed = stripControlChars(rawItem.freeText).trim();
      if (trimmed.length > 1000) {
        return { ok: false, reason: 'free-text-too-long' };
      }
      if (trimmed.length > 0) {
        if (!question.allowFreeText) {
          return { ok: false, reason: 'free-text-not-allowed' };
        }
        freeText = trimmed;
      }
    }

    if (
      question.required !== false &&
      selectedValues.length === 0 &&
      !freeText
    ) {
      return { ok: false, reason: 'required-question-unanswered' };
    }

    normalizedAnswers.push({
      ...(freeText ? { freeText } : {}),
      questionId: qIdCheck.id,
      selectedValues,
    });
  }

  for (const question of specCheck.spec.questions) {
    if (question.required !== false && !seen.has(question.id)) {
      return { ok: false, reason: 'missing-required-question-answer' };
    }
  }

  normalizedAnswers.sort((a, b) => a.questionId.localeCompare(b.questionId));
  const submission: StarterQuestionnaireSubmission = {
    answers: normalizedAnswers,
    toolCallId: toolCallCheck.id,
  };
  return {
    answerDigest: computeSyncFnvHex(canonicalizeStarterJson(submission)),
    ok: true,
    submission,
  };
}

export function toAskUserToolOutput(
  spec: StarterQuestionnaireSpec,
  submission: StarterQuestionnaireSubmission
): ReadonlyArray<{ readonly answer: string; readonly question: string }> {
  const byId = new Map(
    submission.answers.map((item) => [item.questionId, item] as const)
  );
  return spec.questions.map((question) => {
    const answerItem = byId.get(question.id);
    if (!answerItem) {
      return { answer: '', question: question.question };
    }
    const labels = answerItem.selectedValues.map(
      (val) => question.options.find((o) => o.value === val)?.label ?? val
    );
    if (answerItem.freeText) {
      labels.push(answerItem.freeText);
    }
    return {
      answer: labels.join(', '),
      question: question.question,
    };
  });
}

export function validateStarterChatTurnRequest(
  input: unknown,
  options: StarterTurnValidationOptions
): StarterTurnValidationResult {
  if (!isPlainRecord(input)) {
    return { ok: false, reason: 'invalid-request' };
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_CLIENT_IDENTITY_KEYS.has(key)) {
      return { ok: false, reason: 'client-identity-forbidden' };
    }
  }

  const maxTextChars = options.maxTextChars ?? 32_768;
  const maxAttachments = options.maxAttachments ?? 8;
  const maxAttachmentBytes = options.maxAttachmentBytes ?? 512 * 1024;

  if (input.kind === 'user-message') {
    if (typeof input.text !== 'string') {
      return { ok: false, reason: 'invalid-request' };
    }
    const text = stripControlChars(input.text).trim();
    if (!text) {
      return { ok: false, reason: 'invalid-request' };
    }
    if (text.length > maxTextChars) {
      return { ok: false, reason: 'text-too-long' };
    }

    let messageId: string | undefined;
    if (input.messageId !== undefined) {
      const idCheck = validateStarterId(input.messageId);
      if (!idCheck.ok) return { ok: false, reason: 'invalid-id' };
      messageId = idCheck.id;
    }

    let requestedAccess: AgentStarterAccessMode | undefined;
    if (input.requestedAccess !== undefined) {
      const { requestedAccess: rawAccess } = input;
      if (!isAgentStarterAccessMode(rawAccess)) {
        return { ok: false, reason: 'invalid-access' };
      }
      requestedAccess = rawAccess;
    }

    const modelLookup =
      input.modelId !== undefined
        ? resolveAgentStarterModel(input.modelId, options.allowedModels)
        : options.defaultModelId
          ? resolveAgentStarterModel(
              options.defaultModelId,
              options.allowedModels
            )
          : options.allowedModels[0]
            ? { model: options.allowedModels[0], ok: true as const }
            : { ok: false as const, reason: 'model-not-allowed' as const };
    if (!modelLookup.ok) {
      return modelLookup;
    }

    let attachments: StarterAttachmentRef[] | undefined;
    if (input.attachments !== undefined) {
      if (!Array.isArray(input.attachments)) {
        return { ok: false, reason: 'invalid-request' };
      }
      if (input.attachments.length > maxAttachments) {
        return { ok: false, reason: 'attachment-limit-exceeded' };
      }
      attachments = [];
      for (const rawAtt of input.attachments) {
        if (!isPlainRecord(rawAtt)) {
          return { ok: false, reason: 'invalid-request' };
        }
        const attId = validateStarterId(rawAtt.id);
        if (!attId.ok) return { ok: false, reason: 'invalid-id' };
        const kind =
          rawAtt.kind === 'file' ||
          rawAtt.kind === 'image' ||
          rawAtt.kind === 'paste'
            ? rawAtt.kind
            : null;
        if (
          !kind ||
          typeof rawAtt.name !== 'string' ||
          typeof rawAtt.mediaType !== 'string' ||
          typeof rawAtt.sizeBytes !== 'number' ||
          !Number.isFinite(rawAtt.sizeBytes) ||
          rawAtt.sizeBytes < 0 ||
          rawAtt.sizeBytes > maxAttachmentBytes
        ) {
          return { ok: false, reason: 'attachment-limit-exceeded' };
        }
        attachments.push({
          id: attId.id,
          kind,
          mediaType: stripControlChars(rawAtt.mediaType).trim().slice(0, 128),
          name: stripControlChars(rawAtt.name).trim().slice(0, 200),
          sizeBytes: Math.floor(rawAtt.sizeBytes),
          ...(typeof rawAtt.textPreview === 'string'
            ? {
                textPreview: stripControlChars(rawAtt.textPreview).slice(
                  0,
                  4096
                ),
              }
            : {}),
        });
      }
    }

    const validateIdList = (raw: unknown): readonly string[] | null => {
      if (raw === undefined) return [];
      if (!Array.isArray(raw) || raw.length > 32) return null;
      const out: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string') return null;
        const clean = stripControlChars(item).trim();
        if (!clean || clean.length > 160) return null;
        out.push(clean);
      }
      return out;
    };

    const skillIds = validateIdList(input.skillIds);
    const refIds = validateIdList(input.refIds);
    if (!skillIds || !refIds) {
      return { ok: false, reason: 'invalid-request' };
    }

    return {
      model: modelLookup.model,
      ok: true,
      request: {
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        kind: 'user-message',
        ...(messageId ? { messageId } : {}),
        modelId: modelLookup.model.id,
        ...(refIds.length > 0 ? { refIds } : {}),
        ...(requestedAccess ? { requestedAccess } : {}),
        ...(skillIds.length > 0 ? { skillIds } : {}),
        text,
      },
    };
  }

  if (input.kind === 'retry-turn') {
    const turnIdCheck = validateStarterId(input.turnId);
    if (!turnIdCheck.ok) {
      return { ok: false, reason: 'invalid-id' };
    }
    let model: AgentStarterModelSpec | undefined;
    if (input.modelId !== undefined) {
      const modelLookup = resolveAgentStarterModel(
        input.modelId,
        options.allowedModels
      );
      if (!modelLookup.ok) return modelLookup;
      const { model: resolvedModel } = modelLookup;
      model = resolvedModel;
    }
    return {
      ...(model ? { model } : {}),
      ok: true,
      request: {
        kind: 'retry-turn',
        ...(model ? { modelId: model.id } : {}),
        turnId: turnIdCheck.id,
      },
    };
  }

  if (input.kind === 'questionnaire-answer') {
    const toolCallCheck = validateStarterId(input.toolCallId);
    if (!toolCallCheck.ok) {
      return { ok: false, reason: 'invalid-id' };
    }
    if (!Array.isArray(input.answers)) {
      return { ok: false, reason: 'invalid-request' };
    }
    const answers: StarterQuestionnaireAnswerItem[] = [];
    for (const rawAnswer of input.answers) {
      if (!isPlainRecord(rawAnswer)) {
        return { ok: false, reason: 'invalid-request' };
      }
      const qId = validateStarterId(rawAnswer.questionId);
      if (!qId.ok || !Array.isArray(rawAnswer.selectedValues)) {
        return { ok: false, reason: 'invalid-request' };
      }
      if (!rawAnswer.selectedValues.every((v) => typeof v === 'string')) {
        return { ok: false, reason: 'invalid-request' };
      }
      answers.push({
        ...(typeof rawAnswer.freeText === 'string'
          ? {
              freeText: stripControlChars(rawAnswer.freeText)
                .trim()
                .slice(0, 1000),
            }
          : {}),
        questionId: qId.id,
        selectedValues: rawAnswer.selectedValues.map((v) =>
          stripControlChars(v).trim()
        ),
      });
    }
    return {
      ok: true,
      request: {
        answers,
        kind: 'questionnaire-answer',
        toolCallId: toolCallCheck.id,
      },
    };
  }

  return { ok: false, reason: 'invalid-request' };
}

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

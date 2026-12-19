import {
  type AgentStarterAccessMode,
  type AgentStarterModelSpec,
  type AgentStarterThread,
  type AgentStarterWorkspaceAction,
  type AgentStarterWorkspaceState,
  canonicalizeStarterJson,
  computeSyncFnvHex,
  FORBIDDEN_CLIENT_IDENTITY_KEYS,
  isAgentStarterAccessMode,
  isPlainRecord,
  type MitChatbotTemplateUpgradeStep,
  resolveAgentStarterModel,
  sanitizeStarterThreadTitle,
  type SnapshotOwnedArtifactRecord,
  type StarterArtifactCheckpoint,
  type StarterAttachmentRef,
  type StarterPendingQuestionnaire,
  type StarterQuestionnaireAnswerItem,
  type StarterQuestionnaireSpec,
  type StarterQuestionnaireSubmission,
  type StarterTurnValidationOptions,
  type StarterTurnValidationResult,
  type StarterWorkspaceReduceResult,
  type StarterWorkspaceSeed,
  stripControlChars,
  validateQuestionnaireSpec,
  validateStarterId,
} from './starter-01';

const IMAGE_DATA_URL_RE =
  /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

const normalizeImageMediaType = (raw: string): string => {
  const lower = raw.toLowerCase();
  return lower === 'image/jpg' ? 'image/jpeg' : lower;
};

/** Validates submitted questionnaire answers against option rules and computes an answer digest. */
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

/** Formats validated questionnaire answers into the structured tool result returned to the model. */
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

/** Validates incoming chat turn or questionnaire submission requests against size and model ceilings. */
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
        let dataUrl: string | undefined;
        let verifiedImageMediaType: string | undefined;
        if (rawAtt.dataUrl !== undefined) {
          if (kind !== 'image' || typeof rawAtt.dataUrl !== 'string') {
            return { ok: false, reason: 'invalid-request' };
          }
          const trimmedDataUrl = rawAtt.dataUrl.trim();
          const match = IMAGE_DATA_URL_RE.exec(trimmedDataUrl);
          if (!match) {
            return { ok: false, reason: 'invalid-request' };
          }
          const base64 = match[2];
          const padding = base64.endsWith('==')
            ? 2
            : base64.endsWith('=')
              ? 1
              : 0;
          const decodedBytes = Math.floor((base64.length * 3) / 4) - padding;
          if (decodedBytes <= 0 || decodedBytes > maxAttachmentBytes) {
            return { ok: false, reason: 'attachment-limit-exceeded' };
          }
          verifiedImageMediaType = normalizeImageMediaType(match[1]);
          dataUrl = trimmedDataUrl;
        }
        attachments.push({
          ...(dataUrl ? { dataUrl } : {}),
          id: attId.id,
          kind,
          mediaType:
            verifiedImageMediaType ??
            stripControlChars(rawAtt.mediaType).trim().slice(0, 128),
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

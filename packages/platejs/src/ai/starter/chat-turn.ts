import { isPlainRecord } from '../../internal/engine-kit';
import type { StarterQuestionnaireAnswerItem } from './questionnaire';
import {
  FORBIDDEN_CLIENT_IDENTITY_KEYS,
  stripControlChars,
  validateStarterId,
} from './validation';
import {
  type StarterAttachmentRef,
  type AgentStarterAccessMode,
  type AgentStarterModelSpec,
  isAgentStarterAccessMode,
  resolveAgentStarterModel,
} from './workspace';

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

interface StarterTurnValidationOptions {
  readonly allowedModels: readonly AgentStarterModelSpec[];
  readonly defaultModelId?: string;
  readonly maxAttachments?: number;
  readonly maxAttachmentBytes?: number;
  readonly maxTextChars?: number;
}

type StarterTurnValidationResult =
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

const IMAGE_DATA_URL_RE =
  /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

const normalizeImageMediaType = (raw: string): string => {
  const lower = raw.toLowerCase();
  return lower === 'image/jpg' ? 'image/jpeg' : lower;
};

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

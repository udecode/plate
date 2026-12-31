import { isPlainRecord } from '../../internal/engine-kit';
import { isFiniteNumber } from '../shared';
import type { QuestionnaireAnswer } from './questionnaire';
import { isStarterId, stripControls } from './validation';
import {
  type AgentStarterAccessMode,
  type AgentStarterModelSpec,
  type StarterAttachmentRef,
  isAgentStarterAccessMode,
  resolveAgentStarterModel,
} from './workspace';

/** What a client may ask of a chat turn, after validation. */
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
      readonly answers: readonly QuestionnaireAnswer[];
      readonly kind: 'questionnaire-answer';
      readonly toolCallId: string;
    };

type Refusal =
  | 'attachment-limit-exceeded'
  | 'client-identity-forbidden'
  | 'invalid-access'
  | 'invalid-id'
  | 'invalid-model'
  | 'invalid-request'
  | 'model-not-allowed'
  | 'text-too-long';

interface TurnOptions {
  readonly allowedModels: readonly AgentStarterModelSpec[];
  readonly defaultModelId?: string;
  readonly maxAttachmentBytes?: number;
  readonly maxAttachments?: number;
  readonly maxTextChars?: number;
}

type TurnResult =
  | {
      readonly model?: AgentStarterModelSpec;
      readonly ok: true;
      readonly request: StarterChatTurnRequest;
    }
  | { readonly ok: false; readonly reason: Refusal };

/** Who a caller is comes from the session, so a request that states it is refused. */
const IDENTITY_KEYS = [
  'actorId',
  'isAdmin',
  'isAgent',
  'ownerPrincipal',
  'principal',
  'role',
  'roles',
  'tenantId',
  'userId',
];

const refuse = (reason: Refusal) => ({ ok: false, reason }) as const;

/** Reads the type and size that the data of an image really has. */
function readImage(
  dataUrl: string
): { readonly bytes: number; readonly mediaType: string } | null {
  const [, type, base64] =
    /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(
      dataUrl
    ) ?? [];

  if (!type) return null;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;

  return {
    bytes: Math.floor((base64.length * 3) / 4) - padding,
    mediaType: type.toLowerCase().replace(/jpg$/, 'jpeg'),
  };
}

function readAttachment(
  raw: unknown,
  maxBytes: number
): StarterAttachmentRef | Refusal {
  if (!isPlainRecord(raw)) return 'invalid-request';
  const { id, kind, sizeBytes } = raw;

  if (!isStarterId(id)) return 'invalid-id';
  if (
    (kind !== 'file' && kind !== 'image' && kind !== 'paste') ||
    typeof raw.name !== 'string' ||
    typeof raw.mediaType !== 'string' ||
    !isFiniteNumber(sizeBytes) ||
    sizeBytes < 0 ||
    sizeBytes > maxBytes
  ) {
    return 'attachment-limit-exceeded';
  }
  const attachment: StarterAttachmentRef = {
    id,
    kind,
    mediaType: stripControls(raw.mediaType).trim().slice(0, 128),
    name: stripControls(raw.name).trim().slice(0, 200),
    sizeBytes: Math.floor(sizeBytes),
    ...(typeof raw.textPreview === 'string'
      ? { textPreview: stripControls(raw.textPreview).slice(0, 4096) }
      : {}),
  };

  if (raw.dataUrl === undefined) return attachment;
  if (kind !== 'image' || typeof raw.dataUrl !== 'string') {
    return 'invalid-request';
  }
  const dataUrl = raw.dataUrl.trim();
  const image = readImage(dataUrl);

  if (!image) return 'invalid-request';

  return image.bytes <= 0 || image.bytes > maxBytes
    ? 'attachment-limit-exceeded'
    : { ...attachment, dataUrl, mediaType: image.mediaType };
}

/** Reads a list of short references, or null where one is not usable. */
function readRefs(raw: unknown = []): string[] | null {
  if (!Array.isArray(raw) || raw.length > 32) return null;
  const refs = raw.map((item) =>
    typeof item === 'string' ? stripControls(item).trim() : ''
  );

  return refs.every((ref) => ref && ref.length <= 160) ? refs : null;
}

function readUserMessage(
  input: Record<string, unknown>,
  {
    allowedModels,
    defaultModelId,
    maxAttachmentBytes = 512 * 1024,
    maxAttachments = 8,
    maxTextChars = 32_768,
  }: TurnOptions
): TurnResult {
  const { messageId, requestedAccess } = input;
  const text =
    typeof input.text === 'string' ? stripControls(input.text).trim() : '';

  if (!text) return refuse('invalid-request');
  if (text.length > maxTextChars) return refuse('text-too-long');
  if (messageId !== undefined && !isStarterId(messageId)) {
    return refuse('invalid-id');
  }
  if (
    requestedAccess !== undefined &&
    !isAgentStarterAccessMode(requestedAccess)
  ) {
    return refuse('invalid-access');
  }
  const wanted =
    input.modelId === undefined
      ? defaultModelId || allowedModels[0]?.id
      : input.modelId;
  const resolved =
    wanted === undefined
      ? refuse('model-not-allowed')
      : resolveAgentStarterModel(wanted, allowedModels);

  if (!resolved.ok) return resolved;
  const { model } = resolved;
  const attachments: StarterAttachmentRef[] = [];
  const { attachments: rawAttachments = [] } = input;

  if (!Array.isArray(rawAttachments)) return refuse('invalid-request');
  if (rawAttachments.length > maxAttachments) {
    return refuse('attachment-limit-exceeded');
  }
  for (const raw of rawAttachments) {
    const attachment = readAttachment(raw, maxAttachmentBytes);

    if (typeof attachment === 'string') return refuse(attachment);
    attachments.push(attachment);
  }
  const skillIds = readRefs(input.skillIds);
  const refIds = readRefs(input.refIds);

  if (!skillIds || !refIds) return refuse('invalid-request');

  return {
    model,
    ok: true,
    request: {
      ...(attachments.length ? { attachments } : {}),
      kind: 'user-message',
      ...(messageId ? { messageId } : {}),
      modelId: model.id,
      ...(refIds.length ? { refIds } : {}),
      ...(requestedAccess ? { requestedAccess } : {}),
      ...(skillIds.length ? { skillIds } : {}),
      text,
    },
  };
}

function readRetry(
  { modelId, turnId }: Record<string, unknown>,
  { allowedModels }: TurnOptions
): TurnResult {
  if (!isStarterId(turnId)) return refuse('invalid-id');
  if (modelId === undefined) {
    return { ok: true, request: { kind: 'retry-turn', turnId } };
  }
  const resolved = resolveAgentStarterModel(modelId, allowedModels);

  return resolved.ok
    ? {
        model: resolved.model,
        ok: true,
        request: { kind: 'retry-turn', modelId: resolved.model.id, turnId },
      }
    : resolved;
}

function readAnswers({
  answers: rawAnswers,
  toolCallId,
}: Record<string, unknown>): TurnResult {
  if (!isStarterId(toolCallId)) return refuse('invalid-id');
  if (!Array.isArray(rawAnswers)) return refuse('invalid-request');
  const answers: QuestionnaireAnswer[] = [];

  for (const raw of rawAnswers) {
    if (
      !isPlainRecord(raw) ||
      !isStarterId(raw.questionId) ||
      !Array.isArray(raw.selectedValues) ||
      !raw.selectedValues.every((value) => typeof value === 'string')
    ) {
      return refuse('invalid-request');
    }
    answers.push({
      ...(typeof raw.freeText === 'string'
        ? { freeText: stripControls(raw.freeText).trim().slice(0, 1000) }
        : {}),
      questionId: raw.questionId,
      selectedValues: raw.selectedValues.map((value) =>
        stripControls(value).trim()
      ),
    });
  }

  return {
    ok: true,
    request: { answers, kind: 'questionnaire-answer', toolCallId },
  };
}

/** Checks a chat request of a client before the server acts on it. */
export function validateStarterChatTurnRequest(
  input: unknown,
  options: TurnOptions
): TurnResult {
  if (!isPlainRecord(input)) return refuse('invalid-request');
  if (IDENTITY_KEYS.some((key) => Object.hasOwn(input, key))) {
    return refuse('client-identity-forbidden');
  }
  if (input.kind === 'user-message') return readUserMessage(input, options);
  if (input.kind === 'retry-turn') return readRetry(input, options);

  return input.kind === 'questionnaire-answer'
    ? readAnswers(input)
    : refuse('invalid-request');
}

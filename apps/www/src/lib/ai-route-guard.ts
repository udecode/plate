import { NextRequest, NextResponse } from 'next/server';

export { getClientIpHash, normalizeClientIp } from './ai-route-guard-ip';
export {
  consumeByokAiQuota,
  consumePenGptOriginQuota,
  consumePrepaidAiQuota,
  resetAiRouteGuardCachesForTesting,
} from './ai-route-guard-quota';

export const AI_COMMAND_MAX_BODY_BYTES = 128 * 1024;
export const AI_COMMAND_BYOK_MAX_BODY_BYTES = 512 * 1024;
export const AI_COPILOT_MAX_BODY_BYTES = 16 * 1024;
export const AI_MAX_MESSAGES = 50;
export const AI_MAX_PARTS_PER_MESSAGE = 20;
export const PREPAID_AI_MODEL = 'google/gemini-2.5-flash';

const AI_MAX_INLINE_PNG_URL_LENGTH = 32 * 1024;
const INLINE_PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const GATEWAY_MODEL_ID_REGEX = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/;
const MAX_MODEL_ID_LENGTH = 80;

// Request headers that bypass Vercel Edge Cache or fragment Next.js Vary keys.
export const FORBIDDEN_CACHE_BYPASS_HEADERS = [
  'authorization',
  'rsc',
  'next-router-state-tree',
  'next-router-prefetch',
  'next-router-segment-prefetch',
  'next-url',
  'x-vercel-protection-bypass',
  'range',
] as const;

export function isAiDisabled() {
  return process.env.AI_DISABLED === '1';
}

export function isValidGatewayModelId(model: string) {
  return (
    model.length > 0 &&
    model.length <= MAX_MODEL_ID_LENGTH &&
    GATEWAY_MODEL_ID_REGEX.test(model)
  );
}

export function createJsonPostRequest(request: NextRequest, body: object) {
  return new NextRequest(request.url, {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal: request.signal,
  });
}

export function payloadTooLargeResponse() {
  return NextResponse.json(
    { error: 'Request payload too large.' },
    { status: 413 }
  );
}

export async function readBoundedJsonBody<T extends Record<string, unknown>>(
  request: NextRequest,
  maxBytes: number
): Promise<
  | { body: T; byteLength: number; ok: true }
  | { ok: false; response: NextResponse }
> {
  const contentLengthHeader = request.headers.get('content-length');

  if (contentLengthHeader) {
    const contentLength = Number.parseInt(contentLengthHeader, 10);

    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, response: payloadTooLargeResponse() };
    }
  }

  let rawBytes: Uint8Array;

  try {
    if (request.body) {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();

        if (done) break;
        if (!value) continue;

        totalBytes += value.byteLength;

        if (totalBytes > maxBytes) {
          void reader.cancel().catch(() => {});

          return { ok: false, response: payloadTooLargeResponse() };
        }

        chunks.push(value);
      }

      rawBytes = new Uint8Array(totalBytes);
      let offset = 0;

      for (const chunk of chunks) {
        rawBytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      const buffer = await request.arrayBuffer();

      if (buffer.byteLength > maxBytes) {
        return { ok: false, response: payloadTooLargeResponse() };
      }

      rawBytes = new Uint8Array(buffer);
    }
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Failed to read request body.' },
        { status: 400 }
      ),
    };
  }

  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBytes));

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'Invalid request body.' },
          { status: 400 }
        ),
      };
    }

    return { body: parsed as T, byteLength: rawBytes.byteLength, ok: true };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      ),
    };
  }
}

function isAllowedPrepaidPart(part: unknown): part is Record<string, unknown> {
  if (typeof part !== 'object' || part === null || Array.isArray(part)) {
    return false;
  }

  const record = part as Record<string, unknown>;
  const { type } = record;

  if (typeof type !== 'string') return false;

  if (
    type === 'text' ||
    type === 'reasoning' ||
    type === 'step-start' ||
    type === 'dynamic-tool' ||
    type.startsWith('tool-')
  ) {
    return true;
  }

  if (type === 'file') {
    return (
      record.mediaType === 'image/png' &&
      typeof record.url === 'string' &&
      record.url.startsWith(INLINE_PNG_DATA_URL_PREFIX) &&
      record.url.length <= AI_MAX_INLINE_PNG_URL_LENGTH
    );
  }

  return false;
}

function stripPrepaidPartMetadata(
  part: Record<string, unknown>
): Record<string, unknown> {
  if (!('providerMetadata' in part) && !('callProviderMetadata' in part)) {
    return part;
  }

  const {
    callProviderMetadata: _callProviderMetadata,
    providerMetadata: _providerMetadata,
    ...rest
  } = part;

  return rest;
}

export function sanitizePrepaidMessages(messages: unknown): unknown {
  if (!Array.isArray(messages)) return messages;

  return messages.map((message) => {
    if (
      typeof message !== 'object' ||
      message === null ||
      Array.isArray(message)
    ) {
      return message;
    }

    const record = message as Record<string, unknown>;

    if (!Array.isArray(record.parts)) return message;

    const parts = record.parts
      .filter(isAllowedPrepaidPart)
      .slice(0, AI_MAX_PARTS_PER_MESSAGE)
      .map(stripPrepaidPartMetadata);

    return { ...record, parts };
  });
}

import { createHash } from 'node:crypto';

import { NextRequest, NextResponse } from 'next/server';

export const AI_COMMAND_MAX_BODY_BYTES = 64 * 1024;
export const AI_COPILOT_MAX_BODY_BYTES = 16 * 1024;
export const AI_MAX_MESSAGES = 50;
export const PREPAID_AI_MODEL = 'google/gemini-2.5-flash';

const GATEWAY_MODEL_ID_REGEX = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/;
const MAX_MODEL_ID_LENGTH = 80;
const PER_IP_HOURLY_LIMIT = 5;
const PER_IP_DAILY_LIMIT = 10;
const DEFAULT_GLOBAL_DAILY_LIMIT = 2000;
const HOURLY_TTL_SECONDS = 3700;
const DAILY_TTL_SECONDS = 86_500;
const UPSTASH_TIMEOUT_MS = 1500;

// Atomic check-then-increment so one rate-limited IP never burns the global daily budget.
const RATE_LIMIT_LUA_SCRIPT = [
  "local h = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'if h >= tonumber(ARGV[1]) then return 0 end',
  "local d = tonumber(redis.call('GET', KEYS[2]) or '0')",
  'if d >= tonumber(ARGV[2]) then return 0 end',
  "local g = tonumber(redis.call('GET', KEYS[3]) or '0')",
  'if g >= tonumber(ARGV[3]) then return 0 end',
  "local nh = redis.call('INCR', KEYS[1])",
  "if nh == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4])) end",
  "local nd = redis.call('INCR', KEYS[2])",
  "if nd == 1 then redis.call('EXPIRE', KEYS[2], tonumber(ARGV[5])) end",
  "local ng = redis.call('INCR', KEYS[3])",
  "if ng == 1 then redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5])) end",
  'return 1',
].join('\n');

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

function payloadTooLargeResponse() {
  return NextResponse.json(
    { error: 'Request payload too large.' },
    { status: 413 }
  );
}

export async function readBoundedJsonBody<T extends Record<string, unknown>>(
  request: NextRequest,
  maxBytes: number
): Promise<{ body: T; ok: true } | { ok: false; response: NextResponse }> {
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

    return { body: parsed as T, ok: true };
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

function getGlobalDailyLimit() {
  const raw = process.env.PLATE_WWW_AI_GLOBAL_DAILY_LIMIT?.trim();

  if (!raw) return DEFAULT_GLOBAL_DAILY_LIMIT;

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_GLOBAL_DAILY_LIMIT;
}

function getClientIpHash(request: NextRequest) {
  const forwarded = request.headers.get('x-forwarded-for');
  const firstIp = forwarded?.split(',')[0]?.trim();
  const realIp = request.headers.get('x-real-ip')?.trim();
  const ip = firstIp || realIp || 'unknown';

  return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

export async function consumePrepaidAiQuota(request: NextRequest) {
  const restUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const restToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!restUrl || !restToken) return false;

  const globalDailyLimit = getGlobalDailyLimit();

  if (globalDailyLimit <= 0) return false;

  const now = Date.now();
  const hourBucket = Math.floor(now / 3_600_000);
  const dayBucket = Math.floor(now / 86_400_000);
  const ipHash = getClientIpHash(request);

  const hourKey = `plate:www:ai:ip:h:${ipHash}:${hourBucket}`;
  const dayKey = `plate:www:ai:ip:d:${ipHash}:${dayBucket}`;
  const globalKey = `plate:www:ai:global:d:${dayBucket}`;

  try {
    const response = await fetch(restUrl.replace(/\/$/, ''), {
      body: JSON.stringify([
        'EVAL',
        RATE_LIMIT_LUA_SCRIPT,
        '3',
        hourKey,
        dayKey,
        globalKey,
        String(PER_IP_HOURLY_LIMIT),
        String(PER_IP_DAILY_LIMIT),
        String(globalDailyLimit),
        String(HOURLY_TTL_SECONDS),
        String(DAILY_TTL_SECONDS),
      ]),
      headers: {
        Authorization: `Bearer ${restToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });

    if (!response.ok) return false;

    const payload = (await response.json()) as { result?: unknown };

    return payload.result === 1;
  } catch {
    return false;
  }
}

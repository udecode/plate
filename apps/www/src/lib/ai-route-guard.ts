import { createHash } from 'node:crypto';

import { NextRequest, NextResponse } from 'next/server';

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
const PER_IP_HOURLY_LIMIT = 15;
const PER_IP_DAILY_LIMIT = 30;
const DEFAULT_GLOBAL_DAILY_LIMIT = 5000;
const HOURLY_TTL_SECONDS = 3700;
const DAILY_TTL_SECONDS = 86_500;
const UPSTASH_TIMEOUT_MS = 1500;
const BLOCKED_IP_TTL_MS = 5 * 60 * 1000;
const MAX_BLOCKED_IP_CACHE_ENTRIES = 2000;
const BYOK_PER_IP_PER_MINUTE_LIMIT = 30;
const BYOK_WINDOW_MS = 60 * 1000;
const MAX_BYOK_CACHE_ENTRIES = 2000;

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

const PEN_GPT_PER_IP_HOURLY_LIMIT = 3;
const PEN_GPT_GLOBAL_DAILY_LIMIT = 100;
const PEN_GPT_ISOLATE_HOURLY_LIMIT = 20;
const MAX_PEN_GPT_ISOLATE_IP_ENTRIES = 500;

const PEN_GPT_QUOTA_LUA = [
  "local g = tonumber(redis.call('GET', KEYS[2]) or '0')",
  'if g >= tonumber(ARGV[2]) then return -1 end',
  "local h = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'if h >= tonumber(ARGV[1]) then return 0 end',
  "local nh = redis.call('INCR', KEYS[1])",
  "if nh == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3])) end",
  "local ng = redis.call('INCR', KEYS[2])",
  "if ng == 1 then redis.call('EXPIRE', KEYS[2], tonumber(ARGV[4])) end",
  'return 1',
].join('\n');

let penGptGlobalExhaustedDayBucket: number | null = null;
const penGptBlockedIpCache = new Map<string, number>();
const penGptIsolateIpCounts = new Map<
  string,
  { bucket: number; count: number }
>();
let penGptIsolateGlobalCount = { bucket: -1, count: 0 };

let globalExhaustedDayBucket: number | null = null;
const blockedIpCache = new Map<string, number>();
const byokRateLimitCache = new Map<
  string,
  { count: number; resetAt: number }
>();

// Atomic check-then-increment so one rate-limited IP never burns the global daily budget.
// Returns -1 when global daily quota is exhausted, 0 when per-IP quota is exhausted, 1 when allowed.
const RATE_LIMIT_LUA_SCRIPT = [
  "local g = tonumber(redis.call('GET', KEYS[3]) or '0')",
  'if g >= tonumber(ARGV[3]) then return -1 end',
  "local h = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'if h >= tonumber(ARGV[1]) then return 0 end',
  "local d = tonumber(redis.call('GET', KEYS[2]) or '0')",
  'if d >= tonumber(ARGV[2]) then return 0 end',
  "local nh = redis.call('INCR', KEYS[1])",
  "if nh == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[4])) end",
  "local nd = redis.call('INCR', KEYS[2])",
  "if nd == 1 then redis.call('EXPIRE', KEYS[2], tonumber(ARGV[5])) end",
  "local ng = redis.call('INCR', KEYS[3])",
  "if ng == 1 then redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5])) end",
  'return 1',
].join('\n');

export function resetAiRouteGuardCachesForTesting() {
  globalExhaustedDayBucket = null;
  blockedIpCache.clear();
  byokRateLimitCache.clear();
  penGptGlobalExhaustedDayBucket = null;
  penGptBlockedIpCache.clear();
  penGptIsolateIpCounts.clear();
  penGptIsolateGlobalCount = { bucket: -1, count: 0 };
}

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

function getGlobalDailyLimit() {
  const raw = process.env.PLATE_WWW_AI_GLOBAL_DAILY_LIMIT?.trim();

  if (!raw) return DEFAULT_GLOBAL_DAILY_LIMIT;

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_GLOBAL_DAILY_LIMIT;
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');

  if (parts.length !== 4) return null;

  const octets: number[] = [];

  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;

    const value = Number.parseInt(part, 10);

    if (value < 0 || value > 255) return null;

    octets.push(value);
  }

  return octets;
}

function expandIpv6Hextets(raw: string): number[] | null {
  const doubleColonParts = raw.split('::');

  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return [];

    const items = segment.split(':');
    const result: number[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];

      if (item.includes('.')) {
        if (index !== items.length - 1) return null;

        const octets = parseIpv4Octets(item);

        if (!octets) return null;

        result.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
        continue;
      }

      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;

      result.push(Number.parseInt(item, 16));
    }

    return result;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0]);

    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(doubleColonParts[0]);
  const right = parseSegmentList(doubleColonParts[1]);

  if (!left || !right) return null;

  const missing = 8 - left.length - right.length;

  if (missing < 1) return null;

  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

export function normalizeClientIp(rawIp: string): string {
  let ip = rawIp.trim();

  if (!ip) return 'unknown';

  if (ip.startsWith('[')) {
    const closingBracket = ip.indexOf(']');

    if (closingBracket > 1) {
      ip = ip.slice(1, closingBracket);
    }
  }

  const zoneIndex = ip.indexOf('%');

  if (zoneIndex !== -1) {
    ip = ip.slice(0, zoneIndex);
  }

  const ipv4PortMatch = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip);

  if (ipv4PortMatch) {
    return ipv4PortMatch[1];
  }

  if (!ip.includes(':')) {
    return ip;
  }

  const lowered = ip.toLowerCase();
  const hextets = expandIpv6Hextets(lowered);

  if (!hextets) {
    return lowered;
  }

  // Unwrap IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) to canonical IPv4.
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xff_ff
  ) {
    const hi = hextets[6];
    const lo = hextets[7];

    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }

  // Mask IPv6 addresses to /64 so one /64 allocation cannot rotate host bits to bypass limits.
  const prefix = hextets
    .slice(0, 4)
    .map((group) => group.toString(16).padStart(4, '0'))
    .join(':');

  return `${prefix}::/64`;
}

function getClientIp(request: Pick<Request, 'headers'>): string {
  const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
  const vercelIp = vercelForwarded?.split(',')[0]?.trim();

  if (vercelIp) return normalizeClientIp(vercelIp);

  const realIp = request.headers.get('x-real-ip')?.trim();

  if (realIp) return normalizeClientIp(realIp);

  const forwarded = request.headers.get('x-forwarded-for');

  if (forwarded) {
    const entries = forwarded
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    const rightmostIp = entries.at(-1);

    if (rightmostIp) return normalizeClientIp(rightmostIp);
  }

  return 'unknown';
}

export function getClientIpHash(request: Pick<Request, 'headers'>) {
  return createHash('sha256')
    .update(getClientIp(request))
    .digest('hex')
    .slice(0, 16);
}

function isIpBlocked(ipHash: string, now: number): boolean {
  const expiresAt = blockedIpCache.get(ipHash);

  if (expiresAt === undefined) return false;

  if (now >= expiresAt) {
    blockedIpCache.delete(ipHash);

    return false;
  }

  // Refresh LRU recency.
  blockedIpCache.delete(ipHash);
  blockedIpCache.set(ipHash, expiresAt);

  return true;
}

function markIpBlocked(ipHash: string, now: number) {
  blockedIpCache.delete(ipHash);

  if (blockedIpCache.size >= MAX_BLOCKED_IP_CACHE_ENTRIES) {
    const oldestKey = blockedIpCache.keys().next().value;

    if (oldestKey !== undefined) {
      blockedIpCache.delete(oldestKey);
    }
  }

  blockedIpCache.set(ipHash, now + BLOCKED_IP_TTL_MS);
}

export function consumeByokAiQuota(request: NextRequest): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  const ipHash = getClientIpHash(request);
  const existing = byokRateLimitCache.get(ipHash);

  if (existing && now < existing.resetAt) {
    byokRateLimitCache.delete(ipHash);
    byokRateLimitCache.set(ipHash, existing);

    if (existing.count >= BYOK_PER_IP_PER_MINUTE_LIMIT) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((existing.resetAt - now) / 1000)
        ),
      };
    }

    existing.count += 1;

    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing) {
    byokRateLimitCache.delete(ipHash);
  }

  if (byokRateLimitCache.size >= MAX_BYOK_CACHE_ENTRIES) {
    const oldestKey = byokRateLimitCache.keys().next().value;

    if (oldestKey !== undefined) {
      byokRateLimitCache.delete(oldestKey);
    }
  }

  byokRateLimitCache.set(ipHash, {
    count: 1,
    resetAt: now + BYOK_WINDOW_MS,
  });

  return { allowed: true, retryAfterSeconds: 0 };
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

export async function consumePrepaidAiQuota(request: NextRequest) {
  const restUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const restToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!restUrl || !restToken) return false;

  const globalDailyLimit = getGlobalDailyLimit();

  if (globalDailyLimit <= 0) return false;

  const now = Date.now();
  const hourBucket = Math.floor(now / 3_600_000);
  const dayBucket = Math.floor(now / 86_400_000);

  if (globalExhaustedDayBucket === dayBucket) return false;

  const ipHash = getClientIpHash(request);

  if (isIpBlocked(ipHash, now)) return false;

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

    if (payload.result === -1) {
      globalExhaustedDayBucket = dayBucket;

      return false;
    }

    if (payload.result === 0) {
      markIpBlocked(ipHash, now);

      return false;
    }

    return payload.result === 1;
  } catch {
    return false;
  }
}

function consumePenGptIsolateQuota(
  ipHash: string,
  hourBucket: number
): 'allowed' | 'global' | 'ip' {
  if (penGptIsolateGlobalCount.bucket !== hourBucket) {
    penGptIsolateGlobalCount = { bucket: hourBucket, count: 0 };
    penGptIsolateIpCounts.clear();
  }
  if (penGptIsolateGlobalCount.count >= PEN_GPT_ISOLATE_HOURLY_LIMIT) {
    return 'global';
  }
  const existing = penGptIsolateIpCounts.get(ipHash);
  const currentCount = existing?.bucket === hourBucket ? existing.count : 0;
  if (currentCount >= PEN_GPT_PER_IP_HOURLY_LIMIT) {
    return 'ip';
  }
  if (
    !penGptIsolateIpCounts.has(ipHash) &&
    penGptIsolateIpCounts.size >= MAX_PEN_GPT_ISOLATE_IP_ENTRIES
  ) {
    const oldest = penGptIsolateIpCounts.keys().next().value;
    if (oldest !== undefined) penGptIsolateIpCounts.delete(oldest);
  }
  penGptIsolateIpCounts.set(ipHash, {
    bucket: hourBucket,
    count: currentCount + 1,
  });
  penGptIsolateGlobalCount = {
    bucket: hourBucket,
    count: penGptIsolateGlobalCount.count + 1,
  };
  return 'allowed';
}

export async function consumePenGptOriginQuota(
  request?: Pick<Request, 'headers'>
): Promise<'allowed' | 'global' | 'ip'> {
  const now = Date.now();
  const hourBucket = Math.floor(now / 3_600_000);
  const dayBucket = Math.floor(now / 86_400_000);
  const ipHash = request ? getClientIpHash(request) : 'local';

  const restUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const restToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!restUrl || !restToken) {
    return consumePenGptIsolateQuota(ipHash, hourBucket);
  }

  if (penGptGlobalExhaustedDayBucket === dayBucket) return 'global';
  if (penGptBlockedIpCache.get(ipHash) === hourBucket) return 'ip';

  const ipKey = `plate:www:pengpt:ip:h:${ipHash}:${hourBucket}`;
  const globalKey = `plate:www:pengpt:global:d:${dayBucket}`;

  try {
    const response = await fetch(restUrl.replace(/\/$/, ''), {
      body: JSON.stringify([
        'EVAL',
        PEN_GPT_QUOTA_LUA,
        '2',
        ipKey,
        globalKey,
        String(PEN_GPT_PER_IP_HOURLY_LIMIT),
        String(PEN_GPT_GLOBAL_DAILY_LIMIT),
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

    if (!response.ok) return 'global';

    const payload = (await response.json()) as { result?: unknown };
    if (payload.result === -1) {
      penGptGlobalExhaustedDayBucket = dayBucket;
      return 'global';
    }
    if (payload.result === 0) {
      penGptBlockedIpCache.delete(ipHash);
      if (penGptBlockedIpCache.size >= MAX_PEN_GPT_ISOLATE_IP_ENTRIES) {
        const oldest = penGptBlockedIpCache.keys().next().value;
        if (oldest !== undefined) penGptBlockedIpCache.delete(oldest);
      }
      penGptBlockedIpCache.set(ipHash, hourBucket);
      return 'ip';
    }
    return payload.result === 1 ? 'allowed' : 'global';
  } catch {
    return 'global';
  }
}

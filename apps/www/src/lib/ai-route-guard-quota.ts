import type { NextRequest } from 'next/server';

import { getClientIpHash } from './ai-route-guard-ip';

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

export function resetAiRouteGuardCachesForTesting() {
  globalExhaustedDayBucket = null;
  blockedIpCache.clear();
  byokRateLimitCache.clear();
  penGptGlobalExhaustedDayBucket = null;
  penGptBlockedIpCache.clear();
  penGptIsolateIpCounts.clear();
  penGptIsolateGlobalCount = { bucket: -1, count: 0 };
}

function getGlobalDailyLimit() {
  const raw = process.env.PLATE_WWW_AI_GLOBAL_DAILY_LIMIT?.trim();

  if (!raw) return DEFAULT_GLOBAL_DAILY_LIMIT;

  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_GLOBAL_DAILY_LIMIT;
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

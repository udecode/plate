import { setTimeout } from 'node:timers/promises';

import {
  createPlateCreateConfig,
  getPlateCreateOptions,
  getPlateCreatePreset,
  PLATE_DEFAULT_CREATE_CONFIG,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import {
  fetchPlateCreateTheme,
  ShadcnAnswerError,
} from '@/lib/plate-create-theme';
import { PLATE_REGISTRY_BASES } from '@/lib/plate-registry-styles';

// ui.shadcn.com/init enforces a 200 req/min Vercel WAF window without Retry-After,
// so space requests under that budget and pause all workers on 429.
const CONCURRENCY = 4;
const RETRIES = 2;
const INITIAL_REQUEST_INTERVAL_MS = 350;
const MAX_REQUEST_INTERVAL_MS = 1000;
const REQUEST_INTERVAL_STEP_MS = 100;
const INITIAL_RATE_LIMIT_BACKOFF_MS = 15_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 60_000;
const MAX_RETRY_AFTER_MS = 120_000;
const MAX_CONSECUTIVE_RATE_LIMIT_WAVES = 4;
const MAX_TOTAL_RATE_LIMIT_WAVES = 8;

type Case = { base: PlateCreateConfig['base']; label: string; preset: string };
type Outcome = 'passed' | 'rejected' | 'unreachable';

const isRateLimited = (error: unknown): error is ShadcnAnswerError =>
  error instanceof ShadcnAnswerError && error.status === 429;

const isUnreachable = (error: unknown) =>
  error instanceof ShadcnAnswerError
    ? error.status >= 500 || error.status === 429
    : error instanceof TypeError;

let blockedUntil = 0;
let consecutiveRateLimitWaves = 0;
let cooldownEpoch = 0;
let nextSlotAt = 0;
let rateLimitExhausted = false;
let requestIntervalMs = INITIAL_REQUEST_INTERVAL_MS;
let slotQueue = Promise.resolve();
let totalRateLimitWaves = 0;

const acquireSlot = async (): Promise<number | null> => {
  const previous = slotQueue;
  let release!: () => void;
  slotQueue = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;

  try {
    for (;;) {
      if (rateLimitExhausted) return null;

      const delay = Math.max(nextSlotAt, blockedUntil) - Date.now();

      if (delay <= 0) break;

      await setTimeout(delay);
    }

    nextSlotAt = Date.now() + requestIntervalMs;

    return cooldownEpoch;
  } finally {
    release();
  }
};

const noteRateLimit = (epoch: number, retryAfterMs?: number): boolean => {
  if (rateLimitExhausted) return false;
  if (epoch < cooldownEpoch) return true;

  if (
    consecutiveRateLimitWaves >= MAX_CONSECUTIVE_RATE_LIMIT_WAVES ||
    totalRateLimitWaves >= MAX_TOTAL_RATE_LIMIT_WAVES
  ) {
    rateLimitExhausted = true;

    return false;
  }

  cooldownEpoch += 1;
  consecutiveRateLimitWaves += 1;
  totalRateLimitWaves += 1;

  const backoffMs = Math.min(
    INITIAL_RATE_LIMIT_BACKOFF_MS * 2 ** (consecutiveRateLimitWaves - 1),
    MAX_RATE_LIMIT_BACKOFF_MS
  );
  const waitMs = Math.min(
    Math.max(retryAfterMs ?? backoffMs, 1000),
    MAX_RETRY_AFTER_MS
  );

  blockedUntil = Math.max(blockedUntil, Date.now() + waitMs);
  requestIntervalMs = Math.min(
    requestIntervalMs + REQUEST_INTERVAL_STEP_MS,
    MAX_REQUEST_INTERVAL_MS
  );

  console.warn(
    `shadcn rate-limited (429); pausing ${Math.ceil(waitMs / 1000)}s (wave ${consecutiveRateLimitWaves}/${MAX_CONSECUTIVE_RATE_LIMIT_WAVES}, interval ${requestIntervalMs}ms).`
  );

  return true;
};

const cases = new Map<string, Case>();

for (const base of PLATE_REGISTRY_BASES) {
  const options = getPlateCreateOptions({
    ...PLATE_DEFAULT_CREATE_CONFIG,
    base,
  });

  for (const [row, values] of Object.entries(options)) {
    for (const value of values) {
      const preset = getPlateCreatePreset(
        createPlateCreateConfig({ base, [row]: value })
      );
      const key = `${base} ${preset}`;

      if (!cases.has(key)) {
        cases.set(key, { base, label: `${base} ${row}=${value}`, preset });
      }
    }
  }
}

const check = async ({ base, label, preset }: Case): Promise<Outcome> => {
  for (let attempt = 0; ;) {
    const epoch = await acquireSlot();

    if (epoch === null) return 'unreachable';

    try {
      await fetchPlateCreateTheme(base, preset);

      if (epoch === cooldownEpoch) {
        consecutiveRateLimitWaves = 0;
      }

      return 'passed';
    } catch (error) {
      if (isRateLimited(error) && noteRateLimit(epoch, error.retryAfterMs)) {
        continue;
      }

      if (isUnreachable(error) && !isRateLimited(error) && attempt < RETRIES) {
        attempt += 1;
        await setTimeout(1000 * attempt);
        continue;
      }

      const message = error instanceof Error ? error.message : String(error);

      if (isUnreachable(error)) {
        console.error(
          `${label} (${preset}): shadcn did not answer: ${message}`
        );

        return 'unreachable';
      }

      console.error(`${label} (${preset}): shadcn rejected it: ${message}`);

      return 'rejected';
    }
  }
};

const pending = [...cases.values()];
const outcomes: Outcome[] = [];

await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      if (rateLimitExhausted) {
        outcomes.push('unreachable');
        continue;
      }

      outcomes.push(await check(next));
    }
  })
);

const count = (outcome: Outcome) =>
  outcomes.filter((result) => result === outcome).length;

if (count('rejected') > 0) {
  console.error(
    `shadcn rejected ${count('rejected')} of ${cases.size} /create presets; drop each rejected value from what plate-create-config.ts offers.`
  );
  process.exit(1);
}
if (count('unreachable') > 0) {
  console.error(
    rateLimitExhausted
      ? `shadcn rate-limited ${count('unreachable')} of ${cases.size} /create presets after ${totalRateLimitWaves} rate-limit pauses.`
      : `shadcn did not answer ${count('unreachable')} of ${cases.size} /create presets after ${RETRIES} retries.`
  );
  process.exit(2);
}

console.info(`shadcn served all ${cases.size} /create presets.`);

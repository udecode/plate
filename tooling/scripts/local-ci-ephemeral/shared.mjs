// Shared constants, load-based worker caps, and string/time helpers for ephemeral ops workers.
import { createHash } from 'node:crypto';

import { filled } from '../local-ci-settle-core.mjs';

export const FLAKE_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const FRICTION_WORKER_COOLDOWN_MS = 6 * 3_600_000;
export const HARDEN_WORKER_COOLDOWN_MS = 7 * 86_400_000;
export const RED_WORKER_AWAIT_RERUN_TIMEOUT_MS = 60 * 60_000;
export const PENDING_RED_GRACE_MS = 10 * 60_000;
export const MAX_RED_WORKER_ATTEMPTS = 2;
export const MAX_OPS_REPAIR_ATTEMPTS = 2;
export const MAX_EPHEMERAL_RED_WORKERS_PER_RUN = 2;
export const MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN = 1;
export const MAX_EPHEMERAL_HARDEN_WORKERS_PER_RUN = 1;
export const EPHEMERAL_LOAD_BUSY_RATIO = 1;
export const EPHEMERAL_LOAD_OVERLOADED_RATIO = 1.75;

export const EPHEMERAL_ACTIVE_STATUSES = new Set([
  'preparing',
  'queued',
  'running',
  'starting',
  'waiting',
]);
export const EPHEMERAL_TERMINAL_STATUSES = new Set([
  'cancelled',
  'completed',
  'failed',
  'idle',
  'interrupted',
  'rolled_back',
]);
export const STATUS_EMOJI_PREFIX_RE = /^(?:(?:⚪|🔴|🟠|🔥|⏳|📌)\uFE0F?\s*)+/u;

export const EPHEMERAL_SELF_SETTLE_FOOTER = (title) =>
  `When finished (after landing any fix via \`node .agents/pstack/land.mjs --check 'pnpm check --affected'\` or verifying no code edit is needed), call \`t3_thread_organize({ action: 'settle' })\` on yourself so this ephemeral worker closes cleanly. Send no team messages. Only if a genuine irreversible owner decision is required, rename yourself to \`🟠 ${title}\` via \`t3_thread_update\` and leave yourself unsettled.`;

export const resolveEphemeralWorkerCaps = ({
  cpuCount = 1,
  loadAvg1m = 0,
  maxFlakePerRun = MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN,
  maxHardenPerRun = MAX_EPHEMERAL_HARDEN_WORKERS_PER_RUN,
  maxRedPerRun = MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
} = {}) => {
  const baseRed = Math.max(0, maxRedPerRun);
  const baseFlake = Math.max(0, maxFlakePerRun);
  const baseHarden = Math.max(0, maxHardenPerRun);
  const cores = Math.max(1, Number.isFinite(cpuCount) ? cpuCount : 1);
  const load = Number.isFinite(loadAvg1m) && loadAvg1m > 0 ? loadAvg1m : 0;
  const ratio = load / cores;
  if (ratio >= EPHEMERAL_LOAD_OVERLOADED_RATIO) {
    return {
      flakeCap: 0,
      hardenCap: 0,
      load,
      ratio,
      redCap: 0,
      throttled: 'overloaded',
    };
  }
  if (ratio >= EPHEMERAL_LOAD_BUSY_RATIO) {
    return {
      flakeCap: 0,
      hardenCap: 0,
      load,
      ratio,
      redCap: Math.min(baseRed, 1),
      throttled: 'busy',
    };
  }
  return {
    flakeCap: baseFlake,
    hardenCap: baseHarden,
    load,
    ratio,
    redCap: baseRed,
    throttled: null,
  };
};

export const sanitizeToken = (value, maxLen = 40) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLen) || 'item';

export const sanitizeBranchPart = (value, maxLen = 28) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, maxLen) || 'ops';

export const shortHash = (input, len = 6) =>
  createHash('sha256').update(String(input)).digest('hex').slice(0, len);

export const shortSha = (value) =>
  filled(value) ? value.trim().slice(0, 10) : '';

export const isNonRoutineStep = (step) =>
  typeof step === 'string' &&
  (step.startsWith('deploy-') ||
    step.startsWith('sync-template-') ||
    step === 'cross-editor-perf-gate');

export const isCheckCliStep = (step) =>
  typeof step === 'string' &&
  Boolean(step) &&
  !step.startsWith('deploy-') &&
  !step.startsWith('sync-template-');

export const formatFailureLines = (failures, maxLines = 25) => {
  const list = (Array.isArray(failures) ? failures : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  if (list.length === 0) return 'none captured';
  const shown = list.slice(0, maxLines);
  const suffix =
    list.length > shown.length
      ? `\n- ... (+${list.length - shown.length} more)`
      : '';
  return `${shown.map((line) => `- ${line}`).join('\n')}${suffix}`;
};

export const earliestIso = (...values) => {
  let best = null;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const value of values) {
    if (!filled(value)) continue;
    const trimmed = value.trim();
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms) && ms < bestMs) {
      best = trimmed;
      bestMs = ms;
    } else if (!best) {
      best = trimmed;
    }
  }
  return best;
};

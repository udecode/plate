// Settle-check and wake CLI handlers for Local CI, plus public facade re-exports
// for the focused T3 RPC, thread query, green sweep, and ephemeral worker modules.
import { join } from 'node:path';

import { withDirLock } from './local-ci-locks.mjs';
import {
  evaluateSettleCheck,
  filled,
  sessionMatches,
} from './local-ci-settle-core.mjs';
import {
  appendLocalCiEvent,
  localCiFiles,
  readLocalCiEvents,
  readLocalCiState,
} from './local-ci-store.mjs';

export {
  buildEphemeralOpsWorkerPlan,
  countLiveRedFixerThreads,
  evaluateRedWorkerRetryState,
  FLAKE_WORKER_COOLDOWN_MS,
  FRICTION_WORKER_COOLDOWN_MS,
  MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  MAX_RED_WORKER_ATTEMPTS,
  PENDING_RED_GRACE_MS,
  RED_WORKER_AWAIT_RERUN_TIMEOUT_MS,
  RED_WORKER_EXHAUSTED_COOLDOWN_MS,
  RED_WORKER_RETRY_COOLDOWN_MS,
} from './local-ci-ephemeral-plan.mjs';
export {
  dispatchCiRunEphemeralWorkers,
  reconcileStrandedRedWorkers,
  runFrictionWithEphemeralWorker,
  spawnEphemeralOpsWorker,
} from './local-ci-ephemeral.mjs';
export { applyDirectGreenSettleSweep } from './local-ci-green-sweep.mjs';
export { evaluateSettleCheck, sessionMatches };
export { callLocalT3McpTools, isMcpCallResultOk } from './local-ci-t3-rpc.mjs';
export {
  listLocalT3ProjectThreads,
  probeLocalT3ProjectId,
} from './local-ci-t3-threads.mjs';

const readStdin = (input) => {
  try {
    return { value: JSON.parse(input()) };
  } catch (error) {
    return { error: `stdin is not JSON: ${error.message}` };
  }
};

const SETTLE_USAGE = `Usage: node tooling/scripts/local-ci.mjs settle-check [--stdin | --session <id>...] [--ref <ref>]`;

export const settleCheckCommand = (
  gitCommonDir,
  args,
  { commitFiles, input, isAncestor, listCommits }
) => {
  const refuse = (why) => {
    console.error(why ? `[local-ci] settle-check: ${why}` : SETTLE_USAGE);
    return 1;
  };
  let ref = 'origin/next';
  let useStdin = false;
  const sessions = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === '--stdin') {
      useStdin = true;
    } else if (arg === '--session') {
      const id = args[at + 1];
      if (!filled(id) || id.startsWith('--')) {
        return refuse('--session needs an id');
      }
      sessions.push(id.trim());
      at += 1;
    } else if (arg === '--ref') {
      const value = args[at + 1];
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--ref needs a ref');
      }
      ref = value.trim();
      at += 1;
    } else {
      return refuse();
    }
  }
  if (useStdin && sessions.length > 0) {
    return refuse('pass either --stdin or --session, not both');
  }
  let threads;
  if (sessions.length > 0) {
    threads = sessions.map((threadId) => ({
      settled: false,
      status: 'idle',
      threadId,
      title: '',
    }));
  } else {
    const { error, value } = readStdin(input);
    if (error) return refuse(error);
    if (
      !Array.isArray(value) ||
      !value.every(
        (item) => item && typeof item === 'object' && filled(item.threadId)
      )
    ) {
      return refuse(
        'stdin must be a JSON array of { threadId, title?, settled?, status? }'
      );
    }
    threads = value;
  }
  const state = readLocalCiState(gitCommonDir);
  const events = readLocalCiEvents(gitCommonDir);
  const commits = listCommits(state, ref);
  const result = evaluateSettleCheck({
    commitFiles,
    commits,
    events,
    isAncestor,
    state,
    threads,
  });
  console.info(JSON.stringify(result, null, 2));
  return 0;
};

const WAKE_USAGE = `Usage: node tooling/scripts/local-ci.mjs wake --kind <x-draft|quota-failover|claude-quota-failover|resume-failed|dispatch-hygiene> [--id <id>] [--from <inst> --to <inst>] [--hours <n>] [--force]`;
const WAKE_KINDS = new Set([
  'claude-quota-failover',
  'dispatch-hygiene',
  'quota-failover',
  'resume-failed',
  'x-draft',
]);
export const RESUME_FAILED_COOLDOWN_MS = 30 * 60_000;
export const MAX_RESUME_FAILED_PER_24H = 12;
export const QUOTA_FAILOVER_COOLDOWN_MS = 5 * 60_000;
export const DISPATCH_HYGIENE_COOLDOWN_MS = 2 * 60_000;
export const DISPATCH_HYGIENE_REPEAT_ID_MS = 15 * 60_000;
const WAKE_WINDOW_MS = 24 * 3_600_000;

export const shouldEmitWakeEvent = (events, candidate, now = Date.now()) => {
  const { from, id, kind, to } = candidate ?? {};
  const cutoff = now - WAKE_WINDOW_MS;
  const inWindow = (event) => {
    if (event.dry || event.offNext || event.kind !== kind) return false;
    if (event.at === undefined) return true;
    const atMs = Date.parse(event.at);
    return Number.isFinite(atMs) && atMs >= cutoff;
  };
  const recent = events.filter(inWindow);
  if (kind === 'dispatch-hygiene') {
    if (id) {
      const lastSameId = recent.findLast((event) => event.id === id);
      if (lastSameId) {
        const lastSameIdAt = Date.parse(lastSameId.at ?? '');
        if (
          !Number.isFinite(lastSameIdAt) ||
          now - lastSameIdAt < DISPATCH_HYGIENE_REPEAT_ID_MS
        ) {
          return { emit: false, reason: 'duplicate-id' };
        }
      }
    }
    const last = recent.at(-1);
    if (last) {
      const lastAt = Date.parse(last.at ?? '');
      if (
        Number.isFinite(lastAt) &&
        now - lastAt < DISPATCH_HYGIENE_COOLDOWN_MS
      ) {
        return { emit: false, reason: 'cooldown' };
      }
    }
    return { emit: true, reason: null };
  }
  if (id && recent.some((event) => event.id === id)) {
    return { emit: false, reason: 'duplicate-id' };
  }
  if (kind === 'resume-failed') {
    const last = recent.at(-1);
    if (last) {
      const lastAt = Date.parse(last.at ?? '');
      if (Number.isFinite(lastAt) && now - lastAt < RESUME_FAILED_COOLDOWN_MS) {
        return { emit: false, reason: 'cooldown' };
      }
    }
    if (recent.length >= MAX_RESUME_FAILED_PER_24H) {
      return { emit: false, reason: 'rate-limit' };
    }
  } else if (kind === 'quota-failover') {
    const lastSamePair = recent.findLast(
      (event) => event.from === from && event.to === to
    );
    if (lastSamePair) {
      const lastAt = Date.parse(lastSamePair.at ?? '');
      if (
        Number.isFinite(lastAt) &&
        now - lastAt < QUOTA_FAILOVER_COOLDOWN_MS
      ) {
        return { emit: false, reason: 'cooldown' };
      }
    }
  } else if (kind === 'claude-quota-failover') {
    const last = recent.at(-1);
    if (last) {
      const lastAt = Date.parse(last.at ?? '');
      if (
        Number.isFinite(lastAt) &&
        now - lastAt < QUOTA_FAILOVER_COOLDOWN_MS
      ) {
        return { emit: false, reason: 'cooldown' };
      }
    }
  }
  return { emit: true, reason: null };
};

export const emitWakeEvent = (
  gitCommonDir,
  payload,
  { force = false, now = Date.now() } = {}
) => {
  const { home } = localCiFiles(gitCommonDir);
  return withDirLock(join(home, 'events.lock'), () => {
    if (!force) {
      const decision = shouldEmitWakeEvent(
        readLocalCiEvents(gitCommonDir),
        payload,
        now
      );
      if (!decision.emit) {
        return { emitted: false, reason: decision.reason };
      }
    }
    appendLocalCiEvent(gitCommonDir, {
      at: new Date(now).toISOString(),
      ...payload,
    });
    return { emitted: true, reason: null };
  });
};

export const wakeCommand = (gitCommonDir, args, { now = Date.now() } = {}) => {
  const refuse = (why) => {
    console.error(why ? `[local-ci] wake: ${why}` : WAKE_USAGE);
    return 1;
  };
  let kind = '';
  let id = '';
  let from = '';
  let to = '';
  let hours = null;
  let force = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    const value = args[at + 1];
    if (arg === '--kind') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--kind needs a value');
      }
      kind = value.trim();
      at += 1;
    } else if (arg === '--id') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--id needs a value');
      }
      id = value.trim();
      at += 1;
    } else if (arg === '--from') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--from needs a value');
      }
      from = value.trim();
      at += 1;
    } else if (arg === '--to') {
      if (!filled(value) || value.startsWith('--')) {
        return refuse('--to needs a value');
      }
      to = value.trim();
      at += 1;
    } else if (arg === '--hours') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return refuse('--hours needs a positive integer');
      }
      hours = parsed;
      at += 1;
    } else if (arg === '--force') {
      force = true;
    } else {
      return refuse();
    }
  }
  if (!WAKE_KINDS.has(kind)) {
    return refuse(`kind must be one of: ${[...WAKE_KINDS].join(', ')}`);
  }
  if (kind === 'quota-failover' && (!from || !to)) {
    return refuse('quota-failover requires --from and --to');
  }
  const payload = {
    ...(id ? { id } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(hours !== null ? { hours } : {}),
    kind,
    wake: true,
  };
  const result = emitWakeEvent(gitCommonDir, payload, { force, now });
  if (!result.emitted) {
    console.info(
      `[local-ci] wake ${kind}${id ? ` ${id}` : ''} suppressed (${result.reason})`
    );
    return 0;
  }
  console.info(`[local-ci] wake ${kind}${id ? ` ${id}` : ''}`);
  return 0;
};

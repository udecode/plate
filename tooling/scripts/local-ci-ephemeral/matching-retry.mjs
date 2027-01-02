// Red worker retry policy evaluation, recovery ordering, and cooldown checks.
import { filled } from '../local-ci-settle-core.mjs';
import { isRedStepStale } from './episodes.mjs';
import {
  isNonRoutineStep,
  MAX_RED_WORKER_ATTEMPTS,
  RED_WORKER_AWAIT_RERUN_TIMEOUT_MS,
  shortSha,
} from './shared.mjs';

const matchesEpisodeWorkerEvent = (event, plan) => {
  if (event.fingerprint === plan.fingerprint) return true;
  if (plan.episodeKind === 'culprit') {
    const culpritShort = shortSha(plan.culprit) || String(plan.episodeId ?? '');
    if (
      culpritShort &&
      filled(event.culprit) &&
      shortSha(event.culprit) === culpritShort
    ) {
      return true;
    }
    if (
      culpritShort &&
      typeof event.fingerprint === 'string' &&
      (event.fingerprint === `red-episode:tip:${culpritShort}` ||
        event.fingerprint.startsWith(`red-episode:tip:${culpritShort}+`))
    ) {
      return true;
    }
  }
  if (
    plan.episodeKind === 'step-tip' &&
    filled(plan.step) &&
    event.step === plan.step
  ) {
    return true;
  }
  return false;
};

export const evaluateRedWorkerRetryState = (
  events,
  plan,
  now = Date.now(),
  {
    currentPrivateTip = null,
    currentTip = null,
    deadUnsettledThread = false,
    isAncestor = () => false,
  } = {}
) => {
  if (!plan || plan.kind !== 'red') {
    return { allow: true, attempt: 0, episodeAttempts: 0, reason: null };
  }
  const list = Array.isArray(events) ? events : [];
  const planSteps =
    Array.isArray(plan.steps) && plan.steps.length > 0
      ? plan.steps
      : filled(plan.step)
        ? [
            {
              culprit: plan.culprit ?? null,
              privateTip: plan.privateTip ?? null,
              step: plan.step.trim(),
              tip: plan.tip ?? null,
            },
          ]
        : [];
  const activeSteps = planSteps.filter(
    (entry) => !isRedStepStale(list, entry, { isAncestor })
  );
  if (planSteps.length > 0 && activeSteps.length === 0) {
    return {
      allow: false,
      attempt: 0,
      episodeAttempts: 0,
      reason: 'already-passed',
    };
  }

  const activeStepNames = new Set(activeSteps.map((s) => s.step));
  const unclearedSteps = new Set(activeStepNames);
  let totalEpisodeSpawns = 0;
  const attemptsByStep = new Map([...activeStepNames].map((step) => [step, 0]));
  let lastSpawnMs = Number.NEGATIVE_INFINITY;
  let latestRedMs = Number.NEGATIVE_INFINITY;
  let latestRedTip = null;
  let latestRedPrivateTip = null;

  const attachedStepsByThread = new Map();
  for (const event of list) {
    if (
      event?.kind !== 'ephemeral-worker' ||
      event.workerKind !== 'red' ||
      event.attached !== true ||
      !filled(event.threadId)
    ) {
      continue;
    }
    const tid = event.threadId.trim();
    if (!attachedStepsByThread.has(tid)) {
      attachedStepsByThread.set(tid, new Set());
    }
    const set = attachedStepsByThread.get(tid);
    if (filled(event.step)) set.add(event.step.trim());
    if (Array.isArray(event.steps)) {
      for (const s of event.steps) if (filled(s)) set.add(s.trim());
    }
  }

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (!event || event.dry || event.offNext) continue;
    if (event.kind === 'passed' && filled(event.step)) {
      unclearedSteps.delete(event.step.trim());
      if (unclearedSteps.size === 0) break;
      continue;
    }
    if (event.kind === 'green') {
      for (const step of [...unclearedSteps]) {
        if (!isNonRoutineStep(step)) unclearedSteps.delete(step);
      }
      if (unclearedSteps.size === 0) break;
      continue;
    }
    if (
      event.kind === 'red' &&
      filled(event.step) &&
      activeStepNames.has(event.step.trim())
    ) {
      const redAtMs = Date.parse(event.at ?? '');
      if (Number.isFinite(redAtMs) && redAtMs > latestRedMs) {
        latestRedMs = redAtMs;
      }
      if (latestRedTip === null && latestRedPrivateTip === null) {
        latestRedTip = filled(event.tip) ? event.tip.trim() : null;
        latestRedPrivateTip = filled(event.privateTip)
          ? event.privateTip.trim()
          : null;
      }
      continue;
    }
    if (
      event.kind !== 'ephemeral-worker' ||
      (event.workerKind !== 'red' && event.workerKind !== 'ops-repair') ||
      event.spawned !== true
    ) {
      continue;
    }
    if (
      event.workerKind === 'ops-repair' &&
      !(filled(event.step) && activeStepNames.has(event.step.trim()))
    ) {
      continue;
    }
    if (event.workerKind === 'red' && !matchesEpisodeWorkerEvent(event, plan)) {
      continue;
    }
    totalEpisodeSpawns += 1;
    // Track delivered attempts per active step so an undelivered step in a
    // multi-step episode is never stranded at retry-cap while another step
    // already exhausted its attempts.
    if (activeStepNames.size > 0) {
      const covered = new Set();
      if (filled(event.step)) covered.add(event.step.trim());
      if (Array.isArray(event.steps)) {
        for (const s of event.steps) if (filled(s)) covered.add(s.trim());
      }
      if (filled(event.threadId)) {
        for (const s of attachedStepsByThread.get(event.threadId.trim()) ??
          []) {
          covered.add(s);
        }
      }
      const matchedSteps =
        covered.size > 0
          ? [...activeStepNames].filter((step) => covered.has(step))
          : [...activeStepNames];
      if (matchedSteps.length === 0) continue;
      for (const step of matchedSteps) {
        attemptsByStep.set(step, (attemptsByStep.get(step) ?? 0) + 1);
      }
    }
    const atMs = Date.parse(event.at ?? '');
    if (Number.isFinite(atMs) && atMs > lastSpawnMs) {
      lastSpawnMs = atMs;
    }
  }

  const episodeAttempts =
    activeStepNames.size > 0
      ? Math.min(...attemptsByStep.values())
      : totalEpisodeSpawns;

  if (episodeAttempts === 0) {
    return {
      allow: true,
      attempt: totalEpisodeSpawns,
      episodeAttempts: 0,
      reason: null,
    };
  }
  if (episodeAttempts >= MAX_RED_WORKER_ATTEMPTS) {
    return {
      allow: false,
      attempt: totalEpisodeSpawns,
      episodeAttempts,
      reason: 'retry-cap',
    };
  }
  const checkedTip = filled(plan.tip) ? plan.tip.trim() : latestRedTip;
  const checkedPrivateTip = filled(plan.privateTip)
    ? plan.privateTip.trim()
    : latestRedPrivateTip;
  const tipAdvanced =
    filled(currentTip) &&
    filled(checkedTip) &&
    currentTip.trim() !== checkedTip;
  const privateTipAdvanced =
    filled(currentPrivateTip) &&
    filled(checkedPrivateTip) &&
    currentPrivateTip.trim() !== checkedPrivateTip;
  const withinAwaitTimeout =
    Number.isFinite(lastSpawnMs) &&
    now - lastSpawnMs < RED_WORKER_AWAIT_RERUN_TIMEOUT_MS;
  if ((tipAdvanced || privateTipAdvanced) && withinAwaitTimeout) {
    return {
      allow: false,
      attempt: totalEpisodeSpawns,
      episodeAttempts,
      reason: 'awaiting-rerun',
    };
  }
  // A prior fixer that settled cleanly waits for Local CI to confirm the
  // episode is still red in a post-spawn run (or for the stall timeout).
  // A fixer that died unsettled (failed/interrupted/completed without settling)
  // recovers immediately within the episode attempt cap.
  const confirmedPostSpawnRed =
    Number.isFinite(latestRedMs) &&
    Number.isFinite(lastSpawnMs) &&
    latestRedMs > lastSpawnMs;
  if (!deadUnsettledThread && !confirmedPostSpawnRed && withinAwaitTimeout) {
    return {
      allow: false,
      attempt: totalEpisodeSpawns,
      episodeAttempts,
      reason: 'awaiting-rerun',
    };
  }
  return {
    allow: true,
    attempt: totalEpisodeSpawns,
    episodeAttempts,
    reason: 'recovery-retry',
  };
};

export const sortRedRecoveryEntries = (
  episodes,
  events,
  now = Date.now(),
  { isAncestor = () => false } = {}
) => {
  const scored = episodes.map((episode) => {
    const stepList = Array.isArray(episode.steps) ? episode.steps : [];
    const totalFailures =
      episode.totalFailures ??
      stepList.reduce((sum, s) => sum + (s.failures?.length ?? 0), 0);
    const big =
      Boolean(episode.culprit) && (totalFailures >= 3 || stepList.length >= 2);
    const retry = evaluateRedWorkerRetryState(events, episode, now, {
      isAncestor,
    });
    const redSinceMs = Date.parse(episode.redSince ?? episode.at ?? '');
    return {
      big,
      episode,
      neverSpawned: retry.episodeAttempts === 0,
      redSinceMs: Number.isFinite(redSinceMs)
        ? redSinceMs
        : Number.POSITIVE_INFINITY,
    };
  });
  scored.sort((a, b) => {
    if (a.big !== b.big) return a.big ? -1 : 1;
    if (a.neverSpawned !== b.neverSpawned) return a.neverSpawned ? -1 : 1;
    if (a.redSinceMs !== b.redSinceMs) return a.redSinceMs - b.redSinceMs;
    return String(a.episode.fingerprint ?? '').localeCompare(
      String(b.episode.fingerprint ?? '')
    );
  });
  return scored.map((item) => item.episode);
};

export const isEphemeralWorkerInCooldown = (events, plan, now) => {
  if (!plan.cooldownMs || plan.cooldownMs <= 0) return false;
  const list = Array.isArray(events) ? events : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i];
    if (
      event?.kind !== 'ephemeral-worker' ||
      event.workerKind !== plan.kind ||
      event.spawned !== true
    ) {
      continue;
    }
    const atMs = Date.parse(event.at ?? '');
    if (!Number.isFinite(atMs)) continue;
    if (now - atMs >= plan.cooldownMs) continue;
    if (event.fingerprint === plan.fingerprint) return true;
    if (
      (plan.kind === 'flake' || plan.kind === 'harden') &&
      plan.step &&
      event.step === plan.step
    ) {
      return true;
    }
  }
  return false;
};

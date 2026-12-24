// Ephemeral ops worker plan construction, red episode grouping, thread dedupe matching, and cooldown checks.
export {
  groupRedEpisodes,
  isRedStepStale,
} from './local-ci-ephemeral/episodes.mjs';
export {
  collectDeliveredStepsForThread,
  countLiveFlakeFixerThreads,
  countLiveHardenFixerThreads,
  countLiveRedFixerThreads,
  evaluateRedWorkerRetryState,
  findMatchingActiveEphemeralThread,
  hasDeadUnsettledRedThread,
  isEphemeralWorkerInCooldown,
  isLiveEphemeralThread,
  isOrangeEscalatedThread,
  sortRedRecoveryEntries,
} from './local-ci-ephemeral/matching.mjs';
export {
  buildEphemeralOpsWorkerPlan,
  buildRedEpisodeFollowUpMessage,
} from './local-ci-ephemeral/prompts.mjs';
export {
  EPHEMERAL_LOAD_BUSY_RATIO,
  EPHEMERAL_LOAD_OVERLOADED_RATIO,
  FLAKE_WORKER_COOLDOWN_MS,
  FRICTION_WORKER_COOLDOWN_MS,
  HARDEN_WORKER_COOLDOWN_MS,
  MAX_EPHEMERAL_FLAKE_WORKERS_PER_RUN,
  MAX_EPHEMERAL_HARDEN_WORKERS_PER_RUN,
  MAX_EPHEMERAL_RED_WORKERS_PER_RUN,
  MAX_RED_WORKER_ATTEMPTS,
  PENDING_RED_GRACE_MS,
  RED_WORKER_AWAIT_RERUN_TIMEOUT_MS,
  resolveEphemeralWorkerCaps,
} from './local-ci-ephemeral/shared.mjs';

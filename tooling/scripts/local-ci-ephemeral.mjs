// Ephemeral auto-settling ops worker spawning, CI run dispatch, and friction handling.
export {
  dispatchCiRunEphemeralWorkers,
  reconcileStrandedRedWorkers,
  runFrictionWithEphemeralWorker,
} from './local-ci-ephemeral-dispatch.mjs';
export { spawnEphemeralOpsWorker } from './local-ci-ephemeral-spawn.mjs';

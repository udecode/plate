import { steps as plateInvariantSteps } from './steps-plate-invariants.mjs';
import { steps as pliteInvariantSteps } from './steps-plite-invariants.mjs';
import { steps as syncInvariantSteps } from './steps-sync-invariants.mjs';

export const activeFormalSteps = [
  ...pliteInvariantSteps,
  ...syncInvariantSteps,
  ...plateInvariantSteps,
].filter((step) => Boolean(step.light) && !step.optIn);

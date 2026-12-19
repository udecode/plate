import { steps as plateInvariantSteps } from './steps-plate-invariants.mjs';

export const activeFormalSteps = [...plateInvariantSteps].filter(
  (step) => Boolean(step.light) && !step.optIn
);

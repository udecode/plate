import { plateCoreInvariantSteps } from './steps-plate-core-invariants.mjs';
import { plateUiInvariantSteps } from './steps-plate-ui-invariants.mjs';

export const steps = [...plateCoreInvariantSteps, ...plateUiInvariantSteps];

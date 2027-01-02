import { touches } from './affected.mjs';
import { plateCoreInvariantSteps } from './steps-plate-core-invariants.mjs';
import { plateUiInvariantSteps } from './steps-plate-ui-invariants.mjs';

export const landInvariantSteps = [
  ...plateCoreInvariantSteps,
  ...plateUiInvariantSteps,
].filter((step) => Boolean(step.landInvariant));

const landInvariantNames = landInvariantSteps.map((step) => step.name);

const unifiedInvariantsStep = {
  name: 'invariants',
  land: true,
  lane: 'shared',
  cores: 4,
  partOf: landInvariantNames,
  run: 'node tooling/scripts/run-invariants.mjs --affected',
  scopedRun: 'node tooling/scripts/run-invariants.mjs --steps',
  fix: 'Fix the failing invariant reported above and rerun pnpm check <invariant-name> (or node tooling/scripts/run-invariants.mjs --affected)',
  invariant:
    'All affected land-gating Plate core and UI formal invariants pass in parallel.',
  affected: (files, retargeted, versions) => {
    if (touches('tooling/scripts/run-invariants.mjs')(files)) return true;
    const hit = landInvariantSteps
      .filter((step) =>
        Boolean(step.affected?.(files, retargeted ?? [], versions))
      )
      .map((step) => step.name);
    return hit.length > 0 ? hit : [];
  },
};

export const steps = [
  ...plateCoreInvariantSteps,
  ...plateUiInvariantSteps,
  unifiedInvariantsStep,
];

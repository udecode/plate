import { steps as coreSteps } from './steps-core.mjs';
import { activeFormalSteps } from './steps-formal.mjs';
import { steps as plateInvariantSteps } from './steps-plate-invariants.mjs';
import { steps as pliteInvariantSteps } from './steps-plite-invariants.mjs';
import { steps as repoSteps } from './steps-repo.mjs';
import { steps as syncInvariantSteps } from './steps-sync-invariants.mjs';
import { steps as wwwSteps } from './steps-www.mjs';

export const steps = [
  ...coreSteps,
  ...pliteInvariantSteps,
  ...syncInvariantSteps,
  ...plateInvariantSteps,
  ...repoSteps,
  ...wwwSteps,
];

export const deepSteps = steps.filter((step) =>
  [undefined, '--browser', '--build'].includes(step.optIn)
);

export { activeFormalSteps };

export const manualOnly = {
  'bench:targets:report:check':
    'Checks generated benchmark target history report on demand during benchmark runs.',
  'check:docs':
    'Runs commands that the api-reference, component-props, spec-evidence and www steps already cover.',
  'check:plate-feature':
    'Validates the feature plan passed as its argument; the Build playbook runs it on that plan.',
  'check:plite':
    'Plans and runs Plite browser proof, which the plite-browser-* shard steps cover.',
  'check:plite:browser-matrix':
    'Runs the full browser matrix across every engine; run it by hand before a release.',
  'check:plite:contracts':
    'Runs tooling contract tests that the test step already runs.',
  'check:plite:dev': 'Plans Plite proof from changed paths, for local use.',
  'check:plite:packages':
    'Runs plite:typecheck, plite:test and check:plite:contracts, which other steps cover.',
  'local-ci':
    'Runs Local CI on next after landing; its launchd job and the operator skill start it.',
  'deps:check': 'Lists available dependency updates; it gates nothing.',
  'p:test': 'Template that each package test script calls.',
  test: 'Runs every root test file, which the test and test-slow-* shard steps split between them.',
  'plite:browser:test':
    'Runs the @platejs/test package tests, which the test-package-test step runs.',
  'plite:test':
    'Runs plitejs, platejs and @platejs/test together, which the plitejs-test-* shard, platejs-test-* shard and test-package-test steps cover.',
  'plite:typecheck':
    'Typechecks plitejs, platejs and @platejs/test, which the typecheck step covers.',
  'templates:check':
    'templates/** is CI-generated output; ci-templates.yml builds it.',
  'templates:test':
    'Installs registry items into templates/**, which CI generates.',
  'test:coverage': 'Reports coverage for the root suite; it gates nothing.',
  'test:deferred':
    'Runs quarantined __deferred__ specs, which are kept out of every gate.',
  'test:plite':
    'Alias for plite:test, which the plitejs-test-* shard, platejs-test-* shard and test-package-test steps cover.',
  'test:plite:browser':
    'Runs Plite browser proof, which the plite-browser-* shard steps cover.',
  'test:plite:full':
    'Runs plite:test and Plite browser proof, which the plitejs-test-* shard, platejs-test-* shard, test-package-test and plite-browser-* shard steps cover.',
  'test:profile':
    'Timing report; the owner keeps aggregate timing out of the gate.',
  'test:slowest':
    'Timing report; the owner keeps aggregate timing out of the gate.',
  'test:watch': 'Watch mode.',
  'test:create-install':
    'Installs registry items into disposable workspaces over the network.',
  'test:www-browser:firefox':
    'Runs www Playwright specs in Firefox; www-focus-browser runs chromium and firefox on one shared server via scripts/run-www-browser.mjs.',
  'test:www-browser:webkit':
    'Runs www Playwright specs against a running www server.',
  'typecheck:all':
    'Typechecks every workspace, which the typecheck, plite-app-typecheck and www-typecheck steps cover.',
  'typecheck:watch': 'Watch mode.',
  'www typecheck':
    'Composite script whose sub-checks are covered by the www-editor-schema, www-registry, www-docs, and www steps.',
};

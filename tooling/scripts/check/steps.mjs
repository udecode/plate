import { steps as coreSteps } from './steps-core.mjs';
import { steps as plateInvariantSteps } from './steps-plate-invariants.mjs';
import { steps as repoSteps } from './steps-repo.mjs';
import { steps as wwwSteps } from './steps-www.mjs';

export const steps = [
  ...coreSteps,
  ...plateInvariantSteps,
  ...repoSteps,
  ...wwwSteps,
];

export const deepSteps = steps.filter((step) =>
  [undefined, '--browser', '--build'].includes(step.optIn)
);

export const liveCheckSteps = new Set(steps.map((step) => step.name));

export const activeFormalSteps = steps.filter(
  (step) => Boolean(step.light) && !step.optIn
);

export const manualOnly = {
  'bench:targets:report:check':
    'Checks generated benchmark target history report on demand during benchmark runs.',
  'check:contracts':
    'Runs tooling contract tests that the test step already runs.',
  'check:docs':
    'Runs commands that the api-reference, component-props, spec-evidence and www steps already cover.',
  'check:plate-feature':
    'Validates the feature plan passed as its argument; the Build playbook runs it on that plan.',
  lint: 'Manual fast untyped lint shortcut; pnpm check runs bun fmt in lint and all untyped + type-aware bun lint rules once in lint-type-aware.',
  'local-ci':
    'Runs Local CI on next after landing; its launchd job and the operator skill start it.',
  'deps:check': 'Lists available dependency updates; it gates nothing.',
  'p:lint':
    'Template that each package lint script calls; pnpm check covers formatting in lint and all lint rules in lint-type-aware.',
  'p:test': 'Template that each package test script calls.',
  'release:check:boundaries':
    'Manual package-boundary subset of release-artifacts; pnpm check release-artifacts covers the full packed release check.',
  'release:check:packages':
    'Manual shortcut for release-artifacts; the release-artifacts step runs check-release-artifacts.mjs directly.',
  test: 'Runs every root test file, which the test and test-slow-* shard steps split between them.',
  'test:browser':
    'Runs kernel browser laws plus planted faults together; kernel-browser-gauntlet and kernel-browser-faults cover both in pnpm check.',
  'test:coverage': 'Reports coverage for the root suite; it gates nothing.',
  'test:deferred':
    'Runs quarantined __deferred__ specs, which are kept out of every gate.',
  'test:platejs':
    'Runs platejs tests together, which the platejs-test-* shard steps cover.',
  'test:platejs:full':
    'Runs test:platejs and kernel browser gauntlet, which the platejs-test-* shard and kernel-browser-gauntlet steps cover.',
  'test:profile':
    'Timing report; the owner keeps aggregate timing out of the gate.',
  'test:slow':
    'Manual shortcut for all slow root tests; test-slow-* shard steps invoke tooling/scripts/test-suite.mjs --slow --shard <id> directly with Bun.',
  'test:slowest':
    'Timing report; the owner keeps aggregate timing out of the gate.',
  'test:watch': 'Watch mode.',
  'test:create-install':
    'Installs registry items into disposable workspaces over the network.',
  'test:www-browser:chromium':
    'Runs www Playwright specs in Chromium; www-*-browser shard steps invoke scripts/run-www-browser.mjs directly with per-shard worker flags.',
  'test:www-browser:firefox':
    'Runs www Playwright specs in Firefox; www-focus-browser runs chromium and firefox on one shared server via scripts/run-www-browser.mjs.',
  'test:www-browser:webkit':
    'Runs www Playwright specs against a running www server.',
  'typecheck:all':
    'Typechecks every workspace, which the typecheck, browser-harness-typecheck and www-typecheck steps cover.',
  'typecheck:watch': 'Watch mode.',
  'www api-reference:check':
    'Manual shortcut for api-reference; the api-reference step invokes apps/www/scripts/build-api-reference.mts --check directly with Bun.',
  'www editor:check':
    'Manual shortcut for www-editor-schema; the www-editor-schema step invokes packages/cli/src/bin.ts generate --check directly with Bun.',
  'www typecheck':
    'Composite script whose sub-checks are covered by the www-editor-schema, www-registry, www-docs, and www steps.',
  'www typecheck:docs':
    'Manual shortcut for www-docs; the www-docs step invokes apps/www/scripts/check-docs-source-parity.mts --ensure-source --with-color-reads directly with Bun.',
  'www typecheck:tsc':
    'Manual shortcut for www; the www step invokes apps/www/scripts/run-typecheck-tsc.mjs directly with Node.',
};

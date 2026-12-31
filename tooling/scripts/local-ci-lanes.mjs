// Zero-dependency per-lane classifier for Local CI green refs so a red step
// in one blast radius (e.g., www browser, lint hygiene, or private app checks)
// never starves unrelated lanes (packages beta releases or beta.platejs.org).

export const LEGACY_GREEN_REF = 'refs/pstack/local-ci-green';

export const GREEN_LANES = ['packages', 'www', 'pro'];

export const GREEN_LANE_REFS = {
  packages: 'refs/pstack/local-ci-green-packages',
  pro: 'refs/pstack/local-ci-green-pro',
  www: 'refs/pstack/local-ci-green-www',
};

const SHARED_STEPS = new Set(['no-public-plite', 'prod-guard', 'typecheck']);

const NON_GATING_STEPS = new Set([
  'agent-contracts',
  'authored-order',
  'bench-targets',
  'browser-test-imports',
  'consumer-bundle-budget',
  'consumer-bundle-startup',
  'create-options',
  'cross-editor-perf-gate',
  'fix-red-first',
  'ga-preflight',
  'lanes',
  'lint',
  'lint-baseline',
  'lint-type-aware',
  'markdown-round-trip',
  'private',
  'private-imports',
  'removed-api-teaching',
  'removed-api-teaching-members',
  'skill-mirrors',
  'step-reads',
  'step-reads-fast',
  'template-schema-compat',
  'test',
  'test-slow-benchmarks',
  'test-slow-tooling-core',
  'test-slow-tooling-ops',
  'test-slow-tooling-ops-ci',
  'triage',
  'verification-index',
  'www-browser-fuzzer',
]);

const PRO_STEPS = new Set([
  'paper-shell-invariants',
  'private-agent',
  'private-api',
  'private-api-manifests',
  'private-business-tests',
  'private-paper',
  'private-plate-verify',
  'private-pro-workbench',
  'private-space',
  'private-template-consumers',
  'private-template-registry-reachability',
  'space-shell-invariants',
]);

const WWW_STEPS = new Set([
  'agent-workspace-invariants',
  'ai-core-invariants',
  'api-reference',
  'book-studio-invariants',
  'callout-ui-invariants',
  'component-props',
  'database-ui-invariants',
  'demo-craft',
  'doc-code-typecheck',
  'menu-ranking-invariants',
  'mobile-layout-invariants',
  'plate-brand',
  'pricing-launch-invariants',
  'prompt-input-invariants',
  'react-compiler-contract',
  'registry-changelog',
  'registry-icons',
  'retired-api-teaching',
  'spec-evidence',
  'styles-toolbar-invariants',
  'test-slow-www',
  'toolbar-variants',
  'ui-focus-invariants',
  'ui-overlay-invariants',
  'ui-slop',
  'www',
  'www-build',
  'www-clipboard-browser',
  'www-docs',
  'www-editor-browser',
  'www-editor-schema',
  'www-focus-browser',
  'www-list-browser',
  'www-mobile-browser',
  'www-registry',
  'www-registry-source',
  'www-tokens-browser',
]);

const PACKAGES_STEPS = new Set([
  'agent-invariants',
  'ai-gauntlet',
  'api-reference-docs',
  'authored-recording',
  'authored-safety',
  'barrels',
  'blob-store-invariants',
  'board-keyboard-invariants',
  'branch-invariants',
  'calc-invariants',
  'causal-e2ee-invariants',
  'causal-undo-replay-invariants',
  'change-requests-quorum-invariants',
  'chunked-sync-hydration-invariants',
  'cli-test',
  'clipboard-invariants',
  'codecs-gauntlet',
  'combobox-invariants',
  'comments-invariants',
  'composing-gate-invariants',
  'consumer-bundle-packages',
  'context-invariants',
  'conversion-invariants',
  'core-audits',
  'decoration-invariants',
  'delete-paste-ranges',
  'diagnostics-invariants',
  'diff-invariants',
  'dnd-invariants',
  'docx-import-report',
  'docx-round-trip',
  'editing-ranges-invariants',
  'editor-fsm-bfs',
  'entrypoint-graph',
  'entrypoint-owners',
  'events-handlers-invariants',
  'plate-react-stores-invariants',
  'external-text-invariants',
  'federated-mounts-invariants',
  'field-invariants',
  'find-invariants',
  'flow-pagination-invariants',
  'foreign-surface-invariants',
  'geometry-invariants',
  'grid-window-columns-invariants',
  'heightmap-pagination-invariants',
  'history-invariants',
  'hook-generics',
  'index-invariants',
  'ink-invariants',
  'kernel-browser-gauntlet',
  'interchange-invariants',
  'knip',
  'vnext-behavioral',
  'vnext-dag',
  'vnext-dag-budgets',
  'lens-invariants',
  'link-invariants',
  'list-invariants',
  'local-sync-invariants',
  'manifests',
  'markdown-bridge-invariants',
  'mesh-sync-invariants',
  'compiler-invariants',
  'model-invariants',
  'multi-tab-sync-invariants',
  'multibuffer-invariants',
  'native-invariants',
  'outbox-actor-leases-invariants',
  'outline-folding-hoisting-invariants',
  'package-tests',
  'page-box-invariants',
  'pagination-solver-invariants',
  'paired-entrypoints',
  'persistence-invariants',
  'browser-harness-typecheck',
  'device-typecheck',
  'plite-docs',
  'plite-module-cycles',
  'plugin-invariants',
  'position-inference',
  'provenance-capabilities-invariants',
  'public-types',
  'react-invariants',
  'react-tla',
  'reads-invariants',
  'relational-pivot-invariants',
  'release-artifacts',
  'resilient-range-anchors-invariants',
  'root-lock-invariants',
  'runtime-invariants',
  'scoped-lens-sync-invariants',
  'search-invariants',
  'selection-invariants',
  'selection-writes',
  'sim-harness-invariants',
  'source-sprawl',
  'spatial-invariants',
  'spatial-pointer-agent-scale-invariants',
  'speculative-invariants',
  'structured-selection-invariants',
  'styles-invariants',
  'surface-budget',
  'sync-simulation',
  'sync-wire-compat-invariants',
  'table-grid',
  'taint-legal-hold-crypto-shred-invariants',
  'telemetry-governor-sim-invariants',
  'template-invariants',
  'test-package-test',
  'third-party-notices',
  'timeline-anchor-invariants',
  'transactions-invariants',
  'type-tests',
  'undo-redo-history',
  'upload-invariants',
  'v4-intent-oracle',
  'value-records',
  'viewport-lease-budget-invariants',
  'virtualized-a11y-chrome-invariants',
  'browser-test-deps',
  'worker-transport-invariants',
  'workspace-invariants',
  'workspace-ivm-invariants',
  'workspace-query-invariants',
  'workspace-transclusion-invariants',
]);

const PACKAGES_PREFIXES = ['platejs-test-', 'plite-browser-'];

export const DEFAULT_BROWSER_STEPS = Object.freeze([
  'kernel-browser-gauntlet',
  'www-tokens-browser',
  'www-focus-browser',
  'www-mobile-browser',
  'www-list-browser',
  'www-editor-browser',
  'www-clipboard-browser',
]);

export const isBrowserStep = (stepName) =>
  typeof stepName === 'string' &&
  (stepName === 'kernel-browser-gauntlet' ||
    (stepName.startsWith('www-') && stepName.endsWith('-browser')) ||
    stepName.startsWith('plite-browser-'));

const isPackagesStep = (stepName) =>
  PACKAGES_STEPS.has(stepName) ||
  PACKAGES_PREFIXES.some((prefix) => stepName.startsWith(prefix));

export const isClassifiedStep = (stepName) =>
  typeof stepName === 'string' &&
  (SHARED_STEPS.has(stepName) ||
    NON_GATING_STEPS.has(stepName) ||
    PRO_STEPS.has(stepName) ||
    WWW_STEPS.has(stepName) ||
    isPackagesStep(stepName));

export const stepLanes = (stepName) => {
  if (typeof stepName !== 'string' || stepName === '') return [...GREEN_LANES];
  if (NON_GATING_STEPS.has(stepName)) return [];
  if (SHARED_STEPS.has(stepName)) return [...GREEN_LANES];
  if (PRO_STEPS.has(stepName)) return ['pro'];
  if (WWW_STEPS.has(stepName)) return ['www'];
  if (isPackagesStep(stepName)) return ['packages'];
  return [...GREEN_LANES];
};

export const passingGreenLanes = ({
  allOk = false,
  failedSteps = [],
  interruptedSteps = [],
  passedSteps = [],
  skippedSteps = [],
} = {}) => {
  if (interruptedSteps.length > 0) return [];
  const blocked = new Set();
  for (const step of [...failedSteps, ...skippedSteps]) {
    for (const lane of stepLanes(step)) {
      blocked.add(lane);
    }
  }
  if (
    allOk &&
    failedSteps.length === 0 &&
    skippedSteps.length === 0 &&
    passedSteps.length === 0
  ) {
    return [...GREEN_LANES];
  }
  if (passedSteps.length === 0) return [];
  const evidenced = new Set();
  for (const step of passedSteps) {
    const lanes = stepLanes(step);
    // Shared steps like typecheck gate every lane without proving any single
    // lane ran; require at least one lane-specific passing step per lane.
    if (lanes.length === 1) {
      evidenced.add(lanes[0]);
    }
  }
  return GREEN_LANES.filter(
    (lane) => !blocked.has(lane) && evidenced.has(lane)
  );
};

export const computeVerifiedDeployTargets = ({
  allOk = false,
  failedSteps = [],
  interruptedSteps = [],
  passedSteps = [],
  prev = {},
  privateTip = null,
  skippedSteps = [],
  targets = [],
  tip = null,
  verifiedAt = null,
} = {}) => {
  const next = { ...(prev && typeof prev === 'object' ? prev : {}) };
  if (!tip || !privateTip || targets.length === 0) return next;
  const failed = new Set([
    ...failedSteps,
    ...interruptedSteps,
    ...skippedSteps,
  ]);
  const passed = new Set(passedSteps);
  const prodGuardOk = allOk
    ? !failed.has('prod-guard')
    : passed.has('prod-guard') && !failed.has('prod-guard');
  if (!prodGuardOk) return next;
  for (const target of targets) {
    const stepOk = allOk
      ? !failed.has(target.step)
      : passed.has(target.step) && !failed.has(target.step);
    if (!stepOk) continue;
    next[target.name] = {
      privateTip,
      tip,
      ...(verifiedAt ? { verifiedAt } : {}),
    };
  }
  return next;
};

import {
  PLATEJS_TEST_SHARD_NAMES,
  PLATEJS_TEST_SHARDS,
} from '../platejs-test-shards.mjs';
import { TEST_SLOW_SHARDS, testSlowShardOf } from '../test-slow-shards.mjs';
import {
  directPackageTestImporters,
  formatted,
  gauntletReach,
  reachesTests,
  source,
  touches,
} from './affected.mjs';
import {
  buildBrowserSuiteMap,
  selectAffectedBrowserSuites,
} from './browser-suite-map.mjs';
import {
  lintBaselineAffected,
  lintTypeAwareAffected,
  platejsShardAffected,
  platejsShardCommand,
} from './targets.mjs';

const WWW_BROWSER_INFRA_FILES = [
  'apps/www/playwright.config.ts',
  'apps/www/scripts/run-www-browser.mjs',
  'apps/www/scripts/www-browser-prewarm.mjs',
  'apps/www/scripts/www-browser-prewarm/',
  'apps/www/scripts/www-browser-prod.mjs',
  'apps/www/scripts/www-browser-prod/',
  'apps/www/scripts/www-browser-server.mjs',
  'apps/www/scripts/www-browser-server/',
  'apps/www/src/components/browser-route-reset.tsx',
  'apps/www/tests/browser/global-setup.ts',
  'tooling/scripts/check/browser-suite-map.mjs',
  'tooling/scripts/shared-playwright-browser.mjs',
  'tooling/scripts/shared-playwright-browser/',
  'packages/platejs/src/test/browser-handle.ts',
  'packages/platejs/src/test/browser-handle/',
  'packages/platejs/src/test/crash-capsule.ts',
  'packages/platejs/src/test/physics.ts',
];

const WWW_BROWSER_DEV_MODE =
  process.env.PLATE_WWW_BROWSER_SERVER_MODE === 'dev';

const WWW_CLIPBOARD_HOLD_STEPS = new Set([
  'www-clipboard-browser',
  'www-list-browser',
]);

const WWW_BROWSER_SUITES = buildBrowserSuiteMap();
const wwwShardSpecs = (shard) =>
  WWW_BROWSER_SUITES.filter((suite) => suite.shard === shard).map(
    (suite) => suite.spec
  );
const wwwShardFiles = (shard) => [
  ...new Set(
    WWW_BROWSER_SUITES.filter((suite) => suite.shard === shard).flatMap(
      (suite) => suite.files
    )
  ),
];

const wwwAutoScopedAffected = (shard) => {
  const infra = touches(...WWW_BROWSER_INFRA_FILES);

  return (files, retargeted, versions) => {
    if (infra(files, retargeted, versions)) return true;

    return selectAffectedBrowserSuites(undefined, files, { shard });
  };
};

// Longest-processing-time-first order for www-editor-browser so small specs
// drain the tail instead of straggler heavy suites stretching wall-clock time.
const WWW_EDITOR_SPEC_PRIORITY = [
  'tests/browser/l2-ai-copilot-agent.spec.ts',
  'tests/browser/l2-ink-board.spec.ts',
  'tests/browser/l2-details-voids-media-docx.spec.ts',
  'tests/browser/l2-dnd-blocks-columns.spec.ts',
  'tests/browser/l2-code-block-diagram.spec.ts',
  'tests/browser/l2-table.spec.ts',
  'tests/browser/l2-pagination-toc.spec.ts',
  'tests/browser/l2-find-lint-fields.spec.ts',
  'tests/browser/l2-suggestion-review.spec.ts',
  'tests/browser/l2-ssr-routes-home-create.spec.ts',
  'tests/browser/l2-comment-discussion.spec.ts',
];
const sortEditorSpecsLpt = (specs) => {
  const rank = new Map(
    WWW_EDITOR_SPEC_PRIORITY.map((spec, index) => [spec, index])
  );
  return [...specs].sort(
    (a, b) =>
      (rank.get(a) ?? WWW_EDITOR_SPEC_PRIORITY.length) -
        (rank.get(b) ?? WWW_EDITOR_SPEC_PRIORITY.length) || a.localeCompare(b)
  );
};

const WWW_EDITOR_SPECS = sortEditorSpecsLpt(wwwShardSpecs('editor'));
const WWW_CLIPBOARD_SPECS = wwwShardSpecs('clipboard');
const WWW_TOKENS_SPECS = wwwShardSpecs('tokens');
const WWW_FOCUS_SPECS = wwwShardSpecs('focus');
const WWW_MOBILE_SPECS = wwwShardSpecs('mobile');
const WWW_LIST_SPECS = wwwShardSpecs('list');

export const steps = [
  {
    name: 'lint',
    lane: 'non-gating',
    quick: true,
    run: 'pnpm exec bun fmt --no-script --disable-nested-config --check .',
    fix: 'pnpm lint:fix',
    invariant:
      'Source, docs, and config files pass bun fmt formatting (bun lint runs once in lint-type-aware with all untyped + typed rules).',
    affected: formatted,
    key: ['date'],
    filesOnly: true,
    standaloneLockfiles: true,
  },
  {
    name: 'lint-type-aware',
    lane: 'non-gating',
    cores: 8,
    reads: [
      'packages/platejs/dist',
      'packages/cli/dist',
      'apps/www/.next',
      'apps/www/.source',
      'apps/www/.registry-build',
      'apps/browser-harness/.next',
    ],
    run: 'pnpm lint:type-aware',
    scopedRun: 'node tooling/scripts/lint-type-aware.mjs',
    readsRun:
      'node tooling/scripts/lint-type-aware.mjs tooling/scripts/lint-type-aware.mjs',
    fix: 'Fix reported Oxlint errors and rerun pnpm lint:type-aware',
    invariant:
      'All Oxlint rules (untyped, plate/*, react-doctor, and type-aware) pass in one pass across workspace files and built declarations.',
    affected: lintTypeAwareAffected,
    key: ['date'],
    standaloneLockfiles: true,
  },
  {
    name: 'lint-baseline',
    lane: 'non-gating',
    quick: true,
    run: 'node tooling/oxlint/plate-baseline.mjs --check',
    scopedRun: 'node tooling/oxlint/plate-baseline.mjs --check --files',
    readsRun:
      'node tooling/oxlint/plate-baseline.mjs --check --files tooling/oxlint/plate-baseline.mjs .agents/pstack.json',
    fix: 'pnpm lint:baseline',
    invariant:
      'plate/* Oxlint findings match the shrink-only baseline (fix new findings or run pnpm lint:baseline after clearing existing ones).',
    affected: lintBaselineAffected,
    key: ['date'],
    standaloneLockfiles: true,
  },
  {
    name: 'typecheck',
    land: true,
    lane: 'shared',
    quick: true,
    cores: 3,
    run: 'pnpm typecheck && node tooling/scripts/check-source-declaration-leaks.mjs',
    fix: 'Fix TypeScript errors or delete leaked .d.ts files under packages/*/src',
    invariant:
      'Workspace TypeScript compiles cleanly with no generated declarations leaked into package source.',
    affected: source,
    // typecheck.mjs cleans leftover .d.ts files under .turbo/entrypoint-types
    // before running bun check -b -i so stale declarations never mask edits.
    ignoredReads: ['packages/platejs/.turbo/entrypoint-types/'],
    key: [],
    filesOnly: true,
  },
  {
    // tsc reads the route types in the ignored apps/browser-harness/.next/types, so the
    // step clears stale route types and writes them from the app's source first.
    name: 'browser-harness-typecheck',
    lane: 'packages',
    quick: true,
    holds: ['apps/browser-harness/.next'],
    run: 'pnpm exec rimraf apps/browser-harness/.next/types && pnpm --filter browser-harness exec next typegen && pnpm --filter browser-harness typecheck',
    fix: 'Fix TypeScript errors in apps/browser-harness and rerun pnpm check browser-harness-typecheck',
    invariant:
      'apps/browser-harness typechecks against fresh Next route types.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'device-typecheck',
    lane: 'packages',
    quick: true,
    private: true,
    run: 'pnpm --filter browser-harness typecheck:device',
    fix: 'Fix TypeScript errors in apps/browser-harness device tests and rerun pnpm --filter browser-harness typecheck:device',
    invariant: 'apps/browser-harness device test harness typechecks cleanly.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'type-tests',
    lane: 'packages',
    quick: true,
    private: true,
    run: 'pnpm test:types',
    fix: 'Fix public type regressions in packages/*/type-tests and rerun pnpm test:types',
    invariant:
      'Public type contracts (including plite-rebound-contracts.tsx) compile and reject invalid calls.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'test',
    lane: 'non-gating',
    cores: 6,
    holds: ['apps/www/.source'],
    private: true,
    run: 'pnpm test:fast',
    key: [],
    affected: reachesTests,
  },
  ...TEST_SLOW_SHARDS.map((shard) => ({
    name: shard.name,
    lane: shard.name === 'test-slow-www' ? 'www' : 'non-gating',
    cores: shard.cores,
    ...(shard.after?.length > 0 ? { after: shard.after } : {}),
    ...(shard.holds.length > 0 ? { holds: shard.holds } : {}),
    private: true,
    run: `bun tooling/scripts/test-suite.mjs --slow --shard ${shard.id}`,
    key: [],
    affected: (files) => {
      const hit = reachesTests(files);
      if (hit === true) return true;
      return hit.filter((file) => testSlowShardOf(file)?.id === shard.id);
    },
  })),
  {
    name: 'kernel-browser-gauntlet',
    lane: 'packages',
    cores: 4,
    private: true,
    run: 'node tooling/gauntlet/kernel/browser/run.mjs --laws-only',
    fix: 'Fix the failing kernel or distilled browser law and rerun node tooling/gauntlet/kernel/browser/run.mjs --laws-only',
    invariant:
      'All kernel and distilled black-box browser laws pass across Chromium, WebKit, and Firefox.',
    optIn: '--browser',
    affected: gauntletReach({
      dir: 'tooling/gauntlet/kernel/browser',
      extraPaths: [
        'tooling/gauntlet/kernel/browser/',
        'tooling/gauntlet/kernel/harness/',
        'tooling/scripts/local-ci-locks.mjs',
        'tooling/scripts/shared-playwright-browser.mjs',
        'tooling/scripts/shared-playwright-browser/',
        'tooling/scripts/vnext-esbuild.mjs',
        'tooling/scripts/vnext-esbuild/',
        'packages/platejs/package.json',
      ],
      faultFiles: ['tooling/gauntlet/kernel/browser/run.mjs'],
    }),
    key: [],
  },
  {
    name: 'kernel-browser-faults',
    lane: 'packages',
    cores: 4,
    private: true,
    run: 'node tooling/gauntlet/kernel/browser/run.mjs --faults-only',
    fix: 'Repair the failing planted browser fault or its law in tooling/gauntlet/kernel/browser/ and rerun node tooling/gauntlet/kernel/browser/run.mjs --faults-only',
    invariant:
      'Every planted fault in the kernel browser gauntlet fails its paired browser law across Chromium, WebKit, and Firefox.',
    optIn: '--browser',
    affected: touches(
      'tooling/gauntlet/kernel/',
      'tooling/scripts/local-ci-locks.mjs',
      'tooling/scripts/shared-playwright-browser.mjs',
      'tooling/scripts/shared-playwright-browser/',
      'tooling/scripts/vnext-esbuild.mjs',
      'tooling/scripts/vnext-esbuild/'
    ),
    key: [],
  },
  ...[
    {
      name: 'www-tokens-browser',
      lane: 'www',
      optIn: '--browser',
      cores: 4,
      run: `node apps/www/scripts/run-www-browser.mjs chromium --fully-parallel --workers=4 ${WWW_TOKENS_SPECS.join(' ')}`,
      files: wwwShardFiles('tokens'),
    },
    {
      name: 'www-focus-browser',
      lane: 'www',
      optIn: '--browser',
      cores: 8,
      private: true,
      run: `node apps/www/scripts/run-www-browser.mjs firefox,chromium --fully-parallel --workers=8 ${WWW_FOCUS_SPECS.join(' ')}`,
      fix: 'Fix editor/composer/slot/tabbable focus restoration in the failing UI control and rerun pnpm check www-focus-browser',
      invariant:
        'Activating editor-coupled controls (version-history Restore, discussion reply Submit, upload Cancel), inactive selection paths, and TabbableKit list/void Tab traversal preserves live focus across Chromium and Firefox without dropping to document.body.',
      files: wwwShardFiles('focus'),
    },
    {
      name: 'www-mobile-browser',
      lane: 'www',
      optIn: '--browser',
      cores: 8,
      private: true,
      run: `node apps/www/scripts/run-www-browser.mjs chromium --fully-parallel --workers=8 ${WWW_MOBILE_SPECS.join(' ')}`,
      fix: 'Fix horizontal overflow, control clipping, or mobile keyboard toolbar menu/gesture regressions at 390px/411px and rerun pnpm check www-mobile-browser',
      invariant:
        'Guarded mobile surfaces keep zero horizontal page overflow, unclipped controls, readable previews, >= 24px export margins, upward visualViewport-safe keyboard menus, and touch/IME invariants at 390px/411px.',
      files: wwwShardFiles('mobile'),
    },
    {
      name: 'www-list-browser',
      lane: 'www',
      optIn: '--browser',
      cores: 6,
      private: true,
      run: `pnpm --filter www exec node scripts/run-www-browser.mjs chromium --fully-parallel --workers=6 ${WWW_LIST_SPECS.join(' ')}`,
      fix: 'Fix list UI, task checkbox alignment, or list keyboard/preset behavior and rerun pnpm check www-list-browser',
      invariant:
        'List keyboard, drag/drop, preset toolbar, and task checkbox vertical alignment across paragraph, heading, blockquote, code block, and deck hosts hold in real Chromium.',
      files: [
        ...wwwShardFiles('list'),
        'apps/www/src/registry/components/editor/dnd.tsx',
        'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
        'apps/www/src/registry/components/editor/floating-toolbar.tsx',
        'apps/www/src/registry/components/editor/procedure-runner.tsx',
        'apps/www/src/registry/components/editor/paragraph.tsx',
        'apps/www/src/registry/components/editor/paragraph-static.tsx',
        'apps/www/src/registry/components/editor/heading.tsx',
        'apps/www/src/registry/components/editor/heading-static.tsx',
        'apps/www/src/registry/components/editor/blockquote.tsx',
        'apps/www/src/registry/components/editor/blockquote-static.tsx',
        'apps/www/src/registry/components/editor/code-block.tsx',
        'apps/www/src/registry/components/editor/code-block-static.tsx',
        'packages/platejs/src/features/list/',
        'packages/platejs/src/features/list/react/',
        'packages/platejs/src/subpaths/root/plugins.ts',
        'packages/platejs/src/react/index.ts',
      ],
    },
    {
      name: 'www-editor-browser',
      lane: 'www',
      optIn: '--browser',
      cores: 14,
      private: true,
      run: `pnpm --filter www exec node scripts/run-www-browser.mjs chromium --fully-parallel --workers=14 ${WWW_EDITOR_SPECS.join(' ')}`,
      scopedRun:
        'pnpm --filter www exec node scripts/run-www-browser.mjs chromium --fully-parallel --workers=14',
      fix: 'Fix the failing consolidated Plate browser suite and rerun pnpm check www-editor-browser',
      invariant:
        'All prod consolidated Plate UI/editor functional browser suites stay green in real Chromium with auto-mapped per-domain scoped runs from verification-index.mjs.',
      affected: wwwAutoScopedAffected('editor'),
    },
    {
      name: 'www-clipboard-browser',
      lane: 'www',
      optIn: '--browser',
      cores: 8,
      private: true,
      run: `node apps/www/scripts/run-www-browser.mjs chromium --fully-parallel --workers=8 ${WWW_CLIPBOARD_SPECS.join(' ')}`,
      scopedRun:
        'node apps/www/scripts/run-www-browser.mjs chromium --fully-parallel --workers=8',
      fix: 'Fix the failing clipboard, upload paste, link URL policy, or non-printing copy/paste UI behavior and rerun pnpm check www-clipboard-browser',
      invariant:
        'Clipboard-sensitive Plate UI assembly specs stay green in parallel in real Chromium with cross-worker OS clipboard locking.',
      affected: wwwAutoScopedAffected('clipboard'),
    },
  ].map(({ affected, files = [], ...step }) => ({
    ...step,
    lane: 'www',
    reads: WWW_BROWSER_DEV_MODE
      ? ['packages/platejs/dist']
      : [
          'packages/platejs/dist',
          'apps/www/.registry-build',
          'apps/www/.source-dev',
          'apps/www/.next-plite-browser-prod',
        ],
    holds: WWW_BROWSER_DEV_MODE
      ? [
          'apps/www/.registry-build',
          'apps/www/.source-dev',
          'apps/www/.next',
          'apps/www/.next-plite-browser',
        ]
      : WWW_CLIPBOARD_HOLD_STEPS.has(step.name)
        ? ['os-clipboard']
        : [],
    optIn: '--browser',
    affected: affected ?? touches(...WWW_BROWSER_INFRA_FILES, ...files),
    key: [],
  })),
  ...PLATEJS_TEST_SHARDS.map((shard) => ({
    name: shard.name,
    lane: 'packages',
    cores: shard.cores,
    private: true,
    run: platejsShardCommand(shard, shard.cores),
    scopedRun: `node tooling/scripts/run-entrypoint-shard.mjs platejs ${shard.cores}`,
    affected: platejsShardAffected(shard),
    key: [],
  })),
  {
    name: 'package-tests',
    lane: 'packages',
    partOf: [...PLATEJS_TEST_SHARD_NAMES],
    onlyAffectedFiles: true,
    cores: 2,
    private: true,
    run: 'node tooling/scripts/package-tests.mjs --skip-slow',
    readsRun: 'node tooling/scripts/package-tests.mjs --skip-slow --sample',
    key: [],
    affected: directPackageTestImporters,
  },
];

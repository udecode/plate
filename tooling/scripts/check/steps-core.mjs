import {
  PLATEJS_TEST_SHARD_NAMES,
  PLATEJS_TEST_SHARDS,
} from '../platejs-test-shards.mjs';
import {
  PLITE_BROWSER_SHARDS,
  shardAffected,
} from '../plite-browser-shards.mjs';
import { TEST_SLOW_SHARDS, testSlowShardOf } from '../test-slow-shards.mjs';
import {
  directPackageTestImporters,
  formatted,
  reachesTests,
  source,
  touches,
} from './affected.mjs';
import {
  buildBrowserSuiteMap,
  selectAffectedBrowserSuites,
} from './browser-suite-map.mjs';
import {
  isPackageCodeOrConfig,
  lintBaselineAffected,
  lintTypeAwareAffected,
  platejsShardAffected,
  platejsShardCommand,
  turboPackageTestCommand,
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
  'packages/platejs/src/test/crash-capsule.ts',
  'packages/platejs/src/test/physics.ts',
  'packages/playwright/src/',
  'tooling/e2e/playwright/',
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
  'tests/browser/ai-copilot-agent.spec.ts',
  'tests/browser/ink.spec.ts',
  'tests/browser/details-voids-callout.spec.ts',
  'tests/browser/find-selection-menus.spec.ts',
  'tests/browser/dnd-column-lock.spec.ts',
  'tests/browser/code-block.spec.ts',
  'tests/browser/ai-agent-and-webmcp.spec.ts',
  'tests/browser/table.spec.ts',
  'tests/browser/board.spec.ts',
  'tests/browser/showcase-demos.spec.ts',
  'tests/browser/pagination-toc.spec.ts',
  'tests/browser/media-docx.spec.ts',
  'tests/browser/styles-toolbars.spec.ts',
  'tests/browser/suggestion-review.spec.ts',
  'tests/browser/home-starters-create.spec.ts',
  'tests/browser/comment-discussion.spec.ts',
  'tests/browser/playground.spec.ts',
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
    cores: 8,
    reads: [
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/playwright/dist',
      'apps/www/.next',
      'apps/www/.source',
      'apps/www/.registry-build',
      'apps/plite/.next',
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
    quick: true,
    cores: 3,
    run: 'pnpm typecheck && node tooling/scripts/check-source-declaration-leaks.mjs',
    fix: 'Fix TypeScript errors or delete leaked .d.ts files under packages/*/src',
    invariant:
      'Workspace TypeScript compiles cleanly with no generated declarations leaked into package source.',
    affected: source,
    // typecheck.mjs cleans leftover .d.ts files under .turbo/entrypoint-types
    // before running bun check -b -i so stale declarations never mask edits.
    ignoredReads: [
      'packages/platejs/.turbo/entrypoint-types/',
      'packages/playwright/.turbo/entrypoint-types/',
    ],
    key: [],
    filesOnly: true,
  },
  {
    // tsc reads the route types in the ignored apps/plite/.next/types, so the
    // step clears stale route types and writes them from the app's source first.
    name: 'plite-app-typecheck',
    quick: true,
    holds: ['apps/plite/.next'],
    run: 'pnpm exec rimraf apps/plite/.next/types && pnpm --filter plite exec next typegen && pnpm --filter plite typecheck',
    fix: 'Fix TypeScript errors in apps/plite and rerun pnpm check plite-app-typecheck',
    invariant: 'apps/plite typechecks against fresh Next route types.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'plite-device-typecheck',
    quick: true,
    private: true,
    run: 'pnpm --filter plite typecheck:device',
    fix: 'Fix TypeScript errors in apps/plite device tests and rerun pnpm --filter plite typecheck:device',
    invariant: 'apps/plite device test harness typechecks cleanly.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'type-tests',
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
    cores: 6,
    holds: ['apps/www/.source'],
    private: true,
    run: 'pnpm test:fast',
    key: [],
    affected: reachesTests,
  },
  ...TEST_SLOW_SHARDS.map((shard) => ({
    name: shard.name,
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
  ...PLITE_BROWSER_SHARDS.map((shard) => ({
    name: shard.name,
    cores: 8,
    // Rebuilding Plate declarations during a shard invalidates its source snapshot.
    reads: ['packages/platejs/dist'],
    holds: ['packages/playwright/dist', 'apps/plite/.next', 'apps/plite/out'],
    private: true,
    run: `node apps/plite/scripts/run-plite-browser.mjs shard ${shard.name}`,
    optIn: '--browser',
    affected: shardAffected(shard),
    key: [],
  })),
  ...[
    {
      name: 'www-tokens-browser',
      cores: 4,
      run: `node apps/www/scripts/run-www-browser.mjs chromium --fully-parallel --workers=4 ${WWW_TOKENS_SPECS.join(' ')}`,
      files: wwwShardFiles('tokens'),
    },
    {
      name: 'www-focus-browser',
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
        'packages/platejs/src/subpaths/list/react/',
        'packages/platejs/src/subpaths/root/plugins.ts',
        'packages/platejs/src/react/index.ts',
      ],
    },
    {
      name: 'www-editor-browser',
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
    cores: shard.cores,
    private: true,
    run: platejsShardCommand(shard, shard.cores),
    scopedRun: `node tooling/scripts/run-entrypoint-shard.mjs platejs ${shard.cores}`,
    affected: platejsShardAffected(shard),
    key: [],
  })),
  {
    name: 'test-package-test',
    cores: 2,
    private: true,
    run: `${turboPackageTestCommand('@platejs/playwright', 2)} && pnpm --filter @platejs/playwright exec vitest run --config ./vitest.config.ts --project browser ../../tooling/device/device-query.browser.test.ts`,
    affected: (files) =>
      touches(
        'packages/playwright/',
        'tooling/device/',
        'tooling/entrypoints/',
        'tooling/config/bun-test-shard-preload.mjs',
        'tooling/scripts/bun-test-shard.mjs',
        'tooling/scripts/entrypoint-task-runner.mjs',
        'tooling/scripts/run-entrypoint-package-task.mjs',
        'tooling/scripts/run-entrypoint-task.mjs'
      )(files) || files.some((file) => isPackageCodeOrConfig('platejs')(file)),
    key: [],
  },
  {
    name: 'package-tests',
    partOf: [...PLATEJS_TEST_SHARD_NAMES, 'test-package-test'],
    onlyAffectedFiles: true,
    cores: 2,
    private: true,
    run: 'node tooling/scripts/package-tests.mjs --skip-slow',
    readsRun: 'node tooling/scripts/package-tests.mjs --skip-slow --sample',
    key: [],
    affected: directPackageTestImporters,
  },
];

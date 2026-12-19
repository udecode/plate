import {
  PLATEJS_TEST_SHARD_NAMES,
  PLATEJS_TEST_SHARDS,
} from '../platejs-test-shards.mjs';
import {
  PLITE_BROWSER_SHARDS,
  shardAffected,
} from '../plite-browser-shards.mjs';
import {
  PLITEJS_TEST_SHARD_NAMES,
  PLITEJS_TEST_SHARDS,
} from '../plitejs-test-shards.mjs';
import { TEST_SLOW_SHARDS, testSlowShardOf } from '../test-slow-shards.mjs';
import {
  directPackageTestImporters,
  formatted,
  reachesTests,
  runsScript,
  source,
  touches,
} from './affected.mjs';
import {
  isPackageCodeOrConfig,
  lintBaselineAffected,
  lintTypeAwareAffected,
  platejsShardAffected,
  platejsShardCommand,
  plitejsShardAffected,
  plitejsShardCommand,
  turboPackageTestCommand,
} from './targets.mjs';

const WWW_BROWSER_INFRA_FILES = [
  'apps/www/playwright.config.ts',
  'apps/www/scripts/run-www-browser.mjs',
  'apps/www/tests/browser/global-setup.ts',
  'tooling/scripts/shared-playwright-browser.mjs',
  'packages/test/src/playwright/',
];

const wwwScopedAffected = (entries) => {
  const infra = touches(...WWW_BROWSER_INFRA_FILES);
  const matchers = entries.map(({ files, spec }) => ({
    match: touches(`apps/www/${spec}`, ...files),
    spec,
  }));

  return (files, retargeted, versions) => {
    if (infra(files, retargeted, versions)) return true;

    const hit = matchers
      .filter(({ match }) => match(files, retargeted, versions))
      .map(({ spec }) => spec);

    return [...new Set(hit)].toSorted((a, b) => a.localeCompare(b));
  };
};

const WWW_EDITOR_BROWSER_ENTRIES = [
  {
    files: [
      'apps/www/src/registry/components/editor/font.tsx',
      'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/font-family-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/font-size-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/format-painter.tsx',
      'apps/www/src/registry/components/editor/format-painter-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/indent.tsx',
      'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/line-height.tsx',
      'apps/www/src/registry/components/editor/line-height-toolbar-button.tsx',
      'apps/www/src/registry/examples/indent-demo.tsx',
      'apps/www/src/registry/examples/line-height-demo.tsx',
      'packages/platejs/src/features/basic-styles/',
      'packages/platejs/src/features/indent/',
    ],
    spec: 'tests/browser/styles-toolbar.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/clear-formatting-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
      'apps/www/src/registry/components/editor/fixed-toolbar-buttons.tsx',
      'apps/www/tests/browser/fixed-toolbar-helpers.ts',
      'packages/platejs/src/features/basic-styles/',
    ],
    spec: 'tests/browser/clear-formatting.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/editor.tsx',
      'apps/www/src/registry/examples/editor-full-width.tsx',
    ],
    spec: 'tests/browser/regressions/editor-padding-click.spec.ts',
  },
  {
    files: [
      'apps/www/src/app/dev/node-selection-container/',
      'apps/www/src/registry/components/editor/editor.tsx',
      'packages/platejs/src/react/features/selection/',
      'packages/plitejs/src/react/hooks/use-node-selection',
    ],
    spec: 'tests/browser/regressions/node-selection-container.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/table.tsx',
      'apps/www/src/registry/components/editor/table-toolbar-button.tsx',
      'packages/platejs/src/features/table/',
      'packages/platejs/src/react/features/table/',
    ],
    spec: 'tests/browser/regressions/table-hover-horizontal-scroll.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/footnote.tsx',
      'packages/platejs/src/features/footnote/',
      'packages/platejs/src/react/features/footnote/',
    ],
    spec: 'tests/browser/regressions/footnote-reference-click-caret.spec.ts',
  },
  {
    files: [
      'apps/www/src/app/dev/ink-qa/',
      'apps/www/src/registry/components/editor/ink.tsx',
      'apps/www/src/registry/components/editor/ink-dock.tsx',
      'apps/www/src/registry/components/editor/ink-switch-toolbar-button.tsx',
      'apps/www/src/registry/examples/ink-demo.tsx',
      'packages/platejs/src/features/ink/',
      'packages/platejs/src/react/features/ink/',
    ],
    spec: 'tests/browser/regressions/ink-demo-regressions.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/artifact-sandbox.tsx',
      'apps/www/src/registry/examples/mcp-app-artifact-demo.tsx',
      'packages/platejs/src/mcp-apps/',
    ],
    spec: 'tests/browser/mcp-app-artifact.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/link.tsx',
      'apps/www/tests/browser/home-playground.ts',
      'packages/plitejs/src/react/editable/',
    ],
    spec: 'tests/browser/homepage-ime.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/date.tsx',
      'apps/www/src/registry/components/editor/dnd.tsx',
      'apps/www/src/registry/components/editor/equation.tsx',
      'apps/www/src/registry/components/editor/field.tsx',
      'apps/www/src/registry/components/editor/mention.tsx',
      'packages/platejs/src/features/dnd/',
      'packages/platejs/src/react/features/dnd/',
    ],
    spec: 'tests/browser/inline-void-drag.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/link.tsx',
      'apps/www/src/registry/components/editor/link-toolbar-button.tsx',
      'packages/platejs/src/features/link/',
      'packages/platejs/src/react/features/link/',
    ],
    spec: 'tests/browser/regressions/link-insert-exit.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/comment.tsx',
      'apps/www/src/registry/components/editor/comment-composer.tsx',
      'apps/www/src/registry/components/editor/discussion.tsx',
      'apps/www/src/registry/components/editor/discussion-popover.tsx',
      'apps/www/src/registry/components/editor/floating-discussion.tsx',
      'packages/plitejs/src/dom/plugin/dom-editor.ts',
      'packages/plitejs/src/dom/plugin/dom-root-runtime.ts',
      'packages/plitejs/src/react/components/editable-block-flow.tsx',
      'packages/plitejs/src/react/editable/editable-dom-runtime.ts',
    ],
    spec: 'tests/browser/comment-focus-retention.spec.ts',
  },
  {
    files: [
      'apps/www/src/components/command-menu.tsx',
      'apps/www/src/components/context/theme-provider.tsx',
      'apps/www/src/lib/is-editable-target.ts',
    ],
    spec: 'tests/browser/regressions/shadow-dom-shortcuts.spec.ts',
  },
];

const WWW_CLIPBOARD_BROWSER_ENTRIES = [
  {
    files: [
      'apps/www/src/registry/components/editor/link.tsx',
      'apps/www/src/registry/components/editor/link-toolbar-button.tsx',
      'apps/www/src/registry/examples/link-demo.tsx',
      'packages/platejs/src/features/link/',
      'packages/platejs/src/react/features/link/',
      'packages/platejs/src/vnext/interchange/url-policy.ts',
    ],
    spec: 'tests/browser/link-url-policy.spec.ts',
  },
  {
    files: [
      'apps/www/src/app/dev/clipboard-upload-proof/',
      'apps/www/src/registry/components/editor/upload.tsx',
      'apps/www/src/registry/components/editor/upload/',
      'packages/platejs/src/features/upload/',
    ],
    spec: 'tests/browser/clipboard-upload.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/upload.tsx',
      'apps/www/src/registry/components/editor/upload/',
      'packages/platejs/src/html/',
      'packages/platejs/src/vnext/interchange/',
      'packages/plitejs/src/dom/plugin/dom-clipboard-runtime.ts',
    ],
    spec: 'tests/browser/clipboard.spec.ts',
  },
  {
    files: [
      'apps/www/src/registry/components/editor/non-printing.tsx',
      'apps/www/src/registry/examples/non-printing-demo.tsx',
      'packages/platejs/src/features/non-printing/',
      'packages/platejs/src/react/features/non-printing/',
    ],
    spec: 'tests/browser/non-printing.spec.ts',
  },
];

export const steps = [
  {
    name: 'lint',
    quick: true,
    run: 'pnpm exec oxfmt --disable-nested-config --check .',
    fix: 'pnpm lint:fix',
    invariant:
      'Source, docs, and config files pass Oxfmt formatting (Oxlint runs once in lint-type-aware with all 694 untyped + typed rules).',
    affected: formatted,
    key: ['date'],
    filesOnly: true,
    standaloneLockfiles: true,
  },
  {
    name: 'lint-type-aware',
    cores: 4,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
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
    filesOnly: true,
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
    cores: 4,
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
    run: `pnpm test:slow --shard ${shard.id}`,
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
    holds: ['packages/test/dist', 'apps/plite/.next', 'apps/plite/out'],
    private: true,
    run: `pnpm --filter plite test:plite-browser:shard ${shard.name}`,
    optIn: '--browser',
    affected: shardAffected(shard),
    key: [],
  })),
  ...[
    {
      name: 'www-tokens-browser',
      cores: 2,
      run: 'pnpm --filter www test:www-browser:chromium tests/browser/suggestion-colors.spec.ts tests/browser/diff-and-cursor-colors.spec.ts tests/browser/dark-mode-chrome-contrast.spec.ts',
      files: [
        'apps/www/src/app/globals.css',
        'apps/www/src/registry/registry-styles.ts',
        'apps/www/src/registry/components/editor/',
        'apps/www/tests/browser/suggestion-colors.spec.ts',
        'apps/www/tests/browser/diff-and-cursor-colors.spec.ts',
        'apps/www/tests/browser/dark-mode-chrome-contrast.spec.ts',
      ],
    },
    {
      name: 'www-focus-browser',
      cores: 2,
      private: true,
      run: 'pnpm --filter www exec node scripts/run-www-browser.mjs chromium,firefox --fully-parallel --workers=2 tests/browser/regressions/ui-action-focus-continuity.spec.ts tests/browser/tabbable.spec.ts',
      fix: 'Fix editor/composer/slot/tabbable focus restoration in the failing UI control and rerun pnpm check www-focus-browser',
      invariant:
        'Activating editor-coupled controls (version-history Restore, discussion reply Submit, upload Cancel) and TabbableKit list/void Tab traversal preserves live focus across Chromium and Firefox without dropping to document.body.',
      files: [
        'apps/www/src/registry/components/editor/comment.tsx',
        'apps/www/src/registry/components/editor/discussion.tsx',
        'apps/www/src/registry/components/editor/tabbable.tsx',
        'apps/www/src/registry/components/editor/upload.tsx',
        'apps/www/src/registry/examples/discussion-demo.tsx',
        'apps/www/src/registry/examples/tabbable-demo.tsx',
        'apps/www/src/registry/examples/upload-demo.tsx',
        'apps/www/src/registry/examples/version-history-demo.tsx',
        'apps/www/tests/browser/regressions/ui-action-focus-continuity.spec.ts',
        'apps/www/tests/browser/tabbable.spec.ts',
        'packages/platejs/src/tabbable/',
      ],
    },
    {
      name: 'www-mobile-browser',
      cores: 2,
      private: true,
      run: 'pnpm --filter www exec node scripts/run-www-browser.mjs chromium --fully-parallel --workers=2 tests/browser/regressions/mobile-viewport-overflow-invariants.spec.ts tests/browser/regressions/mobile-keyboard-toolbar-invariants.spec.ts',
      fix: 'Fix horizontal overflow, control clipping, or mobile keyboard toolbar menu/gesture regressions at 390px/411px and rerun pnpm check www-mobile-browser',
      invariant:
        'Guarded mobile surfaces (/docs/ink, /blocks/ink-demo, /docs/examples/html-export, /docs/installation, /docs/markdown, /docs/pagination, /blocks/pagination-demo, /blocks/playground) keep zero horizontal page overflow, unclipped controls, readable previews, >= 24px export margins, upward visualViewport-safe keyboard menus, single-line Turn into items, and vertically isolated toolbar touch swipes at 390px/411px.',
      files: [
        'apps/www/src/components/code-block-command.tsx',
        'apps/www/src/components/demo-hosts/pagination-host.tsx',
        'apps/www/src/components/ui/alert.tsx',
        'apps/www/src/registry/blocks/html-export/page.tsx',
        'apps/www/src/registry/components/editor/document-tabs.tsx',
        'apps/www/src/registry/components/editor/editor-static.tsx',
        'apps/www/src/registry/components/editor/floating-toolbar-buttons.tsx',
        'apps/www/src/registry/components/editor/floating-toolbar.tsx',
        'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
        'apps/www/src/registry/components/editor/ink-dock.tsx',
        'apps/www/src/registry/components/editor/page-chrome.tsx',
        'apps/www/src/registry/components/editor/toolbar-overlay.tsx',
        'apps/www/src/registry/components/editor/turn-into-toolbar-button.tsx',
        'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
        'apps/www/src/registry/examples/pagination-demo.tsx',
        'apps/www/tests/browser/regressions/mobile-keyboard-toolbar-invariants.spec.ts',
        'apps/www/tests/browser/regressions/mobile-viewport-overflow-invariants.spec.ts',
        'patches/@ui-sdk__core@0.1.0-beta.24.patch',
      ],
    },
    {
      name: 'www-list-browser',
      cores: 2,
      private: true,
      run: 'pnpm --filter www test:www-browser:chromium tests/browser/list-keys.spec.ts',
      fix: 'Fix list UI, task checkbox alignment, or list keyboard/preset behavior and rerun pnpm check www-list-browser',
      invariant:
        'List keyboard, drag/drop, preset toolbar, and task checkbox vertical alignment across paragraph, heading, blockquote, code block, and deck hosts hold in real Chromium.',
      files: [
        'apps/www/src/registry/components/editor/block-list.tsx',
        'apps/www/src/registry/components/editor/block-list-static.tsx',
        'apps/www/src/registry/components/editor/dnd.tsx',
        'apps/www/src/registry/components/editor/fixed-toolbar.tsx',
        'apps/www/src/registry/components/editor/floating-toolbar.tsx',
        'apps/www/src/registry/components/editor/list.tsx',
        'apps/www/src/registry/components/editor/list-static.tsx',
        'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
        'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
        'apps/www/src/registry/components/editor/procedure-runner.tsx',
        'apps/www/src/registry/components/editor/paragraph.tsx',
        'apps/www/src/registry/components/editor/paragraph-static.tsx',
        'apps/www/src/registry/components/editor/heading.tsx',
        'apps/www/src/registry/components/editor/heading-static.tsx',
        'apps/www/src/registry/components/editor/blockquote.tsx',
        'apps/www/src/registry/components/editor/blockquote-static.tsx',
        'apps/www/src/registry/components/editor/code-block.tsx',
        'apps/www/src/registry/components/editor/code-block-static.tsx',
        'apps/www/tests/browser/list-keys.spec.ts',
        'packages/platejs/src/features/list/',
        'packages/platejs/src/react/features/list/',
      ],
    },
    {
      name: 'www-editor-browser',
      cores: 4,
      private: true,
      run: `pnpm --filter www exec node scripts/run-www-browser.mjs chromium --fully-parallel --workers=4 ${WWW_EDITOR_BROWSER_ENTRIES.map((entry) => entry.spec).join(' ')}`,
      scopedRun:
        'pnpm --filter www exec node scripts/run-www-browser.mjs chromium --fully-parallel --workers=4',
      fix: 'Fix the failing Plate UI assembly behavior (styles toolbar, clear formatting, editor padding, node selection marquee, table hover scroll, footnote click, Ink draw mode, MCP artifact sandbox, homepage IME, inline void drag, link insert exit, or comment focus retention) and rerun pnpm check www-editor-browser',
      invariant:
        'Core non-clipboard Plate UI assembly specs (styles toolbar, clear formatting, padding click, marquee selection, table hover overflow, footnote focus/caret, Ink draw mode, MCP sandbox iframe, homepage IME, inline void drag, link insert exit, and comment focus retention) stay green in real Chromium with per-domain scoped runs.',
      affected: wwwScopedAffected(WWW_EDITOR_BROWSER_ENTRIES),
    },
    {
      name: 'www-clipboard-browser',
      cores: 2,
      private: true,
      run: `pnpm --filter www exec node scripts/run-www-browser.mjs chromium --workers=1 ${WWW_CLIPBOARD_BROWSER_ENTRIES.map((entry) => entry.spec).join(' ')}`,
      scopedRun:
        'pnpm --filter www exec node scripts/run-www-browser.mjs chromium --workers=1',
      fix: 'Fix the failing clipboard, upload paste, link URL policy, or non-printing copy/paste UI behavior and rerun pnpm check www-clipboard-browser',
      invariant:
        'Clipboard-sensitive Plate UI assembly specs (link URL policy, clipboard upload, HTML clipboard paste, and non-printing copy/paste) stay green serially in real Chromium without cross-worker OS clipboard interference.',
      affected: wwwScopedAffected(WWW_CLIPBOARD_BROWSER_ENTRIES),
    },
  ].map(({ affected, files = [], ...step }) => ({
    ...step,
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source-dev',
      'apps/www/.next',
      'apps/www/.next-plite-browser',
      'packages/plitejs/dist',
      'packages/platejs/dist',
    ],
    optIn: '--browser',
    affected:
      affected ??
      touches(
        'apps/www/playwright.config.ts',
        'apps/www/scripts/run-www-browser.mjs',
        'apps/www/tests/browser/global-setup.ts',
        'tooling/scripts/shared-playwright-browser.mjs',
        ...files
      ),
    key: [],
  })),
  ...PLITEJS_TEST_SHARDS.map((shard) => ({
    name: shard.name,
    cores: shard.cores,
    private: true,
    run: plitejsShardCommand(shard, shard.cores),
    ...(shard.vitestShard
      ? {}
      : {
          scopedRun: `node tooling/scripts/run-entrypoint-shard.mjs plitejs ${shard.cores}`,
        }),
    affected: plitejsShardAffected(shard),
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
    run: turboPackageTestCommand('@platejs/test', 2),
    affected: (files) =>
      touches(
        'packages/test/',
        'tooling/entrypoints/',
        'tooling/scripts/run-entrypoint-package-task.mjs',
        'tooling/scripts/run-entrypoint-task.mjs'
      )(files) ||
      files.some(
        (file) =>
          isPackageCodeOrConfig('platejs')(file) ||
          isPackageCodeOrConfig('plitejs')(file)
      ),
    key: [],
  },
  {
    name: 'package-tests',
    land: true,
    partOf: [
      ...PLITEJS_TEST_SHARD_NAMES,
      ...PLATEJS_TEST_SHARD_NAMES,
      'test-package-test',
    ],
    onlyAffectedFiles: true,
    cores: 2,
    private: true,
    run: 'node tooling/scripts/package-tests.mjs --skip-slow',
    readsRun: 'node tooling/scripts/package-tests.mjs --skip-slow --sample',
    key: [],
    affected: directPackageTestImporters,
  },
  {
    name: 'authored-order',
    cores: 4,
    private: true,
    optIn: '--audit',
    run: 'pnpm check:authored-order',
    light: 'pnpm check:authored-order --light',
    invariant:
      'Admissible decision orders on pending authored changes converge to batch decide, including spare records and peer reloads.',
    fix: "Fix authored decision order in packages/plitejs/src/authored/; debug with pnpm check:authored-order --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/authored-decision-order.ts',
      'packages/plitejs/scripts/',
      'packages/plitejs/test/',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
];

import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SPEC_PATTERN = /\.(?:spec|test)\.tsx?$/u;
const PLITE_BROWSER_ROOT = 'apps/plite/tests/plite-browser';
const APP_PREFIX = 'apps/plite/';

const SHARED_BROWSER_PREFIXES = [
  'apps/plite/next.config.ts',
  'apps/plite/package.json',
  'apps/plite/playwright.config.ts',
  'apps/plite/public/',
  'apps/plite/scripts/',
  'apps/plite/src/app/examples/plite/[example]/',
  'apps/plite/src/app/examples/plite/_examples/bounded-number-input.tsx',
  'apps/plite/src/app/examples/plite/_examples/components/',
  'apps/plite/src/app/examples/plite/_examples/custom-types.d.ts',
  'apps/plite/src/app/examples/plite/_examples/mark-utils.ts',
  'apps/plite/src/app/examples/plite/_examples/query-controls.ts',
  'apps/plite/src/app/examples/plite/_examples/utils/',
  'apps/plite/src/app/examples/plite/page.tsx',
  'apps/plite/src/app/examples/plite/plite-example-loaders.tsx',
  'apps/plite/src/app/examples/plite/plite-example-registry.ts',
  'apps/plite/src/app/examples/plite/plite-example-styles.css',
  'apps/plite/src/app/layout.tsx',
  'apps/plite/src/app/page.tsx',
  'apps/plite/src/components/',
  'apps/plite/src/lib/',
  'apps/plite/tsconfig.json',
  'apps/plite/tests/plite-browser/global-setup.ts',
  'apps/www/package.json',
  'apps/www/postcss.config.js',
  'apps/www/src/app/globals.css',
  'apps/www/src/lib/failInvariant.ts',
  'apps/www/src/components/icons.tsx',
  'apps/www/src/components/preview-dev-overlay-styles.tsx',
  'apps/www/src/components/site-registry/',
  'apps/www/src/components/themed-syntax-highlighter.tsx',
  'apps/www/src/components/ui/',
  'apps/www/src/hooks/use-copy-to-clipboard.ts',
  'apps/www/src/hooks/use-mobile.ts',
  'apps/www/src/lib/plate-registry-styles.ts',
  'apps/www/src/lib/utils.ts',
  'apps/www/src/registry/bases/radix/dropdown-menu.tsx',
  'apps/www/src/registry/components/editor/',
  'apps/www/src/registry/hooks/use-mounted.ts',
  'apps/www/src/registry/lib/inline-suggestion.ts',
  'apps/www/src/registry/styles/preview-style-classes.css',
  'apps/www/src/types/',
  'apps/www/src/utils/cn.ts',
  'packages/platejs/src/test/browser-handle.ts',
  'packages/platejs/src/test/browser-handle/',
  'packages/platejs/src/test/crash-capsule.ts',
  'packages/platejs/src/test/physics.ts',
  'packages/playwright/package.json',
  'packages/playwright/src/',
  'tooling/e2e/playwright/',
  'tooling/entrypoints/',
  'tooling/scripts/plite-browser-shards.mjs',
  'tooling/scripts/run-bounded-process.mjs',
  'tooling/scripts/shared-playwright-browser.mjs',
  'tooling/scripts/shared-playwright-browser/',
  'tooling/scripts/shared-playwright-global-setup.mjs',
];

const PLATE_CORE_ENGINE_PREFIXES = [
  'packages/platejs/src/core/',
  'packages/platejs/src/dom/',
  'packages/platejs/src/history/',
  'packages/platejs/src/react/',
  'packages/platejs/src/subpaths/decorations/react/',
  'packages/platejs/src/subpaths/editor/react/',
  'packages/platejs/src/subpaths/roots/',
  'packages/platejs/src/subpaths/anchors/react/',
  'packages/platejs/src/subpaths/foreign-surface/react/',
  'packages/platejs/src/subpaths/roots/react/',
  'packages/platejs/src/subpaths/store/react/',
  'packages/platejs/src/subpaths/root/',
];

const PLATE_SHARED_RUNTIME_PREFIXES = [
  'packages/platejs/package.json',
  'packages/platejs/src/compiler/',
  ...PLATE_CORE_ENGINE_PREFIXES,
  'packages/platejs/src/test/',
];

const PLATE_LAYOUT_ONLY_PREFIXES = [
  'packages/platejs/src/pagination/',
  'packages/platejs/src/subpaths/pagination/',
  'packages/platejs/src/subpaths/virtualized/react/',
];

const matchesPrefix = (file, prefix) =>
  prefix.endsWith('/')
    ? file.startsWith(prefix)
    : file === prefix ||
      file.startsWith(`${prefix}.`) ||
      file.startsWith(`${prefix}/`);

const isTestOrProse = (file) =>
  /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file) ||
  /\.(?:md|mdc|tsv)$/u.test(file);

const isPlateCoreSource = (file) =>
  !isTestOrProse(file) &&
  PLATE_CORE_ENGINE_PREFIXES.some((prefix) => matchesPrefix(file, prefix));

const isPlateSource = (file) =>
  file.startsWith('packages/platejs/') &&
  !file.startsWith('packages/platejs/test/') &&
  !file.startsWith('packages/platejs/type-tests/') &&
  !isTestOrProse(file);

export const PLITE_BROWSER_SHARDS = Object.freeze([
  Object.freeze({
    areas: ['apps/plite', 'packages/platejs'],
    name: 'plite-browser-editing',
    owns: [
      'apps/plite/src/app/dev/foreign-surface-bridge/',
      'apps/plite/src/app/focus-blur/',
      'apps/plite/src/app/mobile-lab/',
      'apps/plite/src/app/examples/plite/_examples/content-completion',
      'apps/plite/src/app/examples/plite/_examples/custom-placeholder',
      'apps/plite/src/app/examples/plite/_examples/document-state',
      'apps/plite/src/app/examples/plite/_examples/dom-coverage-boundaries',
      'apps/plite/src/app/examples/plite/_examples/dom-integrity',
      'apps/plite/src/app/examples/plite/_examples/external-text',
      'apps/plite/src/app/examples/plite/_examples/focus-render',
      'apps/plite/src/app/examples/plite/_examples/markdown-preview',
      'apps/plite/src/app/examples/plite/_examples/markdown-shortcuts',
      'apps/plite/src/app/examples/plite/_examples/paste-html',
      'apps/plite/src/app/examples/plite/_examples/plaintext',
      'apps/plite/src/app/examples/plite/_examples/read-only',
      'apps/plite/src/app/examples/plite/_examples/render-contract',
      'apps/plite/src/app/examples/plite/_examples/richtext',
      'apps/plite/src/app/examples/plite/_examples/schema-reconfiguration',
      'apps/plite/src/app/examples/plite/_examples/unknown-preserve',
      ...PLATE_SHARED_RUNTIME_PREFIXES,
    ],
    projectSpecs: Object.freeze({
      'mobile-webkit': Object.freeze([
        'tests/plite-browser/donor/examples/mobile-input-proxy.test.ts',
      ]),
    }),
    specs: [
      'tests/plite-browser/android-bold-undo-autocorrect.spec.ts',
      'tests/plite-browser/android-ime-cross-block-scroll.spec.ts',
      'tests/plite-browser/android-undo-stack-drain.spec.ts',
      'tests/plite-browser/content-completion.spec.ts',
      'tests/plite-browser/focus-blur.test.ts',
      'tests/plite-browser/foreign-surface-bridge.test.ts',
      'tests/plite-browser/mobile-lab.test.ts',
      'tests/plite-browser/plite-example-base-styles.spec.ts',
      'tests/plite-browser/plite-examples.spec.ts',
      'tests/plite-browser/plite-richtext-align.spec.ts',
      'tests/plite-browser/render-contract.spec.ts',
      'tests/plite-browser/unknown-preserve.spec.ts',
      'tests/plite-browser/donor/examples/document-state.test.ts',
      'tests/plite-browser/donor/examples/dom-coverage-boundaries.test.ts',
      'tests/plite-browser/donor/examples/dom-integrity.test.ts',
      'tests/plite-browser/donor/examples/example-navigation.test.ts',
      'tests/plite-browser/donor/examples/external-text.test.ts',
      'tests/plite-browser/donor/examples/focus-render.test.ts',
      'tests/plite-browser/donor/examples/markdown-preview.test.ts',
      'tests/plite-browser/donor/examples/markdown-shortcuts.test.ts',
      'tests/plite-browser/donor/examples/mobile-input-proxy.test.ts',
      'tests/plite-browser/donor/examples/navigation-bidi.test.ts',
      'tests/plite-browser/donor/examples/paste-html.test.ts',
      'tests/plite-browser/donor/examples/placeholder.test.ts',
      'tests/plite-browser/donor/examples/plaintext.test.ts',
      'tests/plite-browser/donor/examples/query-controls.test.ts',
      'tests/plite-browser/donor/examples/read-only.test.ts',
      'tests/plite-browser/donor/examples/richtext.test.ts',
      'tests/plite-browser/donor/examples/schema-reconfiguration.test.ts',
      'tests/plite-browser/donor/examples/visual-native-selection-smoke.test.ts',
    ],
  }),
  Object.freeze({
    areas: ['apps/plite', 'packages/platejs'],
    name: 'plite-browser-elements',
    owns: [
      'apps/plite/src/app/examples/plite/_examples/check-lists',
      'apps/plite/src/app/examples/plite/_examples/code-highlighting',
      'apps/plite/src/app/examples/plite/_examples/cross-editor-drag',
      'apps/plite/src/app/examples/plite/_examples/decorations-async',
      'apps/plite/src/app/examples/plite/_examples/editable-voids',
      'apps/plite/src/app/examples/plite/_examples/embeds',
      'apps/plite/src/app/examples/plite/_examples/hovering-toolbar',
      'apps/plite/src/app/examples/plite/_examples/iframe',
      'apps/plite/src/app/examples/plite/_examples/images',
      'apps/plite/src/app/examples/plite/_examples/inline-void-drag',
      'apps/plite/src/app/examples/plite/_examples/inlines',
      'apps/plite/src/app/examples/plite/_examples/linting',
      'apps/plite/src/app/examples/plite/_examples/mentions',
      'apps/plite/src/app/examples/plite/_examples/search-highlighting',
      'apps/plite/src/app/examples/plite/_examples/shadow-dom',
      'apps/plite/src/app/examples/plite/_examples/styling',
      'apps/plite/src/app/examples/plite/_examples/widget-replace-decorations',
    ],
    specs: [
      'tests/plite-browser/inline-void-drag.spec.ts',
      'tests/plite-browser/linting-apply-fix-focus.spec.ts',
      'tests/plite-browser/widget-replace-decorations.spec.ts',
      'tests/plite-browser/donor/examples/check-lists.test.ts',
      'tests/plite-browser/donor/examples/code-highlighting.test.ts',
      'tests/plite-browser/donor/examples/cross-editor-drag.test.ts',
      'tests/plite-browser/donor/examples/decorations-async.test.ts',
      'tests/plite-browser/donor/examples/editable-voids-child-root.test.ts',
      'tests/plite-browser/donor/examples/editable-voids-composition.test.ts',
      'tests/plite-browser/donor/examples/editable-voids-input-control.test.ts',
      'tests/plite-browser/donor/examples/editable-voids-navigation.test.ts',
      'tests/plite-browser/donor/examples/editable-voids-selection.test.ts',
      'tests/plite-browser/donor/examples/editable-voids.test.ts',
      'tests/plite-browser/donor/examples/embeds.test.ts',
      'tests/plite-browser/donor/examples/hovering-toolbar.test.ts',
      'tests/plite-browser/donor/examples/iframe.test.ts',
      'tests/plite-browser/donor/examples/images.test.ts',
      'tests/plite-browser/donor/examples/inlines-clipboard.test.ts',
      'tests/plite-browser/donor/examples/inlines-deletion.test.ts',
      'tests/plite-browser/donor/examples/inlines-editing.test.ts',
      'tests/plite-browser/donor/examples/inlines-readonly.test.ts',
      'tests/plite-browser/donor/examples/inlines-selection.test.ts',
      'tests/plite-browser/donor/examples/inlines.test.ts',
      'tests/plite-browser/donor/examples/linting.test.ts',
      'tests/plite-browser/donor/examples/mentions-clipboard.test.ts',
      'tests/plite-browser/donor/examples/mentions-composition-range.test.ts',
      'tests/plite-browser/donor/examples/mentions-composition.test.ts',
      'tests/plite-browser/donor/examples/mentions-navigation.test.ts',
      'tests/plite-browser/donor/examples/mentions.test.ts',
      'tests/plite-browser/donor/examples/search-highlighting.test.ts',
      'tests/plite-browser/donor/examples/shadow-dom.test.ts',
      'tests/plite-browser/donor/examples/styling.test.ts',
    ],
  }),
  Object.freeze({
    areas: ['apps/plite', 'packages/platejs'],
    name: 'plite-browser-authored-sync',
    owns: [
      'apps/plite/src/app/dev/root-chrome-copies/',
      'apps/plite/src/app/dev/set-root-selection/',
      'apps/plite/src/app/dev/sync-m3/',
      'apps/plite/src/app/dev/view-focus-chain/',
      'apps/plite/src/app/suggestion-first-paint/',
      'apps/plite/tests/plite-browser/sync-m3-host-daemon.ts',
      'apps/plite/tests/plite-browser/sync-m3-hosts.ts',
      'apps/plite/tests/plite-browser/sync-m3-worker.ts',
      'apps/plite/src/app/examples/plite/_examples/authored-changes',
      'apps/plite/src/app/examples/plite/_examples/comment-mode',
      'apps/plite/src/app/examples/plite/_examples/multi-root-document',
      'apps/plite/src/app/examples/plite/_examples/persistent-annotation-anchors',
      'apps/plite/src/app/examples/plite/_examples/sync-collaboration',
      'apps/plite/src/app/examples/plite/_examples/synced-blocks',
      'benchmarks/editor/benchmarks/data/native-authored-changes/',
      'packages/platejs/src/authored/',
      'packages/platejs/src/diff/',
      'packages/platejs/src/features/table/',
      'packages/platejs/src/subpaths/authored/',
      'packages/platejs/src/subpaths/code-block-codemirror/',
      'packages/platejs/src/subpaths/sync/',
      'packages/platejs/src/sync/',
      ...PLATE_SHARED_RUNTIME_PREFIXES,
    ],
    specs: [
      'tests/plite-browser/authored-changes-codemirror-caret.spec.ts',
      'tests/plite-browser/authored-changes.spec.ts',
      'tests/plite-browser/authored-pending-join-emptied-line.spec.ts',
      'tests/plite-browser/collaboration-undo-concurrent-tie.spec.ts',
      'tests/plite-browser/root-chrome-copies.test.ts',
      'tests/plite-browser/set-root-selection.spec.ts',
      'tests/plite-browser/suggestion-first-paint.spec.ts',
      'tests/plite-browser/sync-m3.spec.ts',
      'tests/plite-browser/view-focus-chain.test.ts',
      'tests/plite-browser/donor/examples/comment-mode.test.ts',
      'tests/plite-browser/donor/examples/multi-root-document.test.ts',
      'tests/plite-browser/donor/examples/persistent-annotation-anchors.test.ts',
      'tests/plite-browser/donor/examples/sync-collaboration.test.ts',
      'tests/plite-browser/donor/examples/synced-blocks.test.ts',
    ],
  }),
  Object.freeze({
    areas: ['apps/plite', 'packages/platejs'],
    name: 'plite-browser-layout-scale',
    owns: [
      'apps/plite/src/app/dev/pagination-plate-timing/',
      'apps/plite/tests/plite-browser/donor/stress/',
      'apps/plite/src/app/examples/plite/_examples/forced-layout',
      'apps/plite/src/app/examples/plite/_examples/hidden-content-blocks',
      'apps/plite/src/app/examples/plite/_examples/huge-document',
      'apps/plite/src/app/examples/plite/_examples/pagination',
      'apps/plite/src/app/examples/plite/_examples/tables',
      'packages/platejs/src/features/table/',
      'packages/platejs/src/pagination/',
      'packages/platejs/src/subpaths/pagination/',
      'packages/platejs/src/subpaths/virtualized/react/',
      ...PLATE_SHARED_RUNTIME_PREFIXES,
    ],
    specs: [
      'tests/plite-browser/donor/examples/forced-layout.test.ts',
      'tests/plite-browser/donor/examples/hidden-content-blocks.test.ts',
      'tests/plite-browser/donor/examples/huge-document.test.ts',
      'tests/plite-browser/donor/examples/pagination.test.ts',
      'tests/plite-browser/donor/examples/tables.test.ts',
      'tests/plite-browser/donor/stress/generated-editing.test.ts',
      'tests/plite-browser/donor/stress/random-walk.test.ts',
    ],
  }),
  Object.freeze({
    areas: ['apps/plite', 'packages/platejs'],
    name: 'plite-browser-board',
    owns: [
      'apps/plite/src/app/dev/board/',
      'apps/plite/src/app/dev/board-scale/',
      'apps/plite/src/app/dev/range-anchors/',
      'apps/plite/src/app/runtime-entrypoints/',
      'apps/plite/src/board-scale/',
      'apps/plite/src/runtime-entrypoint-proof.generated.ts',
      'apps/plite/src/app/examples/plite/_examples/collaboration-demo',
      'apps/plite/src/app/examples/plite/_examples/plate-dnd-cross-editor',
      'apps/plite/src/app/examples/plite/_examples/plate-schema-descriptors',
      'apps/www/src/registry/examples/collaboration-demo.tsx',
      'packages/platejs/src/authored/',
      'packages/platejs/src/sync/',
    ],
    plateAllSources: true,
    specs: [
      'tests/plite-browser/android-touch-dnd.spec.ts',
      'tests/plite-browser/board-clipboard.spec.ts',
      'tests/plite-browser/board-page-arrows.spec.ts',
      'tests/plite-browser/board-page-editing.spec.ts',
      'tests/plite-browser/board-page-frames-ink.spec.ts',
      'tests/plite-browser/board-page-selection.spec.ts',
      'tests/plite-browser/board-page-shapes.spec.ts',
      'tests/plite-browser/board-page.spec.ts',
      'tests/plite-browser/ios-cross-editor-drag.spec.ts',
      'tests/plite-browser/plain-text-paste-leading-space.spec.ts',
      'tests/plite-browser/range-and-line-anchors.spec.ts',
      'tests/plite-browser/runtime-entrypoints.test.ts',
      'tests/plite-browser/donor/examples/collaboration-demo.test.ts',
      'tests/plite-browser/donor/examples/plate-dnd-cross-editor.test.ts',
      'tests/plite-browser/donor/examples/plate-schema-descriptors.test.ts',
    ],
  }),
]);

export const PLITE_BROWSER_OPT_IN_SPECS = Object.freeze([
  Object.freeze({
    env: 'PLITE_AUTHORED_MOUNTED_PERFORMANCE',
    spec: 'tests/plite-browser/authored-mounted-performance.spec.ts',
    why: 'Run explicitly by benchmarks/editor/benchmarks/plite-authored-mounted-benchmark.ts.',
  }),
  Object.freeze({
    env: 'PLITE_AUTHORED_PERFORMANCE',
    spec: 'tests/plite-browser/authored-performance.spec.ts',
    why: 'Run explicitly by benchmarks/editor/benchmarks/plite-authored-typing-benchmark.ts.',
  }),
  Object.freeze({
    env: 'PLITE_BOARD_SCALE_JOB',
    spec: 'tests/plite-browser/board-scale.spec.ts',
    why: 'Run explicitly by apps/plite/src/board-scale/browser-lane.mjs.',
  }),
  Object.freeze({
    env: 'PLITE_IME_COST',
    spec: 'tests/plite-browser/ime-cost.spec.ts',
    why: 'Run explicitly as an Android-path IME CPU cost probe.',
  }),
  Object.freeze({
    env: 'STRESS_REPLAY',
    spec: 'tests/plite-browser/donor/stress/replay.test.ts',
    why: 'Run explicitly to replay a recorded stress artifact.',
  }),
]);

export const PLITE_BROWSER_SHARD_NAMES = Object.freeze(
  PLITE_BROWSER_SHARDS.map((shard) => shard.name)
);

const shardsByName = new Map(
  PLITE_BROWSER_SHARDS.map((shard) => [shard.name, shard])
);

export const getPliteBrowserShard = (name) => shardsByName.get(name) ?? null;

export const getPliteBrowserShardRuns = (
  shard,
  { extraSelectors = [], platform = process.platform } = {}
) => {
  const projectBySpec = new Map();
  for (const [project, specs] of Object.entries(shard.projectSpecs ?? {})) {
    for (const spec of specs) {
      projectBySpec.set(spec, project);
    }
  }

  const normalizeSelectorSpec = (selector) =>
    selector
      .replace(/^\.\//u, '')
      .replace(/^apps\/plite\//u, '')
      .split(':')[0];

  const grouped = new Map();
  const add = (project, selector) => {
    if (project === 'mobile-webkit' && platform !== 'darwin') return;
    if (!grouped.has(project)) grouped.set(project, []);
    grouped.get(project).push(selector);
  };

  if (extraSelectors.length > 0) {
    for (const selector of extraSelectors) {
      const matchedProject =
        projectBySpec.get(normalizeSelectorSpec(selector)) ?? 'chromium';
      add(matchedProject, selector);
    }
  } else {
    for (const spec of shard.specs) {
      add(projectBySpec.get(spec) ?? 'chromium', spec);
    }
  }

  return [...grouped.entries()].map(([project, specs]) => ({
    project,
    specs,
  }));
};

export const isPliteBrowserStep = (name) =>
  name === 'plite-browser' || shardsByName.has(name);

export const shardAffected = (shard) => {
  const specFiles = new Set(shard.specs.map((spec) => `${APP_PREFIX}${spec}`));
  return (files) =>
    files.some((file) => {
      if (specFiles.has(file)) return true;
      if (
        SHARED_BROWSER_PREFIXES.some((prefix) => matchesPrefix(file, prefix))
      ) {
        return true;
      }
      if (
        PLATE_LAYOUT_ONLY_PREFIXES.some((prefix) => file.startsWith(prefix))
      ) {
        return shard.name === 'plite-browser-layout-scale';
      }
      if (isPlateCoreSource(file)) return true;
      if (shard.plateAllSources && isPlateSource(file)) return true;
      return shard.owns.some((prefix) => matchesPrefix(file, prefix));
    });
};

export const listPliteBrowserSpecs = (repoRoot) => {
  const browserRoot = join(repoRoot, PLITE_BROWSER_ROOT);
  if (!existsSync(browserRoot)) return [];
  const specs = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && SPEC_PATTERN.test(entry.name)) {
        specs.push(
          relative(join(repoRoot, 'apps/plite'), fullPath).replaceAll('\\', '/')
        );
      }
    }
  };
  walk(browserRoot);
  return specs.sort((a, b) => a.localeCompare(b));
};

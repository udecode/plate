import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getWorkspaceSourceEntries } from '../../config/workspace-source-entries.mjs';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);

let cachedPublicImportSmokeEntries;
const getPublicImportSmokeEntries = () => {
  if (!cachedPublicImportSmokeEntries) {
    cachedPublicImportSmokeEntries = [
      ...new Set(
        getWorkspaceSourceEntries(repoRoot)
          .filter(
            ({ specifier }) =>
              specifier === 'platejs' ||
              specifier.startsWith('platejs/') ||
              specifier === '@platejs/playwright' ||
              specifier.startsWith('@platejs/playwright/')
          )
          .map(({ sourceEntry }) =>
            path.relative(repoRoot, sourceEntry).split(path.sep).join('/')
          )
      ),
    ].sort((left, right) => left.localeCompare(right, 'en'));
  }
  return cachedPublicImportSmokeEntries;
};

// What a module that tests load reaches without an import the generator can
// walk. `reads` lists the files it reads. `runs` lists the modules it runs in a
// child process, imports by a computed path, or hands to a test runner or the
// TypeScript compiler, and the generator walks their imports too. A string says
// why the module reaches no repository file. Globs are relative to the
// repository root.
export const testModuleEffects = {
  'benchmarks/slate-v2/donor/shared/stats.mjs':
    'writes the benchmark summary to the path its caller names',
  'config/plite-source-aliases.ts':
    'points package imports at their source files, which the trace records as they load',
  'config/workspace-source-entries.mjs': {
    reads: [
      'packages/*/package.json',
      'packages/platejs/scripts/subpath-source-map.json',
    ],
  },
  'packages/platejs/src/docx/html/cleanWordHtml.whitespace.spec.ts': {
    reads: [
      'packages/platejs/src/docx/html/docx-cleaner/__tests__/input/*.html',
      'packages/platejs/src/docx/html/docx-cleaner/__tests__/output/*.html',
    ],
  },
  'packages/platejs/src/docx/paste/lib/WordPastePlugin.spec.ts': {
    reads: [
      'packages/platejs/src/docx/html/docx-cleaner/__tests__/input/*.html',
    ],
  },
  'packages/platejs/src/docx/import/lib/importDocx.spec.tsx': {
    reads: ['apps/www/src/__tests__/package-integration/docx/*.docx'],
  },
  'packages/platejs/src/docx/import/lib/numbering/importDocxNumbering.spec.ts':
    { reads: ['apps/www/src/__tests__/package-integration/docx/*.docx'] },
  ...Object.fromEntries(
    [
      'compiler',
      'htmlBrowserBackend.internal',
      'htmlLimits.internal',
      'transfer',
    ].map((module) => [
      `packages/platejs/src/html/${module}.ts`,
      {
        runs: [
          'packages/platejs/src/html/browser-platform.ts',
          'packages/platejs/src/html/platform.ts',
        ],
      },
    ])
  ),
  'packages/platejs/src/html/server/index.ts':
    'loads linkedom from node_modules through createRequire',
  'packages/platejs/src/lib/plugin/definePlugin.spec.ts': {
    reads: [
      'packages/platejs/scripts/subpath-source-map.json',
      'packages/platejs/tsconfig.json',
    ],
    get runs() {
      return getPublicImportSmokeEntries();
    },
  },
  'packages/platejs/src/lib/plugins/html/htmlBrowserBackend.spec.ts': {
    runs: ['packages/platejs/src/html/index.ts'],
  },
  'packages/platejs/src/markdown/lib/internal/markdownPeers.node.internal.ts':
    'loads remark-parse, remark-stringify, and unified from node_modules through createRequire',
  'packages/platejs/src/markdown/lib/internal/markdownPeers.spec.ts': {
    runs: [
      'packages/platejs/src/markdown/lib/internal/markdownPeers.node.internal.ts',
      'packages/platejs/src/markdown/lib/internal/markdownPeers.static.internal.ts',
    ],
  },
  'packages/platejs/src/markdown/lib/markdownStream.spec.ts': {
    runs: [
      'packages/platejs/src/features/table/index.ts',
      'packages/platejs/src/index.ts',
      'packages/platejs/src/markdown/index.ts',
      'packages/platejs/src/markdown/lib/internal/markdownStream.ts',
    ],
  },
  'packages/platejs/src/features/math/BaseEquationPlugin.spec.tsx': {
    reads: [
      'packages/platejs/src/features/math/__fixtures__/katex-docs-chrome-copy.html',
    ],
  },
  'packages/platejs/src/migrations/importExternalDocuments.spec.ts': {
    reads: [
      'packages/platejs/src/migrations/__fixtures__/external-import/*.json',
    ],
    runs: ['packages/platejs/src/migrations/index.ts'],
  },
  'packages/platejs/test/list-indent-html-isolation.spec.ts': {
    runs: [
      'packages/platejs/src/features/list/indent-plugin.ts',
      'packages/platejs/src/features/list/index.ts',
      'packages/platejs/src/subpaths/root/index.ts',
    ],
  },
  'packages/platejs/test/public-package-import-smoke.spec.ts': {
    reads: [
      'packages/platejs/package.json',
      'packages/playwright/package.json',
    ],
    get runs() {
      return getPublicImportSmokeEntries();
    },
  },
  'packages/playwright/src/artifacts.ts':
    'writes test output that its caller names',
  'packages/playwright/src/clipboard.ts': 'reads only the lock file it writes',
  'packages/playwright/src/test.ts':
    "writes editor-state.json in the failed test's output folder",
  'tooling/e2e/playwright/harness-scenario.ts':
    'writes the trace file that its caller names',
  'tooling/e2e/playwright/test.ts':
    "writes editor-state.json in the failed test's output folder",
  'tooling/device/android-adb-shell.ts':
    'runs adb commands against the connected device',
  'tooling/device/android-adb.ts':
    'reads and writes host device state outside the repo',
  'tooling/device/android-keyboard-calibrate.ts':
    'runs adb, serves a local calibration page, and writes outside the repo',
  'tooling/device/android-keyboard.ts':
    'runs adb commands against the connected device',
  'tooling/device/android.ts': 'runs adb and writes outside the repo',
  'tooling/device/ios-lane.ts': 'runs xcrun simctl on the simulator',
  'tooling/device/ios.ts': 'runs xcodebuild on a prebuilt runner',
  'tooling/device/lane.ts': 'reads and writes ignored test output',
  'tooling/device/webkit.ts':
    "runs xcrun simctl to find a simulator's Web Inspector socket, which is outside the repository",
  'tooling/device/device-witness.test.ts': {
    reads: ['tooling/device/fixtures/*.json'],
  },
  'tooling/device/web-inspector.test.ts':
    'runs plutil on the messages it builds and listens on a socket in a temporary folder it removes',
  'packages/playwright/test/clipboard.test.ts': {
    runs: ['packages/playwright/src/clipboard.ts'],
  },
  'tooling/config/bunTestSetup.ts':
    'reads only the www modules Bun is loading, which the trace records, and reads the module registry without changing it',
  'tooling/config/bun-test-shard-preload.mjs':
    'reads only the sharded test file already in the task hash and partitions its test registrations across worker processes',
  'tooling/config/load-trace-preload.ts':
    'reads the module registry and writes the load trace',
  'tooling/config/vitest-load-trace.mjs': 'writes the load trace',
};

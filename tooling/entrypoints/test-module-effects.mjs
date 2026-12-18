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
  'config/workspace-source-entries.mjs': { reads: ['packages/*/package.json'] },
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
  'packages/platejs/src/html/server/index.ts':
    'loads linkedom from node_modules through createRequire',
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
  'packages/platejs/src/math/lib/BaseEquationPlugin.spec.tsx': {
    reads: [
      'packages/platejs/src/math/lib/__fixtures__/katex-docs-chrome-copy.html',
    ],
  },
  'packages/platejs/test/public-package-import-smoke.spec.ts': {
    reads: ['packages/plitejs/package.json', 'packages/test/package.json'],
  },
  'packages/plitejs/test/core/runtime-load-order.test.ts': {
    runs: [
      'packages/plitejs/src/core/plugin-dispatch.ts',
      'packages/plitejs/src/core/view-carets.ts',
    ],
  },
  'packages/plitejs/test/create-editor-options-message.test.ts': {
    reads: [
      'packages/plitejs/tsconfig.json',
      'tooling/config/tsconfig.base.json',
      'tsconfig.json',
    ],
    runs: [
      'packages/plitejs/src/history/index.ts',
      'packages/plitejs/src/index.ts',
    ],
  },
  'packages/plitejs/test/delete-contract.ts': {
    reads: ['packages/plitejs/src/transforms-text/delete-text-whole-blocks.ts'],
  },
  'packages/plitejs/test/dom/environment.ts': {
    runs: [
      'packages/plitejs/src/dom/index.ts',
      'packages/plitejs/src/dom/utils/environment.ts',
    ],
  },
  'packages/plitejs/test/dom/hotkeys-no-navigator.test.ts': {
    runs: ['packages/plitejs/src/dom/utils/hotkeys.ts'],
  },
  'packages/plitejs/test/history/index.spec.ts': {
    reads: [
      'packages/plitejs/test/history/isHistory/**',
      'packages/plitejs/test/history/undo/**',
    ],
  },
  'packages/plitejs/test/hyperscript/index.spec.ts': {
    reads: ['packages/plitejs/test/hyperscript/fixtures/**'],
  },
  'packages/plitejs/test/index.spec.ts': {
    reads: [
      'packages/plitejs/test/interfaces/**',
      'packages/plitejs/test/normalization/**',
      'packages/plitejs/test/transforms/**',
      'packages/plitejs/test/utils/deep-equal/**',
    ],
  },
  'packages/plitejs/test/insert-node-keys-contract.test.ts': {
    runs: ['packages/plitejs/test/support/discard-arms.ts'],
  },
  'packages/plitejs/test/pagination/package-config-contract.test.ts': {
    reads: ['packages/plitejs/package.json'],
  },
  'packages/plitejs/test/public-surface-contract.ts': {
    reads: [
      'apps/plite/tests/plite-browser/**',
      'apps/plite/src/app/examples/plite/**',
      'content/docs/**',
      'packages/*/package.json',
    ],
  },
  'packages/plitejs/test/react/surface-contract.tsx': {
    reads: ['packages/plitejs/package.json'],
  },
  'packages/plitejs/test/react/vitest-setup.ts':
    'appends to the audit report that PLITE_PROOF_AUDIT_REPORT names',
  'packages/plitejs/test/release-scripts-contract.ts': {
    reads: [
      '.changeset/*.md',
      'package.json',
      'packages/*/README.md',
      'packages/*/Readme.md',
      'packages/*/package.json',
    ],
  },
  'packages/plitejs/test/sync/multi-tab-coordinator.spec.ts':
    'opens in-memory bun:sqlite databases and reads no repository file',
  'packages/plitejs/test/sync/postgres-storage.spec.ts':
    'connects via Bun.SQL only when PLITE_TEST_POSTGRES_URL is set and reads no repository file',
  'packages/plitejs/test/sync/scoped-writer-lens-sync.spec.ts':
    'opens in-memory bun:sqlite databases and reads no repository file',
  'packages/plitejs/test/sync/websocket.spec.ts':
    'serves its WebSocket room on a free local port and reads no repository file',
  'packages/plitejs/test/sync/wire-contract-wake.spec.ts':
    'opens in-memory bun:sqlite databases and reads no repository file',
  'packages/plitejs/test/workspace/workspace-query.spec.ts':
    'opens in-memory bun:sqlite databases and reads no repository file',
  'packages/plitejs/test/workspace/workspace-search.spec.ts':
    'opens in-memory bun:sqlite databases and reads no repository file',
  'packages/plitejs/vitest.config.mjs': {
    runs: ['packages/plitejs/test/react/vitest-setup.ts'],
  },
  'packages/plitejs/vitest.config.workers.mjs': {
    runs: [
      'packages/plitejs/test/sync/cloudflare/vitest-setup.ts',
      'packages/plitejs/test/sync/cloudflare/worker.ts',
    ],
  },
  'packages/test/src/playwright/artifacts.ts':
    'writes test output that its caller names',
  'packages/test/src/playwright/clipboard.ts':
    'reads only the lock file it writes',
  'packages/test/src/playwright/harness-scenario.ts':
    'writes the trace file that its caller names',
  'packages/test/src/playwright/test.ts':
    "writes editor-state.json in the failed test's output folder",
  'packages/test/src/device/android-adb.ts':
    'runs adb and writes outside the repo',
  'packages/test/src/device/android-keyboard.ts':
    'runs adb, serves a local calibration page, and writes outside the repo',
  'packages/test/src/device/android.ts': 'runs adb and writes outside the repo',
  'packages/test/src/device/ios-lane.ts': 'runs xcrun simctl on the simulator',
  'packages/test/src/device/ios.ts': 'runs xcodebuild on a prebuilt runner',
  'packages/test/src/device/lane.ts': 'reads and writes ignored test output',
  'packages/test/src/device/webkit.ts':
    "runs xcrun simctl to find a simulator's Web Inspector socket, which is outside the repository",
  'packages/test/test/node/device-witness.test.ts': {
    reads: ['packages/test/test/node/fixtures/*.json'],
  },
  'packages/test/test/node/web-inspector.test.ts':
    'runs plutil on the messages it builds and listens on a socket in a temporary folder it removes',
  'packages/test/test/playwright/clipboard.test.ts': {
    runs: ['packages/test/src/playwright/clipboard.ts'],
  },
  'tooling/config/bunTestSetup.ts':
    'reads only the www modules Bun is loading, which the trace records, and reads the module registry without changing it',
  'tooling/config/load-trace-preload.ts':
    'reads the module registry and writes the load trace',
  'tooling/config/vitest-load-trace.mjs': 'writes the load trace',
};

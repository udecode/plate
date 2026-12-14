import { defineDirectPackageConfig } from '../../tooling/config/direct-package.config.mts';

export default defineDirectPackageConfig(
  {
    entry: {
      index: 'src/index.ts',
      'internal/index': 'src/internal/index.ts',
      'authored/index': 'src/authored/index.ts',
      'calc/index': 'src/calc/index.ts',
      'compiler/index': 'src/compiler/index.ts',
      'context/index': 'src/context/index.ts',
      'diagnostics/index': 'src/diagnostics/index.ts',
      'diff/index': 'src/diff/index.ts',
      'dom/index': 'src/dom/index.ts',
      'history/index': 'src/history/index.ts',
      'hyperscript/index': 'src/hyperscript/index.ts',
      'interchange/index': 'src/interchange/index.ts',
      'outline/index': 'src/outline/index.ts',
      'pagination/index': 'src/pagination/index.ts',
      'pagination/react/index': 'src/pagination/react/index.tsx',
      'react/index': 'src/react/index.ts',
      'react/virtualized': 'src/react/virtualized.tsx',
      'search/index': 'src/search/index.ts',
      'spatial/index': 'src/spatial/index.ts',
      'template/index': 'src/template/index.ts',
      'sync/index': 'src/sync/index.ts',
      'sync/local/index': 'src/sync/local/index.ts',
      'sync/mesh/index': 'src/sync/mesh/index.ts',
      'sync/server/index': 'src/sync/server/index.ts',
      'sync/cloudflare/index': 'src/sync/cloudflare/index.ts',
      'sync/postgres/index': 'src/sync/postgres/index.ts',
      'sync/react/index': 'src/sync/react/index.ts',
      'telemetry/index': 'src/telemetry/index.ts',
      'testing/index': 'src/testing/index.ts',
      'testing/sim/index': 'src/testing/sim/index.ts',
      'timeline/index': 'src/timeline/index.ts',
      'worker/index': 'src/worker/index.ts',
      'workspace/index': 'src/workspace/index.ts',
      'workspace/blobs/index': 'src/workspace/blobs/index.ts',
      'workspace/context/index': 'src/workspace/context/index.ts',
      'workspace/diagnostics/index': 'src/workspace/diagnostics/index.ts',
      'workspace/fs/index': 'src/workspace/fs/index.ts',
      'workspace/history/index': 'src/workspace/history/index.ts',
      'workspace/local/index': 'src/workspace/local/index.ts',
      'workspace/multibuffer/index': 'src/workspace/multibuffer/index.ts',
      'workspace/query/index': 'src/workspace/query/index.ts',
      'workspace/search/index': 'src/workspace/search/index.ts',
      'workspace/server/index': 'src/workspace/server/index.ts',
      'workspace/skeleton/index': 'src/workspace/skeleton/index.ts',
      'workspace/transclusion/index': 'src/workspace/transclusion/index.ts',
      'workspace/react/index': 'src/workspace/react/index.ts',
    },
    outputOptions: {
      codeSplitting: {
        groups: [
          {
            name: 'leaf-interfaces',
            priority: 30,
            test: /\/src\/(?:interfaces\/(?:element|location|node|path|point|range|selection|text)|core\/content|core\/editor-runtime|core\/clone|core\/change\/json|core\/json-record-inspect|core\/persisted-document-guard|core\/text-display-segments|editor\/is-editor|internal\/(?:get-defined|root-location|text-run)|utils\/(?:is-object|format-debug-value))\.ts$/,
          },
          {
            name: 'leaf-dom',
            priority: 30,
            test: /\/src\/(?:internal\/(?:shadow-dom|hotkey-matcher|dom-host-engine|clipboard-format-key)|dom\/utils\/(?:constants|dom|environment|hotkey-match|hotkeys))\.ts$/,
          },
        ],
      },
    },
  },
  {
    runtimeImportBoundaries: [
      {
        entry: 'dist/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/authored/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/calc/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/context/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/diagnostics/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/react/index.js',
        forbiddenPackages: ['diff-match-patch-ts'],
      },
      {
        entry: 'dist/compiler/index.js',
        forbiddenPackages: ['react', 'react-dom'],
      },
      {
        entry: 'dist/internal/index.js',
        forbiddenPackages: ['react', 'react-dom'],
      },
      {
        entry: 'dist/pagination/index.js',
        forbiddenPackages: ['react', 'react-dom'],
      },
      {
        entry: 'dist/sync/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/sync/local/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/sync/mesh/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/sync/server/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/sync/cloudflare/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/sync/postgres/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/interchange/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/outline/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/search/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/spatial/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/template/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/telemetry/index.js',
        forbiddenPackages: [
          '@opentelemetry/api',
          'diff-match-patch-ts',
          'react',
          'react-dom',
        ],
      },
      {
        entry: 'dist/testing/sim/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/timeline/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/worker/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/blobs/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/context/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/diagnostics/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/fs/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/history/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/local/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/multibuffer/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/query/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/search/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/server/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/skeleton/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
      {
        entry: 'dist/workspace/transclusion/index.js',
        forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
      },
    ],
  }
);

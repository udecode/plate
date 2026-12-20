import { readFileSync } from 'node:fs';

import { createPlatePackageConfig } from '../../tooling/config/tsdown.config.ts';

const sourceMap: Record<string, string> = JSON.parse(
  readFileSync(
    new URL('scripts/subpath-source-map.json', import.meta.url),
    'utf-8'
  )
);
export const plateAdditionalEntries = Object.values(sourceMap).map(
  (source) => `src/${source}`
);

export default createPlatePackageConfig({
  additionalEntries: [...plateAdditionalEntries],
  bundleDependencies: ['use-sync-external-store/with-selector'],
  directDeclarations: false,
  runtimeImportBoundaries: [
    {
      entry: 'dist/lib/plugins/html/htmlBrowserBackend.internal.js',
      forbiddenPackages: ['entities', 'parse5', 'react', 'react-dom'],
    },
    {
      entry: 'dist/markdown/lib/internal/markdownPeers.static.internal.js',
      forbiddenPackages: ['node:module', 'react', 'react-dom'],
    },
    {
      entry: 'dist/html/index.js',
      forbiddenPackages: ['entities', 'parse5', 'react', 'react-dom'],
    },
    {
      entry: 'dist/docx/paste/index.js',
      forbiddenPackages: ['entities', 'parse5', 'react', 'react-dom'],
    },
    {
      entry: 'dist/index.js',
      forbiddenPackages: [
        'diff-match-patch-ts',
        'entities',
        'lodash',
        'parse5',
        'react',
        'react-dom',
      ],
    },
    {
      entry: 'dist/react/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'lodash'],
    },
    {
      entry: 'dist/static/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'lodash'],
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
      entry: 'dist/diagnostics/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/toc/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/find/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/board/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/database/index.js',
      forbiddenPackages: ['ai', '@ai-sdk', 'react', 'react-dom', 'zod'],
    },
    {
      entry: 'dist/history/index.js',
      forbiddenPackages: ['lodash', 'plitejs', 'react', 'react-dom', 'zod'],
    },
    {
      entry: 'dist/ai/index.js',
      forbiddenPackages: [
        'ai',
        '@ai-sdk',
        '@modelcontextprotocol',
        'fastest-levenshtein',
        'lodash',
        'react',
        'react-dom',
        'zod',
      ],
    },
    {
      entry: 'dist/ai/react/index.js',
      forbiddenPackages: [
        'ai',
        '@ai-sdk',
        '@modelcontextprotocol',
        'fastest-levenshtein',
        'lodash',
        'zod',
      ],
    },
    {
      entry: 'dist/table/index.js',
      forbiddenPackages: ['lodash', 'react', 'react-dom'],
    },
    {
      entry: 'dist/table/react/index.js',
      forbiddenPackages: ['lodash'],
    },
    { entry: 'dist/docx/index.js', forbiddenPackages: ['jszip'] },
    { entry: 'dist/math/index.js', forbiddenPackages: ['katex'] },
    {
      entry: 'dist/sync/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/sync/server/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/testing/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/ink/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/workspace/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/workspace/query/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
    {
      entry: 'dist/workspace/server/index.js',
      forbiddenPackages: ['diff-match-patch-ts', 'react', 'react-dom'],
    },
  ],
  unbundle: true,
});

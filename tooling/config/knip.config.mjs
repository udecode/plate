import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getWorkspaceSourceEntries } from '../../config/workspace-source-entries.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const entries = getWorkspaceSourceEntries(repoRoot);

const entriesFor = (pkgName, pkgDir) =>
  entries
    .filter(
      (entry) =>
        entry.specifier === pkgName || entry.specifier.startsWith(`${pkgName}/`)
    )
    .map(
      (entry) =>
        `${path.relative(path.join(repoRoot, pkgDir), entry.sourceEntry)}!`
    );

export default {
  ignoreWorkspaces: [
    'api',
    'apps/*',
    'benchmarks/*',
    'business',
    'packages/cli',
    'packages/test',
    'private-apps/*',
  ],
  workspaces: {
    '.': { entry: [], project: [] },
    'packages/platejs': {
      entry: [
        ...entriesFor('platejs', 'packages/platejs'),
        'src/facade.ts!',
        'src/lib/plugins/html/htmlBrowserBackend.internal.ts!',
        'src/markdown/lib/internal/markdownPeers.node.internal.ts!',
        'src/markdown/lib/internal/markdownPeers.static.internal.ts!',
        'src/vnext/**/index.ts!',
      ],
      ignore: ['dist/**', 'scripts/**', 'test/**', 'type-tests/**'],
      // Emitted dist/*.d.ts imports Properties from csstype via plitejs types;
      // ignoring it keeps check-knip.mjs deterministic before packages/platejs/dist is built.
      ignoreDependencies: ['csstype'],
      project: [
        'src/**/*.{ts,tsx}!',
        '!**/*.spec.*',
        '!**/*.test.*',
        '!**/__tests__/**',
      ],
    },
    'packages/plitejs': {
      entry: entriesFor('plitejs', 'packages/plitejs'),
      ignore: ['dist/**', 'scripts/**', 'test/**', 'type-tests/**'],
      project: [
        'src/**/*.{ts,tsx}!',
        '!**/*.spec.*',
        '!**/*.test.*',
        '!**/__tests__/**',
      ],
    },
  },
};

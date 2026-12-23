import {
  PLATFORM_SOURCE_MAP,
  SUBPATH_SOURCE_MAP,
} from '../../packages/platejs/scripts/build-vnext.mjs';

const plateSourceEntries = [
  ...new Set([
    ...Object.values({ ...PLATFORM_SOURCE_MAP, ...SUBPATH_SOURCE_MAP }).map(
      (rel) => `src/${rel}!`
    ),
    // Native AX-W8 react entry while legacy subpaths/react/index.ts coexists until W9+W10.
    'src/react/index.ts!',
  ]),
].sort();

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
      entry: plateSourceEntries,
      ignore: ['dist/**', 'scripts/**', 'test/**', 'type-tests/**'],
      ignoreDependencies: ['csstype'],
      project: [
        'src/**/*.{ts,tsx}!',
        '!**/*.spec.*',
        '!**/*.test.*',
        '!**/__tests__/**',
      ],
    },
  },
};

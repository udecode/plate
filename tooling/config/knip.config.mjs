import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../packages/platejs/scripts'
);
const SUBPATH_SOURCE_MAP = JSON.parse(
  readFileSync(resolve(scriptsDir, 'subpath-source-map.json'), 'utf-8')
);
const PLATFORM_SOURCE_MAP = JSON.parse(
  readFileSync(resolve(scriptsDir, 'platform-source-map.json'), 'utf-8')
);

// Frozen Wave 1 kernel contract barrels consumed by tooling/gauntlet/kernel/**.
const kernelContractEntries = [
  'src/kernel/log/index.ts!',
  'src/kernel/model/index.ts!',
  'src/kernel/view/index.ts!',
];

const plateSourceEntries = [
  ...new Set([
    ...Object.values({ ...PLATFORM_SOURCE_MAP, ...SUBPATH_SOURCE_MAP }).map(
      (rel) => `src/${rel}!`
    ),
    ...kernelContractEntries,
  ]),
].sort();

export const platejsWorkspaceConfig = {
  entry: plateSourceEntries,
  ignore: ['dist/**', 'scripts/**', 'test/**', 'type-tests/**'],
  ignoreDependencies: ['csstype'],
  project: [
    'src/**/*.{ts,tsx}!',
    '!**/*.spec.*',
    '!**/*.test.*',
    '!**/__tests__/**',
  ],
};

export default {
  ignoreWorkspaces: [
    'api',
    'apps/*',
    'benchmarks/*',
    'business',
    'packages/cli',
    'private-apps/*',
  ],
  workspaces: {
    '.': { entry: [], project: [] },
    'packages/platejs': platejsWorkspaceConfig,
  },
};

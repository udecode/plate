import { existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { platejsWorkspaceConfig } from './knip.config.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const pluginsDir = resolve(repoRoot, 'node_modules/knip/dist/plugins');

// Disable non-TypeScript framework plugins when scanning packages/platejs directly
// so Knip skips root-level plugin discovery across the monorepo.
const disabledPlugins = {};
if (existsSync(pluginsDir)) {
  for (const name of readdirSync(pluginsDir)) {
    if (
      name === 'typescript' ||
      name.startsWith('_') ||
      name.endsWith('.js') ||
      name.endsWith('.d.ts')
    ) {
      continue;
    }
    disabledPlugins[name] = false;
  }
}

export default {
  ...disabledPlugins,
  ...platejsWorkspaceConfig,
};

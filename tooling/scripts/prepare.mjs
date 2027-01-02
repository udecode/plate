import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureTemplateRegistry } from './ensure-template-registry.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const syncScript = join(root, 'tooling', 'scripts', 'sync-resources.mjs');

// An install must not fail on a stale template override. pnpm check does.
try {
  await ensureTemplateRegistry(root);
} catch (error) {
  console.error(`[prepare] ${error.message}`);
}

if (existsSync(syncScript)) {
  const result = spawnSync(process.execPath, [syncScript], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

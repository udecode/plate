import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { ensureRegistry } from './registry-cache.mjs';
import { restoreTsbuildinfoFromCache } from './tsbuildinfo-cache.mjs';

const appRoot = process.cwd();
const manifestsOnly = process.argv.includes('--manifests-only');

function runPnpm(args) {
  const result = spawnSync('pnpm', args, {
    cwd: appRoot,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

ensureRegistry(appRoot, { onlyIfMissing: manifestsOnly, quiet: true });

if (
  !manifestsOnly &&
  (!existsSync(path.join(appRoot, '.source/browser.ts')) ||
    !existsSync(path.join(appRoot, '.source/server.ts')))
) {
  runPnpm(['run', 'build:source']);
}

if (!manifestsOnly) {
  restoreTsbuildinfoFromCache(appRoot);
}

if (
  manifestsOnly &&
  (!existsSync(
    path.join(appRoot, 'src/generated/api-reference-manifest.json')
  ) ||
    !existsSync(
      path.join(appRoot, 'src/generated/component-props-manifest.json')
    ) ||
    !existsSync(
      path.join(appRoot, 'src/generated/docs-search-index-en.json')
    ) ||
    !existsSync(
      path.join(appRoot, 'src/generated/docs-search-index-cn.json')
    ) ||
    !existsSync(
      path.join(appRoot, 'src/generated/docs-search-api-anchors.json')
    ))
) {
  runPnpm(['run', 'build:manifests']);
}

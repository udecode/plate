import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ensureRegistry } from './registry-cache.mjs';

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

ensureRegistry(appRoot, { onlyIfMissing: true, quiet: true });

if (
  !manifestsOnly &&
  (!existsSync(path.join(appRoot, '.source/browser.ts')) ||
    !existsSync(path.join(appRoot, '.source/server.ts')))
) {
  runPnpm(['run', 'build:source']);
}

function assertBunMatchesTypescript() {
  const bunBin = path.join(appRoot, '../../node_modules/.bin/bun');
  const bunVersions = spawnSync(
    bunBin,
    [
      '--print',
      'JSON.stringify([Bun.version, process.versions.typescript ?? null])',
    ],
    { cwd: appRoot, encoding: 'utf-8' }
  );
  if (bunVersions.error) throw bunVersions.error;
  if (bunVersions.status !== 0) {
    throw new Error(`bun --print failed: ${bunVersions.stderr}`);
  }

  const [bunVersion, bunTypescript] = JSON.parse(bunVersions.stdout);
  const { version: typescriptVersion } = JSON.parse(
    readFileSync(
      path.join(appRoot, '../../node_modules/typescript/package.json'),
      'utf-8'
    )
  );
  if (bunTypescript !== typescriptVersion) {
    throw new Error(
      `Bun ${bunVersion} checks types with TypeScript ${bunTypescript ?? 'none'}, but the repository pins TypeScript ${typescriptVersion}. Move the bun and typescript pins in package.json together, then run pnpm install.`
    );
  }
}

if (!manifestsOnly) {
  assertBunMatchesTypescript();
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

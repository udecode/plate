import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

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

if (
  !manifestsOnly &&
  (!existsSync(path.join(appRoot, '.source/browser.ts')) ||
    !existsSync(path.join(appRoot, '.source/server.ts')))
) {
  runPnpm(['run', 'build:source']);
}

if (
  !manifestsOnly &&
  !existsSync(path.join(appRoot, 'src/__registry__/create-preview/index.js'))
) {
  runPnpm(['run', 'build:registry', '--create-preview-only']);
}

if (
  !existsSync(
    path.join(appRoot, 'src/generated/api-reference-manifest.json')
  ) ||
  !existsSync(path.join(appRoot, 'src/generated/component-props-manifest.json'))
) {
  runPnpm(['run', 'build:manifests']);
}

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureRegistry } from './registry-cache.mjs';

function runPnpm(appRoot, args) {
  const result = spawnSync('pnpm', args, {
    cwd: appRoot,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function hasCompleteSourceModule(filePath, marker, suffix) {
  if (!existsSync(filePath)) return false;
  const content = readFileSync(filePath, 'utf-8').trimEnd();
  return content.includes(marker) && content.endsWith(suffix);
}

export function assertBunMatchesTypescript(appRoot = process.cwd()) {
  const bunBin = path.join(appRoot, '../../node_modules/.bin/bun');
  const { version: typescriptVersion } = JSON.parse(
    readFileSync(
      path.join(appRoot, '../../node_modules/typescript/package.json'),
      'utf-8'
    )
  );
  const stampPath = path.join(appRoot, '.next', '.plate-bun-ts-stamp.json');
  let bunFingerprint = null;
  try {
    const resolvedBin = realpathSync(bunBin);
    const stat = statSync(resolvedBin);
    bunFingerprint = {
      mtimeMs: stat.mtimeMs,
      resolvedBin,
      size: stat.size,
      typescriptVersion,
    };
    if (existsSync(stampPath)) {
      const cached = JSON.parse(readFileSync(stampPath, 'utf-8'));
      if (
        cached?.resolvedBin === bunFingerprint.resolvedBin &&
        cached?.size === bunFingerprint.size &&
        cached?.mtimeMs === bunFingerprint.mtimeMs &&
        cached?.typescriptVersion === typescriptVersion &&
        cached?.bunTypescript === typescriptVersion
      ) {
        return;
      }
    }
  } catch {
    // Fall through to live bun --print check.
  }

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
  if (bunTypescript !== typescriptVersion) {
    throw new Error(
      `Bun ${bunVersion} checks types with TypeScript ${bunTypescript ?? 'none'}, but the repository pins TypeScript ${typescriptVersion}. Move the bun and typescript pins in package.json together, then run pnpm install.`
    );
  }
  if (bunFingerprint) {
    try {
      mkdirSync(path.dirname(stampPath), { recursive: true });
      writeFileSync(
        stampPath,
        `${JSON.stringify({ ...bunFingerprint, bunTypescript, bunVersion })}\n`
      );
    } catch {
      // Best-effort stamp write.
    }
  }
}

export function ensureTypecheckInputs(
  appRoot = process.cwd(),
  { manifestsOnly = false } = {}
) {
  ensureRegistry(appRoot, { onlyIfMissing: true, quiet: true });

  if (
    !manifestsOnly &&
    (!hasCompleteSourceModule(
      path.join(appRoot, '.source/browser.ts'),
      'export default browserCollections;',
      'export default browserCollections;'
    ) ||
      !hasCompleteSourceModule(
        path.join(appRoot, '.source/server.ts'),
        'export const docs =',
        ');'
      ))
  ) {
    runPnpm(appRoot, ['run', 'build:source']);
  }

  if (!manifestsOnly) {
    assertBunMatchesTypescript(appRoot);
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
    runPnpm(appRoot, ['run', 'build:manifests']);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  ensureTypecheckInputs(process.cwd(), {
    manifestsOnly: process.argv.includes('--manifests-only'),
  });
}

#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import path from 'node:path';

import {
  assertClientRuntimeProofGenerated,
  clientRuntimeProofPath,
  writeClientRuntimeProofGenerated,
} from '../entrypoints/entrypoint-runtime.mjs';
import {
  assertEntrypointTurboGenerated,
  entrypointPackageNames,
  repoRoot,
  saveEntrypointImportGraph,
  writeEntrypointTurboGenerated,
} from '../entrypoints/entrypoint-turbo.mjs';
import {
  assertWorkspaceSourcePathsGenerated,
  writeWorkspaceSourcePathsGenerated,
} from '../entrypoints/workspace-source-paths.mjs';
import {
  checkPlatejsEntrypointImports,
  findRootImportCandidatesAsync,
} from './migrate-platejs-entrypoint-imports.mjs';

const args = process.argv.slice(2);
const mode = args.find((arg) => !arg.startsWith('--')) ?? 'generate';
const withImports = args.includes('--with-imports');

if (!['check', 'generate'].includes(mode)) {
  console.error(
    'Usage: generate-entrypoint-turbo.mjs [generate|check] [--with-imports]'
  );
  process.exit(1);
}

const candidateFilesPromise =
  mode === 'check' && withImports
    ? findRootImportCandidatesAsync(repoRoot)
    : null;
candidateFilesPromise?.catch(() => {});

const changedFiles = [];

try {
  for (const packageName of entrypointPackageNames) {
    if (mode === 'check') {
      assertEntrypointTurboGenerated(packageName);
    } else {
      changedFiles.push(...writeEntrypointTurboGenerated(packageName));
    }
  }

  if (mode === 'check') {
    assertClientRuntimeProofGenerated();
    assertWorkspaceSourcePathsGenerated(repoRoot);
  } else {
    if (writeClientRuntimeProofGenerated()) {
      changedFiles.push(path.relative(repoRoot, clientRuntimeProofPath));
    }
    changedFiles.push(...writeWorkspaceSourcePathsGenerated(repoRoot));
  }
} finally {
  saveEntrypointImportGraph();
}

if (mode === 'generate' && changedFiles.length > 0) {
  const result = spawnSync(
    path.join(repoRoot, 'node_modules/.bin/bun'),
    [
      'fmt',
      '--no-script',
      '-c',
      path.join(repoRoot, 'oxfmt.config.ts'),
      '--write',
      ...changedFiles,
    ],
    { cwd: repoRoot, stdio: 'inherit' }
  );

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log(
  mode === 'check'
    ? `Entrypoint Turbo config is current for ${entrypointPackageNames.join(', ')}.`
    : `Generated entrypoint Turbo config for ${entrypointPackageNames.join(', ')}.`
);

if (mode === 'check' && withImports) {
  await checkPlatejsEntrypointImports({
    candidateFilesPromise,
    root: repoRoot,
    write: false,
  });
}

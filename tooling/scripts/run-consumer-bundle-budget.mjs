#!/usr/bin/env node
// Builds plitejs/platejs once, syncs Space/Paper/Agent in parallel, rebuilds
// only missing or stale template apps in parallel, and enforces the shrink-only
// consumer bundle budget.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appInputStampPath,
  computeAppBuildInputHash,
  detectStaleDist,
  readAppInputStamp,
  REPO_ROOT,
} from './consumer-bundle-parsers.mjs';
import { templateWebAbs, templateWebRel } from './template-layout.mjs';

export { computeAppBuildInputHash };

const APPS = ['space', 'paper', 'agent'];

function writeAppInputStamp(root, appName, digest) {
  const p = appInputStampPath(root, appName);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, `${digest}\n`);
}

function hasBuiltAppOutput(root, appName) {
  if (appName === 'agent') {
    const web = templateWebAbs(root, 'agent');
    return (
      existsSync(
        path.join(web, '.next/server/app/page_client-reference-manifest.js')
      ) && existsSync(path.join(web, '.next/build-manifest.json'))
    );
  }
  const serverAssets = templateWebAbs(root, appName, 'dist/server/assets');
  if (!existsSync(serverAssets)) return false;
  return readdirSync(serverAssets).some(
    (name) =>
      name.startsWith('_tanstack-start-manifest_') && name.endsWith('.js')
  );
}

function appArtifactRel(root, appName) {
  return templateWebRel(root, appName, appName === 'agent' ? '.next' : 'dist');
}

function syncMutatedApp(output) {
  return (
    /Packages: .+ synced dist from /u.test(output) ||
    /files synced from /u.test(output) ||
    /Pro slices .+: \d+ files\./u.test(output) ||
    /Business modules .+: \d+ files\./u.test(output) ||
    /Shared edge-guard: \d+ files\./u.test(output)
  );
}

function runBuffered(command, args, { cwd, env = process.env, label }) {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.once('error', (error) => {
      resolveRun({
        code: 1,
        label,
        output: `${Buffer.concat(chunks).toString('utf-8')}\n${error.message}\n`,
      });
    });
    child.once('close', (code) => {
      resolveRun({
        code: code ?? 1,
        label,
        output: Buffer.concat(chunks).toString('utf-8'),
      });
    });
  });
}

export function selectAppsToBuild({
  force = false,
  hasOutput = hasBuiltAppOutput,
  inputHashes = null,
  readStamp = readAppInputStamp,
  root = REPO_ROOT,
  staleArtifacts = detectStaleDist(root),
  syncMutated = new Set(),
} = {}) {
  if (force) return [...APPS];
  const staleSet = new Set(staleArtifacts.map((item) => item.artifact));
  return APPS.filter((appName) => {
    if (
      syncMutated.has(appName) ||
      !hasOutput(root, appName) ||
      staleSet.has(appArtifactRel(root, appName))
    ) {
      return true;
    }
    if (inputHashes) {
      const current = inputHashes[appName];
      const recorded = readStamp(root, appName);
      if (!recorded || recorded !== current) return true;
    }
    return false;
  });
}

function stalePackagesToBuild(root, force) {
  if (force) return ['plitejs', 'platejs'];
  const needed = new Set();
  const pliteRequired = [
    path.join(root, 'packages/plitejs/dist/index.js'),
    path.join(root, 'packages/plitejs/dist/react/index.js'),
  ];
  const plateRequired = [
    path.join(root, 'packages/platejs/dist/react/index.js'),
    path.join(root, 'packages/platejs/dist/static/index.js'),
  ];
  if (pliteRequired.some((file) => !existsSync(file))) needed.add('plitejs');
  if (plateRequired.some((file) => !existsSync(file))) needed.add('platejs');
  for (const item of detectStaleDist(root, { packagesOnly: true })) {
    if (item.artifact === 'packages/plitejs/dist') needed.add('plitejs');
    if (item.artifact === 'packages/platejs/dist') needed.add('platejs');
  }
  return ['plitejs', 'platejs'].filter((pkg) => needed.has(pkg));
}

async function main() {
  const args = process.argv.slice(2);
  const force =
    args.includes('--force') ||
    process.env.PLATE_FRESH === '1' ||
    process.env.PLATE_FORCE_BUILD === '1';
  const env = { ...process.env, CI: '1', LEFTHOOK: '0' };

  const packagesToBuild = stalePackagesToBuild(REPO_ROOT, force);
  if (packagesToBuild.length > 0) {
    const pkgBuild = spawnSync(
      'pnpm',
      [
        'turbo',
        'run',
        'build',
        ...packagesToBuild.map((pkg) => `--filter=${pkg}`),
      ],
      { cwd: REPO_ROOT, env, stdio: 'inherit' }
    );
    if (pkgBuild.status !== 0) {
      process.exit(pkgBuild.status ?? 1);
    }
  }

  const syncResults = await Promise.all(
    APPS.map((appName) =>
      runBuffered(
        process.execPath,
        [
          'tooling/sync-plate.mjs',
          '--local',
          '--no-build',
          '--packages-only',
          '--allow-unused',
        ],
        {
          cwd: path.join(REPO_ROOT, 'private-apps', appName),
          env,
          label: `sync:${appName}`,
        }
      )
    )
  );
  for (const res of syncResults) {
    if (res.output) process.stdout.write(res.output);
  }
  const failedSync = syncResults.find((res) => res.code !== 0);
  if (failedSync) {
    process.exit(failedSync.code);
  }

  const syncMutated = new Set(
    syncResults
      .filter((res) => syncMutatedApp(res.output))
      .map((res) => res.label.slice('sync:'.length))
  );
  const inputHashes = Object.fromEntries(
    APPS.map((appName) => [
      appName,
      computeAppBuildInputHash(REPO_ROOT, appName),
    ])
  );
  const appsToBuild = selectAppsToBuild({
    force,
    inputHashes,
    root: REPO_ROOT,
    syncMutated,
  });

  if (appsToBuild.length > 0) {
    process.stdout.write(
      `[consumer-bundle-budget] building in parallel: ${appsToBuild.join(', ')}\n`
    );
    const buildResults = await Promise.all(
      appsToBuild.map((appName) =>
        runBuffered('bun', ['run', 'build'], {
          cwd: path.join(REPO_ROOT, 'private-apps', appName),
          env,
          label: `build:${appName}`,
        })
      )
    );
    for (const res of buildResults) {
      if (res.code !== 0 && res.output) {
        process.stderr.write(`\n--- ${res.label} ---\n${res.output}`);
      }
    }
    const failedBuild = buildResults.find((res) => res.code !== 0);
    if (failedBuild) {
      process.exit(failedBuild.code);
    }
    for (const appName of appsToBuild) {
      writeAppInputStamp(REPO_ROOT, appName, inputHashes[appName]);
    }
  } else {
    process.stdout.write(
      '[consumer-bundle-budget] Space, Paper, and Agent builds already fresh; skipping rebuild.\n'
    );
  }

  const check = spawnSync(
    process.execPath,
    ['tooling/scripts/measure-consumer-bundles.mjs', '--check'],
    { cwd: REPO_ROOT, env, stdio: 'inherit' }
  );
  process.exit(check.status ?? 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}

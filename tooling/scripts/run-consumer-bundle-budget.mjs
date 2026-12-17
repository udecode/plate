#!/usr/bin/env node
// Builds plitejs/platejs once, syncs Space/Paper/Agent in parallel, rebuilds
// only missing or stale template apps in parallel, and enforces the shrink-only
// consumer bundle budget.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectStaleDist, REPO_ROOT } from './consumer-bundle-parsers.mjs';
import { templateWebAbs, templateWebRel } from './template-layout.mjs';

const APPS = ['space', 'paper', 'agent'];
const TEST_FILE_RE = /(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u;
const SKIP_DIRS = new Set([
  '.git',
  '.next',
  '.open-next',
  '.wrangler',
  '__tests__',
  'coverage',
  'dist',
  'node_modules',
  'tmp',
]);

function appInputStampPath(root, appName) {
  return path.join(
    root,
    'private-apps',
    appName,
    'node_modules/.plate-bundle-build.sha256'
  );
}

export function computeAppBuildInputHash(root, appName) {
  const hash = createHash('sha256');
  const appRoot = path.join(root, 'private-apps', appName);
  const webRoot = templateWebAbs(root, appName);

  // Include synced package stamps so any plitejs/platejs dist change invalidates.
  for (const pkg of ['plitejs', 'platejs']) {
    const stamp = path.join(
      appRoot,
      'node_modules',
      `.plate-local-${pkg}.json`
    );
    hash.update(`pkg:${pkg}:`);
    hash.update(existsSync(stamp) ? readFileSync(stamp) : 'missing');
    hash.update('\0');
  }

  const walk = (dir) => {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(appRoot, full).replaceAll('\\', '/');
      if (TEST_FILE_RE.test(rel)) continue;
      const st = statSync(full);
      hash.update(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}\0`);
    }
  };

  walk(path.join(webRoot, 'src'));
  walk(path.join(appRoot, 'packages'));
  for (const configFile of [
    path.join(appRoot, 'package.json'),
    path.join(webRoot, 'package.json'),
    path.join(webRoot, 'vite.config.ts'),
    path.join(webRoot, 'next.config.ts'),
  ]) {
    if (!existsSync(configFile)) continue;
    const st = statSync(configFile);
    hash.update(
      `cfg:${path.relative(appRoot, configFile)}:${st.size}:${Math.trunc(st.mtimeMs)}\0`
    );
  }
  return hash.digest('hex');
}

function readAppInputStamp(root, appName) {
  const p = appInputStampPath(root, appName);
  return existsSync(p) ? readFileSync(p, 'utf-8').trim() : null;
}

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

function needsPackageBuild(root, force) {
  if (force) return true;
  const required = [
    path.join(root, 'packages/plitejs/dist/index.js'),
    path.join(root, 'packages/plitejs/dist/react/index.js'),
    path.join(root, 'packages/platejs/dist/react/index.js'),
    path.join(root, 'packages/platejs/dist/static/index.js'),
  ];
  if (required.some((file) => !existsSync(file))) return true;
  return detectStaleDist(root, { packagesOnly: true }).length > 0;
}

async function main() {
  const args = process.argv.slice(2);
  const force =
    args.includes('--force') ||
    process.env.PLATE_FRESH === '1' ||
    process.env.PLATE_FORCE_BUILD === '1';
  const env = { ...process.env, CI: '1', LEFTHOOK: '0' };

  if (needsPackageBuild(REPO_ROOT, force)) {
    const pkgBuild = spawnSync(
      'pnpm',
      ['turbo', 'run', 'build', '--filter=plitejs', '--filter=platejs'],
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

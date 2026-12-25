#!/usr/bin/env node
// Builds platejs once, syncs Space/Paper/Agent in parallel, rebuilds
// only missing or stale template apps in parallel, and enforces the shrink-only
// consumer bundle budget.
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  appInputStampPath,
  computeAppBuildInputHash,
  detectStaleDist,
  readAppInputStamp,
  REPO_ROOT,
} from './consumer-bundle-parsers.mjs';
import {
  hasPlateRuntimeInputChanged,
  recordAppBuiltPlateRuntimeInput,
} from './consumer-bundle/freshness.mjs';
import { needsPlateDistBuild } from './ensure-platejs-dist.mjs';
import {
  measureAppBundleArtifacts,
  runConsumerBundleCheck,
  startPackageConsumerBundles,
} from './measure-consumer-bundles.mjs';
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
    (/Packages: .+ synced dist from /u.test(output) &&
      !/\(runtime unchanged\)/u.test(output)) ||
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

function resolveAppBuildCommand(root, appName, baseEnv) {
  const appRoot = path.join(root, 'private-apps', appName);
  const webRoot = templateWebAbs(root, appName);
  const env =
    baseEnv.NODE_COMPILE_CACHE === undefined &&
    baseEnv.PLATE_NODE_COMPILE_CACHE !== '0'
      ? {
          ...baseEnv,
          NODE_COMPILE_CACHE: path.join(
            appRoot,
            'node_modules/.cache/node-compile-cache'
          ),
        }
      : baseEnv;

  if (appName === 'space' || appName === 'paper') {
    const viteBin = [
      path.join(webRoot, 'node_modules/vite/bin/vite.js'),
      path.join(appRoot, 'node_modules/vite/bin/vite.js'),
    ].find((candidate) => existsSync(candidate));
    if (viteBin) {
      return {
        args: [viteBin, 'build'],
        command: process.execPath,
        cwd: webRoot,
        directViteSpace: appName === 'space',
        env: { ...env, PLATE_BUNDLE_CLIENT_ONLY: '1' },
      };
    }
  }

  if (appName === 'agent') {
    const nextBin = path.join(webRoot, 'node_modules/next/dist/bin/next');
    if (existsSync(nextBin)) {
      return {
        args: [nextBin, 'build', '--experimental-build-mode=compile'],
        command: process.execPath,
        cwd: webRoot,
        directViteSpace: false,
        env: { ...env, NEXT_TELEMETRY_DISABLED: '1' },
      };
    }
  }

  return {
    args: ['run', 'build'],
    command: 'bun',
    cwd: appRoot,
    directViteSpace: false,
    env,
  };
}

async function prepareSyncEnv(root, baseEnv) {
  const consumersPath = path.join(
    root,
    'private-apps/shared/template-sync/check-consumers.mjs'
  );
  if (!existsSync(consumersPath)) return baseEnv;
  try {
    const mod = await import(pathToFileURL(consumersPath).href);
    if (typeof mod.prepareLocalDistEnv === 'function') {
      return mod.prepareLocalDistEnv(root, APPS, baseEnv);
    }
  } catch {
    // Fall back to per-app dist hashing if helper cannot be imported.
  }
  return baseEnv;
}

async function verifySpaceEagerChunkBudget(root) {
  const verifyScript = path.join(
    root,
    'private-apps/space/apps/web/scripts/verify-eager-chunks.mjs'
  );
  if (!existsSync(verifyScript)) return;
  const { verifyEagerChunks } = await import(pathToFileURL(verifyScript).href);
  const result = verifyEagerChunks({
    manifestPath: templateWebAbs(
      root,
      'space',
      'dist/client/.vite/manifest.json'
    ),
    skipTopLevelAwait: true,
  });
  process.stdout.write(
    `Space web loads ${result.files.length} chunks at startup (budget ${result.budget}).\n`
  );
}

async function syncTemplates(root, baseEnv, { onAppSynced } = {}) {
  const enginePath = path.join(
    root,
    'private-apps/shared/template-sync/engine.mjs'
  );
  const consumersPath = path.join(
    root,
    'private-apps/shared/template-sync/check-consumers.mjs'
  );
  if (existsSync(enginePath) && existsSync(consumersPath)) {
    try {
      const [{ runTemplateSync }, { prepareLocalDistContext }] =
        await Promise.all([
          import(pathToFileURL(enginePath).href),
          import(pathToFileURL(consumersPath).href),
        ]);
      if (
        typeof runTemplateSync === 'function' &&
        typeof prepareLocalDistContext === 'function'
      ) {
        const precomputedDist = prepareLocalDistContext(root, APPS);
        const syncMutated = new Set();
        const prevExitCode = process.exitCode;
        for (const appName of APPS) {
          const appRoot = path.join(root, 'private-apps', appName);
          const manifestPath = path.join(appRoot, 'tooling/sync-manifest.json');
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
          const result = runTemplateSync({
            argv: [
              '--local',
              '--no-build',
              '--packages-only',
              '--allow-unused',
            ],
            manifest,
            precomputedDist,
            root: appRoot,
          });
          if (process.exitCode && process.exitCode !== 0) {
            process.exit(process.exitCode);
          }
          const mutated = Boolean(result?.runtimeMutated);
          if (mutated) {
            syncMutated.add(appName);
          }
          onAppSynced?.(appName, mutated);
        }
        process.exitCode = prevExitCode;
        return syncMutated;
      }
    } catch {
      // Fall back to child sync-plate.mjs processes if shared engine cannot be imported.
    }
  }

  const syncEnv = await prepareSyncEnv(root, baseEnv);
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
          cwd: path.join(root, 'private-apps', appName),
          env: syncEnv,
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
  return new Set(
    syncResults
      .filter((res) => syncMutatedApp(res.output))
      .map((res) => res.label.slice('sync:'.length))
  );
}

async function main() {
  const args = process.argv.slice(2);
  const cliForce = args.includes('--force');
  const force =
    cliForce ||
    process.env.PLATE_FRESH === '1' ||
    process.env.PLATE_FORCE_BUILD === '1';
  const env = { ...process.env, CI: '1', LEFTHOOK: '0' };

  if (needsPlateDistBuild(REPO_ROOT, { env, force: cliForce })) {
    const buildVnextScript = path.join(
      REPO_ROOT,
      'packages/platejs/scripts/build-vnext.mjs'
    );
    const pkgBuild = existsSync(buildVnextScript)
      ? spawnSync(process.execPath, [buildVnextScript], {
          cwd: path.join(REPO_ROOT, 'packages/platejs'),
          env,
          stdio: 'inherit',
        })
      : spawnSync('pnpm', ['--filter', 'platejs', 'build'], {
          cwd: REPO_ROOT,
          env,
          stdio: 'inherit',
        });
    if (pkgBuild.status !== 0) {
      process.exit(pkgBuild.status ?? 1);
    }
  }

  // Start the 4 platejs consumer bundles immediately; they only depend on
  // packages/platejs/dist and overlap with template sync and app builds.
  const precomputedPackageBundles = startPackageConsumerBundles(REPO_ROOT);

  const precomputedAppResults = {};
  const launchedBuilds = new Map();
  const launchAppBuild = (appName) => {
    if (launchedBuilds.has(appName)) return launchedBuilds.get(appName);
    const spec = resolveAppBuildCommand(REPO_ROOT, appName, env);
    const runPromise = runBuffered(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      label: `build:${appName}`,
    }).then(async (res) => {
      if (res.code !== 0) return res;
      if (spec.directViteSpace) {
        await verifySpaceEagerChunkBudget(REPO_ROOT);
      }
      precomputedAppResults[appName] = await measureAppBundleArtifacts(
        REPO_ROOT,
        appName
      );
      return res;
    });
    const task = { appName, runPromise };
    launchedBuilds.set(appName, task);
    return task;
  };

  // Pipeline: launch each app's build the moment its local dist overlay finishes
  // so Paper/Agent syncing overlaps with Space's Vite build on the critical path.
  const syncMutated = await syncTemplates(REPO_ROOT, env, {
    onAppSynced(appName, mutated) {
      if (
        force ||
        mutated ||
        hasPlateRuntimeInputChanged(REPO_ROOT, appName) ||
        !hasBuiltAppOutput(REPO_ROOT, appName)
      ) {
        launchAppBuild(appName);
      }
    },
  });

  // Only hash apps upfront when we might skip rebuilding them; apps already
  // forced, mutated by sync, showing a newer synced platejs runtime stamp, or
  // missing outputs can launch builds first and hash their inputs while child
  // builds run.
  const definitelyBuild = new Set(
    APPS.filter(
      (appName) =>
        force ||
        syncMutated.has(appName) ||
        hasPlateRuntimeInputChanged(REPO_ROOT, appName) ||
        !hasBuiltAppOutput(REPO_ROOT, appName)
    )
  );
  const inputHashes = {};
  const maybeSkipApps = APPS.filter((appName) => !definitelyBuild.has(appName));
  for (const appName of maybeSkipApps) {
    inputHashes[appName] = computeAppBuildInputHash(REPO_ROOT, appName);
  }
  const staleArtifacts =
    maybeSkipApps.length === 0 || force
      ? []
      : detectStaleDist(REPO_ROOT, {
          plateDistFresh: true,
          precomputedAppHashes: inputHashes,
        });
  const appsToBuild =
    maybeSkipApps.length === 0
      ? [...APPS]
      : selectAppsToBuild({
          force,
          inputHashes: {
            ...Object.fromEntries(APPS.map((a) => [a, null])),
            ...inputHashes,
          },
          root: REPO_ROOT,
          staleArtifacts,
          syncMutated,
        });

  const buildSet = new Set(appsToBuild);

  if (appsToBuild.length > 0) {
    process.stdout.write(
      `[consumer-bundle-budget] building in parallel: ${appsToBuild.join(', ')}\n`
    );
    const buildTasks = appsToBuild.map((appName) => launchAppBuild(appName));

    // Overlap input hashing for building apps and artifact measurement for
    // already-fresh apps while the parallel child builds are running.
    for (const appName of APPS) {
      if (!(appName in inputHashes)) {
        inputHashes[appName] = computeAppBuildInputHash(REPO_ROOT, appName);
      }
      if (!buildSet.has(appName)) {
        precomputedAppResults[appName] = await measureAppBundleArtifacts(
          REPO_ROOT,
          appName
        );
      }
    }

    const buildResults = await Promise.all(
      buildTasks.map((task) => task.runPromise)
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
      recordAppBuiltPlateRuntimeInput(REPO_ROOT, appName);
    }
  } else {
    process.stdout.write(
      '[consumer-bundle-budget] Space, Paper, and Agent builds already fresh; skipping rebuild.\n'
    );
    await Promise.all(
      APPS.map(async (appName) => {
        precomputedAppResults[appName] = await measureAppBundleArtifacts(
          REPO_ROOT,
          appName
        );
      })
    );
  }

  // Every stale/missing app has just been rebuilt and stamped, and platejs dist
  // was already verified/built upfront, so pass [] to skip a duplicate filesystem walk.
  const remainingStale =
    appsToBuild.length === 0
      ? staleArtifacts
      : staleArtifacts.filter(
          (item) =>
            !appsToBuild.some(
              (appName) => item.artifact === appArtifactRel(REPO_ROOT, appName)
            ) && item.artifact !== 'packages/platejs/dist'
        );

  const exitCode = await runConsumerBundleCheck({
    precomputedAppHashes: inputHashes,
    precomputedAppResults:
      Object.keys(precomputedAppResults).length === APPS.length
        ? precomputedAppResults
        : null,
    precomputedPackageBundles,
    precomputedStaleArtifacts: remainingStale,
    root: REPO_ROOT,
    shouldCheck: true,
  });
  process.exit(exitCode);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}

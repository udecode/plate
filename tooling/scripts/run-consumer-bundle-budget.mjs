#!/usr/bin/env node
// Builds platejs once, syncs Space/Paper/Agent in parallel, rebuilds
// only missing or stale template apps in parallel, and enforces the shrink-only
// consumer bundle budget.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeAppBuildInputHash,
  detectStaleDist,
  readAppInputStamp,
  REPO_ROOT,
} from './consumer-bundle-parsers.mjs';
import {
  hasPlateRuntimeInputChanged,
  recordAppBuiltPlateRuntimeInput,
} from './consumer-bundle/freshness.mjs';
import {
  appArtifactRel,
  APPS,
  hasBuiltAppOutput,
  resolveAppBuildCommand,
  runBuffered,
  syncTemplates,
  verifySpaceEagerChunkBudget,
  writeAppInputStamp,
} from './consumer-bundle/runner.mjs';
import { needsPlateDistBuild } from './ensure-platejs-dist.mjs';
import {
  measureAppBundleArtifacts,
  runConsumerBundleCheck,
  startPackageConsumerBundles,
} from './measure-consumer-bundles.mjs';

export { computeAppBuildInputHash };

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

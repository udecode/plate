#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  ensureSharedPlaywrightBrowserPool,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_SHARDS_ENV_VAR,
} from '../../../tooling/scripts/shared-playwright-browser.mjs';
import {
  buildSharedBrowserPrewarmSpecs,
  pruneRedundantPrewarmRoutes,
  resolvePrewarmRoutes,
  resolveWavePlan,
  shouldUseSharedServerWavePlan,
} from './www-browser-prewarm.mjs';
import {
  BROWSER_PROD_DIST_DIR,
  resolveBrowserServerMode,
} from './www-browser-prod.mjs';
import {
  acquireSharedDistLock,
  killProcessGroup,
  prewarmRoutes,
  readWarmState,
  recordWarmedRoutes,
  SERVER_START_TIMEOUT_MS,
  SHARED_DIST_DIR_NAME,
  sharedDistLockPath,
  startManagedWwwServer,
} from './www-browser-server.mjs';

const appRoot = path.resolve(import.meta.dirname, '..');
const SHARED_DIST_LOCK_PATH = sharedDistLockPath(appRoot);
const [projectArg, ...rawArgs] = process.argv.slice(2);
const projects = (projectArg ?? '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);

if (projects.length === 0) {
  console.error(
    'Usage: node scripts/run-www-browser.mjs <project[,project...]> [args...]'
  );
  process.exit(1);
}

const passthroughArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
const playwrightArgs = passthroughArgs.filter((arg) => arg !== '--no-waves');
const require = createRequire(import.meta.url);
const playwrightPackagePath = require.resolve('@playwright/test/package.json');
const playwrightCli = path.join(path.dirname(playwrightPackagePath), 'cli.js');

let activeChild = null;
let serverChild = null;
let terminatingSignal = null;
const abortController = new AbortController();

const handleSignal = (signal) => {
  if (terminatingSignal) return;
  terminatingSignal = signal;
  abortController.abort();

  if (
    activeChild &&
    activeChild.exitCode === null &&
    activeChild.signalCode === null
  ) {
    activeChild.kill(signal);
  }

  killProcessGroup(serverChild, signal);
};

process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));

const exitForSignal = (signal) => {
  if (signal === 'SIGINT') process.exit(130);
  if (signal === 'SIGTERM') process.exit(143);
};

const runChild = (command, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: appRoot,
      env,
      stdio: 'inherit',
    });

    activeChild = child;

    child.once('error', (error) => {
      if (activeChild === child) activeChild = null;
      reject(error);
    });

    child.once('close', (code, signal) => {
      if (activeChild === child) activeChild = null;
      resolve({ code, signal });
    });
  });

const parseRequestedWorkers = (args) => {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--workers' || arg === '-j') {
      const value = Number.parseInt(args[i + 1] ?? '', 10);
      if (Number.isInteger(value) && value > 0) return value;
    } else if (arg.startsWith('--workers=')) {
      const value = Number.parseInt(arg.slice('--workers='.length), 10);
      if (Number.isInteger(value) && value > 0) return value;
    } else if (/^-j\d+$/u.test(arg)) {
      const value = Number.parseInt(arg.slice(2), 10);
      if (Number.isInteger(value) && value > 0) return value;
    }
  }
  return null;
};
const requestedWorkers = parseRequestedWorkers(passthroughArgs);
const hasExplicitWorkers = requestedWorkers !== null;
const defaultWorkerArgs =
  !hasExplicitWorkers && projects.length > 1
    ? [`--workers=${projects.length}`]
    : [];
// Single shared Chromium/Firefox processes serialize browser/GPU/Gecko work
// when 4+ workers run concurrently, while per-worker browsers leak WindowServer
// Mach ports on macOS 27.x. Shard high-worker runs across a small pool (2
// workers per server, collapsing to 1 under watchdog WindowServer pressure) so
// workers stay parallel without per-wave churn.
const sharedBrowserShardCount = Math.max(
  ...projects.map((project) =>
    resolveSharedBrowserShardCount(project, {
      env: process.env,
      requestedWorkers,
    })
  )
);
const sharedShardEnv =
  sharedBrowserShardCount > 1
    ? { [SHARED_BROWSER_SHARDS_ENV_VAR]: String(sharedBrowserShardCount) }
    : {};

const playwrightCacheDir = path.join(
  appRoot,
  '.tmp/playwright-transform-cache',
  createHash('sha256')
    .update(JSON.stringify({ args: playwrightArgs, projects }))
    .digest('hex')
    .slice(0, 12)
);

const runPlaywright = (env, extraArgs = playwrightArgs) => {
  const childEnv = {
    ...env,
    ...sharedShardEnv,
    ...(projects.length > 1
      ? { PLATE_WWW_PROJECT_ORDER: projects.join(',') }
      : {}),
    PWTEST_CACHE_DIR: env.PWTEST_CACHE_DIR || playwrightCacheDir,
  };
  return runChild(
    process.execPath,
    [
      playwrightCli,
      'test',
      '--config',
      'playwright.config.ts',
      ...projects.map((project) => `--project=${project}`),
      ...defaultWorkerArgs,
      ...extraArgs,
    ],
    childEnv
  );
};

const isListMode = passthroughArgs.includes('--list');
const needsManagedServer = !process.env.PLAYWRIGHT_BASE_URL && !isListMode;
const isSharedProdEnv =
  !needsManagedServer &&
  process.env.PLATE_WWW_SHARED_SERVER === '1' &&
  process.env.PLATE_WWW_SERVER_MODE === 'prod';
const prewarmTargetRoutes =
  isListMode || isSharedProdEnv
    ? []
    : pruneRedundantPrewarmRoutes(
        resolvePrewarmRoutes(appRoot, passthroughArgs)
      );
const wavePlan =
  isListMode || isSharedProdEnv
    ? null
    : resolveWavePlan(appRoot, passthroughArgs);

const runWavePipeline = async ({
  baseEnv,
  baseURL,
  plan,
  warmStatePath = null,
}) => {
  const prewarmDeadline = Date.now() + SERVER_START_TIMEOUT_MS;
  const stageReady = [];
  const warmedSet = warmStatePath ? readWarmState(warmStatePath) : new Set();

  // Warm each generateStaticParams route family sequentially in the
  // background (preserving prerender-manifest.json write safety) while
  // independent Playwright waves execute concurrently.
  let chain = Promise.resolve();
  for (const stage of plan.stages) {
    const stagePromise = chain.then(async () => {
      const warmed = await prewarmRoutes(
        baseURL,
        [stage.leader, ...stage.followups],
        prewarmDeadline,
        abortController.signal,
        { alreadyWarmed: warmedSet }
      );
      for (const route of warmed) warmedSet.add(route);
      if (warmStatePath && warmed.length > 0) {
        recordWarmedRoutes(warmStatePath, warmed);
      }
    });
    stagePromise.catch(() => {});
    stageReady.push(stagePromise);
    chain = stagePromise;
  }

  let combinedCode = 0;
  let waveSignal = null;
  for (const wave of plan.waves) {
    if (terminatingSignal) {
      waveSignal = terminatingSignal;
      break;
    }
    if (wave.requiredStage >= 0) {
      await stageReady[wave.requiredStage];
    }
    if (terminatingSignal) {
      waveSignal = terminatingSignal;
      break;
    }
    const result = await runPlaywright(baseEnv, [
      ...plan.sharedArgs,
      ...wave.specs,
    ]);
    if (result.signal) {
      waveSignal = result.signal;
      break;
    }
    if ((result.code ?? 1) !== 0 && combinedCode === 0) {
      combinedCode = result.code ?? 1;
    }
  }

  if (!waveSignal) {
    await chain;
  }
  return {
    code: waveSignal ? 1 : combinedCode,
    signal: terminatingSignal ?? waveSignal,
  };
};

const prewarmSharedBrowsers = (pool) => {
  if (!pool?.prewarm || isListMode) return;
  for (const spec of buildSharedBrowserPrewarmSpecs(projects, {
    env: { ...process.env, ...sharedShardEnv },
  })) {
    void pool.prewarm(spec.browserName, spec.launchOptions, spec.options);
  }
};

if (!needsManagedServer) {
  let sharedBrowserPool = null;
  try {
    const isSharedServer =
      !isListMode &&
      Boolean(process.env.PLAYWRIGHT_BASE_URL) &&
      process.env.PLATE_WWW_SHARED_SERVER === '1';
    const isSharedProdServer =
      isSharedServer && process.env.PLATE_WWW_SERVER_MODE === 'prod';
    const warmStatePath = process.env.PLATE_WWW_SHARED_WARM_STATE;
    const alreadyWarmed =
      isSharedServer && !isSharedProdServer
        ? readWarmState(warmStatePath)
        : new Set();

    if (
      isSharedServer &&
      !isSharedProdServer &&
      shouldUseSharedServerWavePlan(wavePlan, alreadyWarmed)
    ) {
      sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
        argv: passthroughArgs,
      });
      prewarmSharedBrowsers(sharedBrowserPool);
      const result = await runWavePipeline({
        baseEnv: {
          ...process.env,
          ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
          PLATE_WWW_PREWARMED: '1',
        },
        baseURL: process.env.PLAYWRIGHT_BASE_URL,
        plan: wavePlan,
        warmStatePath,
      });

      exitForSignal(result.signal);
      process.exit(result.code);
    }

    if (!isListMode) {
      const [warmed, poolResult] = await Promise.all([
        isSharedServer && !isSharedProdServer && prewarmTargetRoutes.length > 0
          ? prewarmRoutes(
              process.env.PLAYWRIGHT_BASE_URL,
              prewarmTargetRoutes,
              Date.now() + SERVER_START_TIMEOUT_MS,
              abortController.signal,
              { alreadyWarmed }
            )
          : Promise.resolve([]),
        ensureSharedPlaywrightBrowserPool({
          argv: passthroughArgs,
        }).then((pool) => {
          prewarmSharedBrowsers(pool);
          return pool;
        }),
      ]);
      sharedBrowserPool = poolResult;
      if (terminatingSignal) {
        exitForSignal(terminatingSignal);
      }
      if (isSharedServer && !isSharedProdServer && warmed.length > 0) {
        recordWarmedRoutes(warmStatePath, warmed);
      }
    }
    const result = await runPlaywright({
      ...process.env,
      ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
      ...(process.env.PLATE_WWW_SHARED_SERVER === '1'
        ? { PLATE_WWW_PREWARMED: '1' }
        : {}),
    });

    exitForSignal(terminatingSignal ?? result.signal);
    process.exit(result.code ?? 1);
  } catch (error) {
    console.error(error);
    process.exit(1);
  } finally {
    await sharedBrowserPool?.close();
  }
}

const serverMode = resolveBrowserServerMode({
  env: process.env,
  routes: prewarmTargetRoutes,
});
const isProdServerMode = serverMode === 'prod';
const holdsSharedDistLock =
  !isProdServerMode &&
  !process.env.PLATE_WWW_DIST_DIR &&
  acquireSharedDistLock(SHARED_DIST_LOCK_PATH);
const managedDistDirName = isProdServerMode
  ? (process.env.PLATE_WWW_DIST_DIR ?? BROWSER_PROD_DIST_DIR)
  : process.env.PLATE_WWW_DIST_DIR
    ? null
    : holdsSharedDistLock
      ? SHARED_DIST_DIR_NAME
      : `.next-plite-${process.pid}-${Date.now()}`;
const ephemeralDistDir =
  !isProdServerMode && managedDistDirName && !holdsSharedDistLock
    ? path.join(appRoot, managedDistDirName)
    : null;

let exitCode = 1;
let exitSignal = null;
let sharedBrowserPool = null;
let managedServer = null;

try {
  const [serverResult, poolResult] = await Promise.all([
    startManagedWwwServer({
      appRoot,
      distDirName: managedDistDirName,
      env: process.env,
      mode: serverMode,
      onActiveChild: (child) => {
        activeChild = child;
      },
      onServerChild: (child) => {
        serverChild = child;
      },
      prewarmTargetRoutes:
        isProdServerMode || wavePlan ? [] : prewarmTargetRoutes,
      signal: abortController.signal,
    }),
    ensureSharedPlaywrightBrowserPool({
      argv: passthroughArgs,
    }).then((pool) => {
      prewarmSharedBrowsers(pool);
      return pool;
    }),
  ]);
  managedServer = serverResult;
  sharedBrowserPool = poolResult;

  if (terminatingSignal || !managedServer) {
    exitSignal = terminatingSignal;
  } else if (!isProdServerMode && wavePlan) {
    const result = await runWavePipeline({
      baseEnv: {
        ...process.env,
        ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
        PLATE_WWW_PREWARMED: '1',
        PLAYWRIGHT_BASE_URL: managedServer.baseURL,
      },
      baseURL: managedServer.baseURL,
      plan: wavePlan,
    });
    exitSignal = result.signal;
    exitCode = result.code;
  } else {
    const result = await runPlaywright({
      ...process.env,
      ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
      PLATE_WWW_PREWARMED: '1',
      PLATE_WWW_SERVER_VERIFIED: '1',
      PLAYWRIGHT_BASE_URL: managedServer.baseURL,
    });

    exitSignal = terminatingSignal ?? result.signal;
    exitCode = result.code ?? 1;
  }
} catch (error) {
  exitSignal = terminatingSignal;
  if (!terminatingSignal) {
    console.error(error);
  }
} finally {
  await Promise.all([managedServer?.close(), sharedBrowserPool?.close()]);
  managedServer = null;
  serverChild = null;
  sharedBrowserPool = null;

  if (holdsSharedDistLock) {
    rmSync(SHARED_DIST_LOCK_PATH, { force: true });
  }
  if (ephemeralDistDir) {
    rmSync(ephemeralDistDir, { force: true, recursive: true });
  }
}

exitForSignal(exitSignal);
process.exit(exitCode);

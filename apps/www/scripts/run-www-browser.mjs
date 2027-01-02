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

const appRoot = path.resolve(import.meta.dirname, '..');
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

  if (serverChild?.pid) {
    try {
      process.kill(-serverChild.pid, signal);
    } catch {
      serverChild.kill(signal);
    }
  }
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

let prewarmModule = null;
const loadPrewarmModule = async () => {
  prewarmModule ??= await import('./www-browser-prewarm.mjs');
  return prewarmModule;
};

let serverModule = null;
const loadServerModule = async () => {
  serverModule ??= await import('./www-browser-server.mjs');
  return serverModule;
};

const prewarmSharedBrowsers = async (pool) => {
  if (
    !pool?.prewarm ||
    isListMode ||
    process.env.PLATE_PW_SHARED_BROWSER_PREWARMED === '1'
  ) {
    return;
  }
  const { buildSharedBrowserPrewarmSpecs } = await loadPrewarmModule();
  for (const spec of buildSharedBrowserPrewarmSpecs(projects, {
    env: { ...process.env, ...sharedShardEnv },
  })) {
    void pool.prewarm(spec.browserName, spec.launchOptions, spec.options);
  }
};

const runWavePipeline = async ({
  baseEnv,
  baseURL,
  plan,
  warmStatePath = null,
}) => {
  const {
    prewarmRoutes,
    readWarmState,
    recordWarmedRoutes,
    SERVER_START_TIMEOUT_MS,
  } = await loadServerModule();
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

const acquirePrewarmedPool = async () => {
  const pool = await ensureSharedPlaywrightBrowserPool({
    argv: passthroughArgs,
  });
  await prewarmSharedBrowsers(pool);
  return pool;
};

if (isSharedProdEnv || isListMode) {
  let sharedBrowserPool = null;
  try {
    if (!isListMode) {
      sharedBrowserPool = await acquirePrewarmedPool();
      if (terminatingSignal) exitForSignal(terminatingSignal);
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

const [
  {
    pruneRedundantPrewarmRoutes,
    resolvePrewarmRoutes,
    resolveWavePlan,
    shouldUseSharedServerWavePlan,
  },
  { BROWSER_PROD_DIST_DIR, resolveBrowserServerMode },
  {
    acquireSharedDistLock,
    prewarmRoutes,
    readWarmState,
    recordWarmedRoutes,
    SERVER_START_TIMEOUT_MS,
    SHARED_DIST_DIR_NAME,
    sharedDistLockPath,
    startManagedWwwServer,
  },
] = await Promise.all([
  loadPrewarmModule(),
  import('./www-browser-prod.mjs'),
  loadServerModule(),
]);

const SHARED_DIST_LOCK_PATH = sharedDistLockPath(appRoot);
const prewarmTargetRoutes = pruneRedundantPrewarmRoutes(
  resolvePrewarmRoutes(appRoot, passthroughArgs)
);
const serverMode = needsManagedServer
  ? resolveBrowserServerMode({
      env: process.env,
      routes: prewarmTargetRoutes,
    })
  : 'dev';
const isProdServerMode = serverMode === 'prod';
const wavePlan = isProdServerMode
  ? null
  : resolveWavePlan(appRoot, passthroughArgs);

if (!needsManagedServer) {
  let sharedBrowserPool = null;
  try {
    const isSharedDevServer = process.env.PLATE_WWW_SHARED_SERVER === '1';
    const warmStatePath = process.env.PLATE_WWW_SHARED_WARM_STATE;
    const alreadyWarmed = isSharedDevServer
      ? readWarmState(warmStatePath)
      : new Set();

    if (
      isSharedDevServer &&
      shouldUseSharedServerWavePlan(wavePlan, alreadyWarmed)
    ) {
      sharedBrowserPool = await acquirePrewarmedPool();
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

    const [warmed, poolResult] = await Promise.all([
      isSharedDevServer && prewarmTargetRoutes.length > 0
        ? prewarmRoutes(
            process.env.PLAYWRIGHT_BASE_URL,
            prewarmTargetRoutes,
            Date.now() + SERVER_START_TIMEOUT_MS,
            abortController.signal,
            { alreadyWarmed }
          )
        : Promise.resolve([]),
      acquirePrewarmedPool(),
    ]);
    sharedBrowserPool = poolResult;
    if (terminatingSignal) exitForSignal(terminatingSignal);
    if (isSharedDevServer && warmed.length > 0) {
      recordWarmedRoutes(warmStatePath, warmed);
    }
    const result = await runPlaywright({
      ...process.env,
      ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
      ...(isSharedDevServer ? { PLATE_WWW_PREWARMED: '1' } : {}),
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
      deferReadyWait: isProdServerMode,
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
    acquirePrewarmedPool(),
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
    const prewarmAbort = new AbortController();
    const onOuterAbort = () => prewarmAbort.abort();
    abortController.signal.addEventListener('abort', onOuterAbort, {
      once: true,
    });
    if (isProdServerMode && prewarmTargetRoutes.length > 0) {
      // Warm dynamic prod SSR routes in the background while Playwright boots
      // its CLI and worker processes so initial page.goto() hits warm SSR modules.
      void prewarmRoutes(
        managedServer.baseURL,
        prewarmTargetRoutes,
        Date.now() + SERVER_START_TIMEOUT_MS,
        prewarmAbort.signal
      ).catch(() => {});
    }
    let result;
    try {
      result = await runPlaywright({
        ...process.env,
        ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
        PLATE_WWW_PREWARMED: '1',
        ...(isProdServerMode
          ? { PLATE_WWW_SERVER_STARTING: '1' }
          : { PLATE_WWW_SERVER_VERIFIED: '1' }),
        PLAYWRIGHT_BASE_URL: managedServer.baseURL,
      });
    } finally {
      prewarmAbort.abort();
      abortController.signal.removeEventListener('abort', onOuterAbort);
    }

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

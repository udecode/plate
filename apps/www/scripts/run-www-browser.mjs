#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { ensureSharedPlaywrightBrowserPool } from '../../../tooling/scripts/shared-playwright-browser.mjs';
import { resolvePrewarmRoutes } from './www-browser-prewarm.mjs';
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

const hasExplicitWorkers = passthroughArgs.some(
  (arg) =>
    arg === '--workers' ||
    arg.startsWith('--workers=') ||
    arg === '-j' ||
    arg.startsWith('-j')
);
const defaultWorkerArgs =
  !hasExplicitWorkers && projects.length > 1
    ? [`--workers=${projects.length}`]
    : [];

const runPlaywright = (env) =>
  runChild(
    process.execPath,
    [
      playwrightCli,
      'test',
      '--config',
      'playwright.config.ts',
      ...projects.map((project) => `--project=${project}`),
      ...defaultWorkerArgs,
      ...passthroughArgs,
    ],
    env
  );

const isListMode = passthroughArgs.includes('--list');
const needsManagedServer = !process.env.PLAYWRIGHT_BASE_URL && !isListMode;
const prewarmTargetRoutes = isListMode
  ? []
  : resolvePrewarmRoutes(appRoot, passthroughArgs);

if (!needsManagedServer) {
  let sharedBrowserPool = null;
  try {
    if (!isListMode) {
      if (
        process.env.PLAYWRIGHT_BASE_URL &&
        process.env.PLATE_WWW_SHARED_SERVER === '1' &&
        prewarmTargetRoutes.length > 0
      ) {
        const warmStatePath = process.env.PLATE_WWW_SHARED_WARM_STATE;
        const alreadyWarmed = readWarmState(warmStatePath);
        const warmed = await prewarmRoutes(
          process.env.PLAYWRIGHT_BASE_URL,
          prewarmTargetRoutes,
          Date.now() + SERVER_START_TIMEOUT_MS,
          abortController.signal,
          { alreadyWarmed }
        );
        if (terminatingSignal) {
          exitForSignal(terminatingSignal);
        }
        recordWarmedRoutes(warmStatePath, warmed);
      }

      sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
        argv: passthroughArgs,
      });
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

const holdsSharedDistLock =
  !process.env.PLATE_WWW_DIST_DIR &&
  acquireSharedDistLock(SHARED_DIST_LOCK_PATH);
const managedDistDirName = process.env.PLATE_WWW_DIST_DIR
  ? null
  : holdsSharedDistLock
    ? SHARED_DIST_DIR_NAME
    : `.next-plite-${process.pid}-${Date.now()}`;
const ephemeralDistDir =
  managedDistDirName && !holdsSharedDistLock
    ? path.join(appRoot, managedDistDirName)
    : null;

let exitCode = 1;
let exitSignal = null;
let sharedBrowserPool = null;
let managedServer = null;

try {
  managedServer = await startManagedWwwServer({
    appRoot,
    distDirName: managedDistDirName,
    env: process.env,
    onActiveChild: (child) => {
      activeChild = child;
    },
    onServerChild: (child) => {
      serverChild = child;
    },
    prewarmTargetRoutes,
    signal: abortController.signal,
  });

  if (terminatingSignal || !managedServer) {
    exitSignal = terminatingSignal;
  } else {
    sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
      argv: passthroughArgs,
    });
    const result = await runPlaywright({
      ...process.env,
      ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
      PLATE_WWW_PREWARMED: '1',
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
  await managedServer?.close();
  managedServer = null;
  serverChild = null;
  await sharedBrowserPool?.close();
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

#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { createRequire } from 'node:module';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const SERVER_START_TIMEOUT_MS = 300_000;
const READY_POLL_INTERVAL_MS = 250;
const SERVER_STOP_GRACE_MS = 5000;
const MAX_BUFFERED_LINES = 200;
const LOCAL_URL_PATTERN = /^\s*-\s*Local:\s*(https?:\/\/\S+)\s*$/;

const appRoot = path.resolve(import.meta.dirname, '..');
const expectedRoot = realpathSync(appRoot);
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
const nextPackagePath = require.resolve('next/package.json');
const nextCli = path.join(path.dirname(nextPackagePath), 'dist', 'bin', 'next');

let activeChild = null;
let serverChild = null;
let terminatingSignal = null;
const abortController = new AbortController();

const killProcessGroup = (child, signal) => {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);

      return;
    } catch (error) {
      if (error?.code === 'ESRCH') return;
    }
  }

  try {
    child.kill(signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
};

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

const waitForAbortableDelay = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();

      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal.addEventListener('abort', onAbort, { once: true });
  });

const requestReady = (url, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));

      return;
    }

    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const request = (url.protocol === 'https:' ? httpsGet : httpGet)(
      url,
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => {
          finish(resolve, {
            body: Buffer.concat(chunks).toString('utf-8'),
            statusCode: response.statusCode ?? 0,
          });
        });
        response.once('error', (error) => finish(reject, error));
      }
    );

    const onAbort = () => {
      request.destroy(new Error('Aborted'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    request.setTimeout(Math.max(1000, timeoutMs), () => {
      request.destroy(new Error(`Timed out probing ${url}`));
    });
    request.once('error', (error) => finish(reject, error));
  });

const stopServer = async (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const closed = new Promise((resolve) => {
    child.once('close', resolve);
  });

  killProcessGroup(child, 'SIGTERM');

  const timer = setTimeout(() => {
    killProcessGroup(child, 'SIGKILL');
  }, SERVER_STOP_GRACE_MS);

  await closed;
  clearTimeout(timer);
};

const startManagedServer = async (ephemeralDistDirName) => {
  const skipRegistryBuild = process.env.PLATE_WWW_SKIP_REGISTRY_BUILD === '1';

  if (!skipRegistryBuild) {
    const registryResult = await runChild('pnpm', ['run', 'build:registry'], {
      ...process.env,
    });

    if (terminatingSignal) return null;
    if (registryResult.code !== 0) {
      throw new Error(
        `pnpm run build:registry failed with exit code ${registryResult.code ?? 1}`
      );
    }
  }

  const docsResult = await runChild('pnpm', ['run', 'build:source:dev'], {
    ...process.env,
    PLATE_WWW_DYNAMIC_DOCS: '1',
  });

  if (terminatingSignal) return null;
  if (docsResult.code !== 0) {
    throw new Error(
      `pnpm run build:source:dev failed with exit code ${docsResult.code ?? 1}`
    );
  }

  const requestedPort = process.env.PLAYWRIGHT_PORT ?? '0';
  const serverEnv = {
    ...process.env,
    PLATE_WWW_DEV_SOURCE: '1',
    PLATE_WWW_DYNAMIC_DOCS: '1',
    PLATE_WWW_PLITE: '1',
    PLATE_WWW_SYNC_DEMO: '1',
    ...(ephemeralDistDirName
      ? { PLATE_WWW_DIST_DIR: ephemeralDistDirName }
      : {}),
  };

  if (!process.env.PLAYWRIGHT_PORT) {
    delete serverEnv.PORT;
  }

  // Let next dev bind port 0 directly so the OS assigns a free port atomically
  // without a probe-and-release EADDRINUSE race.
  const child = spawn(
    process.execPath,
    [nextCli, 'dev', '--port', requestedPort],
    {
      cwd: appRoot,
      detached: process.platform !== 'win32',
      env: serverEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  serverChild = child;

  const recentOutput = [];
  const pushOutput = (prefix, line) => {
    recentOutput.push(`${prefix}${line}`);
    if (recentOutput.length > MAX_BUFFERED_LINES) {
      recentOutput.shift();
    }
  };

  let resolveLocalUrl;
  const localUrlPromise = new Promise((resolve) => {
    resolveLocalUrl = resolve;
  });

  let stdoutBuffer = '';
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString('utf-8');
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const cleanLine = stripVTControlCharacters(rawLine);
      pushOutput('[WebServer] ', cleanLine);

      const match = LOCAL_URL_PATTERN.exec(cleanLine);

      if (match) {
        resolveLocalUrl(match[1]);
      }
    }
  });

  let stderrBuffer = '';
  child.stderr.on('data', (chunk) => {
    stderrBuffer += chunk.toString('utf-8');
    const lines = stderrBuffer.split(/\r?\n/);
    stderrBuffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const cleanLine = stripVTControlCharacters(rawLine);
      pushOutput('[WebServer] ', cleanLine);
      process.stderr.write(`[WebServer] ${rawLine}\n`);
    }
  });

  let serverExited = false;
  let serverExitReason = null;
  const serverAbort = new AbortController();
  const serverSignal = AbortSignal.any([
    abortController.signal,
    serverAbort.signal,
  ]);
  const serverExitPromise = new Promise((resolve) => {
    child.once('error', (error) => {
      serverExited = true;
      serverExitReason = `Next dev server failed to spawn: ${error.message}`;
      serverAbort.abort();
      resolve();
    });
    child.once('close', (code, signal) => {
      serverExited = true;
      serverExitReason = signal
        ? `Next dev server exited on signal ${signal}`
        : `Next dev server exited with code ${code ?? 1}`;
      serverAbort.abort();
      resolve();
    });
  });

  const formatStartupError = (message) => {
    const logs = recentOutput.join('\n');

    return new Error(logs ? `${message}\n${logs}` : message);
  };

  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  let timeoutId;
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(
      () => resolve('timeout'),
      Math.max(1, deadline - Date.now())
    );
  });
  const abortPromise = new Promise((resolve) => {
    if (abortController.signal.aborted) {
      resolve('aborted');

      return;
    }
    abortController.signal.addEventListener('abort', () => resolve('aborted'), {
      once: true,
    });
  });

  const firstEvent = await Promise.race([
    localUrlPromise.then((url) => ({ kind: 'url', url })),
    serverExitPromise.then(() => ({ kind: 'exit' })),
    timeoutPromise.then(() => ({ kind: 'timeout' })),
    abortPromise.then(() => ({ kind: 'aborted' })),
  ]);

  clearTimeout(timeoutId);

  if (firstEvent.kind === 'aborted') return null;
  if (firstEvent.kind === 'exit') {
    throw formatStartupError(
      serverExitReason ?? 'Next dev server exited before reporting a port'
    );
  }
  if (firstEvent.kind === 'timeout') {
    throw formatStartupError(
      `Timed out waiting ${SERVER_START_TIMEOUT_MS}ms for Next dev server URL`
    );
  }

  const baseURL = firstEvent.url;
  const readyURL = new URL('/api/plite/ready', baseURL);

  while (Date.now() < deadline) {
    if (terminatingSignal || serverExited) break;

    try {
      const response = await requestReady(
        readyURL,
        deadline - Date.now(),
        serverSignal
      );

      if (response.statusCode === 200) {
        const payload = JSON.parse(response.body);

        if (!payload.plite || !payload.devSource || !payload.dynamicDocs) {
          throw new Error(
            `Managed www server at ${baseURL} is not in Plite dev mode: ${JSON.stringify(payload)}`
          );
        }

        if (payload.root !== expectedRoot) {
          throw new Error(
            `Managed www server at ${baseURL} serves ${payload.root ?? 'unknown root'} instead of ${expectedRoot}`
          );
        }

        return baseURL;
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('Managed www server at ')
      ) {
        throw error;
      }
    }

    if (terminatingSignal || serverExited) break;
    await waitForAbortableDelay(READY_POLL_INTERVAL_MS, serverSignal);
  }

  if (terminatingSignal) return null;
  if (serverExited) {
    throw formatStartupError(
      serverExitReason ?? 'Next dev server exited before /api/plite/ready'
    );
  }

  throw formatStartupError(
    `Timed out waiting ${SERVER_START_TIMEOUT_MS}ms for ${readyURL}`
  );
};

const runPlaywright = (env) =>
  runChild(
    process.execPath,
    [
      playwrightCli,
      'test',
      '--config',
      'playwright.config.ts',
      ...projects.map((project) => `--project=${project}`),
      ...passthroughArgs,
    ],
    env
  );

const needsManagedServer =
  !process.env.PLAYWRIGHT_BASE_URL && !passthroughArgs.includes('--list');

if (!needsManagedServer) {
  try {
    const result = await runPlaywright({ ...process.env });

    exitForSignal(terminatingSignal ?? result.signal);
    process.exit(result.code ?? 1);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

const ephemeralDistDirName = !process.env.PLATE_WWW_DIST_DIR
  ? `.next-plite-${process.pid}-${Date.now()}`
  : null;
const ephemeralDistDir = ephemeralDistDirName
  ? path.join(appRoot, ephemeralDistDirName)
  : null;

let exitCode = 1;
let exitSignal = null;

try {
  const baseURL = await startManagedServer(ephemeralDistDirName);

  if (terminatingSignal || !baseURL) {
    exitSignal = terminatingSignal;
  } else {
    const result = await runPlaywright({
      ...process.env,
      PLAYWRIGHT_BASE_URL: baseURL,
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
  await stopServer(serverChild);
  serverChild = null;

  if (ephemeralDistDir) {
    rmSync(ephemeralDistDir, { force: true, recursive: true });
  }
}

exitForSignal(exitSignal);
process.exit(exitCode);

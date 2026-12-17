#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { ensureSharedPlaywrightBrowserPool } from '../../../tooling/scripts/shared-playwright-browser.mjs';
import { hasRegistryOutputs } from './registry-cache.mjs';

const SERVER_START_TIMEOUT_MS = 300_000;
const READY_POLL_INTERVAL_MS = 250;
const SERVER_STOP_GRACE_MS = 5000;
const MAX_BUFFERED_LINES = 200;
const LOCAL_URL_PATTERN = /^\s*-\s*Local:\s*(https?:\/\/\S+)\s*$/;
const SHARED_DIST_DIR_NAME = '.next-plite-browser';
const REQUIRED_GENERATED_MANIFESTS = [
  'src/generated/api-reference-manifest.json',
  'src/generated/component-props-manifest.json',
  'src/generated/docs-search-index-en.json',
  'src/generated/docs-search-index-cn.json',
  'src/generated/docs-search-api-anchors.json',
];
const SPEC_ROUTE_PATTERN =
  /['"`](\/(?:(?:blocks|docs|cn\/docs|create)(?:\/[a-zA-Z0-9_-]+)*|view(?:\/[a-zA-Z0-9_-]+)+))(?=['"`?#])/gu;
const WARMUP_FAMILIES = [
  {
    canonical: '/blocks/editor-basic',
    family: '/blocks',
    pattern: /['"`]\/blocks\/[a-zA-Z0-9/_-]+/u,
  },
  {
    canonical: '/docs/diff',
    family: '/docs',
    pattern: /['"`]\/docs(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
  {
    canonical: '/cn/docs/components/block-menu',
    family: '/cn/docs',
    pattern: /['"`]\/cn\/docs(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
  {
    canonical: '/view/editor-ai',
    family: '/view',
    pattern: /['"`]\/view\/[a-zA-Z0-9/_-]+/u,
  },
  {
    canonical: '/create',
    family: '/create',
    pattern: /['"`]\/create(?:\/[a-zA-Z0-9/_-]+)?['"`?#]/u,
  },
];

const routeFamily = (route) => {
  // Dedicated routes compile independently from /docs/[[...slug]].
  if (
    route === '/docs/examples/html-export' ||
    route === '/cn/docs/examples/html-export'
  ) {
    return route;
  }
  if (route.startsWith('/docs/releases/')) return '/docs/releases';
  if (route.startsWith('/docs')) return '/docs';
  if (route.startsWith('/cn/docs')) return '/cn/docs';
  if (route.startsWith('/blocks')) return '/blocks';
  if (route.startsWith('/view')) return '/view';
  if (route.startsWith('/create')) return '/create';
  return route;
};

const appRoot = path.resolve(import.meta.dirname, '..');
const expectedRoot = realpathSync(appRoot);
const SHARED_DIST_LOCK_PATH = path.join(
  tmpdir(),
  `plate-www-browser-${createHash('sha256').update(expectedRoot).digest('hex').slice(0, 12)}.lock`
);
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
let stoppingServer = false;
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

const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

const acquireSharedDistLock = (lockPath) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeFileSync(fd, `${process.pid}\n`, 'utf-8');
      closeSync(fd);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') return false;
      try {
        const ownerPid = Number(readFileSync(lockPath, 'utf-8').trim());
        if (isProcessAlive(ownerPid)) return false;
        unlinkSync(lockPath);
      } catch {
        return false;
      }
    }
  }
  return false;
};

const resolvePrewarmRoutes = (args) => {
  const routes = new Set();

  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    const candidate = arg.replace(/(?::\d+)+$/u, '');
    if (!/\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(candidate)) continue;

    const filePath = [
      path.resolve(appRoot, candidate),
      path.resolve(appRoot, 'tests/browser', candidate),
    ].find((resolved) => existsSync(resolved) && statSync(resolved).isFile());

    if (!filePath) continue;

    const source = readFileSync(filePath, 'utf-8');
    const families = new Set();
    for (const match of source.matchAll(SPEC_ROUTE_PATTERN)) {
      routes.add(match[1]);
      families.add(routeFamily(match[1]));
    }
    for (const family of WARMUP_FAMILIES) {
      if (family.pattern.test(source) && !families.has(family.family)) {
        routes.add(family.canonical);
        families.add(family.family);
      }
    }
    if (routes.size === 0) {
      routes.add('/blocks/editor-basic');
    }
  }

  return [...routes];
};

const orderPrewarmRoutes = (routes) => {
  const firstByFamily = new Map();
  const followups = [];

  for (const route of routes) {
    const family = routeFamily(route);
    if (firstByFamily.has(family)) {
      followups.push(route);
    } else {
      firstByFamily.set(family, route);
    }
  }

  return [...firstByFamily.values(), ...followups];
};

const prewarmRoutes = async (baseURL, routes, deadline, signal) => {
  if (routes.length === 0) return;

  // Next.js dev updates prerender-manifest.json with non-atomic readFile +
  // writeFile inside getStaticPaths. Warm one route per handler sequentially
  // first so every dynamic route entry is written before sibling routes or
  // Playwright workers trigger background static-paths refreshes.
  for (const route of orderPrewarmRoutes(routes)) {
    if (signal.aborted) return;
    const response = await requestReady(
      new URL(route, baseURL),
      Math.max(1000, deadline - Date.now()),
      signal
    );

    if (response.statusCode >= 500) {
      throw new Error(
        `Managed www server at ${baseURL} returned ${response.statusCode} while prewarming ${route}`
      );
    }
  }
};

const startManagedServer = async (distDirName, prewarmTargetRoutes) => {
  const skipRegistryBuild = process.env.PLATE_WWW_SKIP_REGISTRY_BUILD === '1';

  if (!skipRegistryBuild || !hasRegistryOutputs(appRoot)) {
    const registryArgs = skipRegistryBuild
      ? ['scripts/ensure-registry.mjs', '--if-missing', '--quiet']
      : ['scripts/ensure-registry.mjs'];
    const registryResult = await runChild(process.execPath, registryArgs, {
      ...process.env,
    });

    if (terminatingSignal) return null;
    if (registryResult.code !== 0) {
      throw new Error(
        `node ${registryArgs.join(' ')} failed with exit code ${registryResult.code ?? 1}`
      );
    }
  }

  const missingManifests = REQUIRED_GENERATED_MANIFESTS.some(
    (manifestPath) => !existsSync(path.join(appRoot, manifestPath))
  );

  if (missingManifests) {
    const manifestsResult = await runChild('pnpm', ['run', 'build:manifests'], {
      ...process.env,
    });

    if (terminatingSignal) return null;
    if (manifestsResult.code !== 0) {
      throw new Error(
        `pnpm run build:manifests failed with exit code ${manifestsResult.code ?? 1}`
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

  const requestedHost = process.env.PLAYWRIGHT_HOST ?? '127.0.0.1';
  const requestedPort = process.env.PLAYWRIGHT_PORT ?? '0';
  const serverEnv = {
    ...process.env,
    PLATE_WWW_DEV_SOURCE: '1',
    PLATE_WWW_DYNAMIC_DOCS: '1',
    PLATE_WWW_PLITE: '1',
    PLATE_WWW_SYNC_DEMO: '1',
    ...(distDirName ? { PLATE_WWW_DIST_DIR: distDirName } : {}),
  };

  if (!process.env.PLAYWRIGHT_PORT) {
    delete serverEnv.PORT;
  }

  // Bind IPv4 loopback directly on port 0 so the OS assigns an unused port
  // atomically without macOS wildcard-`::` collisions against `127.0.0.1`
  // listeners (where Node/Chromium reach `::1` while Firefox hits `127.0.0.1`
  // and fails with NS_ERROR_NET_RESET).
  const child = spawn(
    process.execPath,
    [nextCli, 'dev', '--hostname', requestedHost, '--port', requestedPort],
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

  let serverReady = false;
  let serverExited = false;
  let serverExitReason = null;
  const serverAbort = new AbortController();
  const serverSignal = AbortSignal.any([
    abortController.signal,
    serverAbort.signal,
  ]);
  const formatStartupError = (message) => {
    const logs = recentOutput.join('\n');

    return new Error(logs ? `${message}\n${logs}` : message);
  };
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
      if (serverReady && !terminatingSignal && !stoppingServer) {
        console.error(formatStartupError(serverExitReason).message);
      }
      serverAbort.abort();
      resolve();
    });
  });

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

        serverReady = true;
        break;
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

  if (serverReady) {
    try {
      await prewarmRoutes(baseURL, prewarmTargetRoutes, deadline, serverSignal);
    } catch (error) {
      if (terminatingSignal) return null;
      if (serverExited) {
        throw formatStartupError(
          serverExitReason ?? 'Next dev server exited during route prewarm'
        );
      }
      throw formatStartupError(
        error instanceof Error ? error.message : String(error)
      );
    }

    if (terminatingSignal) return null;
    if (serverExited) {
      throw formatStartupError(
        serverExitReason ?? 'Next dev server exited during route prewarm'
      );
    }

    return baseURL;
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

const needsManagedServer =
  !process.env.PLAYWRIGHT_BASE_URL && !passthroughArgs.includes('--list');

if (!needsManagedServer) {
  let sharedBrowserPool = null;
  try {
    if (!passthroughArgs.includes('--list')) {
      sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
        argv: passthroughArgs,
      });
    }
    const result = await runPlaywright({
      ...process.env,
      ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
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
const prewarmTargetRoutes = resolvePrewarmRoutes(passthroughArgs);

let exitCode = 1;
let exitSignal = null;
let sharedBrowserPool = null;

try {
  const baseURL = await startManagedServer(
    managedDistDirName,
    prewarmTargetRoutes
  );

  if (terminatingSignal || !baseURL) {
    exitSignal = terminatingSignal;
  } else {
    sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
      argv: passthroughArgs,
    });
    const result = await runPlaywright({
      ...process.env,
      ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
      PLATE_WWW_PREWARMED: '1',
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
  stoppingServer = true;
  await stopServer(serverChild);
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

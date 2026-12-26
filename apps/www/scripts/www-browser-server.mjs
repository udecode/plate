import { spawn } from 'node:child_process';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  BROWSER_PROD_DIST_DIR,
  buildWwwBrowserProdIfStale,
  resolveBrowserServerMode,
} from './www-browser-prod.mjs';
import {
  acquireSharedDistLock,
  ensureWwwBrowserPrereqs,
  isDevSourceFresh,
  prepareWwwBrowserPrereqs,
  SERVER_START_TIMEOUT_MS,
  SHARED_DIST_DIR_NAME,
  sharedDistLockPath,
} from './www-browser-server/prereqs.mjs';
import {
  prewarmRoutes,
  readWarmState,
  recordWarmedRoutes,
  requestReady,
} from './www-browser-server/prewarm.mjs';
import {
  killProcessGroup,
  resolveNextCli,
  stopServer,
  waitForAbortableDelay,
} from './www-browser-server/process.mjs';

export {
  acquireSharedDistLock,
  ensureWwwBrowserPrereqs,
  isDevSourceFresh,
  killProcessGroup,
  prepareWwwBrowserPrereqs,
  prewarmRoutes,
  readWarmState,
  recordWarmedRoutes,
  SERVER_START_TIMEOUT_MS,
  SHARED_DIST_DIR_NAME,
  sharedDistLockPath,
  stopServer,
};

const READY_POLL_INTERVAL_MS = 15;
const MAX_BUFFERED_LINES = 200;
const LOCAL_URL_PATTERN = /^\s*-\s*Local:\s*(https?:\/\/\S+)\s*$/;

export const startManagedWwwServer = async ({
  appRoot,
  deferReadyWait = false,
  distDirName = null,
  env = process.env,
  mode = 'dev',
  onActiveChild,
  onServerChild,
  prewarmTargetRoutes = [],
  signal,
  quiet = false,
}) => {
  const expectedRoot = realpathSync(appRoot);
  const prereqsReady = await ensureWwwBrowserPrereqs({
    appRoot,
    env,
    onActiveChild,
    signal,
  });

  if (!prereqsReady) return null;

  const isProdMode = mode === 'prod';
  const resolvedDistDirName = isProdMode
    ? (distDirName ?? BROWSER_PROD_DIST_DIR)
    : distDirName;

  if (isProdMode) {
    const buildResult = await buildWwwBrowserProdIfStale({
      appRoot,
      distDirName: resolvedDistDirName,
      env,
      force: env.PLATE_WWW_BROWSER_FORCE_BUILD === '1',
      onActiveChild,
      signal,
    });
    if (!buildResult || signal?.aborted) return null;
  }

  const requestedHost = env.PLAYWRIGHT_HOST ?? '127.0.0.1';
  const requestedPort = env.PLAYWRIGHT_PORT ?? '0';
  const serverEnv = isProdMode
    ? {
        ...env,
        NODE_ENV: 'production',
        PLATE_WWW_BROWSER_PROD: '1',
        PLATE_WWW_DIST_DIR: resolvedDistDirName,
        PLATE_WWW_DYNAMIC_DOCS: '1',
        PLATE_WWW_PLITE: '1',
        PLATE_WWW_SKIP_MDX_INIT: '1',
        PLATE_WWW_SYNC_DEMO: '1',
      }
    : {
        ...env,
        PLATE_WWW_DEV_SOURCE: '1',
        PLATE_WWW_DYNAMIC_DOCS: '1',
        PLATE_WWW_PLITE: '1',
        PLATE_WWW_SYNC_DEMO: '1',
        // Keep Turbopack's dev FS cache off for automated browser servers unless
        // explicitly opted in: reusing dev/cache/turbopack across checkout switches
        // triggers Next.js 16.4.6 HMR hash mismatch reload loops.
        PLATE_WWW_TURBOPACK_FS_CACHE: env.PLATE_WWW_TURBOPACK_FS_CACHE ?? '0',
        ...(resolvedDistDirName
          ? { PLATE_WWW_DIST_DIR: resolvedDistDirName }
          : {}),
      };

  if (!env.PLAYWRIGHT_PORT) {
    delete serverEnv.PORT;
  }

  // Bind IPv4 loopback directly on port 0 so the OS assigns an unused port
  // atomically without macOS wildcard-`::` collisions against `127.0.0.1`
  // listeners (where Node/Chromium reach `::1` while Firefox hits `127.0.0.1`
  // and fails with NS_ERROR_NET_RESET).
  const nextSubcommand = isProdMode ? 'start' : 'dev';
  const serverLabel = isProdMode ? 'Next prod server' : 'Next dev server';
  const child = spawn(
    process.execPath,
    [
      resolveNextCli(appRoot),
      nextSubcommand,
      '--hostname',
      requestedHost,
      '--port',
      requestedPort,
    ],
    {
      cwd: appRoot,
      detached: process.platform !== 'win32',
      env: serverEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  onServerChild?.(child);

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
      if (!quiet) {
        process.stderr.write(`[WebServer] ${rawLine}\n`);
      }
    }
  });

  let serverReady = false;
  let serverExited = false;
  let serverExitReason = null;
  let stopping = false;
  const serverAbort = new AbortController();
  const serverSignal = signal
    ? AbortSignal.any([signal, serverAbort.signal])
    : serverAbort.signal;
  const formatStartupError = (message) => {
    const logs = recentOutput.join('\n');

    return new Error(logs ? `${message}\n${logs}` : message);
  };
  const serverExitPromise = new Promise((resolve) => {
    child.once('error', (error) => {
      serverExited = true;
      serverExitReason = `${serverLabel} failed to spawn: ${error.message}`;
      serverAbort.abort();
      resolve();
    });
    child.once('close', (code, exitSig) => {
      serverExited = true;
      serverExitReason = exitSig
        ? `${serverLabel} exited on signal ${exitSig}`
        : `${serverLabel} exited with code ${code ?? 1}`;
      if (serverReady && !signal?.aborted && !stopping) {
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
    if (signal?.aborted) {
      resolve('aborted');

      return;
    }
    signal?.addEventListener('abort', () => resolve('aborted'), {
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

  if (firstEvent.kind === 'aborted') {
    stopping = true;
    await stopServer(child);
    return null;
  }
  if (firstEvent.kind === 'exit') {
    throw formatStartupError(
      serverExitReason ?? `${serverLabel} exited before reporting a port`
    );
  }
  if (firstEvent.kind === 'timeout') {
    stopping = true;
    await stopServer(child);
    throw formatStartupError(
      `Timed out waiting ${SERVER_START_TIMEOUT_MS}ms for ${serverLabel} URL`
    );
  }

  const baseURL = firstEvent.url;
  const readyURL = new URL('/api/ready', baseURL);

  if (deferReadyWait && isProdMode && prewarmTargetRoutes.length === 0) {
    return {
      baseURL,
      child,
      close: async () => {
        stopping = true;
        await stopServer(child);
      },
      mode,
    };
  }

  while (Date.now() < deadline) {
    if (signal?.aborted || serverExited) break;

    try {
      const response = await requestReady(
        readyURL,
        deadline - Date.now(),
        serverSignal
      );

      if (response.statusCode === 200) {
        const payload = JSON.parse(response.body);
        const validMode = isProdMode
          ? payload.mode === 'prod' &&
            payload.editorShell &&
            payload.dynamicDocs
          : payload.editorShell && payload.devSource && payload.dynamicDocs;

        if (!validMode) {
          throw new Error(
            `Managed www server at ${baseURL} is not in editor-shell ${mode} mode: ${JSON.stringify(payload)}`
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
        stopping = true;
        await stopServer(child);
        throw error;
      }
    }

    if (signal?.aborted || serverExited) break;
    await waitForAbortableDelay(READY_POLL_INTERVAL_MS, serverSignal);
  }

  if (serverReady) {
    if (!isProdMode && prewarmTargetRoutes.length > 0) {
      try {
        await prewarmRoutes(
          baseURL,
          prewarmTargetRoutes,
          deadline,
          serverSignal
        );
      } catch (error) {
        stopping = true;
        await stopServer(child);
        if (signal?.aborted) return null;
        if (serverExited) {
          throw formatStartupError(
            serverExitReason ?? `${serverLabel} exited during route prewarm`
          );
        }
        throw formatStartupError(
          error instanceof Error ? error.message : String(error)
        );
      }
    }

    if (signal?.aborted) {
      stopping = true;
      await stopServer(child);
      return null;
    }
    if (serverExited) {
      throw formatStartupError(
        serverExitReason ?? `${serverLabel} exited during route prewarm`
      );
    }

    return {
      baseURL,
      child,
      close: async () => {
        stopping = true;
        await stopServer(child);
      },
      mode,
    };
  }

  stopping = true;
  await stopServer(child);

  if (signal?.aborted) return null;
  if (serverExited) {
    throw formatStartupError(
      serverExitReason ?? `${serverLabel} exited before /api/ready`
    );
  }

  throw formatStartupError(
    `Timed out waiting ${SERVER_START_TIMEOUT_MS}ms for ${readyURL}`
  );
};

export const startSharedWwwBrowserServer = async ({
  appRoot,
  env = process.env,
} = {}) => {
  const mode = resolveBrowserServerMode({ env, routes: [], shared: true });

  if (mode === 'prod') {
    const server = await startManagedWwwServer({
      appRoot,
      distDirName: env.PLATE_WWW_DIST_DIR ?? BROWSER_PROD_DIST_DIR,
      env,
      mode: 'prod',
      prewarmTargetRoutes: [],
      quiet: true,
    });
    if (!server) return null;

    return {
      baseURL: server.baseURL,
      close: async () => {
        await server.close();
      },
      env: {
        PLATE_WWW_PREWARMED: '1',
        PLATE_WWW_SERVER_MODE: 'prod',
        PLATE_WWW_SERVER_VERIFIED: '1',
        PLATE_WWW_SHARED_SERVER: '1',
        PLAYWRIGHT_BASE_URL: server.baseURL,
      },
      mode: 'prod',
    };
  }

  const lockPath = sharedDistLockPath(appRoot);
  const holdsSharedDistLock =
    !env.PLATE_WWW_DIST_DIR && acquireSharedDistLock(lockPath);
  const managedDistDirName = env.PLATE_WWW_DIST_DIR
    ? null
    : holdsSharedDistLock
      ? SHARED_DIST_DIR_NAME
      : `.next-plite-${process.pid}-${Date.now()}`;
  const ephemeralDistDir =
    managedDistDirName && !holdsSharedDistLock
      ? path.join(appRoot, managedDistDirName)
      : null;
  const warmStatePath = path.join(
    env.TMPDIR || tmpdir(),
    `plate-www-warm-${process.pid}-${Date.now()}.json`
  );
  writeFileSync(warmStatePath, '[]\n', 'utf-8');

  let server = null;
  try {
    server = await startManagedWwwServer({
      appRoot,
      distDirName: managedDistDirName,
      env,
      prewarmTargetRoutes: [],
      quiet: true,
    });
  } catch (error) {
    rmSync(warmStatePath, { force: true });
    if (holdsSharedDistLock) rmSync(lockPath, { force: true });
    if (ephemeralDistDir) {
      rmSync(ephemeralDistDir, { force: true, recursive: true });
    }
    throw error;
  }

  if (!server) {
    rmSync(warmStatePath, { force: true });
    if (holdsSharedDistLock) rmSync(lockPath, { force: true });
    if (ephemeralDistDir) {
      rmSync(ephemeralDistDir, { force: true, recursive: true });
    }
    return null;
  }

  return {
    baseURL: server.baseURL,
    env: {
      PLATE_WWW_PREWARMED: '1',
      PLATE_WWW_SHARED_SERVER: '1',
      PLATE_WWW_SHARED_WARM_STATE: warmStatePath,
      PLAYWRIGHT_BASE_URL: server.baseURL,
    },
    close: async () => {
      await server.close();
      rmSync(warmStatePath, { force: true });
      if (holdsSharedDistLock) rmSync(lockPath, { force: true });
      if (ephemeralDistDir) {
        rmSync(ephemeralDistDir, { force: true, recursive: true });
      }
    },
  };
};

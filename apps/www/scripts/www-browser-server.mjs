import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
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

import { hasRegistryOutputs } from './registry-cache.mjs';
import {
  orderPrewarmRoutes,
  staticParamsFamily,
} from './www-browser-prewarm.mjs';

export const SERVER_START_TIMEOUT_MS = 300_000;
const READY_POLL_INTERVAL_MS = 50;
const SERVER_STOP_GRACE_MS = 5000;
const MAX_BUFFERED_LINES = 200;
const PREWARM_CONCURRENCY = 6;
const LOCAL_URL_PATTERN = /^\s*-\s*Local:\s*(https?:\/\/\S+)\s*$/;
export const SHARED_DIST_DIR_NAME = '.next-plite-browser';
const REQUIRED_GENERATED_MANIFESTS = [
  'src/generated/api-reference-manifest.json',
  'src/generated/component-props-manifest.json',
  'src/generated/docs-search-index-en.json',
  'src/generated/docs-search-index-cn.json',
  'src/generated/docs-search-api-anchors.json',
];
const DEV_SOURCE_OUTPUTS = [
  '.source-dev/browser.ts',
  '.source-dev/dynamic.ts',
  '.source-dev/server.ts',
  '.source-dev/source.config.mjs',
];

const require = createRequire(import.meta.url);
const nextPackagePath = require.resolve('next/package.json');
const nextCli = path.join(path.dirname(nextPackagePath), 'dist', 'bin', 'next');

const maxMtimeMs = (targetPath) => {
  let latest = 0;
  const stack = [targetPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let stat;
    try {
      stat = statSync(current);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
    if (stat.mtimeMs > latest) latest = stat.mtimeMs;
    if (stat.isDirectory()) {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') continue;
        stack.push(path.join(current, entry.name));
      }
    }
  }
  return latest;
};

export const isDevSourceFresh = (appRoot) => {
  let minOutputMtimeMs = Number.POSITIVE_INFINITY;
  for (const relPath of DEV_SOURCE_OUTPUTS) {
    const fullPath = path.join(appRoot, relPath);
    if (!existsSync(fullPath)) return false;
    const stat = statSync(fullPath);
    if (stat.size === 0) return false;
    if (stat.mtimeMs < minOutputMtimeMs) minOutputMtimeMs = stat.mtimeMs;
  }

  const repoRoot = path.resolve(appRoot, '../..');
  const docsDir = path.join(repoRoot, 'content/docs');
  if (!existsSync(docsDir)) return false;

  const newestInputMtimeMs = Math.max(
    maxMtimeMs(path.join(appRoot, 'source.config.ts')),
    maxMtimeMs(docsDir)
  );
  return minOutputMtimeMs >= newestInputMtimeMs;
};

export const killProcessGroup = (child, signal) => {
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

export const stopServer = async (child) => {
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

export const sharedDistLockPath = (appRoot) => {
  const expectedRoot = realpathSync(appRoot);
  const lockDir =
    process.platform !== 'win32' && existsSync('/tmp') ? '/tmp' : tmpdir();
  return path.join(
    lockDir,
    `plate-www-browser-${createHash('sha256').update(expectedRoot).digest('hex').slice(0, 12)}.lock`
  );
};

export const acquireSharedDistLock = (lockPath) => {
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

const waitForAbortableDelay = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();

      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });

const requestReady = (url, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));

      return;
    }

    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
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

    signal?.addEventListener('abort', onAbort, { once: true });
    request.setTimeout(Math.max(1000, timeoutMs), () => {
      request.destroy(new Error(`Timed out probing ${url}`));
    });
    request.once('error', (error) => finish(reject, error));
  });

export const readWarmState = (statePath) => {
  if (!statePath || !existsSync(statePath)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf-8'));
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
};

export const recordWarmedRoutes = (statePath, routes) => {
  if (!statePath || routes.length === 0) return;
  const warmed = readWarmState(statePath);
  for (const route of routes) warmed.add(route);
  writeFileSync(statePath, `${JSON.stringify([...warmed])}\n`, 'utf-8');
};

export const prewarmRoutes = async (
  baseURL,
  routes,
  deadline,
  signal,
  { alreadyWarmed = new Set(), concurrency = PREWARM_CONCURRENCY } = {}
) => {
  const pending = orderPrewarmRoutes(routes).filter(
    (route) => !alreadyWarmed.has(route)
  );
  if (pending.length === 0) return [];

  const warmedStaticFamilies = new Set(
    [...alreadyWarmed].map((route) => staticParamsFamily(route)).filter(Boolean)
  );
  const sequentialStatic = [];
  const parallelStatic = [];
  const parallelIndependent = [];

  // Next.js dev updates prerender-manifest.json with non-atomic readFile +
  // writeFile inside getStaticPaths. Warm one route per unwarmed
  // generateStaticParams family sequentially first, then warm sibling routes
  // concurrently. Routes without generateStaticParams (such as /dev/* or
  // dedicated /blocks/* routes) compile independently in parallel.
  for (const route of pending) {
    const spFamily = staticParamsFamily(route);
    if (!spFamily) {
      parallelIndependent.push(route);
    } else if (warmedStaticFamilies.has(spFamily)) {
      parallelStatic.push(route);
    } else {
      warmedStaticFamilies.add(spFamily);
      sequentialStatic.push(route);
    }
  }

  const warmOne = async (route) => {
    if (signal?.aborted) return;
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
  };

  const warmPool = async (batch, limit) => {
    if (batch.length === 0 || signal?.aborted) return;
    let cursor = 0;
    const workerCount = Math.min(limit, batch.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < batch.length) {
          if (signal?.aborted) return;
          const index = cursor;
          cursor += 1;
          await warmOne(batch[index]);
        }
      })
    );
  };

  const warmStaticFamilies = async () => {
    for (const route of sequentialStatic) {
      await warmOne(route);
    }
    await warmPool(parallelStatic, concurrency);
  };

  const independentLimit = Math.max(
    1,
    concurrency -
      (sequentialStatic.length > 0 || parallelStatic.length > 0 ? 1 : 0)
  );

  await Promise.all([
    warmStaticFamilies(),
    warmPool(parallelIndependent, independentLimit),
  ]);

  return pending;
};

const runSetupChild = (appRoot, command, args, env, onActiveChild) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: appRoot,
      env,
      stdio: 'inherit',
    });

    onActiveChild?.(child);

    child.once('error', (error) => {
      onActiveChild?.(null);
      reject(error);
    });

    child.once('close', (code, signal) => {
      onActiveChild?.(null);
      resolve({ code, signal });
    });
  });

export const startManagedWwwServer = async ({
  appRoot,
  distDirName = null,
  env = process.env,
  onActiveChild,
  onServerChild,
  prewarmTargetRoutes = [],
  signal,
  quiet = false,
}) => {
  const expectedRoot = realpathSync(appRoot);
  const skipRegistryBuild = env.PLATE_WWW_SKIP_REGISTRY_BUILD === '1';

  if (!skipRegistryBuild || !hasRegistryOutputs(appRoot)) {
    const registryArgs = skipRegistryBuild
      ? ['scripts/ensure-registry.mjs', '--if-missing', '--quiet']
      : ['scripts/ensure-registry.mjs'];
    const registryResult = await runSetupChild(
      appRoot,
      process.execPath,
      registryArgs,
      { ...env },
      onActiveChild
    );

    if (signal?.aborted) return null;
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
    const manifestsResult = await runSetupChild(
      appRoot,
      'pnpm',
      ['run', 'build:manifests'],
      { ...env },
      onActiveChild
    );

    if (signal?.aborted) return null;
    if (manifestsResult.code !== 0) {
      throw new Error(
        `pnpm run build:manifests failed with exit code ${manifestsResult.code ?? 1}`
      );
    }
  }

  if (!isDevSourceFresh(appRoot)) {
    const docsResult = await runSetupChild(
      appRoot,
      'pnpm',
      ['run', 'build:source:dev'],
      { ...env, PLATE_WWW_DYNAMIC_DOCS: '1' },
      onActiveChild
    );

    if (signal?.aborted) return null;
    if (docsResult.code !== 0) {
      throw new Error(
        `pnpm run build:source:dev failed with exit code ${docsResult.code ?? 1}`
      );
    }
  }

  const requestedHost = env.PLAYWRIGHT_HOST ?? '127.0.0.1';
  const requestedPort = env.PLAYWRIGHT_PORT ?? '0';
  const serverEnv = {
    ...env,
    PLATE_WWW_DEV_SOURCE: '1',
    PLATE_WWW_DYNAMIC_DOCS: '1',
    PLATE_WWW_PLITE: '1',
    PLATE_WWW_SYNC_DEMO: '1',
    // Keep Turbopack's dev FS cache off for automated browser servers unless
    // explicitly opted in: reusing dev/cache/turbopack across checkout switches
    // triggers Next.js 16.4.6 HMR hash mismatch reload loops.
    PLATE_WWW_TURBOPACK_FS_CACHE: env.PLATE_WWW_TURBOPACK_FS_CACHE ?? '0',
    ...(distDirName ? { PLATE_WWW_DIST_DIR: distDirName } : {}),
  };

  if (!env.PLAYWRIGHT_PORT) {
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
      serverExitReason = `Next dev server failed to spawn: ${error.message}`;
      serverAbort.abort();
      resolve();
    });
    child.once('close', (code, exitSig) => {
      serverExited = true;
      serverExitReason = exitSig
        ? `Next dev server exited on signal ${exitSig}`
        : `Next dev server exited with code ${code ?? 1}`;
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
      serverExitReason ?? 'Next dev server exited before reporting a port'
    );
  }
  if (firstEvent.kind === 'timeout') {
    stopping = true;
    await stopServer(child);
    throw formatStartupError(
      `Timed out waiting ${SERVER_START_TIMEOUT_MS}ms for Next dev server URL`
    );
  }

  const baseURL = firstEvent.url;
  const readyURL = new URL('/api/plite/ready', baseURL);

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
        stopping = true;
        await stopServer(child);
        throw error;
      }
    }

    if (signal?.aborted || serverExited) break;
    await waitForAbortableDelay(READY_POLL_INTERVAL_MS, serverSignal);
  }

  if (serverReady) {
    try {
      await prewarmRoutes(baseURL, prewarmTargetRoutes, deadline, serverSignal);
    } catch (error) {
      stopping = true;
      await stopServer(child);
      if (signal?.aborted) return null;
      if (serverExited) {
        throw formatStartupError(
          serverExitReason ?? 'Next dev server exited during route prewarm'
        );
      }
      throw formatStartupError(
        error instanceof Error ? error.message : String(error)
      );
    }

    if (signal?.aborted) {
      stopping = true;
      await stopServer(child);
      return null;
    }
    if (serverExited) {
      throw formatStartupError(
        serverExitReason ?? 'Next dev server exited during route prewarm'
      );
    }

    return {
      baseURL,
      child,
      close: async () => {
        stopping = true;
        await stopServer(child);
      },
    };
  }

  stopping = true;
  await stopServer(child);

  if (signal?.aborted) return null;
  if (serverExited) {
    throw formatStartupError(
      serverExitReason ?? 'Next dev server exited before /api/plite/ready'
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

import { randomBytes } from 'node:crypto';
import http from 'node:http';

import { createDockerBrowserBackend } from './docker.mjs';
import {
  normalizeSharedLaunchOptions,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
  shouldRouteBrowserToLinuxDocker,
} from './options.mjs';
import {
  buildUpstreamUpgradeHeader,
  closeBrowserServer,
  connectTcp,
  DEFAULT_CLOSE_GRACE_MS,
  loadPlaywrightRuntime,
  safeKillPid,
  writeHttpReject,
} from './proxy.mjs';

const MAX_PROXY_HEADER_SIZE = 1024 * 1024;

export const startSharedPlaywrightBrowserPool = async ({
  baseEnv = process.env,
  closeGraceMs = DEFAULT_CLOSE_GRACE_MS,
  dockerBackend,
  env = baseEnv,
  platform = process.platform,
  playwrightRuntime,
  resolveFrom,
} = {}) => {
  const token = randomBytes(16).toString('hex');
  const expectedPath = `/${token}`;
  const healthPath = `${expectedPath}/health`;
  const prewarmPath = `${expectedPath}/prewarm`;
  const entries = new Map();
  const activeSockets = new Set();
  const activeContainers = new Set();
  let runtime = playwrightRuntime ?? null;
  let docker = dockerBackend ?? null;
  let closing = false;
  let closePromise = null;
  let launches = 0;
  let dockerLaunches = 0;
  let restarts = 0;
  let connections = 0;
  const everLaunchedKeys = new Set();

  const getRuntime = () => {
    runtime ??= loadPlaywrightRuntime(resolveFrom);
    return runtime;
  };

  const getDockerBackend = () => {
    docker ??= createDockerBrowserBackend({ env, resolveFrom });
    return docker;
  };

  const registerContainer = (name) => {
    if (name) activeContainers.add(name);
  };

  const unregisterContainer = (name) => {
    if (name) activeContainers.delete(name);
  };

  const trackSocket = (socket) => {
    activeSockets.add(socket);
    const untrack = () => {
      activeSockets.delete(socket);
    };
    socket.once('close', untrack);
    socket.once('error', untrack);
  };

  const evictEntry = (key, entry) => {
    entry.closed = true;
    if (entries.get(key) === entry) {
      entries.delete(key);
    }
    if (entry.server) {
      void closeBrowserServer(entry.server, closeGraceMs);
    }
  };

  const resolveEntryKey = (browserName, key, launchOptions, nativeOnly) => {
    const useDocker =
      !nativeOnly &&
      shouldRouteBrowserToLinuxDocker(browserName, {
        env,
        launchOptions,
        platform,
      });
    return { entryKey: useDocker ? `docker:${key}` : key, useDocker };
  };

  const acquireEntry = (
    browserName,
    key,
    launchOptions,
    { nativeOnly = false } = {}
  ) => {
    if (closing) {
      throw new Error('Shared Playwright browser pool is closing');
    }

    const { entryKey, useDocker } = resolveEntryKey(
      browserName,
      key,
      launchOptions,
      nativeOnly
    );
    const existing = entries.get(entryKey);
    if (existing && !existing.closed) {
      return existing;
    }

    const entry = { closed: false, ready: null, server: null };
    const isRestart = everLaunchedKeys.has(entryKey);
    everLaunchedKeys.add(entryKey);

    entry.ready = (async () => {
      launches += 1;
      if (isRestart) restarts += 1;

      let server = null;
      if (useDocker) {
        const backend = getDockerBackend();
        const availability = await backend.isAvailable();
        if (availability?.available) {
          try {
            server = await backend.launchServer({
              browserName,
              image: availability.image,
              launchOptions,
              playwrightCoreDir: availability.playwrightCoreDir,
              registerContainer,
              unregisterContainer,
            });
            dockerLaunches += 1;
          } catch (error) {
            if (closing) throw error;
            // Fail open to native launch if Docker container startup fails.
            server = null;
          }
        }
      }

      if (!server) {
        const browserType = getRuntime()[browserName];
        if (!browserType || typeof browserType.launchServer !== 'function') {
          throw new Error(
            `Playwright browser type "${browserName}" does not support launchServer()`
          );
        }
        server = await browserType.launchServer(launchOptions);
      }

      if (closing) {
        await closeBrowserServer(server, closeGraceMs);
        throw new Error('Shared Playwright browser pool is closing');
      }

      entry.server = server;
      server.once?.('close', () => {
        entry.closed = true;
        if (entries.get(entryKey) === entry) {
          entries.delete(entryKey);
        }
      });

      return { server, wsUrl: new URL(server.wsEndpoint()) };
    })().catch((error) => {
      entry.closed = true;
      if (entries.get(entryKey) === entry) {
        entries.delete(entryKey);
      }
      throw error;
    });

    entries.set(entryKey, entry);
    return entry;
  };

  const connectUpstreamWithRestart = async (
    browserName,
    key,
    launchOptions,
    { nativeOnly = false } = {}
  ) => {
    const { entryKey } = resolveEntryKey(
      browserName,
      key,
      launchOptions,
      nativeOnly
    );
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const entry = acquireEntry(browserName, key, launchOptions, {
        nativeOnly,
      });
      let ready;
      try {
        ready = await entry.ready;
      } catch (error) {
        lastError = error;
        if (closing) throw error;
        continue;
      }

      try {
        const upstream = await connectTcp(
          Number(ready.wsUrl.port),
          ready.wsUrl.hostname
        );
        return { upstream, wsUrl: ready.wsUrl };
      } catch (error) {
        lastError = error;
        evictEntry(entryKey, entry);
        if (closing) throw error;
      }
    }

    if (lastError instanceof Error) throw lastError;
    throw new Error(`Unable to connect to ${browserName} server`);
  };

  const proxyServer = http.createServer(
    { maxHeaderSize: MAX_PROXY_HEADER_SIZE },
    (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === healthPath) {
        res.writeHead(200, {
          connection: 'close',
          'content-type': 'application/json',
        });
        res.end(
          JSON.stringify({
            activeServers: entries.size,
            ok: true,
            pid: process.pid,
          })
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === prewarmPath) {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.once('end', () => {
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            if (payload && typeof payload === 'object') {
              void prewarm(payload.browserName, payload.launchOptions, {
                scope: payload.scope,
              });
            }
          } catch {
            // Ignore malformed prewarm requests.
          }
          res.writeHead(202, { connection: 'close' });
          res.end();
        });
        return;
      }
      res.writeHead(404, { connection: 'close' });
      res.end('Not Found');
    }
  );

  proxyServer.on('upgrade', async (req, socket, head) => {
    trackSocket(socket);
    socket.on('error', () => {
      socket.destroy();
    });

    if (closing) {
      writeHttpReject(socket, '503 Service Unavailable');
      return;
    }

    let requestUrl;
    try {
      requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      writeHttpReject(socket, '400 Bad Request');
      return;
    }

    if (requestUrl.pathname !== expectedPath) {
      writeHttpReject(socket, '403 Forbidden');
      return;
    }

    const headerBrowser = req.headers['x-playwright-browser'];
    const browserName =
      requestUrl.searchParams.get('browser') ||
      (Array.isArray(headerBrowser) ? headerBrowser[0] : headerBrowser) ||
      'chromium';

    if (!SHARED_BROWSER_ENGINES.includes(browserName)) {
      writeHttpReject(socket, '400 Bad Request');
      return;
    }

    const rawHeader = req.headers['x-playwright-launch-options'];
    const launchHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    let parsedLaunchOptions = {};
    if (typeof launchHeader === 'string' && launchHeader.trim() !== '') {
      try {
        parsedLaunchOptions = JSON.parse(launchHeader);
      } catch {
        parsedLaunchOptions = {};
      }
    }

    const scope = requestUrl.searchParams.get('scope') ?? undefined;
    const nativeOnly = requestUrl.searchParams.get('native') === '1';
    const { key, launchOptions } = normalizeSharedLaunchOptions(
      browserName,
      parsedLaunchOptions,
      baseEnv,
      { scope }
    );

    let connected;
    try {
      connected = await connectUpstreamWithRestart(
        browserName,
        key,
        launchOptions,
        { nativeOnly }
      );
    } catch {
      writeHttpReject(socket, '502 Bad Gateway');
      return;
    }

    const { upstream, wsUrl } = connected;
    if (socket.destroyed || closing) {
      upstream.destroy();
      return;
    }

    connections += 1;
    trackSocket(upstream);

    const tearDownBoth = () => {
      if (!socket.destroyed) socket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };
    socket.once('close', tearDownBoth);
    upstream.once('close', tearDownBoth);
    upstream.once('error', tearDownBoth);
    socket.once('error', tearDownBoth);

    upstream.write(buildUpstreamUpgradeHeader(req, wsUrl));
    if (head && head.length > 0) {
      upstream.write(head);
    }

    upstream.pipe(socket);
    socket.pipe(upstream);
  });

  await new Promise((resolveListen, rejectListen) => {
    proxyServer.once('error', rejectListen);
    proxyServer.listen(0, '127.0.0.1', () => {
      proxyServer.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = proxyServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const wsEndpoint = `ws://127.0.0.1:${port}${expectedPath}`;

  const killRemainingSync = () => {
    for (const entry of entries.values()) {
      entry.server?.killSync?.();
      safeKillPid(entry.server?.process?.()?.pid, 'SIGKILL');
    }
    if (activeContainers.size > 0 && docker?.forceRemoveContainerSync) {
      for (const containerName of [...activeContainers]) {
        docker.forceRemoveContainerSync(containerName);
      }
      activeContainers.clear();
    }
  };
  const handleSignal = (signal) => {
    const hasOtherListeners = process
      .listeners(signal)
      .some((listener) => listener !== handleSignal);
    killRemainingSync();
    if (!hasOtherListeners) {
      process.off(signal, handleSignal);
      process.kill(process.pid, signal);
    }
  };
  process.once('exit', killRemainingSync);
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  const close = () => {
    closePromise ??= (async () => {
      closing = true;
      process.off('exit', killRemainingSync);
      process.off('SIGINT', handleSignal);
      process.off('SIGTERM', handleSignal);

      for (const socket of [...activeSockets]) {
        socket.destroy();
      }
      activeSockets.clear();

      await new Promise((resolveClose) => {
        proxyServer.close(() => resolveClose());
        proxyServer.closeAllConnections?.();
      });

      const snapshot = [...entries.values()];
      entries.clear();

      await Promise.all(
        snapshot.map(async (entry) => {
          try {
            const ready = await entry.ready;
            await closeBrowserServer(
              ready?.server ?? entry.server,
              closeGraceMs
            );
          } catch {
            await closeBrowserServer(entry.server, closeGraceMs);
          }
        })
      );

      if (activeContainers.size > 0 && docker?.forceRemoveContainer) {
        const remaining = [...activeContainers];
        activeContainers.clear();
        await Promise.all(
          remaining.map((name) => docker.forceRemoveContainer(name))
        );
      }
    })();
    return closePromise;
  };

  const prewarm = (
    browserName,
    rawLaunchOptions = {},
    { nativeOnly = false, scope } = {}
  ) => {
    if (closing || !SHARED_BROWSER_ENGINES.includes(browserName)) {
      return Promise.resolve();
    }
    const { key, launchOptions } = normalizeSharedLaunchOptions(
      browserName,
      rawLaunchOptions,
      baseEnv,
      { scope }
    );
    const entry = acquireEntry(browserName, key, launchOptions, { nativeOnly });
    return entry.ready.then(
      () => {},
      () => {}
    );
  };

  return {
    close,
    env: Object.freeze({ [SHARED_BROWSER_ENV_VAR]: wsEndpoint }),
    prewarm,
    stats: () => ({
      activeServers: entries.size,
      connections,
      dockerLaunches,
      launches,
      restarts,
    }),
    wsEndpoint,
  };
};

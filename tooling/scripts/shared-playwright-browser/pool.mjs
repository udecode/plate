import { randomBytes } from 'node:crypto';
import http from 'node:http';

import {
  normalizeSharedLaunchOptions,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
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
  playwrightRuntime,
  resolveFrom,
} = {}) => {
  const token = randomBytes(16).toString('hex');
  const expectedPath = `/${token}`;
  const healthPath = `${expectedPath}/health`;
  const prewarmPath = `${expectedPath}/prewarm`;
  const entries = new Map();
  const activeSockets = new Set();
  let runtime = playwrightRuntime ?? null;
  let closing = false;
  let closePromise = null;
  let launches = 0;
  let restarts = 0;
  let connections = 0;
  const everLaunchedKeys = new Set();

  const getRuntime = () => {
    runtime ??= loadPlaywrightRuntime(resolveFrom);
    return runtime;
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

  const acquireEntry = (browserName, key, launchOptions) => {
    if (closing) {
      throw new Error('Shared Playwright browser pool is closing');
    }

    const existing = entries.get(key);
    if (existing && !existing.closed) {
      return existing;
    }

    const entry = { closed: false, ready: null, server: null };
    const isRestart = everLaunchedKeys.has(key);
    everLaunchedKeys.add(key);

    entry.ready = (async () => {
      const browserType = getRuntime()[browserName];
      if (!browserType || typeof browserType.launchServer !== 'function') {
        throw new Error(
          `Playwright browser type "${browserName}" does not support launchServer()`
        );
      }

      launches += 1;
      if (isRestart) restarts += 1;

      const server = await browserType.launchServer(launchOptions);
      if (closing) {
        await closeBrowserServer(server, closeGraceMs);
        throw new Error('Shared Playwright browser pool is closing');
      }

      entry.server = server;
      server.once?.('close', () => {
        entry.closed = true;
        if (entries.get(key) === entry) {
          entries.delete(key);
        }
      });

      return { server, wsUrl: new URL(server.wsEndpoint()) };
    })().catch((error) => {
      entry.closed = true;
      if (entries.get(key) === entry) {
        entries.delete(key);
      }
      throw error;
    });

    entries.set(key, entry);
    return entry;
  };

  const connectUpstreamWithRestart = async (
    browserName,
    key,
    launchOptions
  ) => {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const entry = acquireEntry(browserName, key, launchOptions);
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
        evictEntry(key, entry);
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
        launchOptions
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
      safeKillPid(entry.server?.process?.()?.pid, 'SIGKILL');
    }
  };
  process.once('exit', killRemainingSync);

  const close = () => {
    closePromise ??= (async () => {
      closing = true;
      process.off('exit', killRemainingSync);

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
    })();
    return closePromise;
  };

  const prewarm = (browserName, rawLaunchOptions = {}, { scope } = {}) => {
    if (closing || !SHARED_BROWSER_ENGINES.includes(browserName)) {
      return Promise.resolve();
    }
    const { key, launchOptions } = normalizeSharedLaunchOptions(
      browserName,
      rawLaunchOptions,
      baseEnv,
      { scope }
    );
    const entry = acquireEntry(browserName, key, launchOptions);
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
      launches,
      restarts,
    }),
    wsEndpoint,
  };
};

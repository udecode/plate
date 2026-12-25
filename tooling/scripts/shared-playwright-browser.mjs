import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHARED_BROWSER_ENV_VAR = 'PLATE_PW_SHARED_BROWSER_WS';
export const SHARED_BROWSER_SHARDS_ENV_VAR = 'PLATE_PW_SHARED_BROWSER_SHARDS';
export const SHARED_BROWSER_ENGINES = Object.freeze([
  'chromium',
  'firefox',
  'webkit',
]);
const WS_PRESSURE_MAX_AGE_MS = 10 * 60_000;
const AUTO_SHARD_MIN_WORKERS = 4;
const TARGET_WORKERS_PER_SHARD = 2;
const MAX_SHARED_BROWSER_SHARDS = 8;

export const readWindowServerPressure = ({
  env = process.env,
  now = Date.now(),
  platform = process.platform,
} = {}) => {
  const empty = {
    forceSharedBrowser: false,
    level: 'normal',
    pauseBackgroundBrowsers: false,
    ports: null,
  };
  const explicitPath = env.MAC_WATCHDOG_WS_PRESSURE_FILE?.trim();
  if (platform !== 'darwin' && !explicitPath) return empty;
  // Fall back to os.homedir() only for the live process env so injected test
  // envs without HOME stay isolated from the host's watchdog state file.
  const homeDir = env.HOME?.trim() || (env === process.env ? os.homedir() : '');
  if (!explicitPath && !homeDir) return empty;
  const filePath =
    explicitPath ||
    path.join(homeDir, 'Library/Logs/mac-watchdog/windowserver-pressure.json');
  if (!existsSync(filePath)) return empty;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!raw || typeof raw !== 'object') return empty;
    const updatedMs = Date.parse(String(raw.updatedAt ?? ''));
    if (
      !Number.isFinite(updatedMs) ||
      now - updatedMs > WS_PRESSURE_MAX_AGE_MS
    ) {
      return empty;
    }
    return {
      forceSharedBrowser: Boolean(raw.forceSharedBrowser),
      level: typeof raw.level === 'string' ? raw.level : 'normal',
      pauseBackgroundBrowsers: Boolean(raw.pauseBackgroundBrowsers),
      ports: typeof raw.ports === 'number' ? raw.ports : null,
    };
  } catch {
    return empty;
  }
};

export const resolveSharedBrowserShardCount = (
  browserName,
  {
    env = process.env,
    platform = process.platform,
    requestedWorkers = null,
  } = {}
) => {
  if (browserName !== 'chromium' && browserName !== 'firefox') return 1;
  if (readWindowServerPressure({ env, platform }).forceSharedBrowser) return 1;
  const raw = env[SHARED_BROWSER_SHARDS_ENV_VAR]?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isInteger(parsed) && parsed >= 1) {
      return Math.min(parsed, MAX_SHARED_BROWSER_SHARDS);
    }
  }
  if (
    typeof requestedWorkers === 'number' &&
    requestedWorkers >= AUTO_SHARD_MIN_WORKERS
  ) {
    return Math.min(
      MAX_SHARED_BROWSER_SHARDS,
      Math.ceil(requestedWorkers / TARGET_WORKERS_PER_SHARD)
    );
  }
  return 1;
};

export const resolveSharedBrowserScope = (
  browserName,
  baseScope,
  { env = process.env, platform = process.platform } = {}
) => {
  const trimmed = typeof baseScope === 'string' ? baseScope.trim() : '';
  const shards = resolveSharedBrowserShardCount(browserName, { env, platform });
  if (shards <= 1) return trimmed || undefined;
  const rawIndex = env.TEST_PARALLEL_INDEX ?? env.TEST_WORKER_INDEX ?? '0';
  const parsedIndex = Number.parseInt(rawIndex, 10);
  const shard =
    Number.isInteger(parsedIndex) && parsedIndex >= 0
      ? parsedIndex % shards
      : 0;
  return trimmed ? `${trimmed}-s${shard}` : `s${shard}`;
};

const MAX_PROXY_HEADER_SIZE = 1024 * 1024;
const DEFAULT_HEALTH_TIMEOUT_MS = 1000;
const DEFAULT_CLOSE_GRACE_MS = 5000;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const FALSEY_FLAGS = new Set(['0', 'false', 'no', 'off']);
const TRUTHY_FLAGS = new Set(['1', 'on', 'true', 'yes']);
const VOLATILE_ENV_EXACT = new Set([
  'CI',
  'COLORTERM',
  'FORCE_COLOR',
  'NO_COLOR',
  'OLDPWD',
  'PWD',
  'SHLVL',
  'TERM',
  'TMPDIR',
  '_',
]);
const VOLATILE_ENV_PREFIXES = [
  'CHECK_',
  'GITHUB_',
  'NODE_',
  'PLATE_',
  'PLAYWRIGHT_',
  'PLITE_BROWSER_',
  'PNPM_',
  'PW_',
  'TERM_',
  'TEST_',
  'TURBO_',
  'npm_',
];

const isVolatileEnvKey = (key) =>
  VOLATILE_ENV_EXACT.has(key) ||
  VOLATILE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));

const isTruthyEnv = (value) => {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== '' && !FALSEY_FLAGS.has(normalized);
};

export const isSharedPlaywrightBrowserEnabled = ({
  env = process.env,
  platform = process.platform,
} = {}) => {
  const override = env.PW_SHARED_BROWSER;
  if (typeof override === 'string' && override.trim() !== '') {
    const normalized = override.trim().toLowerCase();
    if (FALSEY_FLAGS.has(normalized)) return false;
    if (TRUTHY_FLAGS.has(normalized)) return true;
  }

  if (isTruthyEnv(env.CI)) return false;

  return platform === 'darwin';
};

export const hasInteractivePlaywrightFlags = ({
  argv = process.argv.slice(2),
  env = process.env,
} = {}) => {
  if (env.PW_TEST_CONNECT_WS_ENDPOINT?.trim()) return true;
  if (isTruthyEnv(env.PWDEBUG)) return true;

  return argv.some(
    (arg) =>
      arg === '--headed' ||
      arg === '--debug' ||
      arg.startsWith('--debug=') ||
      arg === '--ui' ||
      arg === '--list'
  );
};

export const resolveSharedBrowserConnectOptions = (
  browserName,
  {
    argv = process.argv.slice(2),
    disabled = false,
    env = process.env,
    platform = process.platform,
    scope,
  } = {}
) => {
  if (disabled) return undefined;
  if (!SHARED_BROWSER_ENGINES.includes(browserName)) return undefined;
  if (!isSharedPlaywrightBrowserEnabled({ env, platform })) return undefined;
  if (hasInteractivePlaywrightFlags({ argv, env })) return undefined;

  const raw = env[SHARED_BROWSER_ENV_VAR]?.trim();
  if (!raw) return undefined;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return undefined;
  }

  parsed.searchParams.set('browser', browserName);
  const resolvedScope = resolveSharedBrowserScope(browserName, scope, {
    env,
    platform,
  });
  if (resolvedScope) {
    parsed.searchParams.set('scope', resolvedScope);
  }
  return { wsEndpoint: parsed.href };
};

const toHealthUrl = (wsEndpoint) => {
  const parsed = new URL(wsEndpoint);
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return null;
  }
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  parsed.search = '';
  parsed.pathname = `${parsed.pathname.replace(/\/+$/u, '')}/health`;
  return parsed;
};

export const isSharedBrowserEndpointReachable = (
  wsEndpoint,
  { timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS } = {}
) =>
  new Promise((resolveReachable) => {
    let healthUrl;
    try {
      healthUrl = toHealthUrl(wsEndpoint);
    } catch {
      resolveReachable(false);
      return;
    }
    if (!healthUrl) {
      resolveReachable(false);
      return;
    }

    const request = http.get(
      healthUrl,
      { agent: false, headers: { connection: 'close' }, timeout: timeoutMs },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => {
          if (response.statusCode !== 200) {
            resolveReachable(false);
            return;
          }
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
            resolveReachable(payload?.ok === true);
          } catch {
            resolveReachable(false);
          }
        });
        response.once('error', () => resolveReachable(false));
      }
    );

    request.once('timeout', () => {
      request.destroy();
      resolveReachable(false);
    });
    request.once('error', () => resolveReachable(false));
  });

const sortPlainObject = (value) => {
  if (Array.isArray(value)) return value.map(sortPlainObject);
  if (!value || typeof value !== 'object') return value;

  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    const entry = value[key];
    if (entry !== undefined) {
      sorted[key] = sortPlainObject(entry);
    }
  }
  return sorted;
};

const extractEnvOverrides = (rawEnv, baseEnv) => {
  if (!rawEnv || typeof rawEnv !== 'object') return undefined;

  const overrides = {};
  for (const key of Object.keys(rawEnv).sort()) {
    if (isVolatileEnvKey(key)) continue;
    const value = rawEnv[key];
    if (typeof value !== 'string') continue;
    if (baseEnv[key] === value) continue;
    overrides[key] = value;
  }

  return Object.keys(overrides).length > 0 ? overrides : undefined;
};

export const normalizeSharedLaunchOptions = (
  browserName,
  rawOptions = {},
  baseEnv = process.env,
  { scope } = {}
) => {
  const input = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
  const normalized = {
    headless: input.headless !== false,
  };

  if (Array.isArray(input.args) && input.args.length > 0) {
    normalized.args = input.args.map(String);
  }
  if (typeof input.channel === 'string' && input.channel.length > 0) {
    normalized.channel = input.channel;
  }
  if (typeof input.chromiumSandbox === 'boolean') {
    normalized.chromiumSandbox = input.chromiumSandbox;
  }
  if (
    typeof input.executablePath === 'string' &&
    input.executablePath.length > 0
  ) {
    normalized.executablePath = input.executablePath;
  }
  if (
    input.firefoxUserPrefs &&
    typeof input.firefoxUserPrefs === 'object' &&
    Object.keys(input.firefoxUserPrefs).length > 0
  ) {
    normalized.firefoxUserPrefs = sortPlainObject(input.firefoxUserPrefs);
  }
  if (input.ignoreAllDefaultArgs === true) {
    normalized.ignoreAllDefaultArgs = true;
  } else if (
    Array.isArray(input.ignoreDefaultArgs) &&
    input.ignoreDefaultArgs.length > 0
  ) {
    normalized.ignoreDefaultArgs = input.ignoreDefaultArgs.map(String);
  }
  if (input.proxy && typeof input.proxy === 'object') {
    normalized.proxy = sortPlainObject(input.proxy);
  }
  if (
    typeof input.slowMo === 'number' &&
    Number.isFinite(input.slowMo) &&
    input.slowMo > 0
  ) {
    normalized.slowMo = input.slowMo;
  }

  const envOverrides = extractEnvOverrides(input.env, baseEnv);
  if (
    browserName === 'firefox' &&
    !envOverrides?.MOZ_APP_DATA &&
    !baseEnv.MOZ_APP_DATA &&
    process.platform === 'darwin'
  ) {
    const firefoxEnv = {
      ...envOverrides,
      MOZ_APP_DATA: path.join(
        baseEnv.TMPDIR || os.tmpdir(),
        'playwright-firefox-app-data'
      ),
    };
    normalized.envOverrides = sortPlainObject(firefoxEnv);
  } else if (envOverrides) {
    normalized.envOverrides = envOverrides;
  }

  const launchOptions = {
    handleSIGHUP: false,
    handleSIGINT: false,
    handleSIGTERM: false,
    headless: normalized.headless,
    host: '127.0.0.1',
    port: 0,
    ...(normalized.args ? { args: normalized.args } : {}),
    ...(normalized.channel ? { channel: normalized.channel } : {}),
    ...(normalized.chromiumSandbox !== undefined
      ? { chromiumSandbox: normalized.chromiumSandbox }
      : {}),
    ...(normalized.executablePath
      ? { executablePath: normalized.executablePath }
      : {}),
    ...(normalized.firefoxUserPrefs
      ? { firefoxUserPrefs: normalized.firefoxUserPrefs }
      : {}),
    ...(normalized.ignoreAllDefaultArgs
      ? { ignoreDefaultArgs: true }
      : normalized.ignoreDefaultArgs
        ? { ignoreDefaultArgs: normalized.ignoreDefaultArgs }
        : {}),
    ...(normalized.proxy ? { proxy: normalized.proxy } : {}),
    ...(normalized.slowMo ? { slowMo: normalized.slowMo } : {}),
    ...(normalized.envOverrides
      ? { env: { ...baseEnv, ...normalized.envOverrides } }
      : {}),
  };

  return {
    key: JSON.stringify({
      browserName,
      ...(typeof scope === 'string' && scope.trim() !== ''
        ? { scope: scope.trim() }
        : {}),
      ...normalized,
    }),
    launchOptions,
  };
};

const loadPlaywrightRuntime = (resolveFrom) => {
  const from = resolveFrom
    ? path.resolve(resolveFrom)
    : fileURLToPath(import.meta.url);
  const req = createRequire(from);
  return req('@playwright/test');
};

const safeKillPid = (pid, signal) => {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, signal);
  } catch {
    // Process already exited.
  }
};

const closeBrowserServer = async (
  browserServer,
  graceMs = DEFAULT_CLOSE_GRACE_MS
) => {
  if (!browserServer) return;

  const pid = browserServer.process?.()?.pid;
  let forceTimer;
  try {
    await Promise.race([
      Promise.resolve()
        .then(() => browserServer.close())
        .catch(() => {}),
      new Promise((resolveTimeout) => {
        forceTimer = setTimeout(async () => {
          try {
            await browserServer.kill?.();
          } catch {
            // Fall through to direct SIGKILL.
          }
          safeKillPid(pid, 'SIGKILL');
          resolveTimeout();
        }, graceMs);
        forceTimer.unref?.();
      }),
    ]);
  } finally {
    if (forceTimer) clearTimeout(forceTimer);
  }
};

const connectTcp = (port, host) =>
  new Promise((resolveSocket, rejectSocket) => {
    const upstream = net.connect({ host, port });
    const onError = (error) => {
      upstream.destroy();
      rejectSocket(error instanceof Error ? error : new Error(String(error)));
    };
    upstream.once('error', onError);
    upstream.once('connect', () => {
      upstream.off('error', onError);
      resolveSocket(upstream);
    });
  });

const buildUpstreamUpgradeHeader = (req, wsUrl) => {
  const lines = [
    `${req.method ?? 'GET'} ${wsUrl.pathname}${wsUrl.search} HTTP/${req.httpVersion ?? '1.1'}`,
  ];
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    const name = req.rawHeaders[index];
    const value = req.rawHeaders[index + 1];
    const lower = name.toLowerCase();
    // Pre-launched launchServer() ignores x-playwright-launch-options; stripping
    // it avoids overflowing the internal server's 16KB default maxHeaderSize
    // when projects include process.env in launchOptions.env (e.g. Firefox).
    if (lower === 'x-playwright-launch-options') continue;
    if (lower === 'host') {
      lines.push(`Host: ${wsUrl.host}`);
      continue;
    }
    lines.push(`${name}: ${value}`);
  }
  lines.push('', '');
  return lines.join('\r\n');
};

const writeHttpReject = (socket, statusLine) => {
  if (socket.destroyed) return;
  try {
    socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
  } catch {
    socket.destroy();
  }
};

export const startSharedPlaywrightBrowserPool = async ({
  baseEnv = process.env,
  closeGraceMs = DEFAULT_CLOSE_GRACE_MS,
  playwrightRuntime,
  resolveFrom,
} = {}) => {
  const token = randomBytes(16).toString('hex');
  const expectedPath = `/${token}`;
  const healthPath = `${expectedPath}/health`;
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

export const ensureSharedPlaywrightBrowserPool = async ({
  argv = process.argv.slice(2),
  baseEnv = process.env,
  closeGraceMs = DEFAULT_CLOSE_GRACE_MS,
  env = process.env,
  platform = process.platform,
  playwrightRuntime,
  resolveFrom,
} = {}) => {
  if (!isSharedPlaywrightBrowserEnabled({ env, platform })) return null;
  if (hasInteractivePlaywrightFlags({ argv, env })) return null;

  const existing = env[SHARED_BROWSER_ENV_VAR]?.trim();
  if (existing && (await isSharedBrowserEndpointReachable(existing))) {
    return {
      close: async () => {},
      env: Object.freeze({ [SHARED_BROWSER_ENV_VAR]: existing }),
      owned: false,
      prewarm: async () => {},
      wsEndpoint: existing,
    };
  }

  const pool = await startSharedPlaywrightBrowserPool({
    baseEnv,
    closeGraceMs,
    playwrightRuntime,
    resolveFrom,
  });

  return {
    ...pool,
    owned: true,
  };
};

export const connectOrLaunchPlaywrightBrowser = async (
  browserType,
  launchOptions = {},
  {
    argv = process.argv.slice(2),
    env = process.env,
    platform = process.platform,
    timeout = DEFAULT_CONNECT_TIMEOUT_MS,
  } = {}
) => {
  const browserName = browserType?.name?.() ?? 'chromium';
  const connectOptions = resolveSharedBrowserConnectOptions(browserName, {
    argv,
    env,
    platform,
  });

  if (connectOptions?.wsEndpoint && typeof browserType.connect === 'function') {
    try {
      return await browserType.connect(connectOptions.wsEndpoint, {
        headers: {
          'x-playwright-launch-options': JSON.stringify({
            headless: true,
            ...launchOptions,
          }),
        },
        timeout,
      });
    } catch {
      // Fall back to a direct local launch when the shared broker is gone.
    }
  }

  return browserType.launch(launchOptions);
};

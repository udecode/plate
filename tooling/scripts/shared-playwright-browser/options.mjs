import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SHARED_BROWSER_ENV_VAR = 'PLATE_PW_SHARED_BROWSER_WS';
export const SHARED_BROWSER_SHARDS_ENV_VAR = 'PLATE_PW_SHARED_BROWSER_SHARDS';
export const LINUX_DOCKER_ENV_VAR = 'PLATE_PW_LINUX_DOCKER';
export const LINUX_DOCKER_IMAGE_ENV_VAR = 'PLATE_PW_DOCKER_IMAGE';
export const LINUX_DOCKER_ENGINES = Object.freeze(['chromium', 'firefox']);
export const SHARED_BROWSER_ENGINES = Object.freeze([
  'chromium',
  'firefox',
  'webkit',
]);

const WS_PRESSURE_MAX_AGE_MS = 10 * 60_000;
const AUTO_SHARD_MIN_WORKERS = 4;
const TARGET_WORKERS_PER_SHARD = 2;
const MAX_SHARED_BROWSER_SHARDS = 8;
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

export const readWindowServerPressure = ({
  env = process.env,
  now = Date.now(),
  platform = process.platform,
} = {}) => {
  const empty = {
    forceSharedBrowser: false,
    level: 'normal',
    pauseBackgroundBrowsers: false,
    pid: null,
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
      pid: typeof raw.pid === 'number' ? raw.pid : null,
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

export const resolveLinuxDockerMode = ({ env = process.env } = {}) => {
  const raw = env[LINUX_DOCKER_ENV_VAR];
  if (typeof raw !== 'string') return 'off';
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || FALSEY_FLAGS.has(normalized)) return 'off';
  if (normalized === 'auto') return 'auto';
  if (normalized === 'pressure') return 'pressure';
  if (TRUTHY_FLAGS.has(normalized)) return 'on';
  return 'off';
};

export const shouldRouteBrowserToLinuxDocker = (
  browserName,
  { env = process.env, launchOptions, platform = process.platform } = {}
) => {
  if (!LINUX_DOCKER_ENGINES.includes(browserName)) return false;
  if (launchOptions && typeof launchOptions === 'object') {
    if (launchOptions.headless === false) return false;
    if (
      typeof launchOptions.executablePath === 'string' &&
      launchOptions.executablePath.length > 0
    ) {
      return false;
    }
    if (
      typeof launchOptions.channel === 'string' &&
      launchOptions.channel.length > 0
    ) {
      return false;
    }
  }
  const mode = resolveLinuxDockerMode({ env });
  if (mode === 'on') return true;
  if (mode === 'auto') return platform === 'darwin';
  if (mode === 'pressure') {
    return (
      platform === 'darwin' &&
      readWindowServerPressure({ env, platform }).forceSharedBrowser
    );
  }
  return false;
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
    nativeOnly = false,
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
  if (nativeOnly) {
    parsed.searchParams.set('native', '1');
  }
  return { wsEndpoint: parsed.href };
};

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

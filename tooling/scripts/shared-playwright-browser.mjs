import {
  hasInteractivePlaywrightFlags,
  isSharedPlaywrightBrowserEnabled,
  normalizeSharedLaunchOptions,
  readWindowServerPressure,
  resolveSharedBrowserConnectOptions,
  resolveSharedBrowserScope,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
  SHARED_BROWSER_SHARDS_ENV_VAR,
} from './shared-playwright-browser/options.mjs';
import { startSharedPlaywrightBrowserPool } from './shared-playwright-browser/pool.mjs';
import {
  DEFAULT_CLOSE_GRACE_MS,
  isSharedBrowserEndpointReachable,
} from './shared-playwright-browser/proxy.mjs';

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

export {
  hasInteractivePlaywrightFlags,
  isSharedBrowserEndpointReachable,
  isSharedPlaywrightBrowserEnabled,
  normalizeSharedLaunchOptions,
  readWindowServerPressure,
  resolveSharedBrowserConnectOptions,
  resolveSharedBrowserScope,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
  SHARED_BROWSER_SHARDS_ENV_VAR,
  startSharedPlaywrightBrowserPool,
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

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  hasInteractivePlaywrightFlags,
  isSharedPlaywrightBrowserEnabled,
  LINUX_DOCKER_ENGINES,
  LINUX_DOCKER_ENV_VAR,
  LINUX_DOCKER_IMAGE_ENV_VAR,
  normalizeSharedLaunchOptions,
  readWindowServerPressure,
  resolveLinuxDockerMode,
  resolveSharedBrowserConnectOptions,
  resolveSharedBrowserScope,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
  SHARED_BROWSER_SHARDS_ENV_VAR,
  shouldRouteBrowserToLinuxDocker,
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
  LINUX_DOCKER_ENGINES,
  LINUX_DOCKER_ENV_VAR,
  LINUX_DOCKER_IMAGE_ENV_VAR,
  normalizeSharedLaunchOptions,
  readWindowServerPressure,
  resolveLinuxDockerMode,
  resolveSharedBrowserConnectOptions,
  resolveSharedBrowserScope,
  resolveSharedBrowserShardCount,
  SHARED_BROWSER_ENGINES,
  SHARED_BROWSER_ENV_VAR,
  SHARED_BROWSER_SHARDS_ENV_VAR,
  shouldRouteBrowserToLinuxDocker,
  startSharedPlaywrightBrowserPool,
};

export const ensureSharedPlaywrightBrowserPool = async ({
  argv = process.argv.slice(2),
  baseEnv = process.env,
  closeGraceMs = DEFAULT_CLOSE_GRACE_MS,
  dockerBackend,
  env = process.env,
  platform = process.platform,
  playwrightRuntime,
  resolveFrom,
} = {}) => {
  if (!isSharedPlaywrightBrowserEnabled({ env, platform })) return null;
  if (hasInteractivePlaywrightFlags({ argv, env })) return null;

  const existing = env[SHARED_BROWSER_ENV_VAR]?.trim();
  const trusted = env.PLATE_PW_SHARED_BROWSER_TRUSTED === '1';
  if (
    existing &&
    (trusted || (await isSharedBrowserEndpointReachable(existing)))
  ) {
    const prewarmUrl = new URL(existing.replace(/^ws/u, 'http'));
    prewarmUrl.pathname = `${prewarmUrl.pathname.replace(/\/+$/u, '')}/prewarm`;
    return {
      close: async () => {},
      env: Object.freeze({ [SHARED_BROWSER_ENV_VAR]: existing }),
      owned: false,
      prewarm: (browserName, launchOptions = {}, { scope } = {}) =>
        new Promise((resolve) => {
          const body = JSON.stringify({ browserName, launchOptions, scope });
          const req = http.request(
            prewarmUrl,
            {
              headers: {
                'content-length': Buffer.byteLength(body),
                'content-type': 'application/json',
              },
              method: 'POST',
            },
            (res) => {
              res.resume();
              res.once('end', resolve);
            }
          );
          req.setTimeout(2000, () => {
            req.destroy();
            resolve();
          });
          req.once('error', () => resolve());
          req.end(body);
        }),
      wsEndpoint: existing,
    };
  }

  const pool = await startSharedPlaywrightBrowserPool({
    baseEnv,
    closeGraceMs,
    dockerBackend,
    env,
    platform,
    playwrightRuntime,
    resolveFrom,
  });

  return {
    ...pool,
    owned: true,
  };
};

const withDirectLaunchDefaults = (
  browserName,
  launchOptions,
  { env = process.env, platform = process.platform } = {}
) => {
  if (
    browserName !== 'firefox' ||
    platform !== 'darwin' ||
    launchOptions?.env?.MOZ_APP_DATA ||
    env?.MOZ_APP_DATA
  ) {
    return launchOptions;
  }

  return {
    ...launchOptions,
    env: {
      ...env,
      ...launchOptions?.env,
      MOZ_APP_DATA: path.join(
        env.TMPDIR || os.tmpdir(),
        'playwright-firefox-app-data'
      ),
    },
  };
};

export const connectOrLaunchPlaywrightBrowser = async (
  browserType,
  launchOptions = {},
  {
    argv = process.argv.slice(2),
    env = process.env,
    nativeOnly = false,
    platform = process.platform,
    scope,
    timeout = DEFAULT_CONNECT_TIMEOUT_MS,
  } = {}
) => {
  const browserName = browserType?.name?.() ?? 'chromium';
  const connectOptions = resolveSharedBrowserConnectOptions(browserName, {
    argv,
    env,
    nativeOnly,
    platform,
    scope,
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

  return browserType.launch(
    withDirectLaunchDefaults(browserName, launchOptions, { env, platform })
  );
};

import {
  ensureSharedPlaywrightBrowserPool,
  SHARED_BROWSER_ENV_VAR,
} from './shared-playwright-browser.mjs';

export default async function sharedPlaywrightGlobalSetup() {
  const pool = await ensureSharedPlaywrightBrowserPool();
  if (!pool?.owned) return undefined;

  process.env[SHARED_BROWSER_ENV_VAR] = pool.wsEndpoint;

  return async () => {
    if (process.env[SHARED_BROWSER_ENV_VAR] === pool.wsEndpoint) {
      delete process.env[SHARED_BROWSER_ENV_VAR];
    }
    await pool.close();
  };
}

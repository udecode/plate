import os from 'node:os';
import path from 'node:path';

import { resolveSharedBrowserShardCount } from '../../../tooling/scripts/shared-playwright-browser.mjs';
import {
  DEFAULT_PREWARM_ROUTE,
  orderPrewarmRoutes,
  pruneRedundantPrewarmRoutes,
  routeFamily,
  staticParamsFamily,
} from './www-browser-prewarm/routes.mjs';
import { resolvePrewarmRoutes } from './www-browser-prewarm/spec-filter.mjs';
import {
  resolveWavePlan,
  shouldUseSharedServerWavePlan,
} from './www-browser-prewarm/wave-plan.mjs';

export {
  DEFAULT_PREWARM_ROUTE,
  orderPrewarmRoutes,
  pruneRedundantPrewarmRoutes,
  resolvePrewarmRoutes,
  resolveWavePlan,
  routeFamily,
  shouldUseSharedServerWavePlan,
  staticParamsFamily,
};

export const buildSharedBrowserPrewarmSpecs = (
  projects,
  {
    env = process.env,
    platform = process.platform,
    tmpdirPath = os.tmpdir(),
  } = {}
) => {
  const specs = [];
  const tourLiveDisabled =
    Number(env.TOUR_STUDIO_CDP_PORT ?? 0) > 0 ||
    Number(env.TOUR_STUDIO_SLOW_MO ?? 0) > 0;

  if (projects.includes('chromium') && !tourLiveDisabled) {
    const chromiumExecutablePath = env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    const chromiumArgs = [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      ...(platform === 'darwin' ? ['--disable-best-effort-tasks'] : []),
    ];
    const shardCount = resolveSharedBrowserShardCount('chromium', {
      env,
      platform,
    });
    const scopes =
      shardCount > 1
        ? Array.from({ length: shardCount }, (_, index) => `www-s${index}`)
        : ['www'];
    for (const scope of scopes) {
      specs.push({
        browserName: 'chromium',
        launchOptions: {
          ...(chromiumExecutablePath
            ? { executablePath: chromiumExecutablePath }
            : {}),
          args: chromiumArgs,
          ignoreDefaultArgs: ['--hide-scrollbars'],
        },
        options: { scope },
      });
    }
  }

  if (projects.includes('firefox')) {
    const shardCount = resolveSharedBrowserShardCount('firefox', {
      env,
      platform,
    });
    const scopes =
      shardCount > 1
        ? Array.from({ length: shardCount }, (_, index) => `www-s${index}`)
        : ['www'];
    for (const scope of scopes) {
      specs.push({
        browserName: 'firefox',
        launchOptions: {
          env: {
            ...env,
            MOZ_APP_DATA: path.join(tmpdirPath, 'playwright-firefox-app-data'),
          },
        },
        options: { scope },
      });
    }
  }

  return specs;
};

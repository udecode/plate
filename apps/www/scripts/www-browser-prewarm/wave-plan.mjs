import { realpathSync } from 'node:fs';

import {
  collectSpecWithLocalHelperSources,
  extractRoutesFromSlices,
  isBrowserTestTarget,
  resolveTargetFile,
  staticParamsFamily,
} from './routes.mjs';

export const VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '-g',
  '--grep',
  '--grep-invert',
  '-j',
  '--workers',
  '--project',
  '--reporter',
  '--output',
  '--timeout',
  '--global-timeout',
  '--max-failures',
  '--retries',
  '--repeat-each',
  '--shard',
  '--tsconfig',
  '--trace',
  '--ui-host',
  '--ui-port',
]);

const WAVE_DISABLE_FLAGS = new Set([
  '-g',
  '--grep',
  '--grep-invert',
  '--list',
  '--no-waves',
  '--shard',
  '--reporter',
  '--max-failures',
  '--output',
  '--last-failed',
  '--repeat-each',
  '--ui',
  '--debug',
  '--headed',
  '--update-snapshots',
]);

const pickStageLeader = (family, routes) => {
  if (family === '/docs' && routes.length >= 3 && routes.includes('/docs')) {
    return '/docs';
  }
  if (
    family === '/cn/docs' &&
    routes.length >= 3 &&
    routes.includes('/cn/docs')
  ) {
    return '/cn/docs';
  }
  return routes[0];
};

export const resolveWavePlan = (appRoot, args) => {
  const sharedArgs = [];
  const specEntries = [];
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (typeof arg !== 'string') continue;

    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }

    if (!afterDoubleDash && arg.startsWith('-')) {
      const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
      if (WAVE_DISABLE_FLAGS.has(flagName)) return null;
      sharedArgs.push(arg);
      if (!arg.includes('=') && VALUE_FLAGS.has(arg) && i + 1 < args.length) {
        sharedArgs.push(args[i + 1]);
        i += 1;
      }
      continue;
    }

    if (/:\d+(?::\d+)?$/u.test(arg)) return null;
    if (!isBrowserTestTarget(arg)) return null;

    const resolvedFile = resolveTargetFile(appRoot, arg);
    if (!resolvedFile) return null;

    const filePath = realpathSync(resolvedFile);
    const routes = new Set();
    const families = new Set();
    extractRoutesFromSlices(
      collectSpecWithLocalHelperSources(filePath),
      routes,
      families
    );

    const staticFamilies = new Set();
    for (const route of routes) {
      const spFamily = staticParamsFamily(route);
      if (spFamily) staticFamilies.add(spFamily);
    }

    specEntries.push({
      arg,
      routes: [...routes],
      staticFamilies,
    });
  }

  if (specEntries.length < 2) return null;

  const stageFamilies = [];
  for (const entry of specEntries) {
    for (const route of entry.routes) {
      const family = staticParamsFamily(route);
      if (family && !stageFamilies.includes(family)) {
        stageFamilies.push(family);
      }
    }
  }
  if (stageFamilies.length === 0) return null;

  // Partition specs into waves by the highest prewarm stage index they depend on.
  // Stage 0 warms the shared module graph and all Wave 0 routes first so no
  // Playwright worker hits a cold Turbopack compile; Wave 1+ routes warm in
  // background while Wave 0 runs.
  const waveBuckets = new Map();
  const routesByWave = new Map();
  for (const entry of specEntries) {
    let requiredStage = 0;
    for (const family of entry.staticFamilies) {
      const idx = stageFamilies.indexOf(family);
      if (idx > requiredStage) requiredStage = idx;
    }
    const list = waveBuckets.get(requiredStage) ?? [];
    list.push(entry.arg);
    waveBuckets.set(requiredStage, list);

    const waveRoutes = routesByWave.get(requiredStage) ?? [];
    for (const route of entry.routes) {
      if (!waveRoutes.includes(route)) {
        waveRoutes.push(route);
      }
    }
    routesByWave.set(requiredStage, waveRoutes);
  }

  const stages = stageFamilies.map((family, index) => {
    const waveRoutes = routesByWave.get(index) ?? [];
    const familyRoutes = waveRoutes.filter(
      (route) => staticParamsFamily(route) === family
    );
    const fallbackRoutes =
      familyRoutes.length > 0
        ? familyRoutes
        : specEntries.flatMap((entry) =>
            entry.routes.filter((route) => staticParamsFamily(route) === family)
          );
    const leader = pickStageLeader(family, fallbackRoutes);
    const followups = waveRoutes.filter((route) => route !== leader);
    return { family, followups, leader };
  });
  if (stages.some((stage) => !stage.leader)) return null;

  const waves = [...waveBuckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([requiredStage, specs]) => ({
      requiredStage,
      specs,
    }));

  if (waves.length < 2) return null;

  return { sharedArgs, stages, waves };
};

export const shouldUseSharedServerWavePlan = (
  wavePlan,
  alreadyWarmed = new Set()
) => {
  if (!wavePlan || wavePlan.stages.length < 2 || wavePlan.waves.length < 2) {
    return false;
  }
  const warmedFamilies = new Set();
  for (const route of alreadyWarmed) {
    const family = staticParamsFamily(route);
    if (family) warmedFamilies.add(family);
  }
  return wavePlan.stages
    .slice(1)
    .some((stage) => !warmedFamilies.has(stage.family));
};

// Fast pre-land startup route bundle closure check for Space, Paper, and Agent.
// Walks each app's static client startup route graph and runs Bun.build with
// multi-chunk splitting alongside a simulated lazy editor chunk so heavy
// platejs runtime imports or non-leaf core co-location fail before landing.
import { round1 } from './entries.mjs';

export { measureStartupClosures } from './startup-bundler.mjs';
export { collectAppStartupImports, STARTUP_APPS } from './startup-imports.mjs';

export const DEFAULT_STARTUP_TOLERANCE_KB = 8;

export function evaluateStartupClosureBudget(
  measurement,
  baseline,
  { toleranceKb = DEFAULT_STARTUP_TOLERANCE_KB } = {}
) {
  const regressions = [];
  const forbiddenLocal = [];
  const forbiddenPlate = [];
  const missingBaseline = [];

  for (const app of measurement.apps) {
    for (const hit of app.forbiddenLocalHits) {
      forbiddenLocal.push({ app: app.appName, ...hit });
    }
    if (app.forbiddenPlateModules.length > 0) {
      forbiddenPlate.push({
        app: app.appName,
        importedSpecs: app.importedSpecs,
        modules: app.forbiddenPlateModules,
      });
    }
    const base = baseline?.[app.metricKey];
    if (typeof base !== 'number') {
      missingBaseline.push({ app: app.appName, key: app.metricKey });
      continue;
    }
    const delta = round1(app.gzipKb - base);
    if (app.gzipKb > base + toleranceKb) {
      regressions.push({
        app: app.appName,
        baseline: base,
        current: app.gzipKb,
        delta,
        importedSpecs: app.importedSpecs,
        key: app.metricKey,
        topPlateModules: app.topPlateModules,
      });
    }
  }

  return {
    forbiddenLocal,
    forbiddenPlate,
    missingBaseline,
    ok:
      regressions.length === 0 &&
      forbiddenLocal.length === 0 &&
      forbiddenPlate.length === 0 &&
      missingBaseline.length === 0,
    regressions,
  };
}

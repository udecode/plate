// Shrink-only consumer bundle budget evaluation and CLI report formatting.
import { round1 } from './entries.mjs';

const PACKAGE_KB_BUDGET_KEYS = [
  'pliteCoreGzipKb',
  'plateReactGzipKb',
  'plateStaticGzipKb',
  'pliteOutlineFoldGzipKb',
];
const APP_KB_BUDGET_KEYS = [
  'spaceDocPreloadGzipKb',
  'paperDocPreloadGzipKb',
  'agentWorkspacePreloadGzipKb',
];
const APP_COUNT_BUDGET_KEYS = [
  'spaceDocPreloadCount',
  'paperDocPreloadCount',
  'agentWorkspacePreloadCount',
];
const KB_BUDGET_KEYS = [...PACKAGE_KB_BUDGET_KEYS, ...APP_KB_BUDGET_KEYS];

export const DEFAULT_TOLERANCE_KB = 10;
export const DEFAULT_SPACE_TOLERANCE_KB = 25;
export const DEFAULT_PRELOAD_COUNT_TOLERANCE = 10;
const DEFAULT_RATCHET_KB_RATIO = 0.2;
const DEFAULT_RATCHET_COUNT_RATIO = 0.25;
const DEFAULT_RATCHET_TOLERANCE_MULTIPLIER = 3;

/**
 * Return declared consumer entry keys whose measurement did not resolve.
 */
export function findMissingConsumerEntries(
  current,
  { packagesOnly = false } = {}
) {
  const keys = packagesOnly
    ? PACKAGE_KB_BUDGET_KEYS
    : [...KB_BUDGET_KEYS, ...APP_COUNT_BUDGET_KEYS];
  return keys
    .filter((key) => typeof current?.[key] !== 'number')
    .map((key) => ({ baseline: null, key }));
}

/**
 * Evaluate shrink-only budget against a recorded baseline.
 */
export function evaluateShrinkOnlyBudget(
  current,
  baseline,
  {
    clientChunkTopLevelAwaits = [],
    forbiddenImports = [],
    packagesOnly = false,
    spaceToleranceKb = DEFAULT_SPACE_TOLERANCE_KB,
    staleArtifacts = [],
    toleranceCount = DEFAULT_PRELOAD_COUNT_TOLERANCE,
    toleranceKb = DEFAULT_TOLERANCE_KB,
    vendorChunkCycles = [],
  } = {}
) {
  const regressions = [];
  const improvements = [];
  const unratchetedShrinks = [];
  const missing = [];
  const skipped = [];
  const keys = packagesOnly ? PACKAGE_KB_BUDGET_KEYS : KB_BUDGET_KEYS;

  for (const key of keys) {
    const cur = current?.[key];
    const base = baseline?.[key];
    if (typeof base !== 'number') {
      skipped.push(key);
      continue;
    }
    if (typeof cur !== 'number') {
      missing.push({ baseline: base, key });
      continue;
    }
    const tol = APP_KB_BUDGET_KEYS.includes(key)
      ? spaceToleranceKb
      : toleranceKb;
    const delta = round1(cur - base);
    if (cur > base + tol) {
      regressions.push({ baseline: base, current: cur, delta, key });
    } else if (cur < base - tol) {
      const entry = { baseline: base, current: cur, delta, key };
      improvements.push(entry);
      const shrink = base - cur;
      if (
        shrink >= base * DEFAULT_RATCHET_KB_RATIO ||
        shrink >= tol * DEFAULT_RATCHET_TOLERANCE_MULTIPLIER
      ) {
        unratchetedShrinks.push(entry);
      }
    }
  }

  if (packagesOnly) {
    for (const key of [...APP_KB_BUDGET_KEYS, ...APP_COUNT_BUDGET_KEYS]) {
      if (typeof baseline?.[key] === 'number') {
        skipped.push(key);
      }
    }
  } else {
    for (const key of APP_COUNT_BUDGET_KEYS) {
      const curCount = current?.[key];
      const baseCount = baseline?.[key];
      if (typeof baseCount !== 'number') {
        skipped.push(key);
      } else if (typeof curCount !== 'number') {
        missing.push({ baseline: baseCount, key });
      } else {
        const delta = curCount - baseCount;
        if (curCount > baseCount + toleranceCount) {
          regressions.push({
            baseline: baseCount,
            current: curCount,
            delta,
            key,
          });
        } else if (curCount < baseCount - toleranceCount) {
          const entry = {
            baseline: baseCount,
            current: curCount,
            delta,
            key,
          };
          improvements.push(entry);
          const shrink = baseCount - curCount;
          if (
            shrink >= baseCount * DEFAULT_RATCHET_COUNT_RATIO ||
            shrink >= toleranceCount * DEFAULT_RATCHET_TOLERANCE_MULTIPLIER
          ) {
            unratchetedShrinks.push(entry);
          }
        }
      }
    }
  }

  return {
    clientChunkTopLevelAwaits,
    forbiddenImports,
    improvements,
    missing,
    ok:
      regressions.length === 0 &&
      unratchetedShrinks.length === 0 &&
      missing.length === 0 &&
      staleArtifacts.length === 0 &&
      forbiddenImports.length === 0 &&
      vendorChunkCycles.length === 0 &&
      clientChunkTopLevelAwaits.length === 0,
    regressions,
    skipped,
    staleArtifacts,
    unratchetedShrinks,
    vendorChunkCycles,
  };
}

export function printConsumerBundleReport({
  budget,
  metricsRelPath,
  packagesOnly,
  result,
  shouldWrite,
}) {
  const m = result.metrics;
  console.log(
    `Consumer bundle & app route preload metrics (${result.details.mode}, fingerprint ${m.distFingerprint}):`
  );
  console.log(`  platejs/core gzip:        ${m.pliteCoreGzipKb ?? 'n/a'} KB`);
  console.log(
    `  platejs/toc gzip:     ${m.pliteOutlineFoldGzipKb ?? 'n/a'} KB`
  );
  console.log(`  platejs/react gzip:       ${m.plateReactGzipKb ?? 'n/a'} KB`);
  console.log(`  platejs/static gzip:      ${m.plateStaticGzipKb ?? 'n/a'} KB`);
  if (!packagesOnly) {
    console.log(
      `  Space doc preloads gzip:  ${m.spaceDocPreloadGzipKb ?? 'n/a'} KB (${m.spaceDocPreloadCount ?? 'n/a'} chunks)`
    );
    console.log(
      `  Paper doc preloads gzip:  ${m.paperDocPreloadGzipKb ?? 'n/a'} KB (${m.paperDocPreloadCount ?? 'n/a'} chunks)`
    );
    console.log(
      `  Agent main route gzip:    ${m.agentWorkspacePreloadGzipKb ?? 'n/a'} KB (${m.agentWorkspacePreloadCount ?? 'n/a'} chunks)`
    );
  }
  if (shouldWrite) {
    console.log(`Wrote ${metricsRelPath}`);
  }
  if (!budget) return;
  if (budget.ok) {
    console.log('Shrink-only budget: PASS');
    return;
  }
  console.error('Shrink-only budget: FAIL');
  for (const item of budget.staleArtifacts ?? []) {
    console.error(
      `  STALE ${item.artifact}: ${item.newestSource} is newer than dist (rebuild before measuring)`
    );
  }
  for (const item of budget.forbiddenImports ?? []) {
    const formatted = item.modules.map((mod) =>
      typeof mod === 'string' ? mod : `${mod.file} (${mod.bytesInOutput} B)`
    );
    console.error(
      `  FORBIDDEN MODULE LEAK ${item.entry}: ${formatted.join(', ')}`
    );
  }
  for (const item of budget.vendorChunkCycles ?? []) {
    console.error(
      `  CIRCULAR VENDOR CHUNK ${item.app}: ${item.cycle.join(' -> ')}`
    );
  }
  for (const item of budget.clientChunkTopLevelAwaits ?? []) {
    console.error(
      `  TOP-LEVEL AWAIT CLIENT CHUNK ${item.app}: ${item.file}:${item.line}:${item.column}`
    );
  }
  for (const r of budget.regressions) {
    console.error(
      `  REGRESSION ${r.key}: ${r.current} > baseline ${r.baseline} (+${r.delta})`
    );
  }
  for (const item of budget.unratchetedShrinks ?? []) {
    console.error(
      `  UNRATCHETED SHRINK ${item.key}: ${item.current} << baseline ${item.baseline} (${item.delta}); run 'node tooling/scripts/measure-consumer-bundles.mjs --write' to ratchet the baseline`
    );
  }
  for (const item of budget.missing ?? []) {
    console.error(
      item.baseline === null
        ? `  MISSING ${item.key}: consumer entry did not resolve`
        : `  MISSING ${item.key}: baseline ${item.baseline} (build packages/platejs and private-apps/{space,paper,agent} first)`
    );
  }
  for (const { details, label } of [
    { details: result.details.spaceDoc, label: 'SPACE' },
    { details: result.details.paperDoc, label: 'PAPER' },
    { details: result.details.agentWorkspace, label: 'AGENT' },
  ]) {
    const missingAssets = details?.missingAssets ?? [];
    if (missingAssets.length > 0) {
      console.error(
        `  INCOMPLETE ${label} BUILD: manifest references ${missingAssets.length} missing client asset(s): ${missingAssets.slice(0, 5).join(', ')}`
      );
    }
  }
}

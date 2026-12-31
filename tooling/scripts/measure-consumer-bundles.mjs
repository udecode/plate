#!/usr/bin/env node
// Deterministic consumer gzip & Space/Paper/Agent initial route preload budget measurement + shrink-only gate.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SPACE_TOLERANCE_KB,
  DEFAULT_TOLERANCE_KB,
  evaluateShrinkOnlyBudget,
  findMissingConsumerEntries,
  printConsumerBundleReport,
} from './consumer-bundle/budget.mjs';
import {
  findClientChunkCycles,
  findClientChunkTopLevelAwaits,
  scanClientChunks,
} from './consumer-bundle/chunk-scan.mjs';
import { collectConsumerBundleMetrics } from './consumer-bundle/collect.mjs';
import {
  detectDirtyPackageSources,
  REPO_ROOT,
} from './consumer-bundle/entries.mjs';
import { detectStaleDist } from './consumer-bundle/freshness.mjs';
import {
  FORBIDDEN_LOCAL_KERNEL_CRDT,
  FORBIDDEN_UNIMPORTED_FEATURES,
  measureAppBundleArtifacts,
  measureConsumerEntry,
  parseMeasureConsumerOutput,
  startPackageConsumerBundles,
} from './consumer-bundle/package-bundles.mjs';
import {
  parseNextRouteInitialJs,
  parseSpaceDocumentPreloads,
  parseTanstackDocumentPreloads,
} from './consumer-bundle/route-preloads.mjs';
import { measureStartupClosures } from './consumer-bundle/startup-closure.mjs';

export {
  collectConsumerBundleMetrics,
  detectDirtyPackageSources,
  detectStaleDist,
  evaluateShrinkOnlyBudget,
  findClientChunkCycles,
  findClientChunkTopLevelAwaits,
  FORBIDDEN_LOCAL_KERNEL_CRDT,
  FORBIDDEN_UNIMPORTED_FEATURES,
  measureAppBundleArtifacts,
  measureConsumerEntry,
  parseMeasureConsumerOutput,
  parseNextRouteInitialJs,
  parseSpaceDocumentPreloads,
  parseTanstackDocumentPreloads,
  scanClientChunks,
  startPackageConsumerBundles,
};

const METRICS_REL_PATH = 'tooling/scripts/ceo/consumer-bundle-metrics.json';

export async function runConsumerBundleCheck({
  allowDirty = false,
  asJson = false,
  fromSource = false,
  leaksOnly = false,
  packagesOnly = false,
  precomputedAppHashes = null,
  precomputedAppResults = null,
  precomputedPackageBundles = null,
  precomputedStaleArtifacts = null,
  root = REPO_ROOT,
  shouldCheck = false,
  shouldWrite = false,
  spaceToleranceKb = DEFAULT_SPACE_TOLERANCE_KB,
  toleranceKb = DEFAULT_TOLERANCE_KB,
} = {}) {
  if (shouldWrite && fromSource) {
    console.error(
      'Refusing --write with --from-source: build dist artifacts and run without --from-source to refresh the baseline.'
    );
    return 1;
  }

  if (shouldWrite && !allowDirty) {
    const dirtySources = detectDirtyPackageSources(root);
    if (dirtySources.length > 0) {
      console.error(
        `Refusing --write with uncommitted package sources (commit package edits first so consumer-bundle-metrics.json stamps the real commit, or pass --allow-dirty): ${dirtySources.slice(0, 5).join(', ')}`
      );
      return 1;
    }
  }

  const result = await collectConsumerBundleMetrics(root, {
    fromSource,
    includeCommit: shouldWrite || asJson,
    packagesOnly,
    precomputedAppHashes,
    precomputedAppResults,
    precomputedPackageBundles,
    precomputedStaleArtifacts,
  });
  const metricsPath = path.join(root, METRICS_REL_PATH);

  if (shouldWrite) {
    if (result.details.staleArtifacts.length > 0) {
      console.error(
        `Refusing --write: stale dist detected (rebuild packages/platejs and private-apps/{space,paper,agent} first):`
      );
      for (const item of result.details.staleArtifacts) {
        console.error(
          `  STALE ${item.artifact}: ${item.newestSource} is newer than dist`
        );
      }
      return 1;
    }
    if (result.details.forbiddenImports.length > 0) {
      console.error(
        'Refusing --write: browser consumer bundle pulls forbidden modules:'
      );
      for (const item of result.details.forbiddenImports) {
        const formatted = item.modules.map((mod) =>
          typeof mod === 'string' ? mod : `${mod.file} (${mod.bytesInOutput} B)`
        );
        console.error(`  LEAK ${item.entry}: ${formatted.join(', ')}`);
      }
      return 1;
    }
    const existing = existsSync(metricsPath)
      ? JSON.parse(readFileSync(metricsPath, 'utf-8'))
      : {};
    let startupMetrics = {};
    if (!packagesOnly) {
      try {
        const startup = await measureStartupClosures(root);
        startupMetrics = startup.metrics ?? {};
      } catch {
        // Keep existing startup metrics if template apps are unavailable.
      }
    }
    const merged = {
      agentStartupPlateGzipKb:
        startupMetrics.agentStartupPlateGzipKb ??
        existing.agentStartupPlateGzipKb ??
        null,
      agentWorkspacePreloadCount:
        result.metrics.agentWorkspacePreloadCount ??
        existing.agentWorkspacePreloadCount ??
        null,
      agentWorkspacePreloadGzipKb:
        result.metrics.agentWorkspacePreloadGzipKb ??
        existing.agentWorkspacePreloadGzipKb ??
        null,
      commit: result.metrics.commit,
      distFingerprint: result.metrics.distFingerprint,
      measuredAt: result.metrics.measuredAt,
      paperDocPreloadCount:
        result.metrics.paperDocPreloadCount ??
        existing.paperDocPreloadCount ??
        null,
      paperDocPreloadGzipKb:
        result.metrics.paperDocPreloadGzipKb ??
        existing.paperDocPreloadGzipKb ??
        null,
      paperStartupPlateGzipKb:
        startupMetrics.paperStartupPlateGzipKb ??
        existing.paperStartupPlateGzipKb ??
        null,
      plateReactGzipKb:
        result.metrics.plateReactGzipKb ?? existing.plateReactGzipKb ?? null,
      plateStaticGzipKb:
        result.metrics.plateStaticGzipKb ?? existing.plateStaticGzipKb ?? null,
      pliteCoreGzipKb:
        result.metrics.pliteCoreGzipKb ?? existing.pliteCoreGzipKb ?? null,
      pliteOutlineFoldGzipKb:
        result.metrics.pliteOutlineFoldGzipKb ??
        existing.pliteOutlineFoldGzipKb ??
        null,
      spaceDocPreloadCount:
        result.metrics.spaceDocPreloadCount ??
        existing.spaceDocPreloadCount ??
        null,
      spaceDocPreloadGzipKb:
        result.metrics.spaceDocPreloadGzipKb ??
        existing.spaceDocPreloadGzipKb ??
        null,
      spaceStartupPlateGzipKb:
        startupMetrics.spaceStartupPlateGzipKb ??
        existing.spaceStartupPlateGzipKb ??
        null,
    };
    mkdirSync(path.dirname(metricsPath), { recursive: true });
    writeFileSync(metricsPath, `${JSON.stringify(merged, null, 2)}\n`);
  }

  let budget = null;
  if (leaksOnly) {
    const forbiddenImports = result.details.forbiddenImports ?? [];
    const vendorChunkCycles = result.details.vendorChunkCycles ?? [];
    const clientChunkTopLevelAwaits =
      result.details.clientChunkTopLevelAwaits ?? [];
    const missing = findMissingConsumerEntries(result.metrics, {
      packagesOnly,
    });
    budget = {
      clientChunkTopLevelAwaits,
      forbiddenImports,
      improvements: [],
      missing,
      ok:
        missing.length === 0 &&
        forbiddenImports.length === 0 &&
        vendorChunkCycles.length === 0 &&
        clientChunkTopLevelAwaits.length === 0,
      regressions: [],
      skipped: [],
      staleArtifacts: [],
      unratchetedShrinks: [],
      vendorChunkCycles,
    };
  } else if (shouldCheck) {
    if (!existsSync(metricsPath)) {
      console.error(
        `Missing baseline ${METRICS_REL_PATH}. Run with --write first.`
      );
      return 1;
    }
    const baseline = JSON.parse(readFileSync(metricsPath, 'utf-8'));
    budget = evaluateShrinkOnlyBudget(result.metrics, baseline, {
      clientChunkTopLevelAwaits: result.details.clientChunkTopLevelAwaits,
      forbiddenImports: result.details.forbiddenImports,
      packagesOnly,
      spaceToleranceKb,
      staleArtifacts: result.details.staleArtifacts,
      toleranceKb,
      vendorChunkCycles: result.details.vendorChunkCycles,
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ ...result, budget }, null, 2));
  } else {
    printConsumerBundleReport({
      budget,
      metricsRelPath: METRICS_REL_PATH,
      packagesOnly,
      result,
      shouldWrite,
    });
  }

  return budget && !budget.ok ? 1 : 0;
}

async function main() {
  const args = process.argv.slice(2);
  const shouldWrite = args.includes('--write');
  const allowDirty = args.includes('--allow-dirty');
  const shouldCheck = args.includes('--check');
  const leaksOnly = args.includes('--leaks-only');
  const asJson = args.includes('--json');
  const packagesOnly = args.includes('--packages-only');
  const fromSource = args.includes('--from-source');
  const tolIdx = args.indexOf('--tolerance-kb');
  const hasExplicitTolerance = tolIdx !== -1 && args[tolIdx + 1] !== undefined;
  const toleranceKb = hasExplicitTolerance
    ? Number(args[tolIdx + 1])
    : DEFAULT_TOLERANCE_KB;
  const spaceToleranceKb = hasExplicitTolerance
    ? toleranceKb
    : DEFAULT_SPACE_TOLERANCE_KB;

  const exitCode = await runConsumerBundleCheck({
    allowDirty,
    asJson,
    fromSource,
    leaksOnly,
    packagesOnly,
    shouldCheck,
    shouldWrite,
    spaceToleranceKb,
    toleranceKb,
  });
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}

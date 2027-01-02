#!/usr/bin/env node
// Fast (<1s) pre-land startup route bundle closure gate for Space, Paper, and Agent.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT } from './consumer-bundle/entries.mjs';
import {
  DEFAULT_STARTUP_TOLERANCE_KB,
  evaluateStartupClosureBudget,
  measureStartupClosures,
} from './consumer-bundle/startup-closure.mjs';

const METRICS_REL_PATH = 'tooling/scripts/ceo/consumer-bundle-metrics.json';

function printReport({ budget, measurement, metricsRelPath, shouldWrite }) {
  console.log('Template startup route platejs closure (source, split-chunk):');
  for (const app of measurement.apps) {
    console.log(
      `  ${app.appName.padEnd(6)} startup platejs gzip: ${String(app.gzipKb).padStart(5)} KB (${app.plateModuleCount} platejs modules, ${app.localFileCount} app files)`
    );
  }
  if (shouldWrite) {
    console.log(`Updated startup closure baselines in ${metricsRelPath}`);
  }
  if (!budget) return;
  if (budget.ok) {
    console.log('Startup closure budget: PASS');
    return;
  }

  console.error('Startup closure budget: FAIL');
  for (const hit of budget.forbiddenLocal) {
    console.error(
      `  FORBIDDEN LAZY-ONLY IMPORT (${hit.app}): ${hit.label} via ${hit.chain.join(' -> ')}`
    );
  }
  for (const item of budget.forbiddenPlate) {
    console.error(
      `  FORBIDDEN HEAVY PLATEJS MODULE (${item.app}): ${item.modules.slice(0, 6).join(', ')}`
    );
    for (const spec of item.importedSpecs) {
      console.error(
        `    from ${spec.pkg} [${spec.symbols.slice(0, 8).join(', ')}] via ${spec.chain.slice(-3).join(' -> ')}`
      );
    }
  }
  for (const r of budget.regressions) {
    console.error(
      `  REGRESSION ${r.key} (${r.app}): ${r.current} KB > baseline ${r.baseline} KB (+${r.delta} KB)`
    );
    const top = r.topPlateModules
      .slice(0, 6)
      .map((m) => `${m.file} (${(m.bytesInOutput / 1024).toFixed(1)} KB)`)
      .join(', ');
    if (top) console.error(`    top platejs modules: ${top}`);
    for (const spec of r.importedSpecs) {
      console.error(
        `    import ${spec.pkg} [${spec.symbols.slice(0, 6).join(', ')}] via ${spec.chain.slice(-3).join(' -> ')}`
      );
    }
  }
  for (const m of budget.missingBaseline) {
    console.error(
      `  MISSING BASELINE ${m.key} (${m.app}): run 'node tooling/scripts/check-consumer-bundle-startup.mjs --write'`
    );
  }
}

export async function runStartupClosureCheck({
  asJson = false,
  root = REPO_ROOT,
  shouldCheck = true,
  shouldWrite = false,
  toleranceKb = DEFAULT_STARTUP_TOLERANCE_KB,
} = {}) {
  const resolvedRoot = path.resolve(root);
  const metricsPath = path.join(resolvedRoot, METRICS_REL_PATH);
  const measurement = await measureStartupClosures(resolvedRoot);

  if (shouldWrite) {
    const existing = existsSync(metricsPath)
      ? JSON.parse(readFileSync(metricsPath, 'utf-8'))
      : {};
    const merged = Object.fromEntries(
      Object.entries({ ...existing, ...measurement.metrics }).sort((a, b) =>
        a[0].localeCompare(b[0])
      )
    );
    writeFileSync(metricsPath, `${JSON.stringify(merged, null, 2)}\n`);
  }

  let budget = null;
  if (shouldCheck) {
    if (!existsSync(metricsPath)) {
      console.error(
        `Missing baseline ${METRICS_REL_PATH}. Run with --write first.`
      );
      return 1;
    }
    const baseline = JSON.parse(readFileSync(metricsPath, 'utf-8'));
    budget = evaluateStartupClosureBudget(measurement, baseline, {
      toleranceKb,
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ ...measurement, budget }, null, 2));
  } else {
    printReport({
      budget,
      measurement,
      metricsRelPath: METRICS_REL_PATH,
      shouldWrite,
    });
  }

  return budget && !budget.ok ? 1 : 0;
}

async function main() {
  const args = process.argv.slice(2);
  const shouldWrite = args.includes('--write');
  const asJson = args.includes('--json');
  const shouldCheck = !shouldWrite || args.includes('--check');
  const tolIdx = args.indexOf('--tolerance-kb');
  const toleranceKb =
    tolIdx !== -1 && args[tolIdx + 1] !== undefined
      ? Number(args[tolIdx + 1])
      : DEFAULT_STARTUP_TOLERANCE_KB;

  const exitCode = await runStartupClosureCheck({
    asJson,
    shouldCheck,
    shouldWrite,
    toleranceKb,
  });
  if (exitCode !== 0) process.exit(exitCode);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}

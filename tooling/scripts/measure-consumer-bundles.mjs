#!/usr/bin/env node
// Deterministic consumer gzip & Space document preload budget measurement + shrink-only gate.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const METRICS_REL_PATH =
  'tooling/scripts/ceo/consumer-bundle-metrics.json';
const DOC_ROUTE_IDS = ['__root__', '/_main', '/_main/$documentId'];

const round1 = (value) => Math.round(value * 10) / 10;

const readHeadCommit = (root) => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

/**
 * Parse Space's built TanStack Start manifest for the interactive document
 * route chain (`__root__` + `/_main` + `/_main/$documentId`).
 */
export async function parseSpaceDocumentPreloads(
  spaceDir,
  { routeIds = DOC_ROUTE_IDS } = {}
) {
  const serverAssets = path.join(spaceDir, 'dist/server/assets');
  const clientDir = path.join(spaceDir, 'dist/client');

  if (!existsSync(serverAssets) || !existsSync(clientDir)) {
    return null;
  }

  const manifestFile = readdirSync(serverAssets).find(
    (name) =>
      name.startsWith('_tanstack-start-manifest_') && name.endsWith('.js')
  );

  if (!manifestFile) return null;

  const manifestPath = path.join(serverAssets, manifestFile);
  const mod = await import(
    `${pathToFileURL(manifestPath).href}?t=${Date.now()}`
  );
  const manifest =
    typeof mod.tsrStartManifest === 'function' ? mod.tsrStartManifest() : mod;
  const routes = manifest?.routes ?? {};

  const assetSet = new Set();
  for (const id of routeIds) {
    const entry = routes[id];
    if (!entry) continue;
    if (typeof entry.filePath === 'string' && entry.filePath.endsWith('.js')) {
      assetSet.add(entry.filePath);
    }
    for (const preload of entry.preloads ?? []) {
      if (typeof preload === 'string' && preload.endsWith('.js')) {
        assetSet.add(preload);
      }
    }
  }

  if (assetSet.size === 0) return null;

  const chunks = [];
  const missingAssets = [];
  let totalRawBytes = 0;
  let totalGzipBytes = 0;

  for (const assetRel of assetSet) {
    const full = path.join(clientDir, assetRel.replace(/^\//u, ''));
    if (!existsSync(full)) {
      missingAssets.push(assetRel);
      continue;
    }
    const buf = readFileSync(full);
    const gzipBytes = gzipSync(buf, { level: 9 }).length;
    totalRawBytes += buf.length;
    totalGzipBytes += gzipBytes;
    chunks.push({
      asset: assetRel,
      gzipKb: round1(gzipBytes / 1024),
      rawKb: round1(buf.length / 1024),
    });
  }

  if (missingAssets.length > 0) {
    missingAssets.sort((a, b) => a.localeCompare(b));
    return {
      manifestFile,
      missingAssets,
      preloadCount: null,
      preloadGzipKb: null,
      preloadRawKb: null,
      topChunks: [],
    };
  }

  if (chunks.length === 0) return null;

  chunks.sort((a, b) => b.gzipKb - a.gzipKb || a.asset.localeCompare(b.asset));

  return {
    manifestFile,
    missingAssets: [],
    preloadCount: chunks.length,
    preloadGzipKb: round1(totalGzipBytes / 1024),
    preloadRawKb: round1(totalRawBytes / 1024),
    topChunks: chunks.slice(0, 20),
  };
}

/**
 * Bundle a minimal consumer snippet with Bun (minified browser target, React
 * external) and return exact raw & gzip KB.
 */
export function measureConsumerEntry({
  entryCode,
  name,
  repoRoot = REPO_ROOT,
}) {
  const workDir = mkdtempSync(path.join(tmpdir(), `plate-bundle-${name}-`));
  try {
    const entryPath = path.join(workDir, `${name}.mjs`);
    const outPath = path.join(workDir, `${name}.out.js`);
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(entryPath, entryCode);
    writeFileSync(
      tsconfigPath,
      JSON.stringify({ compilerOptions: { moduleResolution: 'bundler' } })
    );
    execFileSync(
      'bun',
      [
        'build',
        entryPath,
        '--minify',
        '--target=browser',
        '--external=react',
        '--external=react-dom',
        '--external=react/jsx-runtime',
        '--external=react/jsx-dev-runtime',
        `--tsconfig-override=${tsconfigPath}`,
        `--outfile=${outPath}`,
      ],
      { cwd: repoRoot, stdio: 'pipe' }
    );
    const buf = readFileSync(outPath);
    const gzipBytes = gzipSync(buf, { level: 9 }).length;
    return {
      gzipBytes,
      gzipKb: round1(gzipBytes / 1024),
      rawBytes: buf.length,
      rawKb: round1(buf.length / 1024),
    };
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

export async function collectConsumerBundleMetrics(root = REPO_ROOT) {
  const resolvedRoot = path.resolve(root);
  const pliteIndex = path.join(resolvedRoot, 'packages/plitejs/dist/index.js');
  const pliteReactIndex = path.join(
    resolvedRoot,
    'packages/plitejs/dist/react/index.js'
  );
  const plateReactIndex = path.join(
    resolvedRoot,
    'packages/platejs/dist/react/index.js'
  );

  const pliteCore = existsSync(pliteIndex)
    ? measureConsumerEntry({
        entryCode: `import { createEditor } from ${JSON.stringify(pliteIndex)};\nconsole.log(createEditor);\n`,
        name: 'plite-core',
        repoRoot: resolvedRoot,
      })
    : null;

  const pliteReact = existsSync(pliteReactIndex)
    ? measureConsumerEntry({
        entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(pliteReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
        name: 'plite-react',
        repoRoot: resolvedRoot,
      })
    : null;

  const plateReact = existsSync(plateReactIndex)
    ? measureConsumerEntry({
        entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(plateReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
        name: 'plate-react',
        repoRoot: resolvedRoot,
      })
    : null;

  const spaceDoc = await parseSpaceDocumentPreloads(
    path.join(resolvedRoot, 'private-apps/space')
  );

  return {
    commit: readHeadCommit(resolvedRoot),
    details: {
      plateReact,
      pliteCore,
      pliteReact,
      spaceDoc,
    },
    measuredAt: new Date().toISOString(),
    metrics: {
      commit: readHeadCommit(resolvedRoot),
      measuredAt: new Date().toISOString(),
      plateReactGzipKb: plateReact?.gzipKb ?? null,
      pliteCoreGzipKb: pliteCore?.gzipKb ?? null,
      pliteReactGzipKb: pliteReact?.gzipKb ?? null,
      spaceDocPreloadCount: spaceDoc?.preloadCount ?? null,
      spaceDocPreloadGzipKb: spaceDoc?.preloadGzipKb ?? null,
    },
  };
}

const KB_BUDGET_KEYS = [
  'pliteCoreGzipKb',
  'pliteReactGzipKb',
  'plateReactGzipKb',
  'spaceDocPreloadGzipKb',
];

const DEFAULT_TOLERANCE_KB = 10;
const DEFAULT_SPACE_TOLERANCE_KB = 25;
const DEFAULT_PRELOAD_COUNT_TOLERANCE = 10;

/**
 * Evaluate shrink-only budget against a recorded baseline.
 * Fails when any measured metric exceeds baseline + tolerance, preload count
 * jumps beyond toleranceCount, or a baselined metric is missing.
 */
export function evaluateShrinkOnlyBudget(
  current,
  baseline,
  {
    spaceToleranceKb = DEFAULT_SPACE_TOLERANCE_KB,
    toleranceCount = DEFAULT_PRELOAD_COUNT_TOLERANCE,
    toleranceKb = DEFAULT_TOLERANCE_KB,
  } = {}
) {
  const regressions = [];
  const improvements = [];
  const missing = [];
  const skipped = [];

  for (const key of KB_BUDGET_KEYS) {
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
    const tol =
      key === 'spaceDocPreloadGzipKb' ? spaceToleranceKb : toleranceKb;
    const delta = round1(cur - base);
    if (cur > base + tol) {
      regressions.push({ baseline: base, current: cur, delta, key });
    } else if (cur < base - tol) {
      improvements.push({ baseline: base, current: cur, delta, key });
    }
  }

  const curCount = current?.spaceDocPreloadCount;
  const baseCount = baseline?.spaceDocPreloadCount;
  if (typeof baseCount !== 'number') {
    skipped.push('spaceDocPreloadCount');
  } else if (typeof curCount !== 'number') {
    missing.push({ baseline: baseCount, key: 'spaceDocPreloadCount' });
  } else {
    const delta = curCount - baseCount;
    if (curCount > baseCount + toleranceCount) {
      regressions.push({
        baseline: baseCount,
        current: curCount,
        delta,
        key: 'spaceDocPreloadCount',
      });
    } else if (curCount < baseCount - toleranceCount) {
      improvements.push({
        baseline: baseCount,
        current: curCount,
        delta,
        key: 'spaceDocPreloadCount',
      });
    }
  }

  return {
    improvements,
    missing,
    ok: regressions.length === 0 && missing.length === 0,
    regressions,
    skipped,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const shouldWrite = args.includes('--write');
  const shouldCheck = args.includes('--check');
  const asJson = args.includes('--json');
  const tolIdx = args.indexOf('--tolerance-kb');
  const hasExplicitTolerance = tolIdx !== -1 && args[tolIdx + 1] !== undefined;
  const toleranceKb = hasExplicitTolerance
    ? Number(args[tolIdx + 1])
    : DEFAULT_TOLERANCE_KB;
  const spaceToleranceKb = hasExplicitTolerance
    ? toleranceKb
    : DEFAULT_SPACE_TOLERANCE_KB;

  const result = await collectConsumerBundleMetrics(REPO_ROOT);
  const metricsPath = path.join(REPO_ROOT, METRICS_REL_PATH);

  if (shouldWrite) {
    const existing = existsSync(metricsPath)
      ? JSON.parse(readFileSync(metricsPath, 'utf-8'))
      : {};
    const merged = {
      commit: result.metrics.commit,
      measuredAt: result.metrics.measuredAt,
      plateReactGzipKb:
        result.metrics.plateReactGzipKb ?? existing.plateReactGzipKb ?? null,
      pliteCoreGzipKb:
        result.metrics.pliteCoreGzipKb ?? existing.pliteCoreGzipKb ?? null,
      pliteReactGzipKb:
        result.metrics.pliteReactGzipKb ?? existing.pliteReactGzipKb ?? null,
      spaceDocPreloadCount:
        result.metrics.spaceDocPreloadCount ??
        existing.spaceDocPreloadCount ??
        null,
      spaceDocPreloadGzipKb:
        result.metrics.spaceDocPreloadGzipKb ??
        existing.spaceDocPreloadGzipKb ??
        null,
    };
    mkdirSync(path.dirname(metricsPath), { recursive: true });
    writeFileSync(metricsPath, `${JSON.stringify(merged, null, 2)}\n`);
  }

  let budget = null;
  if (shouldCheck) {
    if (!existsSync(metricsPath)) {
      console.error(
        `Missing baseline ${METRICS_REL_PATH}. Run with --write first.`
      );
      process.exit(1);
    }
    const baseline = JSON.parse(readFileSync(metricsPath, 'utf-8'));
    budget = evaluateShrinkOnlyBudget(result.metrics, baseline, {
      spaceToleranceKb,
      toleranceKb,
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ ...result, budget }, null, 2));
  } else {
    const m = result.metrics;
    console.log('Consumer bundle & Space document preload metrics:');
    console.log(`  plitejs core gzip:        ${m.pliteCoreGzipKb ?? 'n/a'} KB`);
    console.log(
      `  plitejs/react gzip:       ${m.pliteReactGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  platejs/react gzip:       ${m.plateReactGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  Space doc preloads gzip:  ${m.spaceDocPreloadGzipKb ?? 'n/a'} KB (${m.spaceDocPreloadCount ?? 'n/a'} chunks)`
    );
    if (shouldWrite) {
      console.log(`Wrote ${METRICS_REL_PATH}`);
    }
    if (budget) {
      if (budget.ok) {
        console.log('Shrink-only budget: PASS');
      } else {
        console.error('Shrink-only budget: FAIL');
        for (const r of budget.regressions) {
          console.error(
            `  REGRESSION ${r.key}: ${r.current} > baseline ${r.baseline} (+${r.delta})`
          );
        }
        for (const item of budget.missing ?? []) {
          console.error(
            `  MISSING ${item.key}: baseline ${item.baseline} (build packages/plitejs, packages/platejs, and private-apps/space first)`
          );
        }
        const missingAssets = result.details.spaceDoc?.missingAssets ?? [];
        if (missingAssets.length > 0) {
          console.error(
            `  INCOMPLETE SPACE BUILD: manifest references ${missingAssets.length} missing client asset(s): ${missingAssets.slice(0, 5).join(', ')}`
          );
        }
      }
    }
  }

  if (budget && !budget.ok) {
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}

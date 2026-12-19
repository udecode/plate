#!/usr/bin/env node
// Deterministic consumer gzip & Space/Paper/Agent initial route preload budget measurement + shrink-only gate.
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import {
  buildSourceTsconfig,
  detectDirtyPackageSources,
  detectStaleDist,
  findClientChunkCycles,
  findClientChunkTopLevelAwaits,
  parseNextRouteInitialJs,
  parseSpaceDocumentPreloads,
  parseTanstackDocumentPreloads,
  readHeadCommit,
  REPO_ROOT,
  round1,
  sha256Short,
} from './consumer-bundle-parsers.mjs';
import { templateWebAbs, templateWebRel } from './template-layout.mjs';

const execFileAsync = promisify(execFile);

export {
  detectDirtyPackageSources,
  detectStaleDist,
  findClientChunkCycles,
  findClientChunkTopLevelAwaits,
  parseNextRouteInitialJs,
  parseSpaceDocumentPreloads,
  parseTanstackDocumentPreloads,
};

const METRICS_REL_PATH = 'tooling/scripts/ceo/consumer-bundle-metrics.json';

const FORBIDDEN_NON_LENS_MODULES = [
  'lens-bootstrap',
  'lens-runtime',
  'lens-write-adapter',
  'lens-change-lift',
  'lens-change-project',
  'lens-text-mask',
  'lens-elements',
];

const FORBIDDEN_BROWSER_HTML_MODULES = ['htmlAstBackend', 'parse5', 'entities'];
const CRITICAL_VENDOR_CHUNK_RE = /^(?:ui-sdk|ui-vendor|tanstack-vendor)\b/u;

function parseMeasureConsumerOutput({ forbiddenModules, metaPath, outPath }) {
  const buf = readFileSync(outPath);
  const gzipBytes = gzipSync(buf, { level: 9 }).length;
  const meta = existsSync(metaPath)
    ? JSON.parse(readFileSync(metaPath, 'utf-8'))
    : null;
  const inputFiles = Object.keys(meta?.inputs ?? {});
  const forbiddenImports =
    forbiddenModules.length > 0
      ? inputFiles
          .filter((input) => {
            const normalized = input.replaceAll('\\', '/');
            const base = path.basename(normalized);
            return forbiddenModules.some(
              (stem) =>
                base === stem ||
                base.startsWith(`${stem}.`) ||
                base.startsWith(`${stem}-`) ||
                normalized.includes(`/node_modules/${stem}/`)
            );
          })
          .sort((a, b) => a.localeCompare(b))
      : [];
  return {
    forbiddenImports,
    gzipBytes,
    gzipKb: round1(gzipBytes / 1024),
    inputCount: inputFiles.length,
    rawBytes: buf.length,
    rawKb: round1(buf.length / 1024),
    sha256: sha256Short(buf),
  };
}

function buildBunConsumerArgs({ entryPath, metaPath, outPath, tsconfigPath }) {
  return [
    'build',
    entryPath,
    '--minify',
    '--target=browser',
    '--external=react',
    '--external=react-dom',
    '--external=react/jsx-runtime',
    '--external=react/jsx-dev-runtime',
    `--metafile=${metaPath}`,
    `--tsconfig-override=${tsconfigPath}`,
    `--outfile=${outPath}`,
  ];
}

/**
 * Bundle a minimal consumer snippet with Bun (minified browser target, React
 * external) and return exact raw & gzip KB, output hash, and any forbidden
 * bundled modules detected via the Bun metafile.
 */
export function measureConsumerEntry({
  entryCode,
  forbiddenModules = [],
  name,
  repoRoot = REPO_ROOT,
  tsconfig = { compilerOptions: { moduleResolution: 'bundler' } },
}) {
  const workDir = mkdtempSync(path.join(tmpdir(), `plate-bundle-${name}-`));
  try {
    const entryPath = path.join(workDir, `${name}.mjs`);
    const outPath = path.join(workDir, `${name}.out.js`);
    const metaPath = path.join(workDir, `${name}.meta.json`);
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(entryPath, entryCode);
    writeFileSync(tsconfigPath, JSON.stringify(tsconfig));
    execFileSync(
      'bun',
      buildBunConsumerArgs({ entryPath, metaPath, outPath, tsconfigPath }),
      { cwd: repoRoot, stdio: 'pipe' }
    );
    return parseMeasureConsumerOutput({ forbiddenModules, metaPath, outPath });
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

async function measureConsumerEntryAsync({
  entryCode,
  forbiddenModules = [],
  name,
  repoRoot = REPO_ROOT,
  tsconfig = { compilerOptions: { moduleResolution: 'bundler' } },
}) {
  const workDir = mkdtempSync(path.join(tmpdir(), `plate-bundle-${name}-`));
  try {
    const entryPath = path.join(workDir, `${name}.mjs`);
    const outPath = path.join(workDir, `${name}.out.js`);
    const metaPath = path.join(workDir, `${name}.meta.json`);
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(entryPath, entryCode);
    writeFileSync(tsconfigPath, JSON.stringify(tsconfig));
    await execFileAsync(
      'bun',
      buildBunConsumerArgs({ entryPath, metaPath, outPath, tsconfigPath }),
      { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 }
    );
    return parseMeasureConsumerOutput({ forbiddenModules, metaPath, outPath });
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

export async function collectConsumerBundleMetrics(
  root = REPO_ROOT,
  { fromSource = false, includeCommit = true, packagesOnly = false } = {}
) {
  const resolvedRoot = path.resolve(root);
  const mode = fromSource ? 'source' : 'dist';
  const tsconfig = fromSource
    ? buildSourceTsconfig(resolvedRoot)
    : { compilerOptions: { moduleResolution: 'bundler' } };

  const resolveEntry = (...candidates) =>
    candidates
      .map((rel) => path.join(resolvedRoot, rel))
      .find((candidate) => existsSync(candidate)) ??
    path.join(resolvedRoot, candidates[0]);
  const pliteIndex = fromSource
    ? resolveEntry(
        'packages/plitejs/src/index.ts',
        'packages/platejs/src/core/index.ts'
      )
    : resolveEntry(
        'packages/plitejs/dist/index.js',
        'packages/platejs/dist/core/index.js'
      );
  const pliteReactIndex = fromSource
    ? resolveEntry(
        'packages/plitejs/src/react/index.ts',
        'packages/platejs/src/subpaths/react/index.ts'
      )
    : resolveEntry(
        'packages/plitejs/dist/react/index.js',
        'packages/platejs/dist/react/index.js'
      );
  const pliteOutlineIndex = fromSource
    ? resolveEntry(
        'packages/plitejs/src/outline/index.ts',
        'packages/platejs/src/outline/index.ts'
      )
    : resolveEntry(
        'packages/plitejs/dist/outline/index.js',
        'packages/platejs/dist/outline/index.js'
      );
  const plateStaticIndex = fromSource
    ? resolveEntry(
        'packages/platejs/src/vnext/static/index.ts',
        'packages/platejs/src/static/index.ts'
      )
    : path.join(resolvedRoot, 'packages/platejs/dist/static/index.js');
  const plateReactIndex = fromSource
    ? resolveEntry(
        'packages/platejs/src/vnext/subpaths/react/index.ts',
        'packages/platejs/src/subpaths/react/index.ts',
        'packages/platejs/src/react/index.tsx'
      )
    : path.join(resolvedRoot, 'packages/platejs/dist/react/index.js');

  const staleArtifacts = fromSource
    ? []
    : detectStaleDist(resolvedRoot, { packagesOnly });

  const [
    pliteCore,
    pliteReact,
    plateReact,
    pliteOutlineFold,
    plateStatic,
    spaceDoc,
    paperDoc,
  ] = await Promise.all([
    existsSync(pliteIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { createEditor } from ${JSON.stringify(pliteIndex)};\nconsole.log(createEditor);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-core',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    existsSync(pliteReactIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(pliteReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-react',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    existsSync(plateReactIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(plateReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
          forbiddenModules: [
            ...FORBIDDEN_NON_LENS_MODULES,
            ...FORBIDDEN_BROWSER_HTML_MODULES,
          ],
          name: 'plate-react',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    existsSync(pliteOutlineIndex)
      ? measureConsumerEntryAsync({
          entryCode: pliteOutlineIndex.includes('/packages/plitejs/')
            ? `import { createFoldController } from ${JSON.stringify(pliteOutlineIndex)};\nconsole.log(createFoldController);\n`
            : `import { extractOutline } from ${JSON.stringify(pliteOutlineIndex)};\nconsole.log(extractOutline);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-outline-fold',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    existsSync(plateStaticIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { EditorStatic } from ${JSON.stringify(plateStaticIndex)};\nconsole.log(EditorStatic);\n`,
          forbiddenModules: [
            ...FORBIDDEN_NON_LENS_MODULES,
            ...FORBIDDEN_BROWSER_HTML_MODULES,
          ],
          name: 'plate-static',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    packagesOnly
      ? null
      : parseTanstackDocumentPreloads(templateWebAbs(resolvedRoot, 'space')),
    packagesOnly
      ? null
      : parseTanstackDocumentPreloads(templateWebAbs(resolvedRoot, 'paper')),
  ]);

  const agentWorkspace = packagesOnly
    ? null
    : parseNextRouteInitialJs(templateWebAbs(resolvedRoot, 'agent'));

  const vendorChunkCycles = packagesOnly
    ? []
    : ['space', 'paper'].flatMap((appName) => {
        const appRel = templateWebRel(resolvedRoot, appName);
        return findClientChunkCycles(
          path.join(resolvedRoot, appRel, 'dist/client/assets'),
          { filter: (chunk) => CRITICAL_VENDOR_CHUNK_RE.test(chunk) }
        ).map((cycle) => ({ app: `private-apps/${appName}`, cycle }));
      });

  const clientChunkTopLevelAwaits = packagesOnly
    ? []
    : ['space', 'paper'].flatMap((appName) => {
        const appRel = templateWebRel(resolvedRoot, appName);
        return findClientChunkTopLevelAwaits(
          path.join(resolvedRoot, appRel, 'dist/client/assets')
        ).map((hit) => ({ app: `private-apps/${appName}`, ...hit }));
      });

  const forbiddenImports = [
    { data: pliteCore, entry: 'pliteCore' },
    { data: pliteReact, entry: 'pliteReact' },
    { data: plateReact, entry: 'plateReact' },
    { data: plateStatic, entry: 'plateStatic' },
    { data: pliteOutlineFold, entry: 'pliteOutlineFold' },
  ]
    .filter(({ data }) => (data?.forbiddenImports?.length ?? 0) > 0)
    .map(({ data, entry }) => ({
      entry,
      modules: data?.forbiddenImports ?? [],
    }));

  const headCommit = includeCommit ? readHeadCommit(resolvedRoot) : null;
  const measuredAt = new Date().toISOString();
  const distFingerprint = sha256Short(
    JSON.stringify({
      agentWorkspace: agentWorkspace?.fingerprint ?? null,
      mode,
      paperDoc: paperDoc?.fingerprint ?? null,
      plateReact: plateReact?.sha256 ?? null,
      pliteCore: pliteCore?.sha256 ?? null,
      pliteReact: pliteReact?.sha256 ?? null,
      spaceDoc: spaceDoc?.fingerprint ?? null,
    })
  );

  return {
    commit: headCommit,
    details: {
      agentWorkspace,
      forbiddenImports,
      mode,
      paperDoc,
      plateReact,
      plateStatic,
      pliteCore,
      pliteOutlineFold,
      pliteReact,
      provenance: {
        agentWorkspaceFingerprint: agentWorkspace?.fingerprint ?? null,
        distFingerprint,
        headCommit,
        mode,
        paperDocFingerprint: paperDoc?.fingerprint ?? null,
        plateReactSha256: plateReact?.sha256 ?? null,
        pliteCoreSha256: pliteCore?.sha256 ?? null,
        pliteReactSha256: pliteReact?.sha256 ?? null,
        spaceDocFingerprint: spaceDoc?.fingerprint ?? null,
      },
      clientChunkTopLevelAwaits,
      spaceDoc,
      staleArtifacts,
      vendorChunkCycles,
    },
    distFingerprint,
    measuredAt,
    metrics: {
      agentWorkspacePreloadCount: agentWorkspace?.preloadCount ?? null,
      agentWorkspacePreloadGzipKb: agentWorkspace?.preloadGzipKb ?? null,
      commit: headCommit,
      distFingerprint,
      measuredAt,
      paperDocPreloadCount: paperDoc?.preloadCount ?? null,
      paperDocPreloadGzipKb: paperDoc?.preloadGzipKb ?? null,
      plateReactGzipKb: plateReact?.gzipKb ?? null,
      plateStaticGzipKb: plateStatic?.gzipKb ?? null,
      pliteCoreGzipKb: pliteCore?.gzipKb ?? null,
      pliteOutlineFoldGzipKb: pliteOutlineFold?.gzipKb ?? null,
      pliteReactGzipKb: pliteReact?.gzipKb ?? null,
      spaceDocPreloadCount: spaceDoc?.preloadCount ?? null,
      spaceDocPreloadGzipKb: spaceDoc?.preloadGzipKb ?? null,
    },
  };
}

const PACKAGE_KB_BUDGET_KEYS = [
  'pliteCoreGzipKb',
  'pliteReactGzipKb',
  'plateReactGzipKb',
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

const DEFAULT_TOLERANCE_KB = 10;
const DEFAULT_SPACE_TOLERANCE_KB = 25;
const DEFAULT_PRELOAD_COUNT_TOLERANCE = 10;

/**
 * Evaluate shrink-only budget against a recorded baseline.
 * Fails when any measured metric exceeds baseline + tolerance, preload count
 * jumps beyond toleranceCount, a baselined metric is missing, measured dist
 * artifacts are older than source, or a non-lens bundle pulls forbidden lens
 * runtime modules.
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
      improvements.push({ baseline: base, current: cur, delta, key });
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
          improvements.push({
            baseline: baseCount,
            current: curCount,
            delta,
            key,
          });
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
      missing.length === 0 &&
      staleArtifacts.length === 0 &&
      forbiddenImports.length === 0 &&
      vendorChunkCycles.length === 0 &&
      clientChunkTopLevelAwaits.length === 0,
    regressions,
    skipped,
    staleArtifacts,
    vendorChunkCycles,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const shouldWrite = args.includes('--write');
  const allowDirty = args.includes('--allow-dirty');
  const shouldCheck = args.includes('--check');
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

  if (shouldWrite && fromSource) {
    console.error(
      'Refusing --write with --from-source: build dist artifacts and run without --from-source to refresh the baseline.'
    );
    process.exit(1);
  }

  if (shouldWrite && !allowDirty) {
    const dirtySources = detectDirtyPackageSources(REPO_ROOT);
    if (dirtySources.length > 0) {
      console.error(
        `Refusing --write with uncommitted package sources (commit package edits first so consumer-bundle-metrics.json stamps the real commit, or pass --allow-dirty): ${dirtySources.slice(0, 5).join(', ')}`
      );
      process.exit(1);
    }
  }

  const result = await collectConsumerBundleMetrics(REPO_ROOT, {
    fromSource,
    includeCommit: shouldWrite || asJson,
    packagesOnly,
  });
  const metricsPath = path.join(REPO_ROOT, METRICS_REL_PATH);

  if (shouldWrite) {
    if (result.details.staleArtifacts.length > 0) {
      console.error(
        `Refusing --write: stale dist detected (rebuild packages/plitejs, packages/platejs, and private-apps/{space,paper,agent} first):`
      );
      for (const item of result.details.staleArtifacts) {
        console.error(
          `  STALE ${item.artifact}: ${item.newestSource} is newer than dist`
        );
      }
      process.exit(1);
    }
    if (result.details.forbiddenImports.length > 0) {
      console.error(
        'Refusing --write: browser consumer bundle pulls forbidden modules:'
      );
      for (const item of result.details.forbiddenImports) {
        console.error(`  LEAK ${item.entry}: ${item.modules.join(', ')}`);
      }
      process.exit(1);
    }
    const existing = existsSync(metricsPath)
      ? JSON.parse(readFileSync(metricsPath, 'utf-8'))
      : {};
    const merged = {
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
    const m = result.metrics;
    console.log(
      `Consumer bundle & app route preload metrics (${result.details.mode}, fingerprint ${m.distFingerprint}):`
    );
    console.log(`  plitejs core gzip:        ${m.pliteCoreGzipKb ?? 'n/a'} KB`);
    console.log(
      `  plitejs/outline fold gz:  ${m.pliteOutlineFoldGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  plitejs/react gzip:       ${m.pliteReactGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  platejs/react gzip:       ${m.plateReactGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  platejs/static gzip:      ${m.plateStaticGzipKb ?? 'n/a'} KB`
    );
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
      console.log(`Wrote ${METRICS_REL_PATH}`);
    }
    if (budget) {
      if (budget.ok) {
        console.log('Shrink-only budget: PASS');
      } else {
        console.error('Shrink-only budget: FAIL');
        for (const item of budget.staleArtifacts ?? []) {
          console.error(
            `  STALE ${item.artifact}: ${item.newestSource} is newer than dist (rebuild before measuring)`
          );
        }
        for (const item of budget.forbiddenImports ?? []) {
          console.error(
            `  FORBIDDEN MODULE LEAK ${item.entry}: ${item.modules.join(', ')}`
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
        for (const item of budget.missing ?? []) {
          console.error(
            `  MISSING ${item.key}: baseline ${item.baseline} (build packages/plitejs, packages/platejs, and private-apps/{space,paper,agent} first)`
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

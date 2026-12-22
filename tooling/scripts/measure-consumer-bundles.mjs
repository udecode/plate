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
  plateConsumerDistEntries,
  plateConsumerSourceEntries,
  readHeadCommit,
  REPO_ROOT,
  round1,
  scanClientChunks,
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
  scanClientChunks,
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

export function startPackageConsumerBundles(
  root = REPO_ROOT,
  { fromSource = false } = {}
) {
  const resolvedRoot = path.resolve(root);
  const tsconfig = fromSource
    ? buildSourceTsconfig(resolvedRoot)
    : { compilerOptions: { moduleResolution: 'bundler' } };

  const {
    core: pliteIndex,
    outline: pliteOutlineIndex,
    react: plateReactIndex,
    static: plateStaticIndex,
  } = fromSource
    ? plateConsumerSourceEntries(resolvedRoot)
    : plateConsumerDistEntries(resolvedRoot);

  const promise = Promise.all([
    pliteIndex && existsSync(pliteIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { createEditor } from ${JSON.stringify(pliteIndex)};\nconsole.log(createEditor);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-core',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    plateReactIndex && existsSync(plateReactIndex)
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
    pliteOutlineIndex && existsSync(pliteOutlineIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { extractOutline } from ${JSON.stringify(pliteOutlineIndex)};\nconsole.log(extractOutline);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-outline-fold',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    plateStaticIndex && existsSync(plateStaticIndex)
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
  ]);
  promise.catch(() => {});
  return promise;
}

export async function measureAppBundleArtifacts(root, appName) {
  const resolvedRoot = path.resolve(root ?? REPO_ROOT);
  if (appName === 'agent') {
    return {
      agentWorkspace: parseNextRouteInitialJs(
        templateWebAbs(resolvedRoot, 'agent')
      ),
    };
  }
  const appRel = templateWebRel(resolvedRoot, appName);
  const { cycles, topLevelAwaits } = scanClientChunks(
    path.join(resolvedRoot, appRel, 'dist/client/assets'),
    { cycleFilter: (chunk) => CRITICAL_VENDOR_CHUNK_RE.test(chunk) }
  );
  const doc = await parseTanstackDocumentPreloads(
    templateWebAbs(resolvedRoot, appName)
  );
  return {
    clientChunkTopLevelAwaits: topLevelAwaits.map((hit) => ({
      app: `private-apps/${appName}`,
      ...hit,
    })),
    doc,
    vendorChunkCycles: cycles.map((cycle) => ({
      app: `private-apps/${appName}`,
      cycle,
    })),
  };
}

export async function collectConsumerBundleMetrics(
  root = REPO_ROOT,
  {
    fromSource = false,
    includeCommit = true,
    packagesOnly = false,
    precomputedAppHashes = null,
    precomputedAppResults = null,
    precomputedPackageBundles = null,
  } = {}
) {
  const resolvedRoot = path.resolve(root);
  const mode = fromSource ? 'source' : 'dist';

  const staleArtifacts = fromSource
    ? []
    : detectStaleDist(resolvedRoot, { packagesOnly, precomputedAppHashes });

  // Launch the four bun build child processes first (or reuse ones already
  // started before app builds) so parent-process manifest parsing and chunk
  // scanning overlap with bundling.
  const bunBundlePromise =
    precomputedPackageBundles ??
    startPackageConsumerBundles(resolvedRoot, { fromSource });

  const agentWorkspace = packagesOnly
    ? null
    : precomputedAppResults?.agent
      ? precomputedAppResults.agent.agentWorkspace
      : parseNextRouteInitialJs(templateWebAbs(resolvedRoot, 'agent'));

  const vendorChunkCycles = [];
  const clientChunkTopLevelAwaits = [];
  if (!packagesOnly) {
    for (const appName of ['space', 'paper']) {
      if (precomputedAppResults?.[appName]) {
        vendorChunkCycles.push(
          ...precomputedAppResults[appName].vendorChunkCycles
        );
        clientChunkTopLevelAwaits.push(
          ...precomputedAppResults[appName].clientChunkTopLevelAwaits
        );
        continue;
      }
      const appRel = templateWebRel(resolvedRoot, appName);
      const { cycles, topLevelAwaits } = scanClientChunks(
        path.join(resolvedRoot, appRel, 'dist/client/assets'),
        { cycleFilter: (chunk) => CRITICAL_VENDOR_CHUNK_RE.test(chunk) }
      );
      for (const cycle of cycles) {
        vendorChunkCycles.push({ app: `private-apps/${appName}`, cycle });
      }
      for (const hit of topLevelAwaits) {
        clientChunkTopLevelAwaits.push({
          app: `private-apps/${appName}`,
          ...hit,
        });
      }
    }
  }

  const [
    [pliteCore, plateReact, pliteOutlineFold, plateStatic],
    spaceDoc,
    paperDoc,
  ] = await Promise.all([
    bunBundlePromise,
    packagesOnly
      ? null
      : precomputedAppResults?.space
        ? precomputedAppResults.space.doc
        : parseTanstackDocumentPreloads(templateWebAbs(resolvedRoot, 'space')),
    packagesOnly
      ? null
      : precomputedAppResults?.paper
        ? precomputedAppResults.paper.doc
        : parseTanstackDocumentPreloads(templateWebAbs(resolvedRoot, 'paper')),
  ]);

  const forbiddenImports = [
    { data: pliteCore, entry: 'pliteCore' },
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
      plateStatic: plateStatic?.sha256 ?? null,
      pliteCore: pliteCore?.sha256 ?? null,
      pliteOutlineFold: pliteOutlineFold?.sha256 ?? null,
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
      provenance: {
        agentWorkspaceFingerprint: agentWorkspace?.fingerprint ?? null,
        distFingerprint,
        headCommit,
        mode,
        paperDocFingerprint: paperDoc?.fingerprint ?? null,
        plateReactSha256: plateReact?.sha256 ?? null,
        plateStaticSha256: plateStatic?.sha256 ?? null,
        pliteCoreSha256: pliteCore?.sha256 ?? null,
        pliteOutlineFoldSha256: pliteOutlineFold?.sha256 ?? null,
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
      spaceDocPreloadCount: spaceDoc?.preloadCount ?? null,
      spaceDocPreloadGzipKb: spaceDoc?.preloadGzipKb ?? null,
    },
  };
}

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

const DEFAULT_TOLERANCE_KB = 10;
const DEFAULT_SPACE_TOLERANCE_KB = 25;
const DEFAULT_PRELOAD_COUNT_TOLERANCE = 10;
const DEFAULT_RATCHET_KB_RATIO = 0.2;
const DEFAULT_RATCHET_COUNT_RATIO = 0.25;
const DEFAULT_RATCHET_TOLERANCE_MULTIPLIER = 3;

/**
 * Evaluate shrink-only budget against a recorded baseline.
 * Fails when any measured metric exceeds baseline + tolerance, shrinks far
 * enough below baseline to leave unratcheted regression headroom, preload count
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

export async function runConsumerBundleCheck({
  allowDirty = false,
  asJson = false,
  fromSource = false,
  packagesOnly = false,
  precomputedAppHashes = null,
  precomputedAppResults = null,
  precomputedPackageBundles = null,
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
        console.error(`  LEAK ${item.entry}: ${item.modules.join(', ')}`);
      }
      return 1;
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
    const m = result.metrics;
    console.log(
      `Consumer bundle & app route preload metrics (${result.details.mode}, fingerprint ${m.distFingerprint}):`
    );
    console.log(`  platejs/core gzip:        ${m.pliteCoreGzipKb ?? 'n/a'} KB`);
    console.log(
      `  platejs/toc gzip:     ${m.pliteOutlineFoldGzipKb ?? 'n/a'} KB`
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
        for (const item of budget.unratchetedShrinks ?? []) {
          console.error(
            `  UNRATCHETED SHRINK ${item.key}: ${item.current} << baseline ${item.baseline} (${item.delta}); run 'node tooling/scripts/measure-consumer-bundles.mjs --write' to ratchet the baseline`
          );
        }
        for (const item of budget.missing ?? []) {
          console.error(
            `  MISSING ${item.key}: baseline ${item.baseline} (build packages/platejs and private-apps/{space,paper,agent} first)`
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

  return budget && !budget.ok ? 1 : 0;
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

  const exitCode = await runConsumerBundleCheck({
    allowDirty,
    asJson,
    fromSource,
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

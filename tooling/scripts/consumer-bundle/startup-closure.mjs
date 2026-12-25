// Fast pre-land startup route bundle closure check for Space, Paper, and Agent.
// Walks each app's static client startup route graph and runs Bun.build with
// multi-chunk splitting alongside a simulated lazy editor chunk so heavy
// platejs runtime imports or non-leaf core co-location fail before landing.
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import ts from '@typescript/typescript6';

import { buildSourceTsconfig, REPO_ROOT, round1 } from './entries.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_STARTUP_TOLERANCE_KB = 8;

const NON_JS_ASSET_RE =
  /\.(?:css|scss|sass|less|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|eot|mp4|webm|json)$/u;

const SERVER_SPEC_RE =
  /(?:^|\/)server\/|\.(?:server|functions)(?:\.[cm]?[jt]sx?)?$/u;

// Heavy platejs runtime modules that must never be pulled into initial shell
// startup chunks (matches Space/Paper/Agent lazy-editor code-splitting boundaries).
const FORBIDDEN_STARTUP_PLATE_MODULES = [
  'core/editor.ts',
  'core/commit-pipeline.ts',
  'react/plate.tsx',
  'subpaths/database/',
  'subpaths/ai/automations/',
  'subpaths/explainer/',
];

export const STARTUP_APPS = [
  {
    aliasRoot: 'private-apps/space/apps/web/src',
    entries: [
      'private-apps/space/apps/web/src/routes/__root.tsx',
      'private-apps/space/apps/web/src/routes/_main.tsx',
      'private-apps/space/apps/web/src/routes/_main/$documentId.tsx',
    ],
    forbiddenLocalPatterns: [
      {
        label: 'components/screens/document-client',
        re: /\/components\/screens\/document-client(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/document-workspace-shell',
        re: /\/components\/editor\/document-workspace-shell(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/plate-editor',
        re: /\/components\/editor\/plate-editor(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'lib/guest-store barrel',
        re: /\/lib\/guest-store\/index\.[cm]?[jt]sx?$/u,
      },
    ],
    metricKey: 'spaceStartupPlateGzipKb',
    name: 'space',
    skipServer: true,
  },
  {
    aliasRoot: 'private-apps/paper/src',
    entries: [
      'private-apps/paper/src/routes/__root.tsx',
      'private-apps/paper/src/routes/_main.tsx',
      'private-apps/paper/src/routes/_main/$documentId.tsx',
    ],
    forbiddenLocalPatterns: [
      {
        label: 'components/screens/document-client',
        re: /\/components\/screens\/document-client(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/plate-editor',
        re: /\/components\/editor\/plate-editor(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/editor/plate-provider-users',
        re: /\/components\/editor\/plate-provider-users(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'lib/guest-store barrel',
        re: /\/lib\/guest-store\/index\.[cm]?[jt]sx?$/u,
      },
    ],
    metricKey: 'paperStartupPlateGzipKb',
    name: 'paper',
    skipServer: true,
  },
  {
    aliasRoot: 'private-apps/agent/src',
    entries: ['private-apps/agent/src/components/agent-shell.tsx'],
    forbiddenLocalPatterns: [
      {
        label: 'app/share/share-viewer-client',
        re: /\/app\/share\/share-viewer-client(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'components/share/guest-link-viewer',
        re: /\/components\/share\/guest-link-viewer(?:\.[cm]?[jt]sx?)?$/u,
      },
      {
        label: 'registry/components/editor/agent-workspace-shell',
        re: /\/registry\/components\/editor\/agent-workspace-shell(?:\.[cm]?[jt]sx?)?$/u,
      },
    ],
    metricKey: 'agentStartupPlateGzipKb',
    name: 'agent',
    skipServer: false,
  },
];

const EXTERNAL_PACKAGES = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'zod',
  'lucide-react',
  'nanoid',
  'sonner',
  '@tanstack/*',
  'next',
  'next/*',
];

function parseStaticValueImports(filePath, sourceText) {
  const kind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  const imports = [];

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) {
        imports.push({ names: 'side-effect', spec });
        continue;
      }
      if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
      const names = [];
      if (clause.name) names.push('default');
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          imports.push({ names: '*', spec });
          continue;
        }
        for (const el of clause.namedBindings.elements) {
          if (el.isTypeOnly) continue;
          names.push((el.propertyName ?? el.name).text);
        }
      }
      if (names.length > 0) imports.push({ names, spec });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      if (stmt.isTypeOnly) continue;
      const spec = stmt.moduleSpecifier.text;
      if (!stmt.exportClause) {
        imports.push({ names: '*', spec });
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        imports.push({ names: '*', spec });
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const names = [];
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue;
          names.push((el.propertyName ?? el.name).text);
        }
        if (names.length > 0) imports.push({ names, spec });
      }
    }
  }
  return imports;
}

function resolveCandidateFile(base) {
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function resolveAppLocalFile(root, aliasRootAbs, fromFile, spec) {
  if (spec.includes('?') || NON_JS_ASSET_RE.test(spec)) return null;
  if (spec.startsWith('@/')) {
    const sub = spec.slice(2);
    const direct = resolveCandidateFile(path.resolve(aliasRootAbs, sub));
    if (direct) return direct;
    // Fall back to apps/www/src/registry when a materialized template registry
    // file has not been synced into a fresh worktree yet.
    if (sub.startsWith('registry/')) {
      return resolveCandidateFile(path.resolve(root, 'apps/www/src', sub));
    }
    return null;
  }
  if (spec.startsWith('.')) {
    return resolveCandidateFile(path.resolve(path.dirname(fromFile), spec));
  }
  return null;
}

/**
 * Walk the static value import graph of an app's client startup routes and
 * return all reachable platejs/* symbols, their first import chains, and any
 * forbidden lazy-only local modules reached statically.
 */
export function collectAppStartupImports(
  root,
  app,
  { readSource = (file) => readFileSync(file, 'utf-8') } = {}
) {
  const resolvedRoot = path.resolve(root);
  const aliasRootAbs = path.join(resolvedRoot, app.aliasRoot);
  const existingEntries = app.entries
    .map((rel) => ({ abs: path.join(resolvedRoot, rel), rel }))
    .filter(({ abs }) => existsSync(abs));

  if (existingEntries.length === 0) return null;

  const seen = new Set();
  const queue = existingEntries.map(({ abs, rel }) => ({
    chain: [rel],
    file: abs,
  }));
  const byPkg = new Map();
  const plateChains = new Map();
  const forbiddenLocalHits = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current.file)) continue;
    seen.add(current.file);

    const imports = parseStaticValueImports(
      current.file,
      readSource(current.file)
    );
    for (const imp of imports) {
      const { names, spec } = imp;
      if (spec === 'platejs' || spec.startsWith('platejs/')) {
        let symSet = byPkg.get(spec);
        if (!symSet) {
          symSet = new Set();
          byPkg.set(spec, symSet);
        }
        const syms = Array.isArray(names) ? names : ['*'];
        for (const sym of syms) {
          symSet.add(sym);
          const chainKey = `${spec}#${sym}`;
          if (!plateChains.has(chainKey)) {
            plateChains.set(chainKey, [...current.chain, spec]);
          }
        }
        continue;
      }

      if (app.skipServer && SERVER_SPEC_RE.test(spec)) continue;

      const nextFile = resolveAppLocalFile(
        resolvedRoot,
        aliasRootAbs,
        current.file,
        spec
      );
      if (!nextFile) continue;

      const nextRel = path
        .relative(resolvedRoot, nextFile)
        .replaceAll('\\', '/');
      if (app.skipServer && SERVER_SPEC_RE.test(nextRel)) continue;

      const nextChain = [...current.chain, nextRel];
      for (const rule of app.forbiddenLocalPatterns ?? []) {
        if (rule.re.test(`/${nextRel}`)) {
          forbiddenLocalHits.push({
            chain: nextChain,
            label: rule.label,
            target: nextRel,
          });
        }
      }

      if (!seen.has(nextFile)) {
        queue.push({ chain: nextChain, file: nextFile });
      }
    }
  }

  return {
    appName: app.name,
    byPkg,
    forbiddenLocalHits,
    localFileCount: seen.size,
    plateChains,
  };
}

function loadPlateSourceResolver(resolvedRoot) {
  const plateDir = path.join(resolvedRoot, 'packages/platejs');
  const plateSrc = path.join(plateDir, 'src');
  const subpathMapPath = path.join(plateDir, 'scripts/subpath-source-map.json');
  const subpathMap = existsSync(subpathMapPath)
    ? JSON.parse(readFileSync(subpathMapPath, 'utf-8'))
    : {};

  return (spec) => {
    const key = spec === 'platejs' ? '.' : `./${spec.slice('platejs/'.length)}`;
    const rel = subpathMap[key];
    if (typeof rel !== 'string') return null;
    const abs = path.join(plateSrc, rel);
    return existsSync(abs) ? abs : null;
  };
}

function buildStartupEntryCode(byPkg, resolvePlateSource) {
  const lines = [];
  const refs = [];
  let idx = 0;

  for (const [pkg, syms] of [...byPkg.entries()].sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const target = resolvePlateSource(pkg);
    if (!target) continue;
    if (syms.has('*')) {
      const id = `ns_${idx}`;
      idx += 1;
      lines.push(`import * as ${id} from ${JSON.stringify(target)};`);
      refs.push(id);
      continue;
    }
    const specifiers = [...syms]
      .sort((a, b) => a.localeCompare(b))
      .map((sym) => {
        const alias = `s_${idx}`;
        idx += 1;
        refs.push(alias);
        return sym === 'default' ? `default as ${alias}` : `${sym} as ${alias}`;
      });
    lines.push(
      `import { ${specifiers.join(', ')} } from ${JSON.stringify(target)};`
    );
  }

  lines.push(
    refs.length > 0 ? `console.log(${refs.join(', ')});` : 'export {};'
  );
  return lines.join('\n');
}

function buildLazyEditorEntryCode(resolvePlateSource) {
  const lines = [];
  const refs = [];
  const entries = [
    {
      pkg: 'platejs',
      syms: [
        'createEditor',
        'HistoryPlugin',
        'historyRecord',
        'historyRegister',
      ],
    },
    { pkg: 'platejs/react', syms: ['Plate', 'PlateView'] },
    { pkg: 'platejs/sync', syms: ['SyncPlugin'] },
    { pkg: 'platejs/workspace', syms: ['createWorkspaceTransclusionHost'] },
  ];
  for (const { pkg, syms } of entries) {
    const target = resolvePlateSource(pkg);
    if (!target) continue;
    lines.push(`import { ${syms.join(', ')} } from ${JSON.stringify(target)};`);
    refs.push(...syms);
  }
  lines.push(`console.log(${refs.join(', ')});`);
  return lines.join('\n');
}

const BATCH_SPLIT_BUN_RUNNER = `import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const jobs = JSON.parse(readFileSync(process.argv[2], 'utf-8'));
const tsconfig = process.argv[3];
const outPath = process.argv[4];
const external = ${JSON.stringify(EXTERNAL_PACKAGES)};

const results = await Promise.all(
  jobs.map(async (job) => {
    const res = await Bun.build({
      entrypoints: [job.startupPath, job.lazyPath],
      external,
      format: 'esm',
      metafile: true,
      minify: true,
      splitting: true,
      target: 'browser',
      tsconfig,
    });
    if (!res.success) {
      const msg = res.logs.map((log) => log.message).join('\\n') || 'Bun.build failed';
      throw new Error(job.name + ' startup bundle failed: ' + msg);
    }
    const outputsByBase = new Map();
    for (const out of res.outputs) {
      outputsByBase.set(path.basename(out.path), Buffer.from(await out.arrayBuffer()));
    }
    const metaOutputs = res.metafile?.outputs ?? {};
    const startupOutKey = Object.keys(metaOutputs).find((key) =>
      metaOutputs[key]?.entryPoint?.endsWith('startup.mjs')
    );
    if (!startupOutKey) {
      throw new Error(job.name + ': missing startup.mjs output in Bun metafile');
    }
    const visited = new Set();
    const queue = [startupOutKey];
    let totalGzipBytes = 0;
    let totalRawBytes = 0;
    const plateInputs = {};
    while (queue.length > 0) {
      const key = queue.shift();
      if (!key || visited.has(key)) continue;
      visited.add(key);
      const buf = outputsByBase.get(path.basename(key));
      if (buf) {
        totalGzipBytes += gzipSync(buf, { level: 9 }).length;
        totalRawBytes += buf.length;
      }
      const metaOut = metaOutputs[key];
      for (const [inputPath, info] of Object.entries(metaOut?.inputs ?? {})) {
        const normalized = inputPath.replaceAll('\\\\', '/');
        const idx = normalized.indexOf('packages/platejs/src/');
        const rel =
          idx !== -1
            ? normalized.slice(idx + 'packages/platejs/src/'.length)
            : path.relative(job.plateSrcDir, inputPath).replaceAll('\\\\', '/');
        if (!rel.startsWith('..') && !rel.startsWith('/')) {
          plateInputs[rel] = (plateInputs[rel] ?? 0) + (info?.bytesInOutput ?? 0);
        }
      }
      for (const imp of metaOut?.imports ?? []) {
        if (imp.kind === 'import-statement' && !imp.external) {
          queue.push(imp.path);
        }
      }
    }
    return {
      chunkCount: visited.size,
      gzipBytes: totalGzipBytes,
      name: job.name,
      plateInputs,
      rawBytes: totalRawBytes,
    };
  })
);
writeFileSync(outPath, JSON.stringify(results));
`;

function summarizeBundleResult({
  chunkCount,
  gzipBytes,
  plateInputs,
  rawBytes,
}) {
  const plateModules = Object.entries(plateInputs)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([file, bytesInOutput]) => ({ bytesInOutput, file }));

  const forbiddenPlateModules = plateModules
    .map((entry) => entry.file)
    .filter((file) =>
      FORBIDDEN_STARTUP_PLATE_MODULES.some((pattern) =>
        pattern.endsWith('/') ? file.startsWith(pattern) : file === pattern
      )
    )
    .sort((a, b) => a.localeCompare(b));

  return {
    chunkCount,
    forbiddenPlateModules,
    gzipBytes,
    gzipKb: round1(gzipBytes / 1024),
    plateModuleCount: plateModules.length,
    rawKb: round1(rawBytes / 1024),
    topPlateModules: plateModules.slice(0, 10),
  };
}

/**
 * Measure multi-chunk startup platejs closure metrics for Space, Paper, and Agent.
 */
export async function measureStartupClosures(
  root = REPO_ROOT,
  { apps = STARTUP_APPS, readSource } = {}
) {
  const resolvedRoot = path.resolve(root);
  const plateSrcDir = path.join(resolvedRoot, 'packages/platejs/src');
  const resolvePlateSource = loadPlateSourceResolver(resolvedRoot);
  const workDir = mkdtempSync(path.join(tmpdir(), 'plate-startup-closure-'));

  try {
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(
      tsconfigPath,
      JSON.stringify(buildSourceTsconfig(resolvedRoot))
    );

    const traced = apps
      .map((app) => ({
        app,
        trace: collectAppStartupImports(resolvedRoot, app, { readSource }),
      }))
      .filter((item) => item.trace !== null);

    if (traced.length === 0) {
      return { apps: [], metrics: {} };
    }

    const lazyCode = buildLazyEditorEntryCode(resolvePlateSource);
    const jobs = traced.map(({ app, trace }) => {
      const appWorkDir = path.join(workDir, app.name);
      mkdirSync(appWorkDir, { recursive: true });
      const startupPath = path.join(appWorkDir, 'startup.mjs');
      const lazyPath = path.join(appWorkDir, 'lazy-editor.mjs');
      writeFileSync(
        startupPath,
        buildStartupEntryCode(trace.byPkg, resolvePlateSource)
      );
      writeFileSync(lazyPath, lazyCode);
      return { lazyPath, name: app.name, plateSrcDir, startupPath };
    });

    const runnerPath = path.join(workDir, 'runner.mjs');
    const jobsPath = path.join(workDir, 'jobs.json');
    const resultsPath = path.join(workDir, 'results.json');
    writeFileSync(runnerPath, BATCH_SPLIT_BUN_RUNNER);
    writeFileSync(jobsPath, JSON.stringify(jobs));

    await execFileAsync(
      'bun',
      [runnerPath, jobsPath, tsconfigPath, resultsPath],
      {
        cwd: resolvedRoot,
        maxBuffer: 16 * 1024 * 1024,
      }
    );

    const rawResults = JSON.parse(readFileSync(resultsPath, 'utf-8'));
    const byName = new Map(
      rawResults.map((entry) => [entry.name, summarizeBundleResult(entry)])
    );

    const bundled = traced.map(({ app, trace }) => {
      const bundle = byName.get(app.name);
      const importedSpecs = [...trace.byPkg.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([pkg, syms]) => ({
          chain: trace.plateChains.get(`${pkg}#${[...syms][0]}`) ?? [],
          pkg,
          symbols: [...syms].sort((a, b) => a.localeCompare(b)),
        }));
      return {
        appName: app.name,
        forbiddenLocalHits: trace.forbiddenLocalHits,
        importedSpecs,
        localFileCount: trace.localFileCount,
        metricKey: app.metricKey,
        ...bundle,
      };
    });

    const metrics = {};
    for (const item of bundled) {
      metrics[item.metricKey] = item.gzipKb;
    }

    return { apps: bundled, metrics };
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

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

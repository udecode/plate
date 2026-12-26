import { execFile } from 'node:child_process';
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
import { promisify } from 'node:util';

import { buildSourceTsconfig, REPO_ROOT, round1 } from './entries.mjs';
import { collectAppStartupImports, STARTUP_APPS } from './startup-imports.mjs';

const execFileAsync = promisify(execFile);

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
    {
      pkg: 'platejs/labs/workspace',
      syms: ['createWorkspaceTransclusionHost'],
    },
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

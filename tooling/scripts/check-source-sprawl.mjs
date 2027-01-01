#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repo = fileURLToPath(new URL('../..', import.meta.url));
export const BASELINE_FILE = 'tooling/scripts/source-sprawl-baseline.json';
export const MAX_FILE_LOC = 1200;
export const SCHEMA_VERSION = 2;

export const LAYER_BUCKETS = Object.freeze({
  'ai-agent': [
    'agent',
    'ai',
    'authored',
    'diff',
    'guardrails',
    'lens',
    'mcp-apps',
    'safety',
  ],
  codecs: ['docx', 'html', 'interchange', 'markdown'],
  core: [
    'compiler',
    'core',
    'diagnostics',
    'history',
    'internal',
    'lib',
    'migrations',
    'outline',
    'search',
    'serialize',
    'timeline',
  ],
  'dom-react': [
    'dom',
    'page-chrome',
    'pagination',
    'react',
    'spatial',
    'static',
  ],
  features: [
    'calc',
    'citations',
    'database',
    'features',
    'format-blocks',
    'live-block',
    'smart-chip',
    'template',
  ],
  kernel: ['kernel'],
  // Client adapters retain their own budget when colocated with the engine.
  subpaths: [
    'subpaths',
    'authored/react',
    'database/react',
    'features/basic/react',
    'features/code-block/react',
    'features/combobox/react',
    'features/dnd/react',
    'features/format-painter/react',
    'features/list/react',
    'features/preview/react',
    'features/table/react',
    'history/react',
    'pagination/react',
    'react/navigation',
    'react/nodes',
    'react/resizable',
    'react/roots',
    'react/stats',
    'react/tabbable',
    'react/virtualized',
    'sync/react',
    'timeline/react',
  ],
  surfaces: [
    'board',
    'deck',
    'doc-audio',
    'emailpress',
    'explainer',
    'ink',
    'meeting-docs',
    'playbook',
  ],
  'sync-collab': ['approvals', 'doc-share', 'e2ee-vault', 'sync'],
  workspace: ['workspace'],
});

const DIR_TO_LAYER = new Map();
for (const [layer, dirs] of Object.entries(LAYER_BUCKETS)) {
  for (const dir of dirs) DIR_TO_LAYER.set(dir, layer);
}

const compare = (a, b) => (a < b ? -1 : Number(a > b));
const numberedShard = /-\d{2,}\.tsx?$/u;
const isProductionSourcePath = (relPath) =>
  /\.tsx?$/u.test(relPath) &&
  !/(?:^|\/)(?:__tests__|__fixtures__|__snapshots__|test)\//u.test(relPath) &&
  !/\.(?:test|spec)\./u.test(relPath);

const countLines = (text) =>
  text.split('\n').length - Number(text.endsWith('\n') || text === '');

export function scanSourceSprawl(root) {
  const src = join(root, 'packages/platejs/src');
  const layerLoc = new Map();
  const folderSet = new Set();
  const unclassifiedTopDirs = new Set();
  const numberedShardFiles = [];
  const oversizedFiles = [];
  let totalLoc = 0;

  if (existsSync(src)) {
    for (const entry of readdirSync(src, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/\.tsx?$/u.test(entry.name)) continue;
      const full = join(entry.parentPath, entry.name);
      const rel = relative(src, full).split(sep).join('/');
      if (!isProductionSourcePath(rel)) continue;
      if (numberedShard.test(entry.name)) numberedShardFiles.push(rel);
      const lines = countLines(readFileSync(full, 'utf-8'));
      totalLoc += lines;
      if (lines > MAX_FILE_LOC) oversizedFiles.push(rel);
      const parts = rel.split('/');
      const [top, domain] = parts;
      if (parts.length < 2) continue;
      folderSet.add(top);
      if ((top === 'features' || top === 'subpaths') && parts.length > 2) {
        folderSet.add(`${top}/${domain}`);
      }
      const owner = parts.slice(0, top === 'features' ? 3 : 2).join('/');
      const layer = DIR_TO_LAYER.get(owner) ?? DIR_TO_LAYER.get(top);
      if (!layer) {
        unclassifiedTopDirs.add(top);
      } else {
        layerLoc.set(layer, (layerLoc.get(layer) ?? 0) + lines);
      }
    }
  }

  const folders = [...folderSet].sort(compare);
  const domains = Map.groupBy(folders, (folder) => folder.split('/').at(-1));
  const splitDomains = Object.fromEntries(
    [...domains]
      .filter(([, paths]) => paths.length > 1)
      .sort(([a], [b]) => compare(a, b))
  );

  const registryDir = join(root, 'apps/www/src/registry');
  const registryMonolithEntries = [];
  if (existsSync(registryDir)) {
    for (const entry of readdirSync(registryDir, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/\.tsx?$/u.test(entry.name)) continue;
      const full = join(entry.parentPath, entry.name);
      const rel = relative(registryDir, full).split(sep).join('/');
      if (!isProductionSourcePath(rel)) continue;
      const lines = countLines(readFileSync(full, 'utf-8'));
      if (lines > MAX_FILE_LOC) {
        registryMonolithEntries.push([rel, lines]);
      }
    }
  }
  registryMonolithEntries.sort(([a], [b]) => compare(a, b));
  const registryMonoliths = Object.fromEntries(registryMonolithEntries);

  return {
    domains,
    layers: [...layerLoc.keys()].sort(compare),
    loc: layerLoc,
    numberedShardFiles: numberedShardFiles.sort(compare),
    oversizedFiles: oversizedFiles.sort(compare),
    registryMonoliths,
    splitDomains,
    totalLoc,
    unclassifiedTopDirs: [...unclassifiedTopDirs].sort(compare),
  };
}

function resolveBaseRef(root) {
  if (process.env.PLATE_BASELINE_BASE) {
    return process.env.PLATE_BASELINE_BASE;
  }
  if (!existsSync(join(root, '.git'))) return null;
  const git = (args) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf-8',
      env: { ...process.env, LC_ALL: 'C' },
    });
  const resolveCommit = (rev) => {
    if (!rev) return '';
    const res = git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
    return res.status === 0 ? res.stdout.trim() : '';
  };
  const headSha = resolveCommit('HEAD');
  const mergeBaseRes = git(['merge-base', 'HEAD', 'origin/next']);
  const mergeBase = mergeBaseRes.status === 0 ? mergeBaseRes.stdout.trim() : '';
  if (mergeBase && headSha && mergeBase !== headSha) {
    return mergeBase;
  }
  const dirtySrc =
    git([
      'diff',
      '--name-only',
      'HEAD',
      '--',
      'packages/platejs/src/',
      'apps/www/src/registry/',
      BASELINE_FILE,
    ]).stdout.trim() ||
    git([
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      'packages/platejs/src/',
      'apps/www/src/registry/',
    ]).stdout.trim();
  if (dirtySrc) return 'HEAD';
  for (const candidate of [process.env.LOCAL_CI_BASE, 'HEAD~1']) {
    const resolved = resolveCommit(candidate);
    if (resolved && resolved !== headSha) return resolved;
  }
  return headSha ? 'HEAD' : null;
}

function readBase(root) {
  const base = resolveBaseRef(root);
  if (!base) return null;
  const result = spawnSync('git', ['show', `${base}:${BASELINE_FILE}`], {
    cwd: root,
    encoding: 'utf-8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.status === 0) {
    const previous = JSON.parse(result.stdout);
    previous.numberedShardFiles ??= execFileSync(
      'git',
      ['ls-tree', '-r', '-z', '--name-only', `${base}:packages/platejs/src`],
      { cwd: root, encoding: 'utf-8' }
    )
      .split('\0')
      .filter((rel) => numberedShard.test(rel));
    return previous;
  }
  if (
    /^fatal: path '.*' (?:does not exist in|exists on disk, but not in) '/u.test(
      result.stderr
    )
  ) {
    return null;
  }
  throw result.error ?? new Error(result.stderr);
}

export function checkSourceSprawl({
  baseOverride,
  lower = false,
  root = repo,
} = {}) {
  const baselinePath = join(root, BASELINE_FILE);
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf-8'));
  const current = scanSourceSprawl(root);
  const base = baseOverride !== undefined ? baseOverride : readBase(root);
  const errors = [];

  const checkExceptions = (candidate, allowed) => {
    for (const rel of candidate.numberedShardFiles ?? []) {
      if (!(allowed.numberedShardFiles ?? []).includes(rel)) {
        errors.push(`numbered-shard-file ${rel}`);
      }
    }
    for (const rel of candidate.oversizedFiles ?? []) {
      if (!(allowed.oversizedFiles ?? []).includes(rel)) {
        errors.push(`file-over-1200-loc ${rel}`);
      }
    }
    for (const [domain, paths] of Object.entries(
      candidate.splitDomains ?? {}
    )) {
      const recorded = allowed.splitDomains?.[domain];
      if (
        !Array.isArray(recorded) ||
        paths.length !== recorded.length ||
        paths.some((rel) => !recorded.includes(rel))
      ) {
        errors.push(`split-domain-tree ${domain} (${paths.join(', ')})`);
      }
    }
  };

  for (const dir of current.unclassifiedTopDirs) {
    errors.push(
      `unclassified-top-dir ${dir} (assign to one of the ${Object.keys(LAYER_BUCKETS).length} layer buckets in tooling/scripts/check-source-sprawl.mjs)`
    );
  }

  for (const [domain, paths] of Object.entries(
    (base ?? baseline).splitDomains ?? {}
  )) {
    const live = current.domains.get(domain);
    if (live?.length !== 1) continue;
    const [survivor] = live;
    if (survivor !== domain && !paths.includes(survivor)) {
      errors.push(`split-domain-tree ${domain} cannot merge into ${survivor}`);
      continue;
    }
    if (Object.hasOwn(baseline.splitDomains ?? {}, domain) && !lower) {
      errors.push(
        `merged domain ${domain}, run node tooling/scripts/check-source-sprawl.mjs --lower`
      );
    }
  }

  const sameSchemaBase = base && base.schemaVersion === SCHEMA_VERSION;
  if (base) {
    checkExceptions(baseline, base);
  }
  if (sameSchemaBase) {
    if (
      Number.isSafeInteger(base.totalSrcLoc) &&
      Number.isSafeInteger(baseline.totalSrcLoc) &&
      baseline.totalSrcLoc > base.totalSrcLoc
    ) {
      errors.push(
        `total-src-loc-ratchet raised totalSrcLoc from ${base.totalSrcLoc} to ${baseline.totalSrcLoc}`
      );
    }
    for (const [layer, cap] of Object.entries(baseline.maxLoc ?? {})) {
      const prev = base.maxLoc?.[layer];
      if (!Number.isSafeInteger(prev)) {
        errors.push(`layer-loc-ratchet ${layer} added to baseline`);
      } else if (cap > prev) {
        errors.push(
          `layer-loc-ratchet ${layer} raised cap from ${prev} to ${cap}`
        );
      }
    }
    for (const [rel, cap] of Object.entries(baseline.registryMonoliths ?? {})) {
      const prev = base.registryMonoliths?.[rel];
      if (!Number.isSafeInteger(prev)) {
        errors.push(`registry-monolith-ratchet ${rel} added to baseline`);
      } else if (cap > prev) {
        errors.push(
          `registry-monolith-ratchet ${rel} raised cap from ${prev} to ${cap}`
        );
      }
    }
  }

  checkExceptions(current, baseline);

  if (
    !Number.isSafeInteger(baseline.totalSrcLoc) ||
    current.totalLoc > baseline.totalSrcLoc
  ) {
    errors.push(
      `total-src-loc-ratchet (${current.totalLoc} LOC, cap ${baseline.totalSrcLoc ?? 'missing'})`
    );
  }

  const budget = (layer) => Math.ceil((current.loc.get(layer) ?? 0) * 1.05);
  const maxLoc = Object.create(null);
  for (const layer of current.layers) {
    const lines = current.loc.get(layer);
    const cap = baseline.maxLoc?.[layer];
    if (!Number.isSafeInteger(cap) || lines > cap) {
      errors.push(
        `layer-loc-ratchet ${layer} (${lines} LOC, cap ${cap ?? 'missing'})`
      );
    } else {
      maxLoc[layer] = Math.min(cap, budget(layer));
    }
  }

  const recordedRegistry = baseline.registryMonoliths ?? {};
  const nextRegistryMonoliths = Object.create(null);
  for (const [rel, lines] of Object.entries(current.registryMonoliths)) {
    const cap = recordedRegistry[rel];
    if (!Number.isSafeInteger(cap)) {
      errors.push(
        `registry-file-over-1200-loc ${rel} (${lines} LOC, max ${MAX_FILE_LOC})`
      );
    } else if (lines > cap) {
      errors.push(`registry-monolith-growth ${rel} (${lines} LOC, cap ${cap})`);
    } else {
      nextRegistryMonoliths[rel] = Math.min(cap, lines);
    }
  }

  if (errors.length === 0 && lower) {
    const totalSrcLoc = Number.isSafeInteger(baseline.totalSrcLoc)
      ? Math.min(baseline.totalSrcLoc, current.totalLoc)
      : current.totalLoc;
    const nextBaseline = {
      maxLoc,
      numberedShardFiles: current.numberedShardFiles,
      oversizedFiles: current.oversizedFiles,
      registryMonoliths: nextRegistryMonoliths,
      schemaVersion: SCHEMA_VERSION,
      splitDomains: current.splitDomains,
      totalSrcLoc,
    };
    writeFileSync(baselinePath, `${JSON.stringify(nextBaseline, null, 2)}\n`);
    const bun = join(repo, 'node_modules/.bin/bun');
    if (existsSync(bun)) {
      execFileSync(bun, [
        'fmt',
        '--no-script',
        '-c',
        join(repo, 'oxfmt.config.ts'),
        '--write',
        baselinePath,
      ]);
    }
  }

  return { current, errors };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' },
      light: { type: 'boolean' },
      lower: { type: 'boolean' },
      root: { type: 'string' },
    },
  });
  const targetRoot = resolve(values.root ?? repo);
  const { current, errors } = checkSourceSprawl({
    lower: Boolean(values.lower),
    root: targetRoot,
  });
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.info(
      `source-sprawl: ${current.numberedShardFiles.length} numbered shards, ${current.oversizedFiles.length} oversized files, ${Object.keys(current.splitDomains).length} split domains, ${current.loc.size} layers, ${current.totalLoc} LOC, ${Object.keys(current.registryMonoliths).length} registry monoliths`
    );
  }
}

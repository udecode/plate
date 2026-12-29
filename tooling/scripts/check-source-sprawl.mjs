#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({
  options: {
    check: { type: 'boolean' },
    light: { type: 'boolean' },
    lower: { type: 'boolean' },
    root: { type: 'string' },
  },
});
const root = resolve(values.root ?? repo);
const { lower } = values;
const file = 'tooling/scripts/source-sprawl-baseline.json';
const baseline = JSON.parse(readFileSync(join(root, file), 'utf-8'));
const compare = (a, b) => (a < b ? -1 : Number(a > b));
const numberedShard = /-\d{2,}\.tsx?$/u;
const isProductionSourcePath = (relPath) =>
  /\.tsx?$/u.test(relPath) &&
  !/(?:^|\/)(?:__tests__|test)\//u.test(relPath) &&
  !/\.(?:test|spec)\./u.test(relPath);

function scan() {
  const src = join(root, 'packages/platejs/src');
  const loc = new Map();
  const numberedShardFiles = [];
  const oversizedFiles = [];
  let totalLoc = 0;
  for (const entry of readdirSync(src, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.tsx?$/u.test(entry.name)) continue;
    const full = join(entry.parentPath, entry.name);
    const path = relative(src, full).split(sep).join('/');
    if (!isProductionSourcePath(path)) {
      continue;
    }
    if (numberedShard.test(entry.name)) numberedShardFiles.push(path);
    const text = readFileSync(full, 'utf-8');
    const lines =
      text.split('\n').length - Number(text.endsWith('\n') || text === '');
    totalLoc += lines;
    if (lines > 1200) oversizedFiles.push(path);
    const parts = path.split('/');
    const [top, domain] = parts;
    if (parts.length < 2) continue;
    loc.set(top, (loc.get(top) ?? 0) + lines);
    if ((top === 'features' || top === 'subpaths') && parts.length > 2) {
      const key = `${top}/${domain}`;
      loc.set(key, (loc.get(key) ?? 0) + lines);
    }
  }
  const folders = [...loc.keys()].sort(compare);
  const domains = Map.groupBy(folders, (folder) => folder.split('/').at(-1));
  const splitDomains = Object.fromEntries(
    [...domains]
      .filter(([, paths]) => paths.length > 1)
      .sort(([a], [b]) => compare(a, b))
  );
  return {
    domains,
    folders,
    loc,
    numberedShardFiles: numberedShardFiles.sort(compare),
    oversizedFiles: oversizedFiles.sort(compare),
    splitDomains,
    totalLoc,
  };
}

function checkExceptions(current, allowed) {
  for (const path of current.numberedShardFiles) {
    if (!allowed.numberedShardFiles.includes(path)) {
      errors.push(`numbered-shard-file ${path}`);
    }
  }
  for (const path of current.oversizedFiles) {
    if (!allowed.oversizedFiles.includes(path)) {
      errors.push(`file-over-1200-loc ${path}`);
    }
  }
  for (const [domain, paths] of Object.entries(current.splitDomains)) {
    const recorded = allowed.splitDomains[domain];
    if (
      !Array.isArray(recorded) ||
      paths.length !== recorded.length ||
      paths.some((path) => !recorded.includes(path))
    ) {
      errors.push(`split-domain-tree ${domain} (${paths.join(', ')})`);
    }
  }
}

let cachedBaseRef;
function resolveBaseRef() {
  if (cachedBaseRef !== undefined) return cachedBaseRef;
  if (process.env.PLATE_BASELINE_BASE) {
    cachedBaseRef = process.env.PLATE_BASELINE_BASE;
    return cachedBaseRef;
  }
  if (!existsSync(join(root, '.git'))) {
    cachedBaseRef = null;
    return cachedBaseRef;
  }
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
    cachedBaseRef = mergeBase;
    return cachedBaseRef;
  }
  const dirtySrc =
    git([
      'diff',
      '--name-only',
      'HEAD',
      '--',
      'packages/platejs/src/',
      file,
    ]).stdout.trim() ||
    git([
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      'packages/platejs/src/',
    ]).stdout.trim();
  if (dirtySrc) {
    cachedBaseRef = 'HEAD';
    return cachedBaseRef;
  }
  for (const candidate of [process.env.LOCAL_CI_BASE, 'HEAD~1']) {
    const resolved = resolveCommit(candidate);
    if (resolved && resolved !== headSha) {
      cachedBaseRef = resolved;
      return cachedBaseRef;
    }
  }
  cachedBaseRef = headSha ? 'HEAD' : null;
  return cachedBaseRef;
}

function readBase() {
  const base = resolveBaseRef();
  if (!base) return null;
  const result = spawnSync('git', ['show', `${base}:${file}`], {
    cwd: root,
    encoding: 'utf-8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.status === 0) {
    const previous = JSON.parse(result.stdout);
    // Older baselines predate the rule. Only grandfather paths in that commit.
    previous.numberedShardFiles ??= execFileSync(
      'git',
      ['ls-tree', '-r', '-z', '--name-only', `${base}:packages/platejs/src`],
      { cwd: root, encoding: 'utf-8' }
    )
      .split('\0')
      .filter((path) => numberedShard.test(path));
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

const errors = [];
const current = scan();
const base = readBase();
const baselineTotalLoc = Number.isSafeInteger(baseline.totalSrcLoc)
  ? baseline.totalSrcLoc
  : Object.entries(baseline.maxLoc)
      .filter(([folder]) => !folder.includes('/'))
      .reduce((sum, [, cap]) => sum + (Number.isSafeInteger(cap) ? cap : 0), 0);
const withinBaselineTotalLoc = current.totalLoc <= baselineTotalLoc;
const budget = (folder) => Math.ceil((current.loc.get(folder) ?? 0) * 1.05);
const pendingMerges = new Map();
const mergedLimits = new Map();
for (const [domain, paths] of Object.entries((base ?? baseline).splitDomains)) {
  const live = current.domains.get(domain);
  if (live?.length !== 1) continue;
  const [survivor] = live;
  if (survivor !== domain && !paths.includes(survivor)) {
    errors.push(`split-domain-tree ${domain} cannot merge into ${survivor}`);
    continue;
  }

  const pending = Object.hasOwn(baseline.splitDomains, domain);
  const caps = pending ? baseline.maxLoc : base.maxLoc;
  let total = 0;
  for (const path of new Set([...paths, survivor])) {
    if (!pending && path !== survivor && Object.hasOwn(baseline.maxLoc, path)) {
      errors.push(`subsystem-loc-ratchet ${path} retained after merge`);
    }
    if (base && !Object.hasOwn(base.maxLoc, path)) continue;
    const cap = caps[path] ?? 0;
    if (
      !Number.isSafeInteger(cap) ||
      cap < 0 ||
      !Number.isSafeInteger(total + cap)
    ) {
      errors.push(`subsystem-loc-ratchet ${path} invalid merge budget`);
      continue;
    }
    total += cap;
  }
  const lines = current.loc.get(survivor);
  const limit = Math.min(budget(survivor), lines < total ? total - 1 : total);
  if (pending) {
    pendingMerges.set(survivor, limit);
    if (!lower) {
      errors.push(
        `merged domain ${domain}, run node tooling/scripts/check-source-sprawl.mjs --lower`
      );
    }
  } else {
    mergedLimits.set(survivor, limit);
  }
}
if (base) {
  checkExceptions(baseline, base);
  if (
    Number.isSafeInteger(base.totalSrcLoc) &&
    Number.isSafeInteger(baseline.totalSrcLoc) &&
    baseline.totalSrcLoc > base.totalSrcLoc
  ) {
    errors.push(
      `total-src-loc-ratchet raised totalSrcLoc from ${base.totalSrcLoc} to ${baseline.totalSrcLoc}`
    );
  }
  for (const [folder, cap] of Object.entries(baseline.maxLoc)) {
    const limit =
      mergedLimits.get(folder) ?? base.maxLoc[folder] ?? budget(folder);
    if (cap > limit) {
      errors.push(
        `subsystem-loc-ratchet ${folder} raised cap from ${limit} to ${cap}`
      );
    }
  }
}
checkExceptions(current, baseline);
const maxLoc = Object.create(null);
for (const folder of current.folders) {
  const lines = current.loc.get(folder);
  const cap = pendingMerges.get(folder) ?? baseline.maxLoc[folder];
  const isNewSubsystem =
    cap === undefined &&
    !mergedLimits.has(folder) &&
    !Object.hasOwn(base?.maxLoc ?? {}, folder);
  if (isNewSubsystem && (lower || withinBaselineTotalLoc)) {
    maxLoc[folder] = budget(folder);
  } else if (!Number.isSafeInteger(cap) || lines > cap) {
    errors.push(
      `subsystem-loc-ratchet ${folder} (${lines} LOC, cap ${cap ?? `missing; total src LOC ${current.totalLoc} exceeds baseline ${baselineTotalLoc}, shrink total LOC or run --lower`})`
    );
  } else {
    maxLoc[folder] = Math.min(cap, budget(folder));
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  const { numberedShardFiles, oversizedFiles, splitDomains } = current;
  if (lower) {
    const totalSrcLoc = Number.isSafeInteger(baseline.totalSrcLoc)
      ? Math.min(baseline.totalSrcLoc, current.totalLoc)
      : current.totalLoc;
    const target = join(root, file);
    writeFileSync(
      target,
      `${JSON.stringify({ maxLoc, numberedShardFiles, oversizedFiles, splitDomains, totalSrcLoc }, null, 2)}\n`
    );
    const bun = join(repo, 'node_modules/.bin/bun');
    if (existsSync(bun)) {
      execFileSync(bun, [
        'fmt',
        '--no-script',
        '-c',
        join(repo, 'oxfmt.config.ts'),
        '--write',
        target,
      ]);
    }
  }
  console.info(
    `source-sprawl: ${numberedShardFiles.length} numbered shards, ${oversizedFiles.length} oversized files, ${Object.keys(splitDomains).length} split domains, ${current.loc.size} subsystems, ${current.totalLoc} LOC`
  );
}

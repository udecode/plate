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

function scan() {
  const src = join(root, 'packages/platejs/src');
  const loc = new Map();
  const numberedShardFiles = [];
  const oversizedFiles = [];
  for (const entry of readdirSync(src, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.tsx?$/u.test(entry.name)) continue;
    const full = join(entry.parentPath, entry.name);
    const path = relative(src, full).split(sep).join('/');
    if (
      /(?:^|\/)(?:__tests__|test)\//u.test(path) ||
      /\.(?:test|spec)\./u.test(entry.name)
    ) {
      continue;
    }
    if (numberedShard.test(entry.name)) numberedShardFiles.push(path);
    const text = readFileSync(full, 'utf-8');
    const lines =
      text.split('\n').length - Number(text.endsWith('\n') || text === '');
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
    folders,
    loc,
    numberedShardFiles: numberedShardFiles.sort(compare),
    oversizedFiles: oversizedFiles.sort(compare),
    splitDomains,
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
    if (paths.some((path) => !allowed.splitDomains[domain]?.includes(path))) {
      errors.push(`split-domain-tree ${domain} (${paths.join(', ')})`);
    }
  }
}

function readBase() {
  const base = process.env.PLATE_BASELINE_BASE || 'HEAD';
  if (!process.env.PLATE_BASELINE_BASE && !existsSync(join(root, '.git'))) {
    return null;
  }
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
const budget = (folder) => Math.ceil((current.loc.get(folder) ?? 0) * 1.05);
if (base) {
  checkExceptions(baseline, base);
  for (const [folder, cap] of Object.entries(baseline.maxLoc)) {
    const limit = base.maxLoc[folder] ?? budget(folder);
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
  const cap = baseline.maxLoc[folder];
  if (
    cap === undefined &&
    lower &&
    !Object.hasOwn(base?.maxLoc ?? {}, folder)
  ) {
    maxLoc[folder] = budget(folder);
  } else if (!Number.isSafeInteger(cap) || lines > cap) {
    errors.push(
      `subsystem-loc-ratchet ${folder} (${lines} LOC, cap ${cap ?? 'missing, run --lower for new subsystems'})`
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
    const target = join(root, file);
    writeFileSync(
      target,
      `${JSON.stringify({ maxLoc, numberedShardFiles, oversizedFiles, splitDomains }, null, 2)}\n`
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
    `source-sprawl: ${numberedShardFiles.length} numbered shards, ${oversizedFiles.length} oversized files, ${Object.keys(splitDomains).length} split domains, ${current.loc.size} subsystems`
  );
}

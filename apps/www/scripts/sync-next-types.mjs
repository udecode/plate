import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const appRoot = process.cwd();
const nextDir = path.join(appRoot, '.next');
const typesDir = path.join(nextDir, 'types');
const publicTypesDir = path.join(nextDir, 'types-public');
const devTypesDir = path.join(nextDir, 'types-dev');

const PRIVATE_DEV_BLOCK =
  /^[\r\n]*\/\/ Validate \.\.\/\.\.\/src\/app\/dev\/([^/]+)\//u;
const ANY_DEV_BLOCK = /^[\r\n]*\/\/ Validate \.\.\/\.\.\/src\/app\/dev\//u;

function collectFiles(dir, prefix = '') {
  const result = new Map();
  if (!existsSync(dir)) return result;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [childRel, childValue] of collectFiles(full, rel)) {
        result.set(childRel, childValue);
      }
    } else if (entry.isFile()) {
      const stat = statSync(full);
      result.set(rel, {
        atime: stat.atime,
        content: readFileSync(full),
        mtime: stat.mtime,
      });
    }
  }
  return result;
}

function filterValidator(source, mode) {
  const blocks = source.split(/(?=\n\/\/ Validate )/u);
  const [header, ...rest] = blocks;
  const kept = rest.filter((block) => {
    if (mode === 'public') {
      const match = PRIVATE_DEV_BLOCK.exec(block);
      return !match || match[1] === 'editor-perf';
    }
    return ANY_DEV_BLOCK.test(block);
  });
  return [header, ...kept].join('');
}

function syncDir(targetDir, desiredFiles) {
  mkdirSync(targetDir, { recursive: true });
  const existing = collectFiles(targetDir);

  for (const rel of existing.keys()) {
    if (!desiredFiles.has(rel)) {
      rmSync(path.join(targetDir, rel), { force: true });
    }
  }

  for (const [rel, content] of desiredFiles) {
    const prev = existing.get(rel);
    if (prev && prev.content.equals(content)) continue;
    const dest = path.join(targetDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, content);
  }
}

const ifMissing = process.argv.includes('--if-missing');
if (
  ifMissing &&
  existsSync(path.join(typesDir, 'validator.ts')) &&
  existsSync(path.join(publicTypesDir, 'validator.ts')) &&
  existsSync(path.join(devTypesDir, 'validator.ts'))
) {
  process.exit(0);
}

const before = collectFiles(typesDir);
rmSync(typesDir, { force: true, recursive: true });

const nextBin = path.join(appRoot, 'node_modules/.bin/next');
const result = spawnSync(nextBin, ['typegen'], {
  cwd: appRoot,
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const after = collectFiles(typesDir);
const publicFiles = new Map();
const devFiles = new Map();

for (const [rel, entry] of after) {
  const prev = before.get(rel);
  if (prev && prev.content.equals(entry.content)) {
    utimesSync(path.join(typesDir, rel), prev.atime, prev.mtime);
  }
  if (rel === 'validator.ts') {
    const text = entry.content.toString('utf-8');
    publicFiles.set(rel, Buffer.from(filterValidator(text, 'public')));
    devFiles.set(rel, Buffer.from(filterValidator(text, 'dev')));
  } else {
    publicFiles.set(rel, entry.content);
    devFiles.set(rel, entry.content);
  }
}

syncDir(publicTypesDir, publicFiles);
syncDir(devTypesDir, devFiles);

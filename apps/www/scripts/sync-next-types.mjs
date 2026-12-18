import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import path from 'node:path';

const appRoot = process.cwd();
const typesDir = path.join(appRoot, '.next', 'types');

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

const ifMissing = process.argv.includes('--if-missing');
if (ifMissing && existsSync(path.join(typesDir, 'validator.ts'))) {
  process.exit(0);
}

const before = collectFiles(typesDir);
rmSync(typesDir, { force: true, recursive: true });

const nextBin = path.join(appRoot, 'node_modules/.bin/next');
const result = spawnSync(nextBin, ['typegen'], {
  cwd: appRoot,
  env: {
    ...process.env,
    PLATE_WWW_SKIP_MDX_INIT: '1',
  },
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const after = collectFiles(typesDir);

for (const [rel, entry] of after) {
  const prev = before.get(rel);
  if (prev && prev.content.equals(entry.content)) {
    utimesSync(path.join(typesDir, rel), prev.atime, prev.mtime);
  }
}

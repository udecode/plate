#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const CWD = process.cwd();
const hasAliases = existsSync(resolve(CWD, 'config/plite-source-aliases.ts'));
const args = hasAliases
  ? [
      '--preload',
      './config/plite-source-aliases.ts',
      'tooling/scripts/golden-behavioral/run.ts',
      ...process.argv.slice(2),
    ]
  : ['tooling/scripts/golden-behavioral/run.ts', ...process.argv.slice(2)];

const res = spawnSync('bun', args, {
  cwd: CWD,
  stdio: 'inherit',
});

process.exit(res.status ?? 1);

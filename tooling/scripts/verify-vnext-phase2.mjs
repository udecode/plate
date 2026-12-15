#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const CWD = process.cwd();

const runTest = spawnSync('bun', ['tooling/scripts/vnext-phase2-tests.ts'], {
  cwd: CWD,
  stdio: 'inherit',
});
if (runTest.status !== 0) {
  process.exit(runTest.status ?? 1);
}

const runBench = spawnSync(
  'node',
  ['tooling/scripts/verify-vnext-benchmarks.mjs', '--phase', '2'],
  { cwd: CWD, stdio: 'inherit' }
);
if (runBench.status !== 0) {
  process.exit(runBench.status ?? 1);
}

process.exit(0);

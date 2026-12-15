#!/usr/bin/env node
// Runs a subset of Turbo entrypoint test partitions for a package shard.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const [pkg, fallbackCores, ...tasks] = process.argv.slice(2);

if (!pkg || !fallbackCores || tasks.length === 0) {
  console.error(
    'Usage: run-entrypoint-shard.mjs <package> <fallbackCores> <task...>'
  );
  process.exit(1);
}

const cores =
  Number.isInteger(Number(process.env.CHECK_CORES)) &&
  Number(process.env.CHECK_CORES) > 0
    ? String(Number(process.env.CHECK_CORES))
    : fallbackCores;

const result = spawnSync(
  'pnpm',
  [
    'turbo',
    'run',
    ...tasks,
    `--filter=${pkg}`,
    `--concurrency=${cores}`,
    '--continue',
    '--output-logs=errors-only',
    '--log-order=grouped',
  ],
  {
    cwd: path.resolve(REPO_ROOT),
    env: process.env,
    stdio: 'inherit',
  }
);

process.exit(result.status ?? 1);

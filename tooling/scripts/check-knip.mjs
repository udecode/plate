#!/usr/bin/env node
// Shrink-only dead-code baseline for published plitejs and platejs source.
// Usage:
//   node tooling/scripts/check-knip.mjs              (check against baseline)
//   node tooling/scripts/check-knip.mjs --lower      (drop fixed entries)
//   node tooling/scripts/check-knip.mjs --init       (seed new rules)
//   node tooling/scripts/check-knip.mjs --json       (emit summary JSON)
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enforceBaseline, groupFindings } from './finding-baseline.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const KNIP_BASELINE_FILE = 'tooling/scripts/knip-baseline.json';
export const KNIP_RULES = [
  'knip/unused-dep',
  'knip/unused-export',
  'knip/unused-file',
  'knip/unused-type',
];

export function collectKnipFindings(root = REPO_ROOT) {
  const bin = path.join(root, 'node_modules/.bin/knip');
  if (!existsSync(bin)) {
    throw new Error(`knip binary not found at ${bin}; run pnpm install first.`);
  }
  const run = spawnSync(
    bin,
    [
      '--config',
      path.join(root, 'tooling/config/knip.config.mjs'),
      '--production',
      '--reporter',
      'json',
      '--no-exit-code',
    ],
    {
      cwd: root,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120_000,
    }
  );
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new Error(
      `knip failed (exit ${run.status}): ${(run.stderr || run.stdout).trim()}`
    );
  }
  const parsed = JSON.parse(run.stdout || '{}');
  const findings = [];
  for (const issue of parsed.issues ?? []) {
    const file = String(issue.file ?? '').replaceAll(path.sep, '/');
    for (const item of issue.files ?? []) {
      findings.push({
        file,
        identity: typeof item === 'string' ? item : (item?.name ?? file),
        rule: 'knip/unused-file',
      });
    }
    for (const item of issue.exports ?? []) {
      findings.push({
        file,
        identity: item.name,
        rule: 'knip/unused-export',
      });
    }
    for (const item of issue.types ?? []) {
      findings.push({
        file,
        identity: item.name,
        rule: 'knip/unused-type',
      });
    }
    for (const item of issue.dependencies ?? []) {
      findings.push({
        file,
        identity: item.name,
        rule: 'knip/unused-dep',
      });
    }
  }
  const grouped = groupFindings(findings);
  const counts = {
    total: findings.length,
    unusedDeps: findings.filter((f) => f.rule === 'knip/unused-dep').length,
    unusedExports: findings.filter((f) => f.rule === 'knip/unused-export')
      .length,
    unusedFiles: findings.filter((f) => f.rule === 'knip/unused-file').length,
    unusedTypes: findings.filter((f) => f.rule === 'knip/unused-type').length,
  };
  return { counts, grouped };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = new Set(process.argv.slice(2));
  const { counts, grouped } = collectKnipFindings(REPO_ROOT);
  if (args.has('--json')) {
    console.log(
      JSON.stringify({ counts, rules: Object.keys(grouped) }, null, 2)
    );
    process.exit(0);
  }
  const mode = args.has('--init')
    ? 'init'
    : args.has('--lower')
      ? 'lower'
      : 'check';
  const code = enforceBaseline({
    file: KNIP_BASELINE_FILE,
    found: grouped,
    lowerCommand: 'node tooling/scripts/check-knip.mjs --lower',
    mode,
    newFindingsHelp:
      'Delete each new unused file, export, type, or dependency (or wire its consumer); never grow knip-baseline.json.',
    root: REPO_ROOT,
    rules: KNIP_RULES,
  });
  process.exit(code);
}

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export const PREFLIGHT_CHECKS = Object.freeze([
  Object.freeze({
    command: [process.execPath, 'tooling/gauntlet/kernel/contract/check.mjs'],
    fast: false,
    name: 'kernel-contract',
  }),
  Object.freeze({
    command: [process.execPath, 'tooling/scripts/check-vnext-dag.mjs'],
    fast: true,
    name: 'vnext-dag',
  }),
  Object.freeze({
    command: [process.execPath, 'tooling/gauntlet/kernel/bundles.mjs'],
    fast: true,
    name: 'kernel-bundles',
  }),
  Object.freeze({
    command: [process.execPath, 'tooling/gauntlet/ai/bundles.mjs', '--strict'],
    fast: true,
    name: 'ai-bundles',
  }),
  Object.freeze({
    command: [
      'bun',
      'test',
      'packages/platejs/src/core/__tests__/perf-work-counts.spec.ts',
    ],
    fast: true,
    name: 'perf-work-counts',
  }),
  Object.freeze({
    command: [process.execPath, 'tooling/scripts/check-knip.mjs'],
    fast: true,
    name: 'knip',
  }),
]);

export const WS_DB_PREFLIGHT_CHECKS = Object.freeze([
  Object.freeze({
    command: [process.execPath, 'tooling/scripts/check-vnext-dag.mjs'],
    fast: true,
    name: 'vnext-dag',
  }),
  Object.freeze({
    command: [
      process.execPath,
      'tooling/scripts/check-consumer-bundle-startup.mjs',
    ],
    fast: true,
    name: 'startup-bundles',
  }),
  Object.freeze({
    command: [
      process.execPath,
      'tooling/gauntlet/workspace-database/bundles.mjs',
      '--strict',
    ],
    fast: true,
    name: 'ws-db-bundles',
  }),
]);

export function selectChecks({ fast = false, wsDb = false } = {}) {
  if (wsDb) return [...WS_DB_PREFLIGHT_CHECKS];
  return fast
    ? PREFLIGHT_CHECKS.filter((check) => check.fast)
    : [...PREFLIGHT_CHECKS];
}

function runCheck(check, cwd) {
  const [bin, ...args] = check.command;
  const startedAt = performance.now();
  return new Promise((resolveResult) => {
    const child = spawn(bin, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const finish = (exitCode) => {
      const elapsedMs = Math.round(performance.now() - startedAt);
      resolveResult({
        command: [bin, ...args].join(' '),
        elapsedMs,
        exitCode,
        name: check.name,
        ok: exitCode === 0,
        output: output.trim(),
      });
    };
    child.on('error', (error) => {
      output += `\n${error.message}`;
      finish(1);
    });
    child.on('close', (code) => {
      finish(code ?? 1);
    });
  });
}

export async function runPreflight({
  checks,
  cwd = REPO_ROOT,
  fast = false,
  wsDb = false,
} = {}) {
  const activeChecks = checks ?? selectChecks({ fast, wsDb });
  const startedAt = performance.now();
  const results = await Promise.all(
    activeChecks.map((check) => runCheck(check, cwd))
  );
  const totalMs = Math.round(performance.now() - startedAt);
  return {
    checks: results,
    fast,
    ok: results.every((r) => r.ok),
    totalMs,
    wsDb,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const args = new Set(process.argv.slice(2));
  const fast = args.has('--fast');
  const wsDb = args.has('--ws-db');
  const json = args.has('--json');
  const report = await runPreflight({ fast, wsDb });

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const check of report.checks) {
      const status = check.ok ? 'PASS' : 'FAIL';
      console.log(
        `${status}  ${check.name.padEnd(18)} ${String(check.elapsedMs).padStart(5)}ms`
      );
      if (!check.ok && check.output) {
        console.error(
          check.output
            .split('\n')
            .slice(-30)
            .map((line) => `  | ${line}`)
            .join('\n')
        );
      }
    }
    const passed = report.checks.filter((c) => c.ok).length;
    console.log(
      `\n[sota-preflight] ${report.ok ? 'PASSED' : 'FAILED'} (${passed}/${report.checks.length} checks, ${report.totalMs}ms total${fast ? ', --fast' : ''})`
    );
  }
  process.exitCode = report.ok ? 0 : 1;
}

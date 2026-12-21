#!/usr/bin/env node
'use strict';
/**
 * Cross-platform script to run package scripts with INIT_CWD and PROJECT_CWD set.
 * Runs commands directly to avoid shell variable expansion issues on Windows (${VAR:-default} is bash-only).
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const { createBunTestArgs } = require('./bun-test-args.cjs');

const [command, ...rawCommandArgs] = process.argv.slice(2);
const commandArgs =
  rawCommandArgs[0] === '--' ? rawCommandArgs.slice(1) : rawCommandArgs;
if (!command) {
  console.error('Usage: plate-pkg <command> [args...]');
  process.exit(1);
}

const PROJECT_CWD = path.resolve(__dirname, '..', '..');
const INIT_CWD = process.cwd();

function run(cmd, cmdArgs = [], options = {}) {
  const spawnOptions = {
    stdio: 'inherit',
    cwd: INIT_CWD,
    env: { ...process.env, INIT_CWD, PROJECT_CWD },
    ...options,
  };
  // On Windows, .cmd files must be run through cmd.exe
  if (
    process.platform === 'win32' &&
    (cmd.endsWith('.cmd') || cmd.endsWith('.CMD'))
  ) {
    return spawnSync('cmd', ['/c', cmd, ...cmdArgs], spawnOptions);
  }
  return spawnSync(cmd, cmdArgs, spawnOptions);
}

function runPnpm(script, scriptArgs = []) {
  const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  return run(pnpmCmd, ['exec', script, ...scriptArgs]);
}

let result;
switch (command) {
  case 'p:build': {
    result = runPnpm('bun', ['build.mjs', ...commandArgs]);
    break;
  }
  case 'p:clean': {
    result = runPnpm('rimraf', ['dist', ...commandArgs]);
    break;
  }
  case 'p:lint': {
    result = runPnpm('bun', [
      'fmt',
      '--no-script',
      '--check',
      '.',
      ...commandArgs,
    ]);
    if ((result.status ?? 0) === 0) {
      result = runPnpm('bun', ['lint', '--no-script', '.', ...commandArgs]);
    }
    break;
  }
  case 'p:lint:fix': {
    result = runPnpm('bun', [
      'fmt',
      '--no-script',
      '--write',
      '.',
      ...commandArgs,
    ]);
    if ((result.status ?? 0) === 0) {
      result = runPnpm('bun', [
        'lint',
        '--no-script',
        '--fix',
        '.',
        ...commandArgs,
      ]);
    }
    break;
  }
  case 'p:test': {
    const bunTestArgs = createBunTestArgs({
      commandArgs,
      packageCwd: INIT_CWD,
      projectCwd: PROJECT_CWD,
    });
    result = runPnpm('bun', bunTestArgs);
    break;
  }
  case 'p:test:watch': {
    const bunTestArgs = createBunTestArgs({
      commandArgs,
      packageCwd: INIT_CWD,
      projectCwd: PROJECT_CWD,
      watch: true,
    });
    result = runPnpm('bun', bunTestArgs);
    break;
  }
  case 'p:brl': {
    const sh = process.platform === 'win32' ? 'sh' : 'sh';
    result = run(
      sh,
      [path.join(PROJECT_CWD, 'tooling/scripts/brl.sh'), ...commandArgs],
      {
        env: { ...process.env, INIT_CWD, PROJECT_CWD },
      }
    );
    break;
  }
  default: {
    console.error(`Unknown command: ${command}`);
    process.exit(1);
  }
}

process.exit(result?.status ?? 1);

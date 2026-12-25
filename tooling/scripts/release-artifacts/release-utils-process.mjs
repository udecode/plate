import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..'
);
export const temporaryRoot = join(repoRoot, '.tmp');
export const typescriptCompiler = join(repoRoot, 'node_modules', '.bin', 'tsc');
export const typescript5Compiler = join(
  repoRoot,
  'node_modules',
  'typescript5',
  'bin',
  'tsc'
);

function resolveNodeBinary() {
  if (process.env.PLATE_NODE_BIN) return process.env.PLATE_NODE_BIN;
  if (!globalThis.Bun) return process.execPath;
  const pathEntries = (process.env.PATH ?? '').split(
    process.platform === 'win32' ? ';' : ':'
  );
  const names = process.platform === 'win32' ? ['node.exe', 'node'] : ['node'];
  for (const dir of pathEntries) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'node';
}

export const nodeBinary = resolveNodeBinary();

export function resolveReleaseArtifactConcurrency() {
  const fromEnv = Number(process.env.CHECK_CORES);
  if (Number.isInteger(fromEnv) && fromEnv > 0) {
    return Math.min(fromEnv, 12);
  }
  return Math.min(8, Math.max(1, availableParallelism()));
}

export async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(concurrency, items.length)) },
      runWorker
    )
  );
  return results;
}

export function spawnAsync(command, args, { cwd, env }) {
  return new Promise((resolveResult) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout?.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk) => stderrChunks.push(chunk));
    child.once('error', (error) => {
      resolveResult({
        error,
        signal: null,
        status: null,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
      });
    });
    child.once('close', (status, signal) => {
      resolveResult({
        error: null,
        signal,
        status,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
      });
    });
  });
}

export function truncateOutput(output, maxLength = 6000) {
  if (output.length <= maxLength) return output;
  const half = Math.floor(maxLength / 2);
  return `${output.slice(0, half)}\n... ${output.length - maxLength} characters omitted ...\n${output.slice(-half)}`;
}

export async function runCommandAsync(command, args, { cwd, env }) {
  const result = await spawnAsync(command, args, {
    cwd,
    env: { ...process.env, CI: 'true', ...env },
  });

  if (result.error) throw result.error;

  if (result.status !== 0) {
    const output = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join('\n');

    throw new Error(
      [
        `${command} ${args.join(' ')} exited with ${result.status}`,
        truncateOutput(output),
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  return result;
}

export async function captureProof(errors, label, proof) {
  try {
    await proof();
    console.log(`Verified ${label}.`);
  } catch (error) {
    errors.push(
      `${label}:\n${error instanceof Error ? error.message : String(error)}`
    );
  }
}

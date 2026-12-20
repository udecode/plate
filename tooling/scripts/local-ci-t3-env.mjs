// Local T3 Code home/binary discovery, child env construction, CLI runner, and server origin lookup.
import { execFile } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter as pathDelimiter, join, resolve } from 'node:path';

export const T3_AUTH_TIMEOUT_MS = 8000;
const T3_ENV_KEYS = [
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
];

export const isExecutableFile = (filePath) => {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export const canonicalPathCandidates = (rawPath) => {
  const resolved = resolve(String(rawPath || process.cwd()));
  const out = new Set([resolved]);
  try {
    out.add(realpathSync(resolved));
  } catch {
    // Path may not exist yet in mocked environments.
  }
  return out;
};

export const resolveLocalT3Home = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  if (t3Home) return resolve(t3Home);
  const raw =
    typeof env?.T3CODE_HOME === 'string' ? env.T3CODE_HOME.trim() : '';
  if (raw) {
    const expanded =
      raw === '~'
        ? homeDir
        : raw.startsWith('~/')
          ? join(homeDir, raw.slice(2))
          : raw;
    if (expanded.startsWith('/')) return resolve(expanded);
  }
  return join(homeDir, '.t3');
};

export const resolveLocalT3Bin = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
  const homeBin = join(baseDir, 'bin', 't3');
  const explicitHome = Boolean(
    t3Home || (typeof env?.T3CODE_HOME === 'string' && env.T3CODE_HOME.trim())
  );
  if (explicitHome && isExecutableFile(homeBin)) return homeBin;
  const pathEnv = typeof env?.PATH === 'string' ? env.PATH : '';
  for (const dir of pathEnv.split(pathDelimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = join(trimmed, 't3');
    if (isExecutableFile(candidate)) return candidate;
  }
  const localBin = join(homeDir, '.local', 'bin', 't3');
  if (isExecutableFile(localBin)) return localBin;
  if (isExecutableFile(homeBin)) return homeBin;
  return 't3';
};

export const buildLocalT3ChildEnv = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  const out = {};
  for (const key of T3_ENV_KEYS) {
    const value = env?.[key];
    if (value !== undefined) out[key] = value;
  }
  if (out.HOME === undefined && homeDir) out.HOME = homeDir;
  out.T3CODE_HOME = resolveLocalT3Home({ env, homeDir, t3Home });
  return out;
};

export const runLocalT3Cli = (
  args,
  {
    cwd = process.cwd(),
    env = process.env,
    homeDir = homedir(),
    input = undefined,
    t3Home = null,
    timeoutMs = T3_AUTH_TIMEOUT_MS,
  } = {}
) => {
  const binOpts = { env, homeDir, t3Home };
  const bin = resolveLocalT3Bin(binOpts);
  const childEnv = buildLocalT3ChildEnv(binOpts);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(
      bin,
      args,
      {
        cwd,
        env: childEnv,
        maxBuffer: 32 * 1024 * 1024,
        timeout: timeoutMs,
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectPromise(
            new Error(
              stderr?.trim() ||
                stdout?.trim() ||
                error.message ||
                `${bin} failed`
            )
          );
          return;
        }
        resolvePromise({ stderr: stderr ?? '', stdout: stdout ?? '' });
      }
    );
    if (input !== undefined && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
};

export const readLocalT3ServerOrigin = ({
  env = process.env,
  homeDir = homedir(),
  t3Home = null,
} = {}) => {
  const baseDir = resolveLocalT3Home({ env, homeDir, t3Home });
  const runtimePath = join(baseDir, 'userdata', 'server-runtime.json');
  if (!existsSync(runtimePath)) return null;
  let state;
  try {
    state = JSON.parse(readFileSync(runtimePath, 'utf-8'));
  } catch {
    return null;
  }
  const pid = state?.pid;
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error?.code !== 'EPERM') return null;
    }
  } else if (pid !== undefined) {
    return null;
  }
  if (typeof state?.origin === 'string' && state.origin.trim()) {
    return state.origin.trim().replace(/\/+$/u, '');
  }
  if (state?.host && state?.port) {
    return `http://${state.host}:${state.port}`;
  }
  return null;
};

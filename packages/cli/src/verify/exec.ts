import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants as osConstants } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

import { EXECUTABLE_NAME } from './cache';

export type BootstrapArgs = Readonly<{
  apiUrl?: string;
  apiUrlError?: string;
  offline: boolean;
}>;

const VERIFY_HELP_TEXT = [
  'Usage: plate verify [entry] [options]',
  '',
  'Run Plate Business zero-PII security and fuzzing suites via plate-verify',
  '(37 available security checks across 4 packs: security-kernel, agent-security,',
  'records-security, compliance-pdf).',
  '',
  'Suites:',
  '  editor            Default: schema fuzzing, undo/redo, Markdown round-trips, view confinement',
  '  sync-security     Default: multi-peer wire redaction, token/approval checks, Compliance PDF',
  '  ai-sandbox        Default: zero-LLM agent confinement, lock isolation, media URL allowlists',
  '  records-security  Auto when configured: row/field ACLs, aggregate guards, portals, I/O',
  '  browser-editor    Opt-in: headless Chromium state-machine fuzzing and model-DOM parity',
  '  browser-ime       Opt-in: headless Chromium IME composition and clipboard round-trips',
  '',
  'Options:',
  '  --suite <list>       Comma-separated suites or "auto" (default: auto)',
  '  --list-suites        Print all 6 suites and exit',
  '  --config <path>      Path to plate-verify.config.{ts,mts,mjs,js}',
  '  --format <fmt>       Output format: text, json, or sarif (--out <file>)',
  '  --baseline <path>    Enforce monotonic baseline (--init-baseline, --update-baseline)',
  '  --replay <file>      Replay a shrunk counterexample (--emit-test <dir>)',
  '  --offline            Run air-gapped with --license-jwt <jwt> and a cached bundle',
  '  -h, --help           Display this help message',
  '',
  'Setup (Plate Business):',
  '  Set PLATE_VERIFY_KEY to bootstrap and verify the signed plate-verify bundle:',
  '    PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto',
  '  Or install plate-verify in node_modules/.bin or PATH.',
  '  GitHub Actions: udecode/plate-verify-action@v1',
  '  Live Red PR:    https://github.com/udecode/plate-verify-demo/pull/1',
  '  Docs:           https://beta.platejs.org/docs/business/verify',
  '',
].join('\n');

export const formatVerifyHelp = (): string => VERIFY_HELP_TEXT;

export const isBareHelpInvocation = (args: readonly string[]): boolean =>
  args.length === 1 && (args[0] === '--help' || args[0] === '-h');

export const hasHelpFlag = (args: readonly string[]): boolean => {
  for (const arg of args) {
    if (arg === '--') return false;
    if (arg === '--help' || arg === '-h') return true;
  }

  return false;
};

const candidateNames = (platform: NodeJS.Platform): readonly string[] =>
  platform === 'win32'
    ? [`${EXECUTABLE_NAME}.exe`, `${EXECUTABLE_NAME}.cmd`, EXECUTABLE_NAME]
    : [EXECUTABLE_NAME];

const isExecutableFile = (
  filePath: string,
  platform: NodeJS.Platform
): boolean => {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(
      filePath,
      platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
    );

    return true;
  } catch {
    return false;
  }
};

const ancestorBinDirectories = (cwd: string): readonly string[] => {
  const directories: string[] = [];
  let current = resolve(cwd);

  while (true) {
    directories.push(join(current, 'node_modules', '.bin'));
    const parent = dirname(current);

    if (parent === current) break;
    current = parent;
  }

  return directories;
};

/**
 * Locate a `plate-verify` executable in ancestor `node_modules/.bin` folders
 * before scanning `PATH`.
 */
export const findPlateVerifyExecutable = (
  options: Readonly<{
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }> = {}
): string | null => {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const names = candidateNames(platform);
  const pathValue = env.PATH ?? env.Path ?? '';
  const searchDirs = [
    ...ancestorBinDirectories(cwd),
    ...pathValue.split(delimiter).filter((entry) => entry.length > 0),
  ];

  for (const directory of searchDirs) {
    for (const name of names) {
      const candidate = join(directory, name);

      if (isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }

  return null;
};

export const parseBootstrapArgs = (args: readonly string[]): BootstrapArgs => {
  let apiUrl: string | undefined;
  let apiUrlError: string | undefined;
  let offline = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];

    if (arg === '--') break;
    if (arg === '--offline') {
      offline = true;
    } else if (arg === '--api-url') {
      const next = args[i + 1];
      const trimmed = next?.trim() ?? '';

      if (!trimmed || trimmed.startsWith('-')) {
        apiUrlError = '--api-url requires a value.';
      } else {
        apiUrl = trimmed;
        apiUrlError = undefined;
        i += 1;
      }
    } else if (arg?.startsWith('--api-url=')) {
      apiUrlError = 'Use "--api-url <url>" instead of "--api-url=<url>".';
    }
  }

  return { apiUrl, apiUrlError, offline };
};

const signalExitCode = (signal: NodeJS.Signals | null): number => {
  if (!signal) return 1;
  const signalNumber = osConstants.signals[signal];

  return typeof signalNumber === 'number' ? 128 + signalNumber : 1;
};

let cachedCliEsbuildNodeModulesDir: string | null | undefined;

const resolveCliEsbuildNodeModulesDir = (): string | null => {
  if (cachedCliEsbuildNodeModulesDir !== undefined) {
    return cachedCliEsbuildNodeModulesDir;
  }

  try {
    const req = createRequire(import.meta.url);
    const esbuildPkgPath = req.resolve('esbuild/package.json');

    cachedCliEsbuildNodeModulesDir = dirname(dirname(esbuildPkgPath));
  } catch {
    cachedCliEsbuildNodeModulesDir = null;
  }

  return cachedCliEsbuildNodeModulesDir;
};

const withCliEsbuildNodePath = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv => {
  const esbuildNodeModulesDir = resolveCliEsbuildNodeModulesDir();

  if (!esbuildNodeModulesDir) return env;

  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const existingEntries = (env.NODE_PATH ?? '')
    .split(pathDelimiter)
    .filter((entry) => entry.length > 0);

  if (existingEntries.includes(esbuildNodeModulesDir)) return env;

  return {
    ...env,
    NODE_PATH: [...existingEntries, esbuildNodeModulesDir].join(pathDelimiter),
  };
};

export const spawnVerifyChild = (
  command: string,
  args: readonly string[],
  options: Readonly<{
    cwd: string;
    env: NodeJS.ProcessEnv;
    platform: NodeJS.Platform;
    shell?: boolean;
    stderr: Pick<NodeJS.WriteStream, 'write'>;
  }>
): number => {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    env: {
      ...withCliEsbuildNodePath(options.env, options.platform),
      PLATE_VERIFY_CLI_DIR: dirname(
        createRequire(import.meta.url).resolve('@platejs/cli/package.json')
      ),
    },
    ...(options.shell ? { shell: true } : {}),
    stdio: 'inherit',
  });

  if (result.error) {
    options.stderr.write(
      `Failed to run "${command}": ${result.error.message}\n`
    );

    return 1;
  }

  return result.status ?? signalExitCode(result.signal);
};

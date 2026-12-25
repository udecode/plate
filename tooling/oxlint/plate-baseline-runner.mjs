import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { lineIdentity } from '../scripts/finding-baseline.mjs';
import {
  entries,
  pairedCommit,
  privateGit,
  run,
} from '../scripts/private-files.mjs';

export const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const BASELINE_FILE = 'tooling/oxlint/plate-baseline.json';
export const PRIVATE_BASELINE_FILE =
  'tooling/oxlint/plate-baseline.private.json';
export const REPORT_ALL_ENV = { PLATE_LINT_BASELINE: 'report-all' };
const DIFF_CHUNK_SIZE = 400;
export const NEW_FINDINGS_HELP =
  'New plate/* instances. Fix them, or put an exception on the line: `// oxlint-disable-next-line plate/<rule> -- <reason>; expires <YYYY-MM-DD>; approved <name>`. The baseline never grows.';

const USAGE =
  'Usage: node tooling/oxlint/plate-baseline.mjs [--check [--files <path...>] | --init | --lower-changed [--base <rev>] [--half public|private] [--files <path...>] [--root <dir>]]';

export const normalizeRelPath = (root, file) => {
  const rel = path.isAbsolute(file) ? path.relative(root, file) : file;
  return rel.split(path.sep).join('/').replace(/^\.\//u, '');
};

export const baselinedFilesOf = (baseline) => {
  const files = new Set();
  for (const ruleFiles of Object.values(baseline)) {
    if (!ruleFiles || typeof ruleFiles !== 'object') continue;
    for (const file of Object.keys(ruleFiles)) {
      files.add(file);
    }
  }
  return files;
};

/**
 * Merges freshly-linted findings for `scopedFiles` into `old` while preserving
 * every untouched file's baseline entries verbatim.
 */
export const mergeScopedFindings = (old, scopedFound, scopedFiles, rules) => {
  const allRules = new Set([
    ...rules,
    ...Object.keys(old),
    ...Object.keys(scopedFound),
  ]);
  const merged = {};
  for (const rule of allRules) {
    const files = {};
    for (const [file, identities] of Object.entries(old[rule] ?? {})) {
      if (!scopedFiles.has(file)) {
        files[file] = identities;
      }
    }
    for (const [file, identities] of Object.entries(scopedFound[rule] ?? {})) {
      if (identities.length > 0) {
        files[file] = identities;
      }
    }
    merged[rule] = files;
  }
  return merged;
};

export function parseArgs(argv) {
  let base = null;
  let files = null;
  let half = null;
  let mode = null;
  let root = repoRoot;

  const setMode = (next) => {
    if (mode && mode !== next) {
      throw new Error(`Conflicting modes: --${mode} and --${next}.\n${USAGE}`);
    }
    mode = next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      setMode('check');
    } else if (arg === '--init') {
      setMode('init');
    } else if (arg === '--lower-changed') {
      setMode('lower-changed');
    } else if (arg === '--base') {
      i += 1;
      const value = argv[i];
      if (!value) throw new Error(`Missing value for --base.\n${USAGE}`);
      base = value;
    } else if (arg === '--half') {
      i += 1;
      const value = argv[i];
      if (value !== 'public' && value !== 'private') {
        throw new Error(
          `--half must be "public" or "private", got ${JSON.stringify(value)}.\n${USAGE}`
        );
      }
      half = value;
    } else if (arg === '--root') {
      i += 1;
      const value = argv[i];
      if (!value) throw new Error(`Missing value for --root.\n${USAGE}`);
      root = path.resolve(value);
    } else if (arg === '--files') {
      if (mode !== 'check') setMode('lower-changed');
      files ??= [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1;
        files.push(argv[i]);
      }
    } else if (arg === '--') {
      if (mode !== 'check') setMode('lower-changed');
      files ??= [];
      files.push(...argv.slice(i + 1));
      break;
    } else {
      throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
    }
  }

  return { base, files, half, mode: mode ?? 'lower', root };
}

export const resolveDiffBase = (root, { base, side = false } = {}) => {
  const gitRun = (args) => (side ? privateGit(root, args) : run(root, args));
  if (base) {
    const verified = gitRun([
      'rev-parse',
      '--verify',
      '--quiet',
      `${base}^{commit}`,
    ]);
    if (verified.status === 0 && verified.stdout.trim()) {
      return verified.stdout.trim();
    }
    if (side) {
      const paired = pairedCommit(root, base);
      if (paired) return paired;
    }
    throw new Error(
      `Cannot resolve ${side ? 'private ' : ''}base commit ${base}.`
    );
  }
  const candidates = side
    ? [
        ['merge-base', 'HEAD', 'refs/remotes/origin/next'],
        ['rev-parse', '--verify', '--quiet', 'HEAD'],
      ]
    : [
        ['merge-base', 'HEAD', 'refs/remotes/origin/next'],
        ['merge-base', 'HEAD', 'refs/remotes/upstream/next'],
        ['rev-parse', '--verify', '--quiet', 'HEAD'],
      ];
  for (const args of candidates) {
    const result = gitRun(args);
    if (result.status === 0 && result.stdout.trim()) {
      return result.stdout.trim();
    }
  }
  throw new Error(
    `Cannot resolve a ${side ? 'private ' : ''}git base commit in ${root}.`
  );
};

export const changedBaselinedFiles = (
  root,
  baseCommit,
  baselinedFiles,
  { side = false } = {}
) => {
  const list = [...baselinedFiles];
  if (list.length === 0) return [];
  const gitRun = (args) => (side ? privateGit(root, args) : run(root, args));
  const changed = new Set();
  for (let i = 0; i < list.length; i += DIFF_CHUNK_SIZE) {
    const specs = list
      .slice(i, i + DIFF_CHUNK_SIZE)
      .map((file) => `:(literal)${file}`);
    for (const extra of [[], ['--cached']]) {
      const result = gitRun([
        'diff',
        '-z',
        '--name-only',
        '--no-renames',
        ...extra,
        baseCommit,
        '--',
        ...specs,
      ]);
      if (result.status !== 0) {
        throw new Error(
          `git diff failed in ${side ? '.git-private' : root}: ${result.stderr.trim()}`
        );
      }
      for (const file of entries(result.stdout)) {
        if (baselinedFiles.has(file)) changed.add(file);
      }
    }
  }
  return [...changed].sort((a, b) => a.localeCompare(b));
};

export const runOxlint = (
  root,
  targets,
  { allowUnmatched = false, env = REPORT_ALL_ENV } = {}
) => {
  const localBin = path.join(root, 'node_modules/.bin/bun');
  const bin = existsSync(localBin)
    ? localBin
    : path.join(repoRoot, 'node_modules/.bin/bun');
  const args = [
    'lint',
    '--no-script',
    '--disable-nested-config',
    '-c',
    'oxlint.config.ts',
    '--format',
    'json',
  ];
  if (allowUnmatched) {
    args.push('--no-error-on-unmatched-pattern');
  }
  args.push('--', ...targets);
  const lint = spawnSync(bin, args, {
    cwd: root,
    encoding: 'utf-8',
    env: { ...process.env, ...env },
    maxBuffer: 1024 * 1024 * 256,
  });
  if (lint.error) {
    throw new Error(`bun lint failed to start: ${lint.error.message}`);
  }
  if (lint.status !== 0 && lint.status !== 1) {
    throw new Error(
      `bun lint exited ${lint.status}: ${(lint.stderr || lint.stdout || '').trim()}`
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(lint.stdout);
  } catch (error) {
    throw new Error(
      `bun lint returned invalid JSON (${error.message}): ${(lint.stderr || lint.stdout || '').trim()}`,
      { cause: error }
    );
  }
  if (!Array.isArray(parsed?.diagnostics)) {
    throw new Error('bun lint JSON output is missing diagnostics array.');
  }
  const fatal = parsed.diagnostics.filter((diagnostic) => !diagnostic.code);
  if (fatal.length > 0) {
    const details = fatal
      .map(
        (diagnostic) =>
          `${diagnostic.filename ?? '<unknown>'}: ${diagnostic.message}`
      )
      .join('\n');
    throw new Error(
      `bun lint reported parse or fatal errors, refusing to lower baseline:\n${details}`
    );
  }
  return parsed.diagnostics;
};

export const extractFindings = (root, diagnostics, rules) => {
  const ruleSet = new Set(rules);
  const sources = new Map();
  const sourceOf = (file) => {
    if (!sources.has(file)) {
      sources.set(file, readFileSync(path.join(root, file), 'utf-8'));
    }
    return sources.get(file);
  };
  return diagnostics.flatMap((diagnostic) => {
    const match = /^plate\((.+)\)$/u.exec(diagnostic.code ?? '');
    const rule = match && `plate/${match[1]}`;
    if (!rule || !ruleSet.has(rule)) return [];
    const file = normalizeRelPath(root, diagnostic.filename);
    const identity = lineIdentity(
      sourceOf(file),
      diagnostic.labels[0].span.line
    );
    return [{ file, identity, rule }];
  });
};

export const loadBaselinedRules = async () => {
  const { default: plugin, reportAllEnv } = await import('./plate-plugin.mjs');
  const rules = Object.entries(plugin.rules)
    .filter(([, rule]) => rule.baselined)
    .map(([name]) => `plate/${name}`);
  return { reportAllEnv, rules };
};

export const filterHalf = (found, keep) =>
  Object.fromEntries(
    Object.entries(found).map(([rule, files]) => [
      rule,
      Object.fromEntries(Object.entries(files).filter(([file]) => keep(file))),
    ])
  );

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  enforceBaseline,
  groupFindings,
  lineIdentity,
  readBaseline,
} from '../scripts/finding-baseline.mjs';
import {
  entries,
  hasPrivateHalf,
  isSplit,
  pairedCommit,
  privateGit,
  privatePaths,
  run,
} from '../scripts/private-files.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const BASELINE_FILE = 'tooling/oxlint/plate-baseline.json';
export const PRIVATE_BASELINE_FILE =
  'tooling/oxlint/plate-baseline.private.json';
const REPORT_ALL_ENV = { PLATE_LINT_BASELINE: 'report-all' };
const DIFF_CHUNK_SIZE = 400;
const NEW_FINDINGS_HELP =
  'New plate/* instances. Fix them, or put an exception on the line: `// oxlint-disable-next-line plate/<rule> -- <reason>; expires <YYYY-MM-DD>; approved <name>`. The baseline never grows.';

const USAGE =
  'Usage: node tooling/oxlint/plate-baseline.mjs [--check [--files <path...>] | --init | --lower-changed [--base <rev>] [--half public|private] [--files <path...>] [--root <dir>]]';

const normalizeRelPath = (root, file) => {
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

const resolveDiffBase = (root, { base, side = false } = {}) => {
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

const changedBaselinedFiles = (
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

const runOxlint = (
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

const extractFindings = (root, diagnostics, rules) => {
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

const loadBaselinedRules = async () => {
  const { default: plugin, reportAllEnv } = await import('./plate-plugin.mjs');
  const rules = Object.entries(plugin.rules)
    .filter(([, rule]) => rule.baselined)
    .map(([name]) => `plate/${name}`);
  return { reportAllEnv, rules };
};

const filterHalf = (found, keep) =>
  Object.fromEntries(
    Object.entries(found).map(([rule, files]) => [
      rule,
      Object.fromEntries(Object.entries(files).filter(([file]) => keep(file))),
    ])
  );

export async function lowerChangedBaselines({
  base = null,
  files = null,
  half = null,
  root = repoRoot,
} = {}) {
  const includePublic = !half || half === 'public';
  const includePrivate = (!half || half === 'private') && hasPrivateHalf(root);

  const publicBaseline = includePublic
    ? readBaseline(BASELINE_FILE, root)
    : null;
  const privateBaseline = includePrivate
    ? readBaseline(PRIVATE_BASELINE_FILE, root)
    : null;
  const publicFiles = publicBaseline
    ? baselinedFilesOf(publicBaseline)
    : new Set();
  const privateFiles = privateBaseline
    ? baselinedFilesOf(privateBaseline)
    : new Set();

  let publicBase = null;
  let touchedPublic = new Set();
  let touchedPrivate = new Set();

  if (files !== null) {
    const normalized = [
      ...new Set(
        files.map((file) => normalizeRelPath(root, file)).filter(Boolean)
      ),
    ];
    touchedPublic = new Set(normalized.filter((file) => publicFiles.has(file)));
    touchedPrivate = new Set(
      normalized.filter((file) => privateFiles.has(file))
    );
  } else {
    if (includePublic && publicFiles.size > 0) {
      publicBase = resolveDiffBase(root, { base, side: false });
      touchedPublic = new Set(
        changedBaselinedFiles(root, publicBase, publicFiles, { side: false })
      );
    }
    if (includePrivate && privateFiles.size > 0) {
      const side = isSplit(root);
      const privateBase = side
        ? resolveDiffBase(root, { base, side: true })
        : (publicBase ?? resolveDiffBase(root, { base, side: false }));
      touchedPrivate = new Set(
        changedBaselinedFiles(root, privateBase, privateFiles, { side })
      );
    }
  }

  const allTouched = [...new Set([...touchedPublic, ...touchedPrivate])];
  if (allTouched.length === 0) return 0;

  const { reportAllEnv, rules } = await loadBaselinedRules();
  const existing = allTouched.filter((file) =>
    statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
  );
  const diagnostics =
    existing.length > 0
      ? runOxlint(root, existing, { allowUnmatched: true, env: reportAllEnv })
      : [];
  const findings = extractFindings(root, diagnostics, rules);
  const scopedFoundAll = {
    ...Object.fromEntries(rules.map((rule) => [rule, {}])),
    ...groupFindings(findings),
  };

  const hidden = privatePaths(root, [
    ...allTouched,
    ...findings.map(({ file }) => file),
  ]);
  const enforceBase =
    process.env.PLATE_BASELINE_BASE ||
    publicBase ||
    resolveDiffBase(root, { base, side: false });

  const halves = [
    ...(touchedPublic.size > 0
      ? [
          {
            baseline: publicBaseline,
            file: BASELINE_FILE,
            keep: (file) => !hidden.has(file),
            touched: touchedPublic,
          },
        ]
      : []),
    ...(touchedPrivate.size > 0
      ? [
          {
            baseline: privateBaseline,
            file: PRIVATE_BASELINE_FILE,
            keep: (file) => hidden.has(file),
            touched: touchedPrivate,
          },
        ]
      : []),
  ];

  let exitCode = 0;
  for (const entry of halves) {
    const halfFound = filterHalf(scopedFoundAll, entry.keep);
    const mergedFound = mergeScopedFindings(
      entry.baseline,
      halfFound,
      entry.touched,
      rules
    );
    exitCode ||= enforceBaseline({
      base: enforceBase,
      boundFiles: [BASELINE_FILE, PRIVATE_BASELINE_FILE],
      file: entry.file,
      found: mergedFound,
      lowerCommand: 'pnpm lint:baseline',
      mode: 'lower',
      newFindingsHelp: NEW_FINDINGS_HELP,
      root,
      rules,
      writeIfUnchanged: false,
    });
  }
  return exitCode;
}

async function runFull({ mode, root }) {
  const { reportAllEnv, rules } = await loadBaselinedRules();
  const diagnostics = runOxlint(root, ['.'], { env: reportAllEnv });
  const findings = extractFindings(root, diagnostics, rules);
  const found = {
    ...Object.fromEntries(rules.map((rule) => [rule, {}])),
    ...groupFindings(findings),
  };

  const hidden = privatePaths(root, [
    ...new Set(findings.map(({ file }) => file)),
  ]);
  // A clone without plate-private's files cannot see the findings its baseline lists.
  const halves = [
    [BASELINE_FILE, (file) => !hidden.has(file)],
    ...(hasPrivateHalf(root)
      ? [[PRIVATE_BASELINE_FILE, (file) => hidden.has(file)]]
      : []),
  ];
  let exitCode = 0;
  for (const [file, keep] of halves) {
    exitCode ||= enforceBaseline({
      boundFiles: [BASELINE_FILE, PRIVATE_BASELINE_FILE],
      file,
      found: filterHalf(found, keep),
      lowerCommand: 'pnpm lint:baseline',
      mode,
      newFindingsHelp: NEW_FINDINGS_HELP,
      root,
      rules,
    });
  }
  return exitCode;
}

export async function checkChangedBaselines({
  files = [],
  root = repoRoot,
} = {}) {
  const normalized = [
    ...new Set(
      files.map((file) => normalizeRelPath(root, file)).filter(Boolean)
    ),
  ];
  if (normalized.length === 0) return 0;

  const { reportAllEnv, rules } = await loadBaselinedRules();
  const existing = normalized.filter((file) =>
    statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
  );
  const diagnostics =
    existing.length > 0
      ? runOxlint(root, existing, { allowUnmatched: true, env: reportAllEnv })
      : [];
  const findings = extractFindings(root, diagnostics, rules);
  const scopedFoundAll = {
    ...Object.fromEntries(rules.map((rule) => [rule, {}])),
    ...groupFindings(findings),
  };

  const hidden = privatePaths(root, [
    ...normalized,
    ...findings.map(({ file }) => file),
  ]);
  const touchedPublic = new Set(normalized.filter((file) => !hidden.has(file)));
  const touchedPrivate = new Set(normalized.filter((file) => hidden.has(file)));

  const halves = [
    ...(touchedPublic.size > 0
      ? [
          {
            baseline: readBaseline(BASELINE_FILE, root),
            file: BASELINE_FILE,
            keep: (file) => !hidden.has(file),
            touched: touchedPublic,
          },
        ]
      : []),
    ...(touchedPrivate.size > 0 && hasPrivateHalf(root)
      ? [
          {
            baseline: readBaseline(PRIVATE_BASELINE_FILE, root),
            file: PRIVATE_BASELINE_FILE,
            keep: (file) => hidden.has(file),
            touched: touchedPrivate,
          },
        ]
      : []),
  ];

  let exitCode = 0;
  for (const entry of halves) {
    const halfFound = filterHalf(scopedFoundAll, entry.keep);
    const mergedFound = mergeScopedFindings(
      entry.baseline,
      halfFound,
      entry.touched,
      rules
    );
    exitCode ||= enforceBaseline({
      boundFiles: [BASELINE_FILE, PRIVATE_BASELINE_FILE],
      file: entry.file,
      found: mergedFound,
      lowerCommand: 'pnpm lint:baseline',
      mode: 'check',
      newFindingsHelp: NEW_FINDINGS_HELP,
      root,
      rules,
    });
  }
  return exitCode;
}

export async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  try {
    if (options.mode === 'lower-changed') {
      return await lowerChangedBaselines(options);
    }
    if (options.mode === 'check' && options.files !== null) {
      return await checkChangedBaselines(options);
    }
    return await runFull(options);
  } catch (error) {
    console.error(`[plate-baseline] ${error.message}`);
    return 1;
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exitCode = await main(process.argv.slice(2));
}

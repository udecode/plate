// `bun lint --fix` runs before `bun fmt --write` so autofixed code stays
// formatted, then `bun fmt --check` and `bun lint --type-aware` verify both.
// `land.mjs` passes `--allow-ignored`, because a docs-only commit has nothing
// to lint and must still land.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { freshRun, openCache } from './check-cache.mjs';
import {
  ensureStandaloneLockfiles,
  standaloneLockfileDirs,
} from './check-steps.mjs';
import { isProse } from './check/affected.mjs';
import {
  isSplit,
  newPrivateFiles,
  privateGit,
  privatePaths,
} from './private-files.mjs';

const CODE_FILE_RE = /\.[cm]?[jt]sx?$/u;
const PRIVATE_APPS = new Set([
  'private-apps/space',
  'private-apps/paper',
  'private-apps/agent',
]);
const PRIVATE_SHARED_OXLINT_CONFIGS = [
  'private-apps/space/oxlint.config.ts',
  'private-apps/paper/oxlint.config.ts',
  'private-apps/agent/oxlint.config.ts',
];
const PRIVATE_APP_SKIP_SEGMENT_RE =
  /(?:^|\/)(?:node_modules|\.next|\.open-next|dist|\.wrangler)(?:\/|$)/u;
const COMMENT_SLOP_RE =
  /^\s*\/\/\s*(?:(?:workaround|hack|temporary)\b|fix\s+for\s+#\d+|={5,}|-{5,})/iu;

export function findCommentSlopInText(file, content) {
  const findings = [];
  const lines = content.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (COMMENT_SLOP_RE.test(line)) {
      findings.push({ file, line: index + 1, text: line.trim() });
    }
  }
  return findings;
}

export function findCommentSlopInDiff(diffText) {
  const findings = [];
  let file = '';
  let lineNumber = 0;

  for (const rawLine of diffText.split('\n')) {
    if (rawLine.startsWith('+++ b/')) {
      file = rawLine.slice('+++ b/'.length);
      continue;
    }
    const hunk = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u);
    if (hunk) {
      lineNumber = Number(hunk[1]);
      continue;
    }
    if (!file || !CODE_FILE_RE.test(file)) continue;
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      const added = rawLine.slice(1);
      if (COMMENT_SLOP_RE.test(added)) {
        findings.push({ file, line: lineNumber, text: added.trim() });
      }
      lineNumber += 1;
    } else if (!rawLine.startsWith('-') && !rawLine.startsWith('\\')) {
      lineNumber += 1;
    }
  }

  return findings;
}

function checkAddedCommentSlopInRepo(
  repoRoot,
  runGit,
  codePaths,
  untrackedPaths
) {
  if (codePaths.length === 0) return [];

  const mergeBase = runGit(['merge-base', 'HEAD', 'origin/next']);
  const baseRef =
    mergeBase.status === 0 && mergeBase.stdout.trim()
      ? mergeBase.stdout.trim()
      : 'HEAD';

  const diff = runGit([
    'diff',
    '--unified=0',
    '--no-color',
    baseRef,
    '--',
    ...codePaths,
  ]);
  const findings = diff.status === 0 ? findCommentSlopInDiff(diff.stdout) : [];

  for (const relPath of untrackedPaths) {
    if (!CODE_FILE_RE.test(relPath)) continue;
    const content = readFileSync(join(repoRoot, relPath), 'utf-8');
    findings.push(...findCommentSlopInText(relPath, content));
  }

  return findings;
}

function checkAddedCommentSlop(repoRoot, filePaths) {
  const codePaths = filePaths
    .map((filePath) => relative(repoRoot, resolve(repoRoot, filePath)))
    .filter((relPath) => CODE_FILE_RE.test(relPath));
  if (codePaths.length === 0) return [];

  const split = isSplit(repoRoot);
  const hidden = split ? privatePaths(repoRoot, codePaths) : new Set();
  const publicCodePaths = codePaths.filter((relPath) => !hidden.has(relPath));
  const privateCodePaths = codePaths.filter((relPath) => hidden.has(relPath));

  const findings = [];
  if (publicCodePaths.length > 0) {
    const runPublicGit = (args) =>
      spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8' });
    const untracked = runPublicGit([
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      ...publicCodePaths,
    ]);
    const untrackedPaths =
      untracked.status === 0
        ? untracked.stdout
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
    findings.push(
      ...checkAddedCommentSlopInRepo(
        repoRoot,
        runPublicGit,
        publicCodePaths,
        untrackedPaths
      )
    );
  }
  if (privateCodePaths.length > 0) {
    const runPrivateGit = (args) => privateGit(repoRoot, args);
    const untrackedPaths = newPrivateFiles(repoRoot, privateCodePaths);
    findings.push(
      ...checkAddedCommentSlopInRepo(
        repoRoot,
        runPrivateGit,
        privateCodePaths,
        untrackedPaths
      )
    );
  }

  return findings;
}

function formatToolOutput(stdout, stderr) {
  return `${stdout}${stderr}`
    .split('\n')
    .filter(
      (line) =>
        !/MODULE_TYPELESS_PACKAGE_JSON|Reparsing as ES module|To eliminate this warning|--trace-warnings/u.test(
          line
        )
    )
    .join('\n')
    .trim();
}

function runToolAsync(args, { binPath, cwd, quiet = false }) {
  const flags = args.slice(1);
  if (flags[0] === 'lint') flags.splice(1, 0, '--format=pretty');
  return new Promise((resolveRun) => {
    const child = spawn(args[0], flags, {
      cwd,
      env: { ...process.env, PATH: binPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      const output = formatToolOutput(stdout, `${stderr}\n${error.message}`);
      if (!quiet && output) console.info(output);
      resolveRun({ output, status: 1 });
    });
    child.on('close', (code) => {
      const output = formatToolOutput(stdout, stderr);
      if (!quiet && output) console.info(output);
      resolveRun({ output, status: code ?? 1 });
    });
  });
}

function partitionPaths(root, paths) {
  const rootFiles = [];
  const privateAppGroups = new Map();
  const sharedPrivateFiles = [];
  const slopTargets = [];

  for (const filePath of paths) {
    // A symlink's tracked content is its target path, so lint skips it like an
    // ignored path; a link into an ignored directory dangles in a worktree.
    if (lstatSync(filePath).isSymbolicLink()) continue;

    const relPath = relative(root, resolve(root, filePath));
    if (PRIVATE_APPS.has(relPath)) {
      const group = privateAppGroups.get(relPath) ?? [];
      group.push('.');
      privateAppGroups.set(relPath, group);
      continue;
    }

    if (
      relPath === 'private-apps/shared' ||
      relPath.startsWith('private-apps/shared/')
    ) {
      sharedPrivateFiles.push(relPath);
      slopTargets.push(relPath);
      continue;
    }

    if (relPath.startsWith('private-apps/')) {
      const segments = relPath.split('/');
      const appDir = `${segments[0]}/${segments[1]}`;
      if (PRIVATE_APPS.has(appDir)) {
        const appRelPath = segments.slice(2).join('/');
        if (PRIVATE_APP_SKIP_SEGMENT_RE.test(appRelPath)) continue;
        slopTargets.push(relPath);
        if (appRelPath) {
          const group = privateAppGroups.get(appDir) ?? [];
          group.push(appRelPath);
          privateAppGroups.set(appDir, group);
        }
        continue;
      }
    }

    rootFiles.push(filePath);
    slopTargets.push(relPath);
  }

  return { privateAppGroups, rootFiles, sharedPrivateFiles, slopTargets };
}

function ensurePrivateAppDeps(appRoot, appDir) {
  const appUltracite = join(appRoot, 'node_modules', 'ultracite');
  if (existsSync(appUltracite) || !existsSync(join(appRoot, 'bun.lock'))) {
    return true;
  }
  console.info(
    `[lint:task] ${appDir}/node_modules is missing; installing from bun.lock so bun fmt resolves Tailwind stylesheets identically to CI.`
  );
  const env = { ...process.env, CI: '1', LEFTHOOK: '0' };
  const offline = spawnSync(
    'bun',
    ['install', '--frozen-lockfile', '--offline'],
    { cwd: appRoot, encoding: 'utf-8', env }
  );
  if (offline.status === 0 && existsSync(appUltracite)) return true;
  const online = spawnSync('bun', ['install', '--frozen-lockfile'], {
    cwd: appRoot,
    encoding: 'utf-8',
    env,
  });
  if (online.status === 0 && existsSync(appUltracite)) return true;
  console.error(
    `[lint:task] bun install in ${appDir} failed:\n${online.stderr || online.stdout || offline.stderr || offline.stdout || ''}`
  );
  return false;
}

function snapshotFileBytes(baseDir, relPaths) {
  const map = new Map();
  for (const relPath of relPaths) {
    const absPath = resolve(baseDir, relPath);
    const stat = lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat || stat.isDirectory()) return null;
    map.set(absPath, readFileSync(absPath));
  }
  return map;
}

function anyFileBytesChanged(before) {
  if (!before) return true;
  for (const [absPath, prev] of before) {
    const cur = readFileSync(absPath);
    if (!cur.equals(prev)) return true;
  }
  return false;
}

async function runPrivateAppLint(root, rootBin, appDir, appRelFiles) {
  const appRoot = join(root, appDir);
  if (!ensurePrivateAppDeps(appRoot, appDir)) {
    return { clean: false, linted: 0 };
  }
  const appBin = join(appRoot, 'node_modules', '.bin');
  const binPath = existsSync(appBin)
    ? `${rootBin}${delimiter}${appBin}${delimiter}${process.env.PATH ?? ''}`
    : `${rootBin}${delimiter}${process.env.PATH ?? ''}`;
  const runInApp = (args, options = {}) =>
    runToolAsync(args, { binPath, cwd: appRoot, ...options });

  const lintTargets = appRelFiles.filter((relPath) => {
    const stat = lstatSync(join(appRoot, relPath), { throwIfNoEntry: false });
    return stat?.isDirectory() || CODE_FILE_RE.test(relPath);
  });

  let lintCount = 0;
  let lintStatus = 0;
  if (lintTargets.length > 0) {
    const lint = await runInApp([
      'bun',
      'lint',
      '--no-script',
      '--fix',
      '--no-error-on-unmatched-pattern',
      '--',
      ...lintTargets,
    ]);
    const count = lint.output.match(
      /(?:No problems in|Linted) (\d+) files?/u
    )?.[1];
    if (count === undefined) {
      console.error(
        `bun lint in ${appDir} did not report how many files it read, so lint did not run.`
      );
      process.exit(2);
    }
    lintCount = Number(count);
    lintStatus = lint.status;
  }

  const beforeFmt = snapshotFileBytes(appRoot, appRelFiles);
  let fmt = await runInApp(
    [
      'bun',
      'fmt',
      '--no-script',
      '--write',
      '--no-error-on-unmatched-pattern',
      ...appRelFiles,
    ],
    { quiet: true }
  );
  if (fmt.status !== 0 || !/on (\d+) files? using/u.test(fmt.output)) {
    fmt = await runInApp([
      'bun',
      'fmt',
      '--no-script',
      '--check',
      '--no-error-on-unmatched-pattern',
      ...appRelFiles,
    ]);
  } else if (fmt.output) {
    console.info(fmt.output);
  }
  if (
    fmt.status === 0 &&
    lintTargets.length > 0 &&
    lintStatus === 0 &&
    anyFileBytesChanged(beforeFmt)
  ) {
    const recheck = await runInApp(
      [
        'bun',
        'lint',
        '--no-script',
        '--no-error-on-unmatched-pattern',
        '--',
        ...lintTargets,
      ],
      { quiet: true }
    );
    if (recheck.status !== 0 && recheck.output) {
      console.info(recheck.output);
    }
    lintStatus = recheck.status;
  }

  const fmtCountMatch = fmt.output.match(/on (\d+) files? using/u)?.[1];
  if (fmt.status === 0 && fmtCountMatch === undefined) {
    console.error(
      `bun fmt in ${appDir} did not report how many files it read, so format check did not run.`
    );
    process.exit(2);
  }
  const fmtCount = fmtCountMatch === undefined ? 0 : Number(fmtCountMatch);

  return {
    clean: lintStatus === 0 && fmt.status === 0,
    linted: Math.max(lintCount, fmtCount),
  };
}

async function runPrivateSharedLint(root, rootBin, sharedRelFiles) {
  const binPath = `${rootBin}${delimiter}${process.env.PATH ?? ''}`;
  const runAtRoot = (args, options = {}) =>
    runToolAsync(args, { binPath, cwd: root, ...options });
  const configs = PRIVATE_SHARED_OXLINT_CONFIGS.filter((cfg) =>
    existsSync(join(root, cfg))
  );
  const lintTargets = sharedRelFiles.filter((relPath) => {
    const stat = lstatSync(join(root, relPath), { throwIfNoEntry: false });
    return stat?.isDirectory() || CODE_FILE_RE.test(relPath);
  });

  let lintCount = 0;
  let lintStatus = 0;
  if (lintTargets.length > 0 && configs.length > 0) {
    // Run --fix on the first config to apply autofixes safely, then verify remaining configs in parallel.
    const first = await runAtRoot([
      'bun',
      'lint',
      '--no-script',
      '--fix',
      '--no-error-on-unmatched-pattern',
      '-c',
      configs[0],
      '--',
      ...lintTargets,
    ]);
    const rest = await Promise.all(
      configs
        .slice(1)
        .map((config) =>
          runAtRoot([
            'bun',
            'lint',
            '--no-script',
            '--no-error-on-unmatched-pattern',
            '-c',
            config,
            '--',
            ...lintTargets,
          ])
        )
    );
    const results = [first, ...rest];
    for (let index = 0; index < results.length; index += 1) {
      const lint = results[index];
      const config = configs[index];
      const count = lint.output.match(
        /(?:No problems in|Linted) (\d+) files?/u
      )?.[1];
      if (count === undefined) {
        console.error(
          `bun lint with ${config} did not report how many files it read, so lint did not run.`
        );
        process.exit(2);
      }
      lintCount = Math.max(lintCount, Number(count));
      if (lint.status !== 0) lintStatus = lint.status;
    }
  }

  const beforeFmt = snapshotFileBytes(root, sharedRelFiles);
  let fmt = await runAtRoot(
    [
      'bun',
      'fmt',
      '--no-script',
      '--disable-nested-config',
      '--write',
      '--no-error-on-unmatched-pattern',
      ...sharedRelFiles,
    ],
    { quiet: true }
  );
  if (fmt.status !== 0 || !/on (\d+) files? using/u.test(fmt.output)) {
    fmt = await runAtRoot([
      'bun',
      'fmt',
      '--no-script',
      '--disable-nested-config',
      '--check',
      '--no-error-on-unmatched-pattern',
      ...sharedRelFiles,
    ]);
  } else if (fmt.output) {
    console.info(fmt.output);
  }
  if (
    fmt.status === 0 &&
    lintTargets.length > 0 &&
    lintStatus === 0 &&
    anyFileBytesChanged(beforeFmt)
  ) {
    const rechecks = await Promise.all(
      configs.map((config) =>
        runAtRoot(
          [
            'bun',
            'lint',
            '--no-script',
            '--no-error-on-unmatched-pattern',
            '-c',
            config,
            '--',
            ...lintTargets,
          ],
          { quiet: true }
        )
      )
    );
    for (const recheck of rechecks) {
      if (recheck.status !== 0 && recheck.output) {
        console.info(recheck.output);
      }
      if (recheck.status !== 0) lintStatus = recheck.status;
    }
  }

  const fmtCountMatch = fmt.output.match(/on (\d+) files? using/u)?.[1];
  if (fmt.status === 0 && fmtCountMatch === undefined) {
    console.error(
      'bun fmt on private-apps/shared did not report how many files it read, so format check did not run.'
    );
    process.exit(2);
  }
  const fmtCount = fmtCountMatch === undefined ? 0 : Number(fmtCountMatch);

  return {
    clean: lintStatus === 0 && fmt.status === 0,
    linted: Math.max(lintCount, fmtCount),
  };
}

async function main() {
  const root = process.cwd();
  const BIN = join(root, 'node_modules', '.bin');

  const allowIgnored = process.argv.includes('--allow-ignored');
  const paths = process.argv
    .slice(2)
    .filter((arg) => arg !== '--allow-ignored');
  if (paths.length === 0) {
    console.error('Usage: pnpm lint:task [--allow-ignored] <file> [...]');
    process.exit(2);
  }
  const missing = paths.filter(
    (path) => !lstatSync(path, { throwIfNoEntry: false })
  );
  if (missing.length > 0) {
    console.error(`No such file: ${missing.join(', ')}`);
    process.exit(2);
  }
  const { privateAppGroups, rootFiles, sharedPrivateFiles, slopTargets } =
    partitionPaths(root, paths);

  // Type-aware rules read every file a linted file imports, so a pass covers
  // only this tree, or one that differs in prose outside these paths.
  const cache = openCache(root, { fresh: freshRun(process.env) });
  const scope = {
    command: process.argv.slice(2).toSorted().join('\n'),
    filesOnly: true,
    key: ['date'],
    name: 'lint-task',
  };
  const own = paths.map((path) => relative(root, resolve(path)));
  const outside = (file) =>
    own.every(
      (path) => path !== '' && path !== file && !file.startsWith(`${path}/`)
    );
  const cover = cache
    .bases(scope, { near: true })
    .find((base) => base.files.every((file) => isProse(file) && outside(file)));
  if (cover) {
    console.info(`Lint ${cover.label}, so it did not run again.`);
    process.exit(0);
  }
  if (rootFiles.length > 0) {
    const neededStandalone = standaloneLockfileDirs(root).filter((dir) => {
      const rel = relative(root, dir);
      return own.some((path) => path === rel || path.startsWith(`${rel}/`));
    });
    const standalone = ensureStandaloneLockfiles(root, {
      dirs: neededStandalone,
      onInstall: (dir) =>
        console.info(
          `[lint:task] ${relative(root, dir)}/pnpm-lock.yaml is missing or out of date in node_modules; installing it.`
        ),
    });
    if (standalone !== null) {
      console.error(
        `[lint:task] pnpm install in ${relative(root, standalone.dir)} failed:\n${standalone.output}`
      );
      process.exit(1);
    }
  }
  cache.watch();
  cache.begin(scope.name);
  const started = Date.now();

  const rootBinPath = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
  const runRoot = (args, options = {}) =>
    runToolAsync(args, { binPath: rootBinPath, cwd: root, ...options });

  const runRootLint = async () => {
    if (rootFiles.length === 0) return { clean: true, linted: 0 };

    // Run --type-aware --fix in one pass so clean files never pay for two full
    // lint invocations; recheck only when fmt --write actually mutates files.
    let typed = await runRoot([
      'bun',
      'lint',
      '--no-script',
      '--disable-nested-config',
      '--type-aware',
      '--fix',
      '--report-unused-disable-directives-severity=error',
      '--no-error-on-unmatched-pattern',
      '--',
      ...rootFiles,
    ]);
    const beforeFmt = snapshotFileBytes(root, rootFiles);
    let check = await runRoot(
      [
        'bun',
        'fmt',
        '--no-script',
        '--disable-nested-config',
        '--write',
        '--no-error-on-unmatched-pattern',
        ...rootFiles,
      ],
      { quiet: true }
    );
    if (check.status !== 0 || !/on (\d+) files? using/u.test(check.output)) {
      check = await runRoot([
        'bun',
        'fmt',
        '--no-script',
        '--disable-nested-config',
        '--check',
        '--no-error-on-unmatched-pattern',
        ...rootFiles,
      ]);
    } else if (check.output) {
      console.info(check.output);
    }
    if (
      check.status === 0 &&
      typed.status === 0 &&
      anyFileBytesChanged(beforeFmt)
    ) {
      const recheck = await runRoot(
        [
          'bun',
          'lint',
          '--no-script',
          '--disable-nested-config',
          '--type-aware',
          '--report-unused-disable-directives-severity=error',
          '--no-error-on-unmatched-pattern',
          '--',
          ...rootFiles,
        ],
        { quiet: true }
      );
      if (recheck.status !== 0 && recheck.output) {
        console.info(recheck.output);
      }
      typed = recheck;
    }

    const count = typed.output.match(
      /(?:No problems in|Linted) (\d+) files?/u
    )?.[1];
    if (count === undefined) {
      console.error(
        'bun lint did not report how many files it read, so lint did not run.'
      );
      process.exit(2);
    }
    const rootLinted = Number(count);
    const fmtCountMatch = check.output.match(/on (\d+) files? using/u)?.[1];
    const rootFormatted =
      fmtCountMatch === undefined ? 0 : Number(fmtCountMatch);
    return {
      clean: check.status === 0 && (rootLinted === 0 || typed.status === 0),
      linted: Math.max(rootLinted, rootFormatted),
    };
  };

  let linted = 0;
  let clean = true;
  const allTasks = [
    runRootLint(),
    ...[...privateAppGroups].map(([appDir, appRelFiles]) =>
      runPrivateAppLint(root, BIN, appDir, appRelFiles)
    ),
    ...(sharedPrivateFiles.length > 0
      ? [runPrivateSharedLint(root, BIN, sharedPrivateFiles)]
      : []),
  ];
  for (const result of await Promise.all(allTasks)) {
    linted += result.linted;
    if (!result.clean) clean = false;
  }

  const slopFindings = checkAddedCommentSlop(root, slopTargets);
  if (slopFindings.length > 0) {
    console.error('Added comment slop found:');
    for (const finding of slopFindings) {
      console.error(`  ${finding.file}:${finding.line}: ${finding.text}`);
    }
    clean = false;
  }

  const pkgSelectionFiles = rootFiles.filter(
    (file) =>
      /^packages\/(?!test\/)[^/]+\/src\/.+\.[cm]?tsx?$/u.test(file) &&
      !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file)
  );
  const pkgHookFiles = pkgSelectionFiles.filter((file) =>
    /^packages\/(?:plitejs|platejs)\/src\//u.test(file)
  );
  if (clean) {
    const extraChecks = [];
    if (
      pkgSelectionFiles.length > 0 &&
      existsSync(join(root, 'tooling/scripts/check-selection-writes.mjs'))
    ) {
      extraChecks.push(
        runToolAsync(
          [
            process.execPath,
            join(root, 'tooling/scripts/check-selection-writes.mjs'),
            '--files',
            ...pkgSelectionFiles,
          ],
          { binPath: rootBinPath, cwd: root }
        )
      );
    }
    if (
      pkgHookFiles.length > 0 &&
      existsSync(join(root, 'tooling/scripts/check-hook-generics.mjs'))
    ) {
      extraChecks.push(
        runToolAsync(
          [
            process.execPath,
            join(root, 'tooling/scripts/check-hook-generics.mjs'),
            '--check',
            '--files',
            ...pkgHookFiles,
          ],
          { binPath: rootBinPath, cwd: root }
        )
      );
    }
    for (const result of await Promise.all(extraChecks)) {
      if (result.status !== 0) clean = false;
    }
  }

  if (!clean) process.exit(1);
  if (linted === 0 && !allowIgnored) {
    console.error(
      `Lint ignores all ${paths.length} paths, so none of them is lint-clean.`
    );
    process.exit(2);
  }
  if (linted === 0) {
    console.info(
      `Lint ignores all ${paths.length} paths, so there is nothing to lint.`
    );
  } else if (linted < paths.length) {
    console.info(
      `Lint ignores ${paths.length - linted} of the ${paths.length} paths; a lint-clean claim covers only the other ${linted}.`
    );
  }
  cache.record(
    scope,
    Math.round((Date.now() - started) / 1000),
    cache.end(scope.name)
  );
  cache.flush();
  process.exit(0);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}

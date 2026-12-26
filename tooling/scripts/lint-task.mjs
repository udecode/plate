// `bun lint --fix` runs before `bun fmt --write` so autofixed code stays
// formatted, then `bun fmt --check` and `bun lint --type-aware` verify both.
// `land.mjs` passes `--allow-ignored`, because a docs-only commit has nothing
// to lint and must still land.
import { existsSync, lstatSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { freshRun, openCache } from './check-cache.mjs';
import {
  ensureStandaloneLockfiles,
  standaloneLockfileDirs,
} from './check-steps.mjs';
import { isProse } from './check/affected.mjs';
import {
  partitionPaths,
  runPrivateAppLint,
  runPrivateSharedLint,
} from './lint-task-private.mjs';
import {
  anyFileBytesChanged,
  checkAddedCommentSlop,
  findCommentSlopInDiff,
  findCommentSlopInText,
  runToolAsync,
  snapshotFileBytes,
} from './lint-task-slop.mjs';

export { findCommentSlopInDiff, findCommentSlopInText };

async function runRootLint(root, rootFiles, runRoot) {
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
  const rootFormatted = fmtCountMatch === undefined ? 0 : Number(fmtCountMatch);
  return {
    clean: check.status === 0 && (rootLinted === 0 || typed.status === 0),
    linted: Math.max(rootLinted, rootFormatted),
  };
}

async function runExtraPackageChecks(root, rootFiles, rootBinPath) {
  const pkgSelectionFiles = rootFiles.filter(
    (file) =>
      /^packages\/(?!playwright\/)[^/]+\/src\/.+\.[cm]?tsx?$/u.test(file) &&
      !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file)
  );
  const pkgHookFiles = pkgSelectionFiles.filter((file) =>
    /^packages\/(?:plitejs|platejs)\/src\//u.test(file)
  );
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
    if (result.status !== 0) return false;
  }
  return true;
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

  let linted = 0;
  let clean = true;
  const allTasks = [
    runRootLint(root, rootFiles, runRoot),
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

  if (clean) {
    clean = await runExtraPackageChecks(root, rootFiles, rootBinPath);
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

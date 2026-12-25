import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { delimiter, join, relative, resolve } from 'node:path';

import {
  anyFileBytesChanged,
  CODE_FILE_RE,
  runToolAsync,
  snapshotFileBytes,
} from './lint-task-slop.mjs';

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

export function partitionPaths(root, paths) {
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

export async function runPrivateAppLint(root, rootBin, appDir, appRelFiles) {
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

export async function runPrivateSharedLint(root, rootBin, sharedRelFiles) {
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

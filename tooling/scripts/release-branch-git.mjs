import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createMainToNextSyncChangesetContent,
  getMainToNextSyncChangesetFiles,
  mainToNextSyncChangesetPrefix,
  reconcileBetaPreState,
} from './release-branch-sync-metadata.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(scriptDir, '..', '..');

export const newlinePattern = /\r?\n/;
const shellSafeArgPattern = /^[A-Za-z0-9_./:=@-]+$/;
const packageDirectoryPattern = /^(packages\/(?:udecode\/)?[^/]+)\//;
const whitespacePattern = /\s+/;

export const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

function formatArg(arg) {
  if (shellSafeArgPattern.test(arg)) return arg;

  return JSON.stringify(arg);
}

function logDryRun(command, args) {
  console.log(`dry-run: ${command} ${args.map(formatArg).join(' ')}`);
}

export function run(
  command,
  args,
  { allowFailure = false, capture = false } = {}
) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf-8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });

  if (result.error) throw result.error;

  if (result.status !== 0 && !allowFailure) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}`
    );
  }

  return capture ? result.stdout.trim() : '';
}

export function runGh(args, { capture = false, dryRun = false } = {}) {
  if (dryRun) {
    logDryRun('gh', args);
    return '';
  }

  return run('gh', args, { capture });
}

export function runGit(
  args,
  { allowFailure = false, capture = false, dryRun = false } = {}
) {
  if (dryRun) {
    logDryRun('git', args);
    return '';
  }

  return run('git', args, { allowFailure, capture });
}

export function runPnpm(args, { dryRun = false } = {}) {
  if (dryRun) {
    logDryRun('pnpm', args);
    return;
  }

  run('pnpm', args);
}

export function runGitProcess(args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.error) throw result.error;

  return result;
}

export function requireRepository(env) {
  const repository = env.GITHUB_REPOSITORY;

  if (!repository) throw new Error('GITHUB_REPOSITORY is required.');

  return repository;
}

export function readGitStage(stage, file) {
  return runGit(['show', `:${stage}:${file}`], { capture: true });
}

export function writeRepoFile(file, content) {
  writeFileSync(
    path.join(repoRoot, file),
    content.endsWith('\n') ? content : `${content}\n`
  );
}

export function readRepoJson(file) {
  return JSON.parse(readFileSync(path.join(repoRoot, file), 'utf-8'));
}

export function readRepoJsonIfExists(file) {
  const absolutePath = path.join(repoRoot, file);

  if (!existsSync(absolutePath)) return null;

  return JSON.parse(readFileSync(absolutePath, 'utf-8'));
}

export function getUnmergedFiles() {
  const output = runGit(['diff', '--name-only', '--diff-filter=U'], {
    capture: true,
  });

  return output.split(newlinePattern).filter(Boolean);
}

export function assertCleanWorktreeForDirectSync({ dryRun = false } = {}) {
  if (dryRun) return;

  const status = runGit(['status', '--porcelain', '--untracked-files=all'], {
    capture: true,
  });

  if (!status) return;

  throw new Error(
    [
      'Direct main -> next sync requires a clean worktree before mutating next.',
      'Run it from a clean detached worktree instead, such as `git worktree add --detach ../plate-sync origin/next` with dependencies installed there:',
      status,
    ].join('\n')
  );
}

export function getWorkspacePackageDirs() {
  const rootPackageJson = readRepoJson('package.json');
  const workspacePatterns = rootPackageJson.workspaces;
  const packageDirs = [];

  if (!Array.isArray(workspacePatterns)) {
    throw new Error('Root package.json must define workspaces.');
  }

  for (const pattern of workspacePatterns) {
    if (!pattern.endsWith('/*')) {
      throw new Error(`Unsupported workspace pattern: ${pattern}`);
    }

    const baseDir = pattern.slice(0, -2);
    const absoluteBaseDir = path.join(repoRoot, baseDir);

    if (!existsSync(absoluteBaseDir)) continue;

    for (const entry of readdirSync(absoluteBaseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;

      const packageDir = `${baseDir}/${entry.name}`;

      if (existsSync(path.join(repoRoot, packageDir, 'package.json'))) {
        packageDirs.push(packageDir);
      }
    }
  }

  return packageDirs.sort();
}

export function getWorkspacePackageNames() {
  return new Set(
    getWorkspacePackageDirs()
      .map((packageDir) => readRepoJson(`${packageDir}/package.json`).name)
      .filter((name) => typeof name === 'string')
  );
}

export function getMainToNextChangedPackages(files) {
  const packageNames = new Set();

  for (const file of files) {
    const packageDir = file.match(packageDirectoryPattern)?.[1] ?? null;

    if (!packageDir) continue;

    const packageJsonPath = `${packageDir}/package.json`;
    const absolutePackageJsonPath = path.join(repoRoot, packageJsonPath);

    if (!existsSync(absolutePackageJsonPath)) continue;

    const packageJson = readRepoJson(packageJsonPath);

    if (packageJson.private) continue;
    if (typeof packageJson.name !== 'string') continue;

    packageNames.add(packageJson.name);
  }

  return [...packageNames].sort(compareStrings);
}

export function createMainToNextBetaPreState() {
  const initialVersions = {};

  for (const packageDir of getWorkspacePackageDirs()) {
    const packageJson = readRepoJson(`${packageDir}/package.json`);

    if (
      typeof packageJson.name !== 'string' ||
      typeof packageJson.version !== 'string'
    ) {
      continue;
    }

    initialVersions[packageJson.name] = packageJson.version;
  }

  return {
    changesets: [],
    initialVersions,
    mode: 'pre',
    tag: 'beta',
  };
}

export function ensureMainToNextBetaPreMode() {
  const existingPreState = readRepoJsonIfExists('.changeset/pre.json');

  if (existingPreState) {
    const reconciledPreState = reconcileBetaPreState(
      existingPreState,
      createMainToNextBetaPreState().initialVersions
    );

    if (
      JSON.stringify(reconciledPreState) !== JSON.stringify(existingPreState)
    ) {
      writeRepoFile(
        '.changeset/pre.json',
        JSON.stringify(reconciledPreState, null, 2)
      );
      return { action: 'updated' };
    }

    return { action: 'kept' };
  }

  writeRepoFile(
    '.changeset/pre.json',
    JSON.stringify(createMainToNextBetaPreState(), null, 2)
  );

  return { action: 'created' };
}

export function writeMainToNextSyncChangesets(packageNames) {
  const changesetDir = path.join(repoRoot, '.changeset');

  if (existsSync(changesetDir)) {
    for (const entry of readdirSync(changesetDir, { withFileTypes: true })) {
      if (
        entry.isFile() &&
        entry.name.startsWith(mainToNextSyncChangesetPrefix) &&
        entry.name.endsWith('.md')
      ) {
        rmSync(path.join(changesetDir, entry.name));
      }
    }
  }

  if (packageNames.length === 0) return [];

  const files = getMainToNextSyncChangesetFiles(packageNames);

  mkdirSync(changesetDir, { recursive: true });

  for (const [index, packageName] of packageNames.entries()) {
    writeRepoFile(
      files[index],
      createMainToNextSyncChangesetContent(packageName)
    );
  }

  return files;
}

export function getGitCommitParents(commit) {
  const line = runGit(['rev-list', '--parents', '-n', '1', commit], {
    capture: true,
  });
  const [resolvedCommit, ...parents] = line
    .split(whitespacePattern)
    .filter(Boolean);

  return { parents, resolvedCommit };
}

export function listGitDiffFiles(from, to) {
  const output = runGit(['diff', '--name-only', from, to], { capture: true });

  return output.split(newlinePattern).filter(Boolean);
}

export function getGitMergeBase(left, right) {
  return runGit(['merge-base', left, right], { capture: true });
}

export function tryReadGitCommitFile(commit, file) {
  const result = runGitProcess(['show', `${commit}:${file}`]);

  if (result.status !== 0) return null;

  return result.stdout;
}

#!/usr/bin/env node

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
  assertNoConflictMarkers,
  createMainToNextResolutionReport,
  createMainToNextSyncChangesetContent,
  getMainToNextChangelogResolution,
  getMainToNextSyncChangesetFiles,
  isChangelog,
  isMainToNextMetadataFile,
  isPackageManifest,
  mainToNextSyncChangesetPrefix,
  reconcileBetaPreState,
  recordPackageManifestResolution,
  resolvePackageManifestForMainToNextSync,
  verifyMainToNextResolvedFile,
} from './release-branch-sync-metadata.mjs';

const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..');
const mainToNextSyncCommitMessage = 'chore: sync main to next';
const mainToNextSyncSkipReleaseCommitMessage =
  'chore: sync main to next [skip release]';
const newlinePattern = /\r?\n/;
const shellSafeArgPattern = /^[A-Za-z0-9_./:=@-]+$/;
const stableVersionPattern = /^\d+\.\d+\.\d+$/;
const packageDirectoryPattern = /^(packages\/(?:udecode\/)?[^/]+)\//;
const whitespacePattern = /\s+/;

function getStableVersion(version) {
  const stableVersion = String(version ?? '').split('-')[0];

  if (!stableVersionPattern.test(stableVersion)) {
    throw new Error(`Invalid package version: ${JSON.stringify(version)}`);
  }

  return stableVersion;
}

function buildPromotePullRequest({ version }) {
  const stableVersion = getStableVersion(version);

  return {
    base: 'main',
    body: [
      `Promotes v${stableVersion} from beta to stable.`,
      '',
      'Merging this PR publishes Plate packages to npm with the `latest` tag.',
      '',
      '**Merge with `Create a merge commit`**. Do not squash or rebase; this is required for branch ancestry, not a style preference. If GitHub shows multiple merge buttons, choose `Create a merge commit`.',
      '',
      'After this PR lands:',
      '',
      '1. Wait for `release.yml` on `main`.',
      '2. Run the `release-lanes` sync mode to sync `main` directly into `next`, re-enter beta when needed, and verify the beta lane.',
      '3. Do not wait for a generated `main -> next` sync PR; release-lanes owns that deterministic metadata repair loop.',
    ].join('\n'),
    head: 'next',
    title: `chore: promote v${stableVersion} to stable`,
  };
}

function run(command, args, { allowFailure = false, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf-8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0 && !allowFailure) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}`
    );
  }

  return capture ? result.stdout.trim() : '';
}

function logDryRun(command, args) {
  console.log(`dry-run: ${command} ${args.map(formatArg).join(' ')}`);
}

function formatArg(arg) {
  if (shellSafeArgPattern.test(arg)) {
    return arg;
  }

  return JSON.stringify(arg);
}

function runGh(args, { capture = false, dryRun = false } = {}) {
  if (dryRun) {
    logDryRun('gh', args);
    return '';
  }

  return run('gh', args, { capture });
}

function runGit(
  args,
  { allowFailure = false, capture = false, dryRun = false } = {}
) {
  if (dryRun) {
    logDryRun('git', args);
    return '';
  }

  return run('git', args, { allowFailure, capture });
}

function runPnpm(args, { dryRun = false } = {}) {
  if (dryRun) {
    logDryRun('pnpm', args);
    return;
  }

  run('pnpm', args);
}

function runGitProcess(args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

function requireRepository(env) {
  const repository = env.GITHUB_REPOSITORY;

  if (!repository) {
    throw new Error('GITHUB_REPOSITORY is required.');
  }

  return repository;
}

function readGitStage(stage, file) {
  return runGit(['show', `:${stage}:${file}`], { capture: true });
}

function writeRepoFile(file, content) {
  writeFileSync(
    path.join(repoRoot, file),
    content.endsWith('\n') ? content : `${content}\n`
  );
}

function readRepoJson(file) {
  return JSON.parse(readFileSync(path.join(repoRoot, file), 'utf-8'));
}

function readRepoJsonIfExists(file) {
  const absolutePath = path.join(repoRoot, file);

  if (!existsSync(absolutePath)) return null;

  return JSON.parse(readFileSync(absolutePath, 'utf-8'));
}

function getUnmergedFiles() {
  const output = runGit(['diff', '--name-only', '--diff-filter=U'], {
    capture: true,
  });

  return output.split(newlinePattern).filter(Boolean);
}

function assertCleanWorktreeForDirectSync({ dryRun = false } = {}) {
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

function getWorkspacePackageDir(file) {
  const match = file.match(packageDirectoryPattern);

  return match?.[1] ?? null;
}

function getWorkspacePackageDirs() {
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

function getMainToNextChangedPackages(files) {
  const packageNames = new Set();

  for (const file of files) {
    const packageDir = getWorkspacePackageDir(file);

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
    mode: 'pre',
    tag: 'beta',
    initialVersions,
    changesets: [],
  };
}

function ensureMainToNextBetaPreMode() {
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

function cleanupMainToNextSyncChangesets() {
  const changesetDir = path.join(repoRoot, '.changeset');

  if (!existsSync(changesetDir)) return;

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

function writeMainToNextSyncChangesets(packageNames) {
  cleanupMainToNextSyncChangesets();

  if (packageNames.length === 0) return [];

  const changesetDir = path.join(repoRoot, '.changeset');
  const files = getMainToNextSyncChangesetFiles(packageNames);

  mkdirSync(changesetDir, { recursive: true });

  for (const [index, packageName] of packageNames.entries()) {
    const file = files[index];
    writeRepoFile(file, createMainToNextSyncChangesetContent(packageName));
  }

  return files;
}

function getWorkspacePackageNames() {
  return new Set(
    getWorkspacePackageDirs()
      .map((packageDir) => readRepoJson(`${packageDir}/package.json`).name)
      .filter((name) => typeof name === 'string')
  );
}

function resolveMainToNextMetadataConflict(file, report) {
  if (isPackageManifest(file)) {
    const ours = readGitStage(2, file);
    const theirs = readGitStage(3, file);

    writeRepoFile(
      file,
      resolvePackageManifestForMainToNextSync({ ours, theirs })
    );
    recordPackageManifestResolution({ file, ours, report, theirs });
    runGit(['add', file]);
    return true;
  }

  if (file === '.changeset/pre.json') {
    writeRepoFile(file, readGitStage(2, file));
    report.preJsonFiles.push({ file });
    runGit(['add', file]);
    return true;
  }

  if (isChangelog(file)) {
    const resolution = getMainToNextChangelogResolution({
      ours: readGitStage(2, file),
      theirs: readGitStage(3, file),
    });

    writeRepoFile(file, resolution.content);
    report.changelogs.push({
      file,
      insertedStableVersions: resolution.insertedStableVersions,
      refreshedStableVersions: resolution.refreshedStableVersions,
    });
    runGit(['add', file]);
    return true;
  }

  return false;
}

function resolveMainToNextMetadataConflicts() {
  const report = createMainToNextResolutionReport();
  const unmergedFiles = getUnmergedFiles();
  const unresolvedFiles = [];

  for (const file of unmergedFiles) {
    try {
      if (!resolveMainToNextMetadataConflict(file, report)) {
        unresolvedFiles.push(file);
      }
    } catch (error) {
      unresolvedFiles.push(`${file} (${error.message})`);
    }
  }

  if (unresolvedFiles.length > 0) {
    throw new Error(
      [
        'Manual main -> next sync conflict resolution required:',
        ...unresolvedFiles.map((file) => `- ${file}`),
      ].join('\n')
    );
  }

  const remainingFiles = getUnmergedFiles();

  if (remainingFiles.length > 0) {
    throw new Error(
      [
        'Manual main -> next sync conflict resolution required:',
        ...remainingFiles.map((file) => `- ${file}`),
      ].join('\n')
    );
  }

  return report;
}

function getGitCommitParents(commit) {
  const line = runGit(['rev-list', '--parents', '-n', '1', commit], {
    capture: true,
  });
  const [resolvedCommit, ...parents] = line
    .split(whitespacePattern)
    .filter(Boolean);

  return { parents, resolvedCommit };
}

function listGitDiffFiles(from, to) {
  const output = runGit(['diff', '--name-only', from, to], { capture: true });

  return output.split(newlinePattern).filter(Boolean);
}

function getGitMergeBase(left, right) {
  return runGit(['merge-base', left, right], { capture: true });
}

function getMainToNextSyncMetadataFiles({
  mainChangedFiles,
  resolvedChangedFiles,
}) {
  return [
    ...new Set(
      [...mainChangedFiles, ...resolvedChangedFiles].filter(
        isMainToNextMetadataFile
      )
    ),
  ].sort(compareStrings);
}

function getMainToNextSyncCommitMessage({ changesets = [] } = {}) {
  return changesets.length > 0
    ? mainToNextSyncCommitMessage
    : mainToNextSyncSkipReleaseCommitMessage;
}

function tryReadGitCommitFile(commit, file) {
  const result = runGitProcess(['show', `${commit}:${file}`]);

  if (result.status !== 0) {
    return null;
  }

  return result.stdout;
}

function verifyMainToNextSyncMergeCommit({ commit = 'HEAD' } = {}) {
  const { parents, resolvedCommit } = getGitCommitParents(commit);

  if (parents.length < 2) {
    throw new Error(
      `${resolvedCommit} is not a merge commit; main -> next sync must preserve the main merge parent.`
    );
  }

  const [nextParent, mainParent] = parents;
  const mergeBase = getGitMergeBase(nextParent, mainParent);
  const files = getMainToNextSyncMetadataFiles({
    mainChangedFiles: listGitDiffFiles(mergeBase, mainParent),
    resolvedChangedFiles: listGitDiffFiles(nextParent, resolvedCommit),
  });
  const results = [];

  for (const file of files) {
    const ours = tryReadGitCommitFile(nextParent, file);
    const theirs = tryReadGitCommitFile(mainParent, file);
    const resolved = tryReadGitCommitFile(resolvedCommit, file);

    if (resolved) {
      assertNoConflictMarkers(file, resolved);
    }

    if (!ours || !theirs || !resolved) {
      continue;
    }

    results.push(
      verifyMainToNextResolvedFile({
        file,
        getWorkspacePackageNames,
        ours,
        resolved,
        theirs,
      })
    );
  }

  console.log('Main -> next sync metadata verification passed.');

  if (results.length === 0) {
    console.log('- No shared release metadata files needed verification.');
  } else {
    for (const result of results) {
      console.log(`- ${result.file}: ${result.message}`);
    }
  }

  return {
    files,
    mainParent,
    mergeBase,
    nextParent,
    resolvedCommit,
    results,
  };
}

function createOrUpdatePromotePullRequest({
  dryRun = false,
  env = process.env,
  version,
} = {}) {
  const repository = requireRepository(env);
  const pullRequest = buildPromotePullRequest({ version });
  const existing = runGh(
    [
      'pr',
      'list',
      '--base',
      pullRequest.base,
      '--head',
      pullRequest.head,
      '--state',
      'open',
      '--repo',
      repository,
      '--json',
      'number',
      '--jq',
      '.[0].number // empty',
    ],
    { capture: true, dryRun }
  );

  if (existing) {
    runGh(
      [
        'pr',
        'edit',
        existing,
        '--repo',
        repository,
        '--title',
        pullRequest.title,
        '--body',
        pullRequest.body,
      ],
      { dryRun }
    );
    console.log(`Updated promote PR #${existing}.`);
    return { action: 'updated', number: existing };
  }

  runGh(
    [
      'pr',
      'create',
      '--base',
      pullRequest.base,
      '--head',
      pullRequest.head,
      '--repo',
      repository,
      '--title',
      pullRequest.title,
      '--body',
      pullRequest.body,
    ],
    { dryRun }
  );
  console.log('Created promote PR.');

  return { action: 'created' };
}

function syncMainToNextDirect({
  dryRun = false,
  env = process.env,
  push = false,
} = {}) {
  runGit(['fetch', 'origin', 'main', 'next'], { dryRun });

  const aheadText = dryRun
    ? (env.PLATE_SYNC_AHEAD ?? '1')
    : runGit(['rev-list', '--count', 'origin/next..origin/main'], {
        capture: true,
      });
  const ahead = Number(aheadText);

  if (!Number.isInteger(ahead) || ahead < 0) {
    throw new Error(`Invalid main-to-next ahead count: ${aheadText}`);
  }

  if (ahead === 0) {
    console.log('No new commits to sync from main to next.');
    return { action: 'skipped', ahead };
  }

  assertCleanWorktreeForDirectSync({ dryRun });

  const mergeBase = getGitMergeBase('origin/next', 'origin/main');
  const mainChangedFiles = listGitDiffFiles(mergeBase, 'origin/main');
  const changedPackages = getMainToNextChangedPackages(mainChangedFiles);

  runGit(['checkout', '--detach', 'origin/next'], { dryRun });
  runGit(['merge', '--no-ff', '--no-commit', 'origin/main'], {
    allowFailure: true,
    dryRun,
  });

  const resolutionReport = dryRun
    ? createMainToNextResolutionReport()
    : resolveMainToNextMetadataConflicts();
  const preMode = dryRun
    ? { action: 'dry-run' }
    : ensureMainToNextBetaPreMode();
  const changesets = dryRun
    ? getMainToNextSyncChangesetFiles(changedPackages)
    : writeMainToNextSyncChangesets(changedPackages);

  if (changesets.length > 0) {
    runPnpm(['ci:version'], { dryRun });
  }
  const commitMessage = getMainToNextSyncCommitMessage({ changesets });

  runGit(
    ['add', '.changeset', 'apps', 'packages', 'package.json', 'pnpm-lock.yaml'],
    {
      dryRun,
    }
  );
  runGit(['commit', '--allow-empty', '-m', commitMessage], { dryRun });

  if (!dryRun) {
    verifyMainToNextSyncMergeCommit({ commit: 'HEAD' });
  }

  if (push) {
    runGit(['push', 'origin', 'HEAD:next'], { dryRun });
    console.log(
      `Synced ${ahead} main commit(s) directly into next with ${changesets.length} beta changeset(s).`
    );

    return {
      action: dryRun ? 'dry-run' : 'pushed',
      ahead,
      changedPackages,
      changesets,
      preMode,
      resolutionReport,
    };
  }

  if (dryRun) {
    console.log(
      'Dry run: would ensure next is in beta pre-release mode in the sync commit.'
    );
    console.log(
      `Dry run: would sync ${ahead} main commit(s) into next. Re-run with --push to update origin/next.`
    );
  } else {
    console.log(
      `Created local main -> next sync commit for ${ahead} commit(s) with ${changesets.length} beta changeset(s). Re-run with --push to update origin/next.`
    );
  }

  return {
    action: dryRun ? 'dry-run' : 'committed',
    ahead,
    changedPackages,
    changesets,
    preMode,
    resolutionReport,
  };
}

function readOption(args, name) {
  const index = args.indexOf(name);

  if (index === -1) {
    const inline = args.find((arg) => arg.startsWith(`${name}=`));

    return inline ? inline.slice(name.length + 1) : undefined;
  }

  return args[index + 1];
}

function isMainModule() {
  const entrypoint = process.argv[1];

  return (
    !!entrypoint && path.resolve(entrypoint) === fileURLToPath(import.meta.url)
  );
}

if (isMainModule()) {
  try {
    const [command, ...args] = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');

    if (command === 'promote') {
      createOrUpdatePromotePullRequest({
        dryRun,
        version: readOption(args, '--version'),
      });
    } else if (command === 'sync-main-to-next') {
      syncMainToNextDirect({ dryRun, push: args.includes('--push') });
    } else if (command === 'verify-main-to-next-sync') {
      verifyMainToNextSyncMergeCommit({
        commit: readOption(args, '--commit') ?? 'HEAD',
      });
    } else {
      throw new Error(
        'Usage: release-branch-prs.mjs <promote --version x.y.z | sync-main-to-next [--push] | verify-main-to-next-sync> [--dry-run]'
      );
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}

import {
  assertCleanWorktreeForDirectSync,
  compareStrings,
  createMainToNextBetaPreState,
  ensureMainToNextBetaPreMode,
  getGitCommitParents,
  getGitMergeBase,
  getMainToNextChangedPackages,
  getUnmergedFiles,
  getWorkspacePackageNames,
  listGitDiffFiles,
  readGitStage,
  runGit,
  runPnpm,
  tryReadGitCommitFile,
  writeMainToNextSyncChangesets,
  writeRepoFile,
} from './release-branch-git.mjs';
import {
  assertNoConflictMarkers,
  createMainToNextResolutionReport,
  getMainToNextChangelogResolution,
  getMainToNextSyncChangesetFiles,
  isChangelog,
  isMainToNextMetadataFile,
  isPackageManifest,
  recordPackageManifestResolution,
  resolvePackageManifestForMainToNextSync,
  verifyMainToNextResolvedFile,
} from './release-branch-sync-metadata.mjs';

export { createMainToNextBetaPreState };

const mainToNextSyncCommitMessage = 'chore: sync main to next';
const mainToNextSyncSkipReleaseCommitMessage =
  'chore: sync main to next [skip release]';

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

export function verifyMainToNextSyncMergeCommit({ commit = 'HEAD' } = {}) {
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

export function syncMainToNextDirect({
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
    { dryRun }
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

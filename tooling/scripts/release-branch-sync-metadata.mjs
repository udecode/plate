import {
  getMainToNextChangelogResolution,
  isStableChangelogSection,
  parseChangelog,
} from './release-branch-sync-metadata-changelog.mjs';
import {
  recordPackageManifestResolution,
  resolvePackageManifestForMainToNextSync,
  verifyResolvedPackageManifest,
} from './release-branch-sync-metadata-manifest.mjs';

export {
  getMainToNextChangelogResolution,
  recordPackageManifestResolution,
  resolvePackageManifestForMainToNextSync,
};

const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

const conflictMarkerPattern = /^(?:<<<<<<<|=======|>>>>>>>)(?:\s|$)/m;
const packageScopePattern = /^@/;
const nonPackageFilenameCharacterPattern = /[^a-zA-Z0-9]+/g;
const surroundingHyphenPattern = /^-+|-+$/g;
export const mainToNextSyncChangesetPrefix = 'auto-main-to-next-sync-';

export function normalizeText(content) {
  return `${String(content).replace(/\r\n/g, '\n').trimEnd()}\n`;
}

export function assertNoConflictMarkers(file, content) {
  if (conflictMarkerPattern.test(content)) {
    throw new Error(`${file} still contains merge conflict markers.`);
  }
}

export function isPackageManifest(file) {
  return file === 'package.json' || file.endsWith('/package.json');
}

export function isChangelog(file) {
  return file.endsWith('/CHANGELOG.md') || file === 'CHANGELOG.md';
}

export function isMainToNextMetadataFile(file) {
  return (
    isPackageManifest(file) ||
    isChangelog(file) ||
    file === '.changeset/pre.json'
  );
}

export function validateMainToNextBetaPreState(preState) {
  if (preState?.mode !== 'pre') {
    throw new Error(
      `next must be in active Changesets pre-release mode before direct sync, found ${JSON.stringify(preState?.mode ?? null)}.`
    );
  }

  if (preState?.tag !== 'beta') {
    throw new Error(
      `next must use the beta pre-release tag before direct sync, found ${JSON.stringify(preState?.tag ?? null)}.`
    );
  }
}

export function reconcileBetaPreState(preState, currentInitialVersions) {
  validateMainToNextBetaPreState(preState);

  return {
    ...preState,
    initialVersions: Object.fromEntries(
      Object.entries(currentInitialVersions)
        .sort(([left], [right]) => compareStrings(left, right))
        .map(([packageName, currentVersion]) => [
          packageName,
          preState.initialVersions?.[packageName] ?? currentVersion,
        ])
    ),
  };
}

export function createMainToNextSyncChangesetContent(packageName) {
  return `---\n"${packageName}": patch\n---\n\nSynced latest changes from \`main\` into the beta lane.\n`;
}

export function getMainToNextSyncChangesetFilename(packageName) {
  const safeName = packageName
    .replace(packageScopePattern, '')
    .replace(nonPackageFilenameCharacterPattern, '-')
    .replace(surroundingHyphenPattern, '')
    .toLowerCase();

  return `${mainToNextSyncChangesetPrefix}${safeName}.md`;
}

export function getMainToNextSyncChangesetFiles(packageNames) {
  return packageNames.map(
    (packageName) =>
      `.changeset/${getMainToNextSyncChangesetFilename(packageName)}`
  );
}

export function createMainToNextResolutionReport() {
  return {
    changelogs: [],
    checks: [
      'no conflict markers in resolved release metadata',
      'next/beta package versions preserved',
      'stable changelog sections inserted deterministically',
      'package manifests checked for unexpected third-state edits',
    ],
    packageManifests: [],
    preJsonFiles: [],
  };
}

export function verifyMainToNextResolvedFile({
  file,
  getWorkspacePackageNames,
  ours,
  resolved,
  theirs,
}) {
  assertNoConflictMarkers(file, resolved);

  if (isPackageManifest(file)) {
    return verifyResolvedPackageManifest({
      file,
      getWorkspacePackageNames,
      ours,
      resolved,
      theirs,
    });
  }

  if (file === '.changeset/pre.json') {
    if (normalizeText(resolved) !== normalizeText(ours)) {
      throw new Error(`${file} did not keep next beta pre-release state.`);
    }

    return {
      file,
      message: 'kept next beta pre-release state',
      type: 'pre-json',
    };
  }

  if (isChangelog(file)) {
    const expected = getMainToNextChangelogResolution({ ours, theirs });

    if (normalizeText(resolved) !== normalizeText(expected.content)) {
      const expectedStableSections = parseChangelog(
        expected.content
      ).sections.filter(isStableChangelogSection);
      const resolvedSectionsByVersion = new Map(
        parseChangelog(resolved).sections.map((section) => [
          section.version,
          section,
        ])
      );
      const missingOrChangedSections = expectedStableSections.filter(
        (section) =>
          normalizeText(resolvedSectionsByVersion.get(section.version)?.raw) !==
          normalizeText(section.raw)
      );

      if (missingOrChangedSections.length > 0) {
        throw new Error(
          `${file} does not match the deterministic main-to-next changelog merge.`
        );
      }

      return {
        file,
        insertedStableVersions: expected.insertedStableVersions,
        message:
          expected.insertedStableVersions.length > 0
            ? `verified versioned changelog with stable sections ${expected.insertedStableVersions.join(', ')}`
            : 'verified versioned changelog stable history',
        type: 'changelog',
      };
    }

    return {
      file,
      insertedStableVersions: expected.insertedStableVersions,
      message:
        expected.insertedStableVersions.length > 0
          ? `inserted stable sections ${expected.insertedStableVersions.join(', ')}`
          : 'verified changelog order',
      type: 'changelog',
    };
  }

  throw new Error(`${file} is not a supported main-to-next metadata file.`);
}

// Pure release metadata comparison, semver, changelog merge, and verification
// helpers extracted from release-branch-prs.mjs.

const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

const semverPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const conflictMarkerPattern = /^(?:<<<<<<<|=======|>>>>>>>)(?:\s|$)/m;
const packageScopePattern = /^@/;
const numericIdentifierPattern = /^\d+$/;
const nonPackageFilenameCharacterPattern = /[^a-zA-Z0-9]+/g;
const surroundingHyphenPattern = /^-+|-+$/g;
export const mainToNextSyncChangesetPrefix = 'auto-main-to-next-sync-';
const dependencyFieldNames = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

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

function normalizePackageForVersionOnlyCompare(packageJson) {
  return JSON.stringify({
    ...packageJson,
    version: '__plate_sync_version__',
  });
}

function normalizePackageForVersionAndDependenciesCompare(packageJson) {
  const normalized = {
    ...packageJson,
    version: '__plate_sync_version__',
  };

  for (const field of dependencyFieldNames) {
    delete normalized[field];
  }

  return JSON.stringify(normalized);
}

function validateVersionedDependencyChanges({
  oursJson,
  resolvedJson,
  workspacePackageNames,
}) {
  const invalidChanges = [];

  for (const field of dependencyFieldNames) {
    const oursDependencies = oursJson[field] ?? {};
    const resolvedDependencies = resolvedJson[field] ?? {};
    const dependencyNames = new Set([
      ...Object.keys(oursDependencies),
      ...Object.keys(resolvedDependencies),
    ]);

    for (const dependencyName of dependencyNames) {
      if (
        oursDependencies[dependencyName] ===
        resolvedDependencies[dependencyName]
      ) {
        continue;
      }

      if (!workspacePackageNames.has(dependencyName)) {
        invalidChanges.push(`${field}.${dependencyName}`);
      }
    }
  }

  if (invalidChanges.length > 0) {
    throw new Error(
      `Package manifest beta versioning changed non-workspace dependencies: ${invalidChanges.join(', ')}.`
    );
  }
}

export function resolvePackageManifestForMainToNextSync({ ours, theirs }) {
  const oursJson = JSON.parse(ours);
  const theirsJson = JSON.parse(theirs);

  if (
    typeof oursJson.version !== 'string' ||
    typeof theirsJson.version !== 'string'
  ) {
    throw new Error('Package manifest conflict does not include versions.');
  }

  if (
    normalizePackageForVersionOnlyCompare(oursJson) !==
    normalizePackageForVersionOnlyCompare(theirsJson)
  ) {
    throw new Error(
      'Package manifest conflict changed fields other than version.'
    );
  }

  return `${JSON.stringify(oursJson, null, 2)}\n`;
}

export function recordPackageManifestResolution({
  file,
  ours,
  report,
  theirs,
}) {
  const oursJson = JSON.parse(ours);
  const theirsJson = JSON.parse(theirs);

  report.packageManifests.push({
    file,
    keptVersion: oursJson.version,
    mainVersion: theirsJson.version,
    packageName: oursJson.name,
  });
}

function parseSemver(version) {
  const match = version.match(semverPattern);

  if (!match) return null;

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? '',
  };
}

function comparePrerelease(left, right) {
  const leftParts = left.split('.');
  const rightParts = right.split('.');
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index++) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];

    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;

    const leftNumber = numericIdentifierPattern.test(leftPart)
      ? Number(leftPart)
      : null;
    const rightNumber = numericIdentifierPattern.test(rightPart)
      ? Number(rightPart)
      : null;

    if (leftNumber !== null && rightNumber !== null) {
      return Math.sign(leftNumber - rightNumber);
    }

    if (leftNumber !== null) return -1;
    if (rightNumber !== null) return 1;

    return leftPart < rightPart ? -1 : 1;
  }

  return 0;
}

function compareSemver(left, right) {
  const leftVersion = parseSemver(left);
  const rightVersion = parseSemver(right);

  if (!leftVersion || !rightVersion) {
    throw new Error(
      `Cannot compare invalid semver versions: ${left}, ${right}`
    );
  }

  for (const key of ['major', 'minor', 'patch']) {
    if (leftVersion[key] !== rightVersion[key]) {
      return Math.sign(leftVersion[key] - rightVersion[key]);
    }
  }

  if (leftVersion.pre === rightVersion.pre) return 0;
  if (!leftVersion.pre) return 1;
  if (!rightVersion.pre) return -1;

  return comparePrerelease(leftVersion.pre, rightVersion.pre);
}

function isPrereleaseVersion(version) {
  return !!parseSemver(version)?.pre;
}

function parseChangelog(content) {
  const normalized = content.replace(/\r\n/g, '\n');
  const sectionMatches = [...normalized.matchAll(/^##\s+(.+?)\s*$/gm)];

  if (sectionMatches.length === 0) {
    return {
      header: normalized.trimEnd(),
      sections: [],
    };
  }

  const header = normalized.slice(0, sectionMatches[0].index).trimEnd();
  const sections = sectionMatches.map((match, index) => {
    const start = match.index;
    const end =
      index + 1 < sectionMatches.length
        ? sectionMatches[index + 1].index
        : normalized.length;
    const version = match[1].trim().replace(/^`|`$/g, '');

    return {
      index,
      raw: normalized.slice(start, end).trimEnd(),
      version,
    };
  });

  return { header, sections };
}

function isStableChangelogSection(section) {
  const version = parseSemver(section.version);

  return !!version && !version.pre;
}

function collectStableChangelogInsertions({ oursVersions, theirsSections }) {
  const sectionsByAnchorVersion = new Map();
  const pendingSections = [];
  for (const section of theirsSections) {
    if (!isStableChangelogSection(section)) continue;

    if (!oursVersions.has(section.version)) {
      pendingSections.push(section);
      continue;
    }

    if (pendingSections.length > 0) {
      sectionsByAnchorVersion.set(section.version, [...pendingSections]);
      pendingSections.length = 0;
    }
  }

  return {
    sectionsByAnchorVersion,
    trailingSections: pendingSections,
  };
}

export function getMainToNextChangelogResolution({ ours, theirs }) {
  const oursChangelog = parseChangelog(ours);
  const theirsChangelog = parseChangelog(theirs);
  const oursVersions = new Set(
    oursChangelog.sections.map((section) => section.version)
  );
  const theirsByVersion = new Map(
    theirsChangelog.sections.map((section) => [section.version, section])
  );
  const stableInsertions = collectStableChangelogInsertions({
    oursVersions,
    theirsSections: theirsChangelog.sections,
  });
  const sections = [];
  const insertedStableVersions = [];
  const refreshedStableVersions = [];

  for (const section of oursChangelog.sections) {
    const sectionsToInsert = stableInsertions.sectionsByAnchorVersion.get(
      section.version
    );
    const theirsSection = theirsByVersion.get(section.version);

    if (sectionsToInsert) {
      sections.push(...sectionsToInsert);
      insertedStableVersions.push(
        ...sectionsToInsert.map((sectionToInsert) => sectionToInsert.version)
      );
    }

    if (
      theirsSection &&
      isStableChangelogSection(section) &&
      theirsSection.raw !== section.raw
    ) {
      refreshedStableVersions.push(section.version);
    }

    sections.push(
      theirsSection && isStableChangelogSection(section)
        ? theirsSection
        : section
    );
  }

  sections.push(...stableInsertions.trailingSections);
  insertedStableVersions.push(
    ...stableInsertions.trailingSections.map((section) => section.version)
  );

  const header = oursChangelog.header || theirsChangelog.header;

  return {
    content: `${header}\n\n${sections.map((section) => section.raw).join('\n\n')}\n`,
    insertedStableVersions,
    refreshedStableVersions,
  };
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
    const oursJson = JSON.parse(ours);
    const resolvedJson = JSON.parse(resolved);
    const theirsJson = JSON.parse(theirs);
    const resolvedAdvancedPrerelease =
      resolvedJson.name === oursJson.name &&
      resolvedJson.version !== oursJson.version &&
      isPrereleaseVersion(resolvedJson.version) &&
      compareSemver(resolvedJson.version, oursJson.version) > 0;

    if (resolvedJson.name !== oursJson.name) {
      throw new Error(
        `${file} changed package name from ${oursJson.name} to ${resolvedJson.name}.`
      );
    }

    if (
      resolvedJson.version !== oursJson.version &&
      !resolvedAdvancedPrerelease
    ) {
      throw new Error(
        `${file} downgraded next/beta version ${oursJson.version} to ${resolvedJson.version}.`
      );
    }

    const normalizedResolved =
      normalizePackageForVersionOnlyCompare(resolvedJson);
    const normalizedOurs = normalizePackageForVersionOnlyCompare(oursJson);
    const normalizedTheirs = normalizePackageForVersionOnlyCompare(theirsJson);

    if (
      normalizedResolved !== normalizedOurs &&
      normalizedResolved !== normalizedTheirs
    ) {
      if (!resolvedAdvancedPrerelease) {
        throw new Error(
          `${file} contains package manifest fields that match neither next nor main.`
        );
      }

      const normalizedVersionedResolved =
        normalizePackageForVersionAndDependenciesCompare(resolvedJson);
      const normalizedVersionedOurs =
        normalizePackageForVersionAndDependenciesCompare(oursJson);
      const normalizedVersionedTheirs =
        normalizePackageForVersionAndDependenciesCompare(theirsJson);

      if (
        normalizedVersionedResolved !== normalizedVersionedOurs &&
        normalizedVersionedResolved !== normalizedVersionedTheirs
      ) {
        throw new Error(
          `${file} contains package manifest fields outside beta versioning that match neither next nor main.`
        );
      }

      validateVersionedDependencyChanges({
        oursJson,
        resolvedJson,
        workspacePackageNames: getWorkspacePackageNames(),
      });
    }

    return {
      file,
      message: resolvedAdvancedPrerelease
        ? `advanced beta package version ${oursJson.version} to ${resolvedJson.version}`
        : `kept package version ${resolvedJson.version}`,
      type: 'package-manifest',
    };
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

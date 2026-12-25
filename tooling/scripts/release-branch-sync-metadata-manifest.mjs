import {
  compareSemver,
  isPrereleaseVersion,
} from './release-branch-sync-metadata-changelog.mjs';

const dependencyFieldNames = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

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

export function verifyResolvedPackageManifest({
  file,
  getWorkspacePackageNames,
  ours,
  resolved,
  theirs,
}) {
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

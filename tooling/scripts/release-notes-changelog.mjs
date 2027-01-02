import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(scriptDir, '..', '..');
const repo = 'udecode/plate';
const packageRoots = [
  path.join(repoRoot, 'packages'),
  path.join(repoRoot, 'packages', 'udecode'),
];
const releaseIndexPath = path.join(
  repoRoot,
  'apps/www/src/generated/release-index.json'
);
const semverPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const releaseTypeHeadingPattern =
  /^###\s+(Major|Minor|Patch) Changes[^\S\r\n]*$/gm;
const nextVersionHeadingPattern = /^##\s+/m;
const fullChangelogFooterPattern =
  /\n\nFull changelog: \[`[^`]+`\]\([^)]+\)\s*$/;
const packageChangelogFooterPattern =
  /\n*For detailed changes, see \[`CHANGELOG`\]\([^)]+\)\s*$/g;
const releaseTypes = ['major', 'minor', 'patch'];
const releaseTypeLabels = {
  major: 'Major',
  minor: 'Minor',
  patch: 'Patch',
};

export function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseVersion(version) {
  const [core, prerelease = ''] = version.split('-');

  return {
    parts: core.split('.').map(Number),
    prerelease,
  };
}

export function compareVersionsDesc(a, b) {
  const parsedA = parseVersion(a);
  const parsedB = parseVersion(b);

  for (let index = 0; index < 3; index++) {
    const delta = parsedB.parts[index] - parsedA.parts[index];

    if (delta !== 0) return delta;
  }

  if (parsedA.prerelease && !parsedB.prerelease) return 1;
  if (!parsedA.prerelease && parsedB.prerelease) return -1;

  return parsedB.prerelease.localeCompare(parsedA.prerelease);
}

function compareReleaseTypes(a, b) {
  return releaseTypes.indexOf(a) - releaseTypes.indexOf(b);
}

function tagToVersion(tag) {
  if (typeof tag !== 'string' || !tag.startsWith('v')) return null;

  const version = tag.slice(1);

  return semverPattern.test(version) ? version : null;
}

function isBeforeVersion(version, referenceVersion) {
  return compareVersionsDesc(version, referenceVersion) > 0;
}

function compareUrl(fromTag, toTag) {
  return `https://github.com/${repo}/compare/${encodeURIComponent(fromTag)}...${encodeURIComponent(toTag)}`;
}

function normalizePath(filePath) {
  return filePath.split(path.sep).join('/');
}

export async function readOptionalFile(filePath) {
  try {
    return await readFile(filePath, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function readPackageJson(directory) {
  const content = await readOptionalFile(path.join(directory, 'package.json'));

  return content ? JSON.parse(content) : null;
}

async function readReleaseIndex(filePath) {
  const content = await readOptionalFile(filePath);

  if (!content) return [];

  try {
    const releases = JSON.parse(content);

    return Array.isArray(releases) ? releases : [];
  } catch {
    return [];
  }
}

function getPreviousReleaseIndexEntry(releases, version) {
  return releases
    .map((release) => ({
      ...release,
      version: tagToVersion(release?.tag),
    }))
    .filter(
      (release) => release.version && isBeforeVersion(release.version, version)
    )
    .sort((a, b) => compareVersionsDesc(a.version, b.version))[0];
}

function getPreferredPublishedPackage(publishedPackages, version) {
  const matchingPackages = publishedPackages.filter(
    (publishedPackage) =>
      typeof publishedPackage?.name === 'string' &&
      publishedPackage.version === version
  );

  return (
    matchingPackages.find(
      (publishedPackage) => publishedPackage.name === 'platejs'
    ) ?? matchingPackages[0]
  );
}

function getPreferredPackageTag(publishedPackages, version) {
  const preferredPackage = getPreferredPublishedPackage(
    publishedPackages,
    version
  );

  return preferredPackage
    ? `${preferredPackage.name}@${preferredPackage.version}`
    : null;
}

function getGitGlobalReleaseTags() {
  try {
    return execFileSync('git', ['tag', '--list', 'v*'], {
      cwd: repoRoot,
      encoding: 'utf-8',
    })
      .split('\n')
      .map((tag) => tag.trim())
      .filter(Boolean)
      .filter((tag) => semverPattern.test(tagToVersion(tag) ?? ''));
  } catch {
    return [];
  }
}

function getPreviousGlobalReleaseVersion(version, globalReleaseTags) {
  const previousVersion = (globalReleaseTags ?? getGitGlobalReleaseTags())
    .map(tagToVersion)
    .filter(Boolean)
    .filter((tagVersion) => isBeforeVersion(tagVersion, version))
    .sort(compareVersionsDesc)[0];

  return previousVersion ?? null;
}

export function parsePublishedPackages(publishedPackagesJson) {
  try {
    const publishedPackages = JSON.parse(publishedPackagesJson || '[]');

    return Array.isArray(publishedPackages) ? publishedPackages : [];
  } catch {
    return [];
  }
}

export function getGlobalReleaseVersion(publishedPackages) {
  return publishedPackages
    .map((publishedPackage) => publishedPackage?.version)
    .filter((version) => typeof version === 'string')
    .filter((version) => semverPattern.test(version))
    .sort(compareVersionsDesc)[0];
}

export async function getFullChangelog({
  globalReleaseTags,
  publishedPackages,
  releaseIndexFile = releaseIndexPath,
  version,
}) {
  const currentTag = `v${version}`;
  const previousGlobalVersion = getPreviousGlobalReleaseVersion(
    version,
    globalReleaseTags
  );
  const previousEntry = getPreviousReleaseIndexEntry(
    await readReleaseIndex(releaseIndexFile),
    version
  );

  if (
    previousGlobalVersion &&
    (!previousEntry?.version ||
      compareVersionsDesc(previousGlobalVersion, previousEntry.version) <= 0)
  ) {
    const previousGlobalTag = `v${previousGlobalVersion}`;

    return {
      label: `${previousGlobalTag}...${currentTag}`,
      url: compareUrl(previousGlobalTag, currentTag),
    };
  }

  const currentPackageTag = getPreferredPackageTag(publishedPackages, version);

  if (!currentPackageTag) return null;

  if (!previousEntry?.packageTag || !previousEntry?.tag) return null;

  return {
    label: `${previousEntry.tag}...${currentTag}`,
    url: compareUrl(previousEntry.packageTag, currentPackageTag),
  };
}

export function getPackageChangelogUrls({
  commitRef = 'main',
  publishedPackages,
  repoRootDirectory = repoRoot,
  workspacePackages,
}) {
  const changelogUrls = new Map();

  for (const publishedPackage of publishedPackages) {
    if (typeof publishedPackage?.name !== 'string') continue;

    const workspacePackage = workspacePackages.get(publishedPackage.name);

    if (!workspacePackage?.directory) continue;

    const packageDirectory = normalizePath(
      path.relative(repoRootDirectory, workspacePackage.directory)
    );

    if (!packageDirectory || packageDirectory.startsWith('..')) continue;

    changelogUrls.set(
      publishedPackage.name,
      `https://github.com/${repo}/blob/${commitRef}/${packageDirectory}/CHANGELOG.md`
    );
  }

  return changelogUrls;
}

export async function getWorkspacePackages(roots = packageRoots) {
  const workspacePackages = new Map();

  for (const root of roots) {
    let entries;

    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const directory = path.join(root, entry.name);
      const packageJson = await readPackageJson(directory);

      if (packageJson?.name) {
        workspacePackages.set(packageJson.name, {
          directory,
          packageJson,
        });
      }
    }
  }

  return workspacePackages;
}

function extractVersionSection(changelog, version) {
  const versionHeadingPattern = new RegExp(
    `^##\\s+${escapeRegExp(version)}(?:\\s|$).*`,
    'm'
  );
  const match = versionHeadingPattern.exec(changelog);

  if (!match) return null;

  const bodyStart = match.index + match[0].length;
  const rest = changelog.slice(bodyStart);
  const nextMatch = rest.match(nextVersionHeadingPattern);
  const bodyEnd =
    nextMatch?.index === undefined
      ? changelog.length
      : bodyStart + nextMatch.index;

  return changelog.slice(bodyStart, bodyEnd);
}

function extractReleaseTypeSections(content) {
  const matches = [...content.matchAll(releaseTypeHeadingPattern)];

  return matches
    .map((match, index) => {
      const bodyStart = match.index + match[0].length;
      const nextMatch = matches[index + 1];
      const bodyEnd = nextMatch?.index ?? content.length;
      const body = content.slice(bodyStart, bodyEnd).trim();

      if (!body) return null;

      return {
        body,
        type: match[1].toLowerCase(),
      };
    })
    .filter(Boolean)
    .sort((a, b) => compareReleaseTypes(a.type, b.type));
}

export function extractReleaseChanges(changelog, version) {
  const versionSection = extractVersionSection(changelog, version);

  if (!versionSection) return null;

  const sections = extractReleaseTypeSections(versionSection);

  if (sections.length === 0) return null;

  return {
    body: sections
      .map(
        (section) =>
          `### ${releaseTypeLabels[section.type]} Changes\n\n${section.body}`
      )
      .join('\n\n'),
    type: sections[0].type,
  };
}

export function appendPackageChangelogLink(sectionBody, changelogUrl) {
  const fullChangelogMatch = fullChangelogFooterPattern.exec(sectionBody);

  if (fullChangelogMatch) {
    const body = sectionBody.slice(0, fullChangelogMatch.index);
    const footer = sectionBody.slice(fullChangelogMatch.index);

    return `${appendPackageChangelogLink(body, changelogUrl)}${footer}`;
  }

  return `${sectionBody
    .replace(packageChangelogFooterPattern, '')
    .trimEnd()}\n\nFor detailed changes, see [\`CHANGELOG\`](${changelogUrl})`;
}

#!/usr/bin/env node

import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  filterMergedVersionPackagePullRequests,
  formatContributorList,
  githubBaseUrl,
  githubRepo,
  parseVersionPackagesPullRequest,
} from './sync-version-package-releases-parse.mjs';

const execFile = promisify(execFileCallback);
const ghExecOptions = { maxBuffer: 64 * 1024 * 1024 };
const defaultOutputPath = 'apps/www/src/generated/release-index.json';
const semverTagPattern = /^v/;
const excludedPrereleaseTagPattern = /^v?54\.0\.0-beta\./;

export function isExcludedReleaseTag(tag) {
  return typeof tag === 'string' && excludedPrereleaseTagPattern.test(tag);
}
const generatedFooterPattern =
  /\n*(?:For detailed changes, see \[`CHANGELOG`\]\([^)]+\)(?:\n\nThanks to [\s\S]*?)?(?:\n\nFull changelog: \[`[^`]+`\]\([^)]+\))?|\[`CHANGELOG`\]\([^)]+\)(?:\s+·\s+\[`[^`]+`\]\([^)]+\))?(?:\s+·\s+(?:Thanks to|By) [^\n]+)?|\[`v[^`]+`\]\([^)]+\)(?:\s+·\s+(?:Thanks to|By) [^\n]+)?)\s*$/;

function encodeTag(tag) {
  return encodeURIComponent(tag);
}

function getCompareUrl(fromTag, toTag) {
  return `${githubBaseUrl}/compare/${encodeTag(fromTag)}...${encodeTag(toTag)}`;
}

function getPackageReleaseUrl(tag) {
  if (!tag) return undefined;

  return `${githubBaseUrl}/releases/tag/${encodeTag(tag)}`;
}

function parseVersion(version) {
  const [core, prerelease = ''] = version
    .replace(semverTagPattern, '')
    .split('-');
  const parts = core.split('.').map(Number);

  while (parts.length < 3) {
    parts.push(0);
  }

  return { parts, prerelease };
}

function compareVersionsDesc(a, b) {
  const parsedA = parseVersion(a);
  const parsedB = parseVersion(b);

  for (let index = 0; index < 3; index++) {
    const delta = parsedB.parts[index] - parsedA.parts[index];

    if (delta !== 0) return delta;
  }

  if (parsedA.prerelease && !parsedB.prerelease) return 1;
  if (!parsedA.prerelease && parsedB.prerelease) return -1;

  return parsedB.prerelease.localeCompare(parsedA.prerelease, 'en', {
    numeric: true,
  });
}

function mergeReleaseLists(existingReleases, nextReleases) {
  const releasesByTag = new Map();

  for (const release of [...existingReleases, ...nextReleases]) {
    releasesByTag.set(release.tag, release);
  }

  return [...releasesByTag.values()].sort((a, b) =>
    compareVersionsDesc(a.tag, b.tag)
  );
}

function getReleaseContentWithFooter({
  changelogLabel,
  content,
  contributors = [],
  detailedChangesUrl,
  fullChangelogUrl,
}) {
  const footer = [
    detailedChangesUrl ? `[\`CHANGELOG\`](${detailedChangesUrl})` : undefined,
    `[\`${changelogLabel}\`](${fullChangelogUrl})`,
    contributors.length > 0
      ? `By ${formatContributorList(contributors)}`
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return [content.replace(generatedFooterPattern, '').trim(), footer].join(
    '\n\n'
  );
}

function getExistingReleaseTagUrl(release) {
  if (!release?.tag) return undefined;

  const releaseTagUrl = `${githubBaseUrl}/releases/tag/${encodeTag(release.tag)}`;

  return release.url === releaseTagUrl ? releaseTagUrl : undefined;
}

export function mergeReleases(
  existingReleases,
  nextReleases,
  { releaseUrlsByTag = new Map() } = {}
) {
  const releases = mergeReleaseLists(
    existingReleases.filter((release) => !isExcludedReleaseTag(release.tag)),
    nextReleases.filter((release) => !isExcludedReleaseTag(release.tag))
  );

  return releases.map((release, index) => {
    const previousRelease = releases[index + 1];
    const releaseUrl =
      releaseUrlsByTag.get(release.tag) ?? getExistingReleaseTagUrl(release);
    const previousReleaseUrl = previousRelease
      ? (releaseUrlsByTag.get(previousRelease.tag) ??
        getExistingReleaseTagUrl(previousRelease))
      : undefined;
    const url =
      releaseUrl ??
      release.versionPackagePrUrl ??
      getPackageReleaseUrl(release.packageTag);
    const fullChangelogUrl =
      previousRelease?.tag && releaseUrl && previousReleaseUrl
        ? getCompareUrl(previousRelease.tag, release.tag)
        : previousRelease?.packageTag && release.packageTag
          ? getCompareUrl(previousRelease.packageTag, release.packageTag)
          : url;
    const changelogLabel = previousRelease
      ? `${previousRelease.tag}...${release.tag}`
      : release.tag;

    return {
      ...release,
      content: getReleaseContentWithFooter({
        changelogLabel,
        content: release.content,
        contributors: release.contributors,
        detailedChangesUrl: releaseUrl
          ? undefined
          : (release.versionPackagePrUrl ?? url),
        fullChangelogUrl,
      }),
      url,
    };
  });
}

function filterReleasesFromVersion(releases, fromVersion) {
  if (!fromVersion) return releases;

  return releases.filter(
    (release) => compareVersionsDesc(release.tag, fromVersion) <= 0
  );
}

function parseArgs(args) {
  const options = {
    fromVersion: undefined,
    limit: 20,
    output: defaultOutputPath,
    pullRequestNumber: undefined,
  };

  let index = 0;

  while (index < args.length) {
    const arg = args[index];

    if (arg === '--latest') {
      options.limit = Number(args[index + 1] ?? options.limit);
      index += 2;
    } else if (arg === '--from') {
      options.fromVersion = args[index + 1];
      index += 2;
    } else if (arg === '--output') {
      options.output = args[index + 1] ?? options.output;
      index += 2;
    } else if (arg === '--pr') {
      options.pullRequestNumber = Number(args[index + 1]);
      index += 2;
    } else {
      index += 1;
    }
  }

  return options;
}

async function readPullRequest(number) {
  const { stdout } = await execFile(
    'gh',
    [
      'pr',
      'view',
      String(number),
      '--repo',
      githubRepo,
      '--json',
      'number,title,body,createdAt,mergedAt,mergeCommit,updatedAt,url',
    ],
    ghExecOptions
  );

  return JSON.parse(stdout);
}

async function readLatestPullRequests(limit) {
  const { stdout } = await execFile(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      githubRepo,
      '--state',
      'merged',
      '--search',
      '"[Release] Version packages"',
      '--json',
      'number,title,body,createdAt,mergedAt,mergeCommit,updatedAt,url',
      '--limit',
      String(limit),
    ],
    ghExecOptions
  );

  return filterMergedVersionPackagePullRequests(JSON.parse(stdout));
}

async function readGitHubReleaseUrls(tags) {
  if (tags.length === 0) return new Map();

  try {
    const args = [
      'release',
      'list',
      '--repo',
      githubRepo,
      '--limit',
      String(Math.max(tags.length, 30)),
      '--json',
      'tagName',
    ];

    if (tags.every((tag) => !parseVersion(tag).prerelease)) {
      args.push('--exclude-pre-releases');
    }

    const { stdout } = await execFile('gh', args, ghExecOptions);
    const requestedTags = new Set(tags);

    return new Map(
      JSON.parse(stdout)
        .filter((release) => requestedTags.has(release.tagName))
        .map((release) => [
          release.tagName,
          `${githubBaseUrl}/releases/tag/${encodeTag(release.tagName)}`,
        ])
    );
  } catch {
    return new Map();
  }
}

async function readExistingReleases(outputPath) {
  try {
    return JSON.parse(await readFile(outputPath, 'utf-8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeReleaseIndex(outputPath, releases) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(releases, null, 2)}\n`);
}

async function main(args) {
  const options = parseArgs(args);
  const existingReleases = await readExistingReleases(options.output);
  const pullRequests =
    options.pullRequestNumber !== undefined
      ? [await readPullRequest(options.pullRequestNumber)]
      : await readLatestPullRequests(options.limit);
  const parsedReleases = pullRequests
    .flatMap((pullRequest) => parseVersionPackagesPullRequest(pullRequest))
    .filter((release) => !isExcludedReleaseTag(release.tag));
  const filteredExistingReleases = existingReleases.filter(
    (release) => !isExcludedReleaseTag(release.tag)
  );
  const releaseUrlsByTag = await readGitHubReleaseUrls(
    mergeReleaseLists(filteredExistingReleases, parsedReleases).map(
      (release) => release.tag
    )
  );
  const releases = filterReleasesFromVersion(
    mergeReleases(filteredExistingReleases, parsedReleases, {
      releaseUrlsByTag,
    }),
    options.fromVersion
  );

  await writeReleaseIndex(options.output, releases);

  console.log(`Synced ${releases.length} release entries to ${options.output}`);
}

function isMainModule() {
  return (
    !!process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isMainModule()) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error?.message ?? error);
    process.exit(1);
  }
}

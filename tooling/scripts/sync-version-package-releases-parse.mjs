export const githubRepo = 'udecode/plate';
export const githubBaseUrl = `https://github.com/${githubRepo}`;

const versionPackagesTitlePattern =
  /^\[Release\] Version packages(?: \([^)]+\))?$/i;
const packageReleaseHeadingPattern =
  /^##\s+(?<packageName>.+)@(?<version>\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)[^\S\r\n]*$/gm;
const releaseTypeHeadingPattern =
  /^###\s+(Major|Minor|Patch) Changes[^\S\r\n]*$/gm;
const releaseSectionHeadingPattern =
  /^###\s+(?<type>Major|Minor|Patch) Changes[^\S\r\n]*$/gm;
const releaseIntroPattern = /^#\s+Releases[^\S\r\n]*$/m;
const listIndentPattern = /^-\s{3}/gm;
const continuationLinePattern = /^\s{2,}\S/;
const changesetChangeLinePattern =
  /^-\s+\[(?<changeLabel>#\d+|`[0-9a-f]{7,40}`)\]\((?<changeUrl>[^)]+)\)\s+by\s+\[(?<username>@[A-Za-z0-9-]+(?:\\?\[bot\\?\])?)\]\((?<userUrl>[^)]+)\)\s+[–-]\s*(?<summary>.*)$/;
const leadingIndentPattern = /^\s*/;
const nestedListIndentPattern = /^(\s*)-\s{3}/;
const releaseTypes = ['major', 'minor', 'patch'];
const releaseHeadingLabels = {
  Major: 'Breaking Changes',
  Minor: 'Features',
  Patch: 'Bug Fixes',
};

function formatDate(value) {
  if (!value) return new Date().toISOString().slice(0, 10);

  return new Date(value).toISOString().slice(0, 10);
}

function getPackageDirectory(packageName) {
  if (packageName === 'platejs') return 'packages/platejs';

  if (packageName.startsWith('@platejs/')) {
    return `packages/${packageName.slice('@platejs/'.length)}`;
  }

  if (packageName.startsWith('@udecode/')) {
    const name = packageName.slice('@udecode/'.length);

    if (name.startsWith('plate-')) {
      return `packages/${name.slice('plate-'.length)}`;
    }
  }

  return undefined;
}

function getPackageChangelogUrl(packageName, commitRef) {
  const directory = getPackageDirectory(packageName);

  if (!directory) return undefined;

  return `${githubBaseUrl}/blob/${commitRef}/${directory}/CHANGELOG.md`;
}

function getPackageTag(packageChange) {
  return `${packageChange.packageName}@${packageChange.version}`;
}

function getReleaseType(packageChanges) {
  return packageChanges
    .flatMap((packageChange) =>
      [...packageChange.body.matchAll(releaseTypeHeadingPattern)].map((match) =>
        match[1].toLowerCase()
      )
    )
    .sort((a, b) => releaseTypes.indexOf(a) - releaseTypes.indexOf(b))[0];
}

function normalizePackageBody(body) {
  return body
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replace(listIndentPattern, '- ')
    .trim();
}

export function formatContributorList(contributors) {
  return contributors
    .map((contributor) => `[${contributor.username}](${contributor.url})`)
    .join(', ');
}

function collectChangeContributor(match, contributorsByUsername) {
  const { username, userUrl } = match.groups;

  if (!contributorsByUsername.has(username)) {
    contributorsByUsername.set(username, { url: userUrl, username });
  }
}

function formatWrapperContinuationLines(lines) {
  const [indent] = leadingIndentPattern.exec(lines[0]);

  return lines.map((line) =>
    (line.startsWith(indent)
      ? line.slice(indent.length)
      : line.trimStart()
    ).replace(nestedListIndentPattern, '$1- ')
  );
}

function formatWrapperOnlyChangeLines(match, continuationLines) {
  const [firstLine, ...restLines] = continuationLines;
  const changeLink = `([${match.groups.changeLabel}](${match.groups.changeUrl}))`;

  if (!firstLine) return restLines;

  const firstLineWithLink = firstLine.startsWith('- ')
    ? `${firstLine} ${changeLink}`
    : `- ${firstLine} ${changeLink}`;

  return [firstLineWithLink, ...restLines];
}

function formatChangeLine(line, contributorsByUsername) {
  const match = changesetChangeLinePattern.exec(line);

  if (!match) return line;

  const { changeLabel, changeUrl, summary } = match.groups;

  collectChangeContributor(match, contributorsByUsername);

  return `- ${summary.trim()} ([${changeLabel}](${changeUrl}))`;
}

function formatChangeLines(body, contributorsByUsername) {
  const lines = normalizePackageBody(body).split('\n');
  const formattedLines = [];

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const match = changesetChangeLinePattern.exec(line);

    if (!match) {
      formattedLines.push(line);
      continue;
    }

    collectChangeContributor(match, contributorsByUsername);

    if (!match.groups.summary.trim()) {
      const continuationLines = [];

      while ((lines[index + 1] ?? '').trim() === '') {
        index += 1;
      }

      while (continuationLinePattern.test(lines[index + 1] ?? '')) {
        index += 1;
        continuationLines.push(lines[index]);
      }

      if (continuationLines.length > 0) {
        formattedLines.push(
          ...formatWrapperOnlyChangeLines(
            match,
            formatWrapperContinuationLines(continuationLines)
          )
        );
      }

      continue;
    }

    const summaryParts = [match.groups.summary.trim()];

    while (continuationLinePattern.test(lines[index + 1] ?? '')) {
      index += 1;
      summaryParts.push(lines[index].trim());
    }

    formattedLines.push(
      formatChangeLine(
        line.replace(match.groups.summary, () => summaryParts.join(' ')),
        contributorsByUsername
      )
    );
  }

  return formattedLines.join('\n').trim();
}

function formatReleaseSectionHeading(type) {
  if (!type) return 'Changes';

  return releaseHeadingLabels[type] ?? `${type} Changes`;
}

function compileReleaseSection(section, contributorsByUsername) {
  const body = formatChangeLines(section.body, contributorsByUsername);

  if (!body) return '';

  return [`### ${formatReleaseSectionHeading(section.type)}`, '', body].join(
    '\n'
  );
}

function parseReleaseSections(body) {
  const matches = [...body.matchAll(releaseSectionHeadingPattern)];

  if (matches.length === 0) {
    return [{ body, type: undefined }];
  }

  return matches.map((match, index) => {
    const bodyStart = match.index + match[0].length;
    const nextMatch = matches[index + 1];
    const bodyEnd = nextMatch?.index ?? body.length;

    return {
      body: body.slice(bodyStart, bodyEnd).trim(),
      type: match.groups.type,
    };
  });
}

function compilePackageChange(packageChange, contributorsByUsername) {
  const sections = parseReleaseSections(packageChange.body);
  const content = sections
    .map((section) => compileReleaseSection(section, contributorsByUsername))
    .filter(Boolean)
    .join('\n\n');

  if (!content) return '';

  return [`\`${packageChange.packageName}\``, '', content].join('\n').trim();
}

function compileReleaseContent(packageChanges) {
  const contributorsByUsername = new Map();
  const content = packageChanges
    .map((packageChange) =>
      compilePackageChange(packageChange, contributorsByUsername)
    )
    .filter(Boolean)
    .join('\n\n');

  return {
    content,
    contributors: [...contributorsByUsername.values()],
  };
}

function extractReleasesBody(body) {
  const match = releaseIntroPattern.exec(body);

  return match ? body.slice(match.index + match[0].length) : body;
}

function parsePackageChanges(body) {
  const matches = [...body.matchAll(packageReleaseHeadingPattern)];

  return matches.map((match, index) => {
    const bodyStart = match.index + match[0].length;
    const nextMatch = matches[index + 1];
    const bodyEnd = nextMatch?.index ?? body.length;

    return {
      body: body.slice(bodyStart, bodyEnd).trim(),
      packageName: match.groups.packageName,
      version: match.groups.version,
    };
  });
}

function groupPackageChangesByVersion(packageChanges) {
  const packageChangesByVersion = new Map();

  for (const packageChange of packageChanges) {
    const versionPackageChanges =
      packageChangesByVersion.get(packageChange.version) ?? [];

    versionPackageChanges.push(packageChange);
    packageChangesByVersion.set(packageChange.version, versionPackageChanges);
  }

  return packageChangesByVersion;
}

function compileVersionPackageRelease({
  packageChanges,
  pullRequest,
  version,
}) {
  const selectedPackage =
    packageChanges.find(
      (packageChange) => packageChange.packageName === 'platejs'
    ) ?? packageChanges[0];
  const selectedTag = getPackageTag(selectedPackage);
  const { content, contributors } = compileReleaseContent(packageChanges);

  return {
    changelogUrl: getPackageChangelogUrl(
      selectedPackage.packageName,
      pullRequest.mergeCommit?.oid ?? 'main'
    ),
    content,
    contributors,
    date: formatDate(
      pullRequest.mergedAt ?? pullRequest.updatedAt ?? pullRequest.createdAt
    ),
    packageTag: selectedTag,
    tag: `v${version}`,
    title: `v${version}`,
    type: getReleaseType(packageChanges),
    versionPackagePrUrl: pullRequest.url,
  };
}

function isVersionPackagesPullRequest(pullRequest) {
  return versionPackagesTitlePattern.test(pullRequest?.title ?? '');
}

export function filterMergedVersionPackagePullRequests(pullRequests) {
  return pullRequests.filter(
    (pullRequest) =>
      isVersionPackagesPullRequest(pullRequest) && pullRequest.mergedAt
  );
}

export function parseVersionPackagesPullRequest(pullRequest) {
  if (!isVersionPackagesPullRequest(pullRequest)) return [];

  const releasesBody = extractReleasesBody(pullRequest.body ?? '');
  const packageChanges = parsePackageChanges(releasesBody);

  if (packageChanges.length === 0) return [];

  return [...groupPackageChangesByVersion(packageChanges).entries()].map(
    ([version, sameVersionPackageChanges]) =>
      compileVersionPackageRelease({
        packageChanges: sameVersionPackageChanges,
        pullRequest,
        version,
      })
  );
}

const semverPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const numericIdentifierPattern = /^\d+$/;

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

export function compareSemver(left, right) {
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

export function isPrereleaseVersion(version) {
  return !!parseSemver(version)?.pre;
}

export function parseChangelog(content) {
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

export function isStableChangelogSection(section) {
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

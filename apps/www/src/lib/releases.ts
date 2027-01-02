export type ReleaseIndexRelease = {
  content: string;
  contributors: Array<{ url: string; username: string }>;
  date: string;
  packageTag?: string;
  tag: string;
  title: string;
  url: string;
  versionPackagePrUrl: string;
};

export type ReleaseMajorGroup<
  TRelease extends Pick<ReleaseIndexRelease, 'tag'> = ReleaseIndexRelease,
> = {
  major: string;
  releases: TRelease[];
};

export const GITHUB_RELEASES_URL = 'https://github.com/udecode/plate/releases';
export const INITIAL_RELEASE_COUNT = 20;
export const NUMBER_OF_CURRENT_RELEASE_MAJORS = 1;

const releaseDateFormatter = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});

const releaseMajorPattern = /^v?(\d+)(?:\.|$)/;
const releaseFooterPattern = /\n*\[`(?:CHANGELOG|v[^`]+)`\]\([^)]+\)[^\n]*$/;
const compareUrlPattern = /\]\((https:\/\/[^)]+\/compare\/[^)]+)\)/;
const patchHeadingPattern = /^### Bug Fixes\n+/gm;
const releaseHeadingPattern = /^### .+$/gm;

export function formatReleaseDate(date: string) {
  return releaseDateFormatter.format(new Date(date));
}

export function getCurrentReleaseMajorGroups(
  releases: ReleaseIndexRelease[],
  count = NUMBER_OF_CURRENT_RELEASE_MAJORS
) {
  return getReleaseMajorGroups(releases).slice(0, count);
}

export function getReleaseAnchor(release: Pick<ReleaseIndexRelease, 'tag'>) {
  const slug = release.tag
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/(^-|-$)/g, '');

  return `release-${slug || 'item'}`;
}

export function getReleaseMajor(
  release: Pick<ReleaseIndexRelease, 'tag'>
): string | undefined {
  return releaseMajorPattern.exec(release.tag)?.[1];
}

/**
 * Splits generated release content into its notes and compare link, and drops
 * the "Bug Fixes" headings from a release that has no other kind of change.
 */
export function getReleaseNotes({
  content,
}: Pick<ReleaseIndexRelease, 'content'>) {
  const footer = releaseFooterPattern.exec(content)?.[0] ?? '';
  const notes = content.slice(0, content.length - footer.length);
  const headings = notes.match(releaseHeadingPattern) ?? [];

  return {
    compareUrl: compareUrlPattern.exec(footer)?.[1],
    notes: headings.every((heading) => heading === '### Bug Fixes')
      ? notes.replace(patchHeadingPattern, '')
      : notes,
  };
}

export function renderReleaseIndexMarkdown(
  releases: ReadonlyArray<Pick<ReleaseIndexRelease, 'date' | 'tag' | 'url'>>
) {
  return [
    ...releases
      .slice(0, INITIAL_RELEASE_COUNT)
      .map(({ date, tag, url }) => `- [${tag}](${url}) (${date})`),
    '',
    `[All releases on GitHub](${GITHUB_RELEASES_URL})`,
  ].join('\n');
}

export function getReleaseMajorGroups<
  TRelease extends Pick<ReleaseIndexRelease, 'tag'>,
>(releases: TRelease[]): Array<ReleaseMajorGroup<TRelease>> {
  const groupsByMajor = new Map<string, TRelease[]>();

  for (const release of releases) {
    const major = getReleaseMajor(release);

    if (!major) continue;

    groupsByMajor.set(major, [...(groupsByMajor.get(major) ?? []), release]);
  }

  return [...groupsByMajor.entries()].map(([major, majorReleases]) => ({
    major,
    releases: majorReleases,
  }));
}

export function getReleaseMajorPath(major: string) {
  return `/docs/releases/${major}` as const;
}

export function getOlderReleaseMajorGroups(
  releases: ReleaseIndexRelease[],
  currentMajorCount = NUMBER_OF_CURRENT_RELEASE_MAJORS
) {
  return getReleaseMajorGroups(releases).slice(currentMajorCount);
}

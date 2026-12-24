import type { Metadata } from 'next';

import Link from 'next/link';

import releaseIndexData from '@/generated/release-index.json';
import { createOgImageUrl } from '@/lib/og-signature';
import { getPlateUiReleaseChanges } from '@/lib/plate-ui-release-changes';
import {
  formatReleaseDate,
  getCurrentReleaseMajorGroups,
  getOlderReleaseMajorGroups,
  getReleaseMajorPath,
  GITHUB_RELEASES_URL,
  type ReleaseMajorGroup,
  type ReleaseIndexRelease,
} from '@/lib/releases';
import { ReleasePageContent } from './release-page-content';

const title = 'Releases';
const description = 'Package release notes and Plate UI registry updates.';
const ogImage = createOgImageUrl(title, description);
const releases = releaseIndexData as ReleaseIndexRelease[];
const currentMajorGroups = getCurrentReleaseMajorGroups(releases);
const olderMajorGroups = getOlderReleaseMajorGroups(releases);
const currentReleases = currentMajorGroups.flatMap((group) => group.releases);
const { byTag, untagged } = getPlateUiReleaseChanges();
const plateUiChanges = [
  ...untagged,
  ...currentReleases.flatMap(({ tag }) => byTag[tag] ?? []),
].sort((a, b) => b.date.localeCompare(a.date));

export const metadata: Metadata = {
  description,
  openGraph: {
    images: [{ url: ogImage }],
    title,
    type: 'article',
    url: '/docs/releases',
  },
  title,
  twitter: {
    card: 'summary_large_image',
    images: [{ url: ogImage }],
  },
};

export default function ReleasesPage() {
  return (
    <ReleasePageContent
      after={<OlderReleases groups={olderMajorGroups} />}
      description={description}
      plateUiChanges={plateUiChanges}
      releases={currentReleases}
      title={title}
    />
  );
}

function OlderReleases({
  groups,
}: {
  groups: ReleaseMajorGroup[];
}) {
  return (
    <section className="not-prose mt-12 border-border/70 border-t pt-8">
      <h2 className="font-semibold text-xl tracking-tight">Older releases</h2>
      <div className="mt-4 grid auto-rows-fr grid-cols-2 gap-3 md:grid-cols-3">
        {groups.map((group) => (
          <Link
            key={group.major}
            className="flex flex-col rounded-md bg-surface px-4 py-3 text-surface-foreground no-underline transition-colors hover:bg-surface/80"
            href={getReleaseMajorPath(group.major)}
          >
            <span className="font-medium text-sm">v{group.major}</span>
            <span className="mt-1 flex flex-wrap gap-x-1 text-muted-foreground text-xs tabular-nums">
              <span className="whitespace-nowrap">
                {formatReleaseDate(group.releases.at(-1)?.date ?? '')}
              </span>
              <span>to</span>
              <span className="whitespace-nowrap">
                {formatReleaseDate(group.releases[0]?.date ?? '')}
              </span>
            </span>
          </Link>
        ))}
        <a
          className="flex flex-col rounded-md bg-surface px-4 py-3 text-surface-foreground no-underline transition-colors hover:bg-surface/80"
          href={GITHUB_RELEASES_URL}
          rel="noreferrer"
          target="_blank"
        >
          <span className="font-medium text-sm">v48 and earlier</span>
          <span className="mt-1 text-muted-foreground text-xs">
            All releases on GitHub
          </span>
        </a>
      </div>
    </section>
  );
}

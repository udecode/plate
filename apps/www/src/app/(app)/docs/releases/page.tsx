import type { Metadata } from 'next';

import { ArrowRightIcon, ArrowUpRightIcon } from 'lucide-react';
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
import { cn } from '@/lib/utils';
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

const olderReleaseClassName =
  'group flex flex-col rounded-lg border px-4 py-3 text-foreground no-underline outline-none transition-colors hover:border-foreground/20 hover:bg-surface focus-visible:ring-[3px] focus-visible:ring-ring/50';

const olderReleaseIconClassName =
  'size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground';

function OlderReleases({
  groups,
}: {
  groups: ReleaseMajorGroup[];
}) {
  return (
    <section className="not-prose mt-12 border-border/70 border-t pt-8">
      <h2 className="font-semibold text-xl tracking-tight">Older releases</h2>
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {groups.map((group) => (
          <Link
            key={group.major}
            className={olderReleaseClassName}
            href={getReleaseMajorPath(group.major)}
          >
            <span className="flex items-center justify-between gap-2 font-medium text-sm tabular-nums">
              v{group.major}
              <ArrowRightIcon
                aria-hidden
                className={olderReleaseIconClassName}
              />
            </span>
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
          className={cn(
            olderReleaseClassName,
            'col-span-full flex-row items-center justify-between gap-3 text-sm'
          )}
          href={GITHUB_RELEASES_URL}
          rel="noreferrer"
          target="_blank"
        >
          <span>
            <span className="font-medium">v48 and earlier</span>{' '}
            <span className="text-muted-foreground">on GitHub</span>
          </span>
          <ArrowUpRightIcon aria-hidden className={olderReleaseIconClassName} />
        </a>
      </div>
    </section>
  );
}

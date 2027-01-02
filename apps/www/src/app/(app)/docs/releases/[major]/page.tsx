import type { Metadata } from 'next';

import { notFound } from 'next/navigation';

import releaseIndexData from '@/generated/release-index.json';
import { createOgImageUrl } from '@/lib/og-signature';
import { getPlateUiReleaseChanges } from '@/lib/plate-ui-release-changes';
import {
  getOlderReleaseMajorGroups,
  type ReleaseIndexRelease,
} from '@/lib/releases';
import { ReleasePageContent } from '../release-page-content';


const releases = releaseIndexData as ReleaseIndexRelease[];
const olderMajorGroups = getOlderReleaseMajorGroups(releases);
const plateUiChangesByTag = getPlateUiReleaseChanges().byTag;

export function generateStaticParams() {
  return olderMajorGroups.map((group) => ({
    major: group.major,
  }));
}

export async function generateMetadata({
  params,
}: ({
  params: Promise<{
    major: string;
  }>;
})): Promise<Metadata> {
  const { major } = await params;
  const group = getOlderMajorGroup(major);

  if (!group) return {};

  const title = `v${group.major} Releases`;
  const description = getReleaseMajorDescription(group.major);
  const ogImage = createOgImageUrl(title, description);

  return {
    description,
    openGraph: {
      images: [{ url: ogImage }],
      title,
      type: 'article',
      url: `/docs/releases/${group.major}`,
    },
    title,
    twitter: {
      card: 'summary_large_image',
      images: [{ url: ogImage }],
    },
  };
}

export default async function ReleaseMajorPage({
  params,
}: ({
  params: Promise<{
    major: string;
  }>;
})) {
  const { major } = await params;
  const group = getOlderMajorGroup(major);

  if (!group) notFound();

  return (
    <ReleasePageContent
      archive={{ latestTag: releases[0]?.tag, major: group.major }}
      description={getReleaseMajorDescription(group.major)}
      plateUiChanges={group.releases.flatMap(
        ({ tag }) => plateUiChangesByTag[tag] ?? []
      )}
      releases={group.releases}
      title={`v${group.major} Releases`}
    />
  );
}

function getReleaseMajorDescription(major: string) {
  return `Package release notes and Plate UI registry updates for v${major}.`;
}

function getOlderMajorGroup(major: string) {
  return olderMajorGroups.find((group) => group.major === major);
}

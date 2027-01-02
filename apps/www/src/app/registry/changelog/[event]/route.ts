import { NextResponse } from 'next/server';

import {
  getRegistryChangelogEvent,
  getRegistryChangelogIndex,
} from '@/lib/registry-changelog';

export function generateStaticParams() {
  const latest = getRegistryChangelogIndex().events[0];

  return latest ? [{ event: `${latest.id}.json` }] : [];
}

export async function GET(
  _: Request,
  { params }: { params: Promise<{ event: string }> }
) {
  const { event } = await params;
  const changelogEvent = getRegistryChangelogEvent(event);

  if (!changelogEvent) {
    return NextResponse.json(
      { error: `Unknown registry changelog event: ${event}` },
      {
        headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' },
        status: 404,
      }
    );
  }

  return NextResponse.json(changelogEvent, {
    headers: {
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}

import { NextResponse } from 'next/server';

import { getRegistryChangelogIndex } from '@/lib/registry-changelog';

export function GET() {
  return NextResponse.json(getRegistryChangelogIndex(), {
    headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' },
  });
}

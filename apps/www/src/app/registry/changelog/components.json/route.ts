import { NextResponse } from 'next/server';

import { getRegistryChangelogComponents } from '@/lib/registry-changelog';

export function GET() {
  return NextResponse.json(getRegistryChangelogComponents(), {
    headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' },
  });
}

import { NextResponse } from 'next/server';

import { plateRegistryDirectory } from '@/lib/plate-registry-config';

export function GET() {
  return NextResponse.json(plateRegistryDirectory, {
    headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' },
  });
}

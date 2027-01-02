import { NextResponse } from 'next/server';

import { getWellKnownSkillsIndex } from '@/lib/well-known-skills';

export function GET() {
  return NextResponse.json(getWellKnownSkillsIndex(), {
    headers: {
      'Cache-Control': 'public, max-age=300',
    },
  });
}

import { notFound } from 'next/navigation';
import { type NextRequest, NextResponse } from 'next/server';

import { readWellKnownSkillFile } from '@/lib/well-known-skills';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path: segments } = await params;
  const content = readWellKnownSkillFile(segments);

  if (content === null) {
    notFound();
  }

  return new NextResponse(content, {
    headers: {
      'Cache-Control': 'public, max-age=300',
      'Content-Type': 'text/markdown; charset=utf-8',
    },
  });
}

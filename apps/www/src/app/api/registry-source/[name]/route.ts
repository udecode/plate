import { NextResponse } from 'next/server';
import { z } from 'zod';

import { highlightFiles } from '@/lib/highlight-code';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { getRegistryItem } from '@/lib/rehype-utils';
import { getAllAppPreviewNames, isAppPreview } from '@/previews';
import { readAppPreviewFiles } from '@/previews/source';

const registry = getRegistryMetadata();
const validRegistryNames = new Set(registry.items.map(({ name }) => name));

const ParamsSchema = z.object({
  name: z.string().min(1, 'Name parameter is required'),
});

export function generateStaticParams() {
  return [
    ...registry.items.map(({ name }) => ({ name })),
    ...getAllAppPreviewNames().map((name) => ({ name })),
  ];
}

export async function GET(
  _: Request,
  { params }: { params: Promise<{ name: string }> }
) {
  let requestedName = '';

  try {
    const resolvedParams = await params;
    requestedName = resolvedParams.name ?? '';
    const { name } = ParamsSchema.parse({ name: resolvedParams.name });

    if (!validRegistryNames.has(name) && !isAppPreview(name)) {
      return NextResponse.json(
        { error: 'Registry item not found', files: null },
        {
          headers: { 'Cache-Control': 'public, s-maxage=300' },
          status: 404,
        }
      );
    }

    const item = validRegistryNames.has(name)
      ? await getRegistryItem(name)
      : null;
    const files = validRegistryNames.has(name)
      ? item?.files
      : await readAppPreviewFiles(name);

    if (!files) {
      return NextResponse.json(
        { error: 'Registry item not found', files: null },
        {
          headers: { 'Cache-Control': 'public, s-maxage=300' },
          status: 404,
        }
      );
    }

    const highlightedFiles = await highlightFiles(files);

    return NextResponse.json(
      {
        files: highlightedFiles,
      },
      {
        headers: {
          'Cache-Control': 'public, max-age=3600, s-maxage=86400',
        },
      }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error(
        'Failed to get registry source files:',
        requestedName,
        error.issues[0].message
      );

      return NextResponse.json(
        { error: error.issues[0].message },
        { status: 400 }
      );
    }

    console.error('Failed to get registry source files:', requestedName, error);

    return NextResponse.json(
      { error: `Failed to get registry source files: ${requestedName}` },
      { status: 500 }
    );
  }
}

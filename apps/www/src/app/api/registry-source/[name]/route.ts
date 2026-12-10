import { NextResponse } from 'next/server';
import { z } from 'zod';

import { highlightFiles } from '@/lib/highlight-code';
import {
  getAllRegistrySourceNames,
  getFullHighlightedRegistryFiles,
  getRegistrySourceFiles,
  hasRegistrySource,
  type HighlightedRegistryFile,
} from '@/lib/registry-source-cache';

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=3600, s-maxage=86400',
};

const ParamsSchema = z.object({
  name: z.string().min(1, 'Name parameter is required'),
});

export function generateStaticParams() {
  return getAllRegistrySourceNames().map((name) => ({ name }));
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ name: string }> }
) {
  let requestedName = '';

  try {
    const resolvedParams = await params;
    requestedName = resolvedParams.name ?? '';
    const { name } = ParamsSchema.parse({ name: resolvedParams.name });

    if (!hasRegistrySource(name)) {
      return NextResponse.json(
        { error: 'Registry item not found', files: null },
        {
          headers: { 'Cache-Control': 'public, s-maxage=300' },
          status: 404,
        }
      );
    }

    const files = await getRegistrySourceFiles(name);

    if (!files) {
      return NextResponse.json(
        { error: 'Registry item not found', files: null },
        {
          headers: { 'Cache-Control': 'public, s-maxage=300' },
          status: 404,
        }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedFile = searchParams.get('file');

    if (requestedFile) {
      const match = files.find(
        (item) => item.path === requestedFile || item.target === requestedFile
      );

      if (!match) {
        return NextResponse.json(
          { error: 'Source file not found', file: null },
          {
            headers: { 'Cache-Control': 'public, s-maxage=300' },
            status: 404,
          }
        );
      }

      const highlighted = await highlightFiles([match]);

      return NextResponse.json(
        { file: highlighted?.[0] ?? null },
        { headers: CACHE_HEADERS }
      );
    }

    if (searchParams.get('lazy') === '1') {
      if (files.length === 0) {
        return NextResponse.json({ files: [] }, { headers: CACHE_HEADERS });
      }

      const [entry] = (await highlightFiles([files[0]])) ?? [];
      const lazyFiles: HighlightedRegistryFile[] = [
        ...(entry ? [entry] : []),
        ...files.slice(1).map((file) => ({
          ...file,
          highlightedContent: '',
        })),
      ];

      return NextResponse.json(
        { files: lazyFiles },
        { headers: CACHE_HEADERS }
      );
    }

    const highlightedFiles = await getFullHighlightedRegistryFiles(name, files);

    return NextResponse.json(
      { files: highlightedFiles },
      { headers: CACHE_HEADERS }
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

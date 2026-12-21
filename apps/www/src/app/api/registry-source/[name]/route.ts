import { NextResponse } from 'next/server';
import { z } from 'zod';

import {
  getAllRegistrySourceNames,
  getFullHighlightedRegistryFiles,
  getRegistrySourceFiles,
  getSingleHighlightedRegistryFile,
  hasRegistrySource,
  type HighlightedRegistryFile,
} from '@/lib/registry-source-cache';

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=3600, s-maxage=86400',
};

const ALLOWED_QUERY_KEYS = new Set(['file', 'lazy']);

const ParamsSchema = z.object({
  name: z.string().min(1, 'Name parameter is required'),
});

export function generateStaticParams() {
  if (
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.PLATE_WWW_BROWSER_PROD === '1'
  ) {
    return [{ name: 'editor-basic' }];
  }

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
    for (const key of searchParams.keys()) {
      if (!ALLOWED_QUERY_KEYS.has(key)) {
        return NextResponse.json(
          { error: 'Unsupported query parameter' },
          {
            headers: { 'Cache-Control': 'public, s-maxage=300' },
            status: 400,
          }
        );
      }
    }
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

      const highlighted = await getSingleHighlightedRegistryFile(
        `${name}\0${match.target ?? match.path}`,
        match
      );

      return NextResponse.json(
        { file: highlighted },
        { headers: CACHE_HEADERS }
      );
    }

    if (searchParams.get('lazy') === '1') {
      if (files.length === 0) {
        return NextResponse.json({ files: [] }, { headers: CACHE_HEADERS });
      }

      const entry = await getSingleHighlightedRegistryFile(
        `${name}\0${files[0].target ?? files[0].path}`,
        files[0]
      );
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

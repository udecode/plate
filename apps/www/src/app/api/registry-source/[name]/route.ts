import { NextResponse } from 'next/server';
import { z } from 'zod';

import { FORBIDDEN_CACHE_BYPASS_HEADERS } from '@/lib/ai-route-guard';
import {
  getRegistrySourceFiles,
  getSingleHighlightedRegistryFile,
  hasRegistrySource,
  type HighlightedRegistryFile,
} from '@/lib/registry-source-cache';

export const maxDuration = 10;

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=3600, s-maxage=86400',
};
const ALLOWED_QUERY_KEYS = new Set(['file', 'lazy']);
const MAX_FILE_QUERY_LENGTH = 256;

const ParamsSchema = z.object({
  name: z.string().min(1, 'Name parameter is required'),
});

type ParsedRegistryQuery =
  | { kind: 'file'; path: string }
  | { kind: 'invalid'; error: string }
  | { kind: 'lazy' };

function parseRegistrySourceQuery(request: Request): ParsedRegistryQuery {
  for (const header of FORBIDDEN_CACHE_BYPASS_HEADERS) {
    if (request.headers.has(header)) {
      return { error: 'Unsupported request header', kind: 'invalid' };
    }
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return { error: 'Invalid request URL', kind: 'invalid' };
  }

  const entries = Array.from(parsedUrl.searchParams.entries());
  if (entries.length === 0) {
    return { kind: 'lazy' };
  }
  if (entries.length > 1) {
    return { error: 'Unsupported query parameter', kind: 'invalid' };
  }

  const [key, value] = entries[0];
  if (!ALLOWED_QUERY_KEYS.has(key)) {
    return { error: 'Unsupported query parameter', kind: 'invalid' };
  }
  if (key === 'lazy') {
    return value === '1'
      ? { kind: 'lazy' }
      : { error: 'Unsupported query parameter', kind: 'invalid' };
  }
  if (key === 'file') {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_FILE_QUERY_LENGTH) {
      return { error: 'Unsupported query parameter', kind: 'invalid' };
    }
    return { kind: 'file', path: trimmed };
  }

  return { error: 'Unsupported query parameter', kind: 'invalid' };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ name: string }> }
) {
  let requestedName = '';

  try {
    const query = parseRegistrySourceQuery(request);
    if (query.kind === 'invalid') {
      return NextResponse.json(
        { error: query.error },
        {
          headers: { 'Cache-Control': 'no-store' },
          status: 400,
        }
      );
    }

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

    if (query.kind === 'file') {
      const match = files.find(
        (item) => item.path === query.path || item.target === query.path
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

    if (files.length === 0) {
      return NextResponse.json({ files: [] }, { headers: CACHE_HEADERS });
    }

    // Highlight only the initial file on list requests to bound CPU and response size.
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

    return NextResponse.json({ files: lazyFiles }, { headers: CACHE_HEADERS });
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

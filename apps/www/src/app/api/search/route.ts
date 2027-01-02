import fs from 'node:fs';
import path from 'node:path';

import {
  type AdvancedIndex,
  createSearchAPI,
  type SearchAPI,
} from 'fumadocs-core/search/server';

import {
  DOCS_SEARCH_API_ANCHORS_FILE,
  DOCS_SEARCH_INDEX_FILES,
  type DocsSearchApiAnchorsArtifact,
  type DocsSearchLocale,
  isDocsSearchLocale,
} from '@/lib/docs-search';

type SearchResult = {
  section?: 'docsApi';
  url?: string;
} & Record<string, unknown>;

const MAX_SEARCH_QUERY_LENGTH = 128;
const MAX_SEARCH_RESULTS = 60;
const MAX_SEARCH_TAGS = 10;
const SEARCH_CACHE_CONTROL =
  'public, max-age=60, s-maxage=3600, stale-while-revalidate=86400';

const searchGeneratedDirCandidates = [
  path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'src/generated'
  ),
  path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'apps/www/src/generated'
  ),
];

function resolveGeneratedArtifactPath(fileName: string) {
  for (const directory of searchGeneratedDirCandidates) {
    const candidate = path.join(directory, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Missing prebuilt docs search artifact "${fileName}". Run "pnpm --filter www build:search-index".`
  );
}

function readGeneratedJson<T>(fileName: string): T {
  const filePath = resolveGeneratedArtifactPath(fileName);

  return JSON.parse(
    fs.readFileSync(
      /* turbopackIgnore: true */
      filePath,
      'utf-8'
    )
  ) as T;
}

const searchApiByLocale: Partial<Record<DocsSearchLocale, SearchAPI>> = {};

function getLocaleSearchApi(locale: DocsSearchLocale): SearchAPI {
  const cached = searchApiByLocale[locale];
  if (cached) {
    return cached;
  }

  const indexes = readGeneratedJson<AdvancedIndex[]>(
    DOCS_SEARCH_INDEX_FILES[locale]
  );
  const api = createSearchAPI('advanced', {
    indexes,
    language: 'english',
    search: {
      groupBy: {
        maxResult: 4,
        properties: ['page_id'],
      },
      limit: MAX_SEARCH_RESULTS,
    },
  });

  searchApiByLocale[locale] = api;

  return api;
}

let docsApiAnchorUrls: Set<string> | undefined;

function getDocsApiAnchorUrls(): Set<string> {
  if (!docsApiAnchorUrls) {
    const artifact = readGeneratedJson<DocsSearchApiAnchorsArtifact>(
      DOCS_SEARCH_API_ANCHORS_FILE
    );
    docsApiAnchorUrls = new Set(artifact.urls);
  }

  return docsApiAnchorUrls;
}

const isSearchResult = (value: unknown): value is SearchResult =>
  typeof value === 'object' &&
  value !== null &&
  (!('url' in value) || typeof value.url === 'string');

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = url.searchParams.get('query');

  if (!query) {
    return Response.json([], {
      headers: { 'Cache-Control': SEARCH_CACHE_CONTROL },
    });
  }

  const rawLocale = url.searchParams.get('locale') || 'en';
  if (!isDocsSearchLocale(rawLocale)) {
    return Response.json([], {
      headers: { 'Cache-Control': SEARCH_CACHE_CONTROL },
    });
  }

  const trimmedQuery = query.slice(0, MAX_SEARCH_QUERY_LENGTH);
  const rawLimit = url.searchParams.get('limit');
  const parsedLimit = rawLimit === null ? MAX_SEARCH_RESULTS : Number(rawLimit);
  const limit =
    Number.isInteger(parsedLimit) && parsedLimit >= 1
      ? Math.min(parsedLimit, MAX_SEARCH_RESULTS)
      : MAX_SEARCH_RESULTS;
  const rawTag = url.searchParams.get('tag');
  const tag = rawTag
    ? rawTag
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, MAX_SEARCH_TAGS)
    : undefined;

  const rawResults = await getLocaleSearchApi(rawLocale).search(trimmedQuery, {
    limit,
    ...(tag && tag.length > 0 ? { tag } : {}),
  });
  const results = Array.isArray(rawResults)
    ? rawResults.slice(0, limit)
    : rawResults;

  if (!Array.isArray(results)) {
    return Response.json(results, {
      headers: { 'Cache-Control': SEARCH_CACHE_CONTROL },
    });
  }

  const anchorUrls = getDocsApiAnchorUrls();
  const taggedResults = (results as unknown[]).map((item) => {
    if (!isSearchResult(item)) {
      return item;
    }

    if (item.url && anchorUrls.has(item.url)) {
      return {
        ...item,
        section: 'docsApi' as const,
      };
    }

    return item;
  });

  return Response.json(taggedResults, {
    headers: { 'Cache-Control': SEARCH_CACHE_CONTROL },
  });
}

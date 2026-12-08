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
      limit: 20,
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

  let searchRequest = request;

  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    url.searchParams.set('query', query.slice(0, MAX_SEARCH_QUERY_LENGTH));
    searchRequest = new Request(url, {
      headers: request.headers,
      method: request.method,
    });
  }

  const response = await getLocaleSearchApi(rawLocale).GET(searchRequest);
  const results = (await response.json()) as unknown;

  if (!Array.isArray(results)) {
    return Response.json(results, {
      headers: { 'Cache-Control': SEARCH_CACHE_CONTROL },
      status: response.status,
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
    status: response.status,
  });
}

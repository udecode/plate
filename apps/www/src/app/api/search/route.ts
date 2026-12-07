import { frontmatter } from 'fumadocs-core/content/md/frontmatter';
import { structure } from 'fumadocs-core/mdx-plugins';
import { createFromSource } from 'fumadocs-core/search/server';

import { getDocsSidebar } from '@/lib/docs-page-tree';
import {
  cleanStructuredData,
  getMarkdownHeadings,
  sanitizeMdxForSearch,
} from '@/lib/docs-search';
import { type DocsSidebar, selectDocsSidebar } from '@/lib/docs-sidebar';
import { source } from '@/lib/source';
import { hrefWithLocale } from '@/lib/withLocale';

type SearchPage = ReturnType<typeof source.getPages>[number];
type SearchPageFrontmatter = {
  description?: string;
  title?: string;
};
type SearchResult = {
  section?: 'docsApi';
  url?: string;
} & Record<string, unknown>;

const MARKDOWN_CODE_TICK_REGEX = /`/g;
const API_DOCS_PATH_REGEX = /^\/(?:cn\/)?docs\/api(?:\/|$)/;
const API_SECTION_TITLE_REGEX =
  /^api(?:\b|[\s:/-]|接口|参考|方法|组件|路由|和|与)/i;
const API_SECTION_TITLES = new Set([
  'commands',
  'hooks',
  'options',
  'plugins',
  'reads',
  'selectors',
  'transforms',
  'types',
  'updates',
  'utilities',
]);

const getSearchMarkdown = async (page: SearchPage) => {
  const raw = await page.data.getText('raw');

  return sanitizeMdxForSearch(frontmatter(raw).content);
};

const getSearchFrontmatter = async (page: SearchPage) => {
  const raw = await page.data.getText('raw');
  const { data } = frontmatter(raw);

  return data as SearchPageFrontmatter;
};

let searchDocsSidebar: DocsSidebar | undefined;

const getSearchDocsSidebar = () => {
  searchDocsSidebar ??= getDocsSidebar();

  return searchDocsSidebar;
};

const buildSearchIndex = async (page: SearchPage) => {
  const [frontmatterData, markdown] = await Promise.all([
    getSearchFrontmatter(page),
    getSearchMarkdown(page),
  ]);

  const rootTitle = selectDocsSidebar(getSearchDocsSidebar(), page.url).nested
    ?.title;

  const title =
    page.data.title ?? frontmatterData.title ?? page.slugs.at(-1) ?? page.url;

  return {
    breadcrumbs: rootTitle ? [rootTitle] : undefined,
    description: page.data.description ?? frontmatterData.description,
    id: page.url,
    structuredData: cleanStructuredData(structure(markdown), title),
    title,
    url: page.url,
  };
};

const getPageKey = (page: SearchPage) => page.slugs.join('/');

const getPlainHeadingText = (value: string) =>
  value.replace(MARKDOWN_CODE_TICK_REGEX, '').trim();

const isDocsApiSectionHeading = (heading: string) => {
  const title = getPlainHeadingText(heading);

  return (
    API_SECTION_TITLE_REGEX.test(title) ||
    API_SECTION_TITLES.has(title.toLowerCase())
  );
};

const isSearchResult = (value: unknown): value is SearchResult =>
  typeof value === 'object' &&
  value !== null &&
  (!('url' in value) || typeof value.url === 'string');

const searchSource = {
  ...source,
  getPages: (language?: string) => {
    if (language) {
      return source.getPages(language);
    }

    const pages = source.getPages();
    const cnPageKeys = new Set(source.getPages('cn').map(getPageKey));
    const cnFallbackPages = source
      .getPages('en')
      .filter((page) => !cnPageKeys.has(getPageKey(page)))
      .map((page) => ({
        ...page,
        locale: 'cn' as const,
        url: hrefWithLocale(page.url, 'cn'),
      }));

    return [...pages, ...cnFallbackPages];
  },
};

let docsApiAnchorUrlsPromise: Promise<Set<string>> | undefined;

const getDocsApiAnchorUrls = () => {
  docsApiAnchorUrlsPromise ??= collectDocsApiAnchorUrls();

  return docsApiAnchorUrlsPromise;
};

const collectDocsApiAnchorUrls = async () => {
  const urls = new Set<string>();

  await Promise.all(
    searchSource.getPages().map(async (page) => {
      if (API_DOCS_PATH_REGEX.test(page.url)) {
        return;
      }

      const markdown = await getSearchMarkdown(page);
      const structuredData = structure(markdown);
      const markdownHeadings = getMarkdownHeadings(markdown);
      let apiSectionDepth: number | undefined;

      structuredData.headings.forEach((heading, index) => {
        const markdownHeading = markdownHeadings[index];
        const depth = markdownHeading?.depth ?? 2;

        if (apiSectionDepth !== undefined && depth <= apiSectionDepth) {
          apiSectionDepth = undefined;
        }

        if (isDocsApiSectionHeading(markdownHeading?.text ?? heading.content)) {
          apiSectionDepth = depth;
        }

        if (apiSectionDepth !== undefined) {
          urls.add(`${page.url}#${heading.id}`);
        }
      });
    })
  );

  return urls;
};

const { GET: baseGET } = createFromSource(searchSource as typeof source, {
  buildIndex: buildSearchIndex,
  localeMap: {
    cn: 'english',
    en: 'english',
  },
  search: {
    groupBy: {
      maxResult: 4,
      properties: ['page_id'],
    },
    limit: 20,
  },
});

const MAX_SEARCH_QUERY_LENGTH = 128;
const SEARCH_CACHE_CONTROL =
  'public, max-age=60, s-maxage=3600, stale-while-revalidate=86400';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = url.searchParams.get('query');
  let searchRequest = request;

  if (query && query.length > MAX_SEARCH_QUERY_LENGTH) {
    url.searchParams.set('query', query.slice(0, MAX_SEARCH_QUERY_LENGTH));
    searchRequest = new Request(url, {
      headers: request.headers,
      method: request.method,
    });
  }

  const response = await baseGET(searchRequest);
  const results = (await response.json()) as unknown;

  if (!Array.isArray(results)) {
    return Response.json(results, {
      headers: { 'Cache-Control': SEARCH_CACHE_CONTROL },
      status: response.status,
    });
  }

  const docsApiAnchorUrls = await getDocsApiAnchorUrls();
  const taggedResults = (results as unknown[]).map((item) => {
    if (!isSearchResult(item)) {
      return item;
    }

    if (item.url && docsApiAnchorUrls.has(item.url)) {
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

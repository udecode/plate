import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { frontmatter } from 'fumadocs-core/content/md/frontmatter';
import { structure } from 'fumadocs-core/mdx-plugins';
import {
  findPath,
  type Folder as PageTreeFolder,
  type Node as PageTreeNode,
} from 'fumadocs-core/page-tree';
import type { AdvancedIndex } from 'fumadocs-core/search/server';
import { loader, type MetaData, type PageData } from 'fumadocs-core/source';

import { normalizeDocsHref } from '@/lib/docs-nav-helpers';
import {
  cleanStructuredData,
  DOCS_SEARCH_API_ANCHORS_FILE,
  DOCS_SEARCH_INDEX_FILES,
  type DocsSearchApiAnchorsArtifact,
  type DocsSearchLocale,
  getMarkdownHeadings,
  sanitizeMdxForSearch,
} from '@/lib/docs-search';
import { type DocsSidebar, selectDocsSidebar } from '@/lib/docs-sidebar';
import { hrefWithLocale } from '@/lib/withLocale';

type DocsFrontmatter = {
  description?: string;
  title?: string;
};

const FORMAT_VERSION = 'docs-search-index:v1';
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

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contentDir = resolve(appRoot, '../../content/docs');
const generatedDir = join(appRoot, 'src/generated');
const hashInputFiles = [
  join(appRoot, 'scripts/build-search-index.mts'),
  join(appRoot, 'src/lib/docs-search.ts'),
  join(appRoot, 'src/lib/docs-sidebar.ts'),
  join(appRoot, 'src/lib/docs-nav-helpers.ts'),
  join(appRoot, 'src/lib/docs-nav-metadata.ts'),
];

function walkDocsFiles(dir: string, rel = ''): string[] {
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const files: string[] = [];

  for (const entry of entries) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...walkDocsFiles(fullPath, nextRel));
    } else if (entry.name.endsWith('.mdx') || entry.name === 'meta.json') {
      files.push(nextRel);
    }
  }

  return files;
}

function getPlainHeadingText(value: string) {
  return value.replace(MARKDOWN_CODE_TICK_REGEX, '').trim();
}

function isDocsApiSectionHeading(heading: string) {
  const title = getPlainHeadingText(heading);

  return (
    API_SECTION_TITLE_REGEX.test(title) ||
    API_SECTION_TITLES.has(title.toLowerCase())
  );
}

function nodeNameToString(name: unknown): string | undefined {
  if (typeof name === 'string') return name;
  if (typeof name === 'number') return String(name);

  return undefined;
}

function getNestedRoots(nodes: PageTreeNode[]): PageTreeFolder[] {
  return nodes.flatMap((node) => {
    if (node.type !== 'folder') return [];

    const roots = getNestedRoots(node.children);

    return node.root ? [node, ...roots] : roots;
  });
}

function buildBreadcrumbs(
  pageTree: { children: PageTreeNode[]; name: unknown },
  url: string
): string[] | undefined {
  const foundPath = findPath(
    pageTree.children,
    (node) => node.type === 'page' && node.url === url
  );
  if (!foundPath) return undefined;

  const breadcrumbs: string[] = [];
  foundPath.pop();

  const rootName = nodeNameToString(pageTree.name);
  if (rootName) {
    breadcrumbs.push(rootName);
  }

  for (const segment of foundPath) {
    const segmentName =
      'name' in segment ? nodeNameToString(segment.name) : undefined;
    if (segmentName) {
      breadcrumbs.push(segmentName);
    }
  }

  return breadcrumbs;
}

function writeJsonAtomic(filePath: string, payload: unknown) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, JSON.stringify(payload));
  renameSync(tempPath, filePath);
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has('--check');
  const force = args.has('--force');

  const docFiles = walkDocsFiles(contentDir).map((relPath) => ({
    content: readFileSync(join(contentDir, relPath), 'utf-8'),
    relPath,
  }));
  const hash = createHash('sha256').update(`${FORMAT_VERSION}\0`);

  for (const filePath of hashInputFiles) {
    hash.update(filePath).update('\0').update(readFileSync(filePath, 'utf-8'));
  }

  for (const { content, relPath } of docFiles) {
    hash.update(relPath).update('\0').update(content).update('\0');
  }

  const inputSha256 = hash.digest('hex');
  const anchorsPath = join(generatedDir, DOCS_SEARCH_API_ANCHORS_FILE);
  const indexPaths: Record<DocsSearchLocale, string> = {
    cn: join(generatedDir, DOCS_SEARCH_INDEX_FILES.cn),
    en: join(generatedDir, DOCS_SEARCH_INDEX_FILES.en),
  };

  if (
    !force &&
    existsSync(anchorsPath) &&
    existsSync(indexPaths.en) &&
    existsSync(indexPaths.cn)
  ) {
    try {
      const existing = JSON.parse(
        readFileSync(anchorsPath, 'utf-8')
      ) as Partial<DocsSearchApiAnchorsArtifact>;
      if (
        existing.inputSha256 === inputSha256 &&
        Array.isArray(existing.urls)
      ) {
        return;
      }
    } catch {
      // Regenerate when the existing artifact cannot be parsed.
    }
  }

  if (checkOnly) {
    console.error(
      'Prebuilt docs search index is missing or stale. Run `pnpm --filter www build:search-index`.'
    );
    process.exit(1);
  }

  const rawByRelPath = new Map<string, string>();
  const virtualFiles: Array<
    | { data: MetaData; path: string; type: 'meta' }
    | { data: PageData; path: string; type: 'page' }
  > = docFiles.map(({ content, relPath }) => {
    if (relPath.endsWith('meta.json')) {
      return {
        data: JSON.parse(content) as MetaData,
        path: relPath,
        type: 'meta',
      };
    }

    rawByRelPath.set(relPath, content);
    const parsedFrontmatter = frontmatter(content).data as DocsFrontmatter;

    return {
      data: {
        description:
          typeof parsedFrontmatter.description === 'string'
            ? parsedFrontmatter.description
            : undefined,
        title:
          typeof parsedFrontmatter.title === 'string'
            ? parsedFrontmatter.title
            : undefined,
      },
      path: relPath,
      type: 'page',
    };
  });

  const docsSource = loader({
    baseUrl: '/docs',
    i18n: {
      defaultLanguage: 'en',
      hideLocale: 'default-locale',
      languages: ['en', 'cn'],
    },
    source: { files: virtualFiles },
  });

  const enTree = docsSource.getPageTree('en');
  const cnTree = docsSource.getPageTree('cn');
  const sidebar: DocsSidebar = {
    main: {
      href: '/docs',
      sections: [],
      title: 'Plate',
    },
    nested: getNestedRoots(enTree.children).flatMap((folder) => {
      const href = folder.index?.url
        ? normalizeDocsHref(folder.index.url)
        : undefined;
      if (!href || href === '/docs') return [];

      return [
        {
          href,
          sections: [],
          title: nodeNameToString(folder.name) ?? 'Docs',
        },
      ];
    }),
  };

  const basePages = docsSource.getPages();
  const cnPageKeys = new Set(
    docsSource.getPages('cn').map((page) => page.slugs.join('/'))
  );
  const cnFallbackPages = docsSource
    .getPages('en')
    .filter((page) => !cnPageKeys.has(page.slugs.join('/')))
    .map((page) => ({
      ...page,
      locale: 'cn',
      url: hrefWithLocale(page.url, 'cn'),
    }));

  const allPages = [...basePages, ...cnFallbackPages];
  const indexesByLocale: Record<DocsSearchLocale, AdvancedIndex[]> = {
    cn: [],
    en: [],
  };
  const docsApiAnchorUrls = new Set<string>();

  for (const page of allPages) {
    const raw = rawByRelPath.get(page.path);
    if (raw === undefined) {
      throw new Error(`Missing raw MDX source for "${page.path}".`);
    }

    const locale: DocsSearchLocale = page.locale === 'cn' ? 'cn' : 'en';
    const parsed = frontmatter(raw);
    const fmData = parsed.data as DocsFrontmatter;
    const markdown = sanitizeMdxForSearch(parsed.content);
    const rawStructured = structure(markdown);
    const title =
      page.data.title ?? fmData.title ?? page.slugs.at(-1) ?? page.url;
    const rootTitle = selectDocsSidebar(sidebar, page.url).nested?.title;
    const pageTree = locale === 'cn' ? cnTree : enTree;
    const breadcrumbs = rootTitle
      ? [rootTitle]
      : buildBreadcrumbs(pageTree, page.url);

    indexesByLocale[locale].push({
      breadcrumbs,
      description: page.data.description ?? fmData.description,
      id: page.url,
      structuredData: cleanStructuredData(rawStructured, title),
      title,
      url: page.url,
    });

    if (API_DOCS_PATH_REGEX.test(page.url)) {
      continue;
    }

    const markdownHeadings = getMarkdownHeadings(markdown);
    let apiSectionDepth: number | undefined;

    rawStructured.headings.forEach((heading, index) => {
      const markdownHeading = markdownHeadings[index];
      const depth = markdownHeading?.depth ?? 2;

      if (apiSectionDepth !== undefined && depth <= apiSectionDepth) {
        apiSectionDepth = undefined;
      }

      if (isDocsApiSectionHeading(markdownHeading?.text ?? heading.content)) {
        apiSectionDepth = depth;
      }

      if (apiSectionDepth !== undefined) {
        docsApiAnchorUrls.add(`${page.url}#${heading.id}`);
      }
    });
  }

  for (const locale of ['en', 'cn'] as const) {
    indexesByLocale[locale].sort((a, b) => a.id.localeCompare(b.id));
    writeJsonAtomic(indexPaths[locale], indexesByLocale[locale]);
  }

  const anchorsArtifact: DocsSearchApiAnchorsArtifact = {
    inputSha256,
    urls: [...docsApiAnchorUrls].toSorted(),
  };
  writeJsonAtomic(anchorsPath, anchorsArtifact);
}

main();

import { frontmatter } from 'fumadocs-core/content/md/frontmatter';

import {
  replaceComponentTags,
  replaceMdxPrimitives,
  replaceReferenceTags,
} from './docs-markdown';
import { getSidebarSectionCategory } from './docs-nav-metadata';
import { getDocsSidebar } from './docs-page-tree';
import {
  renderApiReferenceMarkdown,
  renderComponentPropsMarkdown,
  renderSpecListMarkdown,
} from './docs-reference';
import { isMainDocsHref } from './docs-sidebar';
import {
  getAbsoluteUrl,
  getPlateLLMPageMarkdown,
  PLATE_REGISTRY_MARKDOWN,
  PLATE_REGISTRY_URL,
  type PlateLLMPage,
} from './llm-http';
import {
  PUBLISHED_REGISTRY_NAMES,
  renderToolbarButtonsCatalogMarkdown,
} from './llm-registry-docs';
import { hrefWithLocale } from './withLocale';

export {
  AGENT_CONTENT_SIGNAL,
  createMarkdownNotFoundResponse,
  estimateMarkdownTokens,
  getAbsoluteUrl,
  getLLMsTextResponseHeaders,
  getMarkdownResponseHeaders,
  getPlateLLMPageMarkdown,
  MARKDOWN_CACHE_CONTROL,
  type PlateLLMPage,
  safeGetPlateLLMPage,
} from './llm-http';
export {
  getCategoryIndexLLMPageMarkdown,
  getComponentLLMPageMarkdown,
  getExampleLLMPageMarkdown,
  getPlateLLMsIndex,
  getRegistryDocLLMPageMarkdown,
  stripNestedRootNodes,
} from './llm-registry-docs';

type PlateLLMFrontmatter = {
  description?: string;
  title?: string;
};

const getPageFrontmatter = async (page: PlateLLMPage) => {
  try {
    const raw = await page.data.getText('raw');
    const { data } = frontmatter(raw);

    return data as PlateLLMFrontmatter;
  } catch {
    return {};
  }
};

const getPageTitle = async (page: PlateLLMPage) => {
  const frontmatterData = await getPageFrontmatter(page);

  return (
    page.data.title?.trim() ||
    frontmatterData.title?.trim() ||
    page.url.split('/').findLast(Boolean) ||
    'Docs'
  );
};

export const getPlateLLMPageMarkdownFromPage = async ({
  docUrl,
  includeRegistryUrls,
  page,
  textKind = 'processed',
}: {
  docUrl?: string;
  includeRegistryUrls?: boolean;
  page: PlateLLMPage;
  textKind?: 'processed' | 'raw';
}) => {
  let content: string;
  let isRaw = textKind === 'raw';

  try {
    content = await page.data.getText(textKind);
  } catch (error) {
    if (
      textKind !== 'processed' ||
      !(error instanceof Error) ||
      !error.message.includes('includeProcessedMarkdown')
    ) {
      throw error;
    }

    content = await page.data.getText('raw');
    isRaw = true;
  }

  if (isRaw) {
    content = frontmatter(content).content.trimStart();
  }

  return getPlateLLMPageMarkdown({
    content: processMdxForLLMs(content),
    docUrl: docUrl ?? getAbsoluteUrl(page.url),
    includeRegistryUrls:
      includeRegistryUrls ?? isMainDocsHref(getDocsSidebar(), page.url),
    title: await getPageTitle(page),
  });
};

export function filterMainDocsPages(pages: PlateLLMPage[]) {
  const sidebar = getDocsSidebar();

  return pages.filter((page) => isMainDocsHref(sidebar, page.url));
}

export const DOCS_SECTION_BUNDLES = [
  'agents',
  'guides',
  'plugins',
  'plite',
  'pro',
] as const;

export type DocsSectionBundleSlug = (typeof DOCS_SECTION_BUNDLES)[number];

const SECTION_BUNDLE_META: Record<
  DocsSectionBundleSlug,
  { intro: string; title: string }
> = {
  agents: {
    intro: 'Plate agent setup, skills, and MCP server documentation.',
    title: 'Plate Agents Bundle',
  },
  guides: {
    intro: 'Plate Get Started, Installation, Guides, and Core Concepts.',
    title: 'Plate Guides Bundle',
  },
  plite: {
    intro: 'Plite low-level editor engine concepts, guides, and API reference.',
    title: 'Plite Engine Bundle',
  },
  plugins: {
    intro: 'Plate plugin documentation.',
    title: 'Plate Plugins Bundle',
  },
  pro: {
    intro:
      'Plate Pro templates, copy-owned @plate-pro/* modules, Plate Business security modules, and plate verify CI.',
    title: 'Plate Pro & Business Bundle',
  },
};

export function isSectionBundleSlug(
  value: string | undefined
): value is DocsSectionBundleSlug {
  return (
    value !== undefined &&
    (DOCS_SECTION_BUNDLES as readonly string[]).includes(value)
  );
}

function collectSidebarHrefs(
  items: Array<{ href?: string; items?: unknown[] }> | undefined,
  seen: Set<string>,
  out: string[]
) {
  for (const item of items ?? []) {
    if (item.href && item.href.startsWith('/docs') && !seen.has(item.href)) {
      seen.add(item.href);
      out.push(item.href);
    }
    if (Array.isArray(item.items)) {
      collectSidebarHrefs(
        item.items as Array<{ href?: string; items?: unknown[] }>,
        seen,
        out
      );
    }
  }
}

export async function getSectionBundleMarkdown({
  locale = 'en',
  section,
  source,
}: {
  locale?: 'cn' | 'en';
  section: DocsSectionBundleSlug;
  source: {
    getPage: (
      slugs: string[] | undefined,
      language?: string
    ) => PlateLLMPage | undefined;
  };
}): Promise<string | null> {
  const sidebar = getDocsSidebar(locale);
  const seen = new Set<string>();
  const hrefs: string[] = [];

  if (section === 'plite') {
    const plite = sidebar.nested.find((root) => root.href === '/docs/plite');
    collectSidebarHrefs(plite?.sections, seen, hrefs);
  } else if (section === 'pro') {
    const pro = sidebar.nested.find((root) => root.href === '/docs/pro');
    collectSidebarHrefs(pro?.sections, seen, hrefs);
  } else if (section === 'agents') {
    const agents = sidebar.main.sections.find(
      (s) => s.title === 'For Coding Agents'
    );
    collectSidebarHrefs(agents ? [agents] : [], seen, hrefs);
  } else if (section === 'plugins') {
    collectSidebarHrefs(
      sidebar.main.sections.filter(
        (s) => getSidebarSectionCategory(s.title) === 'plugin'
      ),
      seen,
      hrefs
    );
  } else {
    collectSidebarHrefs(
      sidebar.main.sections.filter(
        (s) =>
          getSidebarSectionCategory(s.title) === 'guide' &&
          s.title !== 'For Coding Agents'
      ),
      seen,
      hrefs
    );
  }

  const chunks: string[] = [];

  for (const href of hrefs) {
    const slug =
      href === '/docs' ? [] : href.replace(/^\/docs\//, '').split('/');
    const page =
      locale === 'cn'
        ? (source.getPage(slug, 'cn') ?? source.getPage(slug, 'en'))
        : source.getPage(slug, 'en');

    if (!page) continue;

    chunks.push(
      await getPlateLLMPageMarkdownFromPage({
        docUrl: getAbsoluteUrl(
          locale === 'cn' ? hrefWithLocale(href, 'cn') : href
        ),
        includeRegistryUrls: false,
        page,
      })
    );
  }

  if (chunks.length === 0) return null;

  const meta = SECTION_BUNDLE_META[section];
  const headerLines = [
    `<!-- ${meta.title}: ${meta.intro} -->`,
    `# ${meta.title}`,
    '',
    `> ${meta.intro}`,
    '',
  ];

  if (section !== 'plite' && section !== 'pro') {
    headerLines.push(PLATE_REGISTRY_MARKDOWN, '');
  }

  return [...headerLines, chunks.join('\n\n---\n\n')].join('\n');
}

export const getPlateLLMFullMarkdown = async (pages: PlateLLMPage[]) => {
  const content = await Promise.all(
    pages.map((page) =>
      getPlateLLMPageMarkdownFromPage({ includeRegistryUrls: false, page })
    )
  );

  return [PLATE_REGISTRY_MARKDOWN, ...content].join('\n\n');
};

export const stripMarkdownSuffixFromSlug = (slug: string[] = []) => {
  if (slug.length === 0) return slug;

  const last = slug.at(-1);

  if (!last?.endsWith('.md')) return slug;

  return [...slug.slice(0, -1), last.slice(0, -3)];
};

export const processMdxForLLMs = (content: string) =>
  replaceMdxPrimitives(
    replaceReferenceTags(
      replaceComponentTags(content, ({ caption, name, src }) => {
        const withCaption = (line: string) => {
          if (!caption) return line;
          if (!line) return `_${caption}_`;

          return `${line}\n\n_${caption}_`;
        };

        if (!name) {
          return withCaption(
            src
              ? `_Source in the Plate repository: \`apps/www/src/registry/${src}\`._`
              : ''
          );
        }

        if (PUBLISHED_REGISTRY_NAMES.has(name)) {
          return withCaption(
            `[${name} registry content](${PLATE_REGISTRY_URL}/${name}.json)`
          );
        }

        return withCaption('');
      }),
      ({
        entrypoint,
        kind,
        name,
        prefix,
        runtimeOnly,
        spec,
        symbolKind,
        symbols,
      }) => {
        if (kind === 'ApiReference') {
          return renderApiReferenceMarkdown({
            entrypoint,
            kind: symbolKind,
            prefix,
            runtimeOnly,
            symbols,
          });
        }

        if (kind === 'ComponentProps' && name) {
          return renderComponentPropsMarkdown(name);
        }

        if (kind === 'SpecList' && spec) {
          return renderSpecListMarkdown(spec);
        }

        return '';
      }
    ),
    {
      toolbarButtonsCatalog: renderToolbarButtonsCatalogMarkdown,
    }
  );

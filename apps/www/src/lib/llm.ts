import { frontmatter } from 'fumadocs-core/content/md/frontmatter';
import type { Node as PageTreeNode } from 'fumadocs-core/page-tree';
import {
  llms,
  type LoaderConfig,
  type LoaderOutput,
} from 'fumadocs-core/source';
import { NextResponse } from 'next/server';

import {
  replaceComponentTags,
  replaceMdxPrimitives,
  replaceReferenceTags,
} from './docs-markdown';
import {
  getDocsCategoryGroups,
  getLocalizedNavTitle,
  getSidebarSectionCategory,
  normalizeDocsHref,
} from './docs-nav-metadata';
import { getDocsSidebar, resolveDocsDescription } from './docs-page-tree';
import {
  getApiReferenceEntrypoints,
  renderApiReferenceMarkdown,
  renderComponentPropsMarkdown,
  renderSpecListMarkdown,
} from './docs-reference';
import {
  formatDocsIndexAnnotation,
  renderToolbarButtonsCatalogMarkdownFromItems,
  summarizeDescription,
} from './docs-reference-markdown';
import { hasComponentDocsPage } from './docs-routes';
import { isMainDocsHref } from './docs-sidebar';
import { PLATE_DEFAULT_REGISTRY_STYLE } from './plate-registry-styles';
import { getRegistryMetadata } from './registry-metadata';
import { hrefWithLocale } from './withLocale';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://platejs.org';
const PLATE_REGISTRY_URL = `${SITE_URL}/r/${PLATE_DEFAULT_REGISTRY_STYLE}`;
const REGISTRY_ITEMS = getRegistryMetadata().items;
const REGISTRY_ITEMS_BY_NAME = new Map(
  REGISTRY_ITEMS.map((item) => [item.name, item])
);
const PUBLISHED_REGISTRY_NAMES = new Set(
  REGISTRY_ITEMS.filter((item) => item.meta?.registry !== false).map(
    (item) => item.name
  )
);
const COMPONENT_DOCS_BY_NAME = new Map(
  REGISTRY_ITEMS.filter(hasComponentDocsPage).map((item) => [item.name, item])
);

type PlateLLMFrontmatter = {
  description?: string;
  title?: string;
};

export type PlateLLMPage = {
  url: string;
  data: {
    description?: string;
    title?: string;
    getText: (kind: 'processed' | 'raw') => Promise<string>;
  };
};

export const getAbsoluteUrl = (url: string) => `${SITE_URL}${url}`;

const TRAILING_SLASH_OR_MD_REGEX = /(?:\.md)?\/?$/;

export function estimateMarkdownTokens(markdown: string) {
  return Math.max(1, Math.ceil(markdown.length / 4));
}

export const MARKDOWN_CACHE_CONTROL =
  'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800';
export const AGENT_CONTENT_SIGNAL = 'ai-train=yes, search=yes, ai-input=yes';

export function getMarkdownResponseHeaders(
  markdown: string,
  docUrl: string,
  { varyAccept = false }: { varyAccept?: boolean } = {}
): Record<string, string> {
  const alternateUrl = docUrl.endsWith('.txt')
    ? docUrl
    : `${docUrl.replace(TRAILING_SLASH_OR_MD_REGEX, '')}.md`;
  const links = [
    `<${alternateUrl}>; rel="alternate"; type="text/markdown"`,
    `<${getAbsoluteUrl('/llms.txt')}>; rel="describedby"`,
    `<${getAbsoluteUrl('/.well-known/skills/index.json')}>; rel="service-meta"`,
  ];

  return {
    'Cache-Control': MARKDOWN_CACHE_CONTROL,
    'Content-Signal': AGENT_CONTENT_SIGNAL,
    'Content-Type': 'text/markdown; charset=utf-8',
    Link: links.join(', '),
    ...(varyAccept ? { Vary: 'Accept' } : {}),
    'X-Markdown-Tokens': String(estimateMarkdownTokens(markdown)),
  };
}

export function getLLMsTextResponseHeaders(
  text: string
): Record<string, string> {
  return {
    'Cache-Control': MARKDOWN_CACHE_CONTROL,
    'Content-Signal': AGENT_CONTENT_SIGNAL,
    'Content-Type': 'text/plain; charset=utf-8',
    Link: [
      `<${getAbsoluteUrl('/llms.txt')}>; rel="describedby"; type="text/plain"`,
      `<${getAbsoluteUrl('/.well-known/skills/index.json')}>; rel="service-meta"`,
    ].join(', '),
    'X-Markdown-Tokens': String(estimateMarkdownTokens(text)),
  };
}

const SAFE_NOT_FOUND_PATH_REGEX =
  /^\/(?:cn\/)?docs(?:\/[A-Za-z0-9._-]+){0,12}$/;
const MAX_NOT_FOUND_PATH_LENGTH = 160;
const UNSAFE_RAW_URL_REGEX = /[\s\\?#]/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
}

function formatSafeNotFoundDocUrl(docUrl: string): string | null {
  if (
    !docUrl ||
    docUrl.length > SITE_URL.length + MAX_NOT_FOUND_PATH_LENGTH ||
    UNSAFE_RAW_URL_REGEX.test(docUrl) ||
    hasControlChar(docUrl) ||
    docUrl.includes('..')
  ) {
    return null;
  }

  try {
    const parsed = new URL(docUrl);
    const expectedOrigin = new URL(SITE_URL).origin;

    if (
      parsed.origin !== expectedOrigin ||
      parsed.search ||
      parsed.hash ||
      parsed.href !== docUrl ||
      parsed.pathname.length > MAX_NOT_FOUND_PATH_LENGTH ||
      !SAFE_NOT_FOUND_PATH_REGEX.test(parsed.pathname)
    ) {
      return null;
    }

    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

export function safeGetPlateLLMPage<
  S extends {
    getPage: (
      slugs: string[] | undefined,
      language?: string
    ) => PlateLLMPage | undefined;
  },
>(source: S, slug: string[] | undefined, locale?: string) {
  try {
    return source.getPage(slug, locale);
  } catch (error) {
    if (error instanceof URIError) {
      return undefined;
    }
    throw error;
  }
}

export function createMarkdownNotFoundResponse({
  docUrl,
  locale = 'en',
}: {
  docUrl: string;
  locale?: 'cn' | 'en';
}) {
  const prefix = locale === 'cn' ? '/cn' : '';
  const safeDocUrl = formatSafeNotFoundDocUrl(docUrl);
  const notFoundLine = safeDocUrl
    ? `No Plate documentation page exists at ${safeDocUrl}.`
    : 'No Plate documentation page exists at the requested URL.';
  const body = [
    '# 404: Page not found',
    '',
    notFoundLine,
    '',
    'Where to look next:',
    '',
    `- [Docs index](${getAbsoluteUrl('/llms.txt')}): full Plate documentation map and copied UI install commands`,
    `- [Agents bundle](${getAbsoluteUrl(`${prefix}/llms-agents.txt`)}): coding-agent setup, skills, and shadcn MCP`,
    `- [Guides bundle](${getAbsoluteUrl(`${prefix}/llms-guides.txt`)}): installation, guides, and core concepts`,
    `- [Plugins bundle](${getAbsoluteUrl(`${prefix}/llms-plugins.txt`)}): Plate plugin documentation`,
    `- [Pro & Business bundle](${getAbsoluteUrl(`${prefix}/llms-pro.txt`)}): templates, @plate-pro/* modules, and Business security`,
    `- [Pricing](${getAbsoluteUrl('/pricing.md')}): Free (MIT), Pro, Business, and Enterprise tiers`,
    '- Local installed docs: `node_modules/platejs/dist/docs/llms.txt`',
    '',
    'Append `.md` to any `/docs/<path>` URL or send `Accept: text/markdown`.',
  ].join('\n');

  return new NextResponse(body, {
    headers: {
      'Cache-Control': 'public, max-age=300, s-maxage=3600',
      'Content-Signal': AGENT_CONTENT_SIGNAL,
      'Content-Type': 'text/markdown; charset=utf-8',
      Link: [
        `<${getAbsoluteUrl('/llms.txt')}>; rel="describedby"; type="text/plain"`,
        `<${getAbsoluteUrl('/.well-known/skills/index.json')}>; rel="service-meta"`,
      ].join(', '),
      Vary: 'Accept',
      'X-Markdown-Tokens': String(estimateMarkdownTokens(body)),
      'X-Robots-Tag': 'noindex',
    },
    status: 404,
  });
}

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

const PLATE_REGISTRY_MARKDOWN = `## Registry URLs

- Components index: ${PLATE_REGISTRY_URL}/registry.json
- Component content: ${PLATE_REGISTRY_URL}/{name}.json

Any \`<ComponentSource name="..." />\` or \`<ComponentPreview name="..." />\` in this page can be resolved at \`${PLATE_REGISTRY_URL}/{name}.json\`.

Install a component with \`npx shadcn@latest add @plate/{name}\` rather than copying its content. The shadcn CLI turns each \`<IconPlaceholder />\` into an icon from the project's icon library and removes its \`@/components/icon-placeholder\` import.

---

`;

export const getPlateLLMPageMarkdown = ({
  content,
  docUrl,
  includeRegistryUrls,
  title,
}: {
  content: string;
  docUrl: string;
  includeRegistryUrls: boolean;
  title: string;
}) => `# ${title}

Source: ${docUrl}

${includeRegistryUrls ? PLATE_REGISTRY_MARKDOWN : ''}${content}`;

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

export function stripNestedRootNodes(nodes: PageTreeNode[]): PageTreeNode[] {
  const result: PageTreeNode[] = [];

  for (const node of nodes) {
    if (node.type === 'folder') {
      if (node.root) continue;

      result.push({ ...node, children: stripNestedRootNodes(node.children) });
      continue;
    }

    result.push(node);
  }

  return result;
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

const DOCS_LINK_LINE_REGEX =
  /^(\s*-\s+\[[^\]]+\]\((\/docs(?:\/[^)#\s]*)?)\))(.*)$/gm;
const TRAILING_SLASHES_REGEX = /\/+$/;

function enrichIndexBlock(indexBlock: string, locale: 'cn' | 'en' = 'en') {
  const entrypoints = getApiReferenceEntrypoints();

  return indexBlock.replace(
    DOCS_LINK_LINE_REGEX,
    (full, linkPart: string, rawPath: string, trailing: string) => {
      const normalized = rawPath.replace(TRAILING_SLASHES_REGEX, '');

      if (!normalized || normalized.endsWith('.md')) return full;

      const slug =
        normalized === '/docs' ? '' : normalized.replace(/^\/docs\//, '');
      const existingDesc = trailing.replace(/^\s*:\s*/, '').trim();
      const desc = summarizeDescription(
        existingDesc || resolveDocsDescription(normalized, locale)
      );
      const annotation = formatDocsIndexAnnotation(slug, {
        entrypoints,
        registryNames: PUBLISHED_REGISTRY_NAMES,
      });
      const detail = [desc, annotation].filter(Boolean).join(' ');

      return `${linkPart} ([.md](${normalized}.md))${detail ? `: ${detail}` : ''}`;
    }
  );
}

function renderToolbarButtonsCatalogMarkdown() {
  return renderToolbarButtonsCatalogMarkdownFromItems(
    [...COMPONENT_DOCS_BY_NAME.values()],
    { linkToComponentDocs: true }
  );
}

export function getPlateLLMsIndex<C extends LoaderConfig>(
  llmSource: LoaderOutput<C>,
  lang = 'en'
) {
  const locale = lang === 'cn' ? 'cn' : 'en';
  const formatter = llms(llmSource);
  const pageTree = llmSource.getPageTree(lang);
  const title = typeof pageTree.name === 'string' ? pageTree.name : 'Docs';
  const lines = [
    `# ${title}`,
    '',
    '> Package: `platejs` | Copied UI: `npx shadcn@latest add @plate/<name>` | Skill: `npx skills add udecode/plate --skill plate` | Local docs: `node_modules/platejs/dist/docs/llms.txt`',
    '',
    'Read this index once, then open only the `.md` pages your task needs (append `.md` to any `/docs/<path>` URL or send `Accept: text/markdown`).',
    '',
    '## Core Loop',
    '',
    '```tsx',
    "import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';",
    "import { BasicBlocksKit } from '@/components/editor/basic-blocks';",
    '',
    'export function MyEditor() {',
    '  const editor = useCreateEditor({',
    "    initialValue: [{ children: [{ text: 'Hello Plate.' }], type: 'paragraph' }],",
    '    plugins: [...BasicBlocksKit],',
    '  });',
    '  return <EditorRoot editor={editor}><EditorContent /></EditorRoot>;',
    '}',
    '```',
    '',
    '## Conventions',
    '',
    '- **Single package:** Import core APIs from `platejs`, React runtime from `platejs/react`, static SSR from `platejs/static`, and feature subpaths from `platejs/<feature>` (or `platejs/<feature>/react`).',
    '- **Copied UI:** Install editor UI and kits with `npx shadcn@latest add @plate/<name>` so markup, icons, and Tailwind styles live in your app.',
    '- **Version-locked local docs:** Inside an app with `platejs` installed, read `node_modules/platejs/dist/docs/llms.txt` and `node_modules/platejs/dist/skills/plate/SKILL.md`.',
    '',
    '## Section Bundles',
    '',
    '- [Agents bundle](/llms-agents.txt): Agent setup, skills, and MCP server in one file',
    '- [Guides bundle](/llms-guides.txt): Get Started, Installation, Guides, and Core Concepts',
    '- [Plugins bundle](/llms-plugins.txt): Plate plugin documentation',
    '- [Pro & Business bundle](/llms-pro.txt): Plate Pro templates, @plate-pro/* modules, Business security modules, and plate verify CI',
    '- [Pricing](/pricing.md): Free (MIT), Pro ($1,490/yr), Business ($4,990/yr), Enterprise (Custom), and Founding Plus',
    '- [Full docs](/llms-full.txt): Complete Plate documentation',
    '',
  ];

  if (typeof pageTree.description === 'string' && pageTree.description.trim()) {
    lines.push(`> ${pageTree.description.trim()}`, '');
  }

  const listedUiNames = new Set<string>();
  for (const child of stripNestedRootNodes(pageTree.children)) {
    const block = enrichIndexBlock(formatter.indexNode(child, lang), locale);
    for (const match of block.matchAll(/@plate\/([a-z0-9-]+)/g)) {
      listedUiNames.add(match[1]);
    }
    lines.push(block);
  }

  const proRoot = getDocsSidebar(locale).nested.find(
    (root) => root.href === '/docs/pro'
  );

  if (proRoot?.sections.length) {
    const proLines: string[] = [];
    const seen = new Set<string>();

    for (const section of proRoot.sections) {
      const sectionItems: string[] = [];

      for (const item of section.items ?? []) {
        if (!item.href?.startsWith('/docs') || seen.has(item.href)) continue;
        seen.add(item.href);

        const normalized = item.href.replace(TRAILING_SLASHES_REGEX, '');
        const label =
          (lang === 'cn' ? item.titleCn : undefined) ||
          item.title ||
          normalized;
        const summary = summarizeDescription(item.description);
        const description = summary ? `: ${summary}` : '';

        sectionItems.push(
          `  - [${label}](${normalized}) ([.md](${normalized}.md))${description}`
        );
      }

      if (sectionItems.length > 0) {
        const heading =
          (lang === 'cn' ? section.titleCn : undefined) ||
          section.title ||
          'Pro & Business';
        proLines.push(`- **${heading}**`, ...sectionItems);
      }
    }

    if (proLines.length > 0) {
      lines.push('', '## Plate Pro & Business', '', ...proLines);
    }
  }

  const extraComponentLines = [...COMPONENT_DOCS_BY_NAME.values()]
    .filter(
      (item) =>
        !listedUiNames.has(item.name) &&
        !item.name.endsWith('-toolbar-button') &&
        !item.name.endsWith('-static')
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => {
      const summary = summarizeDescription(item.description, 80);

      return `- [\`${item.name}\`](/docs/components/${item.name}.md)${summary ? `: ${summary}` : ''}`;
    });

  if (extraComponentLines.length > 0) {
    lines.push(
      '',
      '## Copied UI Components',
      '',
      `Install any item below (or any UI Primitive above) with \`npx shadcn@latest add @plate/<name>\` (for example \`npx shadcn@latest add @plate/editor\`). Full registry index: ${PLATE_REGISTRY_URL}/registry.json. Toolbar buttons: [Toolbar Buttons](/docs/components/toolbar-buttons.md). Zero-JS server renderers use \`@plate/<name>-static\`.`,
      '',
      ...extraComponentLines
    );
  }

  return lines.join('\n');
}

export function getComponentLLMPageMarkdown({
  docUrl,
  slug,
}: {
  docUrl?: string;
  slug: string[] | undefined;
}) {
  if (slug?.length !== 2 || slug[0] !== 'components') {
    return null;
  }

  const item = COMPONENT_DOCS_BY_NAME.get(slug[1]);

  if (!item) {
    return null;
  }

  const sections: string[] = [];

  if (item.description) {
    sections.push(item.description);
  }

  sections.push(
    `## Installation\n\n\`\`\`bash\nnpx shadcn@latest add @plate/${item.name}\n\`\`\``
  );
  sections.push(
    `## Registry\n\n- JSON: ${PLATE_REGISTRY_URL}/${item.name}.json`
  );

  const filePaths = (item.files ?? []).map((file) => file.path);

  if (filePaths.length > 0) {
    sections.push(
      `## Files\n\n${filePaths.map((filePath) => `- \`${filePath}\``).join('\n')}`
    );
  }

  const dependencies = item.dependencies ?? [];
  const registryDependencies = item.registryDependencies ?? [];

  if (dependencies.length > 0 || registryDependencies.length > 0) {
    const depLines = [
      ...dependencies.map((dep) => `- Package: \`${dep}\``),
      ...registryDependencies.map((dep) => `- Registry: \`${dep}\``),
    ];

    sections.push(`## Dependencies\n\n${depLines.join('\n')}`);
  }

  const propsMarkdown = renderComponentPropsMarkdown(item.name);

  if (propsMarkdown) {
    sections.push(propsMarkdown);
  }

  return getPlateLLMPageMarkdown({
    content: sections.join('\n\n'),
    docUrl: docUrl ?? getAbsoluteUrl(`/docs/components/${item.name}`),
    includeRegistryUrls: true,
    title: item.title || item.name,
  });
}

export function getExampleLLMPageMarkdown({
  docUrl,
  slug,
}: {
  docUrl?: string;
  slug: string[] | undefined;
}) {
  if (slug?.length !== 2 || slug[0] !== 'examples') {
    return null;
  }

  const exampleSlug = slug[1];
  const resolvedDocUrl =
    docUrl ?? getAbsoluteUrl(`/docs/examples/${exampleSlug}`);

  if (exampleSlug === 'server-side') {
    return getPlateLLMPageMarkdown({
      content: [
        'Server-side Markdown serialization example using `serializeMarkdown` from `platejs/markdown` and `BaseEditorKit` in a React Server Component without a DOM or mounted editor.',
        "## Usage\n\n```ts\nimport { serializeMarkdown } from 'platejs/markdown';\n\nconst result = serializeMarkdown({ children: value }, { plugins: BaseEditorKit });\n```",
        '## Related docs\n\n- [Static Rendering](/docs/static)\n- [Markdown](/docs/markdown)',
      ].join('\n\n'),
      docUrl: resolvedDocUrl,
      includeRegistryUrls: true,
      title: 'Server-Side',
    });
  }

  const item =
    exampleSlug === 'html-export'
      ? REGISTRY_ITEMS_BY_NAME.get('html-export')
      : undefined;

  if (!item) {
    return null;
  }

  const sections: string[] = [];

  if (item.description) {
    sections.push(item.description);
  }

  if (PUBLISHED_REGISTRY_NAMES.has(item.name)) {
    sections.push(
      `## Registry\n\n- JSON: ${PLATE_REGISTRY_URL}/${item.name}.json\n- Install: \`npx shadcn@latest add @plate/${item.name}\``
    );
  }

  const filePaths = (item.files ?? []).map((file) =>
    typeof file === 'string' ? file : file.path
  );

  if (filePaths.length > 0) {
    sections.push(
      `## Files\n\n${filePaths.map((filePath) => `- \`apps/www/src/registry/${filePath}\``).join('\n')}`
    );
  }

  const dependencies = item.dependencies ?? [];
  const registryDependencies = item.registryDependencies ?? [];

  if (dependencies.length > 0 || registryDependencies.length > 0) {
    const depLines = [
      ...dependencies.map((dep) => `- Package: \`${dep}\``),
      ...registryDependencies.map((dep) => `- Registry: \`${dep}\``),
    ];

    sections.push(`## Dependencies\n\n${depLines.join('\n')}`);
  }

  return getPlateLLMPageMarkdown({
    content: sections.join('\n\n'),
    docUrl: resolvedDocUrl,
    includeRegistryUrls: true,
    title: item.title || item.name,
  });
}

const CATEGORY_INDEX_META: Record<
  string,
  {
    category: 'api' | 'example' | 'plugin';
    description: string;
    title: string;
  }
> = {
  api: {
    category: 'api',
    description: 'Browse all Plate API reference pages.',
    title: 'API',
  },
  examples: {
    category: 'example',
    description: 'Browse all interactive Plate examples.',
    title: 'Examples',
  },
  plugins: {
    category: 'plugin',
    description: 'Browse all Plate plugins and UI primitives.',
    title: 'Plugins',
  },
};

const CATEGORY_INDEX_HREFS = new Set([
  '/docs/api',
  '/docs/examples',
  '/docs/plugins',
]);

export function getCategoryIndexLLMPageMarkdown({
  docUrl,
  locale = 'en',
  slug,
}: {
  docUrl?: string;
  locale?: 'cn' | 'en';
  slug: string[] | undefined;
}) {
  if (slug?.length !== 1) return null;

  const meta = Object.hasOwn(CATEGORY_INDEX_META, slug[0])
    ? CATEGORY_INDEX_META[slug[0]]
    : undefined;

  if (!meta) return null;

  const groups = getDocsCategoryGroups(meta.category);
  const sections: string[] = [meta.description];

  for (const group of groups) {
    const items = (group.items ?? []).filter(
      (item) =>
        item.href && !CATEGORY_INDEX_HREFS.has(normalizeDocsHref(item.href))
    );

    if (items.length === 0) continue;

    const lines: string[] = [];

    if (group.title) {
      lines.push(`## ${getLocalizedNavTitle(group, locale)}`, '');
    }

    for (const item of items) {
      if (!item.href) continue;
      const normalized = normalizeDocsHref(item.href);
      const localized =
        locale === 'cn' ? hrefWithLocale(normalized, 'cn') : normalized;
      const title = getLocalizedNavTitle(item, locale);
      const description =
        item.description ?? resolveDocsDescription(normalized, locale);

      lines.push(
        `- [${title}](${localized}) ([.md](${localized}.md))${description ? `: ${description}` : ''}`
      );
    }

    sections.push(lines.join('\n'));
  }

  const defaultPath =
    locale === 'cn' ? `/cn/docs/${slug[0]}` : `/docs/${slug[0]}`;

  return getPlateLLMPageMarkdown({
    content: sections.join('\n\n'),
    docUrl: docUrl ?? getAbsoluteUrl(defaultPath),
    includeRegistryUrls: meta.category === 'example',
    title: meta.title,
  });
}

export function getRegistryDocLLMPageMarkdown({
  docUrl,
  locale = 'en',
  slug,
}: {
  docUrl?: string;
  locale?: 'cn' | 'en';
  slug: string[] | undefined;
}) {
  return (
    getCategoryIndexLLMPageMarkdown({ docUrl, locale, slug }) ??
    getComponentLLMPageMarkdown({ docUrl, slug }) ??
    getExampleLLMPageMarkdown({ docUrl, slug })
  );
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

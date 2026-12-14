import type { Node as PageTreeNode } from 'fumadocs-core/page-tree';
import {
  llms,
  type LoaderConfig,
  type LoaderOutput,
} from 'fumadocs-core/source';

import {
  getDocsCategoryGroups,
  getLocalizedNavTitle,
  normalizeDocsHref,
} from './docs-nav-metadata';
import { getDocsSidebar, resolveDocsDescription } from './docs-page-tree';
import {
  getApiReferenceEntrypoints,
  renderComponentPropsMarkdown,
} from './docs-reference';
import {
  formatDocsIndexAnnotation,
  renderToolbarButtonsCatalogMarkdownFromItems,
  summarizeDescription,
} from './docs-reference-markdown';
import { hasComponentDocsPage } from './docs-routes';
import {
  getAbsoluteUrl,
  getPlateLLMPageMarkdown,
  PLATE_REGISTRY_URL,
} from './llm-http';
import { getRegistryMetadata } from './registry-metadata';
import { hrefWithLocale } from './withLocale';

const REGISTRY_ITEMS = getRegistryMetadata().items;
const REGISTRY_ITEMS_BY_NAME = new Map(
  REGISTRY_ITEMS.map((item) => [item.name, item])
);
export const PUBLISHED_REGISTRY_NAMES = new Set(
  REGISTRY_ITEMS.filter((item) => item.meta?.registry !== false).map(
    (item) => item.name
  )
);
const COMPONENT_DOCS_BY_NAME = new Map(
  REGISTRY_ITEMS.filter(hasComponentDocsPage).map((item) => [item.name, item])
);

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

export function renderToolbarButtonsCatalogMarkdown() {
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

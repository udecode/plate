import {
  getDocsCategoryGroups,
  getLocalizedNavTitle,
  normalizeDocsHref,
} from './docs-nav-metadata';
import { resolveDocsDescription } from './docs-page-tree';
import { renderComponentPropsMarkdown } from './docs-reference';
import {
  getAbsoluteUrl,
  getPlateLLMPageMarkdown,
  PLATE_REGISTRY_URL,
} from './llm-http';
import {
  COMPONENT_DOCS_BY_NAME,
  getPlateLLMsIndex,
  PUBLISHED_REGISTRY_NAMES,
  REGISTRY_ITEMS_BY_NAME,
  renderToolbarButtonsCatalogMarkdown,
  stripNestedRootNodes,
} from './llm-llms-index';
import { hrefWithLocale } from './withLocale';

export {
  getPlateLLMsIndex,
  PUBLISHED_REGISTRY_NAMES,
  renderToolbarButtonsCatalogMarkdown,
  stripNestedRootNodes,
};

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

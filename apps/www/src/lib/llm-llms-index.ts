import type { Node as PageTreeNode } from 'fumadocs-core/page-tree';
import {
  llms,
  type LoaderConfig,
  type LoaderOutput,
} from 'fumadocs-core/source';

import { getDocsSidebar, resolveDocsDescription } from './docs-page-tree';
import { getApiReferenceEntrypoints } from './docs-reference';
import {
  formatDocsIndexAnnotation,
  renderToolbarButtonsCatalogMarkdownFromItems,
  summarizeDescription,
} from './docs-reference-markdown';
import { hasComponentDocsPage } from './docs-routes';
import { PLATE_REGISTRY_URL } from './llm-http';
import { BUSINESS_MODULE_COUNT, PRO_SLICE_COUNT } from './pricing';
import { getRegistryMetadata } from './registry-metadata';

const REGISTRY_ITEMS = getRegistryMetadata().items;
export const REGISTRY_ITEMS_BY_NAME = new Map(
  REGISTRY_ITEMS.map((item) => [item.name, item])
);
export const PUBLISHED_REGISTRY_NAMES = new Set(
  REGISTRY_ITEMS.filter((item) => item.meta?.registry !== false).map(
    (item) => item.name
  )
);
export const COMPONENT_DOCS_BY_NAME = new Map(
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
  /^(\s*-\s+\[[^\]]+\])\((\/docs(?:\/[^)#\s]*)?)\)(.*)$/gm;
const TRAILING_SLASHES_REGEX = /\/+$/;
const LLMS_INDEX_DESC_MAX_LENGTH = 72;

function enrichIndexBlock(indexBlock: string, locale: 'cn' | 'en' = 'en') {
  const entrypoints = getApiReferenceEntrypoints();

  return indexBlock.replace(
    DOCS_LINK_LINE_REGEX,
    (full, linkLabel: string, rawPath: string, trailing: string) => {
      const normalized = rawPath.replace(TRAILING_SLASHES_REGEX, '');

      if (!normalized || normalized.endsWith('.md')) return full;

      const slug =
        normalized === '/docs' ? '' : normalized.replace(/^\/docs\//, '');
      const existingDesc = trailing.replace(/^\s*:\s*/, '').trim();
      const desc = summarizeDescription(
        existingDesc || resolveDocsDescription(normalized, locale),
        LLMS_INDEX_DESC_MAX_LENGTH
      );
      const annotation = formatDocsIndexAnnotation(slug, {
        entrypoints,
        registryNames: PUBLISHED_REGISTRY_NAMES,
      });
      const detail = [desc, annotation].filter(Boolean).join(' ');

      return `${linkLabel}(${normalized}.md)${detail ? `: ${detail}` : ''}`;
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
  const lines = [
    '# Plate',
    '',
    '> Package: `platejs` | Copied UI: `npx shadcn@latest add @plate/<name>` | Skill: `npx skills add udecode/plate --skill plate` | Local docs: `node_modules/platejs/dist/docs/llms.txt`',
    '',
    'Read this index once, then open only the `.md` pages your task needs (append `.md` to any `/docs/<path>` URL or send `Accept: text/markdown`).',
    '',
    `- **Free (MIT):** All \`platejs\` packages, plugins, codecs, copied \`@plate/*\` UI kits, BYOK AI, WebMCP, and self-hostable sync.`,
    `- **Plate Pro ($1,490/yr):** Space, Paper, and Plate Agent templates, ${PRO_SLICE_COUNT} copy-owned \`@plate-pro/*\` packs, deploy/upgrade skills, and Playwright suites.`,
    `- **Plate Business ($4,990/yr):** ${BUSINESS_MODULE_COUNT} standalone \`@plate-business/*\` server security packs, Compliance PDF, prepaid PO invoicing, and \`plate verify\` CI.`,
    '- **Compare tiers & buy-vs-build:** [Pricing](/pricing.md) (Free, Pro, Business, Enterprise/OEM).',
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
    `- **Copied UI:** Install editor UI and kits with \`npx shadcn@latest add @plate/<name>\` (for example \`npx shadcn@latest add @plate/editor-markdown\`). Full registry index: ${PLATE_REGISTRY_URL}/registry.json, [shadcn MCP](/docs/agents/mcp.md), and [Toolbar Buttons](/docs/components/toolbar-buttons.md).`,
    '- **Version-locked local docs:** Inside an app with `platejs` installed, read `node_modules/platejs/dist/docs/llms.txt` and `node_modules/platejs/dist/skills/plate/SKILL.md`.',
    '',
    '## Section Bundles',
    '',
    '- [Agents bundle](/llms-agents.txt): Agent setup, skills, and MCP server in one file',
    '- [Pro & Business bundle](/llms-pro.txt): Plate Pro templates, `@plate-pro/*` packs, Business security packs, and `plate verify` CI',
    '- [Pricing](/pricing.md): Free (MIT), Pro ($1,490/yr), Business ($4,990/yr), and Enterprise (Custom)',
    '',
  ];

  if (typeof pageTree.description === 'string' && pageTree.description.trim()) {
    lines.push(`> ${pageTree.description.trim()}`, '');
  }

  for (const child of stripNestedRootNodes(pageTree.children)) {
    lines.push(enrichIndexBlock(formatter.indexNode(child, lang), locale));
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
        const summary = summarizeDescription(
          item.description,
          LLMS_INDEX_DESC_MAX_LENGTH
        );
        const description = summary ? `: ${summary}` : '';

        sectionItems.push(`  - [${label}](${normalized}.md)${description}`);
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

  return lines.join('\n');
}

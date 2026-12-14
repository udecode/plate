import { NextResponse } from 'next/server';

import { PLATE_DEFAULT_REGISTRY_STYLE } from './plate-registry-styles';

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL || 'https://platejs.org';
export const PLATE_REGISTRY_URL = `${SITE_URL}/r/${PLATE_DEFAULT_REGISTRY_STYLE}`;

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

export const PLATE_REGISTRY_MARKDOWN = `## Registry URLs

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

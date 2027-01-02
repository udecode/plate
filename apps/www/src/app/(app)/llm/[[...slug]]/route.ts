import { NextResponse, type NextRequest } from 'next/server';

import {
  createMarkdownNotFoundResponse,
  getAbsoluteUrl,
  getMarkdownResponseHeaders,
  getPlateLLMPageMarkdownFromPage,
  getRegistryDocLLMPageMarkdown,
  safeGetPlateLLMPage,
  stripMarkdownSuffixFromSlug,
} from '@/lib/llm';
import { getPlateLLMSource } from '@/lib/llm-source';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug?: string[] }> }
) {
  const source = getPlateLLMSource();
  const { slug } = await params;
  const pageSlug = stripMarkdownSuffixFromSlug(slug);
  const page = safeGetPlateLLMPage(source, pageSlug, 'en');
  const fallbackDocUrl = pageSlug?.length
    ? getAbsoluteUrl(`/docs/${pageSlug.join('/')}`)
    : getAbsoluteUrl('/docs');
  const docUrl = page ? getAbsoluteUrl(page.url) : fallbackDocUrl;

  const content = page
    ? await getPlateLLMPageMarkdownFromPage({
        docUrl,
        page,
      })
    : getRegistryDocLLMPageMarkdown({ docUrl, locale: 'en', slug: pageSlug });

  if (!content) {
    return createMarkdownNotFoundResponse({ docUrl, locale: 'en' });
  }

  return new NextResponse(content, {
    headers: getMarkdownResponseHeaders(content, docUrl, { varyAccept: true }),
  });
}

export function generateStaticParams() {
  return [{ slug: [] }];
}

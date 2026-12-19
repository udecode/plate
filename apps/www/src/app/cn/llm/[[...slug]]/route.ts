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
import { hrefWithLocale } from '@/lib/withLocale';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug?: string[] }> }
) {
  const { slug } = await params;
  const pageSlug = stripMarkdownSuffixFromSlug(slug);
  const source = getPlateLLMSource();
  const page =
    safeGetPlateLLMPage(source, pageSlug, 'cn') ??
    safeGetPlateLLMPage(source, pageSlug, 'en');
  let fallbackPath: string = '/cn/docs';
  if (pageSlug?.length) {
    fallbackPath = hrefWithLocale(`/docs/${pageSlug.join('/')}`, 'cn');
  }
  const docUrl = page
    ? getAbsoluteUrl(hrefWithLocale(page.url, 'cn'))
    : getAbsoluteUrl(fallbackPath);

  const content = page
    ? await getPlateLLMPageMarkdownFromPage({
        docUrl,
        page,
      })
    : getRegistryDocLLMPageMarkdown({
        docUrl,
        locale: 'cn',
        slug: pageSlug,
      });

  if (!content) {
    return createMarkdownNotFoundResponse({ docUrl, locale: 'cn' });
  }

  return new NextResponse(content, {
    headers: getMarkdownResponseHeaders(content, docUrl, { varyAccept: true }),
  });
}

export function generateStaticParams() {
  return [{ slug: [] }];
}

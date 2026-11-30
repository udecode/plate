import { notFound } from 'next/navigation';
import { NextResponse, type NextRequest } from 'next/server';

import {
  getAbsoluteUrl,
  getMarkdownResponseHeaders,
  getPlateLLMPageMarkdownFromPage,
  getRegistryDocLLMPageMarkdown,
  getSectionBundleMarkdown,
  isSectionBundleSlug,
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

  if (pageSlug?.length === 1 && isSectionBundleSlug(pageSlug[0])) {
    const bundleUrl = getAbsoluteUrl(`/cn/docs/${pageSlug[0]}.md`);
    const bundle = await getSectionBundleMarkdown({
      locale: 'cn',
      section: pageSlug[0],
      source,
    });

    if (bundle) {
      return new NextResponse(bundle, {
        headers: getMarkdownResponseHeaders(bundle, bundleUrl),
      });
    }
  }

  const page = source.getPage(pageSlug, 'cn') ?? source.getPage(pageSlug, 'en');
  const fallbackPath = pageSlug?.length
    ? hrefWithLocale(`/docs/${pageSlug.join('/')}`, 'cn')
    : '/cn/docs';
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
        slug: pageSlug,
      });

  if (!content) {
    notFound();
  }

  return new NextResponse(content, {
    headers: getMarkdownResponseHeaders(content, docUrl),
  });
}

export function generateStaticParams() {
  return [{ slug: [] }];
}

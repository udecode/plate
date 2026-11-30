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

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug?: string[] }> }
) {
  const source = getPlateLLMSource();
  const { slug } = await params;
  const pageSlug = stripMarkdownSuffixFromSlug(slug);

  if (pageSlug?.length === 1 && isSectionBundleSlug(pageSlug[0])) {
    const bundleUrl = getAbsoluteUrl(`/docs/${pageSlug[0]}.md`);
    const bundle = await getSectionBundleMarkdown({
      locale: 'en',
      section: pageSlug[0],
      source,
    });

    if (bundle) {
      return new NextResponse(bundle, {
        headers: getMarkdownResponseHeaders(bundle, bundleUrl),
      });
    }
  }

  const page = source.getPage(pageSlug, 'en');
  const fallbackDocUrl = pageSlug?.length
    ? getAbsoluteUrl(`/docs/${pageSlug.join('/')}`)
    : getAbsoluteUrl('/docs');
  const docUrl = page ? getAbsoluteUrl(page.url) : fallbackDocUrl;

  const content = page
    ? await getPlateLLMPageMarkdownFromPage({
        docUrl,
        page,
      })
    : getRegistryDocLLMPageMarkdown({ docUrl, slug: pageSlug });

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

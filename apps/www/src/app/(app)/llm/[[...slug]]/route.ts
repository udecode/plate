import { notFound } from 'next/navigation';
import { NextResponse, type NextRequest } from 'next/server';

import {
  getAbsoluteUrl,
  getComponentLLMPageMarkdown,
  getPlateLLMPageMarkdownFromPage,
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
  const page = source.getPage(pageSlug, 'en');

  const content = page
    ? await getPlateLLMPageMarkdownFromPage({
        docUrl: getAbsoluteUrl(page.url),
        page,
      })
    : getComponentLLMPageMarkdown({ slug: pageSlug });

  if (!content) {
    notFound();
  }

  return new NextResponse(content, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
    },
  });
}

export function generateStaticParams() {
  return [{ slug: [] }];
}

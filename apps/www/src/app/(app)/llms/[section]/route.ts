import { notFound } from 'next/navigation';
import { NextResponse, type NextRequest } from 'next/server';

import {
  DOCS_SECTION_BUNDLES,
  getAbsoluteUrl,
  getMarkdownResponseHeaders,
  getSectionBundleMarkdown,
  isSectionBundleSlug,
} from '@/lib/llm';
import { getPlateLLMSource } from '@/lib/llm-source';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ section: string }> }
) {
  const { section } = await params;

  if (!isSectionBundleSlug(section)) {
    notFound();
  }

  const bundleUrl = getAbsoluteUrl(`/llms-${section}.txt`);
  const bundle = await getSectionBundleMarkdown({
    locale: 'en',
    section,
    source: getPlateLLMSource(),
  });

  if (!bundle) {
    notFound();
  }

  return new NextResponse(bundle, {
    headers: getMarkdownResponseHeaders(bundle, bundleUrl),
  });
}

export function generateStaticParams() {
  return DOCS_SECTION_BUNDLES.map((section) => ({ section }));
}

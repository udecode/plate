import { notFound } from 'next/navigation';
import { NextResponse, type NextRequest } from 'next/server';

import {
  type DocsSectionBundleSlug,
  getAbsoluteUrl,
  getMarkdownResponseHeaders,
  getSectionBundleMarkdown,
  isSectionBundleSlug,
} from '@/lib/llm';
import { getPlateLLMSource } from '@/lib/llm-source';

const SECTION_BUNDLES: readonly DocsSectionBundleSlug[] = [
  'agents',
  'guides',
  'plugins',
  'plite',
];

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ section: string }> }
) {
  const { section } = await params;

  if (!isSectionBundleSlug(section)) {
    notFound();
  }

  const bundleUrl = getAbsoluteUrl(`/cn/llms-${section}.txt`);
  const bundle = await getSectionBundleMarkdown({
    locale: 'cn',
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
  return SECTION_BUNDLES.map((section) => ({ section }));
}

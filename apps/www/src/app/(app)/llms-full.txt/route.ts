import { NextResponse } from 'next/server';

import {
  filterMainDocsPages,
  getLLMsTextResponseHeaders,
  getPlateLLMFullMarkdown,
} from '@/lib/llm';
import { getPlateLLMSource } from '@/lib/llm-source';

let fullMarkdownPromise: Promise<string> | null = null;

function getCachedFullMarkdown() {
  if (process.env.NODE_ENV === 'development') {
    const source = getPlateLLMSource();

    return getPlateLLMFullMarkdown(filterMainDocsPages(source.getPages('en')));
  }

  fullMarkdownPromise ??= getPlateLLMFullMarkdown(
    filterMainDocsPages(getPlateLLMSource().getPages('en'))
  ).catch((error: unknown) => {
    fullMarkdownPromise = null;
    throw error;
  });

  return fullMarkdownPromise;
}

export async function GET() {
  const text = await getCachedFullMarkdown();

  return new NextResponse(text, {
    headers: getLLMsTextResponseHeaders(text),
  });
}

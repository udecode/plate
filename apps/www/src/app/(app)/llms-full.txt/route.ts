import { NextResponse } from 'next/server';

import {
  filterMainDocsPages,
  getPlateLLMFullMarkdown,
  MARKDOWN_CACHE_CONTROL,
} from '@/lib/llm';
import { getPlateLLMSource } from '@/lib/llm-source';

export async function GET() {
  const source = getPlateLLMSource();

  return new NextResponse(
    await getPlateLLMFullMarkdown(filterMainDocsPages(source.getPages('en'))),
    {
      headers: {
        'Cache-Control': MARKDOWN_CACHE_CONTROL,
        'Content-Type': 'text/plain; charset=utf-8',
      },
    }
  );
}

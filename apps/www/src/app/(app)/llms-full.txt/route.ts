import { NextResponse } from 'next/server';

import { filterMainDocsPages, getPlateLLMFullMarkdown } from '@/lib/llm';
import { getPlateLLMSource } from '@/lib/llm-source';

export async function GET() {
  const source = getPlateLLMSource();

  return new NextResponse(
    await getPlateLLMFullMarkdown(filterMainDocsPages(source.getPages('en'))),
    {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
      },
    }
  );
}

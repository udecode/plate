import { NextResponse } from 'next/server';

import { getPlateLLMsIndex, MARKDOWN_CACHE_CONTROL } from '@/lib/llm';
import { source } from '@/lib/source';

export function GET() {
  return new NextResponse(getPlateLLMsIndex(source, 'en'), {
    headers: {
      'Cache-Control': MARKDOWN_CACHE_CONTROL,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}

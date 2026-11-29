import { NextResponse } from 'next/server';

import { getPlateLLMsIndex } from '@/lib/llm';
import { source } from '@/lib/source';

export function GET() {
  return new NextResponse(getPlateLLMsIndex(source, 'en'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}

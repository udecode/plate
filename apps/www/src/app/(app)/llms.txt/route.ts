import { NextResponse } from 'next/server';

import { getLLMsTextResponseHeaders, getPlateLLMsIndex } from '@/lib/llm';
import { source } from '@/lib/source';

export function GET() {
  const text = getPlateLLMsIndex(source, 'en');

  return new NextResponse(text, {
    headers: getLLMsTextResponseHeaders(text),
  });
}

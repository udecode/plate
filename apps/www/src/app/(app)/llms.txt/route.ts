import { NextResponse } from 'next/server';

import { getLLMsTextResponseHeaders, getPlateLLMsIndex } from '@/lib/llm';
import { source } from '@/lib/source';

export function GET() {
  const text = [
    getPlateLLMsIndex(source, 'en').trimEnd(),
    '',
    '## Editor benchmarks and comparisons',
    '',
    '- [Editor benchmarks](/bench.md)',
    '- [Compare editors](/compare.md)',
    '',
  ].join('\n');

  return new NextResponse(text, {
    headers: getLLMsTextResponseHeaders(text),
  });
}

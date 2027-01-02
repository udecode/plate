import { NextResponse } from 'next/server';

import { getBenchmark } from '@/lib/bench/loader';
import { renderCompareMarkdown } from '@/lib/bench/markdown';
import { getAbsoluteUrl, getMarkdownResponseHeaders } from '@/lib/llm-http';

export function GET() {
  const markdown = renderCompareMarkdown(getBenchmark());

  return new NextResponse(markdown, {
    headers: {
      ...getMarkdownResponseHeaders(markdown, getAbsoluteUrl('/compare'), {
        varyAccept: true,
      }),
      'X-Robots-Tag': 'noindex',
    },
  });
}

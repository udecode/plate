import { NextResponse } from 'next/server';

import { getBenchmark } from '@/lib/bench/loader';
import { renderBenchMarkdown } from '@/lib/bench/markdown';
import { getAbsoluteUrl, getMarkdownResponseHeaders } from '@/lib/llm-http';

export function GET() {
  const markdown = renderBenchMarkdown(getBenchmark());

  return new NextResponse(markdown, {
    headers: {
      ...getMarkdownResponseHeaders(markdown, getAbsoluteUrl('/bench'), {
        varyAccept: true,
      }),
      'X-Robots-Tag': 'noindex',
    },
  });
}

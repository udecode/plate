import { NextResponse } from 'next/server';

import { getAbsoluteUrl, getMarkdownResponseHeaders } from '@/lib/llm';
import { renderPricingMarkdown } from '@/lib/pricing';

export function GET() {
  const markdown = renderPricingMarkdown();

  return new NextResponse(markdown, {
    headers: {
      ...getMarkdownResponseHeaders(markdown, getAbsoluteUrl('/pricing'), {
        varyAccept: true,
      }),
      'X-Robots-Tag': 'noindex',
    },
  });
}

import { rewritePath } from 'fumadocs-core/negotiation';
import { type NextRequest, NextResponse } from 'next/server';

const MARKDOWN_EXTENSION_REGEX = /\.md$/;
const UNSTYLED_REGISTRY_ITEM_REGEX = /^\/r\/([a-z0-9-]+\.json)$/;
const AGENT_DISCOVERY_LINK =
  '</llms.txt>; rel="describedby"; type="text/plain", </.well-known/skills/index.json>; rel="service-meta"';
const markdownRewrites = [
  rewritePath('/cn/docs{/*path}', '/cn/llm{/*path}'),
  rewritePath('/docs{/*path}', '/llm{/*path}'),
];
const PRICING_MARKDOWN_PATHS = new Set(['/pricing', '/cn/pricing']);

function parseMediaQuality(header: string, targetType: string): number | null {
  let best: number | null = null;

  for (const part of header.split(',')) {
    const [rawType, ...params] = part.trim().split(';');
    if (rawType?.trim().toLowerCase() !== targetType) continue;

    let q = 1;
    for (const param of params) {
      const [key, rawValue] = param.trim().split('=');
      if (key?.trim().toLowerCase() === 'q' && rawValue !== undefined) {
        const parsed = Number.parseFloat(rawValue.trim());
        if (!Number.isNaN(parsed)) {
          q = Math.max(0, Math.min(1, parsed));
        }
      }
    }

    best = best === null ? q : Math.max(best, q);
  }

  return best;
}

export function prefersMarkdown(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;

  const mdQuality = parseMediaQuality(acceptHeader, 'text/markdown');
  if (mdQuality === null || mdQuality <= 0) return false;

  const htmlQuality =
    parseMediaQuality(acceptHeader, 'text/html') ??
    parseMediaQuality(acceptHeader, 'text/*') ??
    parseMediaQuality(acceptHeader, '*/*');
  if (htmlQuality !== null && htmlQuality > mdQuality) return false;

  return true;
}

export function getMarkdownRewrite(pathname: string) {
  const hasMarkdownExtension = pathname.endsWith('.md');
  const docsPathname = hasMarkdownExtension
    ? pathname.replace(MARKDOWN_EXTENSION_REGEX, '')
    : pathname;

  if (PRICING_MARKDOWN_PATHS.has(docsPathname)) {
    return '/pricing.md';
  }

  for (const rewriteEntry of markdownRewrites) {
    const rewrittenPathname = rewriteEntry.rewrite(docsPathname);

    if (rewrittenPathname) {
      return rewrittenPathname;
    }
  }

  return null;
}

export function proxy(request: NextRequest) {
  const { pathname: requestPathname } = request.nextUrl;

  if (requestPathname === '/dev' || requestPathname.startsWith('/dev/')) {
    if (process.env.NODE_ENV === 'production') {
      return new NextResponse(null, {
        headers: {
          'Cache-Control': 'public, max-age=300, s-maxage=3600',
          'X-Robots-Tag': 'noindex, nofollow',
        },
        status: 404,
      });
    }

    const response = NextResponse.next();
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  }

  if (requestPathname === '/og.png') {
    const url = request.nextUrl.clone();
    url.pathname = '/og';

    return NextResponse.rewrite(url);
  }

  const registryItemMatch = UNSTYLED_REGISTRY_ITEM_REGEX.exec(requestPathname);

  if (registryItemMatch && registryItemMatch[1] !== 'registries.json') {
    const url = request.nextUrl.clone();
    url.pathname = `/r/default/${registryItemMatch[1]}`;

    return NextResponse.rewrite(url);
  }

  const pathname = getMarkdownRewrite(requestPathname);

  if (!pathname || pathname === requestPathname) {
    return NextResponse.next();
  }

  const isNegotiatedRoute = !requestPathname.endsWith('.md');

  if (isNegotiatedRoute && !prefersMarkdown(request.headers.get('accept'))) {
    const response = NextResponse.next();
    response.headers.set('Vary', 'Accept');
    response.headers.set('Link', AGENT_DISCOVERY_LINK);

    return response;
  }

  const url = request.nextUrl.clone();
  url.pathname = pathname;

  const response = NextResponse.rewrite(url);

  if (isNegotiatedRoute) {
    response.headers.set('Vary', 'Accept');
  }

  return response;
}

export const config = {
  matcher: [
    '/dev',
    '/dev/:path*',
    '/og.png',
    '/r/:name',
    '/docs',
    '/docs.md',
    '/docs/:path*',
    '/cn/docs',
    '/cn/docs.md',
    '/cn/docs/:path*',
    '/pricing',
    '/cn/pricing',
    '/cn/pricing.md',
  ],
};

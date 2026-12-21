import { rewritePath } from 'fumadocs-core/negotiation';
import { type NextRequest, NextResponse } from 'next/server';

import docsRedirects from '../docs-redirects.json';

const MARKDOWN_EXTENSION_REGEX = /\.md$/;
const TRAILING_SLASH_REGEX = /\/+$/;
const DOCS_REDIRECT_MAP = new Map<string, string>(
  Object.entries(docsRedirects)
);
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

export function getDocsRedirectDestination(pathname: string): string | null {
  const normalized =
    pathname.length > 1 ? pathname.replace(TRAILING_SLASH_REGEX, '') : pathname;
  const isCn = normalized.startsWith('/cn/');
  const localePrefix = isCn ? '/cn' : '';
  const withoutLocale = isCn ? normalized.slice(3) : normalized;

  if (withoutLocale.startsWith('/llm/')) {
    const docsPath = `/docs${withoutLocale.slice(4)}`;
    const target = DOCS_REDIRECT_MAP.get(docsPath);
    if (!target) return null;

    return `${localePrefix}${target.split('#')[0].replace(/^\/docs/, '/llm')}`;
  }

  if (withoutLocale.endsWith('.md')) {
    const docsPath = withoutLocale.slice(0, -3);
    const target = DOCS_REDIRECT_MAP.get(docsPath);
    if (!target) return null;

    return `${localePrefix}${target.split('#')[0]}.md`;
  }

  const target = DOCS_REDIRECT_MAP.get(withoutLocale);
  if (!target) return null;

  return `${localePrefix}${target}`;
}

export function proxy(request: NextRequest) {
  const { pathname: requestPathname } = request.nextUrl;

  const docsRedirect = getDocsRedirectDestination(requestPathname);
  if (docsRedirect) {
    const redirectUrl = new URL(docsRedirect, request.url);
    if (request.nextUrl.search) {
      redirectUrl.search = request.nextUrl.search;
    }

    return NextResponse.redirect(redirectUrl, 308);
  }

  if (requestPathname === '/dev' || requestPathname.startsWith('/dev/')) {
    const isPublicBenchmark =
      requestPathname === '/dev/editor-perf' ||
      requestPathname.startsWith('/dev/editor-perf/');
    const isLocalBrowserProdLoopback =
      !process.env.VERCEL &&
      !process.env.VERCEL_ENV &&
      process.env.PLATE_WWW_BROWSER_PROD === '1' &&
      (request.nextUrl.hostname === '127.0.0.1' ||
        request.nextUrl.hostname === 'localhost');

    if (
      process.env.NODE_ENV === 'production' &&
      !isPublicBenchmark &&
      !isLocalBrowserProdLoopback
    ) {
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
    '/llm/:path*',
    '/cn/llm/:path*',
    '/pricing',
    '/cn/pricing',
    '/cn/pricing.md',
  ],
};

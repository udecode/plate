import { rewritePath } from 'fumadocs-core/negotiation';
import { type NextRequest, NextResponse } from 'next/server';

import docsRedirects from '../docs-redirects.json';

const MARKDOWN_EXTENSION_REGEX = /\.md$/;
const TRAILING_SLASH_REGEX = /\/+$/;
const DOCS_REDIRECT_MAP = new Map<string, string>(
  Object.entries(docsRedirects)
);
const UNSTYLED_REGISTRY_ITEM_REGEX = /^\/r\/([a-z0-9-]+\.json)$/;
const AGENT_DISCOVERY_LINKS = [
  '</llms.txt>; rel="describedby"; type="text/plain"',
  '</.well-known/skills/index.json>; rel="service-meta"',
];
const markdownRewrites = [
  rewritePath('/cn/docs{/*path}', '/cn/llm{/*path}'),
  rewritePath('/docs{/*path}', '/llm{/*path}'),
];
const TOP_LEVEL_MARKDOWN_PATHS = new Map<string, string>([
  ['/bench', '/bench.md'],
  ['/cn/pricing', '/pricing.md'],
  ['/compare', '/compare.md'],
  ['/pricing', '/pricing.md'],
]);

function normalizePathname(pathname: string): string {
  return pathname.length > 1
    ? pathname.replace(TRAILING_SLASH_REGEX, '')
    : pathname;
}

function getHtmlDiscoveryLinkHeader(normalizedRequestPathname: string): string {
  const alternatePath =
    TOP_LEVEL_MARKDOWN_PATHS.get(normalizedRequestPathname) ??
    `${normalizedRequestPathname}.md`;

  return [
    `<${alternatePath}>; rel="alternate"; type="text/markdown"`,
    ...AGENT_DISCOVERY_LINKS,
  ].join(', ');
}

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
  const normalizedPathname = normalizePathname(pathname);
  const hasMarkdownExtension = normalizedPathname.endsWith('.md');
  const docsPathname = hasMarkdownExtension
    ? normalizedPathname.replace(MARKDOWN_EXTENSION_REGEX, '')
    : normalizedPathname;

  const topLevelTarget = TOP_LEVEL_MARKDOWN_PATHS.get(docsPathname);
  if (topLevelTarget) {
    return topLevelTarget;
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
  const withoutLocale = isCn ? normalized.slice(3) : normalized;
  const isLlm = withoutLocale.startsWith('/llm/');
  const docsPath = withoutLocale
    .replace(/^\/llm\//, '/docs/')
    .replace(MARKDOWN_EXTENSION_REGEX, '');
  const target = DOCS_REDIRECT_MAP.get(docsPath);
  if (!target) return null;

  const isDocs = target.startsWith('/docs');
  const prefix = isCn && isDocs ? '/cn' : '';
  if (isLlm || withoutLocale.endsWith('.md')) {
    const [page] = target.split('#');
    if (isLlm && isDocs) return prefix + page.replace(/^\/docs/, '/llm');
    return `${prefix}${page}.md`;
  }

  return prefix + target;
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
    const isLocalBrowserProdLoopback =
      !process.env.VERCEL &&
      !process.env.VERCEL_ENV &&
      process.env.PLATE_WWW_BROWSER_PROD === '1' &&
      (request.nextUrl.hostname === '127.0.0.1' ||
        request.nextUrl.hostname === 'localhost');

    if (process.env.NODE_ENV === 'production' && !isLocalBrowserProdLoopback) {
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

  const normalizedRequestPathname = normalizePathname(requestPathname);
  const pathname = getMarkdownRewrite(normalizedRequestPathname);

  if (!pathname || pathname === normalizedRequestPathname) {
    return NextResponse.next();
  }

  const isNegotiatedRoute = !normalizedRequestPathname.endsWith('.md');

  if (isNegotiatedRoute && !prefersMarkdown(request.headers.get('accept'))) {
    const response = NextResponse.next();
    response.headers.set('Vary', 'Accept');
    response.headers.set(
      'Link',
      getHtmlDiscoveryLinkHeader(normalizedRequestPathname)
    );

    return response;
  }

  const url = new URL(pathname, request.url);
  if (request.nextUrl.search) {
    url.search = request.nextUrl.search;
  }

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
    '/bench',
    '/compare',
    '/pricing',
    '/cn/pricing',
    '/cn/pricing.md',
  ],
};

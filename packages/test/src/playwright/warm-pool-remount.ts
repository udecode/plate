import type { Page } from '@playwright/test';

import type { WarmPageEntry } from './warm-pool-instrument';

export const readHttpOrigin = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
};

export const flushPendingNewDocumentScripts = async (entry: WarmPageEntry) => {
  if (!entry.cdpSession || entry.pendingNewDocumentScripts.length === 0) return;
  const scripts = entry.pendingNewDocumentScripts.splice(0);
  await Promise.all(
    scripts.map(async (source) => {
      try {
        const result = (await entry.cdpSession!.send(
          'Page.addScriptToEvaluateOnNewDocument',
          { source }
        )) as { identifier?: string };
        if (typeof result?.identifier === 'string') {
          entry.transientNewDocumentScriptIds.push(result.identifier);
        }
      } catch {
        // Ignore detached sessions.
      }
    })
  );
};

export const isNonDocumentRoutePattern = (
  pattern: unknown,
  currentUrl: string
): boolean => {
  if (typeof pattern === 'function') {
    const pageOrigin = readHttpOrigin(currentUrl);
    if (!pageOrigin) return false;
    try {
      const matcher = pattern as (url: URL) => boolean;
      return (
        !matcher(new URL(currentUrl)) &&
        !matcher(new URL('/_next/static/chunk.js', pageOrigin))
      );
    } catch {
      return false;
    }
  }
  if (typeof pattern !== 'string') return false;
  if (pattern.startsWith('**/api/')) return true;
  if (pattern.startsWith('http://') || pattern.startsWith('https://')) {
    const patternOrigin = readHttpOrigin(pattern);
    const pageOrigin = readHttpOrigin(currentUrl);
    if (patternOrigin && (!pageOrigin || patternOrigin !== pageOrigin)) {
      return true;
    }
  }
  return false;
};

export const tryRemountInPlace = async (entry: WarmPageEntry, url: string) => {
  const currentUrl = entry.page.url();
  let sameRoute = false;
  let samePathname = false;
  let crossExampleSlug: string | null = null;
  let targetHref = '';
  try {
    if (currentUrl && currentUrl !== 'about:blank') {
      const current = new URL(currentUrl);
      const target = new URL(url, current.origin);
      targetHref = target.href;
      samePathname =
        target.origin === current.origin &&
        target.pathname === current.pathname;
      sameRoute =
        samePathname &&
        target.search === current.search &&
        target.hash === current.hash;
      if (!sameRoute && target.origin === current.origin) {
        const currentDir = current.pathname.slice(
          0,
          current.pathname.lastIndexOf('/') + 1
        );
        const targetDir = target.pathname.slice(
          0,
          target.pathname.lastIndexOf('/') + 1
        );
        if (
          currentDir === targetDir &&
          currentDir.startsWith('/examples/') &&
          currentDir !== '/examples/'
        ) {
          const slug = target.pathname
            .slice(targetDir.length)
            .replace(/\/$/u, '');
          if (slug && !slug.includes('/')) {
            crossExampleSlug = slug;
          }
        }
      }
    }
  } catch {
    sameRoute = false;
    samePathname = false;
    crossExampleSlug = null;
  }

  if (!sameRoute && !samePathname && !crossExampleSlug) return null;

  entry.resetPending = false;
  const remounted = await entry.page
    .evaluate(
      async ({
        exampleId,
        href,
        requiresQuerySupport,
      }: {
        exampleId: string | null;
        href: string;
        requiresQuerySupport: boolean;
      }) => {
        const controller = (
          window as {
            __EDITOR_EXAMPLE_RESET__?: {
              isMounted?: () => boolean;
              mount?: (opts?: {
                exampleId?: string;
                url?: string;
              }) => Promise<void> | void;
              supportsExample?: (id: string) => boolean;
              supportsQueryChange?: boolean;
            };
          }
        ).__EDITOR_EXAMPLE_RESET__;
        if (
          typeof controller?.mount !== 'function' ||
          controller.isMounted?.() === true
        ) {
          return false;
        }
        if (requiresQuerySupport && controller.supportsQueryChange !== true) {
          return false;
        }
        if (
          exampleId &&
          typeof controller.supportsExample === 'function' &&
          !controller.supportsExample(exampleId)
        ) {
          return false;
        }
        window.getSelection()?.removeAllRanges();
        await controller.mount({
          ...(exampleId ? { exampleId } : {}),
          url: href || window.location.href,
        });
        return true;
      },
      {
        exampleId: crossExampleSlug,
        href: targetHref,
        requiresQuerySupport: !sameRoute && !crossExampleSlug && samePathname,
      }
    )
    .catch(() => false);

  if (remounted) {
    return {
      ok: () => true,
      status: () => 200,
      url: () => entry.page.url(),
    } as unknown as Awaited<ReturnType<Page['goto']>>;
  }

  entry.resetPending = true;
  return null;
};

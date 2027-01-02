'use client';

import { ArrowUpRight, RotateCw } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  BLOCK_FRAME_HEIGHT_CLASSES,
  BLOCK_FRAME_HEIGHT_PX,
  resolveBlockPreviewHeightTier,
} from '@/lib/block-frame-height';
import { cn } from '@/lib/utils';
import { isAppPreview } from '@/previews/manifest';

import {
  type BlockFrameItem,
  BlockPreviewHeader,
} from './block-preview-header';
import {
  BlockPreviewToolbar,
  type BlockView,
  type BlockViewport,
} from './block-preview-toolbar';
import { BlockSourceView } from './block-source-view';

const COPY = {
  cn: {
    loadingPreview: '正在加载预览…',
    open: '在新标签页打开',
    previewFailed: '预览加载失败。',
    previewTimeout: '预览 12 秒后仍未加载，可能被网络或浏览器扩展拦截。',
    retry: '重试',
  },
  en: {
    loadingPreview: 'Loading preview…',
    open: 'Open in new tab',
    previewFailed: 'The preview failed to load.',
    previewTimeout:
      'The preview has not loaded after 12 seconds. The network or a browser extension may be blocking it.',
    retry: 'Retry',
  },
} as const;

const VIEWPORT_WIDTHS: Record<BlockViewport, string> = {
  desktop: '100%',
  mobile: '390px',
  tablet: '640px',
};

const PREVIEW_TIMEOUT_MS = 12_000;

function hasRenderedPreview(doc: Document): boolean {
  const root = doc.querySelector('[data-block-preview]') ?? doc.body;

  if (!root) return false;

  for (const child of root.children) {
    const tag = child.tagName;

    if (
      tag === 'LINK' ||
      tag === 'SCRIPT' ||
      tag === 'STYLE' ||
      tag === 'TEMPLATE'
    ) {
      continue;
    }

    const rect = child.getBoundingClientRect();

    if (rect.width > 0 && rect.height > 0) return true;
  }

  return false;
}

export function BlockPreviewFrame({
  block,
  iframeHeight,
  locale,
  matchedKeywords,
  showInstallCommand,
}: {
  block: BlockFrameItem;
  iframeHeight?: number;
  locale: 'cn' | 'en';
  matchedKeywords?: readonly string[];
  showInstallCommand?: boolean;
}) {
  const copy = COPY[locale];
  const [view, setView] = React.useState<BlockView>('preview');
  const [viewport, setViewport] = React.useState<BlockViewport>('desktop');
  const [iframeKey, setIframeKey] = React.useState(0);
  const [iframeLoaded, setIframeLoaded] = React.useState(false);
  const [iframeFailed, setIframeFailed] = React.useState(false);
  const [iframeTimedOut, setIframeTimedOut] = React.useState(false);
  const [nearViewport, setNearViewport] = React.useState(false);
  const [codeOpened, setCodeOpened] = React.useState(false);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const readyCleanupRef = React.useRef<(() => void) | null>(null);
  const previewHref = `/blocks/${block.slug}`;
  const heightTier = resolveBlockPreviewHeightTier(
    block.previewHeight,
    iframeHeight
  );
  const canvasHeight = BLOCK_FRAME_HEIGHT_CLASSES[heightTier];

  // Mount the iframe once it nears the viewport (300px) and unmount only after
  // it scrolls well past (2400px) so 20-item tabs stay light on mobile RAM
  // without losing state while comparing neighboring demos.
  React.useEffect(() => {
    const node = canvasRef.current;

    if (!node) return undefined;

    const mountObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
        }
      },
      { rootMargin: '300px 0px' }
    );
    const keepAliveObserver = new IntersectionObserver(
      (entries) => {
        if (
          entries.every(
            (entry) =>
              !entry.isIntersecting && entry.boundingClientRect.height > 0
          )
        ) {
          setNearViewport(false);
          setIframeLoaded(false);
          setIframeFailed(false);
          setIframeTimedOut(false);
        }
      },
      { rootMargin: '2400px 0px' }
    );

    mountObserver.observe(node);
    keepAliveObserver.observe(node);

    return () => {
      mountObserver.disconnect();
      keepAliveObserver.disconnect();
    };
  }, []);

  React.useEffect(() => {
    const timeout = nearViewport
      ? window.setTimeout(() => setIframeTimedOut(true), PREVIEW_TIMEOUT_MS)
      : undefined;

    return () => {
      window.clearTimeout(timeout);
      readyCleanupRef.current?.();
      readyCleanupRef.current = null;
    };
  }, [iframeKey, nearViewport]);

  const handleIframeLoad = () => {
    readyCleanupRef.current?.();
    readyCleanupRef.current = null;

    const iframe = iframeRef.current;
    let doc: Document | null = null;

    try {
      doc = iframe?.contentDocument ?? null;
    } catch {
      setIframeLoaded(true);
      return;
    }

    if (!doc) {
      setIframeLoaded(true);
      return;
    }

    let rafId = 0;
    let observer: MutationObserver | null = null;
    const cleanup = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      observer = null;
    };
    const markReady = () => {
      cleanup();
      rafId = window.requestAnimationFrame(() => {
        setIframeLoaded(true);
      });
    };

    if (hasRenderedPreview(doc)) {
      markReady();
      readyCleanupRef.current = cleanup;
      return;
    }

    const target = doc.querySelector('[data-block-preview]') ?? doc.body;

    if (!target) {
      markReady();
      readyCleanupRef.current = cleanup;
      return;
    }

    observer = new MutationObserver(() => {
      if (doc && hasRenderedPreview(doc)) {
        markReady();
      }
    });
    observer.observe(target, { childList: true, subtree: true });
    readyCleanupRef.current = cleanup;
  };

  const refresh = () => {
    setView('preview');
    setIframeLoaded(false);
    setIframeFailed(false);
    setIframeTimedOut(false);
    setIframeKey((key) => key + 1);
  };

  const showPreviewFallback = iframeFailed || (iframeTimedOut && !iframeLoaded);

  return (
    <section
      aria-label={block.title}
      className="flex min-w-0 scroll-mt-44 flex-col gap-2 md:scroll-mt-32"
      data-frame-height={BLOCK_FRAME_HEIGHT_PX[heightTier].desktop}
      data-height-tier={heightTier}
      data-slot="block-preview-frame"
      id={block.slug}
    >
      <BlockPreviewHeader
        block={block}
        locale={locale}
        matchedKeywords={matchedKeywords}
      />

      <BlockPreviewToolbar
        canInstall={
          showInstallCommand ??
          (block.tier === 'MIT' && !isAppPreview(block.slug))
        }
        locale={locale}
        slug={block.slug}
        view={view}
        viewport={viewport}
        onRefresh={refresh}
        onViewChange={(next) => {
          if (next === 'code') setCodeOpened(true);
          setView(next);
        }}
        onViewportChange={(next) => {
          setViewport(next);
          setView('preview');
        }}
      />

      <div
        ref={canvasRef}
        className={cn(
          'relative overflow-hidden rounded-xl border border-border/80 bg-muted/30 shadow-xs',
          canvasHeight,
          view === 'code' && 'hidden'
        )}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 [background-image:radial-gradient(var(--color-border)_1px,transparent_1px)] [background-size:16px_16px]"
        />
        <div
          className={cn(
            'relative mx-auto h-full overflow-hidden bg-background transition-[max-width] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
            viewport !== 'desktop' && 'border-x border-border/80 shadow-xs'
          )}
          style={{ maxWidth: VIEWPORT_WIDTHS[viewport] }}
        >
          {nearViewport && (
            <iframe
              key={iframeKey}
              ref={iframeRef}
              className="size-full bg-background"
              allow="clipboard-read; clipboard-write; fullscreen; microphone"
              referrerPolicy="strict-origin-when-cross-origin"
              // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] The frame renders this site's own registry demo route, which needs scripts and its origin for hydration and local storage; the remaining sandbox capabilities stay explicit.
              sandbox="allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts"
              src={`/view/${block.slug}`}
              title={block.title}
              onError={() => setIframeFailed(true)}
              onLoad={handleIframeLoad}
            />
          )}
          {showPreviewFallback ? (
            <div
              className="absolute inset-0 flex items-center justify-center bg-background p-6"
              role="alert"
            >
              <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                <p className="text-sm text-pretty text-muted-foreground">
                  {iframeFailed ? copy.previewFailed : copy.previewTimeout}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    className="h-8 gap-1.5 shadow-none pointer-coarse:h-10"
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={refresh}
                  >
                    <RotateCw />
                    {copy.retry}
                  </Button>
                  <Button
                    asChild
                    className="h-8 gap-1.5 shadow-none pointer-coarse:h-10"
                    size="sm"
                    variant="outline"
                  >
                    <Link
                      href={{ pathname: previewHref }}
                      prefetch={false}
                      target="_blank"
                    >
                      {copy.open}
                      <ArrowUpRight />
                    </Link>
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            !iframeLoaded && (
              <div
                className="absolute inset-0 flex items-start justify-center bg-background pt-24 md:items-center md:pt-0"
                role="status"
              >
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Spinner className="size-4" />
                  <span>{copy.loadingPreview}</span>
                </div>
              </div>
            )
          )}
        </div>
      </div>

      {codeOpened && (
        <div className={cn(view !== 'code' && 'hidden')}>
          <BlockSourceView
            className={canvasHeight}
            locale={locale}
            slug={block.slug}
          />
        </div>
      )}
    </section>
  );
}

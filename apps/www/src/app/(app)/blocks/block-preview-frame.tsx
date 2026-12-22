'use client';

import { ArrowUpRight, RotateCw } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  BLOCK_FRAME_HEIGHT_CLASSES,
  BLOCK_FRAME_HEIGHT_PX,
  type BlockPreviewHeightTier,
  resolveBlockPreviewHeightTier,
} from '@/lib/block-frame-height';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import { isAppPreview } from '@/previews/manifest';

import {
  BlockPreviewToolbar,
  type BlockView,
  type BlockViewport,
} from './block-preview-toolbar';
import { BlockSourceView } from './block-source-view';
import type { BlockTier } from './blocks-catalog';

export type BlockFrameItem = {
  createHref?: string;
  description: string;
  docHref: string;
  previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
  proPack?: string;
  slug: string;
  tier?: BlockTier;
  title: string;
};

const COPY = {
  cn: {
    builder: '构建器',
    docs: '文档',
    open: '在新标签页打开',
    previewFailed: '预览加载失败。',
    previewTimeout: '预览 12 秒后仍未加载，可能被网络或浏览器扩展拦截。',
    proPackClose: '）',
    proPackLead: 'MIT 前端演示免费安装 · 自托管后端包',
    proPackOpen: '（',
    proPackPlan: 'Plate Pro',
    retry: '重试',
  },
  en: {
    builder: 'Builder',
    docs: 'Docs',
    open: 'Open in new tab',
    previewFailed: 'The preview failed to load.',
    previewTimeout:
      'The preview has not loaded after 12 seconds. The network or a browser extension may be blocking it.',
    proPackClose: ')',
    proPackLead: 'MIT UI demo installs free · Self-hosted pack',
    proPackOpen: ' (',
    proPackPlan: 'Plate Pro',
    retry: 'Retry',
  },
} as const;

const VIEWPORT_WIDTHS: Record<BlockViewport, string> = {
  desktop: '100%',
  mobile: '390px',
  tablet: '640px',
};

const PREVIEW_TIMEOUT_MS = 12_000;

const HEADER_LINK_CLASS =
  'extend-touch-target inline-flex shrink-0 items-center gap-0.5 rounded-sm text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50';

export function BlockPreviewFrame({
  block,
  iframeHeight,
  locale,
  showInstallCommand,
}: {
  block: BlockFrameItem;
  iframeHeight?: number;
  locale: 'cn' | 'en';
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

    return () => window.clearTimeout(timeout);
  }, [iframeKey, nearViewport]);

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
      className="flex min-w-0 scroll-mt-40 flex-col gap-2.5 md:scroll-mt-32"
      data-frame-height={BLOCK_FRAME_HEIGHT_PX[heightTier].desktop}
      data-height-tier={heightTier}
      data-slot="block-preview-frame"
      id={block.slug}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline justify-between gap-4">
          <div className="min-w-0 leading-6 text-balance break-words">
            <h3 className="mr-2 inline text-base font-semibold tracking-tight">
              <a
                className="underline-offset-4 hover:underline"
                href={`#${block.slug}`}
              >
                {block.title}
              </a>
            </h3>
            {block.tier && (
              <LabelPill
                className="relative -top-px align-middle"
                label={block.tier}
              />
            )}
          </div>
          <div className="flex shrink-0 items-baseline gap-3">
            {block.createHref && (
              <Link
                className={HEADER_LINK_CLASS}
                href={hrefWithLocale(block.createHref, locale)}
              >
                {copy.builder}
                <ArrowUpRight className="size-3.5" />
              </Link>
            )}
            <Link
              className={HEADER_LINK_CLASS}
              href={hrefWithLocale(block.docHref, locale)}
            >
              {copy.docs}
              <ArrowUpRight className="size-3.5" />
            </Link>
          </div>
        </div>
        <p className="max-w-4xl text-sm text-pretty text-muted-foreground">
          {block.description}
        </p>
        {block.proPack && (
          <p className="text-xs text-pretty text-muted-foreground">
            {copy.proPackLead}{' '}
            <Link
              className="font-mono whitespace-nowrap text-foreground/80 underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
              href={hrefWithLocale(block.docHref, locale)}
            >
              {`@plate-pro/${block.proPack}`}
            </Link>
            <span className="whitespace-nowrap">
              {copy.proPackOpen}
              <Link
                className="underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
                href={hrefWithLocale('/pricing', locale)}
              >
                {copy.proPackPlan}
              </Link>
              {copy.proPackClose}
            </span>
          </p>
        )}
      </div>

      <BlockPreviewToolbar
        canInstall={showInstallCommand ?? !isAppPreview(block.slug)}
        locale={locale}
        slug={block.slug}
        view={view}
        viewport={viewport}
        onRefresh={refresh}
        onViewChange={(next) => {
          if (next === 'code') setCodeOpened(true);
          setView(next);
        }}
        onViewportChange={setViewport}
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
              className="size-full bg-background"
              allow="clipboard-read; clipboard-write; fullscreen; microphone"
              referrerPolicy="strict-origin-when-cross-origin"
              // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] The frame renders this site's own registry demo route, which needs scripts and its origin for hydration and local storage; the remaining sandbox capabilities stay explicit.
              sandbox="allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts"
              src={`/view/${block.slug}`}
              title={block.title}
              onError={() => setIframeFailed(true)}
              onLoad={() => setIframeLoaded(true)}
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
              <div className="absolute inset-0 flex items-center justify-center bg-background">
                <Spinner className="text-muted-foreground" />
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

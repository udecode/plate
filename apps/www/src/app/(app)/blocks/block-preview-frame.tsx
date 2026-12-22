'use client';

import {
  ArrowUpRight,
  Check,
  Clipboard,
  Fullscreen,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { getIconForLanguageExtension } from '@/components/icons';
import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  BLOCK_FRAME_HEIGHT_CLASSES,
  BLOCK_FRAME_HEIGHT_PX,
  type BlockPreviewHeightTier,
  resolveBlockPreviewHeightTier,
} from '@/lib/block-frame-height';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import { isAppPreview } from '@/previews/manifest';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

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
    code: '代码',
    copyCode: '复制代码',
    copyInstall: '复制安装命令',
    desktop: '桌面',
    docs: '文档',
    files: '文件',
    loadEmpty: '这个区块没有可显示的源码文件。',
    loadError: (status: number) => `源码请求失败（HTTP ${status}）。`,
    loadNetwork: '网络错误，无法加载源码。',
    loadTimeout: '源码加载超时。',
    mobile: '手机',
    open: '在新标签页打开',
    preview: '预览',
    previewFailed: '预览加载失败。',
    previewTimeout: '预览 12 秒后仍未加载，可能被网络或浏览器扩展拦截。',
    proPackClose: '）',
    proPackLead: 'MIT 前端演示免费安装 · 自托管后端包',
    proPackOpen: '（',
    proPackPlan: 'Plate Pro',
    refresh: '刷新预览',
    retry: '重试',
    tablet: '平板',
  },
  en: {
    builder: 'Builder',
    code: 'Code',
    copyCode: 'Copy code',
    copyInstall: 'Copy install command',
    desktop: 'Desktop',
    docs: 'Docs',
    files: 'Files',
    loadEmpty: 'This block has no source files to show.',
    loadError: (status: number) =>
      `The source request failed (HTTP ${status}).`,
    loadNetwork: 'A network error stopped the source from loading.',
    loadTimeout: 'The source took too long to load.',
    mobile: 'Mobile',
    open: 'Open in new tab',
    preview: 'Preview',
    previewFailed: 'The preview failed to load.',
    previewTimeout:
      'The preview has not loaded after 12 seconds. The network or a browser extension may be blocking it.',
    proPackClose: ')',
    proPackLead: 'MIT UI demo installs free · Self-hosted pack',
    proPackOpen: ' (',
    proPackPlan: 'Plate Pro',
    refresh: 'Refresh preview',
    retry: 'Retry',
    tablet: 'Tablet',
  },
} as const;

const VIEWPORT_WIDTHS = {
  desktop: '100%',
  mobile: '390px',
  tablet: '640px',
} as const;

type Viewport = keyof typeof VIEWPORT_WIDTHS;

const VIEWPORTS: readonly Viewport[] = ['desktop', 'tablet', 'mobile'];

type SourceFile = {
  content: string;
  highlightedContent: string;
  path: string;
  target?: string;
};

type SourceError = 'empty' | 'network' | 'timeout' | number;

type SourceState =
  | { files: SourceFile[]; status: 'ready' }
  | { reason: SourceError; status: 'error' }
  | { status: 'loading' };

const SOURCE_TIMEOUT_MS = 15_000;
const PREVIEW_TIMEOUT_MS = 12_000;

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
  const [view, setView] = React.useState<'code' | 'preview'>('preview');
  const [viewport, setViewport] = React.useState<Viewport>('desktop');
  const [iframeKey, setIframeKey] = React.useState(0);
  const [iframeLoaded, setIframeLoaded] = React.useState(false);
  const [iframeFailed, setIframeFailed] = React.useState(false);
  const [iframeTimedOut, setIframeTimedOut] = React.useState(false);
  const [nearViewport, setNearViewport] = React.useState(false);
  const [codeOpened, setCodeOpened] = React.useState(false);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const previewHref = `/blocks/${block.slug}`;
  const iframeSrc = `/view/${block.slug}`;
  const canInstall = showInstallCommand ?? !isAppPreview(block.slug);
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
      className="flex min-w-0 scroll-mt-40 flex-col gap-2 sm:gap-3 md:scroll-mt-32"
      data-frame-height={BLOCK_FRAME_HEIGHT_PX[heightTier].desktop}
      data-height-tier={heightTier}
      data-slot="block-preview-frame"
      id={block.slug}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 text-base font-semibold tracking-tight text-balance break-words">
              <a
                className="underline-offset-4 hover:underline"
                href={`#${block.slug}`}
              >
                {block.title}
              </a>
            </h3>
            {block.tier && <LabelPill label={block.tier} />}
          </div>
          <div className="flex shrink-0 items-center gap-3 pt-0.5">
            {block.createHref && (
              <Link
                className="inline-flex shrink-0 items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                href={hrefWithLocale(block.createHref, locale)}
              >
                {copy.builder}
                <ArrowUpRight className="size-3.5" />
              </Link>
            )}
            <Link
              className="inline-flex shrink-0 items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
              href={hrefWithLocale(block.docHref, locale)}
            >
              {copy.docs}
              <ArrowUpRight className="size-3.5" />
            </Link>
          </div>
        </div>
        <p className="max-w-3xl text-sm text-pretty text-muted-foreground">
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

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Tabs
          value={view}
          onValueChange={(value) => {
            const next = value === 'code' ? 'code' : 'preview';

            if (next === 'code') setCodeOpened(true);
            setView(next);
          }}
        >
          <TabsList className="grid h-8! grid-cols-2 items-center rounded-lg p-1 *:data-[slot=tabs-trigger]:h-6 *:data-[slot=tabs-trigger]:rounded-sm *:data-[slot=tabs-trigger]:px-2.5 *:data-[slot=tabs-trigger]:text-xs *:data-[slot=tabs-trigger]:text-foreground/75 *:data-[slot=tabs-trigger]:hover:text-foreground *:data-[slot=tabs-trigger]:data-[state=active]:text-foreground pointer-coarse:h-11! *:data-[slot=tabs-trigger]:pointer-coarse:h-9">
            <TabsTrigger value="preview">{copy.preview}</TabsTrigger>
            <TabsTrigger value="code">{copy.code}</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          <div className="flex h-8 shrink-0 items-center gap-1 rounded-md border p-[3px]">
            {view === 'preview' && (
              <>
                <ToggleGroup
                  className="hidden gap-1 *:data-[slot=toggle-group-item]:size-6! *:data-[slot=toggle-group-item]:rounded-sm! lg:flex"
                  type="single"
                  value={viewport}
                  onValueChange={(value) => {
                    const next = VIEWPORTS.find((item) => item === value);

                    if (!next) return;

                    setView('preview');
                    setViewport(next);
                  }}
                >
                  <ToggleGroupItem
                    aria-label={copy.desktop}
                    className="extend-touch-target"
                    title={copy.desktop}
                    value="desktop"
                  >
                    <Monitor />
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    aria-label={copy.tablet}
                    className="extend-touch-target"
                    title={copy.tablet}
                    value="tablet"
                  >
                    <Tablet />
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    aria-label={copy.mobile}
                    className="extend-touch-target"
                    title={copy.mobile}
                    value="mobile"
                  >
                    <Smartphone />
                  </ToggleGroupItem>
                </ToggleGroup>
                <Separator
                  className="hidden h-4! lg:block"
                  orientation="vertical"
                />
              </>
            )}
            <Button
              asChild
              className="extend-touch-target size-6 rounded-sm p-0"
              size="icon"
              title={copy.open}
              variant="ghost"
            >
              <Link
                href={{ pathname: previewHref }}
                prefetch={false}
                target="_blank"
              >
                <Fullscreen />
                <span className="sr-only">{copy.open}</span>
              </Link>
            </Button>
            {view === 'preview' && (
              <Button
                className="extend-touch-target size-6 rounded-sm p-0"
                size="icon"
                title={copy.refresh}
                type="button"
                variant="ghost"
                onClick={refresh}
              >
                <RotateCw />
                <span className="sr-only">{copy.refresh}</span>
              </Button>
            )}
          </div>

          {canInstall && (
            <Button
              className="extend-touch-target h-8 min-w-0 shrink gap-1.5 px-2 shadow-none has-[>svg]:px-2"
              size="sm"
              title={getRegistryInstallCommand(block.slug)}
              type="button"
              variant="outline"
              onClick={() =>
                copyToClipboard(getRegistryClipboardInstallCommand(block.slug))
              }
            >
              {isCopied ? <Check /> : <Terminal />}
              <span className="hidden min-w-0 truncate font-mono text-xs md:inline">
                {getRegistryInstallCommand(block.slug)}
              </span>
              <span className="sr-only md:hidden">{copy.copyInstall}</span>
            </Button>
          )}
        </div>
      </div>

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
            'relative mx-auto h-full overflow-hidden bg-background',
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
              src={iframeSrc}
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
            copy={copy}
            slug={block.slug}
          />
        </div>
      )}
    </section>
  );
}

function getSourceErrorMessage(
  copy: (typeof COPY)[keyof typeof COPY],
  reason: SourceError
) {
  if (typeof reason === 'number') return copy.loadError(reason);
  if (reason === 'empty') return copy.loadEmpty;
  if (reason === 'timeout') return copy.loadTimeout;

  return copy.loadNetwork;
}

function BlockSourceView({
  className,
  copy,
  slug,
}: {
  className: string;
  copy: (typeof COPY)[keyof typeof COPY];
  slug: string;
}) {
  const [source, setSource] = React.useState<SourceState>({
    status: 'loading',
  });
  const [attempt, setAttempt] = React.useState(0);
  const [activePath, setActivePath] = React.useState<string | null>(null);
  const [hasMoreFilesBelow, setHasMoreFilesBelow] = React.useState(false);
  const [failedHighlightPaths, setFailedHighlightPaths] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const fileListRef = React.useRef<HTMLElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  React.useEffect(() => {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SOURCE_TIMEOUT_MS);

    const load = async () => {
      try {
        const response = await fetch(
          `/api/registry-source/${encodeURIComponent(slug)}?lazy=1`,
          { signal: controller.signal }
        );

        if (!response.ok) {
          setSource({ reason: response.status, status: 'error' });

          return;
        }

        const data: { files?: SourceFile[] | null } = await response.json();

        setFailedHighlightPaths(new Set());
        setSource(
          data.files?.length
            ? { files: data.files, status: 'ready' }
            : { reason: 'empty', status: 'error' }
        );
      } catch {
        if (timedOut) setSource({ reason: 'timeout', status: 'error' });
        else if (!controller.signal.aborted) {
          setSource({ reason: 'network', status: 'error' });
        }
      } finally {
        window.clearTimeout(timeout);
      }
    };

    void load();

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt, slug]);

  const activeFile =
    source.status === 'ready'
      ? (source.files.find((item) => item.path === activePath) ??
        source.files[0])
      : null;
  const pendingHighlightPath =
    activeFile &&
    !activeFile.highlightedContent &&
    activeFile.content.length > 0 &&
    !failedHighlightPaths.has(activeFile.path)
      ? activeFile.path
      : null;

  React.useEffect(() => {
    if (!pendingHighlightPath) return undefined;

    const controller = new AbortController();

    const loadFileHighlight = async () => {
      try {
        const response = await fetch(
          `/api/registry-source/${encodeURIComponent(slug)}?file=${encodeURIComponent(pendingHighlightPath)}`,
          { signal: controller.signal }
        );

        if (!response.ok) {
          setFailedHighlightPaths((prev) =>
            new Set(prev).add(pendingHighlightPath)
          );

          return;
        }

        const data: { file?: SourceFile | null } = await response.json();
        const highlighted = data.file?.highlightedContent;

        if (!highlighted) {
          setFailedHighlightPaths((prev) =>
            new Set(prev).add(pendingHighlightPath)
          );

          return;
        }

        setSource((prev) => {
          if (prev.status !== 'ready') return prev;

          return {
            files: prev.files.map((item) =>
              item.path === pendingHighlightPath
                ? { ...item, highlightedContent: highlighted }
                : item
            ),
            status: 'ready',
          };
        });
      } catch {
        if (!controller.signal.aborted) {
          setFailedHighlightPaths((prev) =>
            new Set(prev).add(pendingHighlightPath)
          );
        }
      }
    };

    void loadFileHighlight();

    return () => controller.abort();
  }, [pendingHighlightPath, slug]);

  const fileCount = source.status === 'ready' ? source.files.length : 0;

  React.useEffect(() => {
    const list = fileListRef.current;
    if (!list) {
      setHasMoreFilesBelow(false);
      return undefined;
    }

    const update = () => {
      setHasMoreFilesBelow(
        list.scrollTop + list.clientHeight < list.scrollHeight - 1
      );
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    list.addEventListener('scroll', update, { passive: true });

    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', update);
    };
  }, [fileCount]);

  const frameClassName = cn(
    'flex overflow-hidden rounded-xl border bg-code text-code-foreground',
    className
  );

  if (source.status !== 'ready') {
    return (
      <div
        className={cn(frameClassName, 'items-center justify-center')}
        data-state={source.status}
      >
        {source.status === 'error' ? (
          <div
            className="flex max-w-sm flex-col items-center gap-3 px-6 text-center"
            role="alert"
          >
            <p className="text-sm text-pretty text-muted-foreground">
              {getSourceErrorMessage(copy, source.reason)}
            </p>
            <Button
              className="h-8 gap-1.5 shadow-none pointer-coarse:h-10"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                setSource({ status: 'loading' });
                setAttempt((value) => value + 1);
              }}
            >
              <RotateCw />
              {copy.retry}
            </Button>
          </div>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const file = activeFile ?? source.files[0];
  const fileName = file.target ?? file.path;
  const language = file.path.split('.').pop() ?? 'tsx';

  return (
    <div className={cn(frameClassName, 'flex-col sm:flex-row')}>
      {source.files.length > 1 && (
        <div className="flex shrink-0 flex-col border-b sm:min-h-0 sm:w-72 sm:border-r sm:border-b-0">
          <div className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] font-medium text-muted-foreground sm:hidden">
            <span>{copy.files}</span>
            <span className="tabular-nums">{source.files.length}</span>
          </div>
          <div className="relative sm:flex sm:min-h-0 sm:flex-1 sm:flex-col">
            <nav
              ref={fileListRef}
              aria-label={copy.files}
              className="flex max-h-28 flex-col overflow-y-auto py-1 sm:max-h-none sm:min-h-0 sm:flex-1 sm:py-2"
            >
              {source.files.map((item) => {
                const name = item.target ?? item.path;
                const active = item.path === file.path;

                return (
                  <button
                    key={item.path}
                    aria-current={active ? 'true' : undefined}
                    className={cn(
                      'flex min-w-0 shrink-0 px-3 py-1 text-left font-mono text-xs transition-colors pointer-coarse:py-3',
                      active
                        ? 'bg-muted-foreground/15 text-code-foreground'
                        : 'text-code-foreground/85 hover:text-code-foreground'
                    )}
                    title={name}
                    type="button"
                    onClick={() => setActivePath(item.path)}
                  >
                    <MiddleTruncate title="">
                      {name.split('/').pop() ?? name}
                    </MiddleTruncate>
                  </button>
                );
              })}
            </nav>
            {hasMoreFilesBelow && (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-linear-to-t from-code to-transparent sm:hidden"
              />
            )}
          </div>
        </div>
      )}
      <figure
        className="mx-0! mt-0 flex min-h-0 min-w-0 flex-1 flex-col border-none"
        data-rehype-pretty-code-figure=""
      >
        <figcaption
          className="flex h-11 shrink-0 items-center gap-2 border-b px-4 text-code-foreground [&_svg]:size-4 [&_svg]:text-code-foreground [&_svg]:opacity-70"
          data-language={language}
        >
          {getIconForLanguageExtension(language)}
          <MiddleTruncate className="flex-1 font-mono text-xs">
            {fileName}
          </MiddleTruncate>
          <Button
            className="extend-touch-target size-7 text-code-foreground shadow-none hover:bg-muted-foreground/15 hover:text-code-foreground"
            size="icon"
            title={copy.copyCode}
            type="button"
            variant="ghost"
            onClick={() => copyToClipboard(file.content)}
          >
            {isCopied ? <Check /> : <Clipboard />}
            <span className="sr-only">{copy.copyCode}</span>
          </Button>
        </figcaption>
        {file.highlightedContent ? (
          <div
            key={file.path}
            className="no-scrollbar min-h-0 flex-1 overflow-auto"
            // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] The registry highlighter owns and escapes this generated HTML before it reaches the viewer.
            dangerouslySetInnerHTML={{ __html: file.highlightedContent }}
          />
        ) : (
          <div
            key={file.path}
            className="no-scrollbar min-h-0 flex-1 overflow-auto"
          >
            <pre className="no-scrollbar min-w-0 overflow-x-auto px-4 py-3.5 font-mono text-xs leading-relaxed outline-none">
              <code>{file.content}</code>
            </pre>
          </div>
        )}
      </figure>
    </div>
  );
}

'use client';

import {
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
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { Block } from './blocks-catalog';

const COPY = {
  cn: {
    code: '代码',
    copyCode: '复制代码',
    copyInstall: '复制安装命令',
    desktop: '桌面',
    docs: '文档',
    files: '文件',
    loadError: '无法加载源码。',
    mobile: '手机',
    open: '在新标签页打开',
    preview: '预览',
    refresh: '刷新预览',
    tablet: '平板',
  },
  en: {
    code: 'Code',
    copyCode: 'Copy code',
    copyInstall: 'Copy install command',
    desktop: 'Desktop',
    docs: 'Docs',
    files: 'Files',
    loadError: 'Could not load the source.',
    mobile: 'Mobile',
    open: 'Open in new tab',
    preview: 'Preview',
    refresh: 'Refresh preview',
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

type SourceState =
  | { files: SourceFile[]; status: 'ready' }
  | { status: 'error' | 'loading' };

const canvasHeight = 'h-[520px] md:h-[620px]';

export function BlockPreviewFrame({
  block,
  locale,
}: {
  block: Block;
  locale: 'cn' | 'en';
}) {
  const copy = COPY[locale];
  const [view, setView] = React.useState<'code' | 'preview'>('preview');
  const [viewport, setViewport] = React.useState<Viewport>('desktop');
  const [iframeKey, setIframeKey] = React.useState(0);
  const [iframeLoaded, setIframeLoaded] = React.useState(false);
  const [nearViewport, setNearViewport] = React.useState(false);
  const [codeOpened, setCodeOpened] = React.useState(false);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const previewHref = `/blocks/${block.slug}`;

  // Mount the iframe once it nears the viewport and keep it mounted, so tab
  // switches only pay for the frames a reader scrolls to.
  React.useEffect(() => {
    const node = canvasRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' }
    );

    if (node) observer.observe(node);

    return () => observer.disconnect();
  }, []);

  const refresh = () => {
    setView('preview');
    setIframeLoaded(false);
    setIframeKey((key) => key + 1);
  };

  return (
    <section
      aria-label={block.title}
      className="flex min-w-0 scroll-mt-32 flex-col gap-3"
      data-slot="block-preview-frame"
      id={block.slug}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Tabs
          className="order-2 sm:order-none"
          value={view}
          onValueChange={(value) => {
            const next = value === 'code' ? 'code' : 'preview';

            if (next === 'code') setCodeOpened(true);
            setView(next);
          }}
        >
          <TabsList className="grid h-8! grid-cols-2 items-center rounded-lg p-1 *:data-[slot=tabs-trigger]:h-6 *:data-[slot=tabs-trigger]:rounded-sm *:data-[slot=tabs-trigger]:px-2.5 *:data-[slot=tabs-trigger]:text-xs">
            <TabsTrigger value="preview">{copy.preview}</TabsTrigger>
            <TabsTrigger value="code">{copy.code}</TabsTrigger>
          </TabsList>
        </Tabs>

        <Separator
          className="mx-1 hidden h-4! sm:block"
          orientation="vertical"
        />

        <div className="order-1 flex min-w-0 basis-full items-center gap-2 sm:order-none sm:flex-1 sm:basis-0">
          <h3 className="min-w-0 shrink-0 truncate text-sm font-medium">
            <a
              className="underline-offset-2 hover:underline"
              href={`#${block.slug}`}
            >
              {block.title}
            </a>
          </h3>
          <LabelPill label={block.tier} />
          <p className="hidden min-w-0 truncate text-sm text-muted-foreground xl:block">
            {block.description}
          </p>
        </div>

        <div className="order-3 ml-auto flex shrink-0 items-center gap-2 sm:order-none">
          <div className="flex h-8 items-center gap-1 rounded-md border p-[3px]">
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
                title={copy.desktop}
                value="desktop"
              >
                <Monitor />
              </ToggleGroupItem>
              <ToggleGroupItem
                aria-label={copy.tablet}
                title={copy.tablet}
                value="tablet"
              >
                <Tablet />
              </ToggleGroupItem>
              <ToggleGroupItem
                aria-label={copy.mobile}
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
            <Button
              asChild
              className="size-6 rounded-sm p-0"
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
            <Button
              className="size-6 rounded-sm p-0"
              size="icon"
              title={copy.refresh}
              type="button"
              variant="ghost"
              onClick={refresh}
            >
              <RotateCw />
              <span className="sr-only">{copy.refresh}</span>
            </Button>
          </div>

          <Separator
            className="mx-1 hidden h-4! lg:block"
            orientation="vertical"
          />

          <Button
            className="h-8 w-fit gap-1.5 px-2 shadow-none"
            size="sm"
            title={getRegistryInstallCommand(block.slug)}
            type="button"
            variant="outline"
            onClick={() =>
              copyToClipboard(getRegistryClipboardInstallCommand(block.slug))
            }
          >
            {isCopied ? <Check /> : <Terminal />}
            <span className="hidden font-mono text-xs xl:inline">
              {getRegistryInstallCommand(block.slug)}
            </span>
            <span className="sr-only xl:hidden">{copy.copyInstall}</span>
          </Button>

          <Link
            className="px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            href={hrefWithLocale(block.docHref, locale)}
          >
            {copy.docs}
          </Link>
        </div>
      </div>

      <div
        ref={canvasRef}
        className={cn('relative', canvasHeight, view === 'code' && 'hidden')}
      >
        <div
          aria-hidden
          className="absolute inset-0 rounded-xl [background-image:radial-gradient(#d4d4d4_1px,transparent_1px)] [background-size:20px_20px] dark:[background-image:radial-gradient(#404040_1px,transparent_1px)]"
        />
        <div
          className="relative mx-auto h-full overflow-hidden rounded-xl border bg-background transition-[max-width] duration-300 ease-out"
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
              src={previewHref}
              title={block.title}
              onLoad={() => setIframeLoaded(true)}
            />
          )}
          {!iframeLoaded && (
            <div className="absolute inset-0 flex items-center justify-center bg-background">
              <Spinner className="text-muted-foreground" />
            </div>
          )}
        </div>
      </div>

      {codeOpened && (
        <div className={cn(view !== 'code' && 'hidden')}>
          <BlockSourceView copy={copy} slug={block.slug} />
        </div>
      )}
    </section>
  );
}

function BlockSourceView({
  copy,
  slug,
}: {
  copy: (typeof COPY)[keyof typeof COPY];
  slug: string;
}) {
  const [source, setSource] = React.useState<SourceState>({
    status: 'loading',
  });
  const [activePath, setActivePath] = React.useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  React.useEffect(() => {
    let cancelled = false;

    fetch(`/api/registry-source/${encodeURIComponent(slug)}`)
      .then(async (response) => {
        const data: { files?: SourceFile[] | null } = await response.json();

        if (cancelled) return;
        if (!response.ok || !data.files?.length) {
          setSource({ status: 'error' });

          return;
        }

        setSource({ files: data.files, status: 'ready' });
      })
      .catch(() => {
        if (!cancelled) setSource({ status: 'error' });
      });

    return () => {
      cancelled = true;
    };
  }, [slug]);

  const frameClassName = cn(
    'flex overflow-hidden rounded-xl border bg-code text-code-foreground',
    canvasHeight
  );

  if (source.status !== 'ready') {
    return (
      <div className={cn(frameClassName, 'items-center justify-center')}>
        {source.status === 'error' ? (
          <p className="text-sm text-muted-foreground">{copy.loadError}</p>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const file =
    source.files.find((item) => item.path === activePath) ?? source.files[0];
  const fileName = file.target ?? file.path;
  const language = file.path.split('.').pop() ?? 'tsx';

  return (
    <div className={cn(frameClassName, 'flex-col sm:flex-row')}>
      {source.files.length > 1 && (
        <nav
          aria-label={copy.files}
          className="flex max-h-28 shrink-0 flex-col overflow-y-auto border-b py-2 sm:max-h-none sm:w-60 sm:border-r sm:border-b-0"
        >
          {source.files.map((item) => {
            const name = item.target ?? item.path;
            const active = item.path === file.path;

            return (
              <button
                key={item.path}
                aria-current={active ? 'true' : undefined}
                className={cn(
                  'truncate px-4 py-1 text-left font-mono text-xs transition-colors',
                  active
                    ? 'bg-muted-foreground/15 text-code-foreground'
                    : 'text-code-foreground/60 hover:text-code-foreground'
                )}
                title={name}
                type="button"
                onClick={() => setActivePath(item.path)}
              >
                {name.split('/').pop()}
              </button>
            );
          })}
        </nav>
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
          <span className="min-w-0 flex-1 truncate font-mono text-xs">
            {fileName}
          </span>
          <Button
            className="size-7 text-code-foreground shadow-none hover:bg-muted-foreground/15 hover:text-code-foreground"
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
        <div
          key={file.path}
          className="no-scrollbar min-h-0 flex-1 overflow-auto"
          // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] The registry highlighter owns and escapes this generated HTML before it reaches the viewer.
          dangerouslySetInnerHTML={{ __html: file.highlightedContent }}
        />
      </figure>
    </div>
  );
}

'use client';

import {
  ArrowUpRight,
  Check,
  Code2,
  Eye,
  PlayIcon,
  Terminal,
  XIcon,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import * as React from 'react';

import { HomeAppMark } from '@/app/(app)/_components/home-apps';
import { LabelPill } from '@/components/label-pill';
import { TemplateEmbedModal } from '@/components/template-embed-modal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { TEMPLATE_DEMOS, type TemplateAppId } from '@/lib/template-demos';
import { hrefWithLocale } from '@/lib/withLocale';
import { isAppPreview } from '@/previews/manifest';

import { BlockSourceView } from './block-source-view';
import type { Block } from './blocks-catalog';
import { BLOCKS_GALLERY_COPY, type BlocksLocale } from './blocks-gallery-copy';

type QuickViewState = {
  block: Block;
  initialTab: 'code' | 'preview';
};

export function BlockCardGrid({
  blocks,
  locale,
  matchedKeywords,
}: {
  blocks: readonly Block[];
  locale: BlocksLocale;
  matchedKeywords?: Readonly<Record<string, readonly string[]>>;
}) {
  const [quickView, setQuickView] = React.useState<QuickViewState | null>(null);

  return (
    <>
      <div
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        data-slot="block-card-grid"
      >
        {blocks.map((block, index) => (
          <BlockCard
            key={block.slug}
            block={block}
            eager={index < 6}
            locale={locale}
            matchedKeywords={matchedKeywords?.[block.slug]}
            onOpenQuickView={(initialTab) =>
              setQuickView({ block, initialTab })
            }
          />
        ))}
      </div>

      {quickView && (
        <BlockQuickViewModal
          block={quickView.block}
          initialTab={quickView.initialTab}
          locale={locale}
          open
          onOpenChange={(open) => {
            if (!open) setQuickView(null);
          }}
        />
      )}
    </>
  );
}

function BlockCard({
  block,
  eager,
  locale,
  matchedKeywords,
  onOpenQuickView,
}: {
  block: Block;
  eager: boolean;
  locale: BlocksLocale;
  matchedKeywords?: readonly string[];
  onOpenQuickView: (tab: 'code' | 'preview') => void;
}) {
  const copy = BLOCKS_GALLERY_COPY[locale];
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const canInstall = block.tier === 'MIT' && !isAppPreview(block.slug);
  const installCommand = canInstall
    ? getRegistryInstallCommand(block.slug)
    : null;
  const demoHref = { pathname: `/blocks/${block.slug}` };

  return (
    <article
      className="group flex min-w-0 scroll-mt-44 flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-card-foreground transition-[border-color,box-shadow] duration-150 hover:border-foreground/20 hover:shadow-xs md:scroll-mt-32"
      data-slot="block-card"
      id={block.slug}
    >
      <Link
        className="relative block aspect-[16/10] w-full overflow-hidden border-b border-border/70 bg-muted/30 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
        href={demoHref}
        prefetch={false}
      >
        <Image
          alt={`${block.title} preview`}
          className="size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
          height={750}
          loading={eager ? 'eager' : 'lazy'}
          sizes="(min-width: 1024px) 400px, (min-width: 640px) 50vw, 100vw"
          src={`/images/demos/${block.slug}.png`}
          width={1200}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-md border bg-background/95 px-2 py-0.5 text-xs font-medium text-foreground opacity-0 shadow-xs transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
        >
          {copy.openDemo}
          <ArrowUpRight className="size-3" />
        </span>
      </Link>

      <div className="flex flex-1 flex-col gap-1.5 p-3.5 sm:p-4">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="min-w-0 truncate text-sm font-semibold tracking-tight">
            <Link
              className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
              href={demoHref}
              prefetch={false}
            >
              {block.title}
            </Link>
          </h3>
          <LabelPill label={block.tier} />
        </div>

        <p className="line-clamp-2 text-xs leading-relaxed text-pretty text-muted-foreground">
          {block.description}
        </p>

        {matchedKeywords && matchedKeywords.length > 0 && (
          <p className="text-xs text-muted-foreground">
            <span className="rounded-xs bg-muted px-1.5 py-0.5 text-foreground/80">
              {locale === 'cn'
                ? `包含：${matchedKeywords.join('、')}`
                : `Includes: ${matchedKeywords.join(', ')}`}
            </span>
          </p>
        )}

        {block.proPack && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Link
              className="font-medium text-foreground/80 underline-offset-4 hover:underline"
              href={hrefWithLocale(
                '/pricing?from=blocks#pro-deliverables',
                locale
              )}
            >
              Plate Pro
            </Link>
            <span className="font-mono text-xs text-muted-foreground">
              {`@plate-pro/${block.proPack}`}
            </span>
          </div>
        )}

        <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5">
          <Button
            asChild
            className="extend-touch-target h-7 gap-1 rounded-md px-2.5 text-xs shadow-none pointer-coarse:h-10"
            size="sm"
          >
            <Link href={demoHref} prefetch={false}>
              {copy.openDemo}
              <ArrowUpRight className="size-3.5" />
            </Link>
          </Button>

          <Button
            className="extend-touch-target h-7 gap-1 rounded-md px-2 text-xs shadow-none pointer-coarse:h-10"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => onOpenQuickView('preview')}
          >
            <Eye className="size-3 text-muted-foreground" />
            {copy.quickPreview}
          </Button>

          {canInstall && installCommand ? (
            <Button
              aria-label={isCopied ? copy.copied : copy.copyInstall}
              className="extend-touch-target h-7 gap-1 rounded-md px-2 text-xs shadow-none pointer-coarse:size-10"
              size="sm"
              title={installCommand}
              type="button"
              variant="outline"
              onClick={() =>
                copyToClipboard(getRegistryClipboardInstallCommand(block.slug))
              }
            >
              {isCopied ? (
                <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Terminal className="size-3 text-muted-foreground" />
              )}
              <span className="sr-only">
                {isCopied ? copy.copied : copy.copyInstall}
              </span>
            </Button>
          ) : (
            <Button
              aria-label={copy.viewSource}
              className="extend-touch-target h-7 gap-1 rounded-md px-2 text-xs shadow-none pointer-coarse:size-10"
              size="sm"
              title={copy.viewSource}
              type="button"
              variant="outline"
              onClick={() => onOpenQuickView('code')}
            >
              <Code2 className="size-3 text-muted-foreground" />
              <span className="sr-only">{copy.viewSource}</span>
            </Button>
          )}

          <Link
            className="extend-touch-target ml-auto inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-10"
            href={hrefWithLocale(block.docHref, locale)}
          >
            {copy.docs}
            <ArrowUpRight className="size-3" />
          </Link>
        </div>
      </div>
    </article>
  );
}

function BlockQuickViewModal({
  block,
  initialTab,
  locale,
  onOpenChange,
  open,
}: {
  block: Block;
  initialTab: 'code' | 'preview';
  locale: BlocksLocale;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const copy = BLOCKS_GALLERY_COPY[locale];
  const [tab, setTab] = React.useState<'code' | 'preview'>(initialTab);
  const [iframeLoaded, setIframeLoaded] = React.useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const canInstall = block.tier === 'MIT' && !isAppPreview(block.slug);
  const installCommand = canInstall
    ? getRegistryInstallCommand(block.slug)
    : null;
  const codeTabLabel = canInstall ? copy.code : copy.source;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="flex h-[88dvh] w-[94vw] max-w-[1440px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1440px]"
        data-slot="block-quick-view-modal"
        showCloseButton={false}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b bg-muted/40 px-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="truncate text-sm font-semibold">
              {block.title}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {block.description}
            </DialogDescription>
            <LabelPill className="max-sm:hidden" label={block.tier} />
            <Tabs
              className="shrink-0 sm:ml-1"
              value={tab}
              onValueChange={(value) =>
                setTab(value === 'code' ? 'code' : 'preview')
              }
            >
              <TabsList className="grid h-7! grid-cols-2 p-0.5 pointer-coarse:h-10!">
                <TabsTrigger
                  className="h-6 rounded-sm px-2 text-xs pointer-coarse:h-9"
                  value="preview"
                >
                  {copy.quickPreview}
                </TabsTrigger>
                <TabsTrigger
                  className="h-6 rounded-sm px-2 text-xs pointer-coarse:h-9"
                  value="code"
                >
                  {codeTabLabel}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {canInstall && installCommand && (
              <Button
                className="hidden h-7 gap-1.5 rounded-md font-mono text-xs shadow-none lg:inline-flex"
                size="sm"
                title={installCommand}
                type="button"
                variant="outline"
                onClick={() =>
                  copyToClipboard(
                    getRegistryClipboardInstallCommand(block.slug)
                  )
                }
              >
                {isCopied ? (
                  <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Terminal className="size-3.5 text-muted-foreground" />
                )}
                <span>{isCopied ? copy.copied : installCommand}</span>
              </Button>
            )}
            <Button
              asChild
              className="extend-touch-target h-7 gap-1 rounded-md px-2.5 text-xs shadow-none pointer-coarse:h-10"
              size="sm"
              variant="outline"
            >
              <Link
                href={{ pathname: `/blocks/${block.slug}` }}
                prefetch={false}
              >
                <span className="max-sm:sr-only">{copy.openDemo}</span>
                <ArrowUpRight className="size-3.5" />
              </Link>
            </Button>
            <DialogClose asChild>
              <Button
                aria-label="Close preview"
                className="extend-touch-target size-7 pointer-coarse:size-10"
                size="icon"
                type="button"
                variant="ghost"
              >
                <XIcon className="size-4" />
              </Button>
            </DialogClose>
          </div>
        </div>

        <div className="relative min-h-0 flex-1 bg-background">
          {tab === 'preview' ? (
            <>
              {!iframeLoaded && (
                <div className="absolute inset-0 flex items-center justify-center bg-background">
                  <Spinner className="size-5 text-muted-foreground" />
                </div>
              )}
              <iframe
                allow="clipboard-read; clipboard-write; fullscreen; microphone"
                className="size-full bg-background"
                referrerPolicy="strict-origin-when-cross-origin"
                // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] Same-origin registry demo preview route requires scripts and same-origin storage for interactive editing.
                sandbox="allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts"
                src={`/view/${block.slug}`}
                title={block.title}
                onLoad={() => setIframeLoaded(true)}
              />
            </>
          ) : (
            <div className="h-full p-3">
              <BlockSourceView
                className="h-full"
                locale={locale}
                slug={block.slug}
              />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const TEMPLATE_STRIP_ITEMS: ReadonlyArray<{
  id: TemplateAppId;
  summary: Record<BlocksLocale, string>;
}> = [
  {
    id: 'space',
    summary: {
      cn: '协作 AI 工作区：嵌套页面、数据库与实时同步',
      en: 'Collaborative AI workspace with nested pages, databases & sync',
    },
  },
  {
    id: 'paper',
    summary: {
      cn: '分页文档工作室：标尺、修订、DOCX 与 PDF 导出',
      en: 'Paginated doc studio with ruler, redlines, DOCX & PDF export',
    },
  },
  {
    id: 'agent',
    summary: {
      cn: 'AI 智能体工作区：PromptEditor、Live Blocks 与 MCP Apps',
      en: 'AI agent workspace with PromptEditor, Live Blocks & MCP Apps',
    },
  },
];

export function CompactTemplatesStrip({
  locale,
  onSelectTemplatesTab,
}: {
  locale: BlocksLocale;
  onSelectTemplatesTab: () => void;
}) {
  const copy = BLOCKS_GALLERY_COPY[locale];
  const [activeApp, setActiveApp] = React.useState<TemplateAppId | null>(null);

  const launchLive = (app: TemplateAppId) => {
    if (typeof window !== 'undefined' && window.innerWidth < 540) {
      window.open(
        TEMPLATE_DEMOS[app].demoHref,
        '_blank',
        'noopener,noreferrer'
      );
      return;
    }
    setActiveApp(app);
  };

  return (
    <>
      <section
        aria-label={copy.templatesStripTitle}
        className="mt-4 flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/20 p-4 md:mt-6"
        data-slot="compact-templates-strip"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight">
              {copy.templatesStripTitle}
            </h2>
            <LabelPill label="Pro" />
          </div>
          <div className="flex items-center gap-3 text-xs">
            <button
              className="extend-touch-target rounded-sm font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              type="button"
              onClick={onSelectTemplatesTab}
            >
              {copy.allTemplates}
            </button>
            <Link
              className="extend-touch-target inline-flex items-center gap-0.5 rounded-sm font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              href={hrefWithLocale(
                '/pricing?from=blocks#pro-deliverables',
                locale
              )}
            >
              {copy.templatePricing}
              <ArrowUpRight className="size-3" />
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {TEMPLATE_STRIP_ITEMS.map(({ id, summary }) => {
            const meta = TEMPLATE_DEMOS[id];

            return (
              <div
                key={id}
                className="flex min-w-0 items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <HomeAppMark className="size-6 shrink-0" id={id} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">
                        {meta.name}
                      </span>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {summary[locale]}
                    </p>
                  </div>
                </div>
                <Button
                  className="extend-touch-target h-7 shrink-0 gap-1 rounded-md px-2 text-xs shadow-none pointer-coarse:h-10"
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => launchLive(id)}
                >
                  <PlayIcon className="size-2.5 fill-current" />
                  {copy.tryLive}
                </Button>
              </div>
            );
          })}
        </div>
      </section>

      {activeApp && (
        <TemplateEmbedModal
          app={activeApp}
          open
          onOpenChange={(open) => {
            if (!open) setActiveApp(null);
          }}
        />
      )}
    </>
  );
}

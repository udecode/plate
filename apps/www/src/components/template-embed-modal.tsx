'use client';

import { ArrowUpRightIcon, PlayIcon, RotateCwIcon, XIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import {
  getTemplateSpotlight,
  TEMPLATE_DEMOS,
  type TemplateAppId,
  type TemplateSpotlightId,
  withEmbedTheme,
} from '@/lib/template-demos';
import { cn } from '@/lib/utils';

export function TemplateEmbedFrame({
  className,
  demoHref,
  embedOrigin,
  embedUrl,
  title,
}: {
  demoHref: string;
  embedOrigin: string;
  embedUrl: string;
  title: string;
  className?: string;
}) {
  const [attempt, setAttempt] = React.useState(0);

  return (
    <TemplateEmbedAttempt
      // Remounting per URL and retry resets the iframe plus its load, timeout, and error state.
      key={`${embedUrl}#${attempt}`}
      className={className}
      demoHref={demoHref}
      embedOrigin={embedOrigin}
      embedUrl={embedUrl}
      onRetry={() => setAttempt((value) => value + 1)}
      title={title}
    />
  );
}

function TemplateEmbedAttempt({
  className,
  demoHref,
  embedOrigin,
  embedUrl,
  onRetry,
  title,
}: {
  demoHref: string;
  embedOrigin: string;
  embedUrl: string;
  onRetry: () => void;
  title: string;
  className?: string;
}) {
  const { resolvedTheme } = useTheme();
  const activeTheme: 'dark' | 'light' =
    resolvedTheme === 'dark' ? 'dark' : 'light';
  const [initialTheme] = React.useState<'dark' | 'light'>(() => activeTheme);
  const [loaded, setLoaded] = React.useState(false);
  const [timedOut, setTimedOut] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);

  React.useEffect(() => {
    const timeout = window.setTimeout(() => setTimedOut(true), 8000);

    return () => window.clearTimeout(timeout);
  }, []);

  React.useEffect(() => {
    if (!loaded) return;

    iframeRef.current?.contentWindow?.postMessage(
      { theme: activeTheme, type: 'plate-embed-theme' },
      embedOrigin
    );
  }, [activeTheme, embedOrigin, loaded]);

  const showFallback = failed || (timedOut && !loaded);

  return (
    <div className={cn('relative size-full bg-background', className)}>
      {!loaded && !showFallback && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute inset-0 flex items-center justify-center bg-muted/30 text-sm text-muted-foreground"
        >
          Loading live {title}...
        </div>
      )}
      {showFallback && (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center bg-background p-6"
          data-slot="template-embed-fallback"
          role="alert"
        >
          <div className="flex max-w-sm flex-col items-center gap-3 text-center">
            <p className="text-sm font-medium text-foreground">
              {failed
                ? `The live ${title} preview could not load.`
                : `The live ${title} preview has not loaded after 8 seconds.`}
            </p>
            <p className="text-sm text-pretty text-muted-foreground">
              Your browser, an extension, or the network may block embedded
              pages. Retry here, or open the demo in a new tab.
            </p>
            <div className="mt-1 flex flex-wrap justify-center gap-2">
              <Button
                className="pointer-coarse:h-10 pointer-coarse:px-4"
                onClick={onRetry}
                size="sm"
                type="button"
                variant="outline"
              >
                <RotateCwIcon className="size-3.5" />
                Retry
              </Button>
              <Button
                asChild
                className="pointer-coarse:h-10 pointer-coarse:px-4"
                size="sm"
              >
                <a href={demoHref} rel="noreferrer" target="_blank">
                  Open in new tab
                  <ArrowUpRightIcon className="size-3.5" />
                </a>
              </Button>
            </div>
          </div>
        </div>
      )}
      <iframe
        ref={iframeRef}
        className="size-full border-0"
        onError={() => setFailed(true)}
        onLoad={() => {
          setLoaded(true);
          iframeRef.current?.contentWindow?.postMessage(
            { theme: activeTheme, type: 'plate-embed-theme' },
            embedOrigin
          );
        }}
        referrerPolicy="strict-origin-when-cross-origin"
        // oxlint-disable-next-line react/iframe-missing-sandbox -- [P0 behavior-boundary] The fixed public template demo needs scripts and its own origin for local draft persistence; OAuth and authenticated routes refuse framing via CSP frame-ancestors 'none'.
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
        src={withEmbedTheme(embedUrl, initialTheme)}
        title={title}
      />
    </div>
  );
}

export function TemplateEmbedModal({
  app,
  demoHref,
  embedUrl,
  onOpenChange,
  open,
  title,
}: {
  app: TemplateAppId;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  demoHref?: string;
  embedUrl?: string;
  title?: string;
}) {
  const locale = useLocale();
  const pathname = usePathname();
  const onPricing = pathname === '/pricing' || pathname === '/cn/pricing';
  const meta = TEMPLATE_DEMOS[app];
  const resolvedHref = demoHref ?? meta.demoHref;
  const resolvedEmbedUrl = embedUrl ?? meta.embedUrl;
  const resolvedTitle = title ?? meta.name;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="flex h-[88dvh] w-[94vw] max-w-[1440px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1440px]"
        data-slot="template-embed-modal"
        showCloseButton={false}
      >
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b bg-muted/40 px-4">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="truncate text-sm font-semibold">
              {resolvedTitle}
            </DialogTitle>
            <DialogDescription className="sr-only">
              Interactive preview of {resolvedTitle}
            </DialogDescription>
            <LabelPill label="Pro" />
            <span className="hidden truncate font-mono text-xs text-muted-foreground md:inline">
              {resolvedHref.replace(/^https?:\/\//, '')}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!onPricing && (
              <Button
                asChild
                className="pointer-coarse:h-10"
                size="sm"
                variant="ghost"
              >
                <Link href={getLocalizedPath(locale, '/pricing')}>
                  {locale === 'cn' ? 'Pro 定价' : 'Pro pricing'}
                </Link>
              </Button>
            )}
            <Button
              asChild
              className="pointer-coarse:h-10"
              size="sm"
              variant="outline"
            >
              <a href={resolvedHref} rel="noreferrer" target="_blank">
                {locale === 'cn' ? '新标签页打开' : 'Open in new tab'}
                <ArrowUpRightIcon className="size-3.5" />
              </a>
            </Button>
            <DialogClose asChild>
              <Button
                aria-label="Close live preview"
                className="extend-touch-target"
                size="icon"
                type="button"
                variant="ghost"
              >
                <XIcon className="size-4" />
              </Button>
            </DialogClose>
          </div>
        </div>

        <div className="min-h-0 flex-1">
          {open && (
            <TemplateEmbedFrame
              demoHref={resolvedHref}
              embedOrigin={meta.embedOrigin}
              embedUrl={resolvedEmbedUrl}
              title={resolvedTitle}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function TemplateSpotlight({ id }: { id: TemplateSpotlightId }) {
  const locale = useLocale();
  const pathname = usePathname();
  const onTemplatesDocs =
    pathname === '/docs/pro/templates' || pathname === '/cn/docs/pro/templates';
  const item = getTemplateSpotlight(id);
  const [modalOpen, setModalOpen] = React.useState(false);

  if (!item) {
    throw new Error(`TemplateSpotlight: unknown spotlight "${id}".`);
  }

  const template = TEMPLATE_DEMOS[item.app];
  const isCn = locale === 'cn';

  const handleLaunch = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 540) {
      window.open(item.demoHref, '_blank', 'noopener,noreferrer');
      return;
    }
    setModalOpen(true);
  };

  return (
    <>
      <div
        className="my-6 overflow-hidden rounded-xl border border-border/80 bg-card/50"
        data-slot="template-spotlight"
      >
        <div className="grid gap-0 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <button
            className="group relative aspect-[16/10] w-full cursor-pointer overflow-hidden border-b bg-muted/40 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:border-r md:border-b-0"
            onClick={handleLaunch}
            type="button"
          >
            <Image
              alt={`${template.name} preview`}
              className="size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover:scale-100 dark:hidden"
              height={760}
              src={template.lightImage}
              width={1200}
            />
            <Image
              alt={`${template.name} preview`}
              className="hidden size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.015] motion-reduce:transition-none motion-reduce:group-hover:scale-100 dark:block"
              height={760}
              src={template.darkImage}
              width={1200}
            />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/10 opacity-0 transition-opacity duration-200 group-hover:opacity-100 motion-reduce:transition-none">
              <span className="inline-flex items-center gap-1.5 rounded-full border bg-background/95 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-sm">
                <PlayIcon className="size-3 fill-current" />
                {isCn
                  ? `实时体验 ${template.shortName}`
                  : `Try live in ${template.shortName}`}
              </span>
            </span>
          </button>

          <div className="flex flex-col justify-between gap-4 p-5">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <LabelPill label="Pro" />
                <span className="text-xs font-medium text-muted-foreground">
                  {template.name}
                </span>
              </div>
              <h3 className="text-base font-semibold tracking-tight text-foreground">
                {item.title}
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {item.description}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                className="rounded-lg shadow-none pointer-coarse:h-10 pointer-coarse:px-4"
                onClick={handleLaunch}
                size="sm"
                type="button"
              >
                <PlayIcon className="size-3 fill-current" />
                {isCn
                  ? `实时体验 ${template.shortName}`
                  : `Try live in ${template.shortName}`}
              </Button>
              <Button
                asChild
                className="rounded-lg pointer-coarse:h-10 pointer-coarse:px-4"
                size="sm"
                variant="outline"
              >
                <a href={item.demoHref} rel="noreferrer" target="_blank">
                  {isCn ? '新标签页' : 'Open demo'}
                  <ArrowUpRightIcon className="size-3.5" />
                </a>
              </Button>
              {!onTemplatesDocs && (
                <Link
                  className="ml-auto text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  href={getLocalizedPath(locale, '/docs/pro/templates')}
                >
                  {isCn ? 'Pro 模板' : 'Pro templates'}
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>

      <TemplateEmbedModal
        app={item.app}
        demoHref={item.demoHref}
        embedUrl={item.embedUrl}
        onOpenChange={setModalOpen}
        open={modalOpen}
        title={item.title}
      />
    </>
  );
}

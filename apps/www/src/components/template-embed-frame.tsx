'use client';

import { ArrowUpRightIcon, LoaderCircleIcon, RotateCwIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import Image from 'next/image';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { withEmbedTheme } from '@/lib/template-demos';
import { cn } from '@/lib/utils';

export function TemplateEmbedFrame({
  className,
  demoHref,
  embedOrigin,
  embedUrl,
  icon,
  loadingLabel,
  poster,
  settleDelayMs = 500,
  title,
}: {
  demoHref: string;
  embedOrigin: string;
  embedUrl: string;
  title: string;
  className?: string;
  icon?: React.ReactNode;
  loadingLabel?: string;
  poster?: Readonly<{ dark: string; light: string }>;
  settleDelayMs?: number;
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
      icon={icon}
      loadingLabel={loadingLabel}
      onRetry={() => setAttempt((value) => value + 1)}
      poster={poster}
      settleDelayMs={settleDelayMs}
      title={title}
    />
  );
}

function TemplateEmbedAttempt({
  className,
  demoHref,
  embedOrigin,
  embedUrl,
  icon,
  loadingLabel,
  onRetry,
  poster,
  settleDelayMs,
  title,
}: {
  demoHref: string;
  embedOrigin: string;
  embedUrl: string;
  onRetry: () => void;
  settleDelayMs: number;
  title: string;
  className?: string;
  icon?: React.ReactNode;
  loadingLabel?: string;
  poster?: Readonly<{ dark: string; light: string }>;
}) {
  const { resolvedTheme } = useTheme();
  const activeTheme: 'dark' | 'light' =
    resolvedTheme === 'dark' ? 'dark' : 'light';
  const [initialTheme] = React.useState<'dark' | 'light'>(() => activeTheme);
  const [loaded, setLoaded] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  const [loadTimedOut, setLoadTimedOut] = React.useState(false);
  const [posterLoaded, setPosterLoaded] = React.useState(false);
  const [curtainMounted, setCurtainMounted] = React.useState(true);
  const [timedOut, setTimedOut] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const iframeRef = React.useRef<HTMLIFrameElement>(null);

  React.useEffect(() => {
    const timeout = window.setTimeout(() => setTimedOut(true), 8000);

    return () => window.clearTimeout(timeout);
  }, []);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== embedOrigin ||
        event.source !== iframeRef.current?.contentWindow
      ) {
        return;
      }

      const data = event.data as { type?: unknown } | null;

      if (data?.type === 'plate-embed-ready') {
        setReady(true);
      }
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [embedOrigin]);

  React.useEffect(() => {
    if (!loaded || ready) return undefined;

    // Browsers still fire iframe load when CSP frame-ancestors blocks framing;
    // require the app's postMessage handshake before revealing the frame.
    const timeout = window.setTimeout(
      () => setLoadTimedOut(true),
      Math.max(settleDelayMs, 1200)
    );

    return () => window.clearTimeout(timeout);
  }, [loaded, ready, settleDelayMs]);

  React.useEffect(() => {
    if (!loaded && !ready) return;

    iframeRef.current?.contentWindow?.postMessage(
      { theme: activeTheme, type: 'plate-embed-theme' },
      embedOrigin
    );
  }, [activeTheme, embedOrigin, loaded, ready]);

  const handshakeFailed = failed || (loaded && loadTimedOut && !ready);
  const showFallback = handshakeFailed || (timedOut && !ready);
  const revealed = ready && !showFallback;

  React.useEffect(() => {
    if (!revealed) return undefined;

    const timeout = window.setTimeout(() => setCurtainMounted(false), 320);

    return () => window.clearTimeout(timeout);
  }, [revealed]);

  return (
    <div className={cn('relative size-full bg-background', className)}>
      {curtainMounted && !showFallback && (
        <div
          aria-hidden={revealed || undefined}
          aria-live="polite"
          className={cn(
            'pointer-events-none absolute inset-0 z-10 overflow-hidden bg-background transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:delay-0 motion-reduce:transition-none',
            revealed ? 'delay-75 opacity-0' : 'opacity-100'
          )}
          data-slot="template-embed-loading"
        >
          {poster && (
            <>
              <Image
                alt=""
                aria-hidden
                className={cn(
                  'absolute inset-0 size-full scale-105 object-cover object-left-top blur-xl transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                  posterLoaded ? 'opacity-100' : 'opacity-0'
                )}
                height={760}
                preload
                src={activeTheme === 'dark' ? poster.dark : poster.light}
                width={1200}
                onLoad={() => setPosterLoaded(true)}
              />
              <div
                aria-hidden
                className="absolute inset-0 bg-background/75 dark:bg-background/80"
              />
            </>
          )}
          <div
            aria-hidden
            className={cn(
              'absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-foreground/[0.08] transition-opacity duration-100 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:hidden',
              revealed ? 'opacity-0' : 'opacity-100'
            )}
          >
            <div className="h-full w-1/2 origin-left animate-[template-embed-progress_1.35s_cubic-bezier(0.23,1,0.32,1)_infinite] bg-gradient-to-r from-transparent via-foreground to-transparent" />
          </div>
          {!revealed && (
            <div className="absolute inset-0 z-10 flex items-center justify-center p-4">
              <div
                className="inline-flex items-center gap-2.5 rounded-full border border-border/80 bg-background/95 px-3.5 py-2 text-xs font-medium text-foreground shadow-md ring-1 ring-black/[0.04] backdrop-blur-md dark:ring-white/[0.08]"
                data-slot="template-embed-status"
              >
                {icon}
                <span>{loadingLabel ?? `Starting ${title}`}</span>
                <LoaderCircleIcon
                  aria-hidden
                  className="size-3.5 animate-spin text-muted-foreground motion-reduce:hidden"
                />
              </div>
            </div>
          )}
        </div>
      )}
      {showFallback && (
        <div
          className="absolute inset-0 z-20 flex items-center justify-center overflow-hidden bg-muted p-6 dark:bg-muted/40"
          data-slot="template-embed-fallback"
          role="alert"
        >
          {poster && (
            <div
              aria-hidden
              className="absolute inset-x-6 top-6 bottom-0 overflow-hidden rounded-t-xl border border-b-0 bg-background shadow-sm sm:inset-x-10 sm:top-8"
            >
              <Image
                alt=""
                className="size-full object-cover object-left-top opacity-60"
                height={760}
                src={activeTheme === 'dark' ? poster.dark : poster.light}
                width={1200}
              />
              {/* Clears the shot behind the card, so no cut line of text shows. */}
              <div className="absolute inset-0 bg-radial from-background from-30% to-transparent to-65%" />
            </div>
          )}
          <div className="relative flex max-w-sm flex-col items-center gap-2 rounded-xl border bg-background p-5 text-center shadow-lg">
            <p className="text-sm font-medium text-foreground">
              {handshakeFailed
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
        className={cn(
          'size-full border-0',
          revealed ? 'opacity-100' : 'opacity-0'
        )}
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

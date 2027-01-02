'use client';

import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Code2,
  Copy,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { toLinkHref } from '@/lib/withLocale';

const LazyBlockSourceView = React.lazy(() =>
  import('@/app/(app)/blocks/block-source-view').then((mod) => ({
    default: mod.BlockSourceView,
  }))
);

export type BlockPreviewBarProps = {
  canInstall: boolean;
  docHref: string;
  hasSource: boolean;
  nextDemo: { slug: string; title: string };
  proPack?: string;
  slug: string;
  tier: 'Demo' | 'MIT' | 'Pro';
  title: string;
};

export function BlockPreviewBar({
  canInstall,
  docHref,
  hasSource,
  nextDemo,
  proPack,
  slug,
  tier,
  title,
}: BlockPreviewBarProps) {
  const [sourceOpen, setSourceOpen] = React.useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const installCommand = canInstall ? getRegistryInstallCommand(slug) : null;
  const sourceLabel = canInstall ? 'View code' : 'View source';

  return (
    <>
      <div
        className="flex h-10 min-w-0 items-center justify-between gap-1.5 border-t border-border/50 bg-muted/25 px-2.5 sm:gap-2 sm:px-6"
        data-slot="block-preview-bar"
      >
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <Link
            className="inline-flex shrink-0 items-center gap-1 rounded-sm text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            href="/blocks"
          >
            <ArrowLeft className="size-3.5 shrink-0" />
            <span className="max-sm:hidden">All blocks</span>
            <span className="sm:hidden">Blocks</span>
          </Link>
          <span aria-hidden className="h-3.5 w-px shrink-0 bg-border" />
          <span className="min-w-0 truncate text-xs font-medium text-foreground sm:text-sm">
            {title}
          </span>
          <LabelPill label={tier} />
          {proPack && (
            <Link
              className="hidden shrink-0 items-center rounded-sm font-mono text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 xl:inline-flex"
              href="/pricing?from=blocks#pro-deliverables"
            >
              {`@plate-pro/${proPack}`}
            </Link>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5">
          {canInstall && installCommand && (
            <Button
              aria-label={isCopied ? 'Copied install command' : 'Copy install'}
              className="h-7 gap-1.5 rounded-md px-1.5 text-xs shadow-none sm:px-2"
              size="sm"
              title={installCommand}
              type="button"
              variant="outline"
              onClick={() =>
                copyToClipboard(getRegistryClipboardInstallCommand(slug))
              }
            >
              {isCopied ? (
                <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Terminal className="size-3.5 text-muted-foreground" />
              )}
              <span className="hidden md:inline">
                {isCopied ? 'Copied' : 'Copy install'}
              </span>
            </Button>
          )}

          {hasSource && (
            <Button
              aria-label={sourceLabel}
              className="h-7 gap-1.5 rounded-md px-1.5 text-xs shadow-none sm:px-2"
              size="sm"
              title={sourceLabel}
              type="button"
              variant="outline"
              onClick={() => setSourceOpen(true)}
            >
              <Code2 className="size-3.5 text-muted-foreground" />
              <span className="hidden sm:inline">{sourceLabel}</span>
            </Button>
          )}

          {tier === 'Pro' && (
            <Button
              asChild
              className="hidden h-7 gap-1 rounded-md px-2 text-xs shadow-none md:inline-flex"
              size="sm"
              variant="outline"
            >
              <Link href="/pricing?from=blocks#pro-deliverables">
                Pro pricing
              </Link>
            </Button>
          )}

          <Button
            asChild
            className="h-7 gap-1 rounded-md px-1.5 text-xs text-muted-foreground shadow-none hover:text-foreground sm:px-2"
            size="sm"
            variant="ghost"
          >
            <Link href={toLinkHref(docHref)}>
              <span>Docs</span>
              <ArrowUpRight className="hidden size-3 sm:inline" />
            </Link>
          </Button>

          <Button
            asChild
            className="h-7 gap-1 rounded-md px-1.5 text-xs shadow-none sm:px-2"
            size="sm"
            title={`Next demo: ${nextDemo.title}`}
            variant="ghost"
          >
            <Link href={`/blocks/${nextDemo.slug}`} prefetch={false}>
              <span className="max-sm:hidden">Next demo</span>
              <span className="sm:hidden">Next</span>
              <ArrowRight className="size-3.5" />
            </Link>
          </Button>
        </div>
      </div>

      {hasSource && sourceOpen && (
        <Dialog onOpenChange={setSourceOpen} open={sourceOpen}>
          <DialogContent className="flex h-[84dvh] w-[94vw] max-w-5xl flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
            <DialogHeader className="flex shrink-0 flex-row items-center justify-between gap-3 border-b px-4 py-3 pr-12 text-left">
              <div className="flex min-w-0 items-center gap-2">
                <DialogTitle className="truncate text-sm font-semibold">
                  {title}
                </DialogTitle>
                <LabelPill label={tier} />
              </div>
              <DialogDescription className="sr-only">
                Source files for {title}
              </DialogDescription>
              {canInstall && installCommand && (
                <Button
                  className="hidden h-7 gap-1.5 rounded-md font-mono text-xs shadow-none sm:inline-flex"
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() =>
                    copyToClipboard(getRegistryClipboardInstallCommand(slug))
                  }
                >
                  {isCopied ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5 text-muted-foreground" />
                  )}
                  <span className="max-w-72 truncate md:max-w-none">
                    {installCommand}
                  </span>
                </Button>
              )}
            </DialogHeader>
            <div className="min-h-0 flex-1 p-3">
              <React.Suspense
                fallback={
                  <div className="flex h-full items-center justify-center">
                    <Spinner className="text-muted-foreground" />
                  </div>
                }
              >
                <LazyBlockSourceView
                  className="h-full"
                  locale="en"
                  slug={slug}
                />
              </React.Suspense>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

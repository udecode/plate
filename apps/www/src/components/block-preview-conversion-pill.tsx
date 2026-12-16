'use client';

import { ArrowUpRight, Check, Code2, BookOpen, Terminal } from 'lucide-react';
import Link from 'next/link';

import { Icons } from '@/components/icons';
import { Separator } from '@/components/ui/separator';
import { siteConfig } from '@/config/site';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { hrefWithLocale } from '@/lib/withLocale';

export function BlockPreviewConversionPill({
  canInstall,
  docHref,
  name,
  sourceHref,
}: {
  canInstall: boolean;
  docHref: string;
  name: string;
  sourceHref: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const installCommand = getRegistryInstallCommand(name);

  return (
    <div
      className="flex shrink-0 items-center justify-center border-b border-border/50 bg-background/95 px-2 py-1.5 backdrop-blur-md print:hidden"
      data-slot="block-conversion-bar"
    >
      <nav
        aria-label="Plate block actions"
        className="inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-full border border-border/80 bg-background px-1.5 text-xs shadow-xs"
        data-slot="block-conversion-pill"
      >
        <Link
          className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 font-medium text-foreground transition-colors hover:bg-accent"
          href="/blocks"
        >
          <Icons.logo className="size-3.5" />
          <span>Plate</span>
        </Link>

        <Separator className="h-3.5!" orientation="vertical" />

        <Link
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          href={siteConfig.links.github}
          rel="noreferrer"
          target="_blank"
        >
          <Icons.gitHub className="size-3.5 text-foreground" />
          <span className="tabular-nums">16k</span>
          <span className="sr-only">GitHub</span>
        </Link>

        <Separator className="h-3.5!" orientation="vertical" />

        {canInstall ? (
          <button
            aria-label={`Copy ${installCommand}`}
            className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            data-slot="block-conversion-copy"
            title={installCommand}
            type="button"
            onClick={() =>
              copyToClipboard(getRegistryClipboardInstallCommand(name))
            }
          >
            {isCopied ? (
              <Check className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Terminal className="size-3.5 shrink-0" />
            )}
            <span className="hidden max-w-56 truncate font-mono text-xs sm:inline md:max-w-xs">
              {installCommand}
            </span>
            <span className="whitespace-nowrap sm:hidden">
              {isCopied ? 'Copied' : 'Install'}
            </span>
          </button>
        ) : (
          <div className="flex shrink-0 items-center gap-0.5">
            <Link
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              href={hrefWithLocale(sourceHref, 'en')}
            >
              <Code2 className="size-3.5" />
              <span>Source</span>
            </Link>
            <Link
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              href={hrefWithLocale(docHref, 'en')}
            >
              <BookOpen className="size-3.5" />
              <span>Docs</span>
            </Link>
          </div>
        )}

        <Separator className="h-3.5!" orientation="vertical" />

        <Link
          className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full bg-foreground px-2.5 font-medium text-background transition-opacity hover:opacity-90"
          href="/pricing"
        >
          <span>Pro</span>
          <ArrowUpRight className="size-3" />
        </Link>
      </nav>
    </div>
  );
}

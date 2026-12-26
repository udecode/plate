'use client';

import { CheckIcon, ChevronRightIcon, CopyIcon, LockIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import { type CatalogItem, COPY } from './unlocked-catalog-copy';

export function CopyButton({
  className,
  collapseLabel = false,
  copiedLabel,
  label,
  onCopied,
  size = 'sm',
  text,
  variant = 'outline',
}: {
  copiedLabel: string;
  label: string;
  text: string;
  className?: string;
  /** Shows only the icon below `sm`; the label stays readable to assistive tech. */
  collapseLabel?: boolean;
  onCopied?: () => void;
  size?: 'sm' | 'xs';
  variant?: 'default' | 'ghost' | 'outline';
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  return (
    <Button
      className={cn(
        'extend-touch-target shrink-0',
        size === 'xs' && 'pointer-coarse:after:-inset-2.5',
        className
      )}
      onClick={(event) => {
        event.stopPropagation();
        copyToClipboard(text);
        onCopied?.();
      }}
      size={size}
      type="button"
      variant={variant}
    >
      <span className="inline-grid items-center justify-items-center">
        <span
          aria-hidden={isCopied || undefined}
          className={cn(
            'col-start-1 row-start-1 inline-flex items-center justify-center',
            size === 'xs' ? 'gap-1' : 'gap-1.5',
            isCopied && 'invisible'
          )}
        >
          <CopyIcon />
          <span className={cn(collapseLabel && 'max-sm:sr-only')}>{label}</span>
        </span>
        <span
          aria-hidden={!isCopied || undefined}
          className={cn(
            'col-start-1 row-start-1 inline-flex items-center justify-center',
            size === 'xs' ? 'gap-1' : 'gap-1.5',
            !isCopied && 'invisible'
          )}
        >
          <CheckIcon className="text-emerald-600 dark:text-emerald-400" />
          <span className={cn(collapseLabel && 'max-sm:sr-only')}>
            {copiedLabel}
          </span>
        </span>
      </span>
    </Button>
  );
}

export function CommandBar({
  className,
  command,
  copiedLabel,
  copyLabel,
  onCopied,
}: {
  command: string;
  copiedLabel: string;
  copyLabel: string;
  className?: string;
  onCopied?: () => void;
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center rounded-md border bg-muted/40',
        className
      )}
    >
      <code
        className="min-w-0 flex-1 px-3 py-1.5 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"
        title={command}
      >
        {command}
      </code>
      <div className="flex shrink-0 items-center self-stretch border-l px-1">
        <CopyButton
          className="text-muted-foreground"
          collapseLabel
          copiedLabel={copiedLabel}
          label={copyLabel}
          onCopied={onCopied}
          size="xs"
          text={command}
          variant="ghost"
        />
      </div>
    </div>
  );
}

export function CatalogRow({
  expanded,
  item,
  locale,
  locked,
  onCopied,
  onToggle,
  slot,
}: {
  expanded: boolean;
  item: CatalogItem;
  locale: AccountLocale;
  locked: boolean;
  onToggle: () => void;
  onCopied?: () => void;
  slot?: string;
}) {
  const t = COPY[locale];
  const LeadingIcon = locked ? LockIcon : ChevronRightIcon;

  return (
    <div
      className="border-t first:border-t-0"
      data-slot={slot}
      data-state={expanded ? 'open' : 'closed'}
    >
      <div className="flex min-h-10 items-center gap-2 py-1.5 pr-2 pl-3">
        <button
          aria-expanded={expanded}
          className="group/row flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded py-1 text-left lg:items-center"
          onClick={onToggle}
          type="button"
        >
          <LeadingIcon
            className={cn(
              'mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-hover/row:text-foreground lg:mt-0',
              expanded && !locked && 'rotate-90'
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 lg:flex-row lg:items-center lg:gap-4">
            <code className="font-mono text-[13px] leading-snug wrap-anywhere lg:w-72 lg:shrink-0">
              {item.label}
            </code>
            <span className="min-w-0 text-xs text-muted-foreground lg:flex-1 lg:truncate lg:text-sm">
              {item.summary}
            </span>
          </span>
        </button>
        {!locked && !expanded && (
          <CopyButton
            className="text-muted-foreground"
            collapseLabel
            copiedLabel={t.copied}
            label={t.copy}
            onCopied={onCopied}
            size="xs"
            text={item.command}
            variant="ghost"
          />
        )}
      </div>
      {expanded && (
        <div className="space-y-2 pr-3 pb-3 pl-8.5 text-xs">
          <p className="max-w-3xl leading-relaxed text-muted-foreground">
            {item.description}
          </p>
          {!locked && (
            <>
              <CommandBar
                command={item.command}
                copiedLabel={t.copied}
                copyLabel={t.copy}
                onCopied={onCopied}
              />
              {item.syncCommand && (
                <CommandBar
                  command={item.syncCommand}
                  copiedLabel={t.copied}
                  copyLabel={t.sync}
                  onCopied={onCopied}
                />
              )}
            </>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {item.deps && item.deps.length > 0 && (
              <span>
                {t.requires}{' '}
                {item.deps.map((dep) => (
                  <code
                    key={dep}
                    className="mr-1 inline-block font-mono text-foreground"
                  >
                    {dep}
                  </code>
                ))}
              </span>
            )}
            {item.docHref && (
              <Link
                className="font-medium text-foreground hover:underline"
                href={hrefWithLocale(item.docHref, locale)}
              >
                {t.docs} →
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const SHORT_ASCII_TOKEN = /^[a-z0-9]{1,2}$/u;

const escapeRegExp = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const tokenMatches = (text: string, token: string): boolean => {
  if (SHORT_ASCII_TOKEN.test(token)) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token)}`, 'u').test(text);
  }
  return text.includes(token);
};

export function scoreCatalogMatch(
  item: CatalogItem,
  query: string,
  groupTitle?: string
): number {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return 1;

  const primary = `${item.label} ${item.summary}`.toLowerCase();
  const group = groupTitle?.toLowerCase() ?? '';
  const description = item.description.toLowerCase();

  let bestScore = 3;
  for (const token of tokens) {
    if (tokenMatches(primary, token)) continue;
    if (group && tokenMatches(group, token)) {
      bestScore = Math.min(bestScore, 2);
      continue;
    }
    if (tokenMatches(description, token)) {
      bestScore = Math.min(bestScore, 1);
      continue;
    }
    return 0;
  }
  return bestScore;
}

export function matches(item: CatalogItem, query: string, groupTitle?: string) {
  return scoreCatalogMatch(item, query, groupTitle) > 0;
}

'use client';

import { CheckIcon, CircleAlertIcon, CopyIcon } from 'lucide-react';
import * as React from 'react';

import { copyToClipboardWithMeta } from '@/components/copy-button';
import { cn } from '@/lib/utils';

import type { HomeLocale } from './home-apps';

const COPY = {
  cn: {
    blocked: '剪贴板被阻止',
    copied: '已复制',
    copyCommand: '复制安装命令',
  },
  en: {
    blocked: 'Clipboard blocked',
    copied: 'Copied',
    copyCommand: 'Copy install command',
  },
} as const;

/**
 * Copies an install command. Icon-only below `sm` unless `showLabelOnMobile` is
 * set; pass a `min-w-*` wide enough for `label` so the swap to "Copied" never
 * moves its neighbors.
 */
export function HomeCopyButton({
  className,
  command,
  label,
  locale,
  showLabelOnMobile = false,
  slot,
}: {
  command: string;
  label: string;
  locale: HomeLocale;
  slot: string;
  className?: string;
  showLabelOnMobile?: boolean;
}) {
  const copy = COPY[locale];
  const [feedback, setFeedback] = React.useState<{
    command: string;
    kind: 'blocked' | 'copied';
  } | null>(null);
  const status = feedback?.command === command ? feedback.kind : 'idle';

  React.useEffect(() => {
    if (!feedback) return undefined;

    const timeout = window.setTimeout(() => setFeedback(null), 2000);

    return () => window.clearTimeout(timeout);
  }, [feedback]);

  return (
    <button
      aria-label={copy.copyCommand}
      className={cn(
        'group extend-touch-target inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border bg-muted/40 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:h-9',
        !showLabelOnMobile &&
          'max-sm:size-8 max-sm:px-0 max-sm:pointer-coarse:size-9',
        className
      )}
      data-slot={slot}
      title={command}
      type="button"
      onClick={async () => {
        const kind = (await copyToClipboardWithMeta(command))
          ? 'copied'
          : 'blocked';

        setFeedback({ command, kind });
      }}
    >
      <span
        aria-live="polite"
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5',
          status === 'blocked' ? 'text-destructive' : 'text-foreground'
        )}
        role="status"
      >
        {status === 'copied' ? (
          <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
        ) : status === 'blocked' ? (
          <CircleAlertIcon className="size-3.5" />
        ) : (
          <CopyIcon className="size-3.5 text-muted-foreground group-hover:text-foreground" />
        )}
        <span className={cn(!showLabelOnMobile && 'max-sm:sr-only')}>
          {status === 'copied'
            ? copy.copied
            : status === 'blocked'
              ? copy.blocked
              : label}
        </span>
      </span>
    </button>
  );
}

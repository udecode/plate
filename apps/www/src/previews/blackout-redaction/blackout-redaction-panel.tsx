'use client';

import { cn } from 'cn';
import { CheckIcon, RotateCcwIcon, XIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';

import { plural } from '../preview-utils';
import type { SensitiveSpan } from './blackout-redaction-scan';

const KIND_LABELS: Readonly<Record<SensitiveSpan['kind'], string>> = {
  compensation: 'Amount',
  'credit-card': 'Card',
  email: 'Email',
  equity: 'Equity',
  iban: 'IBAN',
  note: 'Internal note',
  phone: 'Phone',
  privilege: 'Privilege',
  ssn: 'Tax ID',
};

export function BlackoutScanPanel({
  dismissedCount,
  findings,
  onActivate,
  onClose,
  onDismiss,
  onRedact,
  onRestore,
}: {
  dismissedCount: number;
  findings: readonly SensitiveSpan[];
  onActivate: (id: string | null) => void;
  onClose: () => void;
  onDismiss: (id: string) => void;
  onRedact: (spans: readonly SensitiveSpan[]) => void;
  onRestore: () => void;
}) {
  return (
    <aside
      aria-label="PII & privilege scan"
      className="flex h-[30%] min-h-48 shrink-0 flex-col border-t bg-background text-xs lg:h-auto lg:w-80 lg:border-t-0 lg:border-l"
      data-slot="blackout-pii"
    >
      <div
        className="flex items-center gap-1 border-b py-1.5 pr-2 pl-4 lg:py-2.5 lg:pl-3"
        data-slot="blackout-pii-header"
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold">
            PII & privilege scan
          </span>
          <span aria-live="polite" className="text-muted-foreground">
            {findings.length} pending
          </span>
        </div>
        <Button
          className="h-9 lg:h-8"
          disabled={findings.length === 0}
          onClick={() => {
            onRedact(findings);
            onClose();
          }}
          size="sm"
        >
          Redact all ({findings.length})
        </Button>
        <Button
          aria-label="Close scan panel"
          className="size-9 text-muted-foreground hover:text-foreground lg:size-7"
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>

      {findings.length === 0 ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-1.5 px-4 py-2 text-center"
          data-slot="blackout-pii-empty"
        >
          <span className="mb-1 flex size-8 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
            <CheckIcon className="size-4" />
          </span>
          <p className="text-sm font-medium">Nothing left to review</p>
          <p className="text-muted-foreground">
            {dismissedCount > 0
              ? `${plural(dismissedCount, 'dismissed finding')} still visible.`
              : 'Every finding is blacked out.'}
          </p>
        </div>
      ) : (
        <ul
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5"
          data-slot="blackout-pii-list"
        >
          {findings.map((span) => (
            <li
              className="flex items-start gap-2 rounded-md py-1.5 pr-1 pl-2.5 hover:bg-accent/60 lg:pl-2"
              data-slot="blackout-pii-item"
              key={span.id}
              onPointerEnter={() => onActivate(span.id)}
              onPointerLeave={() => onActivate(null)}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <span
                    className={cn(
                      'rounded px-1.5 py-px font-medium',
                      span.highRisk
                        ? 'bg-rose-500/10 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                        : 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                    )}
                  >
                    {KIND_LABELS[span.kind]}
                  </span>
                  <span className="tabular-nums">
                    {Math.round(span.confidence * 100)}%
                  </span>
                  {span.wholeBlock && (
                    <span className="rounded border px-1">Whole block</span>
                  )}
                </div>
                <span className="truncate font-mono text-foreground">
                  {span.text}
                </span>
                <span className="hidden text-muted-foreground lg:block">
                  {span.rationale}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1 pt-0.5">
                <Button
                  aria-label={`Redact ${span.text}`}
                  className="size-9 lg:size-7"
                  onBlur={() => onActivate(null)}
                  onClick={() => onRedact([span])}
                  onFocus={() => onActivate(span.id)}
                  size="icon-xs"
                  title="Redact"
                  variant="outline"
                >
                  <CheckIcon className="size-3.5" />
                </Button>
                <Button
                  aria-label={`Dismiss ${span.text}`}
                  className="size-9 text-muted-foreground hover:text-foreground lg:size-7"
                  onBlur={() => onActivate(null)}
                  onClick={() => onDismiss(span.id)}
                  onFocus={() => onActivate(span.id)}
                  size="icon-xs"
                  title="Dismiss"
                  variant="ghost"
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {dismissedCount > 0 && (
        <div
          className="flex items-center border-t py-1 pr-2 pl-4 text-muted-foreground lg:pl-3"
          data-slot="blackout-pii-footer"
        >
          <span className="flex-1">{dismissedCount} dismissed</span>
          <Button
            className="h-9 lg:h-7"
            onClick={onRestore}
            size="xs"
            variant="ghost"
          >
            <RotateCcwIcon />
            Restore {dismissedCount}
          </Button>
        </div>
      )}
    </aside>
  );
}

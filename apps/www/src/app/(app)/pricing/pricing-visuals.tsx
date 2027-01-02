'use client';

import {
  ArrowUpRightIcon,
  CheckIcon,
  FileTextIcon,
  LockIcon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { BUSINESS_CANARY_COUNT, PLATE_VERIFY_DEMO_PR_URL } from '@/lib/pricing';
import { cn } from '@/lib/utils';

import {
  GATE_ICONS,
  TOGGLE_BUTTON,
  VERIFY_CHECK_IDS,
  VISUAL_COPY,
  type VisualLocale,
} from './pricing-visuals-copy';

export function WireRedactionPreview({ locale }: { locale: VisualLocale }) {
  const t = VISUAL_COPY[locale].redaction;
  const [view, setView] = React.useState<'internal' | 'wire'>('internal');
  const wire = view === 'wire';
  const visible = t.blocks.filter((block) => !(wire && 'restricted' in block));

  return (
    <div
      className="flex h-full flex-col overflow-hidden rounded-xl border bg-card"
      data-slot="wire-redaction-preview"
    >
      <div className="flex flex-col-reverse gap-2.5 border-b px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:py-2">
        <div
          aria-label={t.toggleLabel}
          className="flex rounded-lg border bg-muted/50 p-0.5"
          role="group"
        >
          {(['internal', 'wire'] as const).map((id) => (
            <button
              key={id}
              aria-pressed={view === id}
              className={cn(
                TOGGLE_BUTTON,
                'max-sm:flex-1',
                view === id
                  ? 'bg-background text-foreground shadow-xs dark:bg-input/60'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              type="button"
              onClick={() => setView(id)}
            >
              {t[id]}
            </button>
          ))}
        </div>
        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs text-foreground/80">
          <FileTextIcon aria-hidden className="size-3.5 shrink-0" />
          offer-letter.plate
        </span>
      </div>

      <ol className="flex min-h-[224px] flex-1 flex-col px-2 py-2">
        {t.blocks.map((block) => {
          const restricted = 'restricted' in block ? block.restricted : null;
          const hidden = wire && restricted !== null;
          const number = visible.indexOf(block) + 1;

          return (
            <li
              key={block.label}
              aria-hidden={hidden || undefined}
              className={cn(
                'grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none',
                hidden
                  ? 'grid-rows-[0fr] opacity-0'
                  : 'grid-rows-[1fr] opacity-100'
              )}
            >
              <div className="min-h-0 overflow-hidden">
                <div
                  className={cn(
                    'my-0.5 flex gap-2.5 rounded-md px-2 py-1.5',
                    restricted && 'bg-muted/60 ring-1 ring-border ring-inset'
                  )}
                >
                  <span className="w-3 shrink-0 pt-px font-mono text-xs text-muted-foreground tabular-nums">
                    {number > 0 ? number : ''}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      {block.label}
                      {restricted && (
                        <span className="inline-flex h-4.5 items-center gap-1 rounded-sm border border-input bg-background px-1 text-xs text-foreground dark:bg-input/30">
                          <LockIcon aria-hidden className="size-2.5" />
                          {restricted}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[13px] leading-snug text-pretty text-foreground">
                      {block.text}
                    </p>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <div
        aria-live="polite"
        className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs"
      >
        {wire ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span
              aria-hidden
              className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400"
            />
            <span>
              {t.safe}
              <span className="hidden sm:inline">{t.safeTail}</span>
            </span>
          </span>
        ) : (
          <span className="text-muted-foreground">{t.internalMeta}</span>
        )}
        <span className="font-mono text-muted-foreground">
          {wire ? t.wireMeta : t.viewer}
        </span>
      </div>
    </div>
  );
}

export function VerifyCheckRun({ locale }: { locale: VisualLocale }) {
  const t = VISUAL_COPY[locale].verify;
  const [regression, setRegression] = React.useState(false);

  return (
    <div
      className="dark flex h-full flex-col overflow-hidden rounded-xl border bg-card font-mono text-xs leading-5 text-muted-foreground"
      data-slot="verify-check-run"
    >
      <div className="flex flex-col gap-2 border-b px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:py-2">
        <span className="min-w-0 pl-[2ch] -indent-[2ch] text-foreground">
          $ npx @platejs/cli@beta verify{' '}
          <span className="whitespace-nowrap">--format sarif</span>
        </span>
        <button
          aria-pressed={regression}
          className={cn(
            TOGGLE_BUTTON,
            'shrink-0 border border-input bg-input/30 font-sans text-foreground hover:bg-input/50'
          )}
          type="button"
          onClick={() => setRegression((value) => !value)}
        >
          {regression ? t.restore : t.regression}
        </button>
      </div>

      <ul className="flex-1 divide-border/60 max-sm:divide-y sm:px-3 sm:py-2">
        {VERIFY_CHECK_IDS.map((id) => {
          const leaked = regression && id === 'SYNC-READ-CANARY-LEAK';

          return (
            <li
              key={id}
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-3 py-2 sm:-mx-1.5 sm:rounded-sm sm:px-1.5 sm:py-1 sm:grid-cols-[22ch_minmax(0,1fr)_auto] lg:max-xl:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]',
                leaked && 'bg-rose-500/15'
              )}
            >
              <span className="truncate text-foreground">{id}</span>
              <span
                className={cn(
                  'inline-flex items-center gap-1 sm:order-3',
                  leaked ? 'text-rose-400' : 'text-emerald-400'
                )}
              >
                {leaked ? (
                  <XIcon aria-hidden className="size-3" strokeWidth={3} />
                ) : (
                  <CheckIcon aria-hidden className="size-3" strokeWidth={3} />
                )}
                {leaked ? t.leaked : t.blocked}
              </span>
              <span className="col-span-2 truncate sm:order-2 sm:col-span-1">
                {t.checks[id]}
              </span>
            </li>
          );
        })}
        <li className="px-3 py-2 sm:px-0 sm:py-1">
          {t.more(BUSINESS_CANARY_COUNT - VERIFY_CHECK_IDS.length)}
        </li>
      </ul>

      <div
        aria-live="polite"
        className="flex flex-col gap-1.5 border-t px-3 py-2.5 sm:py-2"
      >
        <p className={regression ? 'text-rose-400' : 'text-emerald-400'}>
          {regression ? t.summaryBad : t.summaryOk}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
          <p>{t.sarif}</p>
          <a
            className="extend-touch-target inline-flex items-center gap-1 font-sans text-xs font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground pointer-coarse:after:-inset-y-3.5"
            href={PLATE_VERIFY_DEMO_PR_URL}
            rel="noreferrer"
            target="_blank"
          >
            {t.livePrCta}
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </a>
        </div>
      </div>
    </div>
  );
}

export function AgentGateFlow({ locale }: { locale: VisualLocale }) {
  const steps = VISUAL_COPY[locale].gate;

  return (
    <ol
      className="grid overflow-hidden rounded-xl border bg-card lg:grid-cols-5"
      data-slot="agent-gate-flow"
    >
      {steps.map((step, index) => {
        const Icon = GATE_ICONS[index];

        return (
          <li
            key={step.title}
            className="relative flex min-w-0 gap-3 border-b px-4 py-3 last:border-b-0 lg:flex-col lg:border-r lg:border-b-0 lg:py-4 lg:last:border-r-0"
          >
            <span
              aria-hidden
              className="absolute top-3 right-4 text-xs text-muted-foreground tabular-nums lg:top-4 lg:leading-7"
            >
              {index + 1}
            </span>
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-input bg-background text-foreground dark:bg-input/30">
              <Icon aria-hidden className="size-3.5" />
            </span>
            <div className="min-w-0 max-lg:pr-5">
              <p className="text-xs font-medium text-muted-foreground">
                {step.title}
              </p>
              <p
                className={cn(
                  'mt-1 text-[13px] leading-snug text-pretty text-foreground',
                  index === steps.length - 1 && 'font-mono text-xs break-all'
                )}
              >
                {step.body}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

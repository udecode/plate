'use client';

import { ArrowRightIcon, CheckIcon, XIcon } from 'lucide-react';
import Link from 'next/link';

import {
  EDITOR_COMPARISON_GROUPS,
  EDITOR_MYTHS,
  EDITOR_PRICING_COLUMNS,
  EDITOR_PRICING_ROWS,
  EDITOR_WORKSPACE_COMPARISON_GROUP,
  type EditorComparisonCell,
  type EditorComparisonLocale,
  getEditorName,
  localizeDocsHref,
} from '@/lib/editor-comparison';
import { cn } from '@/lib/utils';

import { ComparisonMatrixTable } from './editor-comparison-matrix';
import { COMPARISON_COPY, StatusPill } from './editor-comparison-primitives';
import { ScrollFade } from './editor-comparison-scroll-fade';

const STICKY_EDGE =
  'border-r border-r-border/60 shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] md:border-r-0 md:shadow-none';

export function EditorComparisonMatrix({
  locale = 'en',
}: {
  locale?: EditorComparisonLocale;
}) {
  return (
    <ComparisonMatrixTable
      dataName="matrix"
      groups={EDITOR_COMPARISON_GROUPS}
      locale={locale}
    />
  );
}

export function EditorWorkspaceComparison({
  locale = 'en',
}: {
  locale?: EditorComparisonLocale;
}) {
  return (
    <ComparisonMatrixTable
      dataName="workspace"
      groups={[EDITOR_WORKSPACE_COMPARISON_GROUP]}
      locale={locale}
    />
  );
}

export function EditorPricingComparison({
  locale = 'en',
}: {
  locale?: EditorComparisonLocale;
}) {
  return (
    <div className="mt-6" data-editor-comparison="pricing">
      <PricingCards locale={locale} />
      <PricingTable locale={locale} />
    </div>
  );
}

function PricingCards({ locale }: { locale: EditorComparisonLocale }) {
  return (
    <ul className="grid gap-2.5 sm:hidden">
      {EDITOR_PRICING_ROWS.map((row) => {
        const isPlate = row.editor === 'plate';

        return (
          <li
            key={row.editor}
            className={cn(
              'relative overflow-hidden rounded-xl border bg-card p-3.5',
              isPlate &&
                'border-emerald-500/40 bg-linear-to-r from-emerald-50/70 to-emerald-50/70 before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-emerald-500 dark:from-emerald-950/35 dark:to-emerald-950/35'
            )}
          >
            <p
              className={cn(
                'text-sm font-semibold text-foreground',
                isPlate && 'text-emerald-800 dark:text-emerald-300'
              )}
            >
              {getEditorName(row.editor)}
            </p>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
              {EDITOR_PRICING_COLUMNS.map(({ id, label }) => (
                <div key={id} className="min-w-0">
                  <dt className="mb-1 text-xs text-muted-foreground">
                    {label[locale]}
                  </dt>
                  <dd>
                    <PricingValue locale={locale} value={row[id]} />
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

function PricingTable({ locale }: { locale: EditorComparisonLocale }) {
  const t = COMPARISON_COPY[locale];

  return (
    <ScrollFade
      className="hidden sm:block"
      hint={t.scrollHint}
      leftHint={t.scrollLeftHint}
    >
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left text-sm">
        <thead>
          <tr className="bg-muted/40">
            <th
              className={cn(
                'sticky left-0 z-20 border-b bg-card bg-linear-to-r from-muted/40 to-muted/40 px-4 py-2.5 text-xs font-medium text-muted-foreground',
                STICKY_EDGE
              )}
              scope="col"
            >
              {t.editor}
            </th>
            {EDITOR_PRICING_COLUMNS.map((column) => (
              <th
                key={column.id}
                className="snap-start border-b px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground"
                scope="col"
              >
                {column.label[locale]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {EDITOR_PRICING_ROWS.map((row, index) => {
            const isPlate = row.editor === 'plate';
            const last = index === EDITOR_PRICING_ROWS.length - 1;

            return (
              <tr
                key={row.editor}
                className={cn(
                  isPlate && 'bg-emerald-50/70 dark:bg-emerald-950/35'
                )}
              >
                <th
                  className={cn(
                    'sticky left-0 z-10 bg-card px-4 py-2.5 font-semibold whitespace-nowrap text-foreground',
                    STICKY_EDGE,
                    isPlate &&
                      'bg-linear-to-r from-emerald-50/70 to-emerald-50/70 text-emerald-800 before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-emerald-500 dark:from-emerald-950/35 dark:to-emerald-950/35 dark:text-emerald-300',
                    !last && 'border-b border-b-border/60'
                  )}
                  scope="row"
                >
                  {getEditorName(row.editor)}
                </th>
                {EDITOR_PRICING_COLUMNS.map(({ id }) => (
                  <td
                    key={id}
                    className={cn(
                      'px-3 py-2.5',
                      !last && 'border-b border-border/60'
                    )}
                  >
                    <PricingValue locale={locale} value={row[id]} />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollFade>
  );
}

function PricingValue({
  locale,
  value,
}: {
  locale: EditorComparisonLocale;
  value: EditorComparisonCell;
}) {
  return (
    <>
      <StatusPill locale={locale} value={value} />
      {value.subline && (
        <span className="mt-1 block text-xs text-muted-foreground sm:whitespace-nowrap">
          {value.subline[locale]}
        </span>
      )}
    </>
  );
}

export function EditorMythsComparison({
  locale = 'en',
}: {
  locale?: EditorComparisonLocale;
}) {
  const t = COMPARISON_COPY[locale];

  return (
    <div
      className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2"
      data-editor-comparison="myths"
    >
      {EDITOR_MYTHS.map((myth) => (
        <div
          key={myth.href}
          className="flex flex-col overflow-hidden rounded-xl border bg-card"
        >
          <div className="flex items-start gap-2.5 border-b border-border/60 bg-muted/30 px-4 py-3">
            <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <XIcon aria-hidden className="size-2.5" strokeWidth={3} />
            </span>
            <p className="text-sm leading-5 text-pretty text-muted-foreground">
              <span className="sr-only">{t.outdated}: </span>
              <s className="decoration-muted-foreground/50">
                {myth.claim[locale]}
              </s>
            </p>
          </div>
          <div className="flex flex-1 flex-col gap-3 px-4 py-4">
            <div className="flex items-start gap-2.5">
              <span className="mt-[3px] inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400">
                <CheckIcon aria-hidden className="size-2.5" strokeWidth={3} />
              </span>
              <p className="text-sm leading-relaxed text-pretty text-foreground">
                {myth.fact[locale]}
              </p>
            </div>
            <Link
              className="group mt-auto ml-6.5 inline-flex items-center gap-1 self-start text-sm font-medium text-emerald-700 underline-offset-4 hover:underline dark:text-emerald-400"
              href={{ pathname: localizeDocsHref(myth.href, locale) }}
            >
              {t.read} {myth.linkLabel[locale]}
              <ArrowRightIcon
                aria-hidden
                className="size-3.5 transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          </div>
        </div>
      ))}
    </div>
  );
}

'use client';

import Link from 'next/link';
import * as React from 'react';

import {
  EDITOR_COMPARISON_FILTERS,
  type EditorComparisonGroup,
  type EditorComparisonLocale,
  type EditorId,
  getEditorName,
} from '@/lib/editor-comparison';
import { cn } from '@/lib/utils';

import {
  COMPARISON_COPY,
  ScrollFade,
  setComparisonView,
  StatusPill,
  toDocsLinkHref,
  ToneLegend,
  useComparisonView,
} from './editor-comparison-primitives';

const PLATE_COLUMN =
  'border-x border-x-emerald-500/30 bg-card bg-linear-to-r from-emerald-50/90 to-emerald-50/90 px-1 text-center md:sticky md:left-(--cap-w) md:px-1.5 md:shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] dark:from-emerald-950/50 dark:to-emerald-950/50';

const CAPABILITY_COLUMN =
  'bg-card pr-1.5 pl-3 md:sticky md:left-0 md:w-(--cap-w) md:min-w-(--cap-w)';

export function ComparisonMatrixTable({
  dataName,
  groups,
  locale,
}: {
  dataName: string;
  groups: readonly EditorComparisonGroup[];
  locale: EditorComparisonLocale;
}) {
  const t = COMPARISON_COPY[locale];
  const { competitorId, filter } = useComparisonView();

  return (
    <div className="mt-6 flex flex-col gap-3" data-editor-comparison={dataName}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          aria-label={t.filter}
          className="flex w-full items-center rounded-lg border bg-muted/40 p-1 sm:w-auto"
          role="group"
        >
          {EDITOR_COMPARISON_FILTERS.map((item) => (
            <button
              key={item.id}
              aria-pressed={filter.id === item.id}
              className={cn(
                'extend-touch-target flex-auto rounded-md px-2 py-1 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-2.5',
                filter.id === item.id
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              type="button"
              onClick={() => {
                setComparisonView({ filterId: item.id });
              }}
            >
              {item.label[locale]}
            </button>
          ))}
        </div>
        <CompetitorPicker
          key={filter.id}
          competitorId={competitorId}
          editors={filter.editors}
          locale={locale}
        />
        <ToneLegend locale={locale} />
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card md:hidden">
        <MatrixTable editors={[competitorId]} groups={groups} locale={locale} />
      </div>
      <ScrollFade
        key={filter.id}
        className="hidden md:block"
        hint={t.scrollHint}
      >
        <MatrixTable editors={filter.editors} groups={groups} locale={locale} />
      </ScrollFade>
    </div>
  );
}

function CompetitorPicker({
  competitorId,
  editors,
  locale,
}: {
  competitorId: EditorId;
  editors: readonly EditorId[];
  locale: EditorComparisonLocale;
}) {
  const t = COMPARISON_COPY[locale];
  const stripRef = React.useRef<HTMLDivElement>(null);

  // The other matrix can change the selection while its pill is off-screen here.
  React.useEffect(() => {
    const strip = stripRef.current;
    const pill = strip?.querySelector<HTMLElement>(
      `[data-editor="${competitorId}"]`
    );

    if (!strip || !pill) return;

    strip.scrollTo({
      left: pill.offsetLeft - (strip.clientWidth - pill.offsetWidth) / 2,
    });
  }, [competitorId]);

  return (
    <div className="-mr-4 flex w-[calc(100%+1rem)] items-center gap-0.5 md:hidden">
      <span aria-hidden className="shrink-0 text-xs text-muted-foreground">
        {t.versus}
      </span>
      <div
        ref={stripRef}
        aria-label={t.compareWith}
        className="relative -my-2 no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain [mask-image:linear-gradient(to_right,transparent,black_0.5rem,black_calc(100%-2rem),transparent)] py-2 pr-8 pl-2 motion-safe:scroll-smooth"
        role="group"
      >
        {editors.map((id) => (
          <button
            key={id}
            aria-pressed={id === competitorId}
            className={cn(
              'extend-touch-target shrink-0 rounded-full border px-3 py-1 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              id === competitorId
                ? 'border-transparent bg-primary text-primary-foreground'
                : 'bg-background text-muted-foreground hover:text-foreground'
            )}
            data-editor={id}
            type="button"
            onClick={() => {
              setComparisonView({ competitorId: id });
            }}
          >
            {getEditorName(id)}
          </button>
        ))}
      </div>
    </div>
  );
}

function MatrixTable({
  editors,
  groups,
  locale,
}: {
  editors: readonly EditorId[];
  groups: readonly EditorComparisonGroup[];
  locale: EditorComparisonLocale;
}) {
  const t = COMPARISON_COPY[locale];

  return (
    <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm [--cap-w:168px] md:table-auto">
      <thead>
        <tr>
          <th
            className={cn(
              'border-b py-2.5 text-xs font-medium text-muted-foreground md:z-20',
              CAPABILITY_COLUMN
            )}
            scope="col"
          >
            {t.capability}
          </th>
          <th
            className={cn(
              'w-[29%] border-b py-2.5 min-[375px]:w-26.5 sm:w-[28%] md:z-20 md:w-auto',
              PLATE_COLUMN
            )}
            scope="col"
          >
            <span className="inline-flex items-center rounded-md bg-emerald-700 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white dark:bg-emerald-500 dark:text-emerald-950">
              Plate
            </span>
          </th>
          {editors.map((id) => (
            <th
              key={id}
              className="w-[37%] border-b px-1 py-2.5 text-center text-xs font-semibold whitespace-nowrap text-foreground min-[375px]:w-35.5 sm:w-[32%] md:w-auto md:px-1.5"
              scope="col"
            >
              {getEditorName(id)}
            </th>
          ))}
        </tr>
      </thead>
      {groups.map((group) => (
        <tbody key={group.id}>
          {groups.length > 1 && (
            <tr>
              <th
                className="border-b bg-muted/50 p-0 text-left"
                colSpan={editors.length + 2}
                scope="colgroup"
              >
                <span className="sticky left-0 inline-block px-3 py-1.5 font-mono text-xs font-medium tracking-wider whitespace-nowrap text-muted-foreground uppercase">
                  {group.label[locale]}
                </span>
              </th>
            </tr>
          )}
          {group.rows.map((row, index) => {
            const last = index === group.rows.length - 1;

            return (
              <tr key={row.id}>
                <th
                  className={cn(
                    'py-2 text-[13px] leading-snug font-medium text-foreground md:z-10',
                    CAPABILITY_COLUMN,
                    !last && 'border-b border-b-border/60'
                  )}
                  scope="row"
                >
                  {row.href ? (
                    <Link
                      className="underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
                      href={toDocsLinkHref(row.href, locale)}
                    >
                      {row.label[locale]}
                    </Link>
                  ) : (
                    row.label[locale]
                  )}
                </th>
                <td
                  className={cn(
                    'py-2 md:z-10',
                    PLATE_COLUMN,
                    !last && 'border-b border-b-emerald-500/15'
                  )}
                >
                  <StatusPill locale={locale} value={row.cells.plate} />
                </td>
                {editors.map((id) => (
                  <td
                    key={id}
                    className={cn(
                      'overflow-clip px-1 py-2 text-center md:px-1.5',
                      !last && 'border-b border-border/60'
                    )}
                  >
                    <StatusPill locale={locale} value={row.cells[id]} />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}

'use client';

import Link from 'next/link';

import {
  EDITOR_COMPARISON_FILTERS,
  type EditorComparisonGroup,
  type EditorComparisonLocale,
  getEditorName,
} from '@/lib/editor-comparison';
import { cn } from '@/lib/utils';

import {
  COMPARISON_COPY,
  COMPARISON_STICKY_EDGE,
  ScrollFade,
  setSharedComparisonFilter,
  StatusPill,
  toDocsLinkHref,
  ToneLegend,
  useComparisonFilter,
} from './editor-comparison-primitives';

const PLATE_TINT =
  'bg-card bg-linear-to-r from-emerald-50/90 to-emerald-50/90 dark:from-emerald-950/50 dark:to-emerald-950/50';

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
  const filterId = useComparisonFilter();
  const filter =
    EDITOR_COMPARISON_FILTERS.find((item) => item.id === filterId) ??
    EDITOR_COMPARISON_FILTERS[0];
  const columnCount = filter.editors.length + 2;
  const showGroupHeaders = groups.length > 1;
  const scrollHint =
    filter.id === 'all'
      ? t.scrollHint
      : filter.editors.map(getEditorName).join(locale === 'cn' ? '、' : ', ');

  return (
    <div
      className="mt-6 flex flex-col gap-1.5"
      data-editor-comparison={dataName}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          aria-label={t.filter}
          className="inline-flex items-center rounded-lg border bg-muted/40 p-1"
          role="group"
        >
          {EDITOR_COMPARISON_FILTERS.map((item) => (
            <button
              key={item.id}
              aria-pressed={filterId === item.id}
              className={cn(
                'rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap transition-colors',
                filterId === item.id
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              type="button"
              onClick={() => {
                setSharedComparisonFilter(item.id);
              }}
            >
              {item.label[locale]}
            </button>
          ))}
        </div>
        <ToneLegend locale={locale} />
      </div>

      <ScrollFade
        hint={scrollHint}
        resetKey={filter.id}
        scrollClassName="relative overflow-x-auto rounded-xl border bg-card [--cap-w:116px] sm:[--cap-w:184px]"
      >
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead>
            <tr>
              <th
                className={cn(
                  'sticky left-0 z-20 w-(--cap-w) min-w-(--cap-w) border-b bg-card px-3 py-2.5 text-xs font-medium text-muted-foreground',
                  COMPARISON_STICKY_EDGE
                )}
                scope="col"
              >
                {t.capability}
              </th>
              <th
                className={cn(
                  'min-w-[96px] border-r border-b border-r-emerald-500/30 px-1.5 py-2.5 text-center sm:px-2 md:sticky md:left-(--cap-w) md:z-20 md:border-x md:border-x-emerald-500/30 md:shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)]',
                  PLATE_TINT
                )}
                scope="col"
              >
                <span className="inline-flex items-center rounded-md bg-emerald-700 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white dark:bg-emerald-500 dark:text-emerald-950">
                  Plate
                </span>
              </th>
              {filter.editors.map((id) => (
                <th
                  key={id}
                  className="min-w-[88px] border-b px-1.5 py-2.5 text-center text-xs font-semibold whitespace-nowrap text-foreground sm:px-2"
                  scope="col"
                >
                  {getEditorName(id)}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.id}>
              {showGroupHeaders && (
                <tr>
                  <th
                    className="border-b bg-muted/50 p-0 text-left"
                    colSpan={columnCount}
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
                        'sticky left-0 z-10 w-(--cap-w) min-w-(--cap-w) bg-card px-3 py-2 text-[13px] leading-snug font-medium text-foreground',
                        COMPARISON_STICKY_EDGE,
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
                        'border-r border-r-emerald-500/30 px-1.5 py-2 text-center sm:px-2 md:sticky md:left-(--cap-w) md:z-10 md:border-x md:border-x-emerald-500/30 md:shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)]',
                        PLATE_TINT,
                        !last && 'border-b border-b-emerald-500/15'
                      )}
                    >
                      <StatusPill locale={locale} value={row.cells.plate} />
                    </td>
                    {filter.editors.map((id) => (
                      <td
                        key={id}
                        className={cn(
                          'px-1.5 py-2 text-center sm:px-2',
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
      </ScrollFade>
    </div>
  );
}

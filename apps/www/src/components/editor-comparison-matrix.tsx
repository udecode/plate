'use client';

import Link from 'next/link';
import * as React from 'react';

import { useRailOverflow } from '@/hooks/use-rail-overflow';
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
  setComparisonView,
  StatusPill,
  toDocsLinkHref,
  ToneLegend,
  useComparisonView,
} from './editor-comparison-primitives';
import { ScrollFade } from './editor-comparison-scroll-fade';

const PLATE_COLUMN =
  'border-x border-x-emerald-500/30 bg-card bg-linear-to-r from-emerald-50/90 to-emerald-50/90 px-1 text-center md:sticky md:left-(--cap-w) md:w-(--plate-w) md:min-w-(--plate-w) md:max-w-(--plate-w) md:px-1 md:shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] dark:from-emerald-950/50 dark:to-emerald-950/50';

const CAPABILITY_COLUMN =
  'bg-card pr-2 pl-3 md:sticky md:left-0 md:w-(--cap-w) md:min-w-(--cap-w) md:max-w-(--cap-w) md:pr-2.5';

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
  const { allEditors, competitorId, filter } = useComparisonView();

  return (
    <div className="mt-6 flex flex-col gap-3" data-editor-comparison={dataName}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          aria-label={t.filter}
          className="hidden items-center rounded-lg border bg-muted/40 p-1 md:flex"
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
          competitorId={competitorId}
          editors={allEditors}
          locale={locale}
        />
        <ToneLegend
          className="hidden md:flex md:flex-wrap md:gap-x-3"
          locale={locale}
        />
      </div>

      <div className="md:hidden">
        <div
          aria-hidden="true"
          className="sticky top-(--header-height) z-20 bg-background"
        >
          <div className="rounded-t-xl border border-b-0 bg-card">
            <div className="overflow-hidden rounded-t-[calc(var(--radius-xl)-1px)]">
              <MatrixHeaderTable editors={[competitorId]} locale={locale} />
            </div>
          </div>
        </div>
        <div className="overflow-x-auto rounded-b-xl border border-t-0 bg-card">
          <MatrixTable
            editors={[competitorId]}
            groups={groups}
            hideHeader
            locale={locale}
          />
        </div>
      </div>
      <ToneLegend
        className="grid w-fit grid-cols-2 sm:flex sm:flex-wrap sm:gap-x-3 md:hidden"
        locale={locale}
      />
      <ScrollFade
        key={filter.id}
        className="hidden md:block"
        hint={t.scrollHint}
        leftHint={t.scrollLeftHint}
        stickyHeader={
          <MatrixHeaderTable editors={filter.editors} locale={locale} />
        }
      >
        <MatrixTable
          editors={filter.editors}
          groups={groups}
          hideHeader
          locale={locale}
        />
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
  const overflow = useRailOverflow(stripRef);

  // Sync scroll when the other matrix changes selection, snapping to a whole pill.
  React.useEffect(() => {
    const strip = stripRef.current;
    const pill = strip?.querySelector<HTMLElement>(
      `[data-editor="${competitorId}"]`
    );

    if (!strip || !pill) return;

    if (competitorId === editors[0]) {
      strip.scrollTo({ left: 0 });

      return;
    }

    const paddingLeft =
      Number.parseFloat(getComputedStyle(strip).paddingLeft) || 0;
    const ideal = Math.max(
      0,
      pill.offsetLeft - (strip.clientWidth - pill.offsetWidth) / 2
    );
    const pills = [...strip.querySelectorAll<HTMLElement>('[data-editor]')];
    const anchor =
      pills.find((item) => item.offsetLeft - paddingLeft >= ideal) ?? pill;

    strip.scrollTo({ left: Math.max(0, anchor.offsetLeft - paddingLeft) });
  }, [competitorId, editors]);

  return (
    <div
      ref={stripRef}
      aria-label={t.compareWith}
      className="-mx-4 -my-2 no-scrollbar flex w-[calc(100%+2rem)] items-center gap-1.5 overflow-x-auto overscroll-x-contain px-4 py-2 data-[overflow=both]:mask-[linear-gradient(to_right,transparent,#000_1rem,#000_calc(100%-3rem),transparent)] data-[overflow=left]:mask-[linear-gradient(to_right,transparent,#000_1rem)] data-[overflow=right]:mask-[linear-gradient(to_right,#000_calc(100%-3rem),transparent)] motion-safe:scroll-smooth md:hidden"
      data-overflow={overflow}
      role="group"
    >
      <span
        aria-hidden
        className="mr-0.5 shrink-0 text-xs text-muted-foreground"
      >
        {t.versus}
      </span>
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
  );
}

const MATRIX_TABLE_CLASS =
  'w-full table-fixed border-separate border-spacing-0 text-left text-sm [--cap-w:160px] [--col-w:calc((100cqw-var(--cap-w)-var(--plate-w))/min(var(--cols),var(--fit)))] [--fit:3] [--plate-w:100px] md:w-[calc(var(--cap-w)+var(--plate-w)+var(--col-w)*var(--cols))] @min-[748px]:[--fit:4] @min-[870px]:[--fit:5] @min-[992px]:[--fit:6]';

function MatrixColGroup({ editors }: { editors: readonly EditorId[] }) {
  return (
    <colgroup>
      <col className="md:w-(--cap-w)" />
      <col className="w-[29%] min-[375px]:w-26.5 sm:w-[28%] md:w-(--plate-w)" />
      {editors.map((id) => (
        <col
          key={id}
          className="w-[37%] min-[375px]:w-33.5 sm:w-[32%] md:w-(--col-w)"
        />
      ))}
    </colgroup>
  );
}

function MatrixHeaderRow({
  editors,
  locale,
}: {
  editors: readonly EditorId[];
  locale: EditorComparisonLocale;
}) {
  const t = COMPARISON_COPY[locale];

  return (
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
      <th className={cn('border-b py-2.5 md:z-20', PLATE_COLUMN)} scope="col">
        <span className="inline-flex items-center rounded-md bg-emerald-700 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white dark:bg-emerald-500 dark:text-emerald-950">
          Plate
        </span>
      </th>
      {editors.map((id) => (
        <th
          key={id}
          className="border-b px-1 py-2.5 text-center text-xs font-semibold whitespace-nowrap text-foreground md:snap-start"
          scope="col"
        >
          {getEditorName(id)}
        </th>
      ))}
    </tr>
  );
}

function MatrixHeaderTable({
  editors,
  locale,
}: {
  editors: readonly EditorId[];
  locale: EditorComparisonLocale;
}) {
  return (
    <table
      className={MATRIX_TABLE_CLASS}
      style={{ '--cols': editors.length } as React.CSSProperties}
    >
      <MatrixColGroup editors={editors} />
      <thead>
        <MatrixHeaderRow editors={editors} locale={locale} />
      </thead>
    </table>
  );
}

function MatrixTable({
  editors,
  groups,
  hideHeader = false,
  locale,
}: {
  editors: readonly EditorId[];
  groups: readonly EditorComparisonGroup[];
  hideHeader?: boolean;
  locale: EditorComparisonLocale;
}) {
  return (
    <table
      className={MATRIX_TABLE_CLASS}
      style={{ '--cols': editors.length } as React.CSSProperties}
    >
      <MatrixColGroup editors={editors} />
      <thead className={hideHeader ? 'sr-only' : undefined}>
        <MatrixHeaderRow editors={editors} locale={locale} />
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
                    'py-2 text-[13px] leading-snug font-medium text-pretty text-foreground md:z-10',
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
                      'overflow-clip px-1 py-2 text-center md:px-1',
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

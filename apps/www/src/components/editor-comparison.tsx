'use client';

import {
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  LockIcon,
  MinusIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  EDITOR_COMPARISON_FILTERS,
  EDITOR_COMPARISON_GROUPS,
  EDITOR_COMPARISON_TONES,
  EDITOR_MYTHS,
  EDITOR_PRICING_COLUMNS,
  EDITOR_PRICING_ROWS,
  EDITOR_WORKSPACE_COMPARISON_GROUP,
  type EditorComparisonCell,
  type EditorComparisonFilterId,
  type EditorComparisonGroup,
  type EditorComparisonLocale,
  type EditorComparisonTone,
  getEditorName,
  localizeDocsHref,
  localizeEditorComparisonLabel,
} from '@/lib/editor-comparison';
import { cn } from '@/lib/utils';

const COPY = {
  cn: {
    capability: '能力',
    editor: '编辑器',
    filter: '筛选对比编辑器',
    outdated: '过时说法',
    read: '阅读',
    scrollHint: '向右滑动对比全部',
  },
  en: {
    capability: 'Capability',
    editor: 'Editor',
    filter: 'Filter compared editors',
    outdated: 'Outdated claim',
    read: 'Read',
    scrollHint: 'Scroll to compare all',
  },
} as const;

const STICKY_EDGE =
  'border-r border-r-border/60 shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] md:border-r-0 md:shadow-none';

const TONE_PILL: Record<Exclude<EditorComparisonTone, 'no'>, string> = {
  paid: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-400',
  partial:
    'border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-400',
  yes: 'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
};

const TONE_ICON = {
  paid: LockIcon,
  partial: CircleAlertIcon,
  yes: CheckIcon,
} as const;

const PLATE_TINT =
  'bg-card bg-linear-to-r from-emerald-50/90 to-emerald-50/90 dark:from-emerald-950/50 dark:to-emerald-950/50';

function StatusPill({
  locale,
  value,
}: {
  locale: EditorComparisonLocale;
  value: EditorComparisonCell;
}) {
  const note = value.note?.[locale];

  if (value.tone === 'no') {
    const label = EDITOR_COMPARISON_TONES.find((item) => item.tone === 'no')
      ?.label[locale];

    return (
      <span
        className="relative inline-flex align-middle text-muted-foreground/50"
        title={label}
      >
        <MinusIcon aria-hidden className="size-4" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }

  const Icon = TONE_ICON[value.tone];
  const pillClassName = cn(
    'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 align-middle text-xs leading-4 sm:px-2 font-medium whitespace-nowrap',
    TONE_PILL[value.tone],
    note &&
      'cursor-pointer underline decoration-current/40 decoration-dotted underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
  );
  const pillContent = (
    <>
      <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2.5} />
      {localizeEditorComparisonLabel(value.label, locale)}
    </>
  );

  if (!note) {
    return <span className={pillClassName}>{pillContent}</span>;
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className={pillClassName} title={note} type="button">
          {pillContent}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-64 max-w-[calc(100vw-2rem)] p-3 text-left text-xs leading-relaxed text-foreground"
        collisionPadding={16}
        sideOffset={6}
      >
        {note}
      </PopoverContent>
    </Popover>
  );
}

function ToneLegend({ locale }: { locale: EditorComparisonLocale }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      {EDITOR_COMPARISON_TONES.map((item) => {
        if (item.tone === 'no') {
          return (
            <li key={item.tone} className="inline-flex items-center gap-1.5">
              <span className="inline-flex size-4 items-center justify-center text-muted-foreground/60">
                <MinusIcon aria-hidden className="size-3.5" />
              </span>
              {item.label[locale]}
            </li>
          );
        }

        const Icon = TONE_ICON[item.tone];

        return (
          <li key={item.tone} className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                'inline-flex size-4 items-center justify-center rounded-full border',
                TONE_PILL[item.tone]
              )}
            >
              <Icon aria-hidden className="size-2.5" strokeWidth={3} />
            </span>
            {item.label[locale]}
          </li>
        );
      })}
    </ul>
  );
}

function ScrollFade({
  children,
  className,
  hint,
  reserveHintSpace = false,
  resetKey,
  scrollClassName,
  ...dataProps
}: {
  children: React.ReactNode;
  hint: string;
  scrollClassName: string;
  className?: string;
  reserveHintSpace?: boolean;
  resetKey?: string;
  'data-editor-comparison'?: string;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = React.useState({
    atEnd: true,
    scrollable: false,
  });

  const measure = React.useCallback(() => {
    const el = scrollRef.current;

    if (!el) return;

    const scrollable = el.scrollWidth - el.clientWidth > 1;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;

    setOverflow((prev) =>
      prev.scrollable === scrollable && prev.atEnd === atEnd
        ? prev
        : { atEnd, scrollable }
    );
  }, []);

  React.useEffect(() => {
    const el = scrollRef.current;
    const observer = new ResizeObserver(measure);

    measure();

    if (el) observer.observe(el);
    if (el?.firstElementChild) observer.observe(el.firstElementChild);

    return () => {
      observer.disconnect();
    };
  }, [measure]);

  React.useEffect(() => {
    if (resetKey === undefined) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = 0;
    measure();
  }, [measure, resetKey]);

  const showCue = overflow.scrollable && !overflow.atEnd;
  const renderHint = reserveHintSpace || overflow.scrollable;

  const handleScrollRight = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({
      behavior: 'smooth',
      left: Math.max(240, Math.round(el.clientWidth * 0.7)),
    });
  }, []);

  return (
    <div className={cn('min-w-0', className)} {...dataProps}>
      {renderHint && (
        <div
          aria-hidden={!showCue || undefined}
          className="mb-1.5 flex justify-end"
        >
          <button
            className={cn(
              'inline-flex items-center gap-1 text-right text-xs text-muted-foreground transition-opacity hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              showCue
                ? 'cursor-pointer'
                : 'pointer-events-none invisible opacity-0'
            )}
            disabled={!showCue}
            tabIndex={showCue ? 0 : -1}
            type="button"
            onClick={handleScrollRight}
          >
            <span className="min-w-0">{hint}</span>
            <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
          </button>
        </div>
      )}
      <div className="relative">
        <div ref={scrollRef} className={scrollClassName} onScroll={measure}>
          {children}
        </div>
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-px right-px w-7 rounded-r-[11px] sm:w-12 bg-linear-to-l from-card to-transparent transition-opacity',
            showCue ? 'opacity-100' : 'opacity-0'
          )}
        />
      </div>
    </div>
  );
}

function toDocsLinkHref(href: string, locale: EditorComparisonLocale) {
  const [pathname, hash] = localizeDocsHref(href, locale).split('#', 2);
  return hash ? { hash, pathname } : { pathname };
}

let sharedFilterId: EditorComparisonFilterId = 'all';
const filterListeners = new Set<() => void>();

function subscribeComparisonFilter(listener: () => void) {
  filterListeners.add(listener);
  return () => {
    filterListeners.delete(listener);
  };
}

function getComparisonFilterSnapshot() {
  return sharedFilterId;
}

function getServerComparisonFilterSnapshot(): EditorComparisonFilterId {
  return 'all';
}

function setSharedComparisonFilter(next: EditorComparisonFilterId) {
  if (sharedFilterId === next) return;
  sharedFilterId = next;
  for (const listener of filterListeners) listener();
}

function ComparisonMatrixTable({
  dataName,
  groups,
  locale,
}: {
  dataName: string;
  groups: readonly EditorComparisonGroup[];
  locale: EditorComparisonLocale;
}) {
  const t = COPY[locale];
  const filterId = React.useSyncExternalStore(
    subscribeComparisonFilter,
    getComparisonFilterSnapshot,
    getServerComparisonFilterSnapshot
  );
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
        reserveHintSpace
        resetKey={filter.id}
        scrollClassName="relative overflow-x-auto rounded-xl border bg-card [--cap-w:116px] sm:[--cap-w:184px]"
      >
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead>
            <tr>
              <th
                className={cn(
                  'sticky left-0 z-20 w-(--cap-w) min-w-(--cap-w) border-b bg-card px-3 py-2.5 text-xs font-medium text-muted-foreground',
                  STICKY_EDGE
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
                        STICKY_EDGE,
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
  const t = COPY[locale];

  return (
    <ScrollFade
      className="mt-6"
      data-editor-comparison="pricing"
      hint={t.scrollHint}
      scrollClassName="relative overflow-x-auto rounded-xl border bg-card"
    >
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left text-sm">
        <thead>
          <tr className="bg-muted/40">
            <th
              className={cn(
                'sticky left-0 z-20 border-b bg-card bg-linear-to-r from-muted/40 to-muted/40 px-3 py-2.5 text-xs font-medium text-muted-foreground sm:px-4',
                STICKY_EDGE
              )}
              scope="col"
            >
              {t.editor}
            </th>
            {EDITOR_PRICING_COLUMNS.map((column) => (
              <th
                key={column.id}
                className="border-b px-3 py-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground"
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
                    'sticky left-0 z-10 bg-card px-3 py-2.5 font-semibold whitespace-nowrap text-foreground sm:px-4',
                    STICKY_EDGE,
                    isPlate &&
                      'bg-linear-to-r from-emerald-50/70 to-emerald-50/70 text-emerald-800 before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-emerald-500 dark:from-emerald-950/35 dark:to-emerald-950/35 dark:text-emerald-300',
                    !last && 'border-b border-b-border/60'
                  )}
                  scope="row"
                >
                  {getEditorName(row.editor)}
                </th>
                {EDITOR_PRICING_COLUMNS.map(({ id }) => {
                  const value = row[id];
                  return (
                    <td
                      key={id}
                      className={cn(
                        'px-3 py-2.5',
                        !last && 'border-b border-border/60'
                      )}
                    >
                      <StatusPill locale={locale} value={value} />
                      {value.subline && (
                        <span className="mt-1 block text-xs whitespace-nowrap text-muted-foreground">
                          {value.subline[locale]}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollFade>
  );
}

export function EditorMythsComparison({
  locale = 'en',
}: {
  locale?: EditorComparisonLocale;
}) {
  const t = COPY[locale];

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

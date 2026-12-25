'use client';

import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  LockIcon,
  MinusIcon,
} from 'lucide-react';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  EDITOR_COMPARISON_FILTERS,
  EDITOR_COMPARISON_TONES,
  type EditorComparisonCell,
  type EditorComparisonFilterId,
  type EditorComparisonLocale,
  type EditorComparisonTone,
  type EditorId,
  localizeDocsHref,
  localizeEditorComparisonLabel,
} from '@/lib/editor-comparison';
import { cn } from '@/lib/utils';

export const COMPARISON_COPY = {
  cn: {
    capability: '能力',
    compareWith: '选择与 Plate 对比的编辑器',
    editor: '编辑器',
    filter: '筛选对比编辑器',
    outdated: '过时说法',
    read: '阅读',
    scrollHint: '向右滑动对比更多',
    scrollLeftHint: '向左滑动对比更多',
    versus: 'Plate 对比',
  },
  en: {
    capability: 'Capability',
    compareWith: 'Choose the editor to compare with Plate',
    editor: 'Editor',
    filter: 'Filter compared editors',
    outdated: 'Outdated claim',
    read: 'Read',
    scrollHint: 'Scroll right to compare more editors',
    scrollLeftHint: 'Scroll left to compare earlier editors',
    versus: 'Plate vs',
  },
} as const;

const TONE_PILL: Record<Exclude<EditorComparisonTone, 'no'>, string> = {
  paid: 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400',
  partial:
    'border-amber-500/30 bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  yes: 'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
};

const TONE_ICON = {
  paid: LockIcon,
  partial: CircleAlertIcon,
  yes: CheckIcon,
} as const;

export function StatusPill({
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
    'inline-flex items-center gap-0.5 rounded-full border px-[5px] py-0.5 align-middle text-xs leading-4 font-medium whitespace-nowrap max-[375px]:whitespace-normal md:text-[11px]',
    TONE_PILL[value.tone],
    note &&
      'extend-touch-target cursor-pointer underline decoration-current/40 decoration-dotted underline-offset-2 transition-colors outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:decoration-current'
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

export function ToneLegend({
  className,
  locale,
}: {
  locale: EditorComparisonLocale;
  className?: string;
}) {
  return (
    <ul
      className={cn(
        'items-center gap-x-6 gap-y-1.5 text-xs text-muted-foreground',
        className
      )}
    >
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

function getScrollColumns(el: HTMLDivElement) {
  let stickyWidth = 0;
  const columns: Array<{ left: number; right: number }> = [];

  for (const th of el.querySelectorAll<HTMLTableCellElement>(
    'thead > tr:first-child > th'
  )) {
    if (getComputedStyle(th).position === 'sticky') {
      stickyWidth += th.offsetWidth;
    } else {
      columns.push({
        left: th.offsetLeft,
        right: th.offsetLeft + th.offsetWidth,
      });
    }
  }

  return { columns, stickyWidth };
}

export function ScrollFade({
  children,
  className,
  equalColumns = false,
  hint,
  leftHint,
}: {
  children: React.ReactNode;
  hint: string;
  leftHint: string;
  className?: string;
  equalColumns?: boolean;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [{ canScrollLeft, canScrollRight, stickyWidth }, setScrollState] =
    React.useState({
      canScrollLeft: false,
      canScrollRight: false,
      stickyWidth: 0,
    });

  const measure = React.useCallback(() => {
    const el = scrollRef.current;

    if (!el) return;

    const { columns, stickyWidth: nextStickyWidth } = getScrollColumns(el);

    if (equalColumns && columns.length > 0) {
      const trackWidth = el.clientWidth - nextStickyWidth;

      if (trackWidth > 0) {
        const visibleCount = Math.max(
          2,
          Math.min(columns.length, Math.floor(trackWidth / 120))
        );
        el.style.setProperty('--col-w', `${trackWidth / visibleCount}px`);
      }
    }

    el.style.scrollPaddingLeft =
      nextStickyWidth > 0 ? `${nextStickyWidth}px` : '';

    const nextLeft = el.scrollLeft > 1;
    const nextRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 1;

    setScrollState((prev) =>
      prev.canScrollLeft === nextLeft &&
      prev.canScrollRight === nextRight &&
      prev.stickyWidth === nextStickyWidth
        ? prev
        : {
            canScrollLeft: nextLeft,
            canScrollRight: nextRight,
            stickyWidth: nextStickyWidth,
          }
    );
  }, [equalColumns]);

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

  const scrollStep = (direction: -1 | 1) => {
    const el = scrollRef.current;

    if (!el) return;

    const { columns, stickyWidth: currentSticky } = getScrollColumns(el);
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const trackWidth = Math.max(200, el.clientWidth - currentSticky);

    if (direction === 1) {
      const nextCol = columns.find(
        (col) => col.right > el.scrollLeft + el.clientWidth + 2
      );
      const fallback = el.scrollLeft + trackWidth;
      const candidate = nextCol ? nextCol.left - currentSticky : fallback;

      el.scrollTo({
        left: Math.min(
          maxScroll,
          candidate > el.scrollLeft + 2 ? candidate : fallback
        ),
      });

      return;
    }

    const hiddenCol = [...columns]
      .reverse()
      .find((col) => col.left < el.scrollLeft + currentSticky - 2);
    let target = Math.max(0, el.scrollLeft - trackWidth);

    if (hiddenCol) {
      const pageStart =
        columns.find((col) => col.left >= hiddenCol.right - trackWidth - 2) ??
        hiddenCol;
      const snapped = Math.max(0, pageStart.left - currentSticky);

      target =
        snapped < el.scrollLeft - 2
          ? snapped
          : Math.max(0, hiddenCol.left - currentSticky);
    }

    el.scrollTo({ left: target });
  };

  const arrowBtn =
    'extend-touch-target flex size-6 cursor-pointer items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

  return (
    <div className={cn('relative min-w-0', className)}>
      <div
        ref={scrollRef}
        className={cn(
          'relative overflow-x-auto rounded-xl border bg-card motion-safe:scroll-smooth',
          stickyWidth > 0 && 'snap-x snap-mandatory'
        )}
        style={stickyWidth > 0 ? { scrollPaddingLeft: stickyWidth } : undefined}
        onScroll={measure}
      >
        {children}
      </div>
      {canScrollLeft && (
        <button
          aria-label={leftHint}
          className={cn(arrowBtn, 'absolute top-2 z-30 -translate-x-1/2')}
          style={{ left: stickyWidth }}
          title={leftHint}
          type="button"
          onClick={() => scrollStep(-1)}
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
        </button>
      )}
      {canScrollRight && (
        <button
          aria-label={hint}
          className={cn(
            arrowBtn,
            'absolute top-2 right-0 z-30 translate-x-1/2'
          )}
          title={hint}
          type="button"
          onClick={() => scrollStep(1)}
        >
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export function toDocsLinkHref(href: string, locale: EditorComparisonLocale) {
  const [pathname, hash] = localizeDocsHref(href, locale).split('#', 2);

  return hash ? { hash, pathname } : { pathname };
}

type ComparisonView = {
  competitorId: EditorId;
  filterId: EditorComparisonFilterId;
};

const DEFAULT_VIEW: ComparisonView = {
  competitorId: 'tiptap',
  filterId: 'all',
};
let sharedView = DEFAULT_VIEW;
const viewListeners = new Set<() => void>();
const subscribeView = (listener: () => void) => {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
};

/** Every matrix on the page shows the same editors, so they share one view. */
export function useComparisonView() {
  const view = React.useSyncExternalStore(
    subscribeView,
    () => sharedView,
    () => DEFAULT_VIEW
  );
  const filter =
    EDITOR_COMPARISON_FILTERS.find((item) => item.id === view.filterId) ??
    EDITOR_COMPARISON_FILTERS[0];
  const allEditors = EDITOR_COMPARISON_FILTERS[0].editors;
  const competitorId = allEditors.includes(view.competitorId)
    ? view.competitorId
    : allEditors[0];

  return { allEditors, competitorId, filter };
}

export function setComparisonView(patch: Partial<ComparisonView>) {
  sharedView = { ...sharedView, ...patch };
  for (const listener of viewListeners) listener();
}

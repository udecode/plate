'use client';

import {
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
  EDITOR_COMPARISON_TONES,
  type EditorComparisonCell,
  type EditorComparisonFilterId,
  type EditorComparisonLocale,
  type EditorComparisonTone,
  localizeDocsHref,
  localizeEditorComparisonLabel,
} from '@/lib/editor-comparison';
import { cn } from '@/lib/utils';

export const COMPARISON_COPY = {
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

export const COMPARISON_STICKY_EDGE =
  'border-r border-r-border/60 shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] md:border-r-0 md:shadow-none';

const TONE_PILL: Record<Exclude<EditorComparisonTone, 'no'>, string> = {
  paid: 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400',
  partial:
    'border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-400',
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
    'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 align-middle text-xs leading-4 font-medium whitespace-nowrap sm:px-2',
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

export function ToneLegend({ locale }: { locale: EditorComparisonLocale }) {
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

/** Keeps the hint row in flow while hidden, so measuring never moves the table. */
export function ScrollFade({
  children,
  className,
  hint,
  resetKey,
  scrollClassName,
  ...dataProps
}: {
  children: React.ReactNode;
  hint: string;
  scrollClassName: string;
  className?: string;
  resetKey?: string;
  'data-editor-comparison'?: string;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [showCue, setShowCue] = React.useState(false);

  const measure = React.useCallback(() => {
    const el = scrollRef.current;

    if (el) setShowCue(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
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
    const el = scrollRef.current;

    if (resetKey === undefined || !el) return;

    el.scrollLeft = 0;
    measure();
  }, [measure, resetKey]);

  const scrollRight = () => {
    const el = scrollRef.current;

    el?.scrollBy({
      behavior: 'smooth',
      left: Math.max(240, Math.round(el.clientWidth * 0.7)),
    });
  };

  return (
    <div className={cn('min-w-0', className)} {...dataProps}>
      <div
        aria-hidden={!showCue || undefined}
        className="mb-1.5 flex justify-end"
      >
        <button
          className={cn(
            'extend-touch-target inline-flex items-center gap-1 rounded-sm text-right text-xs text-muted-foreground transition-opacity outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
            showCue
              ? 'cursor-pointer'
              : 'pointer-events-none invisible opacity-0'
          )}
          disabled={!showCue}
          tabIndex={showCue ? 0 : -1}
          type="button"
          onClick={scrollRight}
        >
          <span className="min-w-0">{hint}</span>
          <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
        </button>
      </div>
      <div className="relative">
        <div ref={scrollRef} className={scrollClassName} onScroll={measure}>
          {children}
        </div>
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-px right-px w-7 rounded-r-[11px] bg-linear-to-l from-card to-transparent transition-opacity sm:w-12',
            showCue ? 'opacity-100' : 'opacity-0'
          )}
        />
      </div>
    </div>
  );
}

export function toDocsLinkHref(href: string, locale: EditorComparisonLocale) {
  const [pathname, hash] = localizeDocsHref(href, locale).split('#', 2);

  return hash ? { hash, pathname } : { pathname };
}

let sharedFilterId: EditorComparisonFilterId = 'all';
const filterListeners = new Set<() => void>();

const subscribeComparisonFilter = (listener: () => void) => {
  filterListeners.add(listener);

  return () => {
    filterListeners.delete(listener);
  };
};

const getComparisonFilter = () => sharedFilterId;

const getServerComparisonFilter = (): EditorComparisonFilterId => 'all';

/** Every matrix on the page shows the same editors, so they share one filter. */
export function useComparisonFilter() {
  return React.useSyncExternalStore(
    subscribeComparisonFilter,
    getComparisonFilter,
    getServerComparisonFilter
  );
}

export function setSharedComparisonFilter(next: EditorComparisonFilterId) {
  if (sharedFilterId === next) return;
  sharedFilterId = next;
  for (const listener of filterListeners) listener();
}

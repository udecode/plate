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
    scrollHint: '向右滑动对比全部',
    versus: 'Plate 对比',
  },
  en: {
    capability: 'Capability',
    compareWith: 'Choose the editor to compare with Plate',
    editor: 'Editor',
    filter: 'Filter compared editors',
    outdated: 'Outdated claim',
    read: 'Read',
    scrollHint: 'Scroll to compare all',
    versus: 'Plate vs',
  },
} as const;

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
    'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 align-middle text-xs leading-4 font-medium whitespace-nowrap max-[375px]:whitespace-normal',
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
    <ul className="grid w-fit grid-cols-2 items-center gap-x-6 gap-y-1.5 text-xs text-muted-foreground sm:flex sm:flex-wrap sm:gap-x-3">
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

export function ScrollFade({
  children,
  className,
  hint,
}: {
  children: React.ReactNode;
  hint: string;
  className?: string;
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

  const scrollRight = () => {
    const el = scrollRef.current;

    el?.scrollBy({ left: Math.max(240, Math.round(el.clientWidth * 0.7)) });
  };

  return (
    <div className={cn('relative min-w-0', className)}>
      <div
        ref={scrollRef}
        className="relative overflow-x-auto rounded-xl border bg-card motion-safe:scroll-smooth"
        onScroll={measure}
      >
        {children}
      </div>
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-px right-px w-14 rounded-r-[11px] bg-linear-to-l from-card via-card/40 to-transparent transition-opacity',
          showCue ? 'opacity-100' : 'opacity-0'
        )}
      />
      {showCue && (
        <div className="absolute top-2 right-0 translate-x-1/2">
          <button
            aria-label={hint}
            className="extend-touch-target flex size-6 cursor-pointer items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            title={hint}
            type="button"
            onClick={scrollRight}
          >
            <ArrowRightIcon aria-hidden className="size-3.5" />
          </button>
        </div>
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

const DEFAULT_COMPARISON_VIEW: ComparisonView = {
  competitorId: 'tiptap',
  filterId: 'all',
};

let sharedView = DEFAULT_COMPARISON_VIEW;
const viewListeners = new Set<() => void>();

const subscribeComparisonView = (listener: () => void) => {
  viewListeners.add(listener);

  return () => {
    viewListeners.delete(listener);
  };
};

const getComparisonView = () => sharedView;

const getServerComparisonView = () => DEFAULT_COMPARISON_VIEW;

/** Every matrix on the page shows the same editors, so they share one view. */
export function useComparisonView() {
  const view = React.useSyncExternalStore(
    subscribeComparisonView,
    getComparisonView,
    getServerComparisonView
  );
  const filter =
    EDITOR_COMPARISON_FILTERS.find((item) => item.id === view.filterId) ??
    EDITOR_COMPARISON_FILTERS[0];
  const competitorId = filter.editors.includes(view.competitorId)
    ? view.competitorId
    : filter.editors[0];

  return { competitorId, filter };
}

export function setComparisonView(patch: Partial<ComparisonView>) {
  sharedView = { ...sharedView, ...patch };
  for (const listener of viewListeners) listener();
}

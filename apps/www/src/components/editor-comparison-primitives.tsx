'use client';

import { CheckIcon, CircleAlertIcon, LockIcon, MinusIcon } from 'lucide-react';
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
        className="relative inline-flex align-middle text-muted-foreground"
        title={label}
      >
        <MinusIcon aria-hidden className="size-4" strokeWidth={3} />
        <span className="sr-only">{label}</span>
      </span>
    );
  }

  const Icon = TONE_ICON[value.tone];
  const pillClassName = cn(
    'inline-flex items-center gap-0.5 rounded-full border px-[5px] py-0.5 align-middle text-xs leading-4 font-medium whitespace-nowrap max-[375px]:whitespace-normal md:text-[11px]',
    TONE_PILL[value.tone],
    note &&
      'extend-touch-target cursor-pointer underline decoration-current/40 decoration-dotted underline-offset-[3px] transition-colors outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:decoration-current'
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
              <span className="inline-flex size-4 items-center justify-center text-muted-foreground">
                <MinusIcon aria-hidden className="size-4" strokeWidth={3} />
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

'use client';

import { cn } from 'cn';
import { MoreHorizontalIcon } from 'lucide-react';
import { type Editor, useActiveRoot, useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  type FixedToolbarOverflow,
  FixedToolbarOverflowContext,
  getOwnerWindow,
  useToolbarKeyboardShortcut,
} from '@/registry/components/editor/toolbar-overlay';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

function useComposedRef<T>(
  refA?: React.Ref<T>,
  refB?: React.Ref<T>,
  refC?: React.Ref<T>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      for (const ref of [refA, refB, refC]) {
        if (!ref) continue;
        if (typeof ref === 'function') ref(node);
        else ref.current = node;
      }
    },
    [refA, refB, refC]
  );
}

type OverflowLayout = Pick<
  FixedToolbarOverflow,
  'lastVisibleGroupId' | 'overflowItems'
>;

const NO_OVERFLOW: OverflowLayout = {
  lastVisibleGroupId: null,
  overflowItems: new Map(),
};

const layoutKey = ({ lastVisibleGroupId, overflowItems }: OverflowLayout) =>
  `${lastVisibleGroupId}|${Array.from(
    overflowItems,
    ([id, { rowBreakBefore, separatorBefore }]) =>
      `${id}${rowBreakBefore ? '/' : separatorBefore ? '+' : ''}`
  ).join(',')}`;

const px = (value: string | undefined) => Number.parseFloat(value ?? '') || 0;

const OVERFLOW_ITEM_GAP_PX = 4;
const OVERFLOW_GROUP_SEPARATOR_PX = 13;
const FIXED_TOOLBAR_BUTTON_DENSITY_CLASS =
  "[&_[class~='group/toggle']]:px-1.5 [&_[class~='group/toggle']:has([data-icon])]:pe-1";

export type FixedToolbarMeasuredItem = {
  group: string;
  id: string;
  width: number;
};

export function planFixedToolbarOverflowLayout(
  overflowList: readonly FixedToolbarMeasuredItem[],
  {
    isCompactTouch,
    trayBudget,
  }: {
    isCompactTouch: boolean;
    trayBudget: number;
  }
): FixedToolbarOverflow['overflowItems'] {
  const overflowItems = new Map<
    string,
    { order: number; rowBreakBefore?: boolean; separatorBefore: boolean }
  >();
  const visibleOverflow = overflowList.filter((item) => item.width > 0);
  const groupRuns: Array<{
    firstId: string;
    group: string;
    size: number;
    width: number;
  }> = [];

  for (const item of visibleOverflow) {
    const estimatedWidth = isCompactTouch
      ? Math.max(item.width + 6, 38)
      : item.width;
    const lastRun = groupRuns.at(-1);

    if (lastRun && lastRun.group === item.group) {
      lastRun.size += 1;
      lastRun.width += OVERFLOW_ITEM_GAP_PX + estimatedWidth;
    } else {
      groupRuns.push({
        firstId: item.id,
        group: item.group,
        size: 1,
        width: estimatedWidth,
      });
    }
  }

  const multiRow = visibleOverflow.length > 8;
  const rows: Array<{
    runs: typeof groupRuns;
    width: number;
  }> = [];

  for (const run of groupRuns) {
    const currentRow = rows.at(-1);

    if (!currentRow) {
      rows.push({ runs: [run], width: run.width });
      continue;
    }

    const nextWidth =
      currentRow.width + OVERFLOW_GROUP_SEPARATOR_PX + run.width;
    const withinBudget = nextWidth <= trayBudget;
    const withinGroupCap =
      !multiRow || currentRow.runs.length < 2 || run.size === 1;

    if (withinBudget && withinGroupCap) {
      currentRow.runs.push(run);
      currentRow.width = nextWidth;
    } else {
      rows.push({ runs: [run], width: run.width });
    }
  }

  // Pull the preceding run down to avoid a single-item trailing orphan row
  // whenever the previous row keeps at least one run and both fit in budget.
  const lastRow = rows.at(-1);
  const prevRow = rows.at(-2);
  const loneTrailingRun =
    lastRow && lastRow.runs.length === 1 ? lastRow.runs[0] : undefined;
  const movableRun =
    prevRow && prevRow.runs.length >= 2 ? prevRow.runs.at(-1) : undefined;

  if (
    lastRow &&
    prevRow &&
    loneTrailingRun &&
    loneTrailingRun.size === 1 &&
    movableRun
  ) {
    const combinedWidth =
      movableRun.width + OVERFLOW_GROUP_SEPARATOR_PX + loneTrailingRun.width;

    if (combinedWidth <= trayBudget) {
      prevRow.runs.pop();
      prevRow.width -= OVERFLOW_GROUP_SEPARATOR_PX + movableRun.width;
      lastRow.runs.unshift(movableRun);
      lastRow.width = combinedWidth;
    }
  }

  const breakBeforeIds = new Set<string>();
  const separatorBeforeIds = new Set<string>();

  for (const [rowIndex, { runs }] of rows.entries()) {
    for (const [runIndex, run] of runs.entries()) {
      if (runIndex === 0) {
        if (rowIndex > 0) breakBeforeIds.add(run.firstId);
      } else {
        separatorBeforeIds.add(run.firstId);
      }
    }
  }

  for (const [order, item] of overflowList.entries()) {
    overflowItems.set(item.id, {
      order,
      rowBreakBefore: breakBeforeIds.has(item.id),
      separatorBefore: separatorBeforeIds.has(item.id),
    });
  }

  return overflowItems;
}

function syncObserved(
  toolbar: HTMLDivElement,
  resizeObserver: ResizeObserver,
  observed: Set<Element>
) {
  const targets = new Set<Element>([
    ...toolbar.children,
    ...toolbar.querySelectorAll('div[data-fixed-toolbar-item]'),
  ]);

  for (const target of targets) {
    if (!observed.has(target)) {
      observed.add(target);
      resizeObserver.observe(target);
    }
  }
  for (const target of observed) {
    if (!targets.has(target)) {
      observed.delete(target);
      resizeObserver.unobserve(target);
    }
  }
}

export const FixedToolbarPage = React.createContext<Editor | null>(null);

function FixedToolbarScope({ children }: React.PropsWithChildren) {
  const { editor: page } = useActiveRoot();

  return <FixedToolbarPage value={page}>{children}</FixedToolbarPage>;
}

export function FixedToolbar({
  'aria-label': ariaLabel = 'Formatting toolbar',
  children,
  className,
  disabled,
  ref,
  ...props
}: Omit<React.ComponentProps<typeof Toolbar>, 'children'> & {
  children?: React.ReactNode;
  disabled?: boolean;
}) {
  const [toolbar, setToolbar] = React.useState<HTMLDivElement | null>(null);
  const toolbarRef = useComposedRef(ref, setToolbar);
  const [layout, setLayout] = React.useState(NO_OVERFLOW);
  const [overflowOpen, setOverflowOpen] = React.useState(false);
  const [overflowContainer, setOverflowContainer] =
    React.useState<HTMLDivElement | null>(null);
  const [overlayOpen, setOverlayOpen] = React.useState(false);
  const overlayOpenRef = React.useRef(false);
  const measureRef = React.useRef<(() => void) | null>(null);
  const pressInOverflowTreeRef = React.useRef(false);
  const pointerOpenedRef = React.useRef(false);
  const hasOverflow = layout.overflowItems.size > 0;

  useToolbarKeyboardShortcut(toolbar, 'fixed', {
    overlayOpen: overlayOpen || overflowOpen,
  });

  useIsomorphicLayoutEffect(() => {
    if (!toolbar) return undefined;

    const view = getOwnerWindow(toolbar);
    const itemWidths = new Map<string, number>();
    let separatorWidth = 13;
    let triggerWidth = 40;
    let currentKey = layoutKey(NO_OVERFLOW);
    let currentOverflowIds = new Set<string>();

    const hasOpenOverlay = (id: string) => {
      for (const element of toolbar.querySelectorAll<HTMLElement>(
        '[data-fixed-toolbar-item]'
      )) {
        if (element.dataset.fixedToolbarItem !== id) continue;

        return Boolean(
          element.querySelector(
            '[aria-expanded="true"], [data-popup-open], [data-open], [data-state="open"]'
          )
        );
      }

      return false;
    };

    const apply = (next: OverflowLayout) => {
      if (overlayOpenRef.current) {
        for (const id of next.overflowItems.keys()) {
          if (!currentOverflowIds.has(id) && hasOpenOverlay(id)) return;
        }
      }

      const nextKey = layoutKey(next);

      if (nextKey === currentKey) return;
      currentKey = nextKey;
      currentOverflowIds = new Set(next.overflowItems.keys());
      setLayout(next);
      if (next.overflowItems.size === 0) setOverflowOpen(false);
    };

    const measure = () => {
      if (!view || toolbar.clientWidth <= 0) {
        apply(NO_OVERFLOW);
        return;
      }

      const style = view.getComputedStyle(toolbar);
      const gap = px(style.columnGap);
      let available =
        toolbar.clientWidth - px(style.paddingLeft) - px(style.paddingRight);

      const items: Array<{
        group: string;
        id: string;
        width: number;
      }> = [];

      for (const child of toolbar.children) {
        if (!(child instanceof view.HTMLElement)) continue;
        if (child.dataset.slot === 'fixed-toolbar-overflow') {
          triggerWidth = child.getBoundingClientRect().width || triggerWidth;
          continue;
        }

        const childItems = child.querySelectorAll<HTMLElement>(
          '[data-fixed-toolbar-item]'
        );

        if (childItems.length > 0) {
          for (const element of childItems) {
            const id = element.dataset.fixedToolbarItem ?? '';

            if (!element.hidden) {
              itemWidths.set(id, element.getBoundingClientRect().width);
            }

            items.push({
              group: element.dataset.fixedToolbarGroup ?? '',
              id,
              width: itemWidths.get(id) ?? 0,
            });
          }
          continue;
        }

        const childStyle = view.getComputedStyle(child);

        if (px(childStyle.flexGrow) > 0 || child.classList.contains('grow')) {
          continue;
        }
        if (childStyle.display === 'none') {
          continue;
        }
        available -= child.getBoundingClientRect().width + gap;
      }

      for (const separator of toolbar.querySelectorAll<HTMLElement>(
        '[data-slot="toolbar-group-separator"]'
      )) {
        const { width } = separator.getBoundingClientRect();

        if (width > 0) {
          const separatorStyle = view.getComputedStyle(separator);

          separatorWidth =
            width +
            px(separatorStyle.marginLeft) +
            px(separatorStyle.marginRight);
          break;
        }
      }

      const fit = (list: typeof items, budget: number) => {
        let used = 0;
        let count = 0;
        let lastGroup: string | null = null;

        for (const item of list) {
          if (item.width > 0) {
            const next =
              used +
              item.width +
              (lastGroup !== null && item.group !== lastGroup
                ? separatorWidth + gap
                : 0);

            if (next > budget + 0.5) break;
            used = next;
            lastGroup = item.group;
          }
          count += 1;
        }

        return { count, lastGroup };
      };

      const all = fit(items, available);

      if (all.count === items.length) {
        apply({ lastVisibleGroupId: all.lastGroup, overflowItems: new Map() });
        return;
      }

      const budget = available - triggerWidth - gap;
      const kept = fit(items, budget);
      const overflowList = items.slice(kept.count);
      const trayBudget = Math.min(324, Math.max(240, view.innerWidth - 52));
      const isCompactTouch = view.innerWidth < 640;
      const overflowItems = planFixedToolbarOverflowLayout(overflowList, {
        isCompactTouch,
        trayBudget,
      });

      apply({
        lastVisibleGroupId: kept.lastGroup,
        overflowItems,
      });
    };

    measureRef.current = measure;
    const observed = new Set<Element>();
    const ResizeObserverCtor = view?.ResizeObserver ?? ResizeObserver;
    const MutationObserverCtor = view?.MutationObserver ?? MutationObserver;
    const resizeObserver = new ResizeObserverCtor(measure);

    resizeObserver.observe(toolbar);
    syncObserved(toolbar, resizeObserver, observed);
    const mutationObserver = new MutationObserverCtor(() => {
      syncObserved(toolbar, resizeObserver, observed);
      measure();
    });
    mutationObserver.observe(toolbar, { childList: true, subtree: true });
    view?.addEventListener('resize', measure);
    measure();

    return () => {
      measureRef.current = null;
      view?.removeEventListener('resize', measure);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [toolbar]);

  useIsomorphicLayoutEffect(() => {
    overlayOpenRef.current = overlayOpen;
    if (!overlayOpen) {
      measureRef.current?.();
    }
  }, [overlayOpen]);

  // Portaled tray items keep their React parent in the track, so their nested
  // menus are outside the popover's React tree; these marks keep presses and
  // focus there from closing the tray.
  React.useEffect(() => {
    if (!overflowOpen || !toolbar) return undefined;

    const doc = toolbar.ownerDocument;
    const reset = () => {
      pressInOverflowTreeRef.current = false;
    };
    doc.addEventListener('focusin', reset, true);
    doc.addEventListener('pointerdown', reset, true);
    doc.addEventListener('touchstart', reset, { capture: true, passive: true });

    return () => {
      doc.removeEventListener('focusin', reset, true);
      doc.removeEventListener('pointerdown', reset, true);
      doc.removeEventListener('touchstart', reset, true);
    };
  }, [overflowOpen, toolbar]);

  const overflow = React.useMemo<FixedToolbarOverflow>(() => {
    const mark = () => {
      pressInOverflowTreeRef.current = true;
    };

    return {
      ...layout,
      overflowContainer,
      overflowTreeProps: {
        onFocusCapture: mark,
        onPointerDownCapture: mark,
        onTouchStartCapture: mark,
      },
    };
  }, [layout, overflowContainer]);

  const editor = useOptionalEditor();
  const content = (
    // z-50 keeps the toolbar above Base UI modal menu backdrops so touch swipes reach it while staying below Find's z-60.
    <Toolbar
      data-editor-keep-selection-visible=""
      aria-label={ariaLabel}
      {...props}
      onOverlayOpenChange={(nextOpen) => {
        overlayOpenRef.current = nextOpen;
        setOverlayOpen(nextOpen);
        props.onOverlayOpenChange?.(nextOpen);
      }}
      ref={toolbarRef}
      className={cn(
        'group/fixed-toolbar sticky top-0 z-50 w-full shrink-0 justify-start overflow-hidden rounded-t-lg border-b border-b-border bg-background p-1 print:hidden [&_[data-slot=toolbar-group-separator]]:mx-1',
        FIXED_TOOLBAR_BUTTON_DENSITY_CLASS,
        className
      )}
      data-overflow={hasOverflow ? 'true' : undefined}
      data-slot="fixed-toolbar"
    >
      <FixedToolbarOverflowContext.Provider value={overflow}>
        {children}
      </FixedToolbarOverflowContext.Provider>
      {hasOverflow && (
        <div
          className="flex shrink-0 items-center"
          data-slot="fixed-toolbar-overflow"
        >
          <div
            className="mx-1 h-5 w-px shrink-0 bg-border"
            aria-hidden="true"
          />
          <FloatingPopover
            isInside={() => pressInOverflowTreeRef.current}
            open={!disabled && overflowOpen}
            onOpenChange={(nextOpen) => setOverflowOpen(!disabled && nextOpen)}
          >
            <FloatingPopoverTrigger>
              <ToolbarButton
                aria-label="More toolbar items"
                data-slot="fixed-toolbar-overflow-trigger"
                disabled={disabled}
                pressed={!disabled && overflowOpen}
                tooltip="More tools"
                onKeyDown={() => {
                  pointerOpenedRef.current = false;
                }}
                onPointerDown={() => {
                  pointerOpenedRef.current = true;
                }}
              >
                <MoreHorizontalIcon />
              </ToolbarButton>
            </FloatingPopoverTrigger>
            <FloatingPopoverContent
              className="ignore-click-outside/toolbar w-auto max-w-[min(22rem,calc(100vw-1.5rem))] rounded-lg border bg-popover p-2 text-popover-foreground shadow-md"
              align="end"
              side="bottom"
              sideOffset={10}
              onInitialFocus={(event) => {
                if (!pointerOpenedRef.current) return;
                pointerOpenedRef.current = false;
                event.preventDefault();
                overflowContainer?.focus({ preventScroll: true });
              }}
            >
              <div
                ref={setOverflowContainer}
                className={cn(
                  'flex flex-wrap items-center gap-1 outline-none',
                  FIXED_TOOLBAR_BUTTON_DENSITY_CLASS,
                  'max-sm:[&_[data-slot=toolbar-split-button]]:rounded-md max-sm:[&_[data-slot=toolbar-split-button]]:bg-muted/50 max-sm:[&_[data-slot=toolbar-split-button]>button:first-child]:min-w-7 max-sm:[&_[data-slot=toolbar-split-button]>button:first-child]:px-1.5 max-sm:[&_[data-slot=toolbar-split-button]>button:last-child]:w-4 max-sm:[&_[data-slot=toolbar-split-button]>button:last-child]:min-w-0 max-sm:[&_button]:min-h-9 max-sm:[&_button]:min-w-9'
                )}
                aria-label="More toolbar items"
                data-slot="fixed-toolbar-overflow-tray"
                role="toolbar"
                tabIndex={-1}
              />
            </FloatingPopoverContent>
          </FloatingPopover>
        </div>
      )}
    </Toolbar>
  );

  return editor ? <FixedToolbarScope>{content}</FixedToolbarScope> : content;
}

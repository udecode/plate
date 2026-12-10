'use client';

import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import { ChevronRight, Maximize2 } from 'lucide-react';
import { ElementApi } from 'platejs';
import type { FoldController, FoldRegionInfo } from 'platejs/outline';
import {
  type EditorElementProps,
  EditorElement,
  NavigationFeedbackPlugin,
  type WrapRootProps,
  useEditor,
  useEditorEditableElement,
  useEditorScrollElement,
  useEditorSelector,
} from 'platejs/react';
import type { Heading } from 'platejs/toc';
import {
  TocHoistLensView,
  TocPlugin,
  useTocFoldSnapshot,
  useTocHeadingPage,
  useTocHoistState,
} from 'platejs/toc/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

const tocIndentVariants = cva(
  'group/toc-item relative flex items-center gap-0.5',
  {
    variants: {
      level: {
        1: 'ps-0.5',
        2: 'ps-[26px]',
        3: 'ps-[50px]',
        4: 'ps-[74px]',
        5: 'ps-[98px]',
        6: 'ps-[122px]',
      },
    },
  }
);

type HeadingOutlineEntry = Readonly<{
  id: string | null;
  item: Heading;
  topLevelIndex: number;
}>;

const sameHeadingOutlineEntries = (
  previous: readonly HeadingOutlineEntry[],
  next: readonly HeadingOutlineEntry[]
) =>
  previous === next ||
  (previous.length === next.length &&
    previous.every(
      (entry, index) =>
        entry.id === next[index]?.id &&
        entry.topLevelIndex === next[index]?.topLevelIndex &&
        entry.item.key === next[index]?.item.key &&
        entry.item.level === next[index]?.item.level &&
        entry.item.title === next[index]?.item.title
    ));

const indentLevels = [1, 2, 3, 4, 5, 6] as const;

const readHeadingOutlineEntries = (
  editor: ReturnType<typeof useEditor>
): readonly HeadingOutlineEntry[] =>
  editor
    .plugin(TocPlugin)
    .read.headings()
    .map((item) => {
      const entry = editor.read.nodes.get(item.key);
      const raw =
        entry && ElementApi.isElement(entry[0])
          ? (entry[0] as Readonly<{ id?: unknown }>).id
          : undefined;

      return {
        id: typeof raw === 'string' && raw.length > 0 ? raw : null,
        item,
        topLevelIndex: entry && entry[1].length === 1 ? entry[1][0] : -1,
      };
    });

const buildItemsWithOutline = (
  headingEntries: readonly HeadingOutlineEntry[],
  foldSnapshot: ReturnType<typeof useTocFoldSnapshot>,
  hoistState: ReturnType<typeof useTocHoistState>
) =>
  headingEntries.map(({ id, item, topLevelIndex }) => {
    const regionIndex =
      foldSnapshot && topLevelIndex >= 0
        ? foldSnapshot.regions.findRegionAtStart(topLevelIndex)
        : -1;
    const isHoisted = Boolean(
      hoistState?.status === 'active' &&
      id !== null &&
      hoistState.targetId === id
    );

    return {
      collapsed:
        regionIndex !== -1 &&
        Boolean(foldSnapshot?.regions.isCollapsed(regionIndex)),
      foldable: regionIndex !== -1,
      isHoisted,
      item,
    };
  });

/** Opens collapsed toggles and folded sections around a heading, then scrolls to it and flashes it. */
const navigateToHeading = (
  editor: ReturnType<typeof useEditor>,
  key: Heading['key'],
  {
    flashClassName,
    scroll,
    topOffset,
  }: { flashClassName: string; scroll: boolean; topOffset: number }
) => {
  const navigate = () => {
    const entry = editor.read.nodes.get(key);

    if (!entry) return;

    if (scroll) {
      editor.api.dom.scrollIntoView(entry[1], {
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
        block: 'start',
        scrollMargin: { top: topOffset },
        scrollMode: 'always',
      });
    }
    editor.plugin(NavigationFeedbackPlugin).api.flashTarget({
      key,
      attributes: { className: flashClassName },
    });
  };
  if (editor.api.dom.reveal(key)) {
    requestAnimationFrame(navigate);
  } else {
    navigate();
  }
};

function TocFoldPlaceholder({
  controller,
  region,
}: {
  controller: FoldController;
  region: FoldRegionInfo;
}) {
  const hiddenCount = region.hiddenEndIndex - region.hiddenStartIndex + 1;

  return (
    <div className="my-1 flex items-center" data-slot="toc-fold-placeholder">
      <button
        aria-label={`Expand ${hiddenCount} hidden ${hiddenCount === 1 ? 'block' : 'blocks'}`}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          controller.unfold(region.anchor);
        }}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        <ChevronRight aria-hidden className="size-3" />
        <span>
          {hiddenCount} {hiddenCount === 1 ? 'block' : 'blocks'} folded
        </span>
      </button>
    </div>
  );
}

function TocOutlineRoot({ children, editableRef }: WrapRootProps) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const hoistState = useTocHoistState();
  const hoistTargetId = hoistState?.targetId ?? null;

  React.useLayoutEffect(() => {
    if (hoistTargetId !== null && scrollElement) {
      scrollElement.scrollTo({ top: 0 });
    }
  }, [hoistTargetId, scrollElement]);

  if (!hoistState || hoistState.status === 'root') {
    return children;
  }

  const tocApi = editor.plugin(TocPlugin).api;

  return (
    <>
      <nav
        aria-label="Outline breadcrumbs"
        className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-border/80 bg-background/95 px-4 py-1.5 text-xs backdrop-blur-xs print:hidden"
        data-slot="toc-hoist-bar"
        data-state={hoistState.status}
      >
        {hoistState.status === 'active' ? (
          <div className="flex min-w-0 items-center gap-1">
            <Button
              className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => tocApi.unhoist()}
              size="xs"
              variant="ghost"
            >
              Document
            </Button>
            {hoistState.breadcrumbs.map((crumb, index) => {
              const isCurrent = index === hoistState.breadcrumbs.length - 1;
              const label = crumb.label || 'Untitled section';

              return (
                <React.Fragment key={crumb.id}>
                  <ChevronRight
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground/70"
                  />
                  {isCurrent ? (
                    <span
                      aria-current="page"
                      className="min-w-0 truncate px-1 font-medium text-foreground"
                    >
                      {label}
                    </span>
                  ) : (
                    <Button
                      className="h-6 max-w-44 truncate px-1.5 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => tocApi.hoist(crumb.id)}
                      size="xs"
                      variant="ghost"
                    >
                      {label}
                    </Button>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="truncate">Focused section was removed.</span>
            {hoistState.nearestValidAncestorId && (
              <Button
                className="h-6 px-2 text-xs"
                onClick={() => tocApi.hoistController().fallbackToAncestor()}
                size="xs"
                variant="ghost"
              >
                Parent section
              </Button>
            )}
          </div>
        )}
        <Button
          className="shrink-0"
          data-slot="toc-unhoist-button"
          onClick={() => tocApi.unhoist()}
          size="xs"
          variant="outline"
        >
          Show full document
        </Button>
      </nav>
      <TocHoistLensView editableRef={editableRef}>{children}</TocHoistLensView>
    </>
  );
}

function TocHeadingButton({
  collapsed,
  foldable,
  hasFoldable,
  isHoisted,
  isScroll,
  item,
  level,
  topOffset,
}: {
  collapsed: boolean;
  foldable: boolean;
  hasFoldable: boolean;
  isHoisted: boolean;
  isScroll: boolean;
  item: Heading;
  level: (typeof indentLevels)[number];
  topOffset: number;
}) {
  const editor = useEditor();
  const pageLocation = useTocHeadingPage(item.key);
  const pageNumber = pageLocation?.displayPageNumber ?? null;

  return (
    <div
      className={tocIndentVariants({ level })}
      data-slot="toc-item"
      data-state={collapsed ? 'collapsed' : 'expanded'}
    >
      {foldable ? (
        <Button
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Unfold' : 'Fold'} ${item.title}`}
          className="size-6 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
          data-slot="toc-fold-toggle"
          data-state={collapsed ? 'collapsed' : 'expanded'}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            editor.plugin(TocPlugin).api.toggleFold(item.key);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 transition-transform duration-150',
              !collapsed && 'rotate-90'
            )}
          />
        </Button>
      ) : hasFoldable ? (
        <span aria-hidden className="size-6 shrink-0" />
      ) : null}
      <Button
        className={cn(
          'flex h-auto min-w-0 flex-1 cursor-pointer items-baseline justify-between gap-2 rounded-sm px-1 py-1.5 text-start font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
          foldable &&
            (isHoisted
              ? 'pe-7'
              : 'group-focus-within/toc-item:pe-7 group-hover/toc-item:pe-7')
        )}
        data-slot="toc-heading"
        onClick={(event) => {
          event.preventDefault();
          navigateToHeading(editor, item.key, {
            flashClassName: 'rounded-md bg-highlight/30',
            scroll: isScroll,
            topOffset,
          });
        }}
        variant="ghost"
      >
        <span className="min-w-0 truncate underline decoration-[0.5px] underline-offset-4">
          {item.title}
        </span>
        {pageNumber !== null && (
          <span
            className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums"
            data-slot="toc-page-number"
          >
            {pageNumber}
          </span>
        )}
      </Button>
      {foldable && (
        <Button
          aria-label={
            isHoisted ? `Unhoist ${item.title}` : `Hoist ${item.title}`
          }
          aria-pressed={isHoisted}
          className={cn(
            'absolute top-1/2 right-0.5 size-6 shrink-0 -translate-y-1/2 text-muted-foreground hover:bg-accent hover:text-foreground',
            isHoisted
              ? 'bg-accent text-foreground opacity-100'
              : 'opacity-0 focus-visible:opacity-100 group-focus-within/toc-item:opacity-100 group-hover/toc-item:opacity-100'
          )}
          data-slot="toc-hoist-toggle"
          data-state={isHoisted ? 'active' : 'inactive'}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const tocApi = editor.plugin(TocPlugin).api;

            if (isHoisted) tocApi.unhoist();
            else tocApi.hoist(item.key);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Maximize2 aria-hidden className="size-3" />
        </Button>
      )}
    </div>
  );
}

export function TocElement({
  isScroll = true,
  topOffset = 80,
  ...props
}: EditorElementProps<typeof TocPlugin> & {
  isScroll?: boolean;
  topOffset?: number;
}) {
  const foldSnapshot = useTocFoldSnapshot();
  const hoistState = useTocHoistState();
  const headingEntries = useEditorSelector(readHeadingOutlineEntries, {
    dependsOn: 'document',
    equalityFn: sameHeadingOutlineEntries,
  });

  const minLevel =
    headingEntries.length > 0
      ? Math.min(...headingEntries.map(({ item }) => item.level))
      : 1;
  const itemsWithOutline = buildItemsWithOutline(
    headingEntries,
    foldSnapshot,
    hoistState
  );
  const hasFoldable = itemsWithOutline.some((entry) => entry.foldable);

  return (
    <EditorElement {...props} className="group/selected mb-1 p-0">
      <nav
        aria-label="Table of contents"
        className="rounded-sm group-data-[editor-selection-mode~=text]/selected:bg-primary/10"
        contentEditable={false}
      >
        {itemsWithOutline.length > 0 ? (
          itemsWithOutline.map(({ collapsed, foldable, isHoisted, item }) => (
            <TocHeadingButton
              collapsed={collapsed}
              foldable={foldable}
              hasFoldable={hasFoldable}
              isHoisted={isHoisted}
              isScroll={isScroll}
              item={item}
              key={item.key}
              level={indentLevels[item.level - minLevel] ?? 1}
              topOffset={topOffset}
            />
          ))
        ) : (
          <div className="text-sm text-muted-foreground">
            Create a heading to display the table of contents.
          </div>
        )}
      </nav>
      {props.children}
    </EditorElement>
  );
}

const sidebarItemVariants = cva(
  'flex h-auto min-w-0 flex-1 items-baseline justify-between gap-2 rounded-md px-1.5 py-1 text-start text-xs leading-5',
  {
    variants: {
      active: {
        false: 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
        true: 'bg-accent/80 font-medium text-foreground',
      },
    },
  }
);

const sidebarRowVariants = cva(
  'group/toc-item relative flex items-center gap-0.5',
  {
    variants: {
      depth: {
        0: 'ps-0.5',
        1: 'ps-3',
        2: 'ps-5',
      },
    },
  }
);

const sidebarDepths = [0, 1, 2] as const;
const tickWidths = ['14px', '10px', '7px'] as const;

function TocSidebarItem({
  active,
  collapsed,
  depth,
  foldable,
  hasFoldable,
  isHoisted,
  item,
  topOffset,
}: {
  active: boolean;
  collapsed: boolean;
  depth: (typeof sidebarDepths)[number];
  foldable: boolean;
  hasFoldable: boolean;
  isHoisted: boolean;
  item: Heading;
  topOffset: number;
}) {
  const editor = useEditor();
  const pageLocation = useTocHeadingPage(item.key);
  const pageNumber = pageLocation?.displayPageNumber ?? null;

  return (
    <div
      className={sidebarRowVariants({ depth })}
      data-slot="toc-item"
      data-state={collapsed ? 'collapsed' : 'expanded'}
    >
      {foldable ? (
        <Button
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Unfold' : 'Fold'} ${item.title}`}
          className="size-5 shrink-0 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          data-slot="toc-fold-toggle"
          data-state={collapsed ? 'collapsed' : 'expanded'}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            editor.plugin(TocPlugin).api.toggleFold(item.key);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3 transition-transform duration-150',
              !collapsed && 'rotate-90'
            )}
          />
        </Button>
      ) : hasFoldable ? (
        <span aria-hidden className="size-5 shrink-0" />
      ) : null}
      <Button
        aria-current={active ? 'location' : undefined}
        className={cn(
          sidebarItemVariants({ active }),
          foldable &&
            (isHoisted
              ? 'pe-6'
              : 'group-focus-within/toc-item:pe-6 group-hover/toc-item:pe-6')
        )}
        data-slot="toc-heading"
        onClick={(event) => {
          event.preventDefault();
          navigateToHeading(editor, item.key, {
            flashClassName: 'rounded-md bg-highlight/25',
            scroll: true,
            topOffset,
          });
        }}
        variant="ghost"
      >
        <span className="min-w-0 truncate">{item.title}</span>
        {pageNumber !== null && (
          <span
            className="shrink-0 text-[11px] font-normal text-muted-foreground tabular-nums"
            data-slot="toc-page-number"
          >
            {pageNumber}
          </span>
        )}
      </Button>
      {foldable && (
        <Button
          aria-label={
            isHoisted ? `Unhoist ${item.title}` : `Hoist ${item.title}`
          }
          aria-pressed={isHoisted}
          className={cn(
            'absolute top-1/2 right-0.5 size-5 shrink-0 -translate-y-1/2 text-muted-foreground hover:bg-accent/60 hover:text-foreground',
            isHoisted
              ? 'bg-accent text-foreground opacity-100'
              : 'opacity-0 focus-visible:opacity-100 group-focus-within/toc-item:opacity-100 group-hover/toc-item:opacity-100'
          )}
          data-slot="toc-hoist-toggle"
          data-state={isHoisted ? 'active' : 'inactive'}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const tocApi = editor.plugin(TocPlugin).api;

            if (isHoisted) tocApi.unhoist();
            else tocApi.hoist(item.key);
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Maximize2 aria-hidden className="size-2.5" />
        </Button>
      )}
    </div>
  );
}

/**
 * A rail of heading ticks in the editor's left gutter. Hovering or focusing it
 * opens the outline. The rail hides when the gutter is too narrow for it.
 */
export function TocSidebar({
  className,
  maxShowCount = 20,
  topOffset = 80,
}: {
  className?: string;
  maxShowCount?: number;
  topOffset?: number;
}) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const editable = useEditorEditableElement(editor);
  const foldSnapshot = useTocFoldSnapshot();
  const hoistState = useTocHoistState();
  const headingEntries = useEditorSelector(readHeadingOutlineEntries, {
    dependsOn: 'document',
    equalityFn: sameHeadingOutlineEntries,
  });
  const [activeKey, setActiveKey] = React.useState<Heading['key'] | null>(null);
  const [hasGutter, setHasGutter] = React.useState(false);

  React.useLayoutEffect(() => {
    if (!editable) return undefined;

    const measure = () =>
      setHasGutter(
        Number.parseFloat(getComputedStyle(editable).paddingLeft) >= 48
      );
    const observer = new ResizeObserver(measure);

    observer.observe(editable);
    measure();

    return () => observer.disconnect();
  }, [editable]);

  // The active heading is the last one whose top has passed `topOffset`.
  React.useEffect(() => {
    let frame = 0;

    const update = () => {
      frame = 0;

      const scrolls =
        scrollElement &&
        scrollElement.scrollHeight > scrollElement.clientHeight;
      const top =
        (scrolls ? scrollElement.getBoundingClientRect().top : 0) + topOffset;
      let nextKey = headingEntries[0]?.item.key ?? null;

      for (const { item: heading } of headingEntries) {
        const entry = editor.read.nodes.get(heading.key);
        const element = entry && editor.api.dom.resolveDOMNode(entry[0]);

        if (!element) continue;
        if (element.getBoundingClientRect().top > top + 1) break;
        nextKey = heading.key;
      }

      setActiveKey(nextKey);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    schedule();
    scrollElement?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);

    return () => {
      cancelAnimationFrame(frame);
      scrollElement?.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [editor, headingEntries, scrollElement, topOffset]);

  if (headingEntries.length < 2 && hoistState?.status !== 'active') return null;

  const minLevel = Math.min(...headingEntries.map(({ item }) => item.level));
  const depthOf = (item: Heading) => sidebarDepths[item.level - minLevel] ?? 2;
  const itemsWithOutline = buildItemsWithOutline(
    headingEntries,
    foldSnapshot,
    hoistState
  );
  const hasFoldable = itemsWithOutline.some((entry) => entry.foldable);

  return (
    <div
      className={cn(
        'pointer-events-none sticky top-0 left-0 z-30 hidden h-0',
        hasGutter && 'lg:block',
        className
      )}
      data-slot="toc-sidebar"
    >
      <div className="group pointer-events-auto absolute top-0 left-0 max-h-[400px]">
        <div className="relative z-10 ml-2 flex flex-col justify-center py-2 pr-4 pl-1.5">
          <div className="flex flex-col gap-3">
            {headingEntries.slice(0, maxShowCount).map(({ item }) => (
              <div
                className={cn(
                  'h-0.5 rounded-full',
                  item.key === activeKey
                    ? 'bg-foreground'
                    : 'bg-foreground/20 group-hover:bg-foreground/30'
                )}
                key={item.key}
                style={{
                  marginInlineStart: `${depthOf(item) * 3}px`,
                  width: tickWidths[depthOf(item)],
                }}
              />
            ))}
          </div>

          <nav
            aria-label="Table of contents"
            className={cn(
              'absolute -top-2 left-2 z-30 transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none',
              'pointer-events-none -translate-x-2 opacity-0',
              'group-focus-within:pointer-events-auto group-focus-within:translate-x-0 group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:translate-x-0 group-hover:opacity-100'
            )}
          >
            <div className="max-h-96 w-[240px] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-md">
              {itemsWithOutline.map(
                ({ collapsed, foldable, isHoisted, item }) => (
                  <TocSidebarItem
                    active={item.key === activeKey}
                    collapsed={collapsed}
                    depth={depthOf(item)}
                    foldable={foldable}
                    hasFoldable={hasFoldable}
                    isHoisted={isHoisted}
                    item={item}
                    key={item.key}
                    topOffset={topOffset}
                  />
                )
              )}
            </div>
          </nav>
        </div>
      </div>
    </div>
  );
}

export const TocKit = [
  TocPlugin.configure({
    component: TocElement,
    initialState: {
      renderFoldPlaceholder: (region, controller) => (
        <TocFoldPlaceholder controller={controller} region={region} />
      ),
    },
    slots: {
      wrapRoot: TocOutlineRoot,
    },
  }),
];

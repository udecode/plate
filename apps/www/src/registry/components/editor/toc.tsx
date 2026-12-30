'use client';

import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import { ChevronRight, Maximize2 } from 'lucide-react';
import {
  decorationFacet,
  elementOf,
  hasPlugin,
  type Heading,
  isElementNode,
  type NodeKey,
  point,
  provide,
  tocFoldRegion,
  tocHeadings,
  tocHoist,
  tocHoistController,
  tocPageOfHeading,
  tocToggleFold,
  tocUnfold,
  tocUnhoist,
} from 'platejs';
import { getEditableElement } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  navigateToTocHeading,
  nodeView,
  type SlotProps,
  slotView,
  TocHoistLensView,
  TocPlugin,
  useEditor,
  useEditorSelector,
  usePluginStore,
  useScope,
  useTocActiveHeading,
  useTocFoldSnapshot,
  useTocHeadingPage,
  useTocHoistState,
  type WidgetProps,
  widgetView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { observeResize } from '@/registry/lib/resize-observer';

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

type OutlineHeading = Pick<Heading, 'key' | 'level' | 'title'>;

type HeadingOutlineEntry = Readonly<{
  foldStartIndex: number;
  id: string | null;
  isFirstBlock: boolean;
  item: OutlineHeading;
}>;

const omitLeadingDocumentTitle = (
  entries: readonly HeadingOutlineEntry[]
): readonly HeadingOutlineEntry[] => {
  if (entries.length < 2) return entries;

  const first = entries[0];
  if (
    first.isFirstBlock &&
    first.item.level === 1 &&
    entries.every((entry, index) => index === 0 || entry.item.level > 1)
  ) {
    return entries.slice(1);
  }

  return entries;
};

const sameHeadingOutlineEntries = (
  previous: readonly HeadingOutlineEntry[],
  next: readonly HeadingOutlineEntry[]
) =>
  previous === next ||
  (previous.length === next.length &&
    previous.every(
      (entry, index) =>
        entry.foldStartIndex === next[index]?.foldStartIndex &&
        entry.id === next[index]?.id &&
        entry.isFirstBlock === next[index]?.isFirstBlock &&
        entry.item.key === next[index]?.item.key &&
        entry.item.level === next[index]?.item.level &&
        entry.item.title === next[index]?.item.title
    ));

const indentLevels = [1, 2, 3, 4, 5, 6] as const;
const sidebarDepths = [0, 1, 2] as const;
const tickWidths = ['14px', '10px', '7px'] as const;
const BLOCK_FLASH_ATTRIBUTES = Object.freeze({
  className: 'rounded-md bg-highlight/30',
});
const SIDEBAR_FLASH_ATTRIBUTES = Object.freeze({
  className: 'rounded-md bg-highlight/25',
});

type TocFlashState = {
  key: NodeKey | null;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
};

const TOC_FLASH_STATES = new WeakMap<object, TocFlashState>();

const getTocFlashState = (target: object): TocFlashState => {
  let state = TOC_FLASH_STATES.get(target);
  if (!state) {
    state = { key: null, listeners: new Set(), timer: null };
    TOC_FLASH_STATES.set(target, state);
  }
  return state;
};

const flashTocHeadingTarget = (target: object, key: NodeKey) => {
  const trigger = () => {
    const state = getTocFlashState(target);
    if (state.timer !== null) clearTimeout(state.timer);
    state.key = key;
    for (const listener of [...state.listeners]) listener();
    state.timer = setTimeout(() => {
      state.key = null;
      state.timer = null;
      for (const listener of [...state.listeners]) listener();
    }, 1600);
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(trigger);
  } else {
    trigger();
  }
};

const readHeadingOutlineEntries = (
  editor: ReturnType<typeof useEditor>
): readonly HeadingOutlineEntry[] => {
  if (!hasPlugin(editor, TocPlugin)) return [];

  return tocHeadings(editor).map((item) => {
    const entry = elementOf(editor, item.key);
    const raw =
      entry && isElementNode(entry.node)
        ? (entry.node as Readonly<{ id?: unknown }>).id
        : undefined;
    const region = tocFoldRegion(editor, { key: item.key, kind: 'key' });

    return {
      foldStartIndex: region ? region.startIndex : -1,
      id: typeof raw === 'string' && raw.length > 0 ? raw : null,
      isFirstBlock: Boolean(entry && entry.at === 0),
      item,
    };
  });
};

const buildItemsWithOutline = (
  headingEntries: readonly HeadingOutlineEntry[],
  foldSnapshot: ReturnType<typeof useTocFoldSnapshot>,
  hoistState: ReturnType<typeof useTocHoistState>
) =>
  headingEntries.map(({ foldStartIndex, id, item }) => {
    const regionIndex =
      foldSnapshot && foldStartIndex >= 0
        ? foldSnapshot.regions.findRegionAtStart(foldStartIndex)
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

const InsideTocHoistContext = React.createContext(false);

function TocOutlineRoot({ children, mounted }: SlotProps) {
  const isInsideHoist = React.useContext(InsideTocHoistContext);
  const scope = useScope();
  const { editor } = scope;
  const editableRef = React.useMemo(
    () => ({ current: (mounted?.host as HTMLDivElement | null) ?? null }),
    [mounted]
  );
  const hoistState = useTocHoistState();
  const hoistTargetId = hoistState?.targetId ?? null;

  React.useLayoutEffect(() => {
    if (!isInsideHoist && hoistTargetId !== null) {
      const host = mounted?.host ?? getEditableElement(editor);
      const scrollEl =
        host?.closest<HTMLElement>('[data-slot="editor-container"]') ?? host;
      scrollEl?.scrollTo({ top: 0 });
    }
  }, [editor, hoistTargetId, isInsideHoist, mounted]);

  if (isInsideHoist || !hoistState || hoistState.status === 'root') {
    return children;
  }
  return (
    <InsideTocHoistContext.Provider value={true}>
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
              onClick={() => tocUnhoist(scope)}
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
                      onClick={() => tocHoist(scope, crumb.id)}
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
                onClick={() => tocHoistController(scope).fallbackToAncestor()}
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
          onClick={() => tocUnhoist(scope)}
          size="xs"
          variant="outline"
        >
          Show full document
        </Button>
      </nav>
      <TocHoistLensView editableRef={editableRef}>{children}</TocHoistLensView>
    </InsideTocHoistContext.Provider>
  );
}

type TocOutlineRowSharedProps = {
  collapsed: boolean;
  foldable: boolean;
  hasFoldable: boolean;
  isHoisted: boolean;
  item: OutlineHeading;
};

type TocOutlineRowProps = TocOutlineRowSharedProps &
  (
    | {
        isScroll: boolean;
        level: (typeof indentLevels)[number];
        topOffset: number;
        variant: 'block';
      }
    | {
        active: boolean;
        depth: (typeof sidebarDepths)[number];
        onNavigate: (key: Heading['key']) => void;
        variant: 'sidebar';
      }
  );

function TocOutlineRow(props: TocOutlineRowProps) {
  const { collapsed, foldable, hasFoldable, isHoisted, item } = props;
  const scope = useScope();
  const { editor } = scope;
  const layoutIntrospector = usePluginStore(TocPlugin, 'layoutIntrospector');
  const fallbackPageLocation = useTocHeadingPage(item.key);
  const pageLocation =
    layoutIntrospector != null
      ? tocPageOfHeading(editor, item.key)
      : fallbackPageLocation;
  const pageNumber = pageLocation?.displayPageNumber ?? null;
  const isSidebar = props.variant === 'sidebar';

  return (
    <div
      className={
        isSidebar
          ? sidebarRowVariants({ depth: props.depth })
          : tocIndentVariants({ level: props.level })
      }
      data-slot="toc-item"
      data-state={collapsed ? 'collapsed' : 'expanded'}
    >
      {foldable ? (
        <Button
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Unfold' : 'Fold'} ${item.title}`}
          className={cn(
            'shrink-0 text-muted-foreground hover:text-foreground',
            isSidebar ? 'size-5 hover:bg-accent/60' : 'size-6 hover:bg-accent'
          )}
          data-slot="toc-fold-toggle"
          data-state={collapsed ? 'collapsed' : 'expanded'}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            tocToggleFold(scope, item.key);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerDown={(event) => event.stopPropagation()}
          size="icon-xs"
          variant="ghost"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'transition-transform duration-150',
              isSidebar ? 'size-3' : 'size-3.5',
              !collapsed && 'rotate-90'
            )}
          />
        </Button>
      ) : hasFoldable ? (
        <span
          aria-hidden
          className={cn('shrink-0', isSidebar ? 'size-5' : 'size-6')}
        />
      ) : null}
      <Button
        aria-current={isSidebar && props.active ? 'location' : undefined}
        className={cn(
          isSidebar
            ? sidebarItemVariants({ active: props.active })
            : 'flex h-auto min-w-0 flex-1 cursor-pointer items-baseline justify-between gap-2 rounded-sm px-1 py-1.5 text-start font-medium text-muted-foreground group-data-[editor-selection-mode~=text]/selected:text-foreground hover:bg-accent hover:text-foreground',
          pageNumber !== null
            ? hasFoldable && (isSidebar ? 'pe-6' : 'pe-7')
            : foldable &&
                (isSidebar
                  ? isHoisted
                    ? 'pe-6'
                    : 'group-focus-within/toc-item:pe-6 group-hover/toc-item:pe-6'
                  : isHoisted
                    ? 'pe-7'
                    : 'group-focus-within/toc-item:pe-7 group-hover/toc-item:pe-7')
        )}
        data-slot="toc-heading"
        onClick={(event) => {
          event.preventDefault();
          if (isSidebar) {
            props.onNavigate(item.key);
          } else {
            navigateToTocHeading(scope, item.key, {
              flashAttributes: BLOCK_FLASH_ATTRIBUTES,
              scroll: props.isScroll,
              topOffset: props.topOffset,
            });
          }
          flashTocHeadingTarget(scope, item.key);
        }}
        variant="ghost"
      >
        <span
          className={cn(
            'min-w-0 truncate',
            !isSidebar && 'underline decoration-[0.5px] underline-offset-4'
          )}
        >
          {item.title}
        </span>
        {pageNumber !== null && (
          <span
            className={cn(
              'shrink-0 font-normal text-muted-foreground tabular-nums group-data-[editor-selection-mode~=text]/selected:text-foreground',
              isSidebar ? 'text-[11px]' : 'text-xs'
            )}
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
            'absolute top-1/2 right-0.5 shrink-0 -translate-y-1/2 text-muted-foreground hover:text-foreground',
            isSidebar ? 'size-5 hover:bg-accent/60' : 'size-6 hover:bg-accent',
            isHoisted
              ? 'bg-accent text-foreground opacity-100'
              : 'opacity-0 focus-visible:opacity-100 group-focus-within/toc-item:opacity-100 group-hover/toc-item:opacity-100'
          )}
          data-slot="toc-hoist-toggle"
          data-state={isHoisted ? 'active' : 'inactive'}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (isHoisted) tocUnhoist(scope);
            else tocHoist(scope, item.key);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerDown={(event) => event.stopPropagation()}
          size="icon-xs"
          variant="ghost"
        >
          <Maximize2
            aria-hidden
            className={isSidebar ? 'size-2.5' : 'size-3'}
          />
        </Button>
      )}
    </div>
  );
}

export function TocElement({
  isScroll = true,
  topOffset = 80,
  ...props
}: EditorElementProps & {
  isScroll?: boolean;
  topOffset?: number;
}) {
  const foldSnapshot = useTocFoldSnapshot();
  const hoistState = useTocHoistState();
  const headingEntries = useEditorSelector(readHeadingOutlineEntries, {
    dependsOn: 'document',
    equalityFn: sameHeadingOutlineEntries,
  });

  const visibleEntries =
    hoistState?.status === 'active'
      ? headingEntries
      : omitLeadingDocumentTitle(headingEntries);
  const minLevel =
    visibleEntries.length > 0
      ? Math.min(...visibleEntries.map(({ item }) => item.level))
      : 1;
  const itemsWithOutline = buildItemsWithOutline(
    visibleEntries,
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
            <TocOutlineRow
              collapsed={collapsed}
              foldable={foldable}
              hasFoldable={hasFoldable}
              isHoisted={isHoisted}
              isScroll={isScroll}
              item={item}
              key={item.key}
              level={indentLevels[item.level - minLevel] ?? 1}
              topOffset={topOffset}
              variant="block"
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
  const editable = getEditableElement(editor);
  const foldSnapshot = useTocFoldSnapshot();
  const hoistState = useTocHoistState();
  const headingEntries = useEditorSelector(readHeadingOutlineEntries, {
    dependsOn: 'document',
    equalityFn: sameHeadingOutlineEntries,
  });
  const headingItems = React.useMemo(
    () => headingEntries.map(({ item }) => item),
    [headingEntries]
  );
  const showSidebar =
    headingEntries.length >= 2 || hoistState?.status === 'active';
  const { activeKey, navigate } = useTocActiveHeading(headingItems, {
    enabled: showSidebar,
    flashAttributes: SIDEBAR_FLASH_ATTRIBUTES,
    topOffset,
  });
  const [hasGutter, setHasGutter] = React.useState(false);

  React.useLayoutEffect(() => {
    if (!editable) return undefined;

    const measure = () =>
      setHasGutter(
        Number.parseFloat(getComputedStyle(editable).paddingLeft) >= 48
      );
    measure();

    return observeResize(editable, measure);
  }, [editable]);

  if (!showSidebar) return null;

  const minLevel =
    headingEntries.length > 0
      ? Math.min(...headingEntries.map(({ item }) => item.level))
      : 1;
  const depthOf = (item: OutlineHeading) =>
    sidebarDepths[item.level - minLevel] ?? 2;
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
                  <TocOutlineRow
                    active={item.key === activeKey}
                    collapsed={collapsed}
                    depth={depthOf(item)}
                    foldable={foldable}
                    hasFoldable={hasFoldable}
                    isHoisted={isHoisted}
                    item={item}
                    key={item.key}
                    onNavigate={navigate}
                    variant="sidebar"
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

function TocFoldPlaceholder({ widget }: WidgetProps) {
  const scope = useScope();
  const parts = widget.split(':');
  const startIndex = Number(parts[1]);
  const endIndex = Number(parts[2]);
  if (!Number.isFinite(startIndex) || !Number.isFinite(endIndex)) return null;
  const hiddenCount = Math.max(1, endIndex - startIndex + 1);

  return (
    <div className="my-1 flex items-center" data-slot="toc-fold-placeholder">
      <button
        aria-label={`Expand ${hiddenCount} hidden ${hiddenCount === 1 ? 'block' : 'blocks'}`}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          tocUnfold(scope, startIndex - 1);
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

function TocHoistHideWidget() {
  return null;
}

const tocUiDecorations = [
  provide(decorationFacet, {
    decorate: ({ editor, scope }) => {
      const view = scope ?? editor;
      const flashKey = TOC_FLASH_STATES.get(view)?.key;
      const decorations: Array<
        | {
            readonly attrs: Readonly<Record<string, string>>;
            readonly kind: 'node';
            readonly node: NodeKey;
          }
        | {
            readonly block: true;
            readonly key: string;
            readonly kind: 'replace';
            readonly range: {
              readonly anchor: ReturnType<typeof point>;
              readonly focus: ReturnType<typeof point>;
            };
          }
      > = [];
      if (flashKey && elementOf(editor, flashKey)) {
        decorations.push({
          attrs: { 'data-nav-target': 'true' },
          kind: 'node',
          node: flashKey,
        });
      }
      if (hasPlugin(editor, TocPlugin)) {
        const hoist = tocHoistController(view).snapshot();
        if (hoist.status === 'active' && hoist.range) {
          const docSize = editor.state.doc.size();
          const startPos = hoist.range.anchor.pos;
          const endPos = hoist.range.focus.pos;
          if (startPos > 0) {
            decorations.push({
              block: true,
              key: `toc-hoist-hide:before:${startPos}`,
              kind: 'replace',
              range: {
                anchor: point(0),
                focus: point(startPos, undefined, -1),
              },
            });
          }
          if (endPos < docSize) {
            decorations.push({
              block: true,
              key: `toc-hoist-hide:after:${endPos}`,
              kind: 'replace',
              range: {
                anchor: point(endPos),
                focus: point(docSize, undefined, -1),
              },
            });
          }
        }
      }
      return decorations;
    },
    observe: ({ editor, refresh, scope }) => {
      const view = scope ?? editor;
      const flashState = getTocFlashState(view);
      flashState.listeners.add(refresh);
      const unsubHoist = hasPlugin(editor, TocPlugin)
        ? tocHoistController(view).subscribe(refresh)
        : undefined;
      return () => {
        flashState.listeners.delete(refresh);
        unsubHoist?.();
      };
    },
    pluginKey: TocPlugin.key,
  }),
];

export const TocKit = [
  TocPlugin,
  ...tocUiDecorations,
  nodeView({ component: TocElement, type: TocPlugin.key }),
  widgetView({ component: TocFoldPlaceholder, name: 'toc-fold' }),
  widgetView({ component: TocHoistHideWidget, name: 'toc-hoist-hide' }),
  slotView('wrapRoot', TocOutlineRoot),
];

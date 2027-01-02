'use client';

import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpDownIcon,
  CalendarDaysIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  KanbanIcon,
  LayersIcon,
  LayoutGridIcon,
  ListFilterIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  TableIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  DATABASE_LAYOUTS,
  type DatabaseEdit,
  type DatabaseLayout,
  type DatabaseModel,
  type DatabaseProperties,
  type DatabaseRowTemplate,
  type DatabaseView,
  isBoardProperty,
  isGroupableProperty,
  MAX_NAME_LENGTH,
  MAX_VIEWS,
  type ViewConfigPatch,
  viewDisplayName,
} from 'platejs/database';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

import { stopNonEscapeKeys } from './database-cell';
import {
  DatabaseFilterBar,
  PropertySearchList,
  SortPopoverContent,
  TemplatesMenu,
} from './database-toolbar-filters';
import {
  type AddRow,
  dateProperties,
  NO_MOTION,
  resolveDateProperty,
  useHorizontalScrollFade,
} from './database-views';

export { DatabaseFilterBar };

/** Icon and label for every view layout, in picker order. */
export const LAYOUTS: Readonly<
  Record<DatabaseLayout, { icon: ReactNode; label: string }>
> = {
  board: { icon: <KanbanIcon />, label: 'Board' },
  calendar: { icon: <CalendarDaysIcon />, label: 'Calendar' },
  chart: { icon: <ChartColumnIcon />, label: 'Chart' },
  gallery: { icon: <LayoutGridIcon />, label: 'Gallery' },
  list: { icon: <ListIcon />, label: 'List' },
  table: { icon: <TableIcon />, label: 'Table' },
  timeline: { icon: <ChartGanttIcon />, label: 'Timeline' },
};

const GROUPABLE_LAYOUTS = new Set<DatabaseLayout>([
  'board',
  'gallery',
  'list',
  'table',
]);

/** Whether a layout renders grouped sections. */
export const canGroupLayout = (layout: DatabaseLayout) =>
  GROUPABLE_LAYOUTS.has(layout);

/** View patch for switching layouts, carrying a board-safe `groupBy`. */
export function layoutPatch(
  database: DatabaseModel,
  view: Pick<DatabaseView, 'groupBy'> | null,
  layout: DatabaseLayout
) {
  if (layout !== 'board') return { layout };

  const current = database.properties.find(
    (property) => property.id === view?.groupBy
  );
  const fallback = database.properties.find(isBoardProperty);

  return {
    groupBy: isBoardProperty(current) ? current.id : (fallback?.id ?? null),
    layout,
  };
}

const menuItemClassName =
  'flex min-h-12 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-40 md:min-h-0 md:rounded md:px-2 md:py-1 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:py-1.5 pointer-coarse:text-sm [&_svg]:size-4 [&_svg]:shrink-0 md:[&_svg]:size-3.5 pointer-coarse:[&_svg]:size-4';

function LayoutGrid({
  active,
  database,
  onPick,
}: {
  database: DatabaseModel;
  onPick: (layout: DatabaseLayout) => void;
  active?: DatabaseLayout;
}) {
  const hasBoardProperty = database.properties.some(isBoardProperty);

  return (
    <div className="grid grid-cols-4 gap-1">
      {DATABASE_LAYOUTS.map((layout) => {
        const disabled = layout === 'board' && !hasBoardProperty;

        return (
          <button
            aria-pressed={active === undefined ? undefined : active === layout}
            className={cn(
              'flex flex-col items-center gap-1 rounded-md border px-1 py-2 text-xs transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4',
              active === layout
                ? 'border-ring bg-accent text-foreground'
                : 'border-transparent text-muted-foreground'
            )}
            disabled={disabled}
            key={layout}
            onClick={() => onPick(layout)}
            title={
              disabled ? 'Add a select or status property first' : undefined
            }
            type="button"
          >
            {LAYOUTS[layout].icon}
            {LAYOUTS[layout].label}
          </button>
        );
      })}
    </div>
  );
}

const toolbarFocusRingClassName =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

const primaryToolbarFocusRingClassName = cn(
  toolbarFocusRingClassName,
  'focus-visible:shadow-[inset_0_0_0_4px_var(--background)]'
);

const tabButtonClassName = cn(
  'inline-flex h-12 min-h-12 shrink-0 touch-manipulation items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors hover:bg-accent active:bg-accent/80 disabled:opacity-50 md:h-7 md:min-h-0 md:gap-1 md:px-2 md:text-xs pointer-coarse:h-12 pointer-coarse:min-h-12 pointer-coarse:gap-1.5 pointer-coarse:px-3 pointer-coarse:text-sm [&_svg]:size-4 md:[&_svg]:size-3.5 pointer-coarse:[&_svg]:size-4',
  toolbarFocusRingClassName
);

const iconButtonClassName = cn(
  'inline-flex h-11 min-h-11 min-w-11 shrink-0 touch-manipulation items-center justify-center gap-1 rounded-md px-2 text-sm transition-colors hover:bg-accent hover:text-foreground active:bg-accent/80 disabled:opacity-50 md:h-7 md:min-h-0 md:min-w-0 md:rounded md:px-1.5 md:text-xs pointer-coarse:h-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:rounded-md pointer-coarse:px-2 pointer-coarse:text-sm [&_svg]:size-4 md:[&_svg]:size-3.5 pointer-coarse:[&_svg]:size-4',
  toolbarFocusRingClassName
);

function ViewMenuPopover({
  anchorEl,
  database,
  edit,
  onOpenChange,
  onSelectView,
  open,
  view,
  viewIndex,
}: {
  anchorEl: HTMLElement | null;
  database: DatabaseModel;
  edit: DatabaseEdit;
  onOpenChange: (open: boolean) => void;
  onSelectView: (viewId: string) => void;
  open: boolean;
  view: DatabaseView;
  viewIndex: number;
}) {
  const [nameDraft, setNameDraft] = useState(view.name ?? '');
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setNameDraft(view.name ?? '');
  }
  const groupCandidates = database.properties.filter(
    view.layout === 'board' ? isBoardProperty : isGroupableProperty
  );
  const dateCandidates = dateProperties(database.properties);
  const canDelete = database.views.length > 1;
  const canDuplicate = database.views.length < MAX_VIEWS;
  const canMoveLeft = viewIndex > 0;
  const canMoveRight = viewIndex < database.views.length - 1;

  const commitName = () => {
    const trimmed = nameDraft.trim();
    const next = trimmed.length > 0 ? trimmed : null;

    if (next !== view.name) {
      edit.setView(view.id, { name: next });
    }
  };

  const move = (direction: -1 | 1) => {
    const ids = database.views.map((item) => item.id);
    const targetIndex = viewIndex + direction;

    if (targetIndex < 0 || targetIndex >= ids.length) return;

    const [moved] = ids.splice(viewIndex, 1);

    ids.splice(targetIndex, 0, moved);
    edit.reorderViews(ids);
    onOpenChange(false);
  };

  const activeDate = resolveDateProperty(database.properties, view);

  return (
    <FloatingPopover
      onOpenChange={(nextOpen) => {
        if (nextOpen) setNameDraft(view.name ?? '');
        onOpenChange(nextOpen);
      }}
      open={open}
    >
      <FloatingPopoverAnchor element={anchorEl} />
      <FloatingPopoverContent
        align="start"
        className="max-h-[min(36rem,calc(100dvh-var(--editor-mobile-inset-bottom,0px)-7rem))] w-72 space-y-2 overflow-y-auto p-2 text-sm"
        onKeyDown={stopNonEscapeKeys}
        onInitialFocus={(event) => {
          if (
            typeof window !== 'undefined' &&
            window.matchMedia?.('(pointer: coarse)').matches
          ) {
            event.preventDefault();
          }
        }}
      >
        <input
          aria-label="View name"
          className="h-12 w-full rounded-md border border-input bg-background px-2.5 py-1 text-base outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring md:h-auto md:rounded md:px-2 md:text-sm pointer-coarse:h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:text-base"
          maxLength={MAX_NAME_LENGTH}
          onBlur={commitName}
          onChange={(event) => setNameDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitName();
              onOpenChange(false);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setNameDraft(view.name ?? '');
              onOpenChange(false);
            }
          }}
          placeholder={LAYOUTS[view.layout].label}
          value={nameDraft}
        />

        <div className="space-y-1 border-t border-border pt-2">
          <div className="px-1 text-xs text-muted-foreground">Layout</div>
          <LayoutGrid
            active={view.layout}
            database={database}
            onPick={(layout) => {
              if (layout !== view.layout) {
                edit.setView(view.id, layoutPatch(database, view, layout));
              }
            }}
          />
        </div>

        {canGroupLayout(view.layout) && groupCandidates.length > 0 && (
          <div className="space-y-1 border-t border-border pt-2">
            <div className="px-1 text-xs text-muted-foreground">Group by</div>
            <div className="flex flex-col gap-0.5">
              {view.layout !== 'board' && (
                <button
                  className="flex min-h-12 items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded md:px-2 md:py-1 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:py-1.5 pointer-coarse:text-sm"
                  onClick={() => edit.setView(view.id, { groupBy: null })}
                  type="button"
                >
                  <span className="text-muted-foreground">None</span>
                  {!groupCandidates.some(
                    (property) => property.id === view.groupBy
                  ) && <CheckIcon className="size-3.5 shrink-0" />}
                </button>
              )}
              {groupCandidates.map((property) => {
                const active =
                  property.id ===
                  (view.layout === 'board'
                    ? (groupCandidates.find((item) => item.id === view.groupBy)
                        ?.id ?? groupCandidates[0].id)
                    : view.groupBy);

                return (
                  <button
                    className="flex min-h-12 items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded md:px-2 md:py-1 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:py-1.5 pointer-coarse:text-sm"
                    key={property.id}
                    onClick={() => {
                      if (!active) {
                        edit.setView(view.id, { groupBy: property.id });
                      }
                    }}
                    type="button"
                  >
                    <span className="truncate">{property.name}</span>
                    {active && <CheckIcon className="size-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(view.layout === 'calendar' || view.layout === 'timeline') && (
          <div className="space-y-1 border-t border-border pt-2">
            <div className="px-1 text-xs text-muted-foreground">Date by</div>
            {dateCandidates.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                Using created time. Add a date property to plan by date.
              </p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {dateCandidates.map((property) => (
                  <button
                    className="flex min-h-12 items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded md:px-2 md:py-1 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:py-1.5 pointer-coarse:text-sm"
                    key={property.id}
                    onClick={() =>
                      edit.setView(view.id, {
                        configPatch: { datePropertyId: property.id },
                      })
                    }
                    type="button"
                  >
                    <span className="truncate">{property.name}</span>
                    {activeDate?.id === property.id && (
                      <CheckIcon className="size-3.5 shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="space-y-0.5 border-t border-border pt-1">
          {database.views.length > 1 && (
            <>
              <button
                className={menuItemClassName}
                disabled={!canMoveLeft}
                onClick={() => move(-1)}
                type="button"
              >
                <ArrowLeftIcon />
                Move left
              </button>
              <button
                className={menuItemClassName}
                disabled={!canMoveRight}
                onClick={() => move(1)}
                type="button"
              >
                <ArrowRightIcon />
                Move right
              </button>
            </>
          )}
          <button
            className={menuItemClassName}
            disabled={!canDuplicate}
            onClick={() => {
              onOpenChange(false);
              void edit.duplicateView(view.id).then((created) => {
                if (created) onSelectView(created.id);
              });
            }}
            type="button"
          >
            <CopyIcon />
            Duplicate view
          </button>
          <button
            className={cn(
              menuItemClassName,
              'text-destructive hover:bg-destructive/10'
            )}
            disabled={!canDelete}
            onClick={() => {
              onOpenChange(false);
              const fallback = database.views.find(
                (item) => item.id !== view.id
              );

              void edit.deleteView(view.id).then((deleted) => {
                if (deleted && fallback) onSelectView(fallback.id);
              });
            }}
            title={canDelete ? undefined : 'Cannot delete the last view'}
            type="button"
          >
            <Trash2Icon />
            Delete view
          </button>
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

export function DatabaseViewTabs({
  activeView,
  database,
  edit,
  onSelectView,
  saving,
}: {
  activeView: DatabaseView;
  database: DatabaseModel;
  edit: DatabaseEdit | null;
  onSelectView: (viewId: string) => void;
  saving?: boolean;
}) {
  const [menuViewId, setMenuViewId] = useState<string | null>(null);
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLButtonElement | null>(
    null
  );
  const [addOpen, setAddOpen] = useState(false);
  const activeViewIndex = Math.max(
    0,
    database.views.findIndex((view) => view.id === activeView.id)
  );
  const {
    attach: attachTablist,
    canScrollLeft,
    canScrollRight,
    scrollRef: tablistRef,
  } = useHorizontalScrollFade<HTMLDivElement>(
    `${activeView.id}:${database.views.length}`
  );
  const canAdd = database.views.length < MAX_VIEWS;

  useEffect(() => {
    const list = tablistRef.current;
    if (!list || list.scrollWidth <= list.clientWidth) return;

    const activeTab = list.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    );
    if (!activeTab) return;

    const pad = 16;
    const listRect = list.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();

    if (tabRect.right + pad > listRect.right) {
      list.scrollLeft += tabRect.right + pad - listRect.right;
    } else if (tabRect.left - pad < listRect.left) {
      list.scrollLeft -= listRect.left - (tabRect.left - pad);
    }
  }, [activeView.id, tablistRef]);

  const handleAddView = (layout: DatabaseLayout) => {
    if (!edit) return;

    setAddOpen(false);
    void edit
      .createView(layoutPatch(database, null, layout))
      .then((created) => {
        if (created) onSelectView(created.id);
      });
  };

  return (
    <div className="relative max-w-full min-w-0">
      <div
        className="flex max-w-full min-w-0 [scrollbar-width:none] flex-nowrap items-center gap-1 overflow-x-auto text-muted-foreground max-sm:pr-9"
        onKeyDown={(event) => {
          if (
            menuViewId !== null ||
            !(event.target instanceof HTMLElement) ||
            event.target.getAttribute('role') !== 'tab'
          ) {
            return;
          }
          const tabs = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              '[role="tab"]'
            ),
          ];
          const index = tabs.indexOf(event.target);

          if (index === -1 || tabs.length < 2) return;

          let nextIndex = -1;

          if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
          else if (event.key === 'ArrowLeft') {
            nextIndex = (index - 1 + tabs.length) % tabs.length;
          } else if (event.key === 'Home') nextIndex = 0;
          else if (event.key === 'End') nextIndex = tabs.length - 1;

          if (nextIndex === -1) return;

          event.preventDefault();
          tabs[nextIndex].focus({ preventScroll: true });
        }}
        onMouseDown={(event) => {
          event.stopPropagation();
        }}
        ref={attachTablist}
        role="tablist"
        tabIndex={-1}
      >
        {database.views.map((view) => {
          const active = view.id === activeView.id;
          const { icon } = LAYOUTS[view.layout];

          return (
            <button
              aria-expanded={
                active && edit ? menuViewId === view.id : undefined
              }
              aria-haspopup={active && edit ? 'dialog' : undefined}
              aria-selected={active}
              className={cn(
                tabButtonClassName,
                active && 'bg-accent font-medium text-foreground'
              )}
              key={view.id}
              onClick={(event) => {
                if (active) {
                  if (edit) {
                    setMenuAnchorEl(event.currentTarget);
                    setMenuViewId((current) =>
                      current === view.id ? null : view.id
                    );
                  }
                  return;
                }

                const tab = event.currentTarget;

                setMenuViewId(null);
                if (tab.ownerDocument.activeElement !== tab) {
                  tab.focus({ preventScroll: true });
                }
                onSelectView(view.id);
              }}
              role="tab"
              title={active && edit ? 'Click for view options' : undefined}
              type="button"
            >
              {icon}
              <span className="max-w-36 truncate">{viewDisplayName(view)}</span>
            </button>
          );
        })}
        {edit && (
          <Popover onOpenChange={setAddOpen} open={addOpen}>
            <PopoverTrigger
              render={
                <button
                  aria-label="Add view"
                  className={cn(
                    'inline-flex size-12 min-h-12 min-w-12 shrink-0 touch-manipulation items-center justify-center rounded-full hover:bg-accent hover:text-foreground active:bg-accent/80 disabled:opacity-50 md:size-7 md:min-h-0 md:min-w-0 pointer-coarse:size-12 pointer-coarse:min-h-12 pointer-coarse:min-w-12 [&_svg]:size-4 md:[&_svg]:size-3.5 pointer-coarse:[&_svg]:size-4',
                    toolbarFocusRingClassName
                  )}
                  disabled={!canAdd}
                  title={
                    canAdd ? 'Add view' : `Maximum ${MAX_VIEWS} views reached`
                  }
                  type="button"
                >
                  <PlusIcon />
                </button>
              }
            />
            <PopoverContent
              align="start"
              className={cn(
                'w-80 max-w-[calc(100vw-2rem)] p-2 text-sm',
                NO_MOTION
              )}
              onKeyDown={stopNonEscapeKeys}
            >
              <p className="px-1 pb-1.5 text-xs text-muted-foreground">
                Add a view
              </p>
              <LayoutGrid database={database} onPick={handleAddView} />
            </PopoverContent>
          </Popover>
        )}
        {saving && (
          <span className="ml-1 text-xs text-muted-foreground">Saving…</span>
        )}
      </div>
      {edit && (
        <ViewMenuPopover
          anchorEl={menuAnchorEl}
          database={database}
          edit={edit}
          onOpenChange={(open) => setMenuViewId(open ? activeView.id : null)}
          onSelectView={onSelectView}
          open={menuViewId === activeView.id}
          view={activeView}
          viewIndex={activeViewIndex}
        />
      )}
      {canScrollLeft && (
        <div
          className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center bg-linear-to-r from-background from-65% via-background/90 to-transparent pr-4"
          data-database-tabs-scroll-fade="left"
        >
          <button
            aria-label="Scroll views left"
            className={cn(
              'pointer-events-auto inline-flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-full border border-border/80 bg-background text-muted-foreground shadow-2xs transition-colors hover:bg-accent hover:text-foreground active:bg-accent/80 md:size-6',
              toolbarFocusRingClassName
            )}
            onClick={() => {
              const list = tablistRef.current;
              if (!list) return;
              list.scrollBy({
                behavior: 'smooth',
                left: -Math.max(140, Math.round(list.clientWidth * 0.6)),
              });
            }}
            tabIndex={-1}
            title="Previous views"
            type="button"
          >
            <ChevronLeftIcon className="size-3.5" />
          </button>
        </div>
      )}
      {canScrollRight && (
        <div
          className="pointer-events-none absolute inset-y-0 right-0 z-10 flex items-center bg-linear-to-l from-background from-65% via-background/90 to-transparent pl-4"
          data-database-tabs-scroll-fade="right"
        >
          <button
            aria-label="Scroll views right"
            className={cn(
              'pointer-events-auto inline-flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-full border border-border/80 bg-background text-muted-foreground shadow-2xs transition-colors hover:bg-accent hover:text-foreground active:bg-accent/80 md:size-6',
              toolbarFocusRingClassName
            )}
            onClick={() => {
              const list = tablistRef.current;
              if (!list) return;
              list.scrollBy({
                behavior: 'smooth',
                left: Math.max(140, Math.round(list.clientWidth * 0.6)),
              });
            }}
            tabIndex={-1}
            title="More views"
            type="button"
          >
            <ChevronRightIcon className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

const NO_TEMPLATES: readonly DatabaseRowTemplate[] = [];

type ToolbarMenu =
  | 'filter'
  | 'group'
  | 'props'
  | 'search'
  | 'sort'
  | 'templates';

export function DatabaseQueryToolbar({
  canEditProperties,
  className,
  edit = null,
  filterBarOpen,
  groupBy = null,
  onAddFilter,
  onAddRow,
  onGroupByChange,
  onPatchConfig,
  onPopoverOpenChange,
  onSearchChange,
  onToggleFilterBar,
  properties,
  searchQuery,
  templates = NO_TEMPLATES,
  view,
}: {
  canEditProperties: boolean;
  filterBarOpen: boolean;
  onAddFilter: (property: DatabaseProperties[number]) => void;
  onPatchConfig: (patch: ViewConfigPatch) => void;
  onSearchChange: (next: string) => void;
  onToggleFilterBar: () => void;
  properties: DatabaseProperties;
  searchQuery: string;
  view: DatabaseView;
  className?: string;
  edit?: DatabaseEdit | null;
  groupBy?: string | null;
  onAddRow?: AddRow;
  onGroupByChange?: (propertyId: string | null) => void;
  onPopoverOpenChange?: (open: boolean) => void;
  templates?: readonly DatabaseRowTemplate[];
}) {
  const [menus, setMenus] = useState<Readonly<Record<ToolbarMenu, boolean>>>({
    filter: false,
    group: false,
    props: false,
    search: false,
    sort: false,
    templates: false,
  });
  const menusRef = useRef(menus);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const filterPickerOpen = menus.filter;
  const sortOpen = menus.sort;
  const propsOpen = menus.props;
  const searchOpen = menus.search;
  const setMenu = (menu: ToolbarMenu, open: boolean) => {
    const next = { ...menusRef.current, [menu]: open };
    menusRef.current = next;
    setMenus(next);
    onPopoverOpenChange?.(Object.values(next).some(Boolean));
  };
  const handleFilterPickerOpenChange = (open: boolean) =>
    setMenu('filter', open);
  const handleSortOpenChange = (open: boolean) => setMenu('sort', open);
  const handlePropsOpenChange = (open: boolean) => setMenu('props', open);
  const handleSearchOpenChange = (open: boolean) => setMenu('search', open);
  const groupCandidates = properties.filter(
    view.layout === 'board' ? isBoardProperty : isGroupableProperty
  );
  const activeGroup = groupCandidates.find(
    (property) => property.id === groupBy
  );

  const filterCount = view.config.filters.length;
  const sortCount = view.config.sorts.length;
  const hiddenSet = new Set(view.config.hiddenProperties);
  const valueProps = properties.filter((property) => property.type !== 'title');
  const hiddenCount = valueProps.filter((p) => hiddenSet.has(p.id)).length;
  const { sorts } = view.config;
  const showSearchInput = searchOpen || searchQuery.length > 0;
  const hasTemplatesMenu = Boolean(
    edit && (templates.length > 0 || edit.templates)
  );
  const { attach: attachToolbar, canScrollRight: canScrollToolbarRight } =
    useHorizontalScrollFade<HTMLDivElement>(
      `${showSearchInput}:${filterCount}:${sortCount}:${hiddenCount}:${Boolean(onAddRow)}`
    );

  return (
    <div
      className={cn(
        'flex max-w-full min-w-0 items-center gap-1 md:gap-0.5 pointer-coarse:gap-1',
        className
      )}
    >
      <div className="relative min-w-0">
        <div
          className="flex max-w-full min-w-0 [scrollbar-width:none] flex-nowrap items-center gap-1 overflow-x-auto text-foreground/75 md:gap-0.5 pointer-coarse:gap-1"
          data-database-query-toolbar=""
          ref={attachToolbar}
        >
          {filterCount === 0 ? (
            <Popover
              onOpenChange={handleFilterPickerOpenChange}
              open={filterPickerOpen}
            >
              <PopoverTrigger
                aria-label="Filter"
                className={cn(
                  iconButtonClassName,
                  (filterPickerOpen || filterBarOpen) &&
                    'bg-accent text-accent-foreground'
                )}
                title="Filter"
                type="button"
              >
                <ListFilterIcon />
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className={cn('w-52 p-1.5 text-xs', NO_MOTION)}
                onKeyDown={stopNonEscapeKeys}
              >
                <PropertySearchList
                  onSelect={(property) => {
                    handleFilterPickerOpenChange(false);
                    onAddFilter(property);
                  }}
                  properties={properties}
                />
              </PopoverContent>
            </Popover>
          ) : (
            <button
              aria-label="Filter"
              aria-expanded={filterBarOpen}
              className={cn(
                iconButtonClassName,
                'bg-accent text-accent-foreground'
              )}
              onClick={onToggleFilterBar}
              title="Filter"
              type="button"
            >
              <ListFilterIcon />
              <span className="rounded-full bg-editor-primary/15 px-1 text-xs leading-4 font-medium">
                {filterCount}
              </span>
            </button>
          )}

          {onGroupByChange &&
            canGroupLayout(view.layout) &&
            groupCandidates.length > 0 && (
              <Popover
                onOpenChange={(open) => setMenu('group', open)}
                open={menus.group}
              >
                <PopoverTrigger
                  aria-label="Group"
                  className={cn(
                    iconButtonClassName,
                    activeGroup &&
                      view.layout !== 'board' &&
                      'bg-accent text-accent-foreground'
                  )}
                  title={
                    activeGroup ? `Grouped by ${activeGroup.name}` : 'Group'
                  }
                  type="button"
                >
                  <LayersIcon />
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className={cn('w-56 space-y-0.5 p-1 text-xs', NO_MOTION)}
                  onKeyDown={stopNonEscapeKeys}
                >
                  <p className="px-2 pt-1 pb-1.5 text-muted-foreground">
                    Group by
                  </p>
                  {view.layout !== 'board' && (
                    <button
                      className="flex min-h-12 w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded md:px-2 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:text-sm"
                      onClick={() => {
                        onGroupByChange(null);
                        setMenu('group', false);
                      }}
                      type="button"
                    >
                      <span className="text-muted-foreground">None</span>
                      {!activeGroup && (
                        <CheckIcon className="size-3.5 shrink-0" />
                      )}
                    </button>
                  )}
                  {groupCandidates.map((property) => (
                    <button
                      className="flex min-h-12 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded md:px-2 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:text-sm"
                      key={property.id}
                      onClick={() => {
                        onGroupByChange(property.id);
                        setMenu('group', false);
                      }}
                      type="button"
                    >
                      <span className="truncate">{property.name}</span>
                      {(activeGroup?.id ??
                        (view.layout === 'board'
                          ? groupCandidates[0]?.id
                          : null)) === property.id && (
                        <CheckIcon className="size-3.5 shrink-0" />
                      )}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
            )}

          <Popover onOpenChange={handleSortOpenChange} open={sortOpen}>
            <PopoverTrigger
              aria-label="Sort"
              className={cn(
                iconButtonClassName,
                sortCount > 0 && 'bg-accent text-accent-foreground'
              )}
              title="Sort"
              type="button"
            >
              <ArrowUpDownIcon />
              {sortCount > 0 && (
                <span className="rounded-full bg-editor-primary/15 px-1 text-xs leading-4 font-medium">
                  {sortCount}
                </span>
              )}
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className={cn('w-72 space-y-2 p-2.5 text-xs', NO_MOTION)}
              onKeyDown={stopNonEscapeKeys}
            >
              <SortPopoverContent
                onPatchConfig={onPatchConfig}
                properties={properties}
                sorts={sorts}
              />
            </PopoverContent>
          </Popover>

          {canEditProperties && valueProps.length > 0 && (
            <Popover onOpenChange={handlePropsOpenChange} open={propsOpen}>
              <PopoverTrigger
                aria-label="Properties visibility"
                className={cn(
                  iconButtonClassName,
                  hiddenCount > 0 && 'bg-accent text-accent-foreground'
                )}
                title={
                  hiddenCount > 0
                    ? `Properties (${hiddenCount} hidden)`
                    : 'Properties'
                }
                type="button"
              >
                <SlidersHorizontalIcon />
                {hiddenCount > 0 && (
                  <span className="rounded-full bg-editor-primary/15 px-1 text-xs leading-4 font-medium">
                    {hiddenCount}
                  </span>
                )}
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className={cn('w-60 space-y-1.5 p-2 text-xs', NO_MOTION)}
                onKeyDown={stopNonEscapeKeys}
              >
                <div className="flex items-center justify-between px-1 text-muted-foreground">
                  <span>Properties</span>
                  {hiddenCount > 0 && (
                    <button
                      className="min-h-12 px-1 text-foreground hover:underline md:min-h-0 pointer-coarse:min-h-12"
                      onClick={() => onPatchConfig({ hiddenProperties: [] })}
                      type="button"
                    >
                      Show all
                    </button>
                  )}
                </div>
                <div className="max-h-56 space-y-0.5 overflow-y-auto">
                  {valueProps.map((property) => {
                    const hidden = hiddenSet.has(property.id);

                    return (
                      <button
                        aria-pressed={!hidden}
                        className="flex min-h-12 w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent md:min-h-0 md:rounded md:px-2 md:py-1 md:text-xs pointer-coarse:min-h-12 pointer-coarse:rounded-md pointer-coarse:px-2.5 pointer-coarse:py-1.5 pointer-coarse:text-sm"
                        key={property.id}
                        onClick={() => {
                          const next = hidden
                            ? view.config.hiddenProperties.filter(
                                (id) => id !== property.id
                              )
                            : [...view.config.hiddenProperties, property.id];

                          onPatchConfig({ hiddenProperties: next });
                        }}
                        type="button"
                      >
                        <span
                          className={cn(
                            'truncate',
                            hidden && 'text-muted-foreground'
                          )}
                        >
                          {property.name}
                        </span>
                        {hidden ? (
                          <EyeOffIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <EyeIcon className="size-3.5 shrink-0 text-foreground" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          )}

          {showSearchInput ? (
            <div className="flex h-12 min-h-12 shrink-0 items-center gap-1.5 rounded-md border border-input bg-background pl-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50 focus-within:ring-inset md:h-7 md:min-h-0 md:gap-1 md:rounded md:px-1.5 pointer-coarse:h-12 pointer-coarse:min-h-12 pointer-coarse:gap-1.5 pointer-coarse:rounded-md pointer-coarse:pr-0 pointer-coarse:pl-2">
              <SearchIcon className="size-4 shrink-0 text-muted-foreground md:size-3.5 pointer-coarse:size-4" />
              <input
                aria-label="Search database"
                className="h-12 w-36 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:h-auto md:text-xs pointer-coarse:h-12 pointer-coarse:text-base"
                onChange={(event) => onSearchChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    onSearchChange('');
                    handleSearchOpenChange(false);
                    requestAnimationFrame(() =>
                      searchButtonRef.current?.focus()
                    );
                  }
                }}
                placeholder="Type to search…"
                ref={searchInputRef}
                type="text"
                value={searchQuery}
              />
              <button
                aria-label="Clear search"
                className={cn(
                  'inline-flex size-12 shrink-0 touch-manipulation items-center justify-center rounded text-muted-foreground hover:text-foreground md:size-auto md:p-0.5 pointer-coarse:size-12',
                  toolbarFocusRingClassName
                )}
                onClick={() => {
                  onSearchChange('');
                  handleSearchOpenChange(false);
                  requestAnimationFrame(() => searchButtonRef.current?.focus());
                }}
                type="button"
              >
                <XIcon className="size-3.5 md:size-3 pointer-coarse:size-3.5" />
              </button>
            </div>
          ) : (
            <button
              aria-label="Search database"
              className={iconButtonClassName}
              onClick={() => {
                handleSearchOpenChange(true);
                requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              ref={searchButtonRef}
              title="Search"
              type="button"
            >
              <SearchIcon />
            </button>
          )}
        </div>
        {canScrollToolbarRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-8 bg-linear-to-l from-background from-20% via-background/85 via-60% to-transparent"
            data-database-toolbar-scroll-fade="right"
          />
        )}
      </div>

      {onAddRow && (
        <div className="inline-flex h-11 min-h-11 shrink-0 items-stretch overflow-hidden rounded-md bg-primary text-primary-foreground md:h-7 md:min-h-0 pointer-coarse:h-11 pointer-coarse:min-h-11">
          <button
            className={cn(
              'inline-flex min-h-11 touch-manipulation items-center px-3 text-sm font-medium transition-colors hover:bg-primary-foreground/10 active:bg-primary-foreground/15 md:min-h-0 md:px-2.5 md:text-xs pointer-coarse:min-h-11 pointer-coarse:px-3 pointer-coarse:text-sm',
              hasTemplatesMenu ? 'rounded-l-md' : 'rounded-md',
              primaryToolbarFocusRingClassName
            )}
            data-database-toolbar-new=""
            onClick={() => onAddRow()}
            type="button"
          >
            New
          </button>
          {hasTemplatesMenu && edit && (
            <Popover
              onOpenChange={(open) => setMenu('templates', open)}
              open={menus.templates}
            >
              <PopoverTrigger
                aria-label="New from template"
                className={cn(
                  'inline-flex min-h-11 w-11 min-w-11 touch-manipulation items-center justify-center rounded-r-md border-l border-primary-foreground/20 transition-colors hover:bg-primary-foreground/10 active:bg-primary-foreground/15 md:min-h-0 md:w-6 md:min-w-0 pointer-coarse:min-h-11 pointer-coarse:w-11 pointer-coarse:min-w-11',
                  primaryToolbarFocusRingClassName
                )}
                type="button"
              >
                <ChevronDownIcon className="size-4 md:size-3.5 pointer-coarse:size-4" />
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className={cn(
                  'w-72 max-w-[calc(100vw-2rem)] p-1.5 text-sm',
                  NO_MOTION
                )}
                onKeyDown={stopNonEscapeKeys}
              >
                <TemplatesMenu
                  edit={edit}
                  onUse={(templateId) => {
                    setMenu('templates', false);
                    onAddRow({ templateId });
                  }}
                  properties={properties}
                  templates={templates}
                />
              </PopoverContent>
            </Popover>
          )}
        </div>
      )}
    </div>
  );
}

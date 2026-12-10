'use client';

import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CalendarDaysIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  KanbanIcon,
  LayersIcon,
  LayoutGridIcon,
  ListFilterIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  StarIcon,
  TableIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  type Cell,
  DATABASE_LAYOUTS,
  type DatabaseEdit,
  type DatabaseLayout,
  type DatabaseProperties,
  type DatabaseRowTemplate,
  type DatabaseSnapshot,
  type DatabaseView,
  FILTER_OPERATORS_BY_TYPE,
  type FilterMode,
  type FilterOperator,
  type FilterRule,
  filterNeedsValue,
  isBoardProperty,
  isGroupableProperty,
  MAX_FILTERS,
  MAX_NAME_LENGTH,
  MAX_SORTS,
  MAX_TEXT_LENGTH,
  MAX_VIEWS,
  type SortRule,
  type ViewConfigPatch,
  viewDisplayName,
} from 'platejs/database';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';

import { OptionTag } from './database-cell';
import { type AddRow, dateProperties, NO_MOTION } from './database-views';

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
  database: DatabaseSnapshot,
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
  'flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-accent disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:shrink-0';

function LayoutGrid({
  active,
  database,
  onPick,
}: {
  database: DatabaseSnapshot;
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

const tabButtonClassName =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs whitespace-nowrap transition-colors hover:bg-accent disabled:opacity-50 [&_svg]:size-3.5';

const iconButtonClassName =
  'inline-flex h-7 items-center justify-center gap-1 rounded px-1.5 text-xs transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 [&_svg]:size-3.5';

const OPERATOR_LABELS: Readonly<Record<FilterOperator, string>> = {
  after: 'is after',
  before: 'is before',
  contains: 'contains',
  eq: '=',
  gt: '>',
  gte: '>=',
  is: 'is',
  is_checked: 'is checked',
  is_empty: 'is empty',
  is_not: 'is not',
  is_not_empty: 'is not empty',
  is_unchecked: 'is unchecked',
  lt: '<',
  lte: '<=',
  neq: '!=',
  not_contains: 'does not contain',
};

function ViewMenuPopover({
  children,
  database,
  edit,
  onOpenChange,
  onSelectView,
  open,
  view,
  viewIndex,
}: {
  children: ReactNode;
  database: DatabaseSnapshot;
  edit: DatabaseEdit;
  onOpenChange: (open: boolean) => void;
  onSelectView: (viewId: string) => void;
  open: boolean;
  view: DatabaseView;
  viewIndex: number;
}) {
  const [nameDraft, setNameDraft] = useState(view.name ?? '');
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

  const [anchorEl, setAnchorEl] = useState<HTMLSpanElement | null>(null);
  const activeDate =
    dateCandidates.find(
      (property) => property.id === view.config.datePropertyId
    ) ??
    dateCandidates.find((property) => property.type === 'date') ??
    dateCandidates[0];

  return (
    <FloatingPopover
      onOpenChange={(nextOpen) => {
        if (nextOpen) setNameDraft(view.name ?? '');
        onOpenChange(nextOpen);
      }}
      open={open}
    >
      <FloatingPopoverAnchor element={anchorEl} />
      <span className="inline-flex shrink-0" ref={setAnchorEl}>
        {children}
      </span>
      <FloatingPopoverContent
        align="start"
        className="max-h-[min(36rem,75vh)] w-72 space-y-2 overflow-y-auto p-2 text-sm"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <input
          aria-label="View name"
          className="w-full rounded border border-input bg-background px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-ring pointer-coarse:text-base"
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
                  className="flex items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-accent"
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
                    className="flex items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-accent"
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
                    className="flex items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-accent"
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
  database: DatabaseSnapshot;
  edit: DatabaseEdit | null;
  onSelectView: (viewId: string) => void;
  saving?: boolean;
}) {
  const [menuViewId, setMenuViewId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const tablistRef = useRef<HTMLDivElement>(null);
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
  }, [activeView.id]);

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
    <div
      className="flex max-w-full min-w-0 flex-nowrap items-center gap-1 overflow-x-auto text-muted-foreground [scrollbar-width:none] max-sm:pr-4"
      onKeyDown={(event) => {
        if (
          menuViewId !== null ||
          !(event.target instanceof HTMLElement) ||
          event.target.getAttribute('role') !== 'tab'
        ) {
          return;
        }
        const tabs = [
          ...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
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
        tabs[nextIndex].focus();
      }}
      ref={tablistRef}
      role="tablist"
      tabIndex={-1}
    >
      {database.views.map((view, index) => {
        const active = view.id === activeView.id;
        const { icon } = LAYOUTS[view.layout];

        if (active && edit) {
          return (
            <ViewMenuPopover
              database={database}
              edit={edit}
              key={view.id}
              onOpenChange={(open) => setMenuViewId(open ? view.id : null)}
              onSelectView={onSelectView}
              open={menuViewId === view.id}
              view={view}
              viewIndex={index}
            >
              <button
                aria-expanded={menuViewId === view.id}
                aria-haspopup="dialog"
                aria-selected
                className={cn(
                  tabButtonClassName,
                  'bg-accent/80 font-medium text-foreground'
                )}
                onClick={() => {
                  setMenuViewId((current) =>
                    current === view.id ? null : view.id
                  );
                }}
                role="tab"
                title="Click for view options"
                type="button"
              >
                {icon}
                <span className="max-w-36 truncate">
                  {viewDisplayName(view)}
                </span>
              </button>
            </ViewMenuPopover>
          );
        }

        return (
          <button
            aria-selected={active}
            className={cn(
              tabButtonClassName,
              active && 'bg-accent/80 font-medium text-foreground'
            )}
            key={view.id}
            onClick={() => {
              if (!active) onSelectView(view.id);
            }}
            role="tab"
            type="button"
          >
            {icon}
            <span className="max-w-36 truncate">{viewDisplayName(view)}</span>
          </button>
        );
      })}
      {edit && (
        <Popover onOpenChange={setAddOpen} open={addOpen}>
          <PopoverTrigger asChild>
            <button
              aria-label="Add view"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-accent hover:text-foreground disabled:opacity-50 [&_svg]:size-3.5"
              disabled={!canAdd}
              title={canAdd ? 'Add view' : `Maximum ${MAX_VIEWS} views reached`}
              type="button"
            >
              <PlusIcon />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className={cn(
              'w-80 max-w-[calc(100vw-2rem)] p-2 text-sm',
              NO_MOTION
            )}
            onKeyDown={(event) => event.stopPropagation()}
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
  );
}

function moveFocusByArrow(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      'input:not(:disabled), button:not(:disabled)'
    ),
  ];
  const index = items.indexOf(event.target as HTMLElement);
  const next = items[index + (event.key === 'ArrowDown' ? 1 : -1)];

  if (index === -1 || !next) return;

  event.preventDefault();
  next.focus();
}

function PropertySearchList({
  onSelect,
  placeholder = 'Filter by…',
  properties,
}: {
  onSelect: (property: DatabaseProperties[number]) => void;
  placeholder?: string;
  properties: DatabaseProperties;
}) {
  const [query, setQuery] = useState('');
  const normalized = query.trim().toLowerCase();
  const matches = normalized
    ? properties.filter((property) =>
        property.name.toLowerCase().includes(normalized)
      )
    : properties;

  return (
    <div className="space-y-1 text-xs" onKeyDownCapture={moveFocusByArrow}>
      <div className="flex items-center gap-1.5 rounded border border-input bg-background px-2 py-1">
        <SearchIcon className="size-3 shrink-0 text-muted-foreground" />
        <input
          aria-label={placeholder}
          autoFocus
          className="w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && matches[0]) {
              event.preventDefault();
              onSelect(matches[0]);
            }
          }}
          placeholder={placeholder}
          type="text"
          value={query}
        />
      </div>
      <div className="max-h-52 space-y-0.5 overflow-y-auto">
        {matches.length === 0 ? (
          <div className="px-2 py-1.5 text-muted-foreground">No matches</div>
        ) : (
          matches.map((property) => (
            <button
              className="flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-accent"
              key={property.id}
              onClick={() => onSelect(property)}
              type="button"
            >
              <span className="truncate">{property.name}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

function formatRuleSummary(
  rule: FilterRule,
  property: DatabaseProperties[number]
): string {
  const opLabel = OPERATOR_LABELS[rule.op];

  if (!filterNeedsValue(rule.op)) return `${property.name} ${opLabel}`;

  if (rule.value === undefined || rule.value === null || rule.value === '') {
    return `${property.name} ${opLabel} …`;
  }

  if (
    property.type === 'select' ||
    property.type === 'multi-select' ||
    property.type === 'status'
  ) {
    const option = property.options.find((item) => item.id === rule.value);

    return `${property.name} ${opLabel} ${option?.name ?? '…'}`;
  }

  return `${property.name} ${opLabel} ${String(rule.value)}`;
}

function FilterRulePill({
  onChange,
  onOpenChange,
  onRemove,
  open,
  properties,
  rule,
}: {
  onChange: (next: FilterRule) => void;
  onOpenChange: (open: boolean) => void;
  onRemove: () => void;
  open: boolean;
  properties: DatabaseProperties;
  rule: FilterRule;
}) {
  const [optionQuery, setOptionQuery] = useState('');
  const property =
    properties.find((item) => item.id === rule.propertyId) ?? properties[0];
  const ops = FILTER_OPERATORS_BY_TYPE[property.type];
  const needsValue = filterNeedsValue(rule.op);
  const isActive =
    !needsValue ||
    (rule.value !== undefined && rule.value !== null && rule.value !== '');

  return (
    <div
      className={cn(
        'inline-flex items-center rounded-full border text-xs',
        isActive
          ? 'border-editor-primary/40 bg-editor-primary/5 text-foreground'
          : 'border-border bg-muted/60 text-muted-foreground'
      )}
    >
      <Popover
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setOptionQuery('');
          onOpenChange(nextOpen);
        }}
        open={open}
      >
        <PopoverTrigger asChild>
          <button
            className="flex items-center gap-1 rounded-l-full px-2.5 py-0.5 hover:bg-accent/60"
            type="button"
          >
            <span className="max-w-52 truncate">
              {formatRuleSummary(rule, property)}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-72 space-y-2 p-2.5 text-xs data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div className="flex items-center gap-1.5">
            <Select
              onValueChange={(next) => {
                const nextProp = properties.find((p) => p.id === next);

                if (!nextProp) {
                  return;
                }

                onChange({
                  ...rule,
                  op: FILTER_OPERATORS_BY_TYPE[nextProp.type][0],
                  propertyId: nextProp.id,
                  value: null,
                });
              }}
              value={property.id}
            >
              <SelectTrigger
                aria-label="Filter property"
                className="h-7 min-w-0 flex-1 text-xs data-[size=sm]:h-7"
                size="sm"
              >
                <SelectValue>{property.name}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {properties.map((item) => (
                  <SelectItem className="text-xs" key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              onValueChange={(next) => {
                const nextOp = ops.find((op) => op === next);

                if (!nextOp) {
                  return;
                }

                onChange({
                  ...rule,
                  op: nextOp,
                  value: filterNeedsValue(nextOp) ? (rule.value ?? null) : null,
                });
              }}
              value={rule.op}
            >
              <SelectTrigger
                aria-label="Filter operator"
                className="h-7 text-xs data-[size=sm]:h-7"
                size="sm"
              >
                <SelectValue>{OPERATOR_LABELS[rule.op]}</SelectValue>
              </SelectTrigger>
              <SelectContent className="w-auto min-w-(--anchor-width)">
                {ops.map((op) => (
                  <SelectItem className="text-xs" key={op} value={op}>
                    {OPERATOR_LABELS[op]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {needsValue &&
            (property.type === 'select' ||
            property.type === 'multi-select' ||
            property.type === 'status' ? (
              <div className="space-y-1" onKeyDownCapture={moveFocusByArrow}>
                {property.options.length > 6 && (
                  <input
                    aria-label="Search options"
                    autoFocus
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs outline-none"
                    onChange={(event) => setOptionQuery(event.target.value)}
                    placeholder="Find an option…"
                    type="text"
                    value={optionQuery}
                  />
                )}
                <div className="max-h-44 space-y-0.5 overflow-y-auto">
                  {property.options.length === 0 ? (
                    <div className="px-2 py-1 text-muted-foreground">
                      No options yet.
                    </div>
                  ) : (
                    property.options
                      .filter((option) =>
                        option.name
                          .toLowerCase()
                          .includes(optionQuery.trim().toLowerCase())
                      )
                      .map((option, index) => {
                        const selected = rule.value === option.id;

                        return (
                          <button
                            aria-pressed={selected}
                            autoFocus={
                              property.options.length <= 6 && index === 0
                            }
                            className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                            key={option.id}
                            onClick={() => {
                              onChange({
                                ...rule,
                                value: selected ? null : option.id,
                              });
                              if (!selected) onOpenChange(false);
                            }}
                            type="button"
                          >
                            <OptionTag option={option} />
                            {selected && (
                              <CheckIcon className="size-3.5 shrink-0 text-foreground" />
                            )}
                          </button>
                        );
                      })
                  )}
                </div>
              </div>
            ) : property.type === 'number' ? (
              <input
                aria-label="Filter number"
                autoFocus
                className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                inputMode="decimal"
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  const num =
                    raw === '' ? null : Number(raw.replaceAll(',', '.'));

                  onChange({
                    ...rule,
                    value: num !== null && Number.isFinite(num) ? num : null,
                  });
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                    event.preventDefault();
                    onOpenChange(false);
                  }
                }}
                placeholder="Type a number…"
                type="text"
                value={
                  typeof rule.value === 'number'
                    ? String(rule.value)
                    : typeof rule.value === 'string'
                      ? rule.value
                      : ''
                }
              />
            ) : property.type === 'date' ? (
              <input
                aria-label="Filter date"
                autoFocus
                className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                onChange={(event) =>
                  onChange({
                    ...rule,
                    value: event.target.value || null,
                  })
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                    event.preventDefault();
                    onOpenChange(false);
                  }
                }}
                type="date"
                value={typeof rule.value === 'string' ? rule.value : ''}
              />
            ) : (
              <input
                aria-label="Filter value"
                autoFocus
                className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                onChange={(event) =>
                  onChange({
                    ...rule,
                    value: event.target.value || null,
                  })
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                    event.preventDefault();
                    onOpenChange(false);
                  }
                }}
                placeholder="Type a value…"
                type="text"
                value={typeof rule.value === 'string' ? rule.value : ''}
              />
            ))}

          <div className="flex justify-end border-t border-border pt-1.5">
            <button
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-destructive hover:bg-destructive/10"
              onClick={() => {
                onOpenChange(false);
                onRemove();
              }}
              type="button"
            >
              <Trash2Icon className="size-3" />
              Delete filter
            </button>
          </div>
        </PopoverContent>
      </Popover>
      <button
        aria-label={`Remove filter on ${property.name}`}
        className="rounded-r-full pr-1.5 pl-0.5 text-muted-foreground hover:text-foreground"
        onClick={onRemove}
        type="button"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

function SortPopoverContent({
  onPatchConfig,
  properties,
  sorts,
}: {
  onPatchConfig: (patch: ViewConfigPatch) => void;
  properties: DatabaseProperties;
  sorts: readonly SortRule[];
}) {
  const usedSortIds = new Set(sorts.map((sort) => sort.propertyId));
  const availableSortProperties = properties.filter(
    (property) => !usedSortIds.has(property.id)
  );

  const addSort = (propertyId: string) => {
    onPatchConfig({
      sorts: [...sorts, { direction: 'asc', propertyId }],
    });
  };

  const updateSort = (index: number, next: SortRule) => {
    onPatchConfig({
      sorts: sorts.map((sort, i) => (i === index ? next : sort)),
    });
  };

  const removeSort = (index: number) => {
    onPatchConfig({
      sorts: sorts.filter((_, i) => i !== index),
    });
  };

  return (
    <>
      {sorts.length === 0 ? (
        <div className="px-1 text-muted-foreground">
          Pick a property to sort by.
        </div>
      ) : (
        <div className="space-y-1.5">
          {sorts.map((sort, index) => (
            <div className="flex items-center gap-1.5" key={sort.propertyId}>
              <Select
                onValueChange={(next) => {
                  if (next == null) {
                    return;
                  }

                  updateSort(index, {
                    ...sort,
                    propertyId: next,
                  });
                }}
                value={sort.propertyId}
              >
                <SelectTrigger
                  aria-label="Sort property"
                  className="h-7 min-w-0 flex-1 text-xs data-[size=sm]:h-7"
                  size="sm"
                >
                  <SelectValue>
                    {properties.find(
                      (property) => property.id === sort.propertyId
                    )?.name ?? sort.propertyId}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {properties
                    .filter(
                      (property) =>
                        property.id === sort.propertyId ||
                        !usedSortIds.has(property.id)
                    )
                    .map((property) => (
                      <SelectItem
                        className="text-xs"
                        key={property.id}
                        value={property.id}
                      >
                        {property.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <button
                aria-label={
                  sort.direction === 'asc'
                    ? 'Ascending, switch to descending'
                    : 'Descending, switch to ascending'
                }
                className="inline-flex items-center gap-1 rounded border border-input px-2 py-1 hover:bg-accent"
                onClick={() =>
                  updateSort(index, {
                    ...sort,
                    direction: sort.direction === 'asc' ? 'desc' : 'asc',
                  })
                }
                type="button"
              >
                {sort.direction === 'asc' ? (
                  <>
                    <ArrowUpIcon className="size-3" />
                    Asc
                  </>
                ) : (
                  <>
                    <ArrowDownIcon className="size-3" />
                    Desc
                  </>
                )}
              </button>
              <button
                aria-label="Remove sort"
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => removeSort(index)}
                type="button"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {sorts.length < MAX_SORTS && availableSortProperties.length > 0 && (
        <div className="border-t border-border pt-1.5">
          <div className="mb-1 px-1 text-muted-foreground">Add sort</div>
          <div className="max-h-40 space-y-0.5 overflow-y-auto">
            {availableSortProperties.map((property) => (
              <button
                className="flex w-full items-center rounded px-2 py-1 text-left hover:bg-accent"
                key={property.id}
                onClick={() => addSort(property.id)}
                type="button"
              >
                <span className="truncate">{property.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {sorts.length > 0 && (
        <div className="flex justify-end border-t border-border pt-1.5">
          <button
            className="rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => onPatchConfig({ sorts: [] })}
            type="button"
          >
            Clear sorts
          </button>
        </div>
      )}
    </>
  );
}

export function DatabaseFilterBar({
  collapsed,
  editingFilterId,
  onAddFilter,
  onEditingFilterChange,
  onPatchConfig,
  properties,
  view,
}: {
  collapsed: boolean;
  editingFilterId: string | null;
  onAddFilter: (property: DatabaseProperties[number]) => void;
  onEditingFilterChange: (id: string | null) => void;
  onPatchConfig: (patch: ViewConfigPatch) => void;
  properties: DatabaseProperties;
  view: DatabaseView;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [sortPillOpen, setSortPillOpen] = useState(false);
  const { filters } = view.config;
  const { sorts } = view.config;

  if (collapsed || (filters.length === 0 && sorts.length === 0)) return null;

  const updateFilter = (next: FilterRule) => {
    onPatchConfig({
      filters: filters.map((rule) => (rule.id === next.id ? next : rule)),
    });
  };

  const removeFilter = (id: string) => {
    onPatchConfig({
      filters: filters.filter((rule) => rule.id !== id),
    });
  };

  const toggleMode = () => {
    const next: FilterMode = view.config.filterMode === 'and' ? 'or' : 'and';

    onPatchConfig({ filterMode: next });
  };

  const firstSort = sorts[0];
  const firstSortProperty = firstSort
    ? properties.find((property) => property.id === firstSort.propertyId)
    : null;

  return (
    <div
      className="mb-1.5 flex flex-wrap items-center gap-1.5 text-xs"
      data-database-filter-bar=""
    >
      {sorts.length > 0 && (
        <div
          className="inline-flex items-center rounded-full border border-editor-primary/40 bg-editor-primary/5 text-xs text-foreground"
          data-database-sort-pill=""
        >
          <Popover onOpenChange={setSortPillOpen} open={sortPillOpen}>
            <PopoverTrigger asChild>
              <button
                className="flex items-center gap-1 rounded-l-full px-2.5 py-0.5 hover:bg-accent/60"
                type="button"
              >
                {sorts.length === 1 && firstSort ? (
                  <>
                    {firstSort.direction === 'asc' ? (
                      <ArrowUpIcon className="size-3 text-foreground" />
                    ) : (
                      <ArrowDownIcon className="size-3 text-foreground" />
                    )}
                    <span className="max-w-40 truncate">
                      {firstSortProperty?.name ?? 'Sort'}
                    </span>
                  </>
                ) : (
                  <>
                    <ArrowUpDownIcon className="size-3 text-foreground" />
                    <span>{sorts.length} sorts</span>
                  </>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-72 space-y-2 p-2.5 text-xs data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
              onKeyDown={(event) => event.stopPropagation()}
            >
              <SortPopoverContent
                onPatchConfig={onPatchConfig}
                properties={properties}
                sorts={sorts}
              />
            </PopoverContent>
          </Popover>
          <button
            aria-label="Clear sorts"
            className="rounded-r-full pr-1.5 pl-0.5 text-muted-foreground hover:text-foreground"
            onClick={() => onPatchConfig({ sorts: [] })}
            type="button"
          >
            <XIcon className="size-3" />
          </button>
        </div>
      )}

      {sorts.length > 0 && filters.length > 0 && (
        <span aria-hidden="true" className="h-3.5 w-px bg-border" />
      )}

      {filters.length > 1 && (
        <button
          aria-label="Toggle filter match mode"
          className="rounded border border-border bg-background px-2 py-0.5 font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={toggleMode}
          type="button"
        >
          {view.config.filterMode === 'and' ? 'And' : 'Or'}
        </button>
      )}
      {filters.map((rule) => (
        <FilterRulePill
          key={rule.id}
          onChange={updateFilter}
          onOpenChange={(isOpen) =>
            onEditingFilterChange(isOpen ? rule.id : null)
          }
          onRemove={() => removeFilter(rule.id)}
          open={editingFilterId === rule.id}
          properties={properties}
          rule={rule}
        />
      ))}
      {filters.length > 0 && (
        <Popover onOpenChange={setAddOpen} open={addOpen}>
          <PopoverTrigger asChild>
            <button
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
              disabled={filters.length >= MAX_FILTERS}
              type="button"
            >
              <PlusIcon className="size-3" />
              Add filter
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-52 p-1.5 text-xs data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <PropertySearchList
              onSelect={(property) => {
                setAddOpen(false);
                onAddFilter(property);
              }}
              properties={properties}
            />
          </PopoverContent>
        </Popover>
      )}
      {filters.length > 0 && (
        <button
          className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => onPatchConfig({ filters: [] })}
          type="button"
        >
          Clear
        </button>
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
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const filterPickerOpen = menus.filter;
  const sortOpen = menus.sort;
  const propsOpen = menus.props;
  const searchOpen = menus.search;

  const setMenu = (menu: ToolbarMenu, open: boolean) => {
    const next = { ...menus, [menu]: open };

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

  return (
    <div
      className={cn(
        'flex items-center gap-0.5 text-muted-foreground',
        className
      )}
    >
      {filterCount === 0 ? (
        <Popover
          onOpenChange={handleFilterPickerOpenChange}
          open={filterPickerOpen}
        >
          <PopoverTrigger asChild>
            <button
              aria-label="Filter"
              aria-pressed={filterPickerOpen || filterBarOpen}
              className={cn(
                iconButtonClassName,
                (filterPickerOpen || filterBarOpen) &&
                  'bg-accent text-accent-foreground'
              )}
              title="Filter"
              type="button"
            >
              <ListFilterIcon />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-52 p-1.5 text-xs data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
            onKeyDown={(event) => event.stopPropagation()}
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
          aria-pressed={filterBarOpen || filterCount > 0}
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
            <PopoverTrigger asChild>
              <button
                aria-label="Group"
                aria-pressed={activeGroup !== undefined}
                className={cn(
                  iconButtonClassName,
                  activeGroup &&
                    view.layout !== 'board' &&
                    'bg-accent text-accent-foreground'
                )}
                title={activeGroup ? `Grouped by ${activeGroup.name}` : 'Group'}
                type="button"
              >
                <LayersIcon />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className={cn('w-56 space-y-0.5 p-1 text-xs', NO_MOTION)}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <p className="px-2 pt-1 pb-1.5 text-muted-foreground">Group by</p>
              {view.layout !== 'board' && (
                <button
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-accent"
                  onClick={() => {
                    onGroupByChange(null);
                    setMenu('group', false);
                  }}
                  type="button"
                >
                  <span className="text-muted-foreground">None</span>
                  {!activeGroup && <CheckIcon className="size-3.5 shrink-0" />}
                </button>
              )}
              {groupCandidates.map((property) => (
                <button
                  className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-accent"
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
        <PopoverTrigger asChild>
          <button
            aria-label="Sort"
            aria-pressed={sortCount > 0}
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
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-72 space-y-2 p-2.5 text-xs data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
          onKeyDown={(event) => event.stopPropagation()}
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
          <PopoverTrigger asChild>
            <button
              aria-label="Properties visibility"
              aria-pressed={hiddenCount > 0}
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
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-60 space-y-1.5 p-2 text-xs data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none!"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between px-1 text-muted-foreground">
              <span>Properties</span>
              {hiddenCount > 0 && (
                <button
                  className="text-foreground hover:underline"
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
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left hover:bg-accent"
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
        <div className="flex h-7 items-center gap-1 rounded border border-input bg-background px-1.5">
          <SearchIcon className="size-3.5 text-muted-foreground" />
          <input
            aria-label="Search database"
            className="w-36 bg-transparent text-xs text-foreground outline-none"
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onSearchChange('');
                handleSearchOpenChange(false);
                requestAnimationFrame(() => searchButtonRef.current?.focus());
              }
            }}
            placeholder="Type to search…"
            ref={searchInputRef}
            type="text"
            value={searchQuery}
          />
          <button
            aria-label="Clear search"
            className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            onClick={() => {
              onSearchChange('');
              handleSearchOpenChange(false);
              requestAnimationFrame(() => searchButtonRef.current?.focus());
            }}
            type="button"
          >
            <XIcon className="size-3" />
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

      {onAddRow && (
        <div className="ml-1 inline-flex h-7 items-stretch overflow-hidden rounded-md bg-primary text-primary-foreground">
          <button
            className="inline-flex items-center px-2.5 text-xs font-medium transition-colors hover:bg-primary-foreground/10"
            data-database-toolbar-new=""
            onClick={() => onAddRow()}
            type="button"
          >
            New
          </button>
          {edit && (templates.length > 0 || edit.createTemplate) && (
            <Popover
              onOpenChange={(open) => setMenu('templates', open)}
              open={menus.templates}
            >
              <PopoverTrigger asChild>
                <button
                  aria-label="New from template"
                  className="inline-flex w-6 items-center justify-center border-l border-primary-foreground/20 transition-colors hover:bg-primary-foreground/10"
                  type="button"
                >
                  <ChevronDownIcon className="size-3.5" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className={cn(
                  'w-72 max-w-[calc(100vw-2rem)] p-1.5 text-sm',
                  NO_MOTION
                )}
                onKeyDown={(event) => event.stopPropagation()}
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

const templateFieldClassName =
  'h-7 w-full min-w-0 rounded border border-input bg-background px-2 text-xs outline-none select-text placeholder:text-muted-foreground focus:ring-2 focus:ring-ring pointer-coarse:text-base';

const NONE = '\u0000none';

function TemplatesMenu({
  edit,
  onUse,
  properties,
  templates,
}: {
  edit: DatabaseEdit;
  onUse: (templateId: string) => void;
  properties: DatabaseProperties;
  templates: readonly DatabaseRowTemplate[];
}) {
  const [creating, setCreating] = useState(templates.length === 0);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('');
  const [cells, setCells] = useState<Record<string, Cell | null>>({});
  const [saving, setSaving] = useState(false);
  const fields = properties
    .filter(
      (property) =>
        property.type === 'status' ||
        property.type === 'select' ||
        property.type === 'text'
    )
    .slice(0, 4);

  const reset = () => {
    setName('');
    setIcon('');
    setCells({});
    setCreating(false);
  };

  const save = () => {
    const trimmed = name.trim();

    if (!trimmed || !edit.createTemplate || saving) return;

    setSaving(true);
    void edit
      .createTemplate({
        cells: Object.fromEntries(
          Object.entries(cells).filter(([, value]) => value !== null)
        ),
        icon: icon.trim() || null,
        name: trimmed,
      })
      .then((created) => {
        if (created) reset();
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="space-y-1" data-database-templates="">
      <p className="px-2 pt-1 pb-0.5 text-xs text-muted-foreground">
        Templates
      </p>
      {templates.length === 0 && !creating && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          No templates yet.
        </p>
      )}
      {templates.map((template) => (
        <div
          className="group/template flex min-w-0 items-center gap-1 rounded hover:bg-accent"
          key={template.id}
        >
          <button
            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm"
            onClick={() => onUse(template.id)}
            type="button"
          >
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              {template.icon ?? <FileTextIcon className="size-4" />}
            </span>
            <span className="truncate">{template.name}</span>
            {template.isDefault && (
              <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs leading-4 font-medium text-muted-foreground">
                Default
              </span>
            )}
          </button>
          {edit.updateTemplate && (
            <button
              aria-label={
                template.isDefault
                  ? `Unset ${template.name} as default`
                  : `Set ${template.name} as default`
              }
              className={cn(
                'inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
                template.isDefault
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/template:opacity-100'
              )}
              onClick={() =>
                void edit.updateTemplate?.(template.id, {
                  isDefault: !template.isDefault,
                })
              }
              title={template.isDefault ? 'Unset default' : 'Set as default'}
              type="button"
            >
              <StarIcon
                className={cn(
                  'size-3.5',
                  template.isDefault && 'fill-current text-foreground'
                )}
              />
            </button>
          )}
          {edit.deleteTemplate && (
            <button
              aria-label={`Delete ${template.name}`}
              className="mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-hover/template:opacity-100 hover:bg-background hover:text-destructive focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
              onClick={() => void edit.deleteTemplate?.(template.id)}
              title="Delete template"
              type="button"
            >
              <Trash2Icon className="size-3.5" />
            </button>
          )}
        </div>
      ))}
      {edit.createTemplate && (
        <div className="border-t border-border pt-1">
          {creating ? (
            <form
              className="space-y-1.5 p-1"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <div className="flex gap-1">
                <input
                  aria-label="Template icon"
                  className={cn(templateFieldClassName, 'w-9 px-0 text-center')}
                  maxLength={8}
                  onChange={(event) => setIcon(event.target.value)}
                  placeholder="📄"
                  value={icon}
                />
                <input
                  aria-label="Template name"
                  autoFocus
                  className={templateFieldClassName}
                  maxLength={MAX_NAME_LENGTH}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Template name"
                  value={name}
                />
              </div>
              {fields.map((property) =>
                property.type === 'text' ? (
                  <input
                    aria-label={`Default ${property.name}`}
                    className={templateFieldClassName}
                    key={property.id}
                    maxLength={MAX_TEXT_LENGTH}
                    onChange={(event) =>
                      setCells((current) => ({
                        ...current,
                        [property.id]: event.target.value || null,
                      }))
                    }
                    placeholder={property.name}
                    value={
                      typeof cells[property.id] === 'string'
                        ? (cells[property.id] as string)
                        : ''
                    }
                  />
                ) : property.type === 'title' ? null : (
                  <Select
                    key={property.id}
                    onValueChange={(value) => {
                      if (value == null) return;

                      setCells((current) => ({
                        ...current,
                        [property.id]: value === NONE ? null : [value],
                      }));
                    }}
                    value={
                      Array.isArray(cells[property.id])
                        ? ((cells[property.id] as string[])[0] ?? NONE)
                        : NONE
                    }
                  >
                    <SelectTrigger
                      aria-label={`Default ${property.name}`}
                      className="h-7 w-full text-xs data-[size=sm]:h-7"
                      size="sm"
                    >
                      <span className="shrink-0 text-muted-foreground">
                        {property.name}
                      </span>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className={NO_MOTION}>
                      <SelectItem className="text-xs" value={NONE}>
                        None
                      </SelectItem>
                      {property.options.map((option) => (
                        <SelectItem
                          className="text-xs"
                          key={option.id}
                          value={option.id}
                        >
                          <OptionTag
                            option={option}
                            status={property.type === 'status'}
                          />
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )
              )}
              <div className="flex justify-end gap-1 pt-0.5">
                {templates.length > 0 && (
                  <button
                    className="h-7 rounded px-2 text-xs text-muted-foreground hover:bg-accent"
                    onClick={reset}
                    type="button"
                  >
                    Cancel
                  </button>
                )}
                <button
                  className="h-7 rounded bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  disabled={!name.trim() || saving}
                  type="submit"
                >
                  Save template
                </button>
              </div>
            </form>
          ) : (
            <button
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => setCreating(true)}
              type="button"
            >
              <PlusIcon className="size-4" />
              New template
            </button>
          )}
        </div>
      )}
    </div>
  );
}

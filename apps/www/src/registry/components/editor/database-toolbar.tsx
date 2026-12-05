'use client';

import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  KanbanIcon,
  ListFilterIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  TableIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  type DatabaseEdit,
  type DatabaseLayout,
  type DatabaseProperties,
  type DatabaseSnapshot,
  type DatabaseView,
  FILTER_OPERATORS_BY_TYPE,
  type FilterMode,
  type FilterOperator,
  type FilterRule,
  filterNeedsValue,
  MAX_FILTERS,
  MAX_NAME_LENGTH,
  MAX_SORTS,
  MAX_VIEWS,
  type SortRule,
  type ViewConfigPatch,
  viewDisplayName,
} from 'platejs/database';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';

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

import { OptionTag } from './database-table';

const tabButtonClassName =
  'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-sm transition-colors hover:bg-accent disabled:opacity-50 [&_svg]:size-3.5';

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
  const selects = database.properties.filter(
    (property) => property.type === 'select'
  );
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

  return (
    <FloatingPopover
      onOpenChange={(nextOpen) => {
        if (nextOpen) setNameDraft(view.name ?? '');
        onOpenChange(nextOpen);
      }}
      open={open}
    >
      <FloatingPopoverAnchor element={anchorEl} />
      <span className="inline-flex" ref={setAnchorEl}>
        {children}
      </span>
      <FloatingPopoverContent
        align="start"
        className="w-60 space-y-2 p-2 text-sm"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <input
          aria-label="View name"
          className="w-full rounded border border-input bg-background px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-ring"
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
          placeholder={view.layout === 'board' ? 'Board' : 'Table'}
          value={nameDraft}
        />

        <div className="space-y-1 border-t border-border pt-2">
          <div className="px-1 text-xs text-muted-foreground">Layout</div>
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                [
                  'table',
                  'Table',
                  <TableIcon className="size-3.5" key="table" />,
                ],
                [
                  'board',
                  'Board',
                  <KanbanIcon className="size-3.5" key="board" />,
                ],
              ] as const
            ).map(([layout, label, icon]) => {
              const disabled = layout === 'board' && selects.length === 0;
              const active = view.layout === layout;

              return (
                <button
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50',
                    active
                      ? 'border-ring bg-accent text-foreground'
                      : 'border-border text-muted-foreground'
                  )}
                  disabled={disabled}
                  key={layout}
                  onClick={() => {
                    if (active) return;

                    edit.setView(view.id, {
                      ...(layout === 'board'
                        ? {
                            groupBy:
                              selects.find((p) => p.id === view.groupBy)?.id ??
                              selects[0].id,
                          }
                        : {}),
                      layout,
                    });
                  }}
                  title={
                    disabled ? 'Add a select property to group by' : undefined
                  }
                  type="button"
                >
                  {icon}
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {view.layout === 'board' && selects.length > 0 && (
          <div className="space-y-1 border-t border-border pt-2">
            <div className="px-1 text-xs text-muted-foreground">Group by</div>
            <div className="flex flex-col gap-0.5">
              {selects.map((property) => {
                const active = property.id === (view.groupBy ?? selects[0].id);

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

        <div className="space-y-0.5 border-t border-border pt-1">
          {database.views.length > 1 && (
            <>
              <button
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-accent disabled:opacity-40"
                disabled={!canMoveLeft}
                onClick={() => move(-1)}
                type="button"
              >
                <ArrowLeftIcon className="size-3.5" />
                Move left
              </button>
              <button
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-accent disabled:opacity-40"
                disabled={!canMoveRight}
                onClick={() => move(1)}
                type="button"
              >
                <ArrowRightIcon className="size-3.5" />
                Move right
              </button>
            </>
          )}
          <button
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-accent disabled:opacity-40"
            disabled={!canDuplicate}
            onClick={() => {
              onOpenChange(false);
              void edit.duplicateView(view.id).then((created) => {
                if (created) onSelectView(created.id);
              });
            }}
            type="button"
          >
            <CopyIcon className="size-3.5" />
            Duplicate view
          </button>
          <button
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs text-destructive hover:bg-destructive/10 disabled:opacity-40"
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
            <Trash2Icon className="size-3.5" />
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
  const selects = database.properties.filter(
    (property) => property.type === 'select'
  );
  const canAdd = database.views.length < MAX_VIEWS;

  const handleAddView = (layout: DatabaseLayout) => {
    if (!edit) return;

    setAddOpen(false);
    void edit
      .createView({
        ...(layout === 'board' && selects[0] ? { groupBy: selects[0].id } : {}),
        layout,
      })
      .then((created) => {
        if (created) onSelectView(created.id);
      });
  };

  return (
    <div
      className="flex flex-wrap items-center gap-1 text-muted-foreground"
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
      role="tablist"
      tabIndex={-1}
    >
      {database.views.map((view, index) => {
        const active = view.id === activeView.id;
        const icon = view.layout === 'board' ? <KanbanIcon /> : <TableIcon />;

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
              className="inline-flex size-7 items-center justify-center rounded-full hover:bg-accent hover:text-foreground disabled:opacity-50 [&_svg]:size-3.5"
              disabled={!canAdd}
              title={canAdd ? 'Add view' : `Maximum ${MAX_VIEWS} views reached`}
              type="button"
            >
              <PlusIcon />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-44 space-y-0.5 p-1 text-sm"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <button
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent"
              onClick={() => handleAddView('table')}
              type="button"
            >
              <TableIcon className="size-3.5" />
              Table
            </button>
            <button
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-40"
              disabled={selects.length === 0}
              onClick={() => handleAddView('board')}
              title={
                selects.length === 0
                  ? 'Add a select property to group by'
                  : undefined
              }
              type="button"
            >
              <KanbanIcon className="size-3.5" />
              Board
            </button>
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

  if (property.type === 'select' || property.type === 'multi-select') {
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
          className="w-72 space-y-2 p-2.5 text-xs"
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
            (property.type === 'select' || property.type === 'multi-select' ? (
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
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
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
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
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
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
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
              className="w-72 space-y-2 p-2.5 text-xs"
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
            className="w-52 p-1.5 text-xs"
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

export function DatabaseQueryToolbar({
  canEditProperties,
  className,
  filterBarOpen,
  onAddFilter,
  onAddRow,
  onPatchConfig,
  onPopoverOpenChange,
  onSearchChange,
  onToggleFilterBar,
  properties,
  searchQuery,
  view,
}: {
  canEditProperties: boolean;
  className?: string;
  filterBarOpen: boolean;
  onAddFilter: (property: DatabaseProperties[number]) => void;
  onAddRow?: () => void;
  onPatchConfig: (patch: ViewConfigPatch) => void;
  onPopoverOpenChange?: (open: boolean) => void;
  onSearchChange: (next: string) => void;
  onToggleFilterBar: () => void;
  properties: DatabaseProperties;
  searchQuery: string;
  view: DatabaseView;
}) {
  const [filterPickerOpen, setFilterPickerOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [propsOpen, setPropsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const notifyPopoverOpen = (
    nextFilter: boolean,
    nextSort: boolean,
    nextProps: boolean,
    nextSearch: boolean
  ) => {
    onPopoverOpenChange?.(nextFilter || nextSort || nextProps || nextSearch);
  };

  const handleFilterPickerOpenChange = (open: boolean) => {
    setFilterPickerOpen(open);
    notifyPopoverOpen(open, sortOpen, propsOpen, searchOpen);
  };
  const handleSortOpenChange = (open: boolean) => {
    setSortOpen(open);
    notifyPopoverOpen(filterPickerOpen, open, propsOpen, searchOpen);
  };
  const handlePropsOpenChange = (open: boolean) => {
    setPropsOpen(open);
    notifyPopoverOpen(filterPickerOpen, sortOpen, open, searchOpen);
  };
  const handleSearchOpenChange = (open: boolean) => {
    setSearchOpen(open);
    notifyPopoverOpen(filterPickerOpen, sortOpen, propsOpen, open);
  };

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
            className="w-52 p-1.5 text-xs"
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
          <span className="rounded-full bg-editor-primary/15 px-1 text-[11px] leading-4 font-medium">
            {filterCount}
          </span>
        </button>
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
              <span className="rounded-full bg-editor-primary/15 px-1 text-[11px] leading-4 font-medium">
                {sortCount}
              </span>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-72 space-y-2 p-2.5 text-xs"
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
                <span className="rounded-full bg-editor-primary/15 px-1 text-[11px] leading-4 font-medium">
                  {hiddenCount}
                </span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-60 space-y-1.5 p-2 text-xs"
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
        <button
          className="ml-1 inline-flex h-7 items-center gap-1 rounded bg-editor-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-editor-primary/90"
          data-database-toolbar-new=""
          onClick={onAddRow}
          type="button"
        >
          New
        </button>
      )}
    </div>
  );
}

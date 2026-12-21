'use client';

import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CheckIcon,
  FileTextIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  type Cell,
  type DatabaseEdit,
  type DatabaseProperties,
  type DatabaseRowTemplate,
  type DatabaseView,
  FILTER_OPERATORS_BY_TYPE,
  type FilterMode,
  type FilterOperator,
  type FilterRule,
  filterNeedsValue,
  MAX_FILTERS,
  MAX_NAME_LENGTH,
  MAX_SORTS,
  MAX_TEXT_LENGTH,
  type SortRule,
  type ViewConfigPatch,
} from 'platejs/database';
import { isComposingKeyEvent } from 'platejs/dom';
import { useEditorOverlay } from 'platejs/react';
import { useState } from 'react';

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
  moveMenuFocusByArrow,
  OptionTag,
  stopNonEscapeKeys,
} from './database-cell';
import { NO_MOTION } from './database-views';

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

export function PropertySearchList({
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
    <div className="space-y-1 text-xs" onKeyDownCapture={moveMenuFocusByArrow}>
      <div className="flex items-center gap-1.5 rounded border border-input bg-background px-2 md:py-1 pointer-coarse:py-0">
        <SearchIcon className="size-3 shrink-0 text-muted-foreground" />
        <input
          aria-label={placeholder}
          autoFocus
          className="h-12 w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground md:h-auto pointer-coarse:h-12 pointer-coarse:text-base"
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
              className="flex min-h-12 w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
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
  const ruleNumberText =
    typeof rule.value === 'number'
      ? String(rule.value)
      : typeof rule.value === 'string'
        ? rule.value
        : '';
  const [numberDraft, setNumberDraft] = useState(ruleNumberText);
  const [lastSyncedNumber, setLastSyncedNumber] = useState(ruleNumberText);

  if (ruleNumberText !== lastSyncedNumber) {
    setLastSyncedNumber(ruleNumberText);
    const parsedDraft = Number(numberDraft.trim().replaceAll(',', '.'));
    if (
      !(
        numberDraft.trim() !== '' &&
        Number.isFinite(parsedDraft) &&
        String(parsedDraft) === ruleNumberText
      )
    ) {
      setNumberDraft(ruleNumberText);
    }
  }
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
            className="flex min-h-12 items-center gap-1 rounded-l-full px-2.5 py-0.5 hover:bg-accent/60 md:min-h-0 pointer-coarse:min-h-12"
            type="button"
          >
            <span className="max-w-52 truncate">
              {formatRuleSummary(rule, property)}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className={cn('w-72 space-y-2 p-2.5 text-xs', NO_MOTION)}
          onKeyDown={stopNonEscapeKeys}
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
                className="h-12 min-w-0 flex-1 text-xs data-[size=sm]:h-12 md:h-7 md:data-[size=sm]:h-7 pointer-coarse:h-12 pointer-coarse:data-[size=sm]:h-12"
                size="sm"
              >
                <SelectValue>{property.name}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {properties.map((item) => (
                  <SelectItem
                    className="min-h-12 text-xs md:min-h-0 pointer-coarse:min-h-12"
                    key={item.id}
                    value={item.id}
                  >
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
                className="h-12 text-xs data-[size=sm]:h-12 md:h-7 md:data-[size=sm]:h-7 pointer-coarse:h-12 pointer-coarse:data-[size=sm]:h-12"
                size="sm"
              >
                <SelectValue>{OPERATOR_LABELS[rule.op]}</SelectValue>
              </SelectTrigger>
              <SelectContent className="w-auto min-w-(--anchor-width)">
                {ops.map((op) => (
                  <SelectItem
                    className="min-h-12 text-xs md:min-h-0 pointer-coarse:min-h-12"
                    key={op}
                    value={op}
                  >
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
              <div
                className="space-y-1"
                onKeyDownCapture={moveMenuFocusByArrow}
              >
                {property.options.length > 6 && (
                  <input
                    aria-label="Search options"
                    autoFocus
                    className="min-h-12 w-full rounded border border-input bg-background px-2 py-1 text-xs outline-none md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base"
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
                            className="flex min-h-12 w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12"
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
                className="min-h-12 w-full rounded border border-input bg-background px-2 py-1 text-xs md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base"
                inputMode="decimal"
                onChange={(event) => {
                  const next = event.target.value;

                  setNumberDraft(next);
                  const raw = next.trim();

                  if (raw === '') {
                    onChange({ ...rule, value: null });
                    return;
                  }

                  const normalized = raw.replaceAll(',', '.');

                  if (
                    normalized === '-' ||
                    normalized === '.' ||
                    normalized === '-.' ||
                    normalized.endsWith('.')
                  ) {
                    return;
                  }

                  const num = Number(normalized);

                  if (Number.isFinite(num)) {
                    onChange({ ...rule, value: num });
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                    event.preventDefault();
                    onOpenChange(false);
                  }
                }}
                placeholder="Type a number…"
                type="text"
                value={numberDraft}
              />
            ) : property.type === 'date' ? (
              <input
                aria-label="Filter date"
                autoFocus
                className="min-h-12 w-full rounded border border-input bg-background px-2 py-1 text-xs md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base"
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
                className="min-h-12 w-full rounded border border-input bg-background px-2 py-1 text-xs md:min-h-0 pointer-coarse:min-h-12 pointer-coarse:text-base"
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
              className="inline-flex min-h-12 items-center gap-1 rounded px-2 py-0.5 text-destructive hover:bg-destructive/10 md:min-h-0 pointer-coarse:min-h-12"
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
        className="inline-flex size-12 shrink-0 items-center justify-center rounded-r-full text-muted-foreground hover:text-foreground md:size-auto md:pr-1.5 md:pl-0.5 pointer-coarse:size-12 pointer-coarse:p-0"
        onClick={onRemove}
        type="button"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

export function SortPopoverContent({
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
                  className="h-12 min-w-0 flex-1 text-xs data-[size=sm]:h-12 md:h-7 md:data-[size=sm]:h-7 pointer-coarse:h-12 pointer-coarse:data-[size=sm]:h-12"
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
                        className="min-h-12 text-xs md:min-h-0 pointer-coarse:min-h-12"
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
                className="inline-flex min-h-12 items-center gap-1 rounded border border-input px-2 py-1 hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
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
                className="inline-flex size-12 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground md:size-auto md:p-1 pointer-coarse:size-12"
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
                className="flex min-h-12 w-full items-center rounded px-2 py-1 text-left hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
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
            className="min-h-12 rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground md:min-h-0 pointer-coarse:min-h-12"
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

  useEditorOverlay(
    !collapsed && (addOpen || sortPillOpen || editingFilterId !== null)
  );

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
                className="flex min-h-12 items-center gap-1 rounded-l-full px-2.5 py-0.5 hover:bg-accent/60 md:min-h-0 pointer-coarse:min-h-12"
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
          <button
            aria-label="Clear sorts"
            className="inline-flex size-12 shrink-0 items-center justify-center rounded-r-full text-muted-foreground hover:text-foreground md:size-auto md:pr-1.5 md:pl-0.5 pointer-coarse:size-12 pointer-coarse:p-0"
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
          className="min-h-12 min-w-12 rounded border border-border bg-background px-2.5 py-0.5 font-medium text-muted-foreground hover:bg-accent hover:text-foreground md:min-h-0 md:min-w-0 md:px-2 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:px-2.5"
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
              className="inline-flex min-h-12 items-center gap-1 rounded px-2.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 md:min-h-0 md:px-2 pointer-coarse:min-h-12 pointer-coarse:px-2.5"
              disabled={filters.length >= MAX_FILTERS}
              type="button"
            >
              <PlusIcon className="size-3" />
              Add filter
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className={cn('w-52 p-1.5 text-xs', NO_MOTION)}
            onKeyDown={stopNonEscapeKeys}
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
          className="min-h-12 min-w-12 rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground md:min-h-0 md:min-w-0 md:px-1.5 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:px-2"
          onClick={() => onPatchConfig({ filters: [] })}
          type="button"
        >
          Clear
        </button>
      )}
    </div>
  );
}

const templateFieldClassName =
  'h-12 w-full min-w-0 rounded border border-input bg-background px-2 text-xs outline-none select-text placeholder:text-muted-foreground focus:ring-2 focus:ring-ring md:h-7 pointer-coarse:h-12 pointer-coarse:text-base';

const NONE = '\u0000none';

export function TemplatesMenu({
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
            className="flex min-h-12 min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm md:min-h-0 pointer-coarse:min-h-12"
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
                'inline-flex size-12 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground focus-visible:opacity-100 md:size-6 pointer-coarse:size-12 [@media(hover:none)]:opacity-100',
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
              className="inline-flex size-12 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-hover/template:opacity-100 hover:bg-background hover:text-destructive focus-visible:opacity-100 md:mr-1 md:size-6 pointer-coarse:mr-0 pointer-coarse:size-12 [@media(hover:none)]:opacity-100"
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
                  className={cn(
                    templateFieldClassName,
                    'w-12 px-0 text-center md:w-9 pointer-coarse:w-12'
                  )}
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
                      className="h-12 w-full text-xs data-[size=sm]:h-12 md:h-7 md:data-[size=sm]:h-7 pointer-coarse:h-12 pointer-coarse:data-[size=sm]:h-12"
                      size="sm"
                    >
                      <span className="shrink-0 text-muted-foreground">
                        {property.name}
                      </span>
                      <SelectValue>
                        {(() => {
                          const selectedId = Array.isArray(cells[property.id])
                            ? (cells[property.id] as string[])[0]
                            : undefined;
                          const selectedOption = property.options.find(
                            (option) => option.id === selectedId
                          );

                          return selectedOption ? selectedOption.name : 'None';
                        })()}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className={NO_MOTION}>
                      <SelectItem
                        className="min-h-12 text-xs md:min-h-0 pointer-coarse:min-h-12"
                        value={NONE}
                      >
                        None
                      </SelectItem>
                      {property.options.map((option) => (
                        <SelectItem
                          className="min-h-12 text-xs md:min-h-0 pointer-coarse:min-h-12"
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
                    className="h-12 rounded px-2 text-xs text-muted-foreground hover:bg-accent md:h-7 pointer-coarse:h-12"
                    onClick={reset}
                    type="button"
                  >
                    Cancel
                  </button>
                )}
                <button
                  className="h-12 rounded bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 md:h-7 pointer-coarse:h-12"
                  disabled={!name.trim() || saving}
                  type="submit"
                >
                  Save template
                </button>
              </div>
            </form>
          ) : (
            <button
              className="flex min-h-12 w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground md:min-h-0 pointer-coarse:min-h-12"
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

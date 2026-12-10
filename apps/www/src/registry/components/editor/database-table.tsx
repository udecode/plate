'use client';

import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EyeOffIcon,
  GripVerticalIcon,
  ListFilterIcon,
  PencilIcon,
  PlusIcon,
  TextIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {
  CALCULATION_OPERATORS_BY_TYPE,
  type CalculationOperator,
  type Cell,
  calculateColumn,
  clampColumnWidth,
  columnCalculation,
  columnWidth,
  createDatabaseKey,
  type DatabaseAutofillAction,
  type DatabaseEdit,
  type DatabasePerson,
  type DatabaseRow,
  type DatabaseRowGroup,
  type DatabaseSnapshot,
  type DatabaseView,
  defaultRowValuesForFilters,
  defaultStatusOptions,
  type GroupableProperty,
  groupRowsByProperty,
  isReadOnlyPropertyType,
  isSelectProperty,
  MAX_NAME_LENGTH,
  moveVisiblePropertyIndex,
  OPTION_COLORS,
  type OptionColor,
  readCell,
  type SelectOption,
  type SelectProperty,
  VALUE_TYPES,
  type ValueProperty,
  type ValueType,
  type ViewConfigPatch,
  visibleProperties,
  copyCells,
  pastePlan,
  readPaste,
  clearWrites,
  fillWrites,
  type GridCell,
  type GridRange,
  type GridShape,
  gridCommand,
  rangeBounds,
  repairCell,
  repairRange,
  startCell,
} from 'platejs/database';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type GridCellCoord,
  type GridCellDOMProps,
  type GridMissingRange,
  type GridRowDOMProps,
  type GridSpacerDOMProps,
  type GridTrackInput,
  type GridTrackSegment,
  useGridWindow,
} from 'platejs/react/virtualized';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  AI_ACTIONS,
  AutofillButton,
  AutofillRuleEditor,
  canAutofill,
  type DatabaseAutofill,
  defaultPropertyAI,
  useDatabaseAutofill,
} from './database-autofill';
import {
  CellEditor,
  CellText,
  CommitInput,
  canEditAsText,
  canWrapInEditor,
  type EditEnd,
  ListValueCell,
  formatDay,
  formatTimestamp,
  OPTION_CLASSES,
  OptionTag,
  PROPERTY_TYPES,
} from './database-cell';
import {
  GroupHeader,
  moveMenuFocusByArrow,
  ROW_MENU_ITEM_CLASS,
  RowActionsMenuContent,
  useCollapsedGroups,
} from './database-views';

export { CommitInput, OptionTag };

const GUTTER_WIDTH = 'w-6 sm:w-15';
const TITLE_LEFT = 'left-6 sm:left-15';

const cellClassName =
  'border-border border-b border-r px-2 py-1.5 align-top break-words scroll-mt-10';
const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset';
const inputClassName =
  'w-full min-w-0 select-text bg-transparent outline-none placeholder:text-muted-foreground';

const moveFocusByArrow = moveMenuFocusByArrow;

export function selectedOptions(property: SelectProperty, row: DatabaseRow) {
  const view = readCell(property, row.cells[property.id]);

  if (view.type === 'select' || view.type === 'status') {
    return view.value ? [view.value] : [];
  }

  return view.type === 'multi-select' ? view.value : [];
}

function SelectPicker({
  edit,
  onClose,
  property,
  query: initialQuery,
  row,
}: {
  edit: DatabaseEdit;
  onClose: () => void;
  property: SelectProperty;
  query: string;
  row: DatabaseRow;
}) {
  const [query, setQuery] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);
  const selected = new Set(
    selectedOptions(property, row).map((option) => option.id)
  );
  const multi = property.type === 'multi-select';
  const status = property.type === 'status';
  const search = query.trim().toLowerCase();
  const matches = property.options.filter((option) =>
    option.name.toLowerCase().includes(search)
  );
  const exact = property.options.find(
    (option) => option.name.toLowerCase() === search
  );

  const write = (ids: string[]) =>
    edit.write([
      { cells: { [property.id]: ids.length > 0 ? ids : null }, rowId: row.id },
    ]);

  const toggle = (optionId: string) => {
    if (selected.has(optionId)) {
      write([...selected].filter((id) => id !== optionId));
    } else {
      write(multi ? [...selected, optionId] : [optionId]);
    }
    if (!multi) onClose();
  };

  const create = () => {
    const name = query.trim();

    if (!name) return;

    const option: SelectOption = {
      color: OPTION_COLORS[property.options.length % OPTION_COLORS.length],
      id: createDatabaseKey(),
      name,
    };

    if (
      edit.changeSchema({ option, propertyId: property.id, type: 'addOption' })
    ) {
      write(multi ? [...selected, option.id] : [option.id]);
    }
    setQuery('');
    if (!multi) onClose();
  };

  useLayoutEffect(() => {
    const element = input.current;

    element?.focus({ preventScroll: true });
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const [editingOption, setEditingOption] = useState<{
    color: OptionColor;
    id: string;
    name: string;
  } | null>(null);

  const commitOptionEdit = () => {
    if (!editingOption) return;

    const trimmed = editingOption.name.trim();

    if (trimmed.length > 0) {
      edit.changeSchema({
        color: editingOption.color,
        name: trimmed,
        optionId: editingOption.id,
        propertyId: property.id,
        type: 'updateOption',
      });
    }
    setEditingOption(null);
  };

  return (
    <>
      <input
        className={cn(
          inputClassName,
          'border-b border-border px-2 py-1.5 pointer-coarse:text-base'
        )}
        maxLength={MAX_NAME_LENGTH}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();

          if (event.key !== 'Enter' || isComposingKeyEvent(event)) {
            return;
          }

          event.preventDefault();

          if (exact) toggle(exact.id);
          else create();
        }}
        placeholder="Search or create an option"
        ref={input}
        value={query}
      />
      <div className="max-h-60 overflow-y-auto py-1">
        {matches.map((option) =>
          editingOption?.id === option.id ? (
            <div
              className="space-y-2 rounded bg-muted/60 p-2"
              data-option-editor=""
              key={option.id}
            >
              <input
                aria-label="Option name"
                autoFocus
                className="w-full rounded border border-input bg-background px-2 py-1 text-xs outline-none focus:ring-2 focus:ring-ring"
                maxLength={MAX_NAME_LENGTH}
                onChange={(event) =>
                  setEditingOption((current) =>
                    current ? { ...current, name: event.target.value } : null
                  )
                }
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                    event.preventDefault();
                    commitOptionEdit();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setEditingOption(null);
                  }
                }}
                type="text"
                value={editingOption.name}
              />
              <div className="flex flex-wrap gap-1">
                {OPTION_COLORS.map((color) => (
                  <button
                    aria-label={`Color ${color}`}
                    aria-pressed={editingOption.color === color}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-xs capitalize',
                      OPTION_CLASSES[color],
                      editingOption.color === color && 'ring-2 ring-ring'
                    )}
                    key={color}
                    onClick={() =>
                      setEditingOption((current) =>
                        current ? { ...current, color } : null
                      )
                    }
                    type="button"
                  >
                    {color}
                  </button>
                ))}
              </div>
              <div className="flex justify-end gap-1">
                <button
                  className="rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent"
                  onClick={() => setEditingOption(null)}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground hover:opacity-90"
                  onClick={commitOptionEdit}
                  type="button"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <div
              className="group flex items-center gap-1 rounded px-2 py-1 hover:bg-accent"
              key={option.id}
            >
              <button
                className="flex flex-1 items-center gap-2 text-left"
                onClick={() => toggle(option.id)}
                type="button"
              >
                <OptionTag option={option} status={status} />
                {selected.has(option.id) && (
                  <CheckIcon className="ml-auto size-3.5 text-muted-foreground" />
                )}
              </button>
              <button
                aria-label={`Edit option ${option.name}`}
                className="text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"
                data-arrow-skip=""
                onClick={() =>
                  setEditingOption({
                    color: option.color,
                    id: option.id,
                    name: option.name,
                  })
                }
                type="button"
              >
                <PencilIcon className="size-3" />
              </button>
              <button
                aria-label={`Delete option ${option.name}`}
                className="text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"
                data-arrow-skip=""
                onClick={() =>
                  edit.changeSchema({
                    optionId: option.id,
                    propertyId: property.id,
                    type: 'deleteOption',
                  })
                }
                type="button"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          )
        )}
        {query.trim() && !exact && (
          <button
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-accent"
            onClick={create}
            type="button"
          >
            <PlusIcon className="size-3.5" />
            Create{' '}
            <OptionTag
              option={{ color: 'gray', id: '', name: query.trim() }}
              status={status}
            />
          </button>
        )}
      </div>
    </>
  );
}

export function SelectCell({
  edit,
  onClose,
  onOpen,
  open,
  property,
  query,
  returnFocus,
  row,
  stretch = false,
  triggerTabIndex,
}: {
  edit: DatabaseEdit;
  onClose: (end: EditEnd) => void;
  onOpen: () => void;
  open: boolean;
  property: SelectProperty;
  query: string;
  returnFocus: boolean;
  row: DatabaseRow;
  stretch?: boolean;
  triggerTabIndex?: number;
}) {
  return (
    <FloatingPopover
      isInside={(target) => Boolean(target.closest('[data-option-editor]'))}
      onOpenChange={(next) => {
        if (next) onOpen();
        else onClose('blur');
      }}
      open={open}
    >
      <FloatingPopoverTrigger>
        <button
          aria-label={`${property.name}, ${row.title || 'Untitled'}`}
          className={cn(
            'flex min-h-6 w-full min-w-0 flex-wrap items-center gap-1 overflow-hidden text-left',
            stretch && 'after:absolute after:inset-0'
          )}
          onClick={(event) => {
            if (event.shiftKey) event.preventDefault();
          }}
          tabIndex={triggerTabIndex}
          type="button"
        >
          {selectedOptions(property, row).map((option) => (
            <OptionTag
              key={option.id}
              option={option}
              status={property.type === 'status'}
            />
          ))}
        </button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="start"
        className="p-1"
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (
            event.target instanceof Element &&
            event.target.closest('[data-option-editor]')
          ) {
            return;
          }
          onClose('stay');
        }}
        onFinalFocus={(event) => {
          if (!returnFocus) event.preventDefault();
        }}
        onInitialFocus={(event) => {
          event.preventDefault();
        }}
        onKeyDownCapture={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[data-option-editor]')
          ) {
            return;
          }
          if (event.key === 'Tab' && !isComposingKeyEvent(event)) {
            event.preventDefault();
            onClose(event.shiftKey ? 'left' : 'right');
          } else {
            moveFocusByArrow(event);
          }
        }}
      >
        <SelectPicker
          edit={edit}
          onClose={() => onClose('stay')}
          property={property}
          query={query}
          row={row}
        />
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

type Property = DatabaseSnapshot['properties'][number];

function PropertyHeader({
  autofill,
  canMoveLeft,
  canMoveRight,
  edit,
  onDelete,
  onFilter,
  onHide,
  onMove,
  onOpenChange,
  onReturnFocus,
  onRunAutofill,
  onSort,
  open,
  property,
}: {
  autofill: DatabaseAutofill;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  edit: DatabaseEdit | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  property: Property;
  onDelete?: () => void;
  onFilter?: () => void;
  onHide?: () => void;
  onMove?: (direction: 'left' | 'right') => void;
  onReturnFocus?: () => void;
  onRunAutofill?: (scope: 'all' | 'empty') => void;
  onSort?: (direction: 'asc' | 'desc') => void;
}) {
  const icon =
    property.type === 'title' ? (
      <TextIcon />
    ) : (
      PROPERTY_TYPES[property.type].icon
    );
  const label = (
    <span className="flex min-w-0 items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0">
      {icon}
      <span className="truncate">{property.name || 'Untitled'}</span>
    </span>
  );
  const aiRule = property.type !== 'title' && property.ai;
  const menu =
    !edit && !onSort && !onFilter ? (
      label
    ) : (
      <PropertyMenu
        autofill={autofill}
        canMoveLeft={canMoveLeft}
        canMoveRight={canMoveRight}
        edit={edit}
        label={label}
        onDelete={onDelete}
        onFilter={onFilter}
        onHide={onHide}
        onMove={onMove}
        onOpenChange={onOpenChange}
        onReturnFocus={onReturnFocus}
        onRunAutofill={onRunAutofill}
        onSort={onSort}
        open={open}
        property={property}
      />
    );

  if (!aiRule) return menu;

  const autoUpdate = aiRule.autoUpdate === true;

  return (
    <div
      className="flex min-w-0 items-center gap-0.5"
      data-autofill-auto-update={autoUpdate ? 'on' : undefined}
    >
      <div className="min-w-0 flex-1">{menu}</div>
      {edit && onRunAutofill ? (
        <AutofillButton
          busy={autofill.isRunning(property.id)}
          className={cn(
            'relative z-10',
            autoUpdate && 'text-amber-700 dark:text-primary'
          )}
          label={`${
            autoUpdate ? 'Auto-updates on page edits · ' : ''
          }Run AI autofill for ${property.name}`}
          onRun={() => onRunAutofill('all')}
        />
      ) : (
        <PlateAiIcon
          aria-label={
            autoUpdate
              ? 'AI autofill column, auto-updates on page edits'
              : 'AI autofill column'
          }
          className={cn(
            'size-3.5 shrink-0',
            autoUpdate
              ? 'text-amber-700 dark:text-primary'
              : 'text-muted-foreground'
          )}
        />
      )}
    </div>
  );
}

const itemClassName = ROW_MENU_ITEM_CLASS;

function PropertyMenu({
  autofill,
  canMoveLeft,
  canMoveRight,
  edit,
  label,
  onDelete,
  onFilter,
  onHide,
  onMove,
  onOpenChange,
  onReturnFocus,
  onRunAutofill,
  onSort,
  open,
  property,
}: {
  autofill: DatabaseAutofill;
  onRunAutofill?: (scope: 'all' | 'empty') => void;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  edit: DatabaseEdit | null;
  label: ReactNode;
  onDelete?: () => void;
  onFilter?: () => void;
  onHide?: () => void;
  onMove?: (direction: 'left' | 'right') => void;
  onOpenChange: (open: boolean) => void;
  onReturnFocus?: () => void;
  onSort?: (direction: 'asc' | 'desc') => void;
  open: boolean;
  property: Property;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const skipReturnFocusRef = useRef(false);

  return (
    <FloatingPopover
      onOpenChange={(next) => {
        setConfirmDelete(false);
        onOpenChange(next);
      }}
      open={open}
    >
      <FloatingPopoverTrigger>
        <button
          className="flex w-full items-center rounded px-1 py-0.5 after:absolute after:inset-0 hover:bg-accent"
          tabIndex={-1}
          type="button"
        >
          {label}
          <ChevronDownIcon className="ml-auto size-3.5 shrink-0 opacity-0 transition-opacity group-hover/col:opacity-60" />
        </button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="start"
        className="max-h-[min(36rem,75vh)] w-64 overflow-y-auto p-1"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (skipReturnFocusRef.current) {
            skipReturnFocusRef.current = false;

            return;
          }
          onReturnFocus?.();
        }}
        onKeyDownCapture={moveFocusByArrow}
      >
        {edit && (
          <div className="px-1 py-1">
            <CommitInput
              aria-label="Property name"
              className="rounded border border-border px-2 py-1"
              maxLength={MAX_NAME_LENGTH}
              onCommit={(next) => {
                const name = next.trim();

                if (!name) return false;

                return edit.changeSchema({
                  name,
                  propertyId: property.id,
                  type: 'renameProperty',
                });
              }}
              value={property.name}
            />
          </div>
        )}
        {(onSort || onFilter) && (
          <>
            {edit && <div className="my-1 border-t border-border" />}
            {onSort && (
              <>
                <button
                  className={itemClassName}
                  onClick={() => {
                    onSort('asc');
                    onOpenChange(false);
                  }}
                  type="button"
                >
                  <ArrowUpIcon />
                  Sort ascending
                </button>
                <button
                  className={itemClassName}
                  onClick={() => {
                    onSort('desc');
                    onOpenChange(false);
                  }}
                  type="button"
                >
                  <ArrowDownIcon />
                  Sort descending
                </button>
              </>
            )}
            {onFilter && (
              <button
                className={itemClassName}
                onClick={() => {
                  skipReturnFocusRef.current = true;
                  onOpenChange(false);
                  onFilter();
                }}
                type="button"
              >
                <ListFilterIcon />
                Filter
              </button>
            )}
          </>
        )}
        {edit && property.type !== 'title' && canAutofill(property) && (
          <>
            <div className="my-1 border-t border-border" />
            <AutofillRuleEditor
              autofill={autofill}
              edit={edit}
              onRun={(scope) => {
                skipReturnFocusRef.current = true;
                onOpenChange(false);
                onRunAutofill?.(scope);
              }}
              property={property}
            />
          </>
        )}
        {edit && property.type !== 'title' && (
          <>
            <div className="my-1 border-t border-border" />
            <p className="px-2 pt-1 pb-1 text-xs text-muted-foreground">Type</p>
            {VALUE_TYPES.map((type) => (
              <button
                aria-pressed={property.type === type}
                className={itemClassName}
                key={type}
                onClick={() =>
                  edit.changeSchema({
                    propertyId: property.id,
                    to: type,
                    type: 'changeType',
                  })
                }
                type="button"
              >
                {PROPERTY_TYPES[type].icon}
                {PROPERTY_TYPES[type].label}
                {property.type === type && <CheckIcon className="ml-auto" />}
              </button>
            ))}
            <div className="my-1 border-t border-border" />
            {onMove && (
              <>
                <button
                  className={cn(itemClassName, 'disabled:opacity-40')}
                  disabled={!canMoveLeft}
                  onClick={() => {
                    onMove('left');
                    onOpenChange(false);
                  }}
                  type="button"
                >
                  <ArrowLeftIcon />
                  Move left
                </button>
                <button
                  className={cn(itemClassName, 'disabled:opacity-40')}
                  disabled={!canMoveRight}
                  onClick={() => {
                    onMove('right');
                    onOpenChange(false);
                  }}
                  type="button"
                >
                  <ArrowRightIcon />
                  Move right
                </button>
              </>
            )}
            {onHide && (
              <button
                className={itemClassName}
                onClick={() => {
                  onHide();
                  onOpenChange(false);
                }}
                type="button"
              >
                <EyeOffIcon />
                Hide in view
              </button>
            )}
            <div className="my-1 border-t border-border" />
            <button
              className={cn(itemClassName, confirmDelete && 'text-destructive')}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);

                  return;
                }

                edit.changeSchema({
                  propertyId: property.id,
                  type: 'deleteProperty',
                });
                onDelete?.();
              }}
              type="button"
            >
              <Trash2Icon />
              {confirmDelete
                ? 'Delete its values from every row?'
                : 'Delete property'}
            </button>
          </>
        )}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

/** Add a property of `type`, seeding status options or an AI rule. */
export function addProperty(
  edit: DatabaseEdit,
  type: ValueType,
  action?: DatabaseAutofillAction
) {
  const meta = action
    ? AI_ACTIONS.find((item) => item.action === action)
    : undefined;

  return edit.changeSchema({
    property: {
      id: createDatabaseKey(),
      name: meta?.propertyName ?? PROPERTY_TYPES[type].label,
      options: type === 'status' ? defaultStatusOptions() : [],
      type,
      ...(action ? { ai: defaultPropertyAI(action) } : {}),
    },
    type: 'addProperty',
  });
}

const tileClassName =
  'flex min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground';

/** Popover listing AI autofill quick creators and every property type. */
export function AddPropertyMenu({
  children,
  edit,
}: {
  children: ReactElement;
  edit: DatabaseEdit;
}) {
  const [open, setOpen] = useState(false);
  const create = (type: ValueType, action?: DatabaseAutofillAction) => {
    addProperty(edit, type, action);
    setOpen(false);
  };

  return (
    <FloatingPopover onOpenChange={setOpen} open={open}>
      <FloatingPopoverTrigger>{children}</FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="end"
        className="max-h-[min(70vh,28rem)] w-80 overflow-y-auto overscroll-contain p-1.5"
        data-add-property=""
        onKeyDownCapture={moveFocusByArrow}
      >
        <p className="flex items-center gap-1.5 px-2 pt-0.5 pb-1 text-xs text-muted-foreground">
          <PlateAiIcon className="size-3.5" />
          AI autofill
        </p>
        <div className="grid grid-cols-1 gap-0.5">
          {AI_ACTIONS.map((item) => (
            <button
              className={tileClassName}
              key={item.action}
              onClick={() => create(item.propertyType, item.action)}
              type="button"
            >
              {item.icon}
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{item.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              </span>
            </button>
          ))}
        </div>
        <div className="my-1.5 border-t border-border" />
        <p className="px-2 pb-1 text-xs text-muted-foreground">Type</p>
        <div className="grid grid-cols-2 gap-0.5">
          {VALUE_TYPES.map((type) => (
            <button
              className={tileClassName}
              key={type}
              onClick={() => create(type)}
              type="button"
            >
              {PROPERTY_TYPES[type].icon}
              <span className="truncate">{PROPERTY_TYPES[type].label}</span>
            </button>
          ))}
        </div>
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

type Editing = {
  anchor: HTMLElement | null;
  cell: GridCell;
  text: string | null;
};

function TitleCell({
  edit,
  editing,
  onEnd,
  openPage,
  row,
}: {
  edit: DatabaseEdit | null;
  editing: Editing | null;
  onEnd: (end: EditEnd) => void;
  openPage: (pageId: string) => void;
  row: DatabaseRow;
}) {
  const overlayEditing = Boolean(edit && editing?.anchor);
  const inlineEditing = Boolean(edit && editing && !editing.anchor);

  return (
    <div className="group relative flex items-center gap-2">
      {row.icon && <span>{row.icon}</span>}
      {inlineEditing && edit && editing ? (
        <div className="min-w-0 flex-1">
          <CellEditor
            edit={edit}
            onEnd={onEnd}
            property={{ type: 'title' }}
            row={row}
            text={editing.text}
          />
        </div>
      ) : (
        <span
          className={cn(
            'min-w-0 flex-1 truncate font-medium',
            !row.title && 'text-muted-foreground'
          )}
        >
          {row.title || 'Untitled'}
        </span>
      )}
      {overlayEditing && edit && editing && (
        <CellEditor
          anchor={editing.anchor}
          edit={edit}
          onEnd={onEnd}
          property={{ type: 'title' }}
          row={row}
          text={editing.text}
        />
      )}
      {row.canOpen && !(edit && editing) && (
        <button
          className="pointer-events-none absolute top-1/2 right-0 -translate-y-1/2 rounded border border-border bg-background px-1.5 text-xs text-muted-foreground opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-accent focus-visible:pointer-events-auto focus-visible:opacity-100"
          onClick={() => openPage(row.id)}
          tabIndex={-1}
          type="button"
        >
          Open
        </button>
      )}
    </div>
  );
}

function TableCell({
  autofill,
  edit,
  editing,
  onEdit,
  onEnd,
  people,
  property,
  row,
}: {
  autofill: DatabaseAutofill;
  edit: DatabaseEdit | null;
  editing: Editing | null;
  onEdit: () => void;
  onEnd: (end: EditEnd) => void;
  property: ValueProperty;
  row: DatabaseRow;
  people?: readonly DatabasePerson[];
}) {
  const value = (() => {
    if (property.type === 'checkbox') {
      const view = readCell(property, row.cells[property.id]);

      return (
        <Checkbox
          aria-label={`${property.name}, ${row.title || 'Untitled'}`}
          checked={view.type === 'checkbox' && view.value}
          disabled={!edit}
          onCheckedChange={(checked) =>
            edit?.write([
              {
                cells: { [property.id]: checked === true ? true : null },
                rowId: row.id,
              },
            ])
          }
          onClick={(event) =>
            event.currentTarget.closest<HTMLElement>('[data-column]')?.focus()
          }
          tabIndex={-1}
        />
      );
    }
    if (isReadOnlyPropertyType(property.type) || !edit) {
      return <CellText people={people} property={property} row={row} />;
    }
    if (isSelectProperty(property)) {
      return (
        <SelectCell
          edit={edit}
          onClose={onEnd}
          onOpen={onEdit}
          open={editing !== null}
          property={property}
          query={editing?.text ?? ''}
          returnFocus={false}
          row={row}
          stretch
          triggerTabIndex={-1}
        />
      );
    }
    if (property.type === 'person' || property.type === 'files') {
      return (
        <ListValueCell
          edit={edit}
          onClose={onEnd}
          onOpen={onEdit}
          open={editing !== null}
          people={people}
          property={property}
          query={editing?.text ?? ''}
          returnFocus={false}
          row={row}
          stretch
          triggerTabIndex={-1}
        />
      );
    }
    if (editing) {
      if (editing.anchor && canWrapInEditor(property)) {
        return (
          <>
            <CellText people={people} property={property} row={row} />
            <CellEditor
              anchor={editing.anchor}
              edit={edit}
              onEnd={onEnd}
              property={property}
              row={row}
              text={editing.text}
            />
          </>
        );
      }

      return (
        <CellEditor
          edit={edit}
          onEnd={onEnd}
          property={property}
          row={row}
          text={editing.text}
        />
      );
    }

    return <CellText people={people} property={property} row={row} />;
  })();

  if (!property.ai || !edit || editing) return value;

  const busy = autofill.isRunning(property.id, row.id);

  return (
    <>
      {value}
      <AutofillButton
        busy={busy}
        className={cn(
          'absolute top-1.5 right-2 z-10 bg-background',
          busy
            ? 'opacity-100'
            : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'
        )}
        label={`Run AI autofill for ${property.name} on ${
          row.title || 'Untitled'
        }`}
        onRun={() => autofill.run(property, [row])}
      />
    </>
  );
}

const copyData = (data: Record<string, string>) => {
  const allow = (event: Event) => event.preventDefault();
  const write = (event: globalThis.ClipboardEvent) => {
    for (const [type, value] of Object.entries(data)) {
      event.clipboardData?.setData(type, value);
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  document.addEventListener('beforecopy', allow, { capture: true });
  document.addEventListener('copy', write, { capture: true });
  try {
    // oxlint-disable-next-line typescript/no-deprecated -- Custom clipboard MIME types require the synchronous copy event path.
    return document.execCommand('copy');
  } finally {
    document.removeEventListener('beforecopy', allow, { capture: true });
    document.removeEventListener('copy', write, { capture: true });
  }
};

type CursorMemory = {
  read: () => GridCell | null;
  write: (cell: GridCell) => void;
};

export const isTyping = (target: EventTarget | null) =>
  target instanceof Element &&
  (target.closest('input, textarea, select') !== null ||
    target.closest('[contenteditable]')?.getAttribute('contenteditable') ===
      'true');

const DEFAULT_ROW_HEIGHT = 37;
const DEFAULT_COL_WIDTH = 160;
const ROW_OVERSCAN = 4;
const COL_OVERSCAN = 2;
const HEADER_ROW_KEY = '__database_header__' as GridTrackInput['key'];

const toTrackKey = (id: string): GridTrackInput['key'] =>
  id as GridTrackInput['key'];

type GridCellAriaProps = Pick<
  GridCellDOMProps,
  | 'aria-colindex'
  | 'aria-colspan'
  | 'aria-rowindex'
  | 'aria-rowspan'
  | 'data-editor-grid-cell'
>;

const pickGridCellAriaProps = (props: GridCellDOMProps): GridCellAriaProps => ({
  ...(props['aria-colindex'] !== undefined
    ? { 'aria-colindex': props['aria-colindex'] }
    : {}),
  ...(props['aria-colspan'] !== undefined
    ? { 'aria-colspan': props['aria-colspan'] }
    : {}),
  ...(props['aria-rowindex'] !== undefined
    ? { 'aria-rowindex': props['aria-rowindex'] }
    : {}),
  ...(props['aria-rowspan'] !== undefined
    ? { 'aria-rowspan': props['aria-rowspan'] }
    : {}),
  'data-editor-grid-cell': props['data-editor-grid-cell'],
});

const findCellElement = (table: HTMLTableElement | null, cell: GridCell) =>
  table?.querySelector<HTMLElement>(
    `[data-row="${CSS.escape(cell.rowId ?? '')}"][data-column="${CSS.escape(
      cell.columnId
    )}"]`
  ) ?? null;

const focusCell = (
  table: HTMLTableElement | null,
  cell: GridCell,
  preventScroll = false
) => {
  const element = findCellElement(table, cell);

  if (element) {
    element.focus(preventScroll ? { preventScroll: true } : undefined);
  } else {
    const database = table?.closest('[data-database-boundary]');
    const fallback =
      database?.querySelector<HTMLElement>('[data-database-add]') ??
      database?.querySelector<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
      );
    fallback?.focus();
  }
};

const readCellElement = (element: HTMLElement): GridCell => ({
  columnId: element.dataset.column ?? '',
  rowId: element.dataset.row || null,
});

function RowActionsMenu({
  canReorder,
  onArchive,
  onDragEnd,
  onDragStart,
  onDuplicate,
  onOpenChange,
  onReturnFocus,
  open,
  openPage,
  row,
}: {
  canReorder: boolean;
  onArchive: () => void;
  onDragEnd: () => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDuplicate: () => void;
  onOpenChange: (open: boolean) => void;
  onReturnFocus: () => void;
  open: boolean;
  openPage: (pageId: string) => void;
  row: DatabaseRow;
}) {
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);

  return (
    <FloatingPopover onOpenChange={onOpenChange} open={open}>
      <FloatingPopoverAnchor element={anchorEl} />
      <button
        aria-label={`Row actions for ${row.title || 'Untitled'}`}
        className={cn(
          'inline-flex size-4.5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground',
          canReorder ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
          open
            ? 'opacity-100'
            : 'invisible opacity-0 group-hover/row:visible group-hover/row:opacity-100 focus-visible:visible focus-visible:opacity-100 [@media(hover:none)]:visible [@media(hover:none)]:opacity-60'
        )}
        data-row-handle={row.id}
        draggable={canReorder}
        onClick={(event) => {
          event.stopPropagation();
          onOpenChange(!open);
        }}
        onDragEnd={onDragEnd}
        onDragStart={onDragStart}
        ref={setAnchorEl}
        tabIndex={-1}
        title={
          canReorder
            ? 'Drag to reorder, or click for row actions'
            : 'Clear sorts, filters, and search to reorder rows'
        }
        type="button"
      >
        <GripVerticalIcon className="size-3.5" />
      </button>
      <RowActionsMenuContent
        onArchive={onArchive}
        onDuplicate={onDuplicate}
        onOpenChange={onOpenChange}
        onReturnFocus={onReturnFocus}
        openPage={openPage}
        row={row}
      />
    </FloatingPopover>
  );
}

const MAX_BULK_DUPLICATE = 20;
const MAX_BULK_ARCHIVE = 100;

function TableRow({
  autofill,
  canReorder,
  colSegments,
  cursorColumnId,
  dropPosition,
  edit,
  editing,
  getCellAriaProps,
  getColSpacerProps,
  gridRowIndex,
  hasRowSelection,
  isRowSelected,
  onArchive,
  onDragEnd,
  onDragOver,
  onDragStart,
  onDrop,
  onDuplicate,
  onEdit,
  onEnd,
  onInsertBelow,
  onRowMenuOpenChange,
  onRowMenuReturnFocus,
  onSelectCheckboxClick,
  onToggleRowSelect,
  openPage,
  people,
  properties,
  row,
  rowMenuOpen,
  rowProps,
  selectedFrom,
  selectedTo,
}: {
  autofill: DatabaseAutofill;
  canReorder: boolean;
  colSegments: readonly GridTrackSegment[];
  cursorColumnId: string | null;
  dropPosition: 'above' | 'below' | null;
  edit: DatabaseEdit | null;
  editing: Editing | null;
  getCellAriaProps: (colIndex: number) => GridCellAriaProps;
  getColSpacerProps: (range: GridMissingRange) => GridSpacerDOMProps;
  gridRowIndex: number;
  hasRowSelection: boolean;
  isRowSelected: boolean;
  onArchive: () => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLTableRowElement>) => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDrop: (event: DragEvent<HTMLTableRowElement>) => void;
  onDuplicate: () => void;
  onEdit: (cell: GridCell, text: string | null) => void;
  onEnd: (cell: GridCell, end: EditEnd) => void;
  onInsertBelow: () => void;
  onRowMenuOpenChange: (open: boolean) => void;
  onRowMenuReturnFocus: () => void;
  onSelectCheckboxClick: (shiftKey: boolean) => void;
  onToggleRowSelect: (checked: boolean) => void;
  openPage: (pageId: string) => void;
  people?: readonly DatabasePerson[];
  properties: DatabaseSnapshot['properties'];
  row: DatabaseRow;
  rowMenuOpen: boolean;
  rowProps: GridRowDOMProps;
  selectedFrom: number | null;
  selectedTo: number | null;
}) {
  const dropLineClassName =
    dropPosition === 'above'
      ? 'shadow-[inset_0_2px_0_0_var(--editor-primary,_var(--primary))]'
      : dropPosition === 'below'
        ? 'shadow-[inset_0_-2px_0_0_var(--editor-primary,_var(--primary))]'
        : undefined;
  const cellProps = (columnId: string, index: number) => ({
    ...getCellAriaProps(index),
    'aria-selected':
      selectedFrom !== null &&
      selectedTo !== null &&
      index >= selectedFrom &&
      index <= selectedTo
        ? true
        : undefined,
    className: cn(
      cellClassName,
      focusRing,
      dropLineClassName,
      index === 0
        ? cn(
            'sticky z-10',
            edit ? TITLE_LEFT : 'left-0',
            isRowSelected
              ? 'bg-[color-mix(in_oklab,var(--editor-primary,_var(--primary))_6%,var(--background))]'
              : 'bg-background',
            'aria-selected:bg-[color-mix(in_oklab,var(--editor-primary,_var(--primary))_11%,var(--background))]'
          )
        : cn(
            'relative',
            isRowSelected && 'bg-editor-primary/5',
            'aria-selected:bg-editor-primary/10'
          )
    ),
    'data-column': columnId,
    'data-row': row.id,
    tabIndex: columnId === cursorColumnId ? 0 : -1,
  });
  const at = (columnId: string) => ({ columnId, rowId: row.id });
  const editingAt = (columnId: string) =>
    editing?.cell.columnId === columnId ? editing : null;

  return (
    <tr
      {...rowProps}
      className="group/row"
      data-grid-row-index={gridRowIndex}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {edit && (
        <td
          className={cn(
            'sticky left-0 z-10 bg-background pr-0.5 align-middle sm:pr-1',
            GUTTER_WIDTH
          )}
        >
          <div className="flex items-center justify-end gap-0.5">
            <button
              aria-label={`Insert row below ${row.title || 'Untitled'}`}
              className="invisible hidden size-4.5 items-center justify-center rounded text-muted-foreground opacity-0 group-hover/row:visible group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:visible focus-visible:opacity-100 sm:inline-flex"
              data-row-insert={row.id}
              onClick={(event) => {
                event.stopPropagation();
                onInsertBelow();
              }}
              tabIndex={-1}
              title="Click to add a row below"
              type="button"
            >
              <PlusIcon className="size-3.5" />
            </button>
            <RowActionsMenu
              canReorder={canReorder}
              onArchive={onArchive}
              onDragEnd={onDragEnd}
              onDragStart={onDragStart}
              onDuplicate={onDuplicate}
              onOpenChange={onRowMenuOpenChange}
              onReturnFocus={onRowMenuReturnFocus}
              open={rowMenuOpen}
              openPage={openPage}
              row={row}
            />
            <Checkbox
              aria-label={`Select row ${row.title || 'Untitled'}`}
              checked={isRowSelected}
              className={cn(
                'max-sm:hidden',
                hasRowSelection || isRowSelected
                  ? 'opacity-100'
                  : 'invisible opacity-0 group-hover/row:visible group-hover/row:opacity-100 focus-visible:visible focus-visible:opacity-100'
              )}
              data-row-select={row.id}
              onCheckedChange={(checked) => onToggleRowSelect(checked === true)}
              onClick={(event) => {
                event.stopPropagation();
                onSelectCheckboxClick(event.shiftKey);
              }}
              tabIndex={-1}
            />
          </div>
        </td>
      )}
      {colSegments.map((colSeg) => {
        if (colSeg.kind === 'missing') {
          return (
            <td
              className="border-0 p-0"
              key={`col-spacer:${colSeg.start}-${colSeg.end}`}
              {...getColSpacerProps(colSeg)}
            />
          );
        }

        const property = properties[colSeg.index];

        if (!property) return null;

        if (colSeg.index === 0 || property.type === 'title') {
          return (
            <td {...cellProps(property.id, colSeg.index)} key={property.id}>
              <TitleCell
                edit={edit}
                editing={editingAt(property.id)}
                onEnd={(end) => onEnd(at(property.id), end)}
                openPage={openPage}
                row={row}
              />
            </td>
          );
        }

        return (
          <td {...cellProps(property.id, colSeg.index)} key={property.id}>
            <TableCell
              autofill={autofill}
              edit={edit}
              editing={editingAt(property.id)}
              onEdit={() => onEdit(at(property.id), null)}
              onEnd={(end) => onEnd(at(property.id), end)}
              people={people}
              property={property}
              row={row}
            />
          </td>
        );
      })}
      <td
        aria-label="Row trailing spacer"
        className={cn(
          'border-b border-border',
          isRowSelected && 'bg-editor-primary/5',
          dropLineClassName
        )}
      />
    </tr>
  );
}

const CALCULATION_LABELS: Readonly<
  Record<CalculationOperator, { menu: string; short: string }>
> = {
  average: { menu: 'Average', short: 'Average' },
  checked: { menu: 'Checked', short: 'Checked' },
  count_all: { menu: 'Count all', short: 'Count' },
  count_empty: { menu: 'Count empty', short: 'Empty' },
  count_not_empty: { menu: 'Count not empty', short: 'Not empty' },
  count_unique: { menu: 'Count unique', short: 'Unique' },
  count_values: { menu: 'Count values', short: 'Values' },
  earliest_date: { menu: 'Earliest date', short: 'Earliest' },
  latest_date: { menu: 'Latest date', short: 'Latest' },
  max: { menu: 'Max', short: 'Max' },
  median: { menu: 'Median', short: 'Median' },
  min: { menu: 'Min', short: 'Min' },
  none: { menu: 'None', short: '' },
  percent_checked: { menu: 'Percent checked', short: 'Checked' },
  percent_empty: { menu: 'Percent empty', short: 'Empty' },
  percent_not_empty: { menu: 'Percent not empty', short: 'Not empty' },
  percent_unchecked: { menu: 'Percent unchecked', short: 'Unchecked' },
  range: { menu: 'Range', short: 'Range' },
  sum: { menu: 'Sum', short: 'Sum' },
  unchecked: { menu: 'Unchecked', short: 'Unchecked' },
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function formatCalculation(
  operator: CalculationOperator,
  result: { formatted: string; value: number | string | null }
) {
  if (operator === 'earliest_date' || operator === 'latest_date') {
    if (typeof result.value !== 'string') return result.formatted || '—';

    return ISO_DAY.test(result.value)
      ? formatDay(result.value)
      : formatTimestamp(result.value) || result.formatted;
  }
  if (typeof result.value === 'number' && !result.formatted.endsWith('%')) {
    return result.value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  return result.formatted;
}

function CalculationCell({
  onPatchConfig,
  property,
  rows,
  view,
}: {
  onPatchConfig: (patch: ViewConfigPatch) => void;
  property: Property;
  rows: readonly DatabaseRow[];
  view: DatabaseView;
}) {
  const [open, setOpen] = useState(false);
  const operator = columnCalculation(property.id, view);
  const operators = CALCULATION_OPERATORS_BY_TYPE[property.type];
  const result =
    operator === 'none' ? null : calculateColumn(rows, property, operator);

  return (
    <FloatingPopover onOpenChange={setOpen} open={open}>
      <FloatingPopoverTrigger>
        <button
          aria-label={`Calculate ${property.name}`}
          className="flex h-6 w-full min-w-0 items-center justify-end gap-1 rounded px-1 text-xs text-muted-foreground transition-colors duration-100 after:absolute after:inset-0 hover:bg-accent hover:text-foreground"
          type="button"
        >
          {result ? (
            <>
              <span className="shrink-0">
                {CALCULATION_LABELS[operator].short}
              </span>
              <span className="truncate font-medium text-foreground tabular-nums">
                {formatCalculation(operator, result)}
              </span>
            </>
          ) : (
            <>
              Calculate
              <ChevronDownIcon className="size-3 shrink-0" />
            </>
          )}
        </button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="end"
        className="max-h-80 w-48 overflow-y-auto p-1"
        onKeyDownCapture={moveFocusByArrow}
        role="menu"
      >
        {operators.map((item) => (
          <button
            aria-checked={item === operator}
            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            key={item}
            onClick={() => {
              onPatchConfig({
                calculations: {
                  [property.id]: item === 'none' ? null : item,
                },
              });
              setOpen(false);
            }}
            role="menuitemradio"
            type="button"
          >
            <span className="flex-1 truncate">
              {CALCULATION_LABELS[item].menu}
            </span>
            {item === operator && <CheckIcon className="size-3.5 shrink-0" />}
          </button>
        ))}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const END_KEYS = {
  down: { key: 'ArrowDown', shiftKey: false },
  left: { key: 'Tab', shiftKey: true },
  right: { key: 'Tab', shiftKey: false },
};

export function DatabaseTable({
  autoUpdating,
  database,
  edit,
  groupBy = null,
  hasActiveQuery,
  memory,
  onClearQuery,
  onFilterProperty,
  onPatchConfig,
  onPinRows,
  onSortProperty,
  openPage,
  pendingNewRowId,
  rows: viewRows,
  view,
}: {
  database: DatabaseSnapshot;
  edit: DatabaseEdit | null;
  hasActiveQuery: boolean;
  memory: CursorMemory;
  groupBy?: GroupableProperty | null;
  onClearQuery: () => void;
  onFilterProperty?: (property: Property) => void;
  onPatchConfig: (patch: ViewConfigPatch) => void;
  onPinRows: (rowIds: readonly string[]) => void;
  onSortProperty?: (propertyId: string, direction: 'asc' | 'desc') => void;
  openPage: (pageId: string) => void;
  pendingNewRowId?: string | null;
  rows: readonly DatabaseRow[];
  view: DatabaseView;
  autoUpdating?: Readonly<Record<string, readonly string[]>>;
}) {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null
  );
  const [newRowId, setNewRowId] = useState<string | null>(null);
  const [handledNewRowId, setHandledNewRowId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [dragWidths, setDragWidths] = useState<Record<string, number>>({});
  const [dragColId, setDragColId] = useState<string | null>(null);
  const [overColId, setOverColId] = useState<string | null>(null);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const dragRowIdRef = useRef<string | null>(null);
  const [overRow, setOverRow] = useState<{
    id: string;
    position: 'above' | 'below';
  } | null>(null);
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(
    () => new Set()
  );
  const selectionAnchorIdRef = useRef<string | null>(null);
  const shiftSelectRef = useRef(false);
  const autofill = useDatabaseAutofill(database, edit, autoUpdating);
  const { isCollapsed, toggle: toggleGroup } = useCollapsedGroups();
  const groups = groupBy ? groupRowsByProperty(viewRows, groupBy) : null;
  const rows = groups
    ? groups.flatMap((group) => (isCollapsed(group) ? [] : group.rows))
    : viewRows;
  const canReorderRows =
    edit !== null &&
    view.config.sorts.length === 0 &&
    !hasActiveQuery &&
    groups === null;
  const visibleRowIdSet = new Set(rows.map((row) => row.id));
  const activeSelectedIds = [...selectedRowIds].filter((id) =>
    visibleRowIdSet.has(id)
  );
  if (activeSelectedIds.length !== selectedRowIds.size) {
    setSelectedRowIds(new Set(activeSelectedIds));
  }
  const activeSelectedSet = new Set(activeSelectedIds);
  const hasRowSelection = activeSelectedIds.length > 0;
  const allRowsSelected =
    rows.length > 0 && activeSelectedIds.length === rows.length;
  const someRowsSelected =
    activeSelectedIds.length > 0 && activeSelectedIds.length < rows.length;

  const clearRowSelection = () => {
    setSelectedRowIds(new Set());
    selectionAnchorIdRef.current = null;
  };

  const toggleRowSelection = (rowId: string, checked: boolean) => {
    const anchorId = selectionAnchorIdRef.current;
    const useRange = shiftSelectRef.current && anchorId !== null;
    shiftSelectRef.current = false;

    if (useRange && anchorId) {
      const anchorIndex = rows.findIndex((row) => row.id === anchorId);
      const targetIndex = rows.findIndex((row) => row.id === rowId);

      if (anchorIndex !== -1 && targetIndex !== -1) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);

        setSelectedRowIds((current) => {
          const next = new Set(
            [...current].filter((id) => visibleRowIdSet.has(id))
          );

          for (let i = start; i <= end; i += 1) {
            if (checked) next.add(rows[i].id);
            else next.delete(rows[i].id);
          }

          return next;
        });

        return;
      }
    }

    selectionAnchorIdRef.current = rowId;
    setSelectedRowIds((current) => {
      const next = new Set(
        [...current].filter((id) => visibleRowIdSet.has(id))
      );

      if (checked) next.add(rowId);
      else next.delete(rowId);

      return next;
    });
  };
  const tableRef = useRef<HTMLTableElement>(null);
  const focusCursor = useRef(false);
  const lastGridFocus = useRef(false);
  const lastScrolledEditRef = useRef<string | null>(null);
  const visProperties = visibleProperties(database.properties, view);
  const [title] = visProperties;

  const table = {
    properties: visProperties,
    rows,
  };
  const shape: GridShape = {
    columns: visProperties.map((property) => ({
      id: property.id,
      toggles: property.type === 'checkbox',
    })),
    editable: edit !== null,
    limit: rows.length,
    rowIds: rows.map((row) => row.id),
  };
  const signature = [
    ...shape.columns.map((column) => column.id),
    '',
    ...shape.rowIds,
  ].join('\n');
  const [grid, setGrid] = useState(() => ({
    cell: startCell(shape, memory.read()),
    range: null as GridRange | null,
    shape,
    signature,
    repaired: false,
  }));

  const pendingAdded =
    pendingNewRowId != null &&
    pendingNewRowId !== handledNewRowId &&
    shape.rowIds.includes(pendingNewRowId);

  if (pendingAdded) {
    const cell = { columnId: title.id, rowId: pendingNewRowId };

    setHandledNewRowId(pendingNewRowId);
    setGrid({
      cell,
      range: null,
      repaired: false,
      shape,
      signature,
    });
    setEditing({ anchor: null, cell, text: null });
  } else if (grid.signature !== signature) {
    const added = newRowId !== null && shape.rowIds.includes(newRowId);
    const repaired = repairCell(
      grid.shape,
      shape,
      added ? { columnId: title.id, rowId: newRowId } : grid.cell
    );
    const cell = repaired.cell ?? startCell(shape, null);

    setGrid({
      cell,
      range: added ? null : repairRange(grid.shape, shape, grid.range),
      shape,
      signature,
      repaired:
        !added &&
        (cell.rowId !== grid.cell.rowId ||
          cell.columnId !== grid.cell.columnId),
    });
    if (added) {
      setNewRowId(null);
      setEditing({ anchor: null, cell, text: null });
    } else if (
      editing &&
      !(
        shape.rowIds.includes(editing.cell.rowId ?? '') &&
        shape.columns.some((column) => column.id === editing.cell.columnId)
      )
    ) {
      setEditing(null);
    }
  }

  if (!edit && editing) setEditing(null);

  const cursor = grid.cell;

  type DatabaseGridRow =
    | { key: GridTrackInput['key']; kind: 'header' }
    | { group: DatabaseRowGroup; key: GridTrackInput['key']; kind: 'group' }
    | {
        dataRowIndex: number;
        key: GridTrackInput['key'];
        kind: 'row';
        row: DatabaseRow;
      };

  const gridRows: DatabaseGridRow[] = [{ key: HEADER_ROW_KEY, kind: 'header' }];
  const rowTrackIndexById = new Map<string, number>();

  if (groups) {
    let dataRowIndex = 0;

    for (const group of groups) {
      gridRows.push({
        group,
        key: toTrackKey(`group:${group.key ?? '\u0000none'}`),
        kind: 'group',
      });
      if (!isCollapsed(group)) {
        for (const row of group.rows) {
          rowTrackIndexById.set(row.id, gridRows.length);
          gridRows.push({
            dataRowIndex,
            key: toTrackKey(`row:${row.id}`),
            kind: 'row',
            row,
          });
          dataRowIndex += 1;
        }
      }
    }
  } else {
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];

      rowTrackIndexById.set(row.id, gridRows.length);
      gridRows.push({
        dataRowIndex: index,
        key: toTrackKey(`row:${row.id}`),
        kind: 'row',
        row,
      });
    }
  }

  const colIndexById = new Map<string, number>();
  const gridColTracks: GridTrackInput[] = visProperties.map(
    (property, index) => {
      colIndexById.set(property.id, index);

      return {
        key: toTrackKey(property.id),
        measured: true,
        size: dragWidths[property.id] ?? columnWidth(property.id, view),
      };
    }
  );
  const gridRowTracks: GridTrackInput[] = gridRows.map((entry) => ({
    key: entry.key,
  }));

  const toGridCoord = (cell: GridCell | null): GridCellCoord | null => {
    if (!cell) return null;

    const col = colIndexById.get(cell.columnId);

    if (col === undefined) return null;
    if (cell.rowId === null) return { col, row: 0 };

    const row = rowTrackIndexById.get(cell.rowId);

    return row === undefined ? null : { col, row };
  };

  const activeCell = toGridCoord(cursor);
  const editingCoord = toGridCoord(editing?.cell ?? null);
  const retainedCells: GridCellCoord[] = [
    editingCoord,
    menu ? { col: colIndexById.get(menu) ?? -1, row: 0 } : null,
    rowMenuId ? { col: 0, row: rowTrackIndexById.get(rowMenuId) ?? -1 } : null,
    overRow ? { col: 0, row: rowTrackIndexById.get(overRow.id) ?? -1 } : null,
    dragColId ? { col: colIndexById.get(dragColId) ?? -1, row: 0 } : null,
    overColId ? { col: colIndexById.get(overColId) ?? -1, row: 0 } : null,
  ].filter(
    (coord): coord is GridCellCoord =>
      coord !== null && coord.row >= 0 && coord.col >= 0
  );

  const gridWindow = useGridWindow({
    activeCell,
    colOverscan: COL_OVERSCAN,
    cols: gridColTracks,
    defaultColWidth: DEFAULT_COL_WIDTH,
    defaultRowHeight: DEFAULT_ROW_HEIGHT,
    pinnedCols: 1,
    pinnedRows: 1,
    retainedCells,
    rowOverscan: ROW_OVERSCAN,
    rows: gridRowTracks,
    scrollElement,
    tableRef,
  });

  const {
    map: gridMap,
    measureRow,
    scrollToCell,
    window: { colSegments, mountedRows, rowSegments },
  } = gridWindow;
  const renderedColCount = (edit ? 1 : 0) + colSegments.length + 1;

  useLayoutEffect(() => {
    const tableEl = tableRef.current;

    if (!tableEl) return;

    for (const rowEl of tableEl.querySelectorAll<HTMLTableRowElement>(
      'tr[data-grid-row-index]'
    )) {
      const index = Number(rowEl.dataset.gridRowIndex);
      const key = gridMap.rowKeyAt(index);

      if (!key) continue;

      const { height } = rowEl.getBoundingClientRect();

      if (height > 0) measureRow(index, key, height);
    }
  }, [gridMap, measureRow, mountedRows, rows]);

  const activeRow = activeCell?.row ?? null;
  const activeCol = activeCell?.col ?? null;

  useLayoutEffect(() => {
    memory.write(cursor);
    const repairFocus =
      grid.repaired &&
      lastGridFocus.current &&
      (document.activeElement === null ||
        document.activeElement === document.body);
    if (!focusCursor.current && !repairFocus) return;
    if (
      (activeRow !== null && activeRow >= gridMap.rowCount) ||
      (activeCol !== null && activeCol >= gridMap.colCount)
    ) {
      return;
    }

    focusCursor.current = false;
    const scrolled =
      activeRow !== null && activeCol !== null
        ? scrollToCell(activeRow, activeCol, 'auto')
        : false;

    focusCell(tableRef.current, cursor, scrolled);
  }, [
    activeCol,
    activeRow,
    cursor,
    grid.repaired,
    gridMap.colCount,
    gridMap.rowCount,
    memory,
    scrollToCell,
  ]);

  const editingRow = editingCoord?.row ?? null;
  const editingCol = editingCoord?.col ?? null;

  useLayoutEffect(() => {
    const editKey =
      editingRow === null || editingCol === null
        ? null
        : `${editingRow}:${editingCol}`;

    if (editKey === lastScrolledEditRef.current) return;
    if (editingRow === null || editingCol === null) {
      lastScrolledEditRef.current = null;

      return;
    }
    if (editingRow >= gridMap.rowCount || editingCol >= gridMap.colCount) {
      return;
    }

    lastScrolledEditRef.current = editKey;
    scrollToCell(editingRow, editingCol, 'auto');
  }, [
    editingCol,
    editingRow,
    gridMap.colCount,
    gridMap.rowCount,
    scrollToCell,
  ]);

  const select = (cell: GridCell, focus: boolean) => {
    focusCursor.current = focus;
    setGrid((current) => ({ ...current, cell, range: null, repaired: false }));
  };

  const selectRange = (range: GridRange, cell: GridCell, focus: boolean) => {
    focusCursor.current = focus;
    setGrid((current) => ({ ...current, cell, range, repaired: false }));
  };

  const bounds = rangeBounds(shape, grid.range);

  const startEdit = (cell: GridCell, text: string | null) => {
    const property = visProperties.find(
      (candidate) => candidate.id === cell.columnId
    );

    if (
      property &&
      property.type !== 'title' &&
      isReadOnlyPropertyType(property.type)
    ) {
      select(cell, true);

      return;
    }

    setEditing({ anchor: findCellElement(tableRef.current, cell), cell, text });
    select(cell, false);
  };

  const endEdit = (cell: GridCell, end: EditEnd) => {
    setEditing(null);
    if (end === 'blur') return;

    const command =
      end === 'stay'
        ? null
        : gridCommand(shape, cell, {
            ...END_KEYS[end],
            altKey: false,
            ctrlKey: false,
            metaKey: false,
          });

    if (command?.type === 'move') {
      select(command.cell, true);
    } else {
      select(cell, true);
    }
  };

  const locate = (target: EventTarget) => {
    const element = (target as HTMLElement).closest<HTMLElement>(
      '[data-column]'
    );
    const cell = element && readCellElement(element);
    const property = visProperties.find(
      (candidate) => candidate.id === cell?.columnId
    );

    if (!cell || !property) return null;

    return {
      cell,
      property,
      row: rows.find((candidate) => candidate.id === cell.rowId),
    };
  };

  const toggleCheckbox = (property: ValueProperty, row: DatabaseRow) => {
    if (!edit) return;

    const cellView = readCell(property, row.cells[property.id]);

    edit.write([
      {
        cells: {
          [property.id]:
            cellView.type === 'checkbox' && cellView.value ? null : true,
        },
        rowId: row.id,
      },
    ]);
  };

  const editOnPointer = (target: EventTarget) => {
    const hit = locate(target);

    if (
      !edit ||
      !hit?.row ||
      (target as Element).closest(
        'a, button, input, textarea, [role="checkbox"]'
      )
    ) {
      return;
    }

    if (hit.property.type === 'checkbox') {
      toggleCheckbox(hit.property, hit.row);

      return;
    }

    if (!canEditAsText(hit.property)) return;

    startEdit(hit.cell, null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const hit = locate(event.target);

    if (
      event.defaultPrevented ||
      isComposingKeyEvent(event) ||
      !hit ||
      isTyping(event.target)
    ) {
      return;
    }

    const { cell, property, row } = hit;

    if (
      edit &&
      row &&
      ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')
    ) {
      event.preventDefault();
      setRowMenuId(row.id);

      return;
    }

    const command = gridCommand(shape, cell, event, grid.range);

    if (!command) return;
    if (command.type === 'leave') {
      if (grid.range) setGrid((current) => ({ ...current, range: null }));
      return;
    }
    if (command.type === 'edit' && command.text === '') {
      if (property.type !== 'title') flushSync(() => startEdit(cell, ''));

      return;
    }

    event.preventDefault();

    switch (command.type) {
      case 'move': {
        select(command.cell, true);
        break;
      }
      case 'extend': {
        selectRange(command.range, command.range.focus, true);
        break;
      }
      case 'select': {
        selectRange(command.range, cell, false);
        break;
      }
      case 'edit': {
        if (property.type !== 'title' || command.text === null) {
          startEdit(cell, command.text);
        }
        break;
      }
      case 'openMenu': {
        setMenu(cell.columnId);
        break;
      }
      case 'openRow': {
        if (row?.canOpen) openPage(row.id);
        break;
      }
      case 'toggle': {
        if (row && edit && property.type !== 'title') {
          toggleCheckbox(property, row);
        }
        break;
      }
      case 'clear': {
        edit?.write(clearWrites(table, command.bounds));
        break;
      }
      case 'fill': {
        edit?.write(fillWrites(table, command.bounds));
        break;
      }
      case 'copy': {
        const { bounds: copyBounds, cut } = command;
        const data = copyBounds
          ? copyCells(table, copyBounds)
          : { 'text/plain': property.name };

        if (copyData(data) && copyBounds && cut) {
          edit?.write(clearWrites(table, copyBounds));
        }
        break;
      }
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTableElement>) => {
    const hit = locate(event.target);

    if (!hit || isTyping(event.target)) return;

    event.preventDefault();

    const clip = edit && hit.row ? readPaste(event.clipboardData) : null;

    if (!edit || !clip) return;

    const top = rows.findIndex((row) => row.id === hit.cell.rowId);
    const left = visProperties.indexOf(hit.property);
    const pasteBounds = bounds ?? { bottom: top, left, right: left, top };
    const plan = pastePlan(
      { properties: visProperties, rows },
      pasteBounds,
      clip,
      createDatabaseKey
    );
    const defaults = defaultRowValuesForFilters(database.properties, view);
    const added = plan.added.map((row) => ({
      ...row,
      cells: { ...defaults.cells, ...row.cells },
      ...(row.title === undefined && defaults.title !== undefined
        ? { title: defaults.title }
        : {}),
    }));

    if (edit.write(plan.rows, { added, options: plan.options })) {
      onPinRows(added.map((row) => row.rowId));
    }
  };

  const addRow = (
    rowEdit: DatabaseEdit,
    afterRowId?: string,
    cells?: Record<string, Cell | null>
  ) => {
    const rowId = createDatabaseKey();
    const defaults = defaultRowValuesForFilters(database.properties, view);

    if (
      rowEdit.write([], {
        added: [
          {
            cells: { ...defaults.cells, ...cells },
            rowId,
            ...(defaults.title !== undefined ? { title: defaults.title } : {}),
          },
        ],
      })
    ) {
      if (
        afterRowId &&
        canReorderRows &&
        database.rows.at(-1)?.id !== afterRowId
      ) {
        rowEdit.reorderRows(rowId, afterRowId);
      }
      onPinRows([rowId]);
      setNewRowId(rowId);
    }
  };

  const startResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    propertyId: string
  ) => {
    if (!edit || event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();

    const startX = event.clientX;
    const startWidth = dragWidths[propertyId] ?? columnWidth(propertyId, view);
    let currentWidth = startWidth;

    const onMove = (moveEvent: PointerEvent) => {
      currentWidth = clampColumnWidth(startWidth + moveEvent.clientX - startX);
      setDragWidths((current) => ({ ...current, [propertyId]: currentWidth }));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDragWidths((current) => {
        const next = { ...current };

        delete next[propertyId];

        return next;
      });
      if (currentWidth !== columnWidth(propertyId, view)) {
        onPatchConfig({ columnWidths: { [propertyId]: currentWidth } });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleColDragStart = (
    event: DragEvent<HTMLTableCellElement>,
    propertyId: string
  ) => {
    if (!edit || propertyId === title.id) return;

    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', propertyId);
    setDragColId(propertyId);
  };

  const handleColDrop = (
    event: DragEvent<HTMLTableCellElement>,
    targetId: string
  ) => {
    event.preventDefault();
    const sourceId = dragColId;

    setDragColId(null);
    setOverColId(null);

    if (!edit || !sourceId || sourceId === targetId || targetId === title.id) {
      return;
    }

    const [, ...allValues] = database.properties;
    const targetIndex = allValues.findIndex((p) => p.id === targetId);

    if (targetIndex === -1) return;

    edit.changeSchema({
      index: targetIndex,
      propertyId: sourceId,
      type: 'moveProperty',
    });
  };

  const handleRowDragStart = (
    event: DragEvent<HTMLButtonElement>,
    rowId: string
  ) => {
    if (!canReorderRows) return;

    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', rowId);
    setRowMenuId(null);
    dragRowIdRef.current = rowId;
  };

  const handleRowDragOver = (
    event: DragEvent<HTMLTableRowElement>,
    rowId: string
  ) => {
    if (
      !canReorderRows ||
      !dragRowIdRef.current ||
      dragRowIdRef.current === rowId
    ) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';

    const rect = event.currentTarget.getBoundingClientRect();
    const position =
      event.clientY < rect.top + rect.height / 2 ? 'above' : 'below';

    setOverRow((current) =>
      current?.id === rowId && current.position === position
        ? current
        : { id: rowId, position }
    );
  };

  const handleRowDrop = (
    event: DragEvent<HTMLTableRowElement>,
    targetRowId: string,
    targetIndex: number
  ) => {
    event.preventDefault();
    const sourceId = dragRowIdRef.current;
    const position = overRow?.id === targetRowId ? overRow.position : 'below';

    dragRowIdRef.current = null;
    setOverRow(null);

    if (!edit || !canReorderRows || !sourceId || sourceId === targetRowId) {
      return;
    }

    let afterRowId: string | null;

    if (position === 'above') {
      const prev = targetIndex > 0 ? rows[targetIndex - 1] : null;

      if (prev?.id === sourceId) return;

      afterRowId = prev ? prev.id : null;
    } else {
      if (rows[targetIndex + 1]?.id === sourceId) return;

      afterRowId = targetRowId;
    }

    edit.reorderRows(sourceId, afterRowId);
  };

  const duplicateRows = async (rowIds: readonly string[]) => {
    if (!edit) return;

    const created = await edit.duplicateRows(rowIds);

    if (created.length > 0) {
      onPinRows(created);
    }
  };

  const header = (property: Property, colIndex: number) => {
    const width = dragWidths[property.id] ?? columnWidth(property.id, view);
    const isValue = property.type !== 'title';
    const leftTarget = isValue
      ? moveVisiblePropertyIndex(
          database.properties,
          view.config.hiddenProperties,
          property.id,
          'left'
        )
      : null;
    const rightTarget = isValue
      ? moveVisiblePropertyIndex(
          database.properties,
          view.config.hiddenProperties,
          property.id,
          'right'
        )
      : null;

    return (
      <th
        {...pickGridCellAriaProps(gridWindow.getCellProps(0, colIndex))}
        className={cn(
          'group/col sticky top-0 border-b border-border bg-background px-2 py-1.5 text-left font-normal',
          isValue ? 'z-20' : cn('z-30 border-r', edit ? TITLE_LEFT : 'left-0'),
          overColId === property.id &&
            dragColId !== property.id &&
            'border-l-2 border-l-editor-primary',
          focusRing
        )}
        data-column={property.id}
        data-row=""
        draggable={Boolean(edit && isValue)}
        key={property.id}
        onDragEnd={() => {
          setDragColId(null);
          setOverColId(null);
        }}
        onDragOver={(event) => {
          if (!edit || !dragColId || !isValue || dragColId === property.id) {
            return;
          }

          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setOverColId(property.id);
        }}
        onDragStart={(event) => handleColDragStart(event, property.id)}
        onDrop={(event) => handleColDrop(event, property.id)}
        style={{ width }}
        tabIndex={
          cursor.rowId === null && cursor.columnId === property.id ? 0 : -1
        }
      >
        <PropertyHeader
          autofill={autofill}
          canMoveLeft={leftTarget !== null}
          canMoveRight={rightTarget !== null}
          edit={edit}
          onDelete={
            isValue
              ? () => {
                  const surviving = shape.columns.filter(
                    (candidate) => candidate.id !== property.id
                  );
                  const deletedIndex = shape.columns.findIndex(
                    (candidate) => candidate.id === property.id
                  );
                  const fallback =
                    surviving[Math.min(deletedIndex, surviving.length - 1)] ??
                    surviving[0];

                  setMenu(null);
                  if (fallback) {
                    const nextCell = { columnId: fallback.id, rowId: null };

                    select(nextCell, true);
                    requestAnimationFrame(() =>
                      focusCell(tableRef.current, nextCell)
                    );
                  }
                }
              : undefined
          }
          onFilter={
            onFilterProperty ? () => onFilterProperty(property) : undefined
          }
          onHide={
            isValue
              ? () =>
                  onPatchConfig({
                    hiddenProperties: [
                      ...view.config.hiddenProperties,
                      property.id,
                    ],
                  })
              : undefined
          }
          onMove={
            isValue && edit
              ? (direction) => {
                  const index = direction === 'left' ? leftTarget : rightTarget;

                  if (index !== null) {
                    edit.changeSchema({
                      index,
                      propertyId: property.id,
                      type: 'moveProperty',
                    });
                  }
                }
              : undefined
          }
          onOpenChange={(open) => setMenu(open ? property.id : null)}
          onReturnFocus={() =>
            focusCell(tableRef.current, { columnId: property.id, rowId: null })
          }
          onRunAutofill={
            edit && property.type !== 'title' && canAutofill(property)
              ? (scope) => autofill.run(property, viewRows, scope)
              : undefined
          }
          onSort={
            onSortProperty
              ? (direction) => onSortProperty(property.id, direction)
              : undefined
          }
          open={menu === property.id}
          property={property}
        />
        {edit && (
          <div
            aria-label={`Resize ${property.name} column`}
            aria-orientation="vertical"
            aria-valuemax={640}
            aria-valuemin={80}
            aria-valuenow={width}
            className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-editor-primary/40"
            onDoubleClick={(event) => {
              event.stopPropagation();
              onPatchConfig({ columnWidths: { [property.id]: null } });
            }}
            onPointerDown={(event) => startResize(event, property.id)}
            role="separator"
            tabIndex={0}
          />
        )}
      </th>
    );
  };

  const renderRow = (
    row: DatabaseRow,
    dataRowIndex: number,
    gridRowIndex: number
  ) => {
    const covered =
      bounds !== null &&
      dataRowIndex >= bounds.top &&
      dataRowIndex <= bounds.bottom;

    return (
      <TableRow
        autofill={autofill}
        canReorder={canReorderRows}
        colSegments={colSegments}
        cursorColumnId={cursor.rowId === row.id ? cursor.columnId : null}
        dropPosition={overRow?.id === row.id ? overRow.position : null}
        edit={edit}
        editing={editing?.cell.rowId === row.id ? editing : null}
        getCellAriaProps={(colIndex) =>
          pickGridCellAriaProps(gridWindow.getCellProps(gridRowIndex, colIndex))
        }
        getColSpacerProps={gridWindow.getColSpacerProps}
        gridRowIndex={gridRowIndex}
        hasRowSelection={hasRowSelection}
        isRowSelected={activeSelectedSet.has(row.id)}
        key={row.id}
        onArchive={() => {
          void edit?.archiveRows([row.id]);
        }}
        onDragEnd={() => {
          dragRowIdRef.current = null;
          setOverRow(null);
        }}
        onDragOver={(event) => handleRowDragOver(event, row.id)}
        onDragStart={(event) => handleRowDragStart(event, row.id)}
        onDrop={(event) => handleRowDrop(event, row.id, dataRowIndex)}
        onDuplicate={() => {
          void duplicateRows([row.id]);
        }}
        onEdit={startEdit}
        onEnd={endEdit}
        onInsertBelow={() => {
          if (edit) addRow(edit, row.id);
        }}
        onRowMenuOpenChange={(open) => setRowMenuId(open ? row.id : null)}
        onRowMenuReturnFocus={() => focusCell(tableRef.current, cursor)}
        onSelectCheckboxClick={(shiftKey) => {
          shiftSelectRef.current = shiftKey;
        }}
        onToggleRowSelect={(checked) => toggleRowSelection(row.id, checked)}
        openPage={openPage}
        people={database.people}
        properties={visProperties}
        row={row}
        rowMenuOpen={rowMenuId === row.id}
        rowProps={gridWindow.getRowProps(gridRowIndex)}
        selectedFrom={covered ? bounds.left : null}
        selectedTo={covered ? bounds.right : null}
      />
    );
  };

  return (
    <div
      className="relative"
      onKeyDownCapture={(event) => {
        if (
          event.key === 'Escape' &&
          hasRowSelection &&
          !editing &&
          !menu &&
          !rowMenuId &&
          !isTyping(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          clearRowSelection();
        }
      }}
    >
      {edit && hasRowSelection && (
        <div
          aria-label="Row selection actions"
          className="sticky top-0 z-30 mb-1.5 flex flex-wrap items-center gap-2 rounded-md border border-border bg-background/95 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur-xs"
          data-bulk-bar=""
          role="toolbar"
        >
          <span className="font-medium text-foreground">
            {activeSelectedIds.length} selected
          </span>
          <button
            className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
            disabled={activeSelectedIds.length > MAX_BULK_DUPLICATE}
            onClick={() => {
              void duplicateRows(activeSelectedIds).then(() => {
                clearRowSelection();
              });
            }}
            title={
              activeSelectedIds.length > MAX_BULK_DUPLICATE
                ? `Select up to ${MAX_BULK_DUPLICATE} rows to duplicate`
                : 'Duplicate selected rows'
            }
            type="button"
          >
            <CopyIcon className="size-3.5" />
            Duplicate
          </button>
          <button
            className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-destructive hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
            disabled={activeSelectedIds.length > MAX_BULK_ARCHIVE}
            onClick={() => {
              void edit.archiveRows(activeSelectedIds).then((ok) => {
                if (ok) clearRowSelection();
              });
            }}
            title={
              activeSelectedIds.length > MAX_BULK_ARCHIVE
                ? `Select up to ${MAX_BULK_ARCHIVE} rows to move to Trash`
                : 'Move selected rows to Trash'
            }
            type="button"
          >
            <Trash2Icon className="size-3.5" />
            Move to Trash
          </button>
          <button
            className="ml-auto rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={clearRowSelection}
            type="button"
          >
            Clear
          </button>
        </div>
      )}
      <div
        className={cn(
          'relative z-50 max-h-[min(70vh,40rem)] overflow-auto pb-3 max-sm:mr-[calc(50%-50vw)]',
          edit && '-ml-6 sm:-ml-15'
        )}
        data-database-table-scroll=""
        ref={setScrollElement}
      >
        <table
          {...gridWindow.getGridProps()}
          aria-readonly={edit ? undefined : true}
          className="min-w-full table-fixed border-separate border-spacing-0 text-sm"
          style={{
            width:
              (edit ? 60 : 0) +
              visProperties.reduce(
                (sum, property) =>
                  sum +
                  (dragWidths[property.id] ?? columnWidth(property.id, view)),
                0
              ) +
              (edit ? 36 : 0),
          }}
          onBlur={(event) => {
            lastGridFocus.current =
              event.relatedTarget === null &&
              (event.target as HTMLElement).closest('[data-column]') !== null;
          }}
          onClick={(event) => {
            if (!event.shiftKey) editOnPointer(event.target);
          }}
          onFocus={(event) => {
            const element = (event.target as HTMLElement).closest<HTMLElement>(
              '[data-column]'
            );

            lastGridFocus.current = element !== null;
            if (!element) return;

            const cell = readCellElement(element);

            setGrid((current) =>
              current.cell.rowId === cell.rowId &&
              current.cell.columnId === cell.columnId
                ? current
                : { ...current, cell, range: null, repaired: false }
            );
          }}
          onKeyDown={onKeyDown}
          onMouseDown={(event) => {
            const element = (event.target as HTMLElement).closest<HTMLElement>(
              '[data-column]'
            );

            if (!element) return;
            if (!event.shiftKey) {
              if (grid.range) {
                setGrid((current) => ({ ...current, range: null }));
              }
              return;
            }

            const cell = readCellElement(element);

            if (cell.rowId === null || cursor.rowId === null) return;

            event.preventDefault();
            selectRange(
              {
                anchor: grid.range?.anchor ?? cursor,
                focus: cell,
                rows: false,
              },
              cell,
              true
            );
          }}
          onPaste={onPaste}
          ref={tableRef}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- ARIA in HTML allows any role on table
          role="grid"
        >
          <colgroup>
            {edit && <col className={GUTTER_WIDTH} />}
            {colSegments.map((colSeg) => {
              if (colSeg.kind === 'missing') {
                return (
                  <col
                    key={`col-spacer:${colSeg.start}-${colSeg.end}`}
                    style={{ width: colSeg.size }}
                  />
                );
              }

              const property = visProperties[colSeg.index];

              if (!property) return null;

              return (
                <col
                  key={property.id}
                  style={{
                    width:
                      dragWidths[property.id] ?? columnWidth(property.id, view),
                  }}
                />
              );
            })}
            <col />
          </colgroup>
          <thead className="text-muted-foreground">
            <tr
              {...gridWindow.getRowProps(0)}
              className="group/header"
              data-grid-row-index={0}
            >
              {edit && (
                <th
                  className={cn(
                    'sticky top-0 left-0 z-30 bg-background pr-0.5 text-left font-normal sm:pr-1',
                    GUTTER_WIDTH
                  )}
                >
                  <div className="flex items-center justify-end">
                    <Checkbox
                      aria-label="Select all visible rows"
                      checked={
                        allRowsSelected
                          ? true
                          : someRowsSelected
                            ? 'indeterminate'
                            : false
                      }
                      className={cn(
                        'max-sm:hidden',
                        hasRowSelection
                          ? 'opacity-100'
                          : 'invisible opacity-0 group-hover/header:visible group-hover/header:opacity-100 hover:visible hover:opacity-100 focus-visible:visible focus-visible:opacity-100'
                      )}
                      data-select-all=""
                      disabled={rows.length === 0}
                      onCheckedChange={() => {
                        if (allRowsSelected) {
                          clearRowSelection();
                        } else {
                          setSelectedRowIds(new Set(rows.map((row) => row.id)));
                          selectionAnchorIdRef.current = rows[0]?.id ?? null;
                        }
                      }}
                      tabIndex={-1}
                    />
                  </div>
                </th>
              )}
              {colSegments.map((colSeg) => {
                if (colSeg.kind === 'missing') {
                  return (
                    <th
                      className="sticky top-0 z-20 border-0 bg-background p-0"
                      key={`col-spacer:${colSeg.start}-${colSeg.end}`}
                      {...gridWindow.getColSpacerProps(colSeg)}
                    />
                  );
                }

                const property = visProperties[colSeg.index];

                return property ? header(property, colSeg.index) : null;
              })}
              <th className="sticky top-0 z-20 min-w-10 border-b border-border bg-background px-1 text-left font-normal">
                {edit && (
                  <AddPropertyMenu edit={edit}>
                    <button
                      aria-label="Add a property"
                      className="rounded p-1 text-muted-foreground hover:bg-accent"
                      data-database-add=""
                      type="button"
                    >
                      <PlusIcon className="size-4" />
                    </button>
                  </AddPropertyMenu>
                )}
              </th>
            </tr>
          </thead>
          <tbody>
            {viewRows.length === 0 ? (
              <tr>
                {edit && (
                  <td
                    aria-label="Empty row gutter"
                    className={cn(
                      'sticky left-0 z-10 bg-background',
                      GUTTER_WIDTH
                    )}
                  />
                )}
                <td
                  className={cn(
                    cellClassName,
                    'border-r-0 text-muted-foreground',
                    !hasActiveQuery && edit && 'cursor-pointer hover:bg-muted'
                  )}
                  colSpan={colSegments.length + 1}
                  onClick={
                    !hasActiveQuery && edit ? () => addRow(edit) : undefined
                  }
                >
                  {hasActiveQuery ? (
                    <div className="flex items-center gap-2">
                      <span>No matching rows.</span>
                      <button
                        className="rounded border border-border bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent"
                        onClick={onClearQuery}
                        type="button"
                      >
                        Clear search and filters
                      </button>
                    </div>
                  ) : (
                    'No pages yet.'
                  )}
                </td>
              </tr>
            ) : (
              rowSegments.map((rowSeg) => {
                if (rowSeg.kind === 'missing') {
                  const spacerProps = gridWindow.getRowSpacerProps(rowSeg);

                  return (
                    <tr
                      key={`row-spacer:${rowSeg.start}-${rowSeg.end}`}
                      {...spacerProps}
                    >
                      <td
                        aria-hidden="true"
                        className="border-0 p-0"
                        colSpan={renderedColCount}
                        style={{ height: spacerProps.style.height }}
                      />
                    </tr>
                  );
                }

                if (rowSeg.index === 0) return null;

                const entry = gridRows[rowSeg.index];

                if (!entry || entry.kind === 'header') return null;

                if (entry.kind === 'group') {
                  const { group } = entry;

                  return (
                    <tr
                      {...gridWindow.getRowProps(rowSeg.index)}
                      data-database-group={group.key ?? ''}
                      data-grid-row-index={rowSeg.index}
                      key={entry.key}
                    >
                      <td
                        className="border-b border-border p-0"
                        colSpan={renderedColCount}
                      >
                        <div className="sticky left-0 inline-flex max-w-full px-1 pt-2">
                          <GroupHeader
                            collapsed={isCollapsed(group)}
                            group={group}
                            onAdd={
                              edit && groupBy
                                ? () =>
                                    addRow(edit, undefined, {
                                      [groupBy.id]: group.valueForNewRow,
                                    })
                                : undefined
                            }
                            onToggle={() => toggleGroup(group)}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                }

                return renderRow(entry.row, entry.dataRowIndex, rowSeg.index);
              })
            )}
          </tbody>
          {viewRows.length > 0 && (
            <tfoot>
              <tr data-database-calculations="">
                {edit && (
                  <td
                    aria-label="Calculation gutter"
                    className={cn(
                      'sticky left-0 z-10 bg-background',
                      GUTTER_WIDTH
                    )}
                  />
                )}
                {colSegments.map((colSeg) => {
                  if (colSeg.kind === 'missing') {
                    return (
                      <td
                        className="border-0 p-0"
                        key={`col-spacer:${colSeg.start}-${colSeg.end}`}
                        {...gridWindow.getColSpacerProps(colSeg)}
                      />
                    );
                  }

                  const property = visProperties[colSeg.index];

                  if (!property) return null;

                  return (
                    <td
                      className={cn(
                        'px-1 py-0.5 align-top',
                        colSeg.index === 0
                          ? cn(
                              'sticky z-10 bg-background',
                              edit ? TITLE_LEFT : 'left-0'
                            )
                          : 'relative'
                      )}
                      key={property.id}
                    >
                      <CalculationCell
                        onPatchConfig={onPatchConfig}
                        property={property}
                        rows={viewRows}
                        view={view}
                      />
                    </td>
                  );
                })}
                <td aria-label="Calculation trailing spacer" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {edit && (
        <button
          className="flex w-full items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted"
          onClick={() => addRow(edit)}
          type="button"
        >
          <PlusIcon className="size-4" />
          New
        </button>
      )}
    </div>
  );
}

'use client';

import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  EyeOffIcon,
  GripVerticalIcon,
  ListFilterIcon,
  PlusIcon,
  TextIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  CALCULATION_OPERATORS_BY_TYPE,
  type CalculationOperator,
  calculateColumn,
  columnCalculation,
  type DatabaseEdit,
  type DatabasePerson,
  type DatabaseRow,
  type DatabaseSnapshot,
  type DatabaseView,
  type GridCell,
  isReadOnlyPropertyType,
  isSelectProperty,
  MAX_NAME_LENGTH,
  readCell,
  VALUE_TYPES,
  type ValueProperty,
  type ViewConfigPatch,
} from 'platejs/database';
import type {
  GridCellDOMProps,
  GridMissingRange,
  GridRowDOMProps,
  GridSpacerDOMProps,
  GridTrackSegment,
} from 'platejs/virtualized';
import { type DragEvent, type ReactNode, useRef, useState } from 'react';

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
  AutofillButton,
  AutofillRuleEditor,
  canAutofill,
  type DatabaseAutofill,
} from './database-autofill';
import {
  CellCheckbox,
  CellEditor,
  CellText,
  CommitInput,
  canWrapInEditor,
  type EditEnd,
  formatDay,
  formatTimestamp,
  moveMenuFocusByArrow,
  PROPERTY_TYPES,
} from './database-cell';
import { ListValueCell, SelectCell } from './database-pickers';
import { ROW_MENU_ITEM_CLASS, RowActionsMenuContent } from './database-views';

export const GUTTER_WIDTH = 'max-sm:hidden sm:w-[var(--db-gutter,3.75rem)]';
export const TITLE_LEFT = 'sm:left-[var(--db-gutter,3.75rem)]';
export const STICKY_SCROLLED_EDGE =
  'sm:border-r-foreground/20 sm:after:pointer-events-none sm:after:absolute sm:after:inset-y-0 sm:after:left-full sm:after:w-4 sm:after:bg-linear-to-r sm:after:from-foreground/[0.11] sm:after:via-foreground/[0.04] sm:after:to-transparent dark:sm:after:from-black/40 dark:sm:after:via-black/15';

export const cellClassName =
  'border-border border-b border-r px-2 py-1.5 align-middle break-words scroll-mt-13 md:align-top md:scroll-mt-10 pointer-coarse:align-middle pointer-coarse:scroll-mt-13';
/** Drops touch cell padding where the control itself fills the 48px row. */
const touchCellClassName = 'py-0 md:py-1.5 pointer-coarse:py-0';
export const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset';
export const inputClassName =
  'w-full min-w-0 select-text bg-transparent outline-none placeholder:text-muted-foreground';

export type GridCellAriaProps = Pick<
  GridCellDOMProps,
  | 'aria-colindex'
  | 'aria-colspan'
  | 'aria-rowindex'
  | 'aria-rowspan'
  | 'data-editor-grid-cell'
>;

type Property = DatabaseSnapshot['properties'][number];

export function PropertyHeader({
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
          className={cn(
            'flex min-h-12 w-full items-center rounded px-1 py-0.5 after:absolute after:inset-0 hover:bg-accent md:min-h-0 pointer-coarse:min-h-12',
            property.type === 'title' && 'max-sm:pl-0'
          )}
          tabIndex={-1}
          type="button"
        >
          {label}
          <ChevronDownIcon className="ml-auto size-3.5 shrink-0 opacity-0 transition-opacity group-hover/col:opacity-60" />
        </button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align="start"
        className="max-h-[min(36rem,75vh,var(--floating-popover-available-height,75vh))] w-64 overflow-y-auto p-1"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (skipReturnFocusRef.current) {
            skipReturnFocusRef.current = false;

            return;
          }
          onReturnFocus?.();
        }}
        onKeyDownCapture={moveMenuFocusByArrow}
      >
        {edit && (
          <div className="px-1 py-1">
            <CommitInput
              aria-label="Property name"
              className="min-h-12 rounded border border-border px-2 py-1 md:min-h-0 pointer-coarse:min-h-12"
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

export type Editing = {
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
  const showOpen = Boolean(edit && row.canOpen && !editing);

  return (
    <div className="group/title relative flex min-h-12 items-center gap-2 max-sm:gap-1.5 md:min-h-6 pointer-coarse:min-h-12">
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
            'min-w-0 flex-1 truncate font-medium max-sm:my-1.5 max-sm:line-clamp-2 max-sm:leading-snug max-sm:whitespace-normal',
            showOpen &&
              'group-hover/title:pe-13 group-focus-within/title:pe-13 [@media(hover:none)]:pe-0',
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
      {showOpen && (
        <button
          className="group/open pointer-events-none absolute top-1/2 right-0 flex -translate-y-1/2 items-center text-xs text-muted-foreground opacity-0 group-hover/title:pointer-events-auto group-hover/title:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 pointer-coarse:min-h-12 pointer-coarse:min-w-12 pointer-coarse:justify-end [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:-my-1.5 [@media(hover:none)]:min-h-12 [@media(hover:none)]:min-w-12 [@media(hover:none)]:shrink-0 [@media(hover:none)]:translate-y-0 [@media(hover:none)]:justify-end [@media(hover:none)]:ps-1 [@media(hover:none)]:opacity-100"
          data-row-open=""
          onClick={(event) => {
            event.stopPropagation();
            openPage(row.id);
          }}
          tabIndex={-1}
          type="button"
        >
          <span className="rounded border border-border bg-background px-1.5 group-hover/open:bg-accent [@media(hover:none)]:py-0.5">
            Open
          </span>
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
        <CellCheckbox
          aria-label={`${property.name}, ${row.title || 'Untitled'}`}
          checked={view.type === 'checkbox' && view.value}
          disabled={!edit}
          onCheckedChange={(checked) =>
            edit?.write([
              {
                cells: { [property.id]: checked ? true : null },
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
      <div
        className="min-w-0 pe-12 md:pe-6 pointer-coarse:pe-12"
        data-autofill-value=""
      >
        {value}
      </div>
      <AutofillButton
        busy={busy}
        className={cn(
          'absolute top-0 right-0 z-10 md:top-1.5 md:right-2 pointer-coarse:top-0 pointer-coarse:right-0',
          busy
            ? 'opacity-100'
            : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
        )}
        label={`Run AI autofill for ${property.name} on ${
          row.title || 'Untitled'
        }`}
        onRun={() => autofill.run(property, [row])}
      />
    </>
  );
}

function RowActionsMenu({
  canReorder,
  compact = false,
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
  compact?: boolean;
  onArchive: () => void;
  onDragEnd: (event: DragEvent<HTMLButtonElement>) => void;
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
          'inline-flex h-4.5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground',
          compact ? 'w-3.5' : 'w-4.5',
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

export const MAX_BULK_DUPLICATE = 20;
export const MAX_BULK_ARCHIVE = 100;

export function TableRow({
  autofill,
  canReorder,
  colSegments,
  compactGutter = false,
  cursorColumnId,
  dropPosition,
  edit,
  editing,
  getCellAriaProps,
  getColSpacerProps,
  gridRowIndex,
  hasRowSelection,
  isDragging = false,
  isRowSelected,
  isScrolledLeft = false,
  minRowHeight,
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
  pinLeftCols = true,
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
  compactGutter?: boolean;
  cursorColumnId: string | null;
  dropPosition: 'above' | 'below' | null;
  edit: DatabaseEdit | null;
  editing: Editing | null;
  getCellAriaProps: (colIndex: number) => GridCellAriaProps;
  getColSpacerProps: (range: GridMissingRange) => GridSpacerDOMProps;
  gridRowIndex: number;
  hasRowSelection: boolean;
  isDragging?: boolean;
  isRowSelected: boolean;
  isScrolledLeft?: boolean;
  minRowHeight?: number;
  onArchive: () => void;
  onDragEnd: (event: DragEvent<HTMLButtonElement>) => void;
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
  pinLeftCols?: boolean;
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
  const cellProps = (property: Property, index: number) => ({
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
      (property.type === 'title' ||
        property.type === 'checkbox' ||
        property.type === 'files' ||
        property.type === 'person' ||
        isSelectProperty(property)) &&
        touchCellClassName,
      focusRing,
      dropLineClassName,
      index === 0
        ? cn(
            'relative max-sm:pl-0',
            pinLeftCols &&
              cn(
                'sm:sticky sm:z-10',
                edit ? TITLE_LEFT : 'sm:left-0',
                isScrolledLeft && STICKY_SCROLLED_EDGE
              ),
            isRowSelected
              ? 'bg-[color-mix(in_oklab,var(--editor-primary,_var(--primary))_6%,var(--background))]'
              : 'bg-background',
            'aria-selected:bg-[color-mix(in_oklab,var(--editor-primary,_var(--primary))_11%,var(--background))]'
          )
        : cn(
            'relative isolate',
            isRowSelected && 'bg-editor-primary/5',
            'aria-selected:bg-editor-primary/10'
          )
    ),
    'data-column': property.id,
    'data-row': row.id,
    tabIndex: property.id === cursorColumnId ? 0 : -1,
  });
  const at = (columnId: string) => ({ columnId, rowId: row.id });
  const editingAt = (columnId: string) =>
    editing?.cell.columnId === columnId ? editing : null;

  return (
    <tr
      {...rowProps}
      className={cn('group/row', isDragging && 'opacity-40')}
      data-dragging={isDragging ? '' : undefined}
      data-grid-row-index={gridRowIndex}
      style={minRowHeight !== undefined ? { height: minRowHeight } : undefined}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {edit && (
        <td
          className={cn(
            'relative bg-background pr-0.5 align-middle',
            !compactGutter && 'sm:pr-1',
            pinLeftCols && 'sm:sticky sm:left-0 sm:z-10',
            GUTTER_WIDTH
          )}
        >
          <div
            className={cn(
              'flex items-center justify-start sm:justify-end',
              compactGutter ? 'gap-0' : 'gap-0.5'
            )}
          >
            {!compactGutter && (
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
            )}
            <RowActionsMenu
              canReorder={canReorder}
              compact={compactGutter}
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
                'after:inset-0 max-sm:hidden',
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
              onPointerDown={(event) => {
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
            <td {...cellProps(property, colSeg.index)} key={property.id}>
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
          <td {...cellProps(property, colSeg.index)} key={property.id}>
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
      {edit && (
        <td
          aria-label="Row trailing spacer"
          className={cn(
            'border-b border-border',
            isRowSelected && 'bg-editor-primary/5',
            dropLineClassName
          )}
        />
      )}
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

export function CalculationCell({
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
          className={cn(
            'flex h-12 min-h-12 w-full min-w-0 items-center justify-start gap-1 rounded px-1 text-xs text-muted-foreground transition-colors duration-100 after:absolute after:inset-0 hover:bg-accent hover:text-foreground md:h-6 md:min-h-0 pointer-coarse:h-12 pointer-coarse:min-h-12',
            property.type === 'title' && 'max-sm:pl-0'
          )}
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
        onKeyDownCapture={moveMenuFocusByArrow}
        role="menu"
      >
        {operators.map((item) => (
          <button
            aria-checked={item === operator}
            className="flex min-h-12 w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none md:min-h-0 pointer-coarse:min-h-12"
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

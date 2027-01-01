'use client';

import { cn } from 'cn';
import {
  AlignVerticalJustifyCenterIcon,
  ArrowDown,
  ArrowDownAZIcon,
  ArrowDownToLineIcon,
  ArrowDownZAIcon,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpToLineIcon,
  CheckIcon,
  ClipboardCopyIcon,
  Columns3Icon,
  Combine,
  Grid3x3Icon,
  MinusIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SquareSplitHorizontalIcon,
  Table,
  Trash2Icon,
  Ungroup,
  XIcon,
} from 'lucide-react';
import type { Editor, NodeKey, Transaction } from 'platejs';
import { focusEditor, mountedOf, type Mounted } from 'platejs/dom';
import { useEditor, useEditorSelector } from 'platejs/react';
import {
  tableDistributeColumns,
  tableInsert,
  tableInsertColumn,
  tableInsertRow,
  tableMerge,
  tableRemove,
  tableRemoveColumn,
  tableRemoveRow,
  tableSelection,
  tableSetCellVerticalAlign,
  tableSetStyle,
  tableSortColumn,
  tableSplit,
} from 'platejs/table';
import { useTableToolbarState } from 'platejs/table/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MenuRootContext } from '@/registry/components/editor/menu-close-focus';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { getOwnerWindow } from '@/registry/components/editor/toolbar-overlay';

type ToolbarState = ReturnType<typeof useTableToolbarState>;

/** An edit of the table, for a menu item or a toolbar button. */
export const tableAction = (
  isEnabled: boolean,
  label: string,
  icon: React.ReactNode,
  run: (target: Editor | Transaction) => unknown
) => ({ icon, isEnabled, label, run });

export type TableAction = ReturnType<typeof tableAction>;

export const readTableActions = (toolbar: ToolbarState) => ({
  cell: [
    tableAction(toolbar.canMerge, 'Merge cells', <Combine />, tableMerge),
    tableAction(toolbar.canUnmerge, 'Unmerge cells', <Ungroup />, (ed) =>
      tableSplit(ed)
    ),
  ],
  column: [
    tableAction(
      toolbar.canInsertColBefore,
      'Insert column before',
      toolbar.rtl ? <ArrowRight /> : <ArrowLeft />,
      (ed) => tableInsertColumn(ed, { before: true })
    ),
    tableAction(
      toolbar.canInsertColAfter,
      'Insert column after',
      toolbar.rtl ? <ArrowLeft /> : <ArrowRight />,
      (ed) => tableInsertColumn(ed)
    ),
    tableAction(toolbar.canDeleteCol, 'Delete column', <XIcon />, (ed) =>
      tableRemoveColumn(ed)
    ),
  ],
  row: [
    tableAction(
      toolbar.canInsertRowBefore,
      'Insert row before',
      <ArrowUp />,
      (ed) => tableInsertRow(ed, { before: true })
    ),
    tableAction(
      toolbar.canInsertRowAfter,
      'Insert row after',
      <ArrowDown />,
      (ed) => tableInsertRow(ed)
    ),
    tableAction(toolbar.canDeleteRow, 'Delete row', <XIcon />, (ed) =>
      tableRemoveRow(ed)
    ),
  ],
});

export function TableActionItems({
  actions,
}: {
  actions: readonly TableAction[];
}) {
  const editor = useEditor();
  return actions.map(({ icon, isEnabled, label, run }) => (
    <DropdownMenuItem
      key={label}
      className="min-w-[180px]"
      disabled={!isEnabled}
      onSelect={() => run(editor)}
    >
      {icon}
      {label}
    </DropdownMenuItem>
  ));
}

/** The view that a toolbar inside of a table belongs to. */
export const TableViewContext = React.createContext<Mounted | null>(null);

/** Gives the focus back to the view of a toolbar, or else to the editor, which can have several views. */
export const useFocusTable = () => {
  const editor = useEditor();
  const mounted = React.useContext(TableViewContext);
  return () => {
    if (mounted) mounted.view.focus();
    else focusEditor(editor);
  };
};

/** A menu that gives the focus back to the editor when it closes. */
export function TableMenuContent(
  props: React.ComponentProps<typeof DropdownMenuContent>
) {
  const focusTable = useFocusTable();
  return (
    <DropdownMenuContent
      align="start"
      {...props}
      onFinalFocus={(event) => {
        event.preventDefault();
        focusTable();
      }}
    />
  );
}

const VERTICAL_ALIGNS = [
  { icon: <ArrowUpToLineIcon />, label: 'Align top', value: 'top' },
  {
    icon: <AlignVerticalJustifyCenterIcon />,
    label: 'Align middle',
    value: 'middle',
  },
  { icon: <ArrowDownToLineIcon />, label: 'Align bottom', value: 'bottom' },
] as const;

/** The vertical alignment that the selected cells share. */
export const useTableVerticalAlign = () => {
  const value = useEditorSelector(
    (editor) => {
      const own = tableSelection(editor)?.cells.map(
        ([cell]) => cell.verticalAlign ?? 'top'
      );
      return new Set(own).size > 1 ? null : (own?.[0] ?? 'top');
    },
    { dependsOn: ['document', 'selection'] }
  );
  return VERTICAL_ALIGNS.find((item) => item.value === value);
};

export function TableVerticalAlignItems({ disabled }: { disabled?: boolean }) {
  const editor = useEditor();
  const current = useTableVerticalAlign();
  return (
    <DropdownMenuRadioGroup value={current?.value ?? ''}>
      {VERTICAL_ALIGNS.map(({ icon, label, value }) => (
        <DropdownMenuRadioItem
          key={value}
          className="min-w-[180px]"
          disabled={disabled}
          value={value}
          onSelect={() =>
            tableSetCellVerticalAlign(editor, { verticalAlign: value })
          }
        >
          {icon}
          {label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

const BORDER_STYLES = [
  ['Grid', { borderStyle: 'grid' }],
  ['Horizontal lines', { borderStyle: 'horizontal' }],
  ['Borderless', { borderStyle: 'none' }],
] as const;

const LAYOUTS = [
  ['Default', { layout: 'default' }],
  ['Wide', { layout: 'wide' }],
  ['Full width', { layout: 'full' }],
] as const;

const DISPLAYS = [
  ['Alternating rows', { striped: true }, { striped: false }],
  ['Compact density', { density: 'compact' }, { density: 'comfortable' }],
  ['Sticky header', { stickyHeader: true }, { stickyHeader: false }],
  ['Freeze first column', { stickyColumn: true }, { stickyColumn: false }],
] as const;

/** The look of the whole table: its borders, display options and width. */
export function TableStyleItems({
  at,
  toolbar: { canStyleTable, element },
}: {
  toolbar: ToolbarState;
  at?: NodeKey;
}) {
  const editor = useEditor();
  const mounted = React.useContext(TableViewContext) ?? mountedOf(editor);
  const tableKey = at ?? tableSelection(editor)?.tableKey;
  const tableScroll = tableKey
    ? mounted?.view
        .elementOf(tableKey)
        ?.querySelector<HTMLElement>('[data-table-scroll="true"]')
    : null;
  const isOverflowingX =
    !!tableScroll &&
    tableScroll.getAttribute('data-table-scroll-x-fit') !== 'true' &&
    tableScroll.scrollWidth > tableScroll.clientWidth + 2;
  const target = at ? { at } : {};
  const isOn = (style: object, fallback?: string) =>
    Object.entries(style).every(
      ([name, value]) => (element?.[name] ?? fallback) === value
    );
  const choices = (
    label: string,
    items: typeof BORDER_STYLES | typeof LAYOUTS,
    fallback: string
  ) => (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={items.find(([, style]) => isOn(style, fallback))?.[0] ?? ''}
      >
        {items.map(([name, style]) => (
          <DropdownMenuRadioItem
            key={name}
            disabled={!canStyleTable}
            value={name}
            onSelect={() => tableSetStyle(editor, { ...target, ...style })}
          >
            {name}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
  return (
    <>
      {choices('Borders', BORDER_STYLES, 'grid')}
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Display</DropdownMenuLabel>
        {DISPLAYS.map(([name, on, off]) => {
          const checked = isOn(on);
          const stickyUnavailable = name === 'Sticky header' && isOverflowingX;
          return (
            <DropdownMenuCheckboxItem
              key={name}
              checked={checked}
              data-table-sticky-unavailable={stickyUnavailable || undefined}
              disabled={!canStyleTable || (stickyUnavailable && !checked)}
              onCheckedChange={() =>
                tableSetStyle(editor, { ...target, ...(checked ? off : on) })
              }
            >
              <span className="flex flex-col">
                <span>{name}</span>
                {stickyUnavailable && (
                  <span className="text-xs leading-tight font-normal text-muted-foreground">
                    Unavailable while table scrolls sideways
                  </span>
                )}
              </span>
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      {choices('Width', LAYOUTS, 'default')}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        disabled={!canStyleTable}
        onSelect={() =>
          tableDistributeColumns(editor, { ...target, width: null })
        }
      >
        <Columns3Icon />
        Distribute columns
      </DropdownMenuItem>
    </>
  );
}

const COPY_FORMATS = [
  ['markdown', 'Copy as Markdown'],
  ['csv', 'Copy as CSV'],
] as const;

export function TableCopyItems({
  hasCsv = true,
  toolbar: { copied, copy, tableSelected },
}: {
  toolbar: ToolbarState;
  hasCsv?: boolean;
}) {
  return COPY_FORMATS.slice(0, hasCsv ? 2 : 1).map(([format, label]) => (
    <DropdownMenuItem
      key={format}
      className="min-w-[180px]"
      disabled={!tableSelected}
      onSelect={() => copy(format)}
    >
      {copied === format ? <CheckIcon /> : <ClipboardCopyIcon />}
      {copied === format ? 'Copied!' : label}
    </DropdownMenuItem>
  ));
}

/** The menu around the buttons would take arrows and letters as its own. */
const keepMenuKey = (event: React.KeyboardEvent) => {
  if (event.key !== 'Escape') event.stopPropagation();
};

function SplitStepper({
  isFixed,
  label,
  onChange,
  value,
}: {
  isFixed: boolean;
  label: 'Columns' | 'Rows';
  onChange: (value: number) => void;
  value: number;
}) {
  const name = label.toLowerCase();
  const step = (next: number, verb: string, icon: React.ReactNode) => (
    <Button
      aria-label={`${verb} ${name}`}
      className="extend-touch-target"
      disabled={isFixed || next < 1 || next > 10}
      size="icon-xs"
      type="button"
      variant="outline"
      onClick={() => onChange(next)}
      onKeyDown={keepMenuKey}
    >
      {icon}
    </Button>
  );
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1">
        {step(value - 1, 'Decrease', <MinusIcon />)}
        <span
          aria-live="polite"
          className="w-5 text-center text-xs tabular-nums"
          data-slot={`table-split-${name}`}
        >
          {value}
        </span>
        {step(value + 1, 'Increase', <PlusIcon />)}
      </div>
    </div>
  );
}

export function TableSplitCellPicker({
  columnsLocked = false,
  onSplit,
  rowsLocked = false,
}: {
  onSplit?: () => void;
  columnsLocked?: boolean;
  rowsLocked?: boolean;
}) {
  const editor = useEditor();
  const [rowCount, setRowCount] = React.useState(columnsLocked ? 2 : 1);
  const [columnCount, setColumnCount] = React.useState(2);
  const rows = rowsLocked ? 1 : rowCount;
  const columns = columnsLocked ? 1 : columnCount;
  const split = (size: Readonly<{ columns: number; rows: number }>) => {
    tableSplit(editor, size);
    focusEditor(editor);
    onSplit?.();
  };
  const presets = [
    ['2 columns', { columns: 2, rows: 1 }, columnsLocked],
    ['2 rows', { columns: 1, rows: 2 }, rowsLocked],
    ['2 × 2', { columns: 2, rows: 2 }, rowsLocked || columnsLocked],
  ] as const;
  return (
    <>
      <DropdownMenuGroup>
        {presets.map(([label, size, isLocked]) => (
          <DropdownMenuItem
            key={label}
            disabled={isLocked}
            onSelect={() => split(size)}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <div
        aria-label="Custom split dimensions"
        className="flex flex-col gap-2 p-2 [@media(pointer:coarse)]:gap-4"
        role="group"
      >
        <SplitStepper
          isFixed={rowsLocked}
          label="Rows"
          value={rows}
          onChange={setRowCount}
        />
        <SplitStepper
          isFixed={columnsLocked}
          label="Columns"
          value={columns}
          onChange={setColumnCount}
        />
        <Button
          className="h-7 w-full text-xs"
          disabled={rows * columns < 2}
          size="sm"
          type="button"
          onClick={() => split({ columns, rows })}
          onKeyDown={keepMenuKey}
        >
          Split cell
        </Button>
      </div>
    </>
  );
}

function ToolbarSubmenu({
  children,
  disabled,
  icon,
  label,
  ...props
}: React.ComponentProps<typeof DropdownMenuSubContent> & {
  label: string;
  disabled?: boolean;
  icon?: React.ReactNode;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
        disabled={disabled}
      >
        {icon ?? <div className="size-4" />}
        <span>{label}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...props}>{children}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

const hasAny = (actions: readonly TableAction[]) =>
  actions.some(({ isEnabled }) => isEnabled);

export function TableToolbarButton() {
  const editor = useEditor();
  const toolbar = useTableToolbarState();
  const [open, setOpen] = React.useState(false);

  if (!toolbar.installed) return null;

  const { canAlignCell, canSort, canSplitCell, copied, isDisabled } = toolbar;
  const actions = readTableActions(toolbar);

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) toolbar.refreshRtl();
      }}
      modal={false}
    >
      <DropdownMenuTrigger disabled={isDisabled}>
        <ToolbarButton
          disabled={isDisabled}
          pressed={open}
          tooltip={copied ? 'Copied!' : 'Table'}
          isDropdown
        >
          {copied ? <CheckIcon /> : <Table />}
        </ToolbarButton>
      </DropdownMenuTrigger>

      <TableMenuContent className="flex w-[180px] min-w-0 flex-col">
        <DropdownMenuGroup>
          <ToolbarSubmenu
            className="m-0 p-0"
            icon={<Grid3x3Icon className="size-4" />}
            label="Table"
          >
            <TablePicker onInsert={() => setOpen(false)} />
          </ToolbarSubmenu>
          <ToolbarSubmenu
            disabled={!hasAny(actions.cell) && !canSplitCell && !canAlignCell}
            label="Cell"
          >
            <TableActionItems actions={actions.cell} />
            <ToolbarSubmenu
              className="w-[180px]"
              disabled={!canSplitCell}
              icon={<SquareSplitHorizontalIcon className="size-4" />}
              label="Split cell"
            >
              <TableSplitCellPicker
                columnsLocked={!toolbar.canSplitColumns}
                rowsLocked={!toolbar.canSplitRows}
                onSplit={() => setOpen(false)}
              />
            </ToolbarSubmenu>
            <DropdownMenuSeparator />
            <TableVerticalAlignItems disabled={!canAlignCell} />
          </ToolbarSubmenu>
          <ToolbarSubmenu disabled={!hasAny(actions.row)} label="Row">
            <TableActionItems actions={actions.row} />
          </ToolbarSubmenu>
          <ToolbarSubmenu
            disabled={!hasAny(actions.column) && !canSort}
            label="Column"
          >
            <TableActionItems actions={actions.column} />
            <DropdownMenuSeparator />
            <TableActionItems
              actions={[
                tableAction(canSort, 'Sort A → Z', <ArrowDownAZIcon />, (ed) =>
                  tableSortColumn(ed, { direction: 'asc' })
                ),
                tableAction(canSort, 'Sort Z → A', <ArrowDownZAIcon />, (ed) =>
                  tableSortColumn(ed, { direction: 'desc' })
                ),
              ]}
            />
          </ToolbarSubmenu>
          <ToolbarSubmenu
            className="min-w-[200px]"
            disabled={!toolbar.canStyleTable}
            icon={<SlidersHorizontalIcon className="size-4" />}
            label="Style"
          >
            <TableStyleItems toolbar={toolbar} />
          </ToolbarSubmenu>
          <TableCopyItems toolbar={toolbar} />
          <DropdownMenuItem
            disabled={!toolbar.canDeleteTable}
            onSelect={() => tableRemove(editor)}
          >
            <Trash2Icon />
            Delete table
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </TableMenuContent>
    </DropdownMenu>
  );
}

const PICKER_SIZE = 8;
const PICKER_INDEXES = Array.from({ length: PICKER_SIZE }, (_, index) => index);

function TablePicker({ onInsert }: { onInsert: () => void }) {
  const editor = useEditor();
  const keepEditorFocus = React.useContext(MenuRootContext)?.keepEditorFocus;
  const [active, setActive] = React.useState(0);
  const gridRef = React.useRef<HTMLDivElement>(null);
  const activeCol = active % PICKER_SIZE;
  const activeRow = (active - activeCol) / PICKER_SIZE;

  const insertTable = (row: number, col: number) => {
    tableInsert(
      editor,
      { cols: col + 1, header: true, rows: row + 1 },
      { select: true }
    );
    onInsert();
  };

  const onKeyDown = (
    event: React.KeyboardEvent<HTMLElement>,
    row: number,
    col: number
  ) => {
    const { currentTarget, key } = event;
    if (key === 'Enter' || key === ' ') {
      // A menu can take these keys for its own items, so no click may follow.
      event.preventDefault();
      event.stopPropagation();
      insertTable(row, col);
      return;
    }
    const isRtl =
      getOwnerWindow(currentTarget)?.getComputedStyle(currentTarget)
        .direction === 'rtl';
    const isSideways = key === 'ArrowLeft' || key === 'ArrowRight';
    if (!isSideways && key !== 'ArrowUp' && key !== 'ArrowDown') return;
    const isForward = isSideways
      ? (key === 'ArrowRight') !== isRtl
      : key === 'ArrowDown';
    const to = (isSideways ? col : row) + (isForward ? 1 : -1);

    event.preventDefault();
    event.stopPropagation();
    if (to < 0 || to >= PICKER_SIZE) return;
    const next = isSideways ? row * PICKER_SIZE + to : to * PICKER_SIZE + col;
    gridRef.current?.querySelectorAll('button')[next].focus();
  };

  return (
    <div className="m-0 flex! flex-col p-0">
      <div
        ref={gridRef}
        aria-colcount={PICKER_SIZE}
        aria-label="Table size"
        aria-rowcount={PICKER_SIZE}
        className="grid size-[130px] grid-cols-8 gap-0.5 p-1"
        role="grid"
      >
        {PICKER_INDEXES.map((row) => (
          <div key={row} className="contents" role="row">
            {PICKER_INDEXES.map((col) => {
              const index = row * PICKER_SIZE + col;
              const isSelected = row <= activeRow && col <= activeCol;

              return (
                <button
                  key={col}
                  aria-colindex={col + 1}
                  aria-label={`Insert ${row + 1} by ${col + 1} table`}
                  aria-rowindex={row + 1}
                  aria-selected={isSelected}
                  autoFocus={index === active && !keepEditorFocus}
                  className={cn(
                    'col-span-1 size-3 border border-solid bg-secondary',
                    isSelected && 'border-current'
                  )}
                  onClick={() => insertTable(row, col)}
                  onFocus={() => setActive(index)}
                  onKeyDown={(event) => onKeyDown(event, row, col)}
                  onPointerMove={() => setActive(index)}
                  role="gridcell"
                  tabIndex={index === active ? 0 : -1}
                  type="button"
                />
              );
            })}
          </div>
        ))}
      </div>

      <div
        aria-atomic="true"
        aria-live="polite"
        className="text-center text-xs text-current"
      >
        {activeRow + 1} x {activeCol + 1}
      </div>
    </div>
  );
}

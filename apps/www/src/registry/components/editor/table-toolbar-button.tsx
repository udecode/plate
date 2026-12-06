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
  SlidersHorizontalIcon,
  SquareSplitHorizontalIcon,
  Table,
  Trash2Icon,
  Ungroup,
  XIcon,
} from 'lucide-react';
import { AuthoredPlugin } from 'platejs/authored';
import { useEditor, useEditorReadOnly, useEditorSelector } from 'platejs/react';
import { TablePlugin } from 'platejs/table/react';
import * as React from 'react';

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
import {
  readTableLockState,
  tableLockStateEqual,
  TableSplitCellPicker,
} from '@/registry/components/editor/table';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { getOwnerWindow } from '@/registry/components/editor/toolbar-overlay';

export function TableToolbarButton() {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const authoredPreview = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
  const { installed } = editor.plugin(TablePlugin);
  const tableSelected = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed && table.read.selection() !== null;
    },
    { dependsOn: ['document', 'selection'] }
  );
  const tableGridLocked = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);
      const authored = current.plugin(AuthoredPlugin);

      if (!table.installed || !authored.installed) return false;
      const selectedTable = table.read.selection()?.table[0];

      return Boolean(selectedTable && authored.read.gridLocked(selectedTable));
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );
  const canMergeSelection = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed && table.read.canMerge();
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );
  const canUnmergeSelection = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed && table.read.canSplit();
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );
  const canSubdivideSelection = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed && table.read.canSplit({ columns: 2 });
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );

  const selectedTable = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed
        ? (table.read.selection()?.table[0] ?? null)
        : null;
    },
    { dependsOn: ['document', 'selection'] }
  );
  const canSortSelection = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed && table.read.canSortColumn();
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );
  const lockState = useEditorSelector(
    (current) => readTableLockState(current),
    {
      dependsOn: ['document', 'selection'],
      equalityFn: tableLockStateEqual,
    }
  );

  const [open, setOpen] = React.useState(false);
  const [tableRtl, setTableRtl] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const copiedTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const isDisabled = readOnly || authoredPreview;
  const canMutateTable = tableSelected && !tableGridLocked && !isDisabled;
  const canStyleTable = canMutateTable && !lockState.tableLocked;
  const canAlignCell = canMutateTable && !lockState.cellFormatLocked;
  const canMerge =
    canMutateTable && canMergeSelection && !lockState.selectionContentLocked;
  const canUnmerge =
    canMutateTable && canUnmergeSelection && !lockState.unmergeLocked;
  const canSplitRows =
    canMutateTable && canSubdivideSelection && !lockState.splitCellRowsLocked;
  const canSplitColumns =
    canMutateTable &&
    canSubdivideSelection &&
    !lockState.splitCellColumnsLocked;
  const canSplitCell = canSplitRows || canSplitColumns;
  const canMutateCellMenu =
    canMerge || canUnmerge || canSplitCell || canAlignCell;
  const canInsertRowBefore = canMutateTable && !lockState.rowInsertBeforeLocked;
  const canInsertRowAfter = canMutateTable && !lockState.rowInsertAfterLocked;
  const canDeleteRow = canMutateTable && !lockState.rowDeleteLocked;
  const canMutateRowMenu =
    canInsertRowBefore || canInsertRowAfter || canDeleteRow;
  const canInsertColBefore =
    canMutateTable && !lockState.columnInsertBeforeLocked;
  const canInsertColAfter =
    canMutateTable && !lockState.columnInsertAfterLocked;
  const canDeleteCol = canMutateTable && !lockState.columnDeleteLocked;
  const canSort = canMutateTable && canSortSelection && !lockState.sortLocked;
  const canMutateColMenu =
    canInsertColBefore || canInsertColAfter || canDeleteCol || canSort;
  const canDeleteTable = canMutateTable && !lockState.tableContainsLocked;

  React.useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    []
  );

  if (!installed) return null;

  const copy = (format: 'csv' | 'markdown') => {
    const text = editor.plugin(TablePlugin).read.serialize({ format });

    if (text === null || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => {
          copiedTimerRef.current = null;
          setCopied(false);
        }, 1500);
      })
      .catch(() => {});
  };

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) return;

        const table = editor.plugin(TablePlugin).read.selection()?.table[0];
        const tableNode = table && editor.api.dom.resolveDOMNode(table);

        setTableRtl(
          !!tableNode &&
            getOwnerWindow(tableNode)?.getComputedStyle(tableNode).direction ===
              'rtl'
        );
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

      <DropdownMenuContent
        className="flex w-[180px] min-w-0 flex-col"
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <DropdownMenuGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50">
              <Grid3x3Icon className="size-4" />
              <span>Table</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="m-0 p-0">
              <TablePicker
                onInsert={() => {
                  setOpen(false);
                }}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              disabled={!canMutateCellMenu}
            >
              <div className="size-4" />
              <span>Cell</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canMerge}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.merge();
                }}
              >
                <Combine />
                Merge cells
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canUnmerge}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.split();
                }}
              >
                <Ungroup />
                Unmerge cells
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="min-w-[180px] gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
                  disabled={!canSplitCell}
                >
                  <SquareSplitHorizontalIcon className="size-4" />
                  <span>Split cell</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-[180px]">
                  <TableSplitCellPicker
                    columnsLocked={!canSplitColumns}
                    rowsLocked={!canSplitRows}
                    onSplit={() => setOpen(false)}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              {VERTICAL_ALIGN_ITEMS.map((item) => (
                <DropdownMenuItem
                  key={item.value}
                  className="min-w-[180px]"
                  disabled={!canAlignCell}
                  onSelect={() => {
                    if (editor.read.view.isReadOnly()) return;

                    editor.plugin(TablePlugin).update.setCellVerticalAlign({
                      verticalAlign: item.value,
                    });
                  }}
                >
                  {item.icon}
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              disabled={!canMutateRowMenu}
            >
              <div className="size-4" />
              <span>Row</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canInsertRowBefore}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.insertRow({
                    before: true,
                  });
                }}
              >
                <ArrowUp />
                Insert row before
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canInsertRowAfter}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.insertRow();
                }}
              >
                <ArrowDown />
                Insert row after
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canDeleteRow}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.removeRow();
                }}
              >
                <XIcon />
                Delete row
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              disabled={!canMutateColMenu}
            >
              <div className="size-4" />
              <span>Column</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canInsertColBefore}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.insertColumn({
                    before: true,
                  });
                }}
              >
                {tableRtl ? <ArrowRight /> : <ArrowLeft />}
                Insert column before
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canInsertColAfter}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.insertColumn();
                }}
              >
                {tableRtl ? <ArrowLeft /> : <ArrowRight />}
                Insert column after
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canDeleteCol}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.removeColumn();
                }}
              >
                <XIcon />
                Delete column
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canSort}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor
                    .plugin(TablePlugin)
                    .update.sortColumn({ direction: 'asc' });
                }}
              >
                <ArrowDownAZIcon />
                Sort A → Z
              </DropdownMenuItem>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canSort}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor
                    .plugin(TablePlugin)
                    .update.sortColumn({ direction: 'desc' });
                }}
              >
                <ArrowDownZAIcon />
                Sort Z → A
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              disabled={!canStyleTable}
            >
              <SlidersHorizontalIcon className="size-4" />
              <span>Style</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-[200px]">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Borders</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={selectedTable?.borderStyle ?? 'grid'}
                  onValueChange={(nextValue) => {
                    const match = BORDER_STYLE_ITEMS.find(
                      (item) => item.value === nextValue
                    );

                    if (match) {
                      editor
                        .plugin(TablePlugin)
                        .update.setStyle({ borderStyle: match.value });
                    }
                  }}
                >
                  {BORDER_STYLE_ITEMS.map((item) => (
                    <DropdownMenuRadioItem key={item.value} value={item.value}>
                      {item.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Display</DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={selectedTable?.striped === true}
                  onCheckedChange={() => {
                    editor
                      .plugin(TablePlugin)
                      .update.setStyle({ striped: !selectedTable?.striped });
                  }}
                >
                  Alternating rows
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  checked={selectedTable?.density === 'compact'}
                  onCheckedChange={() => {
                    editor.plugin(TablePlugin).update.setStyle({
                      density:
                        selectedTable?.density === 'compact'
                          ? 'comfortable'
                          : 'compact',
                    });
                  }}
                >
                  Compact density
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  checked={selectedTable?.stickyHeader === true}
                  onCheckedChange={() => {
                    editor.plugin(TablePlugin).update.setStyle({
                      stickyHeader: !selectedTable?.stickyHeader,
                    });
                  }}
                >
                  Sticky header
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem
                  checked={selectedTable?.stickyColumn === true}
                  onCheckedChange={() => {
                    editor.plugin(TablePlugin).update.setStyle({
                      stickyColumn: !selectedTable?.stickyColumn,
                    });
                  }}
                >
                  Freeze first column
                </DropdownMenuCheckboxItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Width</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={selectedTable?.layout ?? 'default'}
                  onValueChange={(nextValue) => {
                    const match = LAYOUT_ITEMS.find(
                      (item) => item.value === nextValue
                    );

                    if (match) {
                      editor
                        .plugin(TablePlugin)
                        .update.setStyle({ layout: match.value });
                    }
                  }}
                >
                  {LAYOUT_ITEMS.map((item) => (
                    <DropdownMenuRadioItem key={item.value} value={item.value}>
                      {item.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor
                    .plugin(TablePlugin)
                    .update.distributeColumns({ width: null });
                }}
              >
                <Columns3Icon />
                Distribute columns
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuItem
            className="min-w-[180px]"
            disabled={!tableSelected}
            onSelect={() => copy('markdown')}
          >
            <ClipboardCopyIcon />
            Copy as Markdown
          </DropdownMenuItem>
          <DropdownMenuItem
            className="min-w-[180px]"
            disabled={!tableSelected}
            onSelect={() => copy('csv')}
          >
            <ClipboardCopyIcon />
            Copy as CSV
          </DropdownMenuItem>

          <DropdownMenuItem
            className="min-w-[180px]"
            disabled={!canDeleteTable}
            onSelect={() => {
              if (editor.read.view.isReadOnly()) return;

              editor.plugin(TablePlugin).update.remove();
            }}
          >
            <Trash2Icon />
            Delete table
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const VERTICAL_ALIGN_ITEMS = [
  { icon: <ArrowUpToLineIcon />, label: 'Align top', value: 'top' },
  {
    icon: <AlignVerticalJustifyCenterIcon />,
    label: 'Align middle',
    value: 'middle',
  },
  { icon: <ArrowDownToLineIcon />, label: 'Align bottom', value: 'bottom' },
] as const;

const BORDER_STYLE_ITEMS = [
  { label: 'Grid', value: 'grid' },
  { label: 'Horizontal lines', value: 'horizontal' },
  { label: 'Borderless', value: 'none' },
] as const;

const LAYOUT_ITEMS = [
  { label: 'Default', value: 'default' },
  { label: 'Wide', value: 'wide' },
  { label: 'Full width', value: 'full' },
] as const;

const TABLE_PICKER_DIMENSION = 8;

function TablePicker({ onInsert }: { onInsert: () => void }) {
  const editor = useEditor();
  const keepEditorFocus = React.useContext(MenuRootContext)?.keepEditorFocus;
  const [activeCell, setActiveCell] = React.useState({
    colIndex: 0,
    rowIndex: 0,
  });
  const cellRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const size = {
    colCount: activeCell.colIndex + 1,
    rowCount: activeCell.rowIndex + 1,
  };

  const insertTable = (rowIndex: number, colIndex: number) => {
    if (editor.read.view.isReadOnly()) return;

    editor.plugin(TablePlugin).update.insert(
      {
        columns: colIndex + 1,
        header: true,
        rows: rowIndex + 1,
      },
      { select: true }
    );
    onInsert();
  };

  const activateCell = (rowIndex: number, colIndex: number) => {
    setActiveCell((currentCell) => {
      if (
        currentCell.rowIndex === rowIndex &&
        currentCell.colIndex === colIndex
      ) {
        return currentCell;
      }

      return { colIndex, rowIndex };
    });
  };

  const moveFocus = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    rowIndex: number,
    colIndex: number
  ) => {
    const nextCell = { colIndex, rowIndex };
    const forward =
      getOwnerWindow(event.currentTarget)?.getComputedStyle(event.currentTarget)
        .direction === 'rtl'
        ? -1
        : 1;
    const column = (step: number) =>
      Math.max(0, Math.min(colIndex + step, TABLE_PICKER_DIMENSION - 1));

    switch (event.key) {
      case 'ArrowDown': {
        nextCell.rowIndex = Math.min(rowIndex + 1, TABLE_PICKER_DIMENSION - 1);
        break;
      }
      case 'ArrowLeft': {
        nextCell.colIndex = column(-forward);
        break;
      }
      case 'ArrowRight': {
        nextCell.colIndex = column(forward);
        break;
      }
      case 'ArrowUp': {
        nextCell.rowIndex = Math.max(rowIndex - 1, 0);
        break;
      }
      default: {
        return;
      }
    }

    event.preventDefault();
    event.stopPropagation();
    activateCell(nextCell.rowIndex, nextCell.colIndex);
    cellRefs.current[
      nextCell.rowIndex * TABLE_PICKER_DIMENSION + nextCell.colIndex
    ]?.focus();
  };

  return (
    <div className="m-0 flex! flex-col p-0">
      <div
        aria-colcount={TABLE_PICKER_DIMENSION}
        aria-label="Table size"
        aria-rowcount={TABLE_PICKER_DIMENSION}
        className="grid size-[130px] grid-cols-8 gap-0.5 p-1"
        role="grid"
      >
        {Array.from({ length: TABLE_PICKER_DIMENSION }, (_, rowIndex) => (
          <div key={rowIndex} className="contents" role="row">
            {Array.from(
              { length: TABLE_PICKER_DIMENSION },
              (innerValue, colIndex) => {
                const isActive =
                  activeCell.rowIndex === rowIndex &&
                  activeCell.colIndex === colIndex;
                const isSelected =
                  rowIndex <= activeCell.rowIndex &&
                  colIndex <= activeCell.colIndex;

                return (
                  <button
                    key={`(${rowIndex},${colIndex})`}
                    ref={(element) => {
                      cellRefs.current[
                        rowIndex * TABLE_PICKER_DIMENSION + colIndex
                      ] = element;
                    }}
                    aria-colindex={colIndex + 1}
                    aria-label={`Insert ${rowIndex + 1} by ${
                      colIndex + 1
                    } table`}
                    aria-rowindex={rowIndex + 1}
                    aria-selected={isSelected}
                    autoFocus={isActive && !keepEditorFocus}
                    className={cn(
                      'col-span-1 size-3 border border-solid bg-secondary',
                      isSelected && 'border-current'
                    )}
                    onClick={() => {
                      insertTable(rowIndex, colIndex);
                    }}
                    onFocus={() => {
                      activateCell(rowIndex, colIndex);
                    }}
                    onKeyDown={(event) => {
                      moveFocus(event, rowIndex, colIndex);
                    }}
                    onPointerMove={() => {
                      activateCell(rowIndex, colIndex);
                    }}
                    role="gridcell"
                    tabIndex={isActive ? 0 : -1}
                    type="button"
                  />
                );
              }
            )}
          </div>
        ))}
      </div>

      <div
        aria-atomic="true"
        aria-live="polite"
        className="text-center text-xs text-current"
      >
        {size.rowCount} x {size.colCount}
      </div>
    </div>
  );
}

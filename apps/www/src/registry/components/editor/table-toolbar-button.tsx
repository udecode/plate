'use client';

import { cn } from 'cn';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Combine,
  Grid3x3Icon,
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
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MenuRootContext } from '@/registry/components/editor/menu-close-focus';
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
  const canSplitSelection = useEditorSelector(
    (current) => {
      const table = current.plugin(TablePlugin);

      return table.installed && table.read.canSplit();
    },
    { dependsOn: ['document', 'selection', 'authored'] }
  );

  const [open, setOpen] = React.useState(false);
  const [tableRtl, setTableRtl] = React.useState(false);
  const isDisabled = readOnly || authoredPreview;
  const canMutateTable = tableSelected && !tableGridLocked && !isDisabled;
  const canMerge = canMutateTable && canMergeSelection;
  const canSplit = canMutateTable && canSplitSelection;

  if (!installed) return null;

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
          tooltip="Table"
          isDropdown
        >
          <Table />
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
              disabled={!canMutateTable}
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
                disabled={!canSplit}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.split();
                }}
              >
                <Ungroup />
                Split cell
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              className="gap-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
              disabled={!canMutateTable}
            >
              <div className="size-4" />
              <span>Row</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canMutateTable}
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
                disabled={!canMutateTable}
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
                disabled={!canMutateTable}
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
              disabled={!canMutateTable}
            >
              <div className="size-4" />
              <span>Column</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem
                className="min-w-[180px]"
                disabled={!canMutateTable}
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
                disabled={!canMutateTable}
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
                disabled={!canMutateTable}
                onSelect={() => {
                  if (editor.read.view.isReadOnly()) return;

                  editor.plugin(TablePlugin).update.removeColumn();
                }}
              >
                <XIcon />
                Delete column
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuItem
            className="min-w-[180px]"
            disabled={!canMutateTable}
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

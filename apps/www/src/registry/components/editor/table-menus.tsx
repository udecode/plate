'use client';

import { cn } from 'cn';
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowDownToLineIcon,
  ArrowDownZA,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpToLineIcon,
  BetweenVerticalEndIcon,
  BetweenVerticalStartIcon,
  BoldIcon,
  CheckIcon,
  Columns3Icon,
  CopyIcon,
  EraserIcon,
  Grid2X2Icon,
  ItalicIcon,
  PaintBucketIcon,
  PinIcon,
  Rows3Icon,
  SlidersHorizontalIcon,
  SquareSplitHorizontalIcon,
  TableIcon,
  Trash2Icon,
  UnderlineIcon,
} from 'lucide-react';
import {
  BoldPlugin,
  contributionFacet,
  type Editor,
  type ElementNode,
  facet,
  hasPlugin,
  ItalicPlugin,
  type NodeKey,
  selectionOf,
  TextAlignPlugin,
  UnderlinePlugin,
} from 'platejs';
import { useEditor, useEditorSelector } from 'platejs/react';
import {
  tableBorders,
  tableClearCells,
  tableDistributeColumns,
  tableDuplicateColumn,
  tableDuplicateRow,
  tableInsertColumn,
  tableInsertRow,
  tableRemove,
  tableRemoveColumn,
  tableRemoveRow,
  tableSelect,
  tableSelection,
  tableSetCellBackground,
  tableSetStyle,
  tableToggleBorders,
  tableToggleHeader,
} from 'platejs/table';
import {
  type TableDom,
  useTableFloatingToolbar,
  type useTableSurface,
  useTableToolbarState,
} from 'platejs/table/react';
import * as React from 'react';

import { AlignToolbarButton } from '@/registry/components/editor/align-toolbar-button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { MarkToolbarButton } from '@/registry/components/editor/mark-toolbar-button';
import {
  readTableActions,
  tableAction,
  type TableAction,
  TableCopyItems,
  TableMenuContent,
  TableSplitCellPicker,
  TableStyleItems,
  TableVerticalAlignItems,
  useFocusTable,
  useTableVerticalAlign,
} from '@/registry/components/editor/table-toolbar-button';
import {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';
import {
  useCoarsePointer,
  useFloatingToolbarVisibility,
} from '@/registry/components/editor/toolbar-overlay';
import { useHorizontalScrollFades } from '@/registry/hooks/use-horizontal-scroll-fades';

/**
 * Turns off the generic column sort and CSV copy for tables whose host owns
 * row order and export, such as formula ledgers where sorting would rewrite
 * cell references.
 */
export const TableDataToolsContext = React.createContext({
  csv: true,
  sort: true,
});

export type TableSurface = ReturnType<typeof useTableSurface>;

type TableSlot = (context: {
  readonly readOnly: boolean;
  readonly tableKey: NodeKey;
  readonly disabled?: boolean;
  readonly element?: ElementNode;
  readonly event?: React.DragEvent;
  readonly getSelectedCellKeys?: (current: Editor) => readonly NodeKey[];
}) => unknown;

/** What other plugins add to the toolbar, or to the drag of a row. */
export const readTableSlots = (
  editor: Editor,
  id: 'table.dnd' | 'table.toolbar'
): TableSlot[] =>
  facet(editor, contributionFacet).flatMap((entry) => {
    const value = entry.value as { render?: TableSlot } | undefined;
    return entry.id === id && value?.render ? [value.render] : [];
  });

const BUTTON_CLASS =
  'size-10 min-h-10 min-w-10 touch-manipulation px-0 md:size-auto md:h-7 md:min-h-0 md:min-w-7 md:px-2.5 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:px-0';
const DROPDOWN_BUTTON_CLASS =
  'h-10 min-h-10 min-w-10 touch-manipulation px-2 md:h-7 md:min-h-0 md:min-w-7 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:px-2';
const GROUP_CLASS =
  'items-center [&>div]:gap-0.5 md:[&>div]:gap-0 pointer-coarse:[&>div]:gap-0.5';

function ToolbarMenu({
  icon,
  isDropdown = true,
  tooltip,
  ...content
}: React.ComponentProps<typeof TableMenuContent> & {
  icon: React.ReactNode;
  tooltip: string;
  isDropdown?: boolean;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={isDropdown ? DROPDOWN_BUTTON_CLASS : BUTTON_CLASS}
          isDropdown={isDropdown}
          tooltip={tooltip}
        >
          {icon}
        </ToolbarButton>
      </DropdownMenuTrigger>
      <TableMenuContent {...content} />
    </DropdownMenu>
  );
}

function ActionGroup({
  actions,
  children,
}: {
  actions: TableAction[];
  children?: React.ReactNode;
}) {
  const editor = useEditor();
  const focusTable = useFocusTable();
  const shown = actions.filter(({ isEnabled }) => isEnabled);
  if (!shown.length && !children) return null;
  return (
    <ToolbarGroup className={GROUP_CLASS}>
      {shown.map(({ icon, label, run }) => (
        <ToolbarButton
          key={label}
          className={BUTTON_CLASS}
          tooltip={label}
          onClick={() => {
            run(editor);
            focusTable();
          }}
        >
          {icon}
        </ToolbarButton>
      ))}
      {children}
    </ToolbarGroup>
  );
}

const MARKS = [
  { icon: <BoldIcon />, label: 'Bold', plugin: BoldPlugin },
  { icon: <ItalicIcon />, label: 'Italic', plugin: ItalicPlugin },
  { icon: <UnderlineIcon />, label: 'Underline', plugin: UnderlinePlugin },
];

const COLORS = [
  ['gray', 'rgba(140, 140, 140, 0.3)'],
  ['red', 'rgba(239, 68, 68, 0.3)'],
  ['orange', 'rgba(249, 115, 22, 0.3)'],
  ['yellow', 'rgba(250, 204, 21, 0.3)'],
  ['green', 'rgba(34, 197, 94, 0.3)'],
  ['teal', 'rgba(20, 184, 166, 0.3)'],
  ['blue', 'rgba(59, 130, 246, 0.3)'],
  ['indigo', 'rgba(99, 102, 241, 0.3)'],
  ['purple', 'rgba(168, 85, 247, 0.3)'],
  ['pink', 'rgba(236, 72, 153, 0.3)'],
];

function ColorItems() {
  const editor = useEditor();
  const setColor = (color: string | null) =>
    tableSetCellBackground(editor, { color });
  return (
    <>
      <ToolbarMenuGroup label="Colors">
        <div className="grid grid-cols-5 place-items-center gap-1.5 px-2 py-1">
          {COLORS.map(([name, color]) => (
            <DropdownMenuItem
              key={name}
              aria-label={name}
              className="size-6 cursor-pointer rounded-md border border-foreground/15 p-0 transition-transform hover:scale-105 focus:ring-2 focus:ring-ring"
              style={{ backgroundColor: color }}
              title={name}
              onSelect={() => setColor(color)}
            />
          ))}
        </div>
      </ToolbarMenuGroup>
      <DropdownMenuItem onSelect={() => setColor(null)}>
        <EraserIcon />
        Clear
      </DropdownMenuItem>
    </>
  );
}

const BORDERS = [
  ['Top Border', 'M1 1h12', 'Top'],
  ['Right Border', 'M13 1v12', 'Right'],
  ['Bottom Border', 'M1 13h12', 'Bottom'],
  ['Left Border', 'M1 1v12', 'Left'],
  ['No Border', '', 'None'],
  ['Outside Borders', 'M1 1h12v12H1z', 'Outer'],
] as const;
const FLIPPED: Record<string, 'Left' | 'Right'> = {
  Left: 'Right',
  Right: 'Left',
};

function BorderItems({
  lockState,
  rtl,
}: Pick<ReturnType<typeof useTableToolbarState>, 'lockState' | 'rtl'>) {
  const editor = useEditor();
  const states = useEditorSelector((ed) => tableBorders(ed), {
    dependsOn: ['document', 'selection'],
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  return BORDERS.map(([label, path, shown]) => {
    const side = (rtl && FLIPPED[shown]) || shown;
    const border = side.toLowerCase() as Lowercase<typeof side>;
    return (
      <DropdownMenuCheckboxItem
        key={label}
        checked={states?.[border] === true}
        disabled={lockState[`border${side}Locked`]}
        onCheckedChange={() => tableToggleBorders(editor, { border })}
      >
        <svg aria-hidden fill="none" stroke="currentColor" viewBox="0 0 15 15">
          <path
            d="M1 1h12v12H1z M7 1v12 M1 7h12"
            strokeDasharray="0 2"
            strokeLinecap="round"
          />
          <path d={path} strokeWidth="1.5" />
        </svg>
        {label}
      </DropdownMenuCheckboxItem>
    );
  });
}

function ToolbarContent({
  singleCell,
  tableKey,
}: {
  singleCell: boolean;
  tableKey: NodeKey;
}) {
  const editor = useEditor();
  const { csv } = React.useContext(TableDataToolsContext);
  const toolbar = useTableToolbarState({ singleCell, tableNodeKey: tableKey });
  const align = useTableVerticalAlign();
  if (!toolbar.element) return null;
  const actions = readTableActions(toolbar);
  const hasContent = !singleCell && !toolbar.lockState.selectionContentLocked;
  return (
    <>
      {hasContent && (
        <ToolbarGroup className={GROUP_CLASS}>
          {MARKS.map(
            ({ icon, label, plugin }) =>
              hasPlugin(editor, plugin) && (
                <MarkToolbarButton
                  key={label}
                  className={BUTTON_CLASS}
                  plugin={plugin}
                  tooltip={label}
                >
                  {icon}
                </MarkToolbarButton>
              )
          )}
          {hasPlugin(editor, TextAlignPlugin) && <AlignToolbarButton />}
        </ToolbarGroup>
      )}
      <ActionGroup
        actions={[
          ...actions.cell,
          tableAction(
            hasContent,
            'Clear cells',
            <EraserIcon />,
            tableClearCells
          ),
          tableAction(
            singleCell && toolbar.canDeleteTable,
            'Delete table',
            <Trash2Icon />,
            (ed) => tableRemove(ed, { at: tableKey })
          ),
        ]}
      >
        {toolbar.canFormatCell && (
          <>
            <ToolbarMenu
              icon={<PaintBucketIcon />}
              isDropdown={false}
              tooltip="Background color"
            >
              <ColorItems />
            </ToolbarMenu>
            <ToolbarMenu
              className="min-w-[220px]"
              icon={<Grid2X2Icon />}
              isDropdown={false}
              tooltip="Cell borders"
            >
              <BorderItems lockState={toolbar.lockState} rtl={toolbar.rtl} />
            </ToolbarMenu>
            <ToolbarMenu
              icon={align?.icon ?? <ArrowUpToLineIcon />}
              tooltip="Vertical align"
            >
              <TableVerticalAlignItems />
            </ToolbarMenu>
          </>
        )}
        {toolbar.canSplitCell && (
          <ToolbarMenu
            className="w-[180px]"
            icon={<SquareSplitHorizontalIcon />}
            tooltip="Split cell"
          >
            <TableSplitCellPicker
              columnsLocked={!toolbar.canSplitColumns}
              rowsLocked={!toolbar.canSplitRows}
            />
          </ToolbarMenu>
        )}
      </ActionGroup>
      {singleCell && <ActionGroup actions={actions.row} />}
      {singleCell && <ActionGroup actions={actions.column} />}
      <ToolbarGroup className={GROUP_CLASS}>
        {readTableSlots(editor, 'table.toolbar').map((render, index) => (
          <React.Fragment key={index}>
            {
              render({
                disabled: toolbar.isDisabled,
                getSelectedCellKeys: (current) => {
                  const selection = tableSelection(current);
                  return selection?.tableKey === tableKey
                    ? selection.cells.map(([, key]) => key)
                    : [];
                },
                readOnly: editor.readOnly,
                tableKey,
              }) as React.ReactNode
            }
          </React.Fragment>
        ))}
        <ToolbarMenu
          align="end"
          className="min-w-[210px]"
          icon={toolbar.copied ? <CheckIcon /> : <SlidersHorizontalIcon />}
          tooltip={toolbar.copied ? 'Copied!' : 'Table options'}
        >
          <TableStyleItems at={tableKey} toolbar={toolbar} />
          <TableCopyItems hasCsv={csv} toolbar={toolbar} />
        </ToolbarMenu>
      </ToolbarGroup>
    </>
  );
}

const FADE =
  'pointer-events-none absolute inset-y-0 z-10 w-7 from-popover via-popover/85 to-transparent data-[table-toolbar-fade=left]:left-0 data-[table-toolbar-fade=left]:bg-linear-to-r data-[table-toolbar-fade=right]:right-0 data-[table-toolbar-fade=right]:bg-linear-to-l';

const COMPACT_VIEWPORT_QUERY = '(max-width: 639px)';

function useCompactViewport(doc?: Document) {
  const view = doc?.defaultView;

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        const media = view?.matchMedia?.(COMPACT_VIEWPORT_QUERY);
        media?.addEventListener('change', onChange);

        return () => media?.removeEventListener('change', onChange);
      },
      [view]
    ),
    () => view?.matchMedia?.(COMPACT_VIEWPORT_QUERY).matches ?? false,
    () => false
  );
}

export function TableFloatingToolbar({
  surface: { cellCount, menu },
  table,
}: {
  surface: TableSurface;
  table: TableDom;
}) {
  const isNodeSelection = useEditorSelector(
    (ed) => selectionOf(ed)?.kind === 'node'
  );
  const [isMenuOpen, setIsMenuOpen] = React.useState(false);
  const [scroller, setScroller] = React.useState<HTMLDivElement | null>(null);
  const fades = useHorizontalScrollFades(scroller);
  const toolbar = useTableFloatingToolbar(table, cellCount);
  const { barRef, onOverlayOpenChange, open } = useFloatingToolbarVisibility({
    active: toolbar.isOpen && !menu && (!isNodeSelection || isMenuOpen),
    allowReadOnly: true,
    focusMode: 'focused',
    holdOnBarFocusWhenYielded: true,
  });
  // Touch docks the keyboard toolbar at the viewport bottom, so the table toolbar sits above the table instead of stacking on it.
  // Compact fine-pointer viewports prefer bottom below the table and flip above only when the bottom edge would cover table cells.
  const isTouch = useCoarsePointer(table.wrapperEl.ownerDocument);
  const isCompact = useCompactViewport(table.wrapperEl.ownerDocument);
  return (
    <FloatingPopover
      isInside={(target) => table.wrapperEl.contains(target)}
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (!next) toolbar.dismiss();
      }}
    >
      <FloatingPopoverAnchor
        element={
          <div
            className={cn(
              'pointer-events-none absolute inset-y-0 start-4 end-0',
              isTouch && 'md:[@media(hover:hover)]:-top-3'
            )}
            contentEditable={false}
            data-editor-root-chrome-ignore="true"
            data-table-bottom-toolbar-open={(open && !isTouch) || undefined}
          />
        }
      />
      {open && toolbar.showContent && (
        <FloatingPopoverContent
          boundary={
            table.wrapperEl.closest<HTMLElement>(
              '[data-slot="editor-container"]'
            ) ?? undefined
          }
          className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
          collisionBehavior={isCompact && !isTouch ? 'flip' : 'dock'}
          contentEditable={false}
          side={isTouch ? 'top' : 'bottom'}
          sideOffset={8}
          onInitialFocus={(event) => event.preventDefault()}
        >
          <div
            ref={barRef}
            className="relative flex w-auto max-w-[min(calc(100vw-2rem),var(--floating-popover-boundary-width,100vw))] items-center overflow-hidden rounded-md border bg-popover shadow-md sm:max-w-[min(80vw,var(--floating-popover-boundary-width,80vw))] print:hidden"
          >
            <Toolbar
              ref={setScroller}
              className="no-scrollbar flex w-auto max-w-full touch-pan-x flex-row overflow-x-auto overscroll-x-contain p-1"
              contentEditable={false}
              onOverlayOpenChange={(next) => {
                setIsMenuOpen(next);
                onOverlayOpenChange(next);
              }}
            >
              <ToolbarContent
                singleCell={toolbar.singleCell}
                tableKey={table.key}
              />
            </Toolbar>
            {fades.left && (
              <div
                aria-hidden
                className={FADE}
                data-table-toolbar-fade="left"
              />
            )}
            {fades.right && (
              <div
                aria-hidden
                className={FADE}
                data-table-toolbar-fade="right"
              />
            )}
          </div>
        </FloatingPopoverContent>
      )}
    </FloatingPopover>
  );
}

/** Whether an edit goes through. Locks, merged cells and suggestions each refuse their own. */
const canRun = (editor: Editor, run: TableAction['run']) =>
  editor.can((tx) => {
    if (run(tx) === false) tx.refuse('table-menu');
  });

/** What a handle opens for its rows or columns, which the surface selects first. */
export function TableBandMenu({
  surface: { active, closeMenu, menu, moveBand, sort },
}: {
  surface: TableSurface;
}) {
  const editor = useEditor();
  const dataTools = React.useContext(TableDataToolsContext);
  if (!active || !menu) return null;
  const { axis, canDelete, canSort, end, next, previous, range, start } = menu;
  const at = active.key;
  const isRow = axis === 'row';
  const isRtl = getComputedStyle(active.tableEl).direction === 'rtl';
  const [back, forth] = isRtl && !isRow ? [next, previous] : [previous, next];
  const insert = isRow ? tableInsertRow : tableInsertColumn;
  const toggleHeader: TableAction['run'] = (ed) =>
    tableToggleHeader(ed, {
      at,
      scope: axis,
      ...(isRow ? { rowIndex: start } : { colIndex: start }),
    });
  const togglePin: TableAction['run'] = (ed) =>
    tableSetStyle(ed, { at, stickyHeader: !menu.isPinned });
  const item = (
    label: string,
    icon: React.ReactNode,
    run: TableAction['run'],
    isEnabled?: boolean
  ) => (
    <DropdownMenuItem
      disabled={!(isEnabled ?? canRun(editor, run))}
      onSelect={() => run(editor)}
    >
      {icon}
      {label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu
      modal={false}
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) closeMenu();
      }}
    >
      <DropdownMenuTrigger tabIndex={-1}>
        <span aria-hidden className="pointer-events-none absolute inset-0" />
      </DropdownMenuTrigger>
      <TableMenuContent
        align="center"
        data-editor-keep-selection-visible=""
        side={isRow ? (isRtl ? 'right' : 'left') : 'bottom'}
        sideOffset={6}
      >
        {item(
          `Select ${axis}`,
          isRow ? <Rows3Icon /> : <Columns3Icon />,
          (ed) => tableSelect(ed, range)
        )}
        {item(
          isRow ? 'Insert row above' : 'Insert column before',
          isRow ? <ArrowUpToLineIcon /> : <BetweenVerticalStartIcon />,
          (ed) => insert(ed, { at, index: start })
        )}
        {item(
          isRow ? 'Insert row below' : 'Insert column after',
          isRow ? <ArrowDownToLineIcon /> : <BetweenVerticalEndIcon />,
          (ed) => insert(ed, { at, index: end })
        )}
        {item(
          `Duplicate ${axis}`,
          <CopyIcon />,
          isRow ? tableDuplicateRow : tableDuplicateColumn
        )}
        <DropdownMenuSeparator />
        {item(
          isRow ? 'Move up' : 'Move column left',
          isRow ? <ArrowUp /> : <ArrowLeft />,
          () => moveBand(back),
          back !== null
        )}
        {item(
          isRow ? 'Move down' : 'Move column right',
          isRow ? <ArrowDown /> : <ArrowRight />,
          () => moveBand(forth),
          forth !== null
        )}
        {!isRow && dataTools.sort && (
          <>
            <DropdownMenuSeparator />
            {item('Sort A → Z', <ArrowDownAZ />, () => sort('asc'), canSort)}
            {item('Sort Z → A', <ArrowDownZA />, () => sort('desc'), canSort)}
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={menu.isHeader}
          disabled={!canRun(editor, toggleHeader)}
          onCheckedChange={() => toggleHeader(editor)}
        >
          <TableIcon />
          Header {axis}
        </DropdownMenuCheckboxItem>
        {isRow && start === 0 && (
          <DropdownMenuCheckboxItem
            checked={menu.isPinned}
            disabled={!canRun(editor, togglePin)}
            onCheckedChange={() => togglePin(editor)}
          >
            <PinIcon />
            Repeat header on pages
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <PaintBucketIcon />
            Background color
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <ColorItems />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {!isRow &&
          item('Distribute columns', <Columns3Icon />, (ed) =>
            tableDistributeColumns(ed, { at, width: null })
          )}
        {item('Clear contents', <EraserIcon />, tableClearCells)}
        <DropdownMenuSeparator />
        {item(
          `Delete ${axis}`,
          <Trash2Icon />,
          isRow ? tableRemoveRow : tableRemoveColumn,
          canDelete ? undefined : false
        )}
      </TableMenuContent>
    </DropdownMenu>
  );
}

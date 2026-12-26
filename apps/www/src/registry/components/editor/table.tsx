'use client';

import { cn } from 'cn';
import {
  AuthoredPolicyPort,
  LockPolicyPort,
  type ElementNode,
  type NodeKey,
  facet,
  focusEditor,
  getEditorRootElement,
  hasEditorDrag,
  hasPlugin,
  isElementNode,
  nodesBlocks,
  nodesSet,
  pluginShortcuts,
  provide,
  resolveDOMNode,
  selectionGet,
  selectionNodeEntries,
  selectionRoot,
  slotFacet,
  startEditorDrag,
} from 'platejs';
import {
  isLocked as plateIsLocked,
  isOwnLocked,
  lockNodes,
  unlockNodes,
} from 'platejs/lock';
import {
  BoldPlugin,
  type Editor,
  type EditorElementProps,
  EditorElement,
  ItalicPlugin,
  UnderlinePlugin,
  useComposedRef,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useSelectionFragmentProp,
  boldToggle,
  italicToggle,
  underlineToggle,
  boldIsActive,
  italicIsActive,
  underlineIsActive,
  nodeView,
} from 'platejs/react';
import {
  countTableLeadingHeaderRows,
  type TableElement as TableElementNode,
  type TableLockState,
  tableBorders,
  tableClearCells,
  tableDistributeColumns,
  tableInsertColumn,
  tableInsertRow,
  tableMerge,
  tableRemove,
  tableRemoveColumn,
  tableRemoveRow,
  tableSelection,
  tableSetCellBackground,
  tableSetCellVerticalAlign,
  tableSetStyle,
  tableSplit,
  tableToggleBorders,
} from 'platejs/table';
import {
  bindPassiveTableElement,
  schedulePassiveTableSync,
  TableCellPlugin,
  type TableOverlayTarget,
  TablePlugin,
  TableRowPlugin,
  useHasTables,
  useTableActiveOverlay,
  useTableFloatingToolbar,
  useTableSplitCell,
  useTableSurface,
  useTableToolbarDismissal,
  useTableToolbarState,
} from 'platejs/table/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  TOOLBAR_DISABLED_CLASS,
  ToolbarGroup,
  ToolbarMenuGroup,
  ToolbarOverlayProvider,
  resolveOverlayPortalContainer,
  useCoarsePointer,
  useFloatingToolbarVisibility,
  useToolbarOverlayButtonProps,
  useToolbarOverlayHold,
} from '@/registry/components/editor/toolbar-overlay';
import { useHorizontalScrollFades } from '@/registry/hooks/use-horizontal-scroll-fades';
import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';
import { createSharedResizeObserver } from '@/registry/lib/resize-observer';

type TableGlyphNode = readonly [
  tag: 'circle' | 'line' | 'path' | 'rect',
  attrs: Readonly<Record<string, string>>,
];

const TABLE_GLYPHS = {
  AlignCenter: [
    ['path', { d: 'M17 12H7' }],
    ['path', { d: 'M19 18H5' }],
    ['path', { d: 'M21 6H3' }],
  ],
  AlignJustify: [
    ['path', { d: 'M3 12h18' }],
    ['path', { d: 'M3 18h18' }],
    ['path', { d: 'M3 6h18' }],
  ],
  AlignLeft: [
    ['path', { d: 'M15 12H3' }],
    ['path', { d: 'M17 18H3' }],
    ['path', { d: 'M21 6H3' }],
  ],
  AlignRight: [
    ['path', { d: 'M21 12H9' }],
    ['path', { d: 'M21 18H7' }],
    ['path', { d: 'M21 6H3' }],
  ],
  AlignVerticalJustifyCenter: [
    ['rect', { height: '6', rx: '2', width: '14', x: '5', y: '16' }],
    ['rect', { height: '6', rx: '2', width: '10', x: '7', y: '2' }],
    ['path', { d: 'M2 12h20' }],
  ],
  ArrowDown: [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'm19 12-7 7-7-7' }],
  ],
  ArrowDownAZ: [
    ['path', { d: 'm3 16 4 4 4-4' }],
    ['path', { d: 'M7 20V4' }],
    ['path', { d: 'M20 8h-5' }],
    ['path', { d: 'M15 10V6.5a2.5 2.5 0 0 1 5 0V10' }],
    ['path', { d: 'M15 14h5l-5 6h5' }],
  ],
  ArrowDownToLine: [
    ['path', { d: 'M12 17V3' }],
    ['path', { d: 'm6 11 6 6 6-6' }],
    ['path', { d: 'M19 21H5' }],
  ],
  ArrowDownZA: [
    ['path', { d: 'm3 16 4 4 4-4' }],
    ['path', { d: 'M7 4v16' }],
    ['path', { d: 'M15 4h5l-5 6h5' }],
    ['path', { d: 'M15 20v-3.5a2.5 2.5 0 0 1 5 0V20' }],
    ['path', { d: 'M20 18h-5' }],
  ],
  ArrowLeft: [
    ['path', { d: 'm12 19-7-7 7-7' }],
    ['path', { d: 'M19 12H5' }],
  ],
  ArrowRight: [
    ['path', { d: 'M5 12h14' }],
    ['path', { d: 'm12 5 7 7-7 7' }],
  ],
  ArrowUp: [
    ['path', { d: 'm5 12 7-7 7 7' }],
    ['path', { d: 'M12 19V5' }],
  ],
  ArrowUpToLine: [
    ['path', { d: 'M5 3h14' }],
    ['path', { d: 'm18 13-6-6-6 6' }],
    ['path', { d: 'M12 7v14' }],
  ],
  BetweenVerticalEnd: [
    ['rect', { height: '13', rx: '1', width: '7', x: '3', y: '3' }],
    ['path', { d: 'm9 22 3-3 3 3' }],
    ['rect', { height: '13', rx: '1', width: '7', x: '14', y: '3' }],
  ],
  BetweenVerticalStart: [
    ['rect', { height: '13', rx: '1', width: '7', x: '3', y: '8' }],
    ['path', { d: 'm15 2-3 3-3-3' }],
    ['rect', { height: '13', rx: '1', width: '7', x: '14', y: '8' }],
  ],
  Bold: [
    [
      'path',
      {
        d: 'M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8',
      },
    ],
  ],
  Check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  ChevronDown: [['path', { d: 'm6 9 6 6 6-6' }]],
  ChevronRight: [['path', { d: 'm9 18 6-6-6-6' }]],
  ClipboardCopy: [
    ['rect', { height: '4', rx: '1', ry: '1', width: '8', x: '8', y: '2' }],
    [
      'path',
      {
        d: 'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
      },
    ],
    ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v4' }],
    ['path', { d: 'M21 14H11' }],
    ['path', { d: 'm15 10-4 4 4 4' }],
  ],
  Columns3: [
    ['rect', { height: '18', rx: '2', width: '18', x: '3', y: '3' }],
    ['path', { d: 'M9 3v18' }],
    ['path', { d: 'M15 3v18' }],
  ],
  Combine: [
    ['path', { d: 'M10 18H5a3 3 0 0 1-3-3v-1' }],
    ['path', { d: 'M14 2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2' }],
    ['path', { d: 'M20 2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2' }],
    ['path', { d: 'm7 21 3-3-3-3' }],
    ['rect', { height: '8', rx: '2', width: '8', x: '14', y: '14' }],
    ['rect', { height: '8', rx: '2', width: '8', x: '2', y: '2' }],
  ],
  Copy: [
    ['rect', { height: '14', rx: '2', ry: '2', width: '14', x: '8', y: '8' }],
    [
      'path',
      {
        d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
      },
    ],
  ],
  Eraser: [
    [
      'path',
      {
        d: 'M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21',
      },
    ],
    ['path', { d: 'm5.082 11.09 8.828 8.828' }],
  ],
  Grid2x2: [
    ['path', { d: 'M12 3v18' }],
    ['path', { d: 'M3 12h18' }],
    ['rect', { height: '18', rx: '2', width: '18', x: '3', y: '3' }],
  ],
  GripHorizontal: [
    ['circle', { cx: '12', cy: '9', r: '1' }],
    ['circle', { cx: '19', cy: '9', r: '1' }],
    ['circle', { cx: '5', cy: '9', r: '1' }],
    ['circle', { cx: '12', cy: '15', r: '1' }],
    ['circle', { cx: '19', cy: '15', r: '1' }],
    ['circle', { cx: '5', cy: '15', r: '1' }],
  ],
  GripVertical: [
    ['circle', { cx: '9', cy: '12', r: '1' }],
    ['circle', { cx: '9', cy: '5', r: '1' }],
    ['circle', { cx: '9', cy: '19', r: '1' }],
    ['circle', { cx: '15', cy: '12', r: '1' }],
    ['circle', { cx: '15', cy: '5', r: '1' }],
    ['circle', { cx: '15', cy: '19', r: '1' }],
  ],
  Italic: [
    ['line', { x1: '19', x2: '10', y1: '4', y2: '4' }],
    ['line', { x1: '14', x2: '5', y1: '20', y2: '20' }],
    ['line', { x1: '15', x2: '9', y1: '4', y2: '20' }],
  ],
  Lock: [
    ['rect', { height: '11', rx: '2', ry: '2', width: '18', x: '3', y: '11' }],
    ['path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }],
  ],
  LockOpen: [
    ['rect', { height: '11', rx: '2', ry: '2', width: '18', x: '3', y: '11' }],
    ['path', { d: 'M7 11V7a5 5 0 0 1 9.9-1' }],
  ],
  Minus: [['path', { d: 'M5 12h14' }]],
  PaintBucket: [
    [
      'path',
      {
        d: 'm19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z',
      },
    ],
    ['path', { d: 'm5 2 5 5' }],
    ['path', { d: 'M2 13h15' }],
    [
      'path',
      {
        d: 'M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z',
      },
    ],
  ],
  Pin: [
    ['path', { d: 'M12 17v5' }],
    [
      'path',
      {
        d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
      },
    ],
  ],
  Plus: [
    ['path', { d: 'M5 12h14' }],
    ['path', { d: 'M12 5v14' }],
  ],
  Rows3: [
    ['rect', { height: '18', rx: '2', width: '18', x: '3', y: '3' }],
    ['path', { d: 'M21 9H3' }],
    ['path', { d: 'M21 15H3' }],
  ],
  SlidersHorizontal: [
    ['line', { x1: '21', x2: '14', y1: '4', y2: '4' }],
    ['line', { x1: '10', x2: '3', y1: '4', y2: '4' }],
    ['line', { x1: '21', x2: '12', y1: '12', y2: '12' }],
    ['line', { x1: '8', x2: '3', y1: '12', y2: '12' }],
    ['line', { x1: '21', x2: '16', y1: '20', y2: '20' }],
    ['line', { x1: '12', x2: '3', y1: '20', y2: '20' }],
    ['line', { x1: '14', x2: '14', y1: '2', y2: '6' }],
    ['line', { x1: '8', x2: '8', y1: '10', y2: '14' }],
    ['line', { x1: '16', x2: '16', y1: '18', y2: '22' }],
  ],
  SquareSplitHorizontal: [
    ['path', { d: 'M8 19H5c-1 0-2-1-2-2V7c0-1 1-2 2-2h3' }],
    ['path', { d: 'M16 5h3c1 0 2 1 2 2v10c0 1-1 2-2 2h-3' }],
    ['line', { x1: '12', x2: '12', y1: '4', y2: '20' }],
  ],
  Table: [
    ['path', { d: 'M12 3v18' }],
    ['rect', { height: '18', rx: '2', width: '18', x: '3', y: '3' }],
    ['path', { d: 'M3 9h18' }],
    ['path', { d: 'M3 15h18' }],
  ],
  Trash2: [
    ['path', { d: 'M3 6h18' }],
    ['path', { d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' }],
    ['path', { d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' }],
    ['line', { x1: '10', x2: '10', y1: '11', y2: '17' }],
    ['line', { x1: '14', x2: '14', y1: '11', y2: '17' }],
  ],
  Underline: [
    ['path', { d: 'M6 4v6a6 6 0 0 0 12 0V4' }],
    ['line', { x1: '4', x2: '20', y1: '20', y2: '20' }],
  ],
  Ungroup: [
    ['rect', { height: '6', rx: '1', width: '8', x: '5', y: '4' }],
    ['rect', { height: '6', rx: '1', width: '8', x: '11', y: '14' }],
  ],
  X: [
    ['path', { d: 'M18 6 6 18' }],
    ['path', { d: 'm6 6 12 12' }],
  ],
} as const satisfies Record<string, readonly TableGlyphNode[]>;

type TableGlyphName = keyof typeof TABLE_GLYPHS;

function makeTableGlyph(name: TableGlyphName) {
  return function TableGlyph({
    className,
    ...props
  }: React.SVGProps<SVGSVGElement>) {
    return (
      <svg
        aria-hidden="true"
        className={cn('size-4 shrink-0', className)}
        fill="none"
        height="24"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        viewBox="0 0 24 24"
        width="24"
        {...props}
      >
        {TABLE_GLYPHS[name].map(([tag, attrs], index) =>
          React.createElement(tag, { key: index, ...attrs })
        )}
      </svg>
    );
  };
}

const AlignCenterIcon = makeTableGlyph('AlignCenter');
const AlignJustifyIcon = makeTableGlyph('AlignJustify');
const AlignLeftIcon = makeTableGlyph('AlignLeft');
const AlignRightIcon = makeTableGlyph('AlignRight');
const AlignVerticalJustifyCenterIcon = makeTableGlyph(
  'AlignVerticalJustifyCenter'
);
const ArrowDown = makeTableGlyph('ArrowDown');
const ArrowDownAZIcon = makeTableGlyph('ArrowDownAZ');
const ArrowDownToLineIcon = makeTableGlyph('ArrowDownToLine');
const ArrowDownZAIcon = makeTableGlyph('ArrowDownZA');
const ArrowLeft = makeTableGlyph('ArrowLeft');
const ArrowRight = makeTableGlyph('ArrowRight');
const ArrowUp = makeTableGlyph('ArrowUp');
const ArrowUpToLineIcon = makeTableGlyph('ArrowUpToLine');
const BetweenVerticalEndIcon = makeTableGlyph('BetweenVerticalEnd');
const BetweenVerticalStartIcon = makeTableGlyph('BetweenVerticalStart');
const BoldIcon = makeTableGlyph('Bold');
const CheckIcon = makeTableGlyph('Check');
const ChevronDownIcon = makeTableGlyph('ChevronDown');
const ChevronRightIcon = makeTableGlyph('ChevronRight');
const ClipboardCopyIcon = makeTableGlyph('ClipboardCopy');
const Columns3Icon = makeTableGlyph('Columns3');
const CombineIcon = makeTableGlyph('Combine');
const CopyIcon = makeTableGlyph('Copy');
const EraserIcon = makeTableGlyph('Eraser');
const Grid2X2Icon = makeTableGlyph('Grid2x2');
const GripHorizontal = makeTableGlyph('GripHorizontal');
const GripVertical = makeTableGlyph('GripVertical');
const ItalicIcon = makeTableGlyph('Italic');
const LockIcon = makeTableGlyph('Lock');
const LockOpenIcon = makeTableGlyph('LockOpen');
const MinusIcon = makeTableGlyph('Minus');
const PaintBucketIcon = makeTableGlyph('PaintBucket');
const PinIcon = makeTableGlyph('Pin');
const PlusIcon = makeTableGlyph('Plus');
const Rows3Icon = makeTableGlyph('Rows3');
const SlidersHorizontalIcon = makeTableGlyph('SlidersHorizontal');
const SquareSplitHorizontalIcon = makeTableGlyph('SquareSplitHorizontal');
const TableIcon = makeTableGlyph('Table');
const Trash2Icon = makeTableGlyph('Trash2');
const UnderlineIcon = makeTableGlyph('Underline');
const UngroupIcon = makeTableGlyph('Ungroup');
const XIcon = makeTableGlyph('X');

const TABLE_OUTLINE_HANDLE_BASE_CLASS =
  "inline-flex shrink-0 items-center justify-center rounded-md border border-input bg-background text-sm font-medium whitespace-nowrap shadow-xs transition-colors outline-none select-none hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

const TABLE_STEPPER_BUTTON_CLASS =
  "extend-touch-target inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-input bg-background text-sm font-medium whitespace-nowrap shadow-xs transition-colors outline-none select-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5";

const TABLE_PRIMARY_BUTTON_CLASS =
  'inline-flex h-7 w-full shrink-0 cursor-pointer items-center justify-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground whitespace-nowrap shadow-xs transition-colors outline-none select-none hover:bg-primary/90 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50';

const TABLE_TOGGLE_BASE_CLASS =
  "inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-transparent px-1.5 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none hover:bg-muted hover:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

const TABLE_MENU_ITEM_CLASS =
  "relative flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm outline-none select-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

const DEFAULT_BACKGROUND_COLORS = [
  { isBrightColor: true, name: 'gray', value: 'rgba(140, 140, 140, 0.3)' },
  { isBrightColor: true, name: 'red', value: 'rgba(239, 68, 68, 0.3)' },
  { isBrightColor: true, name: 'orange', value: 'rgba(249, 115, 22, 0.3)' },
  { isBrightColor: true, name: 'yellow', value: 'rgba(250, 204, 21, 0.3)' },
  { isBrightColor: true, name: 'green', value: 'rgba(34, 197, 94, 0.3)' },
  { isBrightColor: true, name: 'teal', value: 'rgba(20, 184, 166, 0.3)' },
  { isBrightColor: true, name: 'blue', value: 'rgba(59, 130, 246, 0.3)' },
  { isBrightColor: true, name: 'indigo', value: 'rgba(99, 102, 241, 0.3)' },
  { isBrightColor: true, name: 'purple', value: 'rgba(168, 85, 247, 0.3)' },
  { isBrightColor: true, name: 'pink', value: 'rgba(236, 72, 153, 0.3)' },
] as const;

type FloatingPopoverContextValue = {
  anchor: Element | null;
  isInside?: (target: Element) => boolean;
  open: boolean;
  setAnchor: (el: Element | null) => void;
  setFloatingElement: (el: HTMLDivElement | null) => void;
  setOnFinalFocus: (cb: ((event: Event) => void) | undefined) => void;
  setOpen: (open: boolean) => void;
};

const openTablePopoverStack: symbol[] = [];

const FloatingPopoverContext =
  React.createContext<FloatingPopoverContextValue | null>(null);

function FloatingPopover({
  children,
  defaultOpen = false,
  isInside,
  onOpenChange,
  open: openProp,
}: {
  children: React.ReactNode;
  defaultOpen?: boolean;
  isInside?: (target: Element) => boolean;
  modal?: boolean;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [anchor, setAnchor] = React.useState<Element | null>(null);
  const floatingRef = React.useRef<HTMLDivElement | null>(null);
  const onFinalFocusRef = React.useRef<((event: Event) => void) | undefined>(
    undefined
  );
  const wasOpenRef = React.useRef(false);
  const controlled = openProp !== undefined;
  const open = openProp ?? uncontrolledOpen;
  const liveRef = React.useRef({ controlled, isInside, onOpenChange });

  React.useInsertionEffect(() => {
    liveRef.current = { controlled, isInside, onOpenChange };
  });

  const runFinalFocus = React.useCallback(() => {
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    const onFinalFocus = onFinalFocusRef.current;
    if (onFinalFocus) {
      const event = new Event('closeAutoFocus', { cancelable: true });
      onFinalFocus(event);
    }
  }, []);

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!next) runFinalFocus();
      if (!liveRef.current.controlled) setUncontrolledOpen(next);
      liveRef.current.onOpenChange?.(next);
    },
    [runFinalFocus]
  );
  const setFloatingElement = React.useCallback((el: HTMLDivElement | null) => {
    floatingRef.current = el;
  }, []);
  const setOnFinalFocus = React.useCallback(
    (cb: ((event: Event) => void) | undefined) => {
      onFinalFocusRef.current = cb;
    },
    []
  );

  React.useEffect(() => {
    if (!open) {
      runFinalFocus();
      return undefined;
    }

    wasOpenRef.current = true;
    const doc =
      floatingRef.current?.ownerDocument ??
      anchor?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);
    if (!doc) return undefined;

    const token = Symbol('table-popover');
    openTablePopoverStack.push(token);

    const close = (restoreFocus: boolean) => {
      if (restoreFocus) {
        runFinalFocus();
      } else {
        wasOpenRef.current = false;
      }
      if (!liveRef.current.controlled) setUncontrolledOpen(false);
      liveRef.current.onOpenChange?.(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (floatingRef.current?.contains(target)) return;
      if (anchor?.contains(target)) return;
      const targetEl =
        target.nodeType === 1 ? (target as Element) : target.parentElement;
      if (targetEl?.closest('[data-table-popover-menu="true"]')) return;
      if (targetEl && liveRef.current.isInside?.(targetEl)) return;
      close(false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (openTablePopoverStack.at(-1) !== token) return;
      event.preventDefault();
      close(true);
    };

    const win = doc.defaultView ?? doc;
    doc.addEventListener('pointerdown', onPointerDown);
    win.addEventListener('keydown', onKeyDown as EventListener);

    return () => {
      const index = openTablePopoverStack.lastIndexOf(token);
      if (index !== -1) openTablePopoverStack.splice(index, 1);
      doc.removeEventListener('pointerdown', onPointerDown);
      win.removeEventListener('keydown', onKeyDown as EventListener);
    };
  }, [anchor, open, runFinalFocus]);

  const value = React.useMemo<FloatingPopoverContextValue>(
    () => ({
      anchor,
      isInside,
      open,
      setAnchor,
      setFloatingElement,
      setOnFinalFocus,
      setOpen,
    }),
    [anchor, isInside, open, setFloatingElement, setOnFinalFocus, setOpen]
  );

  return (
    <FloatingPopoverContext.Provider value={value}>
      {children}
    </FloatingPopoverContext.Provider>
  );
}

function FloatingPopoverAnchor({
  element,
}: {
  element: React.ReactElement | Element | null;
}) {
  const ctx = React.useContext(FloatingPopoverContext);
  const reactEl = React.isValidElement(element)
    ? (element as React.ReactElement<{ ref?: React.Ref<Element> }>)
    : null;
  const ref = useComposedRef(reactEl?.props.ref, ctx?.setAnchor);

  useIsomorphicLayoutEffect(() => {
    if (!ctx || React.isValidElement(element)) return undefined;
    ctx.setAnchor(element);
    return () => ctx.setAnchor(null);
  }, [ctx, element]);

  return reactEl ? React.cloneElement(reactEl, { ref }) : null;
}

const POPOVER_EDGE_PAD = 8;

function computeTablePopoverPosition({
  align,
  anchorRect,
  boundaryRect,
  collisionBehavior,
  floatHeight,
  floatWidth,
  side,
  sideOffset,
  vh,
  vw,
}: {
  align: 'center' | 'end' | 'start';
  anchorRect: DOMRect | DOMRectReadOnly;
  boundaryRect: DOMRect | DOMRectReadOnly | null;
  collisionBehavior: 'dock' | 'flip';
  floatHeight: number;
  floatWidth: number;
  side: 'bottom' | 'left' | 'right' | 'top';
  sideOffset: number;
  vh: number;
  vw: number;
}) {
  let placedSide = side;
  let x = POPOVER_EDGE_PAD;
  let y = POPOVER_EDGE_PAD;

  if (side === 'bottom' || side === 'top') {
    const minX = boundaryRect
      ? Math.max(POPOVER_EDGE_PAD, boundaryRect.left + POPOVER_EDGE_PAD)
      : POPOVER_EDGE_PAD;
    const maxX = boundaryRect
      ? Math.min(vw - POPOVER_EDGE_PAD, boundaryRect.right - POPOVER_EDGE_PAD)
      : vw - POPOVER_EDGE_PAD;
    const rawX =
      align === 'start'
        ? anchorRect.left
        : align === 'end'
          ? anchorRect.right - floatWidth
          : anchorRect.left + (anchorRect.width - floatWidth) / 2;
    x = Math.min(Math.max(rawX, minX), Math.max(minX, maxX - floatWidth));

    const bottomY = anchorRect.bottom + sideOffset;
    const topY = anchorRect.top - sideOffset - floatHeight;

    if (side === 'bottom') {
      if (
        collisionBehavior === 'flip' &&
        floatHeight > 0 &&
        bottomY + floatHeight > vh - POPOVER_EDGE_PAD &&
        topY >= POPOVER_EDGE_PAD
      ) {
        placedSide = 'top';
        y = topY;
      } else {
        y = Math.min(
          Math.max(bottomY, POPOVER_EDGE_PAD),
          Math.max(POPOVER_EDGE_PAD, vh - POPOVER_EDGE_PAD - floatHeight)
        );
      }
    } else if (
      collisionBehavior === 'flip' &&
      floatHeight > 0 &&
      topY < POPOVER_EDGE_PAD &&
      bottomY + floatHeight <= vh - POPOVER_EDGE_PAD
    ) {
      placedSide = 'bottom';
      y = bottomY;
    } else {
      y = Math.min(
        Math.max(topY, POPOVER_EDGE_PAD),
        Math.max(POPOVER_EDGE_PAD, vh - POPOVER_EDGE_PAD - floatHeight)
      );
    }
  } else {
    const rightX = anchorRect.right + sideOffset;
    const leftX = anchorRect.left - sideOffset - floatWidth;

    if (side === 'right') {
      if (
        collisionBehavior === 'flip' &&
        floatWidth > 0 &&
        rightX + floatWidth > vw - POPOVER_EDGE_PAD &&
        leftX >= POPOVER_EDGE_PAD
      ) {
        placedSide = 'left';
        x = leftX;
      } else {
        x = Math.min(
          Math.max(rightX, POPOVER_EDGE_PAD),
          Math.max(POPOVER_EDGE_PAD, vw - POPOVER_EDGE_PAD - floatWidth)
        );
      }
    } else if (
      collisionBehavior === 'flip' &&
      floatWidth > 0 &&
      leftX < POPOVER_EDGE_PAD &&
      rightX + floatWidth <= vw - POPOVER_EDGE_PAD
    ) {
      placedSide = 'right';
      x = rightX;
    } else {
      x = Math.min(
        Math.max(leftX, POPOVER_EDGE_PAD),
        Math.max(POPOVER_EDGE_PAD, vw - POPOVER_EDGE_PAD - floatWidth)
      );
    }

    const rawY =
      align === 'start'
        ? anchorRect.top
        : align === 'end'
          ? anchorRect.bottom - floatHeight
          : anchorRect.top + (anchorRect.height - floatHeight) / 2;
    y = Math.min(
      Math.max(rawY, POPOVER_EDGE_PAD),
      Math.max(POPOVER_EDGE_PAD, vh - POPOVER_EDGE_PAD - floatHeight)
    );
  }

  return { placedSide, x: Math.round(x), y: Math.round(y) };
}

function FloatingPopoverContent({
  align = 'center',
  autoFocus = true,
  boundary,
  children,
  className,
  collisionBehavior = 'flip',
  onFinalFocus,
  side = 'bottom',
  sideOffset = 4,
  style,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onAbort'> & {
  align?: 'center' | 'end' | 'start';
  autoFocus?: boolean;
  boundary?: Element | null;
  collisionBehavior?: 'dock' | 'flip';
  onFinalFocus?: (event: Event) => void;
  side?: 'bottom' | 'left' | 'right' | 'top';
  sideOffset?: number;
}) {
  const ctx = React.useContext(FloatingPopoverContext);
  const wrapperRef = React.useRef<HTMLDivElement | null>(null);
  const [placedSide, setPlacedSide] = React.useState(side);
  const [portalRoot, setPortalRoot] = React.useState<
    Element | DocumentFragment | null
  >(null);

  React.useInsertionEffect(() => {
    ctx?.setOnFinalFocus(onFinalFocus);
  });

  useIsomorphicLayoutEffect(() => {
    if (!ctx?.open) {
      setPortalRoot(null);
      return;
    }
    const root =
      resolveOverlayPortalContainer(ctx.anchor) ??
      (typeof document === 'undefined' ? null : document.body);
    setPortalRoot(root);
  }, [ctx?.anchor, ctx?.open]);

  useIsomorphicLayoutEffect(() => {
    if (!ctx?.open || !portalRoot) return undefined;
    const wrapper = wrapperRef.current;
    const { anchor, setFloatingElement } = ctx;
    if (!wrapper || !anchor) return undefined;

    setFloatingElement(wrapper);
    const doc = anchor.ownerDocument;
    const win = doc.defaultView;

    const update = () => {
      if (!wrapper.isConnected || !anchor.isConnected) return;
      const anchorRect = anchor.getBoundingClientRect();
      const wrapRect = wrapper.getBoundingClientRect();
      const floatWidth = wrapRect.width || wrapper.offsetWidth;
      const floatHeight = wrapRect.height || wrapper.offsetHeight;
      const vw = doc.documentElement.clientWidth || win?.innerWidth || 1024;
      const vh = doc.documentElement.clientHeight || win?.innerHeight || 768;
      const boundaryRect = boundary?.isConnected
        ? boundary.getBoundingClientRect()
        : null;
      const pos = computeTablePopoverPosition({
        align,
        anchorRect,
        boundaryRect,
        collisionBehavior,
        floatHeight,
        floatWidth,
        side,
        sideOffset,
        vh,
        vw,
      });
      wrapper.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
      if (boundaryRect) {
        wrapper.style.setProperty(
          '--floating-popover-boundary-width',
          `${Math.max(0, Math.round(boundaryRect.width))}px`
        );
      }
      setPlacedSide((prev) =>
        prev === pos.placedSide ? prev : pos.placedSide
      );
    };

    update();

    const observer = createSharedResizeObserver(update);
    observer?.observe(anchor);
    observer?.observe(wrapper);
    win?.addEventListener('resize', update);
    doc.addEventListener('scroll', update, { capture: true, passive: true });

    return () => {
      observer?.disconnect();
      win?.removeEventListener('resize', update);
      doc.removeEventListener('scroll', update, { capture: true });
      setFloatingElement(null);
    };
  }, [align, boundary, collisionBehavior, ctx, portalRoot, side, sideOffset]);

  React.useEffect(() => {
    if (!autoFocus || !ctx?.open || !portalRoot || !wrapperRef.current) return;
    const first = wrapperRef.current.querySelector<HTMLElement>(
      '[role^="menuitem"]:not([disabled]), button:not([disabled])'
    );
    first?.focus({ preventScroll: true });
  }, [autoFocus, ctx?.open, portalRoot]);

  if (!ctx?.open || !portalRoot) return null;

  const isMenu = props.role === 'menu';

  return createPortal(
    <div
      ref={wrapperRef}
      data-slot={isMenu ? undefined : 'floating-popover'}
      data-table-popover-menu={isMenu ? 'true' : undefined}
      style={{
        left: 0,
        position: 'fixed',
        top: 0,
        zIndex: 50,
      }}
    >
      <div
        data-align={align}
        data-open=""
        data-side={placedSide}
        data-state="open"
        role={isMenu ? 'menu' : 'dialog'}
        tabIndex={isMenu ? undefined : -1}
        style={style}
        {...props}
        className={
          isMenu
            ? className
            : cn(
                'cn-popover-content z-50 w-72 outline-hidden transition-none',
                className
              )
        }
      >
        {children}
      </div>
    </div>,
    portalRoot
  );
}

type TableMenuContextValue = {
  close: () => void;
  closeAll: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
};

const TableMenuContext = React.createContext<TableMenuContextValue | null>(
  null
);

const TableRadioGroupContext = React.createContext<{
  onValueChange?: (value: string) => void;
  value?: string;
} | null>(null);

function Toolbar({
  className,
  onOverlayOpenChange,
  ref,
  ...props
}: React.ComponentProps<'div'> & {
  onOverlayOpenChange?: (open: boolean) => void;
}) {
  const [element, setElement] = React.useState<HTMLDivElement | null>(null);
  const rootRef = useComposedRef(ref, setElement);

  return (
    <ToolbarOverlayProvider
      element={element}
      onOpenChange={onOverlayOpenChange}
    >
      <div
        ref={rootRef}
        aria-orientation="horizontal"
        className={cn('relative flex select-none items-center', className)}
        role="toolbar"
        {...props}
      />
    </ToolbarOverlayProvider>
  );
}

function ToolbarButton({
  children,
  className,
  isDropdown,
  onKeyDown,
  onMouseDown,
  onPointerCancel,
  onPointerDown,
  pressed,
  tooltip,
  ...props
}: React.ComponentProps<'button'> & {
  isDropdown?: boolean;
  pressed?: boolean;
  tooltip?: React.ReactNode;
}) {
  const overlayButtonProps = useToolbarOverlayButtonProps({
    'aria-expanded': props['aria-expanded'],
    'aria-haspopup': props['aria-haspopup'],
    disabled: props.disabled,
    onKeyDown,
    onMouseDown,
    onPointerCancel,
    onPointerDown,
  });

  return (
    <button
      aria-label={typeof tooltip === 'string' ? tooltip : undefined}
      aria-pressed={pressed}
      className={cn(
        TABLE_TOGGLE_BASE_CLASS,
        TOOLBAR_DISABLED_CLASS,
        isDropdown && 'justify-between gap-1 pe-1',
        className
      )}
      data-state={pressed === undefined ? undefined : pressed ? 'on' : 'off'}
      title={typeof tooltip === 'string' ? tooltip : undefined}
      type="button"
      {...props}
      {...overlayButtonProps}
    >
      {isDropdown ? (
        <>
          <div className="flex flex-1 items-center gap-2 whitespace-nowrap">
            {children}
          </div>
          <ChevronDownIcon
            className="size-3.5 text-muted-foreground"
            data-icon=""
          />
        </>
      ) : (
        children
      )}
    </button>
  );
}

function DropdownMenu({
  children,
  defaultOpen = false,
  onOpenChange,
  open: openProp,
}: {
  children: React.ReactNode;
  defaultOpen?: boolean;
  modal?: boolean;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
}) {
  const parentMenu = React.useContext(TableMenuContext);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const controlled = openProp !== undefined;
  const open = openProp ?? uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!controlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange]
  );

  useToolbarOverlayHold(open);

  const value = React.useMemo<TableMenuContextValue>(
    () => ({
      close: () => setOpen(false),
      closeAll: () => {
        setOpen(false);
        parentMenu?.closeAll();
      },
      open,
      setOpen,
    }),
    [open, parentMenu, setOpen]
  );

  return (
    <TableMenuContext.Provider value={value}>
      <FloatingPopover modal={false} open={open} onOpenChange={setOpen}>
        {children}
      </FloatingPopover>
    </TableMenuContext.Provider>
  );
}

function DropdownMenuTrigger({
  children,
  tabIndex,
}: {
  children: React.ReactElement;
  tabIndex?: number;
}) {
  const menu = React.useContext(TableMenuContext);
  const child = children as React.ReactElement<{
    'aria-expanded'?: boolean;
    'aria-haspopup'?: React.AriaAttributes['aria-haspopup'];
    'data-slot'?: string;
    'data-state'?: string;
    onClick?: React.MouseEventHandler;
    onKeyDown?: React.KeyboardEventHandler;
    tabIndex?: number;
  }>;

  const element = React.cloneElement(child, {
    'aria-expanded': menu?.open,
    'aria-haspopup': 'menu',
    'data-slot': 'dropdown-menu-trigger',
    'data-state': menu?.open ? 'open' : 'closed',
    ...(tabIndex !== undefined ? { tabIndex } : {}),
    ...(tabIndex !== -1
      ? {
          onClick: (event: React.MouseEvent) => {
            child.props.onClick?.(event);
            if (!event.defaultPrevented) {
              menu?.setOpen(!menu.open);
            }
          },
          onKeyDown: (event: React.KeyboardEvent) => {
            child.props.onKeyDown?.(event);
            if (!event.defaultPrevented && event.key === 'ArrowDown') {
              event.preventDefault();
              menu?.setOpen(true);
            }
          },
        }
      : {}),
  });

  return <FloatingPopoverAnchor element={element} />;
}

function DropdownMenuPortal({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

function moveTableMenuFocus(
  container: HTMLElement,
  step: -1 | 1 | 'end' | 'start'
) {
  const items = Array.from(
    container.querySelectorAll<HTMLElement>(
      '[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])'
    )
  );

  if (items.length === 0) return;

  if (step === 'start') {
    items[0]?.focus({ preventScroll: true });
    return;
  }
  if (step === 'end') {
    items.at(-1)?.focus({ preventScroll: true });
    return;
  }

  const active = container.ownerDocument.activeElement as HTMLElement | null;
  const currentIndex = active ? items.indexOf(active) : -1;
  const nextIndex =
    currentIndex === -1
      ? step > 0
        ? 0
        : items.length - 1
      : (currentIndex + step + items.length) % items.length;

  items[nextIndex]?.focus({ preventScroll: true });
}

function DropdownMenuContent({
  align = 'start',
  children,
  className,
  onFinalFocus,
  onKeyDown,
  onMouseDown,
  side = 'bottom',
  sideOffset = 4,
  ...props
}: Omit<React.ComponentProps<typeof FloatingPopoverContent>, 'children'> & {
  children?: React.ReactNode;
}) {
  const menu = React.useContext(TableMenuContext);

  if (!menu?.open) return null;

  return (
    <FloatingPopoverContent
      align={align}
      className={cn(
        'z-50 max-h-[min(var(--available-height,320px),70dvh)] min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md',
        className
      )}
      data-slot="dropdown-menu-content"
      role="menu"
      side={side}
      sideOffset={sideOffset}
      onFinalFocus={onFinalFocus}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          moveTableMenuFocus(event.currentTarget, 1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          moveTableMenuFocus(event.currentTarget, -1);
        } else if (event.key === 'Home') {
          event.preventDefault();
          moveTableMenuFocus(event.currentTarget, 'start');
        } else if (event.key === 'End') {
          event.preventDefault();
          moveTableMenuFocus(event.currentTarget, 'end');
        }
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        onMouseDown?.(event);
      }}
      {...props}
    >
      {children}
    </FloatingPopoverContent>
  );
}

function DropdownMenuGroup({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className} data-slot="dropdown-menu-group" role="group">
      {children}
    </div>
  );
}

function DropdownMenuLabel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'px-2 py-1.5 text-xs font-medium text-muted-foreground',
        className
      )}
      data-slot="dropdown-menu-label"
    >
      {children}
    </div>
  );
}

function DropdownMenuSeparator({ className }: { className?: string }) {
  return (
    <hr
      className={cn('-mx-1 my-1 border-0 border-t border-border', className)}
      data-slot="dropdown-menu-separator"
    />
  );
}

function DropdownMenuItem({
  children,
  className,
  disabled,
  finalFocus,
  onClick,
  onSelect,
}: {
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  finalFocus?: () => void;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onSelect?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const menu = React.useContext(TableMenuContext);

  return (
    <button
      aria-disabled={disabled || undefined}
      className={cn(TABLE_MENU_ITEM_CLASS, className)}
      data-disabled={disabled ? '' : undefined}
      data-slot="dropdown-menu-item"
      disabled={disabled}
      role="menuitem"
      type="button"
      onClick={(event) => {
        if (disabled) return;
        onSelect?.(event);
        onClick?.(event);
        if (!event.defaultPrevented) {
          menu?.closeAll();
          finalFocus?.();
        }
      }}
    >
      {children}
    </button>
  );
}

function DropdownMenuCheckboxItem({
  checked,
  children,
  className,
  disabled,
  onCheckedChange,
}: {
  checked?: boolean;
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  onCheckedChange?: (checked: boolean) => void;
}) {
  const menu = React.useContext(TableMenuContext);

  return (
    <button
      aria-checked={Boolean(checked)}
      aria-disabled={disabled || undefined}
      className={cn(TABLE_MENU_ITEM_CLASS, 'ps-8', className)}
      data-disabled={disabled ? '' : undefined}
      data-slot="dropdown-menu-checkbox-item"
      disabled={disabled}
      role="menuitemcheckbox"
      type="button"
      onClick={() => {
        if (disabled) return;
        onCheckedChange?.(!checked);
        menu?.closeAll();
      }}
    >
      <span className="pointer-events-none absolute start-2 flex size-3.5 items-center justify-center">
        {checked && <CheckIcon className="size-3.5" />}
      </span>
      {children}
    </button>
  );
}

function DropdownMenuRadioGroup({
  children,
  onValueChange,
  value,
}: {
  children: React.ReactNode;
  onValueChange?: (value: string) => void;
  value?: string;
}) {
  const ctx = React.useMemo(
    () => ({ onValueChange, value }),
    [onValueChange, value]
  );

  return (
    <TableRadioGroupContext.Provider value={ctx}>
      <div data-slot="dropdown-menu-radio-group" role="group">
        {children}
      </div>
    </TableRadioGroupContext.Provider>
  );
}

function DropdownMenuRadioItem({
  children,
  className,
  disabled,
  value,
}: {
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  value: string;
}) {
  const group = React.useContext(TableRadioGroupContext);
  const menu = React.useContext(TableMenuContext);
  const selected = group?.value === value;

  return (
    <button
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      className={cn(TABLE_MENU_ITEM_CLASS, 'ps-8', className)}
      data-disabled={disabled ? '' : undefined}
      data-slot="dropdown-menu-radio-item"
      disabled={disabled}
      role="menuitemradio"
      type="button"
      onClick={() => {
        if (disabled) return;
        group?.onValueChange?.(value);
        menu?.closeAll();
      }}
    >
      <span className="pointer-events-none absolute start-2 flex size-3.5 items-center justify-center">
        {selected && <span className="size-1.5 rounded-full bg-current" />}
      </span>
      {children}
    </button>
  );
}

function DropdownMenuSub({ children }: { children: React.ReactNode }) {
  return <DropdownMenu modal={false}>{children}</DropdownMenu>;
}

function DropdownMenuSubTrigger({
  children,
  className,
  disabled,
}: {
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const menu = React.useContext(TableMenuContext);

  return (
    <DropdownMenuTrigger>
      <button
        aria-disabled={disabled || undefined}
        className={cn(TABLE_MENU_ITEM_CLASS, className)}
        data-disabled={disabled ? '' : undefined}
        data-slot="dropdown-menu-sub-trigger"
        disabled={disabled}
        role="menuitem"
        type="button"
        onKeyDown={(event) => {
          if (!disabled && event.key === 'ArrowRight') {
            event.preventDefault();
            menu?.setOpen(true);
          }
        }}
        onMouseEnter={() => {
          if (!disabled) menu?.setOpen(true);
        }}
      >
        {children}
        <ChevronRightIcon className="ms-auto size-4" />
      </button>
    </DropdownMenuTrigger>
  );
}

function DropdownMenuSubContent({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <DropdownMenuContent
      align="start"
      className={className}
      side="right"
      sideOffset={4}
    >
      {children}
    </DropdownMenuContent>
  );
}

function ColorDropdownMenuItems({
  className,
  colors,
  updateColor,
}: {
  colors: ReadonlyArray<{
    readonly isBrightColor: boolean;
    readonly name: string;
    readonly value: string;
  }>;
  updateColor: (color: string) => void;
  className?: string;
}) {
  const menu = React.useContext(TableMenuContext);

  return (
    <div
      aria-label="Colors"
      className={cn(
        'grid grid-cols-5 place-items-center gap-1.5 py-1',
        className
      )}
      data-slot="color-picker-swatches"
      role="listbox"
    >
      {colors.map(({ name, value }) => (
        <button
          key={`${name}-${value}`}
          aria-label={name}
          aria-selected={false}
          className="size-6 cursor-pointer rounded-md border border-foreground/15 transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          data-slot="color-picker-swatch-item"
          role="option"
          style={{ backgroundColor: value }}
          title={name}
          type="button"
          onClick={() => {
            updateColor(value);
            menu?.closeAll();
          }}
        />
      ))}
    </div>
  );
}

type TableSlotExtensionEntry = Readonly<{
  allowWrite?: (tableKey: NodeKey) => boolean;
  kind?: string;
  render?: (ctx: {
    readonly element?: ElementNode;
    readonly event?: React.DragEvent;
    readonly readOnly: boolean;
    readonly tableKey: NodeKey;
  }) => unknown;
}>;

function readTableSlotExtensions(
  editor: Editor,
  slotName: 'table.authored' | 'table.dnd' | 'table.lock' | 'table.toolbar'
): readonly TableSlotExtensionEntry[] {
  const entries = facet(editor, slotFacet).get(slotName);
  if (!entries || entries.length === 0) return [];
  const extensions: TableSlotExtensionEntry[] = [];
  for (const entry of entries) {
    if (entry.component && typeof entry.component === 'object') {
      extensions.push(entry.component);
    }
  }
  return extensions;
}

function startTableRowDrag(
  editor: Editor,
  event: React.DragEvent,
  element: ElementNode
) {
  for (const ext of readTableSlotExtensions(editor, 'table.dnd')) {
    if (typeof ext.render === 'function') {
      const handled = ext.render({
        element,
        event,
        readOnly: editor.state.readOnly,
        tableKey: editor.key(element),
      });
      if (handled !== false) return;
    }
  }

  if (!hasEditorDrag(editor)) return;

  const drag = startEditorDrag(editor, event.nativeEvent, {
    node: element,
  }) as {
    readonly origin: { readonly x: number; readonly y: number };
    readonly previews: readonly HTMLElement[];
  } | null;

  if (!drag) {
    event.preventDefault();
    return;
  }

  const doc = event.currentTarget.ownerDocument;
  const rect = resolveDOMNode(editor, element)?.getBoundingClientRect();
  const image = doc.createElement('div');
  image.style.cssText = `position:fixed;pointer-events:none;left:${rect?.left ?? 0}px;top:${rect?.top ?? 0}px;width:${rect?.width ?? 0}px;`;
  image.className = 'flow-root opacity-50';
  image.append(...drag.previews.slice(0, 3));
  doc.body.append(image);
  event.dataTransfer?.setDragImage(image, drag.origin.x, drag.origin.y);
  const view = doc.defaultView;
  if (view) {
    view.requestAnimationFrame(() => image.remove());
  } else {
    image.remove();
  }
}

/**
 * Turns off the generic column sort and CSV copy for tables whose host owns
 * row order and export, such as formula ledgers where sorting would rewrite
 * cell references.
 */
export const TableDataToolsContext = React.createContext({
  csv: true,
  sort: true,
});

const splitTableChildren = (
  children: React.ReactNode,
  repeatHeaderRows: number
): { body: React.ReactNode; header: React.ReactNode } | null => {
  if (repeatHeaderRows <= 0) return null;

  if (Array.isArray(children) && Array.isArray(children[0])) {
    const [rowNodes, ...trailing] = children;

    if (rowNodes.length <= repeatHeaderRows) return null;

    return {
      body: [rowNodes.slice(repeatHeaderRows), ...trailing],
      header: rowNodes.slice(0, repeatHeaderRows),
    };
  }

  const flat = React.Children.toArray(children);

  if (flat.length <= repeatHeaderRows) return null;

  return {
    body: flat.slice(repeatHeaderRows),
    header: flat.slice(0, repeatHeaderRows),
  };
};

const ROW_DRAG_HANDLE_ICON = <GripVertical />;
const ROW_NO_CONTROLS_CLASS =
  'group/row [&[style*="--tableRowMinHeight"]]:h-(--tableRowMinHeight) md:[@media(hover:hover)]:[&:hover>td>.editor-row-drag-handle]:opacity-100 data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0 data-editor-dragging:opacity-50';
const ROW_HANDLE_SLOT_STYLE: React.CSSProperties = { visibility: 'hidden' };

const ROW_DRAG_HANDLE_CLASS = cn(
  TABLE_OUTLINE_HANDLE_BASE_CLASS,
  '-translate-y-1/2 absolute top-1/2 start-0 h-6 w-4 overflow-hidden p-0 text-muted-foreground has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0 cursor-grab active:cursor-grabbing editor-row-drag-handle pointer-events-none opacity-0 transition-[opacity,background-color,border-color,color] duration-100 focus-visible:pointer-events-auto focus-visible:opacity-100 aria-expanded:pointer-events-auto md:[@media(hover:hover)]:pointer-events-auto',
  'aria-expanded:border-editor-primary! aria-expanded:bg-editor-primary! aria-expanded:text-primary-foreground! aria-expanded:opacity-100 aria-expanded:hover:bg-editor-primary! aria-expanded:hover:text-primary-foreground!',
  'data-[table-row-selected=true]:border-editor-primary! data-[table-row-selected=true]:bg-editor-primary! data-[table-row-selected=true]:text-primary-foreground! data-[table-row-selected=true]:opacity-100 data-[table-row-selected=true]:hover:bg-editor-primary! data-[table-row-selected=true]:hover:text-primary-foreground!',
  'group-data-[table-row-selected=true]/row:border-editor-primary! group-data-[table-row-selected=true]/row:bg-editor-primary! group-data-[table-row-selected=true]/row:text-primary-foreground! group-data-[table-row-selected=true]/row:opacity-100 group-data-[table-row-selected=true]/row:hover:bg-editor-primary! group-data-[table-row-selected=true]/row:hover:text-primary-foreground!'
);

const CELL_SELECTION_OUTLINE_CLASS =
  "data-[table-cell-selected=true]:before:z-10 data-[table-cell-selected=true]:before:bg-editor-primary/8 data-[table-cell-selection-edges]:after:pointer-events-none data-[table-cell-selection-edges]:after:absolute data-[table-cell-selection-edges]:after:inset-0 data-[table-cell-selection-edges]:after:z-25 data-[table-cell-selection-edges]:after:box-border data-[table-cell-selection-edges]:after:border-editor-primary data-[table-cell-selection-edges]:after:content-[''] data-[table-cell-selection-edges~=top]:after:border-t-2 data-[table-cell-selection-edges~=bottom]:after:border-b-2 data-[table-cell-selection-edges~=start]:after:border-s-2 data-[table-cell-selection-edges~=end]:after:border-e-2";
const CELL_STANDARD_EDGE_NO_CONTROLS =
  'group-first/row:before:border-t group-first/row:before:border-t-border first:before:border-s first:before:border-s-border';

const CELL_PASSIVE_BASE_CLASS = `relative box-border h-full min-w-0 overflow-hidden border-none px-2 py-2 md:px-3 wrap-break-word [&>[data-editor-node="element"].py-1]:py-0 [&>[data-widget-content]>[data-editor-node="element"].py-1]:py-0 before:pointer-events-none before:inset-0 before:size-full before:absolute before:box-border before:select-none before:content-[''] group-data-[editor-page-break-start=true]/row:before:border-t group-data-[editor-page-break-start=true]/row:before:border-t-border ${CELL_SELECTION_OUTLINE_CLASS}`;
const CELL_PASSIVE_NORMAL_CLASS = `${CELL_PASSIVE_BASE_CLASS} align-top bg-transparent before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;
const CELL_PASSIVE_HEADER_CLASS = `${CELL_PASSIVE_BASE_CLASS} align-top bg-muted/50 text-start font-semibold *:m-0 before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;

const TABLE_CORNER_RADIUS_CLASS =
  '[&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:before:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:after:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:rounded-se-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:before:rounded-se-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:after:rounded-se-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):first-child]:rounded-es-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):first-child]:before:rounded-es-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):first-child]:after:rounded-es-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):last-child]:rounded-ee-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):last-child]:before:rounded-ee-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):last-child]:after:rounded-ee-md';

const TABLE_PASSIVE_CONTAINER_BASE_CLASS = `-ms-4 ${TABLE_CORNER_RADIUS_CLASS} [&_thead+tbody>tr:first-child:not([data-editor-page-break-start=true])>:is(td,th)]:before:border-t-0 data-[table-density=compact]:[&_:is(td,th)]:px-2.5 data-[table-density=compact]:[&_:is(td,th)]:py-1 data-[table-density=compact]:[&_:is(td,th)]:text-[13px] data-[table-striped=true]:[&_tbody_tr:not([data-editor-page-gap-row=true]):nth-child(even)_td:not([style*="--cellBackground"])]:bg-muted/30 data-[table-sticky-header=true]:[&_[data-table-scroll]]:max-h-[480px] data-[table-sticky-header=true]:[&_[data-table-scroll]]:overflow-y-auto data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_[data-table-scroll]]:max-h-none data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_[data-table-scroll]]:overflow-y-visible data-[table-sticky-header=true]:print:[&_[data-table-scroll]]:max-h-none data-[table-sticky-header=true]:print:[&_[data-table-scroll]]:overflow-y-visible data-[table-sticky-header=true]:[&_th]:sticky data-[table-sticky-header=true]:[&_th]:top-0 data-[table-sticky-header=true]:[&_th]:z-30 data-[table-sticky-header=true]:[&_th]:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_th]:static data-[table-sticky-header=true]:print:[&_th]:static data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:sticky data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:start-0 data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:z-25 data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:shadow-[inset_-1px_0_0_var(--border)] data-[table-sticky-column=true]:rtl:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:shadow-[inset_1px_0_0_var(--border)] data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>td:first-child:not([style*="--cellBackground"])]:bg-background data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>th:first-child:not([style*="--cellBackground"])]:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] data-[table-border-style=none]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-border/40 data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-dashed data-[table-border-style=horizontal]:[&_:is(td,th)]:before:border-x-transparent data-[table-border-style=outer]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=outer]:[&_table]:rounded-md data-[table-border-style=outer]:[&_table]:border data-[table-border-style=outer]:[&_table]:border-border data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node-key]]:before:z-10 data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint) data-[editor-selection-mode~=node]:[&_:is(td,th)[data-editor-node-key]]:before:z-10 data-[editor-selection-mode~=node]:[&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint) data-[table-expanded-selection=true]:selection:bg-transparent data-[table-expanded-selection=true]:selection:text-current data-[multi-row-selection=true]:[&_.editor-row-drag-handle:not([aria-expanded=true])]:hidden`;

const TABLE_LAYOUT_DEFAULT_CLASS = 'md:-me-7 [[data-readonly=true]_&]:md:me-0';

const TABLE_LAYOUT_WIDE_CLASS =
  'md:-ms-14 md:-me-17 lg:-ms-20 lg:-me-23 [[data-readonly=true]_&]:md:-me-10 [[data-readonly=true]_&]:lg:-me-16';

const TABLE_LAYOUT_FULL_CLASS =
  'md:-ms-20 md:-me-23 lg:-ms-32 lg:-me-35 [[data-readonly=true]_&]:md:-me-16 [[data-readonly=true]_&]:lg:-me-28';

const TABLE_PASSIVE_SCROLL_FRAME_CLASS =
  "relative min-w-0 before:pointer-events-none before:absolute before:top-5 before:bottom-7 before:start-0 before:z-30 before:w-8 before:bg-gradient-to-r before:from-background before:via-background/80 before:to-transparent before:shadow-[inset_8px_0_10px_-8px_rgb(0_0_0/0.12)] dark:before:shadow-[inset_8px_0_10px_-8px_rgb(0_0_0/0.4)] rtl:before:bg-gradient-to-l rtl:before:shadow-[inset_-8px_0_10px_-8px_rgb(0_0_0/0.12)] before:opacity-0 before:transition-opacity before:duration-150 before:[mask-image:var(--table-scroll-fade-mask,none)] before:content-[''] data-[table-scroll-start=true]:before:opacity-100 print:before:hidden after:pointer-events-none after:absolute after:top-5 after:bottom-7 after:end-0 after:z-30 after:w-8 after:bg-gradient-to-l after:from-background after:via-background/80 after:to-transparent after:shadow-[inset_-8px_0_10px_-8px_rgb(0_0_0/0.12)] dark:after:shadow-[inset_-8px_0_10px_-8px_rgb(0_0_0/0.4)] rtl:after:bg-gradient-to-r rtl:after:shadow-[inset_8px_0_10px_-8px_rgb(0_0_0/0.12)] after:opacity-0 after:transition-opacity after:duration-150 after:[mask-image:var(--table-scroll-fade-mask,none)] after:content-[''] data-[table-scroll-end=true]:after:opacity-100 print:after:hidden";

const TABLE_PASSIVE_SCROLL_CLASS =
  'w-full max-w-full overflow-x-auto pt-5 pb-7 md:pe-7 [[data-readonly=true]_&]:md:pe-0';

const TABLE_PASSIVE_WRAPPER_CLASS =
  'group/table relative w-full data-[table-fit-width=true]:w-fit ps-4 [&:active_[data-table-resize-handle]:not(:active)]:cursor-text [&:is(:hover,[data-table-hovered])_[data-table-extend-bar]]:opacity-100 md:[@media(hover:hover)]:[&:is(:hover,[data-table-hovered])_[data-table-overlay]_:is([data-table-column-handle],[data-table-insert-line])]:opacity-100';

const LOCKED_CELL_ICON_CLASS =
  'pe-6 md:pe-6 bg-[url("data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%2212%22%20height=%2212%22%20viewBox=%220%200%2024%2024%22%20fill=%22none%22%20stroke=%22%23b45309%22%20stroke-opacity=%220.68%22%20stroke-width=%222.2%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22%3E%3Crect%20width=%2218%22%20height=%2211%22%20x=%223%22%20y=%2211%22%20rx=%222%22%20ry=%222%22/%3E%3Cpath%20d=%22M7%2011V7a5%205%200%200%201%2010%200v4%22/%3E%3C/svg%3E")] bg-[length:12px_12px] bg-[position:right_4px_top_4px] rtl:bg-[position:left_4px_top_4px] bg-no-repeat';

const TABLE_TOOLBAR_BUTTON_CLASS =
  'size-10 min-h-10 min-w-10 touch-manipulation px-0 md:size-auto md:h-7 md:min-h-0 md:min-w-7 md:px-2.5 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:px-0';

const TABLE_TOOLBAR_DROPDOWN_BUTTON_CLASS =
  'h-10 min-h-10 min-w-10 touch-manipulation px-2 md:h-7 md:min-h-0 md:min-w-7 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 pointer-coarse:px-2';

const TABLE_TOOLBAR_GROUP_CLASS =
  'items-center [&>div]:gap-0.5 md:[&>div]:gap-0 pointer-coarse:[&>div]:gap-0.5';

const TABLE_TOOLBAR_ANCHOR_ELEMENT = (
  <div
    className="pointer-events-none absolute start-4 end-0 top-0 bottom-0 md:[@media(hover:hover)]:-top-3"
    contentEditable={false}
    data-editor-root-chrome-ignore="true"
  />
);

const TABLE_TOOLBAR_DOCKED_ANCHOR_ELEMENT = (
  <div
    className="pointer-events-none absolute start-4 end-0 top-0 bottom-0"
    contentEditable={false}
    data-editor-root-chrome-ignore="true"
  />
);

const TABLE_TOOLBAR_DOCKED_OPEN_ANCHOR_ELEMENT = (
  <div
    className="pointer-events-none absolute start-4 end-0 top-0 bottom-0"
    contentEditable={false}
    data-editor-root-chrome-ignore="true"
    data-table-bottom-toolbar-open="true"
  />
);

function TableFloatingToolbarBase({
  authoredPreview,
  children,
  handleMenuOpen = false,
  onOwnedOverlayOpenChange,
  selected,
  selectedCellCount,
  tableNodeKey,
  wrapperEl,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  authoredPreview: boolean;
  handleMenuOpen?: boolean;
  onOwnedOverlayOpenChange?: (open: boolean) => void;
  selected: boolean;
  selectedCellCount: number;
  tableNodeKey: NodeKey;
  wrapperEl?: HTMLDivElement | null;
}) {
  const isNodeSelection = useEditorSelector(
    (current) => selectionGet(current)?.kind === 'node'
  );
  const [menuOverlayOpen, setMenuOverlayOpen] = React.useState(false);
  const isInTable =
    !authoredPreview &&
    (selected || selectedCellCount > 0) &&
    (!isNodeSelection || menuOverlayOpen);
  const { dismiss, dismissed, isInsideTarget } =
    useTableToolbarDismissal(tableNodeKey);
  const {
    barRef,
    onOverlayOpenChange,
    open: hasToolbarAccess,
    ownedOverlayOpen,
  } = useFloatingToolbarVisibility({
    active: isInTable && !handleMenuOpen && !dismissed,
    allowReadOnly: true,
    focusMode: 'focused',
  });
  // Touch docks the keyboard toolbar at the viewport bottom, so the table toolbar sits above the table instead of stacking on it.
  const touch = useCoarsePointer(wrapperEl?.ownerDocument);
  const resolvedSide = touch ? 'top' : (props.side ?? 'bottom');
  const dockOnOverflow = !touch && resolvedSide === 'bottom';
  const boundary =
    props.boundary ??
    wrapperEl?.closest<HTMLElement>('[data-slot="editor-container"]') ??
    undefined;
  const { isOpen, showContent, singleCell } = useTableFloatingToolbar({
    barRef,
    handleMenuOpen,
    hasToolbarAccess,
    ownedOverlayOpen,
    selected,
    selectedCellCount,
    tableNodeKey,
  });

  const handleOverlayOpenChange = React.useCallback(
    (open: boolean) => {
      setMenuOverlayOpen(open);
      onOverlayOpenChange(open);
      onOwnedOverlayOpenChange?.(open);
    },
    [onOverlayOpenChange, onOwnedOverlayOpenChange]
  );

  React.useEffect(
    () => () => onOwnedOverlayOpenChange?.(false),
    [onOwnedOverlayOpenChange]
  );

  React.useEffect(() => {
    if (!wrapperEl) return undefined;
    if (isOpen) {
      wrapperEl.setAttribute('data-table-toolbar-open', 'true');
    } else {
      wrapperEl.removeAttribute('data-table-toolbar-open');
    }

    return () => {
      wrapperEl.removeAttribute('data-table-toolbar-open');
    };
  }, [isOpen, wrapperEl]);
  return (
    <>
      {children}
      <FloatingPopover
        isInside={isInsideTarget}
        modal={false}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) dismiss();
        }}
        open={isOpen}
      >
        <FloatingPopoverAnchor
          element={
            dockOnOverflow
              ? isOpen
                ? TABLE_TOOLBAR_DOCKED_OPEN_ANCHOR_ELEMENT
                : TABLE_TOOLBAR_DOCKED_ANCHOR_ELEMENT
              : TABLE_TOOLBAR_ANCHOR_ELEMENT
          }
        />
        {showContent && (
          <TableFloatingToolbarContent
            {...props}
            barRef={barRef}
            boundary={boundary}
            collisionBehavior={
              dockOnOverflow ? 'dock' : props.collisionBehavior
            }
            onOverlayOpenChange={handleOverlayOpenChange}
            side={resolvedSide}
            singleCell={singleCell}
            tableNodeKey={tableNodeKey}
          />
        )}
      </FloatingPopover>
    </>
  );
}

const ALIGN_ITEMS = [
  { icon: <AlignLeftIcon />, label: 'Left', value: 'left' },
  { icon: <AlignCenterIcon />, label: 'Center', value: 'center' },
  { icon: <AlignRightIcon />, label: 'Right', value: 'right' },
  { icon: <AlignJustifyIcon />, label: 'Justify', value: 'justify' },
] as const;

function setTableSelectionTextAlign(editor: Editor, align: string | undefined) {
  const sel = selectionGet(editor);
  if (!sel) return;
  const root = selectionRoot(sel);
  const lockPort = editor.getPort(LockPolicyPort);
  const props =
    align === undefined
      ? { align: undefined, textAlign: undefined }
      : { textAlign: align };
  editor.update((tx) => {
    for (const [, path] of nodesBlocks(tx, { at: sel, mode: 'lowest', root })) {
      if (lockPort?.isPathLocked(path, root)) continue;
      nodesSet(tx, props, { at: path, root });
    }
  });
}

function TableMultiCellFormattingGroup() {
  const editor = useEditor();
  const hasBold = hasPlugin(editor, BoldPlugin);
  const hasItalic = hasPlugin(editor, ItalicPlugin);
  const hasUnderline = hasPlugin(editor, UnderlinePlugin);
  const hasAlign = hasPlugin(editor, 'textAlign');
  const { boldActive, italicActive, underlineActive } = useEditorSelector(
    (innerEditor) => ({
      boldActive:
        hasPlugin(innerEditor, BoldPlugin) && boldIsActive(innerEditor),
      italicActive:
        hasPlugin(innerEditor, ItalicPlugin) && italicIsActive(innerEditor),
      underlineActive:
        hasPlugin(innerEditor, UnderlinePlugin) &&
        underlineIsActive(innerEditor),
    }),
    {
      equalityFn: (a, b) =>
        a.boldActive === b.boldActive &&
        a.italicActive === b.italicActive &&
        a.underlineActive === b.underlineActive,
    }
  );
  const alignValue = useSelectionFragmentProp({
    getProp: (node) =>
      isElementNode(node) ? (node.textAlign ?? 'default') : undefined,
  });

  if (!hasBold && !hasItalic && !hasUnderline && !hasAlign) return null;

  const currentAlign =
    ALIGN_ITEMS.find((item) => item.value === alignValue) ?? ALIGN_ITEMS[0];

  return (
    <ToolbarGroup className={TABLE_TOOLBAR_GROUP_CLASS}>
      {hasBold && (
        <ToolbarButton
          className={TABLE_TOOLBAR_BUTTON_CLASS}
          pressed={boldActive}
          tooltip="Bold"
          onClick={() => {
            boldToggle(editor);
            focusEditor(editor);
          }}
        >
          <BoldIcon />
        </ToolbarButton>
      )}
      {hasItalic && (
        <ToolbarButton
          className={TABLE_TOOLBAR_BUTTON_CLASS}
          pressed={italicActive}
          tooltip="Italic"
          onClick={() => {
            italicToggle(editor);
            focusEditor(editor);
          }}
        >
          <ItalicIcon />
        </ToolbarButton>
      )}
      {hasUnderline && (
        <ToolbarButton
          className={TABLE_TOOLBAR_BUTTON_CLASS}
          pressed={underlineActive}
          tooltip="Underline"
          onClick={() => {
            underlineToggle(editor);
            focusEditor(editor);
          }}
        >
          <UnderlineIcon />
        </ToolbarButton>
      )}
      {hasAlign && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <ToolbarButton
              className={TABLE_TOOLBAR_DROPDOWN_BUTTON_CLASS}
              tooltip="Align"
              isDropdown
            >
              {currentAlign.icon}
            </ToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="start"
              onFinalFocus={(event) => {
                event.preventDefault();
                focusEditor(editor);
              }}
            >
              <DropdownMenuRadioGroup
                value={typeof alignValue === 'string' ? alignValue : ''}
                onValueChange={(nextValue) => {
                  if (nextValue === 'default') {
                    setTableSelectionTextAlign(editor, undefined);
                    return;
                  }
                  const match = ALIGN_ITEMS.find(
                    (item) => item.value === nextValue
                  );

                  if (match) setTableSelectionTextAlign(editor, match.value);
                }}
              >
                <DropdownMenuRadioItem value="default">
                  Default
                </DropdownMenuRadioItem>
                {ALIGN_ITEMS.map((item) => (
                  <DropdownMenuRadioItem key={item.value} value={item.value}>
                    {item.icon}
                    {item.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      )}
    </ToolbarGroup>
  );
}

function TableCellLockButton({ tableNodeKey }: { tableNodeKey: NodeKey }) {
  const editor = useEditor();
  const lockKeys = hasPlugin(editor, 'lock')
    ? pluginShortcuts(editor, 'lock').toggle?.keys
    : undefined;
  const snapshot = useEditorSelector(
    (current) => {
      const selection = tableSelection(current);

      if (
        !hasPlugin(current, 'lock') ||
        !selection ||
        selection.tableKey !== tableNodeKey ||
        selection.cells.length === 0
      ) {
        return null;
      }

      // Whole-table NodeSelection targets the table itself, not individual cells.
      const selectedNodes = selectionNodeEntries(current);

      if (selectedNodes.some(([node]) => current.key(node) === tableNodeKey)) {
        return null;
      }

      const eligibleKeys: NodeKey[] = [];
      let inheritedCount = 0;

      for (const [cell] of selection.cells) {
        const key = current.key(cell);

        if (!key) continue;

        if (isOwnLocked(current, key) || !plateIsLocked(current, key)) {
          eligibleKeys.push(key);
        } else {
          inheritedCount += 1;
        }
      }
      const authoredIntent = hasPlugin(current, 'authored')
        ? (current.getPort(AuthoredPolicyPort)?.getMode?.() ?? null)
        : null;

      if (eligibleKeys.length === 0) {
        return {
          allOwnLocked: false,
          authoredIntent,
          eligibleKeys,
          inherited: inheritedCount > 0,
          readOnly: current.state.readOnly,
        };
      }

      const allOwnLocked = eligibleKeys.every((key) =>
        isOwnLocked(current, key)
      );

      return {
        allOwnLocked,
        authoredIntent,
        eligibleKeys,
        inherited: false,
        readOnly: current.state.readOnly,
      };
    },
    {
      dependsOn: [
        'configuration',
        'properties',
        'structure',
        'selection',
        'replace',
        'readOnly',
        'authored',
      ],
      equalityFn: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.allOwnLocked === right.allOwnLocked &&
          left.authoredIntent === right.authoredIntent &&
          left.inherited === right.inherited &&
          left.readOnly === right.readOnly &&
          left.eligibleKeys.length === right.eligibleKeys.length &&
          left.eligibleKeys.every(
            (key, index) => key === right.eligibleKeys[index]
          )),
    }
  );

  // Run dry-run admission only when the cell-lock snapshot changes, not on
  // every keystroke inside the same cell.
  const canToggle = React.useMemo(() => {
    if (
      !snapshot ||
      snapshot.inherited ||
      snapshot.readOnly ||
      snapshot.eligibleKeys.length === 0
    ) {
      return false;
    }

    return editor.can((tx) => {
      for (const key of snapshot.eligibleKeys) {
        if (snapshot.allOwnLocked) unlockNodes(tx, { at: key });
        else lockNodes(tx, { at: key });
      }
    });
  }, [editor, snapshot]);

  const disabled = !snapshot || snapshot.inherited || !canToggle;
  const lockShortcut = useFormatShortcut()(disabled ? undefined : lockKeys);

  if (!snapshot) return null;

  const isMulti = snapshot.eligibleKeys.length > 1;
  const baseLabel = snapshot.inherited
    ? 'Locked by parent'
    : snapshot.allOwnLocked
      ? isMulti
        ? 'Unlock cells'
        : 'Unlock cell'
      : isMulti
        ? 'Lock cells'
        : 'Lock cell';
  const tooltip = lockShortcut
    ? `${baseLabel} (${lockShortcut.label})`
    : baseLabel;

  return (
    <ToolbarButton
      aria-keyshortcuts={lockShortcut?.ariaKeyShortcuts}
      aria-label={baseLabel}
      className={TABLE_TOOLBAR_BUTTON_CLASS}
      disabled={disabled}
      pressed={snapshot.allOwnLocked}
      tooltip={tooltip}
      onClick={() => {
        if (disabled || snapshot.eligibleKeys.length === 0) return;

        editor.update((tx) => {
          for (const key of snapshot.eligibleKeys) {
            if (snapshot.allOwnLocked) unlockNodes(tx, { at: key });
            else lockNodes(tx, { at: key });
          }
        });
        focusEditor(editor);
      }}
    >
      {snapshot.allOwnLocked ? <LockOpenIcon /> : <LockIcon />}
    </ToolbarButton>
  );
}

function TableFloatingToolbarContent({
  barRef,
  onOverlayOpenChange,
  singleCell = false,
  tableNodeKey,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  barRef: React.RefObject<HTMLDivElement | null>;
  onOverlayOpenChange: (open: boolean) => void;
  singleCell?: boolean;
  tableNodeKey: NodeKey;
}) {
  const editor = useEditor();
  const toolbar = useTableToolbarState({ singleCell, tableNodeKey });
  const [scrollElement, setScrollElement] =
    React.useState<HTMLDivElement | null>(null);
  const toolbarRef = useComposedRef(barRef, setScrollElement);
  const scrollFades = useHorizontalScrollFades(scrollElement);

  if (!toolbar.element) return null;

  const { element, lockState, rtl, runSingleCellAction } = toolbar;

  return (
    <FloatingPopoverContent
      autoFocus={false}
      className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
      contentEditable={false}
      sideOffset={8}
      {...props}
    >
      <div className="relative flex w-auto max-w-[min(calc(100vw-2rem),var(--floating-popover-boundary-width,100vw))] items-center overflow-hidden rounded-md border bg-popover shadow-md sm:max-w-[min(80vw,var(--floating-popover-boundary-width,80vw))] print:hidden">
        <Toolbar
          ref={toolbarRef}
          className="no-scrollbar flex w-auto max-w-full flex-row overflow-x-auto p-1"
          contentEditable={false}
          onOverlayOpenChange={onOverlayOpenChange}
        >
          {!singleCell && !lockState.selectionContentLocked && (
            <TableMultiCellFormattingGroup />
          )}
          <ToolbarGroup className={TABLE_TOOLBAR_GROUP_CLASS}>
            {toolbar.canFormatCell && (
              <ColorDropdownMenu tooltip="Background color">
                <PaintBucketIcon />
              </ColorDropdownMenu>
            )}
            {toolbar.canMerge && (
              <ToolbarButton
                className={TABLE_TOOLBAR_BUTTON_CLASS}
                onClick={() => {
                  tableMerge(editor);
                  focusEditor(editor);
                }}
                tooltip="Merge cells"
              >
                <CombineIcon />
              </ToolbarButton>
            )}
            {toolbar.canUnmerge && (
              <ToolbarButton
                className={TABLE_TOOLBAR_BUTTON_CLASS}
                onClick={() => {
                  tableSplit(editor);
                  focusEditor(editor);
                }}
                tooltip="Unmerge cells"
              >
                <UngroupIcon />
              </ToolbarButton>
            )}
            {toolbar.canSplitCell && (
              <TableSplitCellDropdownMenu
                columnsLocked={!toolbar.canSplitColumns}
                rowsLocked={!toolbar.canSplitRows}
              />
            )}

            {toolbar.canFormatCell && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger>
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    tooltip="Cell borders"
                  >
                    <Grid2X2Icon />
                  </ToolbarButton>
                </DropdownMenuTrigger>

                <DropdownMenuPortal>
                  <TableBordersDropdownMenuContent
                    lockState={lockState}
                    rtl={rtl}
                  />
                </DropdownMenuPortal>
              </DropdownMenu>
            )}

            {toolbar.canFormatCell && <TableVerticalAlignDropdownMenu />}

            {!singleCell && !lockState.selectionContentLocked && (
              <ToolbarButton
                className={TABLE_TOOLBAR_BUTTON_CLASS}
                onClick={() => {
                  tableClearCells(editor);
                  focusEditor(editor);
                }}
                tooltip="Clear cells"
              >
                <EraserIcon />
              </ToolbarButton>
            )}

            {singleCell && toolbar.canDeleteTable && (
              <ToolbarGroup className={TABLE_TOOLBAR_GROUP_CLASS}>
                <ToolbarButton
                  className={TABLE_TOOLBAR_BUTTON_CLASS}
                  onClick={() => {
                    runSingleCellAction(() => {
                      tableRemove(editor, { at: element });
                    });
                  }}
                  tooltip="Delete table"
                >
                  <Trash2Icon />
                </ToolbarButton>
              </ToolbarGroup>
            )}
          </ToolbarGroup>

          {singleCell &&
            (toolbar.canInsertRowBefore ||
              toolbar.canInsertRowAfter ||
              toolbar.canDeleteRow) && (
              <ToolbarGroup className={TABLE_TOOLBAR_GROUP_CLASS}>
                {toolbar.canInsertRowBefore && (
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    onClick={() => {
                      runSingleCellAction(() => {
                        tableInsertRow(editor, { before: true });
                      });
                    }}
                    tooltip="Insert row before"
                  >
                    <ArrowUp />
                  </ToolbarButton>
                )}
                {toolbar.canInsertRowAfter && (
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    onClick={() => {
                      runSingleCellAction(() => {
                        tableInsertRow(editor);
                      });
                    }}
                    tooltip="Insert row after"
                  >
                    <ArrowDown />
                  </ToolbarButton>
                )}
                {toolbar.canDeleteRow && (
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    onClick={() => {
                      runSingleCellAction(() => {
                        tableRemoveRow(editor);
                      });
                    }}
                    tooltip="Delete row"
                  >
                    <XIcon />
                  </ToolbarButton>
                )}
              </ToolbarGroup>
            )}

          {singleCell &&
            (toolbar.canInsertColBefore ||
              toolbar.canInsertColAfter ||
              toolbar.canDeleteCol) && (
              <ToolbarGroup className={TABLE_TOOLBAR_GROUP_CLASS}>
                {toolbar.canInsertColBefore && (
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    onClick={() => {
                      runSingleCellAction(() => {
                        tableInsertColumn(editor, { before: true });
                      });
                    }}
                    tooltip="Insert column before"
                  >
                    {rtl ? <ArrowRight /> : <ArrowLeft />}
                  </ToolbarButton>
                )}
                {toolbar.canInsertColAfter && (
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    onClick={() => {
                      runSingleCellAction(() => {
                        tableInsertColumn(editor);
                      });
                    }}
                    tooltip="Insert column after"
                  >
                    {rtl ? <ArrowLeft /> : <ArrowRight />}
                  </ToolbarButton>
                )}
                {toolbar.canDeleteCol && (
                  <ToolbarButton
                    className={TABLE_TOOLBAR_BUTTON_CLASS}
                    onClick={() => {
                      runSingleCellAction(() => {
                        tableRemoveColumn(editor);
                      });
                    }}
                    tooltip="Delete column"
                  >
                    <XIcon />
                  </ToolbarButton>
                )}
              </ToolbarGroup>
            )}

          <ToolbarGroup className={TABLE_TOOLBAR_GROUP_CLASS}>
            {hasPlugin(editor, 'lock') && !toolbar.isDisabled && (
              <TableCellLockButton tableNodeKey={tableNodeKey} />
            )}
            {readTableSlotExtensions(editor, 'table.toolbar').map(
              (ext, index) =>
                typeof ext.render === 'function' ? (
                  <React.Fragment key={index}>
                    {
                      ext.render({
                        readOnly: editor.state.readOnly,
                        tableKey: tableNodeKey,
                      }) as React.ReactNode
                    }
                  </React.Fragment>
                ) : null
            )}
            <TableOptionsDropdownMenu
              copied={toolbar.copied}
              copy={toolbar.copy}
              element={element}
              gridLocked={toolbar.gridLocked || lockState.tableLocked}
            />
          </ToolbarGroup>
        </Toolbar>
        {scrollFades.left && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-7 bg-linear-to-r from-popover via-popover/85 to-transparent"
            data-table-toolbar-fade="left"
          />
        )}
        {scrollFades.right && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-7 bg-linear-to-l from-popover via-popover/85 to-transparent"
            data-table-toolbar-fade="right"
          />
        )}
      </div>
    </FloatingPopoverContent>
  );
}

const stopMenuKeyDown = (event: React.KeyboardEvent) => {
  if (event.key !== 'Escape') {
    event.stopPropagation();
  }
};

export function TableSplitCellPicker({
  columnsLocked = false,
  onSplit,
  rowsLocked = false,
}: {
  columnsLocked?: boolean;
  onSplit: () => void;
  rowsLocked?: boolean;
}) {
  const split = useTableSplitCell({
    columnsLocked,
    onSplit,
    rowsLocked,
  });

  return (
    <>
      <div role="group">
        <button
          aria-disabled={columnsLocked || undefined}
          className={TABLE_MENU_ITEM_CLASS}
          disabled={columnsLocked}
          role="menuitem"
          type="button"
          onClick={() => split.applySplit(1, 2)}
        >
          2 columns
        </button>
        <button
          aria-disabled={rowsLocked || undefined}
          className={TABLE_MENU_ITEM_CLASS}
          disabled={rowsLocked}
          role="menuitem"
          type="button"
          onClick={() => split.applySplit(2, 1)}
        >
          2 rows
        </button>
        <button
          aria-disabled={rowsLocked || columnsLocked || undefined}
          className={TABLE_MENU_ITEM_CLASS}
          disabled={rowsLocked || columnsLocked}
          role="menuitem"
          type="button"
          onClick={() => split.applySplit(2, 2)}
        >
          2 × 2
        </button>
      </div>
      <hr className="-mx-1 my-1 border-0 border-t border-border" />
      <div
        aria-label="Custom split dimensions"
        className="flex flex-col gap-2 p-2 [@media(pointer:coarse)]:gap-4"
        role="group"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">Rows</span>
          <div className="flex items-center gap-1">
            <button
              aria-label="Decrease rows"
              className={TABLE_STEPPER_BUTTON_CLASS}
              disabled={!split.canDecreaseRows}
              type="button"
              onClick={split.decreaseRows}
              onKeyDown={stopMenuKeyDown}
            >
              <MinusIcon />
            </button>
            <span
              aria-live="polite"
              className="w-5 text-center text-xs tabular-nums"
              data-slot="table-split-rows"
            >
              {split.rows}
            </span>
            <button
              aria-label="Increase rows"
              className={TABLE_STEPPER_BUTTON_CLASS}
              disabled={!split.canIncreaseRows}
              type="button"
              onClick={split.increaseRows}
              onKeyDown={stopMenuKeyDown}
            >
              <PlusIcon />
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">Columns</span>
          <div className="flex items-center gap-1">
            <button
              aria-label="Decrease columns"
              className={TABLE_STEPPER_BUTTON_CLASS}
              disabled={!split.canDecreaseColumns}
              type="button"
              onClick={split.decreaseColumns}
              onKeyDown={stopMenuKeyDown}
            >
              <MinusIcon />
            </button>
            <span
              aria-live="polite"
              className="w-5 text-center text-xs tabular-nums"
              data-slot="table-split-columns"
            >
              {split.columns}
            </span>
            <button
              aria-label="Increase columns"
              className={TABLE_STEPPER_BUTTON_CLASS}
              disabled={!split.canIncreaseColumns}
              type="button"
              onClick={split.increaseColumns}
              onKeyDown={stopMenuKeyDown}
            >
              <PlusIcon />
            </button>
          </div>
        </div>
        <button
          className={TABLE_PRIMARY_BUTTON_CLASS}
          disabled={!split.canApply}
          type="button"
          onClick={() => split.applySplit()}
          onKeyDown={stopMenuKeyDown}
        >
          Split cell
        </button>
      </div>
    </>
  );
}

function TableSplitCellDropdownMenu({
  columnsLocked,
  rowsLocked,
}: {
  columnsLocked: boolean;
  rowsLocked: boolean;
}) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={TABLE_TOOLBAR_DROPDOWN_BUTTON_CLASS}
          tooltip="Split cell"
          isDropdown
        >
          <SquareSplitHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          align="start"
          className="w-[180px]"
          onFinalFocus={(event) => {
            event.preventDefault();
            focusEditor(editor);
          }}
        >
          <TableSplitCellPicker
            columnsLocked={columnsLocked}
            rowsLocked={rowsLocked}
            onSplit={() => setOpen(false)}
          />
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

const VERTICAL_ALIGN_ITEMS = [
  { icon: <ArrowUpToLineIcon />, label: 'Top', value: 'top' },
  {
    icon: <AlignVerticalJustifyCenterIcon />,
    label: 'Middle',
    value: 'middle',
  },
  { icon: <ArrowDownToLineIcon />, label: 'Bottom', value: 'bottom' },
] as const;

function TableVerticalAlignDropdownMenu() {
  const editor = useEditor();
  const verticalAlign = useEditorSelector(
    (innerEditor) => {
      const cells = tableSelection(innerEditor)?.cells ?? [];
      const first = cells[0]?.[0].verticalAlign ?? 'top';

      return cells.every(([cell]) => (cell.verticalAlign ?? 'top') === first)
        ? first
        : null;
    },
    { dependsOn: ['selection', 'properties', 'structure'] }
  );
  const current =
    VERTICAL_ALIGN_ITEMS.find((item) => item.value === verticalAlign) ??
    VERTICAL_ALIGN_ITEMS[0];

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={TABLE_TOOLBAR_DROPDOWN_BUTTON_CLASS}
          tooltip="Vertical align"
          isDropdown
        >
          {current.icon}
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          align="start"
          onFinalFocus={(event) => {
            event.preventDefault();
            focusEditor(editor);
          }}
        >
          <DropdownMenuRadioGroup
            value={verticalAlign ?? ''}
            onValueChange={(nextValue) => {
              const match = VERTICAL_ALIGN_ITEMS.find(
                (item) => item.value === nextValue
              );

              if (match) {
                tableSetCellVerticalAlign(editor, {
                  verticalAlign: match.value,
                });
              }
            }}
          >
            {VERTICAL_ALIGN_ITEMS.map((item) => (
              <DropdownMenuRadioItem key={item.value} value={item.value}>
                {item.icon}
                {item.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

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

function TableOptionsDropdownMenu({
  copied,
  copy,
  element,
  gridLocked,
}: {
  copied: 'csv' | 'markdown' | null;
  copy: (format: 'csv' | 'markdown') => void;
  element: TableElementNode;
  gridLocked: boolean;
}) {
  const editor = useEditor();
  const dataTools = React.useContext(TableDataToolsContext);

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          className={TABLE_TOOLBAR_DROPDOWN_BUTTON_CLASS}
          tooltip={copied ? 'Copied!' : 'Table options'}
          isDropdown
        >
          {copied ? <CheckIcon /> : <SlidersHorizontalIcon />}
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          className="min-w-[210px]"
          align="end"
          onFinalFocus={(event) => {
            event.preventDefault();
            focusEditor(editor);
          }}
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>Borders</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={element.borderStyle ?? 'grid'}
              onValueChange={(nextValue) => {
                const match = BORDER_STYLE_ITEMS.find(
                  (item) => item.value === nextValue
                );

                if (match) {
                  tableSetStyle(editor, {
                    at: element,
                    borderStyle: match.value,
                  });
                }
              }}
            >
              {BORDER_STYLE_ITEMS.map((item) => (
                <DropdownMenuRadioItem
                  key={item.value}
                  disabled={gridLocked}
                  value={item.value}
                >
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Display</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              checked={element.striped === true}
              disabled={gridLocked}
              onCheckedChange={() => {
                tableSetStyle(editor, {
                  at: element,
                  striped: !element.striped,
                });
              }}
            >
              Alternating rows
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={element.density === 'compact'}
              disabled={gridLocked}
              onCheckedChange={() => {
                tableSetStyle(editor, {
                  at: element,
                  density:
                    element.density === 'compact' ? 'comfortable' : 'compact',
                });
              }}
            >
              Compact density
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={element.stickyHeader === true}
              disabled={gridLocked}
              onCheckedChange={() => {
                tableSetStyle(editor, {
                  at: element,
                  stickyHeader: !element.stickyHeader,
                });
              }}
            >
              Sticky header
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={element.stickyColumn === true}
              disabled={gridLocked}
              onCheckedChange={() => {
                tableSetStyle(editor, {
                  at: element,
                  stickyColumn: !element.stickyColumn,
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
              value={element.layout ?? 'default'}
              onValueChange={(nextValue) => {
                const match = LAYOUT_ITEMS.find(
                  (item) => item.value === nextValue
                );

                if (match) {
                  tableSetStyle(editor, { at: element, layout: match.value });
                }
              }}
            >
              {LAYOUT_ITEMS.map((item) => (
                <DropdownMenuRadioItem
                  key={item.value}
                  disabled={gridLocked}
                  value={item.value}
                >
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={gridLocked}
              onSelect={() => {
                tableDistributeColumns(editor, { at: element, width: null });
              }}
            >
              <Columns3Icon />
              Distribute columns
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => copy('markdown')}>
              {copied === 'markdown' ? <CheckIcon /> : <ClipboardCopyIcon />}
              {copied === 'markdown' ? 'Copied!' : 'Copy as Markdown'}
            </DropdownMenuItem>
            {dataTools.csv && (
              <DropdownMenuItem onSelect={() => copy('csv')}>
                {copied === 'csv' ? <CheckIcon /> : <ClipboardCopyIcon />}
                {copied === 'csv' ? 'Copied!' : 'Copy as CSV'}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

function TableBordersDropdownMenuContent({
  lockState,
  rtl,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & {
  lockState: TableLockState;
  rtl: boolean;
}) {
  const editor = useEditor();
  const left = rtl ? 'right' : 'left';
  const right = rtl ? 'left' : 'right';
  const borderStates = useEditorSelector(
    (innerEditor) => tableBorders(innerEditor),
    {
      dependsOn: ['structure', 'properties', 'selection'],
      equalityFn: (a, b) =>
        a === b ||
        (a != null &&
          b != null &&
          a.top === b.top &&
          a.bottom === b.bottom &&
          a.left === b.left &&
          a.right === b.right &&
          a.outer === b.outer &&
          a.none === b.none),
    }
  );

  if (!borderStates) return null;

  return (
    <DropdownMenuContent
      className="min-w-[220px]"
      onFinalFocus={(e) => {
        e.preventDefault();
        focusEditor(editor);
      }}
      align="start"
      side={rtl ? 'left' : 'right'}
      sideOffset={0}
      {...props}
    >
      <DropdownMenuGroup>
        <DropdownMenuCheckboxItem
          checked={borderStates.top === true}
          disabled={lockState.borderTopLocked}
          onCheckedChange={() => {
            tableToggleBorders(editor, { border: 'top' });
          }}
        >
          <BorderIcon side="top" />
          <div>Top Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates[right] === true}
          disabled={
            right === 'left'
              ? lockState.borderLeftLocked
              : lockState.borderRightLocked
          }
          onCheckedChange={() => {
            tableToggleBorders(editor, { border: right });
          }}
        >
          <BorderIcon side="right" />
          <div>Right Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates.bottom === true}
          disabled={lockState.borderBottomLocked}
          onCheckedChange={() => {
            tableToggleBorders(editor, { border: 'bottom' });
          }}
        >
          <BorderIcon side="bottom" />
          <div>Bottom Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates[left] === true}
          disabled={
            left === 'left'
              ? lockState.borderLeftLocked
              : lockState.borderRightLocked
          }
          onCheckedChange={() => {
            tableToggleBorders(editor, { border: left });
          }}
        >
          <BorderIcon side="left" />
          <div>Left Border</div>
        </DropdownMenuCheckboxItem>
      </DropdownMenuGroup>

      <DropdownMenuGroup>
        <DropdownMenuCheckboxItem
          checked={borderStates.none === true}
          disabled={lockState.borderNoneLocked}
          onCheckedChange={() => {
            tableToggleBorders(editor, { border: 'none' });
          }}
        >
          <BorderIcon side="none" />
          <div>No Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates.outer === true}
          disabled={lockState.borderOuterLocked}
          onCheckedChange={() => {
            tableToggleBorders(editor, { border: 'outer' });
          }}
        >
          <BorderIcon side="outer" />
          <div>Outside Borders</div>
        </DropdownMenuCheckboxItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  );
}

function ColorDropdownMenu({
  children,
  tooltip,
}: {
  children: React.ReactNode;
  tooltip: string;
}) {
  const [open, setOpen] = React.useState(false);
  const editor = useEditor();

  const onUpdateColor = React.useCallback(
    (color: string) => {
      setOpen(false);
      tableSetCellBackground(editor, { color });
    },
    [editor]
  );

  const onClearColor = React.useCallback(() => {
    setOpen(false);
    tableSetCellBackground(editor, { color: null });
  }, [editor]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton className={TABLE_TOOLBAR_BUTTON_CLASS} tooltip={tooltip}>
          {children}
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <ToolbarMenuGroup label="Colors">
          <ColorDropdownMenuItems
            className="px-2"
            colors={DEFAULT_BACKGROUND_COLORS}
            updateColor={onUpdateColor}
          />
        </ToolbarMenuGroup>
        <DropdownMenuGroup>
          <DropdownMenuItem className="p-2" onClick={onClearColor}>
            <EraserIcon />
            <span>Clear</span>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TableElement({
  afterTable,
  beforeTable,
  tableMinWidth,
  ...props
}: EditorElementProps<typeof TablePlugin> & {
  afterTable?: React.ReactNode;
  beforeTable?: React.ReactNode;
  className?: string;
  /** Minimum table width in px so narrow viewports scroll instead of crushing columns. */
  tableMinWidth?: number;
}) {
  const {
    borderStyle,
    children: tableRows,
    density,
    layout,
    marginLeft,
    stickyColumn,
    stickyHeader,
    striped,
  } = props.element;
  const repeatHeaderRows =
    stickyHeader === true ? countTableLeadingHeaderRows(props.element) : 0;
  const pinnedHeaderCount =
    repeatHeaderRows > 0 && repeatHeaderRows < tableRows.length
      ? repeatHeaderRows
      : 0;
  const splitChildren = splitTableChildren(props.children, pinnedHeaderCount);
  const layoutClass =
    layout === 'wide'
      ? TABLE_LAYOUT_WIDE_CLASS
      : layout === 'full'
        ? TABLE_LAYOUT_FULL_CLASS
        : TABLE_LAYOUT_DEFAULT_CLASS;
  const tableWrapper = (
    <div
      className={TABLE_PASSIVE_SCROLL_FRAME_CLASS}
      data-table-scroll-frame="true"
    >
      <div className={TABLE_PASSIVE_SCROLL_CLASS} data-table-scroll="true">
        <div className={TABLE_PASSIVE_WRAPPER_CLASS} data-table-wrapper="true">
          <table
            ref={(tableEl) => {
              bindPassiveTableElement(props.editor, props.element, tableEl);
            }}
            className={cn(
              'me-0 table h-px w-full table-fixed border-separate border-spacing-0',
              tableMinWidth !== undefined &&
                'min-w-[max(100%,var(--table-min-width))]'
            )}
            data-editor-repeat-header-rows={
              pinnedHeaderCount > 0 ? String(pinnedHeaderCount) : undefined
            }
            data-table-passive="true"
            style={
              tableMinWidth === undefined
                ? undefined
                : ({
                    '--table-min-width': `${tableMinWidth}px`,
                  } as React.CSSProperties)
            }
          >
            {splitChildren ? (
              <>
                <thead className="min-w-full print:table-header-group">
                  {splitChildren.header}
                </thead>
                <tbody className="min-w-full">{splitChildren.body}</tbody>
              </>
            ) : (
              <tbody className="min-w-full">{props.children}</tbody>
            )}
          </table>
        </div>
      </div>
    </div>
  );

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-node-selection-highlight': 'self',
        'data-table-border-style': borderStyle,
        'data-table-density': density,
        'data-table-layout': layout,
        'data-table-sticky-column': stickyColumn === true ? 'true' : undefined,
        'data-table-sticky-header': stickyHeader === true ? 'true' : undefined,
        'data-table-striped': striped === true ? 'true' : undefined,
      }}
      className={cn(
        TABLE_PASSIVE_CONTAINER_BASE_CLASS,
        layoutClass,
        props.className
      )}
      style={marginLeft ? { paddingInlineStart: marginLeft } : undefined}
    >
      {beforeTable || afterTable ? (
        <>
          {beforeTable && (
            <div
              className="sticky start-0 ps-4 md:pe-7 [[data-readonly=true]_&]:md:pe-0"
              contentEditable={false}
              data-editor-root-chrome-ignore="true"
            >
              {beforeTable}
            </div>
          )}
          {tableWrapper}
          {afterTable && (
            <div
              className="sticky start-0 ps-4 md:pe-7 [[data-readonly=true]_&]:md:pe-0"
              contentEditable={false}
              data-editor-root-chrome-ignore="true"
            >
              {afterTable}
            </div>
          )}
        </>
      ) : (
        tableWrapper
      )}
    </EditorElement>
  );
}

const PASSIVE_TABLE_WRAPPERS = Object.freeze([
  Object.freeze({
    attrs: Object.freeze({ 'data-table-scroll-frame': 'true' }),
    className: TABLE_PASSIVE_SCROLL_FRAME_CLASS,
    tag: 'div' as const,
  }),
  Object.freeze({
    attrs: Object.freeze({ 'data-table-scroll': 'true' }),
    className: TABLE_PASSIVE_SCROLL_CLASS,
    tag: 'div' as const,
  }),
  Object.freeze({
    attrs: Object.freeze({ 'data-table-wrapper': 'true' }),
    className: TABLE_PASSIVE_WRAPPER_CLASS,
    tag: 'div' as const,
  }),
  Object.freeze({
    attrs: Object.freeze({
      'data-table-passive': 'true',
    }),
    className:
      'me-0 table h-px w-full table-fixed border-separate border-spacing-0',
    tag: 'table' as const,
  }),
  Object.freeze({
    className: 'min-w-full',
    tag: 'tbody' as const,
  }),
]);

const PASSIVE_TABLE_DEFAULT_DOM_SPEC = Object.freeze({
  attrs: Object.freeze({
    'data-node-selection-highlight': 'self',
  }),
  className: `${TABLE_PASSIVE_CONTAINER_BASE_CLASS} ${TABLE_LAYOUT_DEFAULT_CLASS}`,
  tag: 'div' as const,
  wrappers: PASSIVE_TABLE_WRAPPERS,
});

TableElement.domSpec = ({
  editor,
  element,
}: {
  editor?: Editor;
  element: EditorElementProps<typeof TablePlugin>['element'];
}) => {
  if (editor) {
    schedulePassiveTableSync(editor);
  }
  const {
    borderStyle,
    density,
    layout,
    marginLeft,
    stickyColumn,
    stickyHeader,
    striped,
  } = element;

  if (
    borderStyle === undefined &&
    density === undefined &&
    layout === undefined &&
    !marginLeft &&
    stickyColumn !== true &&
    stickyHeader !== true &&
    striped !== true
  ) {
    return PASSIVE_TABLE_DEFAULT_DOM_SPEC;
  }

  if (stickyHeader === true) {
    const repeatHeaderRows = countTableLeadingHeaderRows(element);

    if (repeatHeaderRows > 0 && repeatHeaderRows < element.children.length) {
      return null;
    }
  }

  const layoutClass =
    layout === 'wide'
      ? TABLE_LAYOUT_WIDE_CLASS
      : layout === 'full'
        ? TABLE_LAYOUT_FULL_CLASS
        : TABLE_LAYOUT_DEFAULT_CLASS;

  return {
    attrs: {
      'data-node-selection-highlight': 'self',
      'data-table-border-style': borderStyle,
      'data-table-density': density,
      'data-table-layout': layout,
      'data-table-sticky-column': stickyColumn === true ? 'true' : undefined,
      'data-table-sticky-header': stickyHeader === true ? 'true' : undefined,
      'data-table-striped': striped === true ? 'true' : undefined,
    },
    className: `${TABLE_PASSIVE_CONTAINER_BASE_CLASS} ${layoutClass}`,
    style: marginLeft ? { paddingInlineStart: marginLeft } : undefined,
    tag: 'div',
    wrappers: PASSIVE_TABLE_WRAPPERS,
  };
};

export function TableRowElement(
  props: EditorElementProps<typeof TableRowPlugin>
) {
  const rowSize = props.element.height;

  return (
    <EditorElement
      {...props}
      as="tr"
      className={ROW_NO_CONTROLS_CLASS}
      style={
        rowSize
          ? ({ '--tableRowMinHeight': `${rowSize}px` } as React.CSSProperties)
          : undefined
      }
    >
      {props.children}
    </EditorElement>
  );
}

const PASSIVE_ROW_DOM_SPEC = Object.freeze({
  className: ROW_NO_CONTROLS_CLASS,
  tag: 'tr' as const,
});

TableRowElement.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof TableRowPlugin>['element'];
}) => {
  const rowSize = element.height;

  if (!rowSize) return PASSIVE_ROW_DOM_SPEC;

  return {
    className: ROW_NO_CONTROLS_CLASS,
    style: { '--tableRowMinHeight': `${rowSize}px` },
    tag: 'tr',
  };
};

function buildPassiveCellClassName(
  element: EditorElementProps<typeof TableCellPlugin>['element']
) {
  const isHeader = element.header === true;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, borders, verticalAlign } = element;

  if (!backgroundColor && !verticalAlign && !borders && !isLocked) {
    return isHeader ? CELL_PASSIVE_HEADER_CLASS : CELL_PASSIVE_NORMAL_CLASS;
  }

  const hideBottom = borders?.bottom?.width === 0;
  const hideRight = borders?.right?.width === 0;
  const hideTop = borders?.top?.width === 0;
  const hideLeft = borders?.left?.width === 0;

  return [
    CELL_PASSIVE_BASE_CLASS,
    backgroundColor
      ? 'bg-(--cellBackground)'
      : isHeader
        ? 'bg-muted/50'
        : isLocked
          ? 'bg-amber-50/75 dark:bg-amber-950/25'
          : 'bg-transparent',
    isLocked && LOCKED_CELL_ICON_CLASS,
    isHeader && 'text-start font-semibold *:m-0',
    verticalAlign === 'middle'
      ? 'align-middle'
      : verticalAlign === 'bottom'
        ? 'align-bottom'
        : 'align-top',
    !hideBottom &&
      (borders?.bottom
        ? 'before:border-b! before:border-b-border!'
        : 'before:border-b before:border-b-border'),
    !hideRight &&
      (borders?.right
        ? 'before:border-e! before:border-e-border!'
        : 'before:border-e before:border-e-border'),
    hideTop
      ? 'before:border-t-0!'
      : borders?.top
        ? 'before:border-t! before:border-t-border!'
        : 'group-first/row:before:border-t group-first/row:before:border-t-border',
    hideLeft
      ? 'before:border-s-0!'
      : borders?.left
        ? 'before:border-s! before:border-s-border!'
        : 'first:before:border-s first:before:border-s-border',
  ]
    .filter(Boolean)
    .join(' ');
}

export function TableCellElement(
  props: EditorElementProps<typeof TableCellPlugin> & { className?: string }
) {
  const { element } = props;
  const isHeader = element.header === true;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, colSpan, rowSpan } = element;
  const baseClassName = buildPassiveCellClassName(element);

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      attributes={{
        ...props.attributes,
        ...(colSpan && colSpan > 1 ? { colSpan } : {}),
        ...(rowSpan && rowSpan > 1 ? { rowSpan } : {}),
        ...(isLocked ? { 'data-locked': 'true' } : {}),
      }}
      className={
        props.className ? cn(baseClassName, props.className) : baseClassName
      }
      style={
        backgroundColor
          ? ({ '--cellBackground': backgroundColor } as React.CSSProperties)
          : undefined
      }
    >
      {props.children}
    </EditorElement>
  );
}

const PASSIVE_CELL_NORMAL_DOM_SPEC = Object.freeze({
  className: CELL_PASSIVE_NORMAL_CLASS,
  tag: 'td' as const,
});

const PASSIVE_CELL_HEADER_DOM_SPEC = Object.freeze({
  className: CELL_PASSIVE_HEADER_CLASS,
  tag: 'th' as const,
});

TableCellElement.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof TableCellPlugin>['element'];
}) => {
  const isHeader = element.header === true;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, borders, colSpan, rowSpan, verticalAlign } = element;
  const hasColSpan = Boolean(colSpan && colSpan > 1);
  const hasRowSpan = Boolean(rowSpan && rowSpan > 1);

  if (
    !backgroundColor &&
    !verticalAlign &&
    !borders &&
    !hasColSpan &&
    !hasRowSpan &&
    !isLocked
  ) {
    return isHeader
      ? PASSIVE_CELL_HEADER_DOM_SPEC
      : PASSIVE_CELL_NORMAL_DOM_SPEC;
  }

  return {
    attrs:
      hasColSpan || hasRowSpan || isLocked
        ? {
            ...(hasColSpan ? { colSpan } : {}),
            ...(hasRowSpan ? { rowSpan } : {}),
            ...(isLocked ? { 'data-locked': 'true' } : {}),
          }
        : undefined,
    className: buildPassiveCellClassName(element),
    style: backgroundColor
      ? { '--cellBackground': backgroundColor }
      : undefined,
    tag: isHeader ? 'th' : 'td',
  };
};

function useTablePortalHost(wrapperEl: HTMLDivElement | null) {
  const [hostState, setHostState] = React.useState<{
    host: HTMLDivElement;
    wrapper: HTMLDivElement;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!wrapperEl?.isConnected) {
      setHostState(null);
      return undefined;
    }

    const host = wrapperEl.ownerDocument.createElement('div');
    host.className = 'pointer-events-none absolute inset-0';
    host.contentEditable = 'false';
    host.setAttribute('data-editor-root-chrome-ignore', 'true');
    host.setAttribute('data-table-overlay', 'true');
    host.setAttribute('data-table-portal-host', 'true');
    wrapperEl.appendChild(host);
    setHostState({ host, wrapper: wrapperEl });

    return () => {
      host.remove();
      setHostState((current) => (current?.host === host ? null : current));
    };
  }, [wrapperEl]);

  return hostState?.wrapper === wrapperEl ? hostState.host : null;
}

function ActiveTableSurfaceView({
  authoredPreview,
  isTableSelected,
  onBusyChange,
  portalHost,
  selectedCellCount,
  target,
}: {
  authoredPreview: boolean;
  isTableSelected: boolean;
  onBusyChange: (busy: boolean) => void;
  portalHost: HTMLDivElement;
  selectedCellCount: number;
  target: TableOverlayTarget;
}) {
  const editor = useEditor();
  const dataTools = React.useContext(TableDataToolsContext);
  const surfaceBusyRef = React.useRef(false);
  const toolbarOverlayOpenRef = React.useRef(false);
  const syncBusy = React.useCallback(() => {
    onBusyChange(surfaceBusyRef.current || toolbarOverlayOpenRef.current);
  }, [onBusyChange]);
  const handleSurfaceBusyChange = React.useCallback(
    (busy: boolean) => {
      surfaceBusyRef.current = busy;
      syncBusy();
    },
    [syncBusy]
  );
  const handleToolbarOverlayOpenChange = React.useCallback(
    (open: boolean) => {
      toolbarOverlayOpenRef.current = open;
      syncBusy();
    },
    [syncBusy]
  );

  React.useEffect(() => () => onBusyChange(false), [onBusyChange]);

  const surface = useTableSurface({
    controlColumnWidth: 0,
    element: target.element,
    enableSort: dataTools.sort,
    initialHoveredRowKey: target.initialHoveredRowKey,
    initialPointer: target.initialPointer,
    isTableSelected,
    onBusyChange: handleSurfaceBusyChange,
    tableEl: target.tableEl,
    tableNodeKey: target.tableNodeKey,
    wrapperEl: target.wrapperEl,
  });
  const {
    activeRowElement,
    activeRowKey,
    closeColumnMenu,
    closeRowMenu,
    columnActions,
    columnMenu,
    controls,
    forceRowHandleVisible,
    handleMenuOpen,
    isResizing,
    lockState,
    openRowMenu,
    pageSlices,
    rowActions,
    rowHandleSlotProps,
    rowMenu,
    rowSelected,
  } = surface;
  const menuLeft = columnMenu?.rtl ? 'next' : 'previous';
  const menuRight = columnMenu?.rtl ? 'previous' : 'next';
  const extendRowProps = controls.getExtendBarProps('row');
  const extendColProps = controls.getExtendBarProps('column');

  const overlayContent = (
    <div
      className="pointer-events-none absolute inset-0"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      <div className="relative h-full w-full">
        <div
          {...controls.dragIndicatorProps}
          className={cn(
            'pointer-events-none absolute z-36 hidden w-[3px] [translate:-1.5px_0]',
            pageSlices.length > 1 ? 'top-0 h-0' : 'inset-y-0 bg-ring/70'
          )}
          contentEditable={false}
          data-editor-root-chrome-ignore="true"
          data-table-drag-indicator="true"
        >
          {pageSlices.length > 1 &&
            pageSlices.map((slice) => (
              <div
                key={slice.id}
                className="absolute inset-x-0 bg-ring/70"
                data-table-indicator-segment="drag"
                style={{ height: slice.height, top: slice.top }}
              />
            ))}
        </div>
        <div
          {...controls.hoverIndicatorProps}
          className={cn(
            'pointer-events-none absolute z-35 hidden w-[3px] [translate:-1.5px_0]',
            pageSlices.length > 1 ? 'top-0 h-0' : 'inset-y-0 bg-ring/80',
            !isResizing && 'opacity-0 md:[@media(hover:hover)]:opacity-100'
          )}
          contentEditable={false}
          data-editor-root-chrome-ignore="true"
          data-table-hover-indicator="true"
        >
          {pageSlices.length > 1 &&
            pageSlices.map((slice) => (
              <div
                key={slice.id}
                className="absolute inset-x-0 bg-ring/80"
                data-table-indicator-segment="hover"
                style={{ height: slice.height, top: slice.top }}
              />
            ))}
        </div>
        {!controls.authoredPreview && !controls.gridLocked && (
          <>
            {!lockState.tableLocked && (
              <button
                {...extendRowProps}
                aria-label="Add row"
                className={cn(
                  'pointer-events-auto absolute -bottom-6 start-4 end-0 z-30 flex h-5 items-center justify-center rounded-md border border-transparent bg-muted/50 text-muted-foreground transition-[opacity,background-color,color] duration-100 select-none before:absolute before:inset-x-0 before:-top-1.25 before:h-1.25',
                  'cursor-pointer touch-none hover:border-border/80 hover:bg-accent hover:text-foreground',
                  // Touch reaches row insertion through the table toolbar's 40px buttons.
                  'opacity-0 focus-visible:opacity-100 pointer-coarse:hidden [@media(hover:none)]:hidden',
                  controls.extendPreview?.axis === 'row'
                    ? 'border-ring bg-accent opacity-100'
                    : 'group-has-[[data-table-bottom-toolbar-open=true]]/table:hidden'
                )}
                contentEditable={false}
                data-editor-root-chrome-ignore="true"
                title="Click to add a row, or drag to add or remove empty rows"
                type="button"
              >
                {controls.extendPreview?.axis === 'row' &&
                controls.extendPreview.delta !== 0 ? (
                  <span className="text-xs font-medium">
                    {controls.extendPreview.delta > 0
                      ? `+${controls.extendPreview.delta}`
                      : controls.extendPreview.delta}
                  </span>
                ) : (
                  <PlusIcon className="size-3.5" />
                )}
              </button>
            )}
            {!lockState.columnInsertLocked &&
              (pageSlices.length > 1 ? pageSlices : [null]).map(
                (slice, index) => (
                  <button
                    key={slice?.id ?? 'unsplit'}
                    {...extendColProps}
                    aria-label="Add column"
                    className={cn(
                      'pointer-events-auto absolute -end-6 z-30 flex w-5 items-center justify-center rounded-md border border-transparent bg-muted/50 text-muted-foreground transition-[opacity,background-color,color] duration-100 select-none before:absolute before:inset-y-0 before:-start-1.25 before:w-1.25',
                      slice === null && 'top-0 bottom-0',
                      'cursor-pointer touch-none hover:border-border/80 hover:bg-accent hover:text-foreground',
                      'opacity-0 focus-visible:opacity-100 pointer-coarse:hidden [@media(hover:none)]:hidden',
                      controls.extendPreview?.axis === 'column' &&
                        'border-ring bg-accent opacity-100'
                    )}
                    contentEditable={false}
                    data-editor-root-chrome-ignore="true"
                    data-table-page-slice={slice === null ? undefined : index}
                    style={
                      slice === null
                        ? undefined
                        : { height: slice.height, top: slice.top }
                    }
                    title="Click to add a column, or drag to add or remove empty columns"
                    type="button"
                  >
                    {controls.extendPreview?.axis === 'column' &&
                    controls.extendPreview.delta !== 0 ? (
                      <span className="text-xs font-medium">
                        {controls.extendPreview.delta > 0
                          ? `+${controls.extendPreview.delta}`
                          : controls.extendPreview.delta}
                      </span>
                    ) : (
                      <PlusIcon className="size-3.5" />
                    )}
                  </button>
                )
              )}
          </>
        )}
        <div
          {...controls.overlayProps}
          className="pointer-events-none absolute inset-0 z-40 select-none"
          contentEditable={false}
          data-editor-root-chrome-ignore="true"
          data-table-overlay="true"
          suppressContentEditableWarning={true}
        >
          {controls.columnsResizable && (
            <div
              {...controls.columnResizeProps}
              aria-label="Resize column (double-click to auto-fit)"
              aria-orientation="vertical"
              className="pointer-events-auto absolute hidden w-2 -translate-x-1/2 cursor-col-resize touch-none outline-none focus-visible:bg-ring/50"
              title="Drag to resize, double-click to auto-fit"
            />
          )}
          {!controls.authoredPreview && !controls.gridLocked && (
            <>
              <button
                {...controls.getInsertButtonProps('column')}
                aria-label="Insert column"
                className={cn(
                  'pointer-events-none absolute z-45 hidden size-4 -translate-x-1/2 -translate-y-2/3 cursor-pointer rounded-full border border-border bg-background p-0 leading-none text-muted-foreground shadow-xs md:[@media(hover:hover)]:pointer-events-auto',
                  'opacity-0 transition-[opacity,color,background-color,border-color] duration-100 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                )}
                title="Insert column"
                type="button"
              >
                <PlusIcon className="mx-auto block size-3" />
              </button>
              <button
                {...controls.getInsertButtonProps('row')}
                aria-label="Insert row"
                className={cn(
                  'pointer-events-none absolute z-55 hidden size-4 -translate-x-1/2 -translate-y-1/2 md:-translate-x-full md:rtl:translate-x-0 cursor-pointer rounded-full border border-border bg-background p-0 leading-none text-muted-foreground shadow-xs md:[@media(hover:hover)]:pointer-events-auto',
                  'opacity-0 transition-[opacity,color,background-color,border-color] duration-100 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                )}
                title="Insert row"
                type="button"
              >
                <PlusIcon className="mx-auto block size-3" />
              </button>
            </>
          )}
          {controls.rowsResizable && (
            <div
              {...controls.rowResizeProps}
              aria-label="Resize row"
              aria-orientation="horizontal"
              className="pointer-events-auto absolute hidden h-2 -translate-y-1/2 cursor-row-resize touch-none outline-none focus-visible:bg-ring/50"
            />
          )}
          <div
            {...controls.columnHandleContainerProps}
            className="group/col-handle pointer-events-none absolute top-0 hidden h-4 w-6 -translate-x-1/2 -translate-y-2/3 md:[@media(hover:hover)]:pointer-events-auto"
          >
            <button
              {...controls.columnHandleProps}
              aria-expanded={columnMenu !== null}
              aria-haspopup="menu"
              aria-label="Drag column or open column actions"
              data-editor-keep-selection-visible=""
              data-table-column-handle="true"
              type="button"
              className={cn(
                TABLE_OUTLINE_HANDLE_BASE_CLASS,
                'absolute inset-0 h-4 w-6 p-0 text-muted-foreground has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0',
                'cursor-grab touch-none active:cursor-grabbing',
                'opacity-0 transition-[opacity,background-color,border-color,color] duration-100 hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 aria-expanded:pointer-events-auto',
                'aria-expanded:border-editor-primary! aria-expanded:bg-editor-primary! aria-expanded:text-primary-foreground! aria-expanded:opacity-100 aria-expanded:hover:bg-editor-primary! aria-expanded:hover:text-primary-foreground!',
                'group-data-[table-column-selected=true]/col-handle:border-editor-primary! group-data-[table-column-selected=true]/col-handle:bg-editor-primary! group-data-[table-column-selected=true]/col-handle:text-primary-foreground! group-data-[table-column-selected=true]/col-handle:opacity-100 group-data-[table-column-selected=true]/col-handle:hover:bg-editor-primary! group-data-[table-column-selected=true]/col-handle:hover:text-primary-foreground!'
              )}
            >
              <GripHorizontal />
            </button>
            <DropdownMenu
              modal={false}
              open={columnMenu !== null}
              onOpenChange={(open) => {
                if (!open) closeColumnMenu();
              }}
            >
              <DropdownMenuTrigger tabIndex={-1}>
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="center"
                data-editor-keep-selection-visible=""
                side="bottom"
                sideOffset={6}
                onFinalFocus={(event) => {
                  event.preventDefault();
                  focusEditor(editor);
                }}
              >
                {columnMenu !== null && (
                  <>
                    <DropdownMenuItem
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.select}
                    >
                      <Columns3Icon />
                      Select column
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!columnMenu.canInsertBefore}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.insertBefore}
                    >
                      <BetweenVerticalStartIcon />
                      Insert column before
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!columnMenu.canInsertAfter}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.insertAfter}
                    >
                      <BetweenVerticalEndIcon />
                      Insert column after
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!columnMenu.canDuplicate}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.duplicate}
                    >
                      <CopyIcon />
                      Duplicate column
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={!columnMenu[menuLeft]}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={() => columnActions.move(menuLeft)}
                    >
                      <ArrowLeft />
                      Move column left
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!columnMenu[menuRight]}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={() => columnActions.move(menuRight)}
                    >
                      <ArrowRight />
                      Move column right
                    </DropdownMenuItem>
                    {dataTools.sort && (
                      <>
                        <DropdownMenuSeparator />
                        {(['asc', 'desc'] as const).map((direction) => (
                          <DropdownMenuItem
                            key={direction}
                            disabled={!columnMenu.canSort}
                            finalFocus={() => focusEditor(editor)}
                            onSelect={() => columnActions.sort(direction)}
                          >
                            {direction === 'asc' ? (
                              <ArrowDownAZIcon />
                            ) : (
                              <ArrowDownZAIcon />
                            )}
                            {direction === 'asc' ? 'Sort A → Z' : 'Sort Z → A'}
                          </DropdownMenuItem>
                        ))}
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem
                      checked={columnMenu.isHeader}
                      disabled={!columnMenu.canHeader}
                      onCheckedChange={columnActions.toggleHeader}
                    >
                      <TableIcon />
                      Header column
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger disabled={!columnMenu.canColor}>
                        <PaintBucketIcon />
                        Background color
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        <ToolbarMenuGroup label="Colors">
                          <ColorDropdownMenuItems
                            className="px-2"
                            colors={DEFAULT_BACKGROUND_COLORS}
                            updateColor={(color) =>
                              columnActions.setBackground(color)
                            }
                          />
                        </ToolbarMenuGroup>
                        <DropdownMenuItem
                          onSelect={() => columnActions.setBackground(null)}
                        >
                          <EraserIcon />
                          Clear
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuItem
                      disabled={!columnMenu.canDistribute}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.distributeColumns}
                    >
                      <Columns3Icon />
                      Distribute columns
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!columnMenu.canClear}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.clearContents}
                    >
                      <EraserIcon />
                      Clear contents
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={!columnMenu.canDelete}
                      finalFocus={() => focusEditor(editor)}
                      onSelect={columnActions.deleteColumn}
                    >
                      <Trash2Icon />
                      Delete column
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {activeRowElement && activeRowKey && (
        <div
          {...rowHandleSlotProps}
          className="pointer-events-none absolute start-0 z-51 h-6 w-4 -translate-y-1/2 md:[@media(hover:hover)]:pointer-events-auto"
          style={ROW_HANDLE_SLOT_STYLE}
        >
          <button
            aria-expanded={rowMenu !== null}
            aria-haspopup="menu"
            aria-label="Drag row or open row actions"
            className={
              forceRowHandleVisible
                ? `${ROW_DRAG_HANDLE_CLASS} md:[@media(hover:hover)]:opacity-100`
                : ROW_DRAG_HANDLE_CLASS
            }
            data-editor-keep-selection-visible=""
            data-table-row-selected={rowSelected ? 'true' : undefined}
            draggable
            type="button"
            onClick={(event) => {
              openRowMenu(event.currentTarget);
            }}
            onDragStart={(event) => {
              const authoredViewMode = hasPlugin(editor, 'authored')
                ? (editor.getPort(AuthoredPolicyPort)?.getViewMode?.() ?? 'raw')
                : 'raw';

              if (
                authoredViewMode === 'accepted' ||
                authoredViewMode === 'proposed'
              ) {
                event.preventDefault();
                return;
              }
              startTableRowDrag(editor, event, activeRowElement);
            }}
          >
            {ROW_DRAG_HANDLE_ICON}
          </button>
          {rowMenu && (
            <DropdownMenu
              modal={false}
              open={true}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) closeRowMenu();
              }}
            >
              <DropdownMenuTrigger tabIndex={-1}>
                <span
                  aria-hidden
                  className="pointer-events-none absolute start-0 top-1/2 h-6 w-4 -translate-y-1/2"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="center"
                data-editor-keep-selection-visible=""
                side={rowMenu.rtl ? 'right' : 'left'}
                onFinalFocus={(event) => {
                  event.preventDefault();
                  focusEditor(editor);
                }}
              >
                <DropdownMenuItem
                  finalFocus={() => focusEditor(editor)}
                  onSelect={rowActions.select}
                >
                  <Rows3Icon />
                  Select row
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!rowMenu.canInsert}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={rowActions.insertBefore}
                >
                  <ArrowUpToLineIcon />
                  Insert row above
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!rowMenu.canInsert}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={rowActions.insertAfter}
                >
                  <ArrowDownToLineIcon />
                  Insert row below
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!rowMenu.canDuplicate}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={rowActions.duplicate}
                >
                  <CopyIcon />
                  Duplicate row
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!rowMenu.previous}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={() => rowActions.move('previous', 'Moved up')}
                >
                  <ArrowUp />
                  Move up
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!rowMenu.next}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={() => rowActions.move('next', 'Moved down')}
                >
                  <ArrowDown />
                  Move down
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem
                  checked={rowMenu.isHeader}
                  disabled={!rowMenu.canHeader}
                  onCheckedChange={rowActions.toggleHeader}
                >
                  <TableIcon />
                  Header row
                </DropdownMenuCheckboxItem>
                {rowMenu.canPinHeader && (
                  <DropdownMenuCheckboxItem
                    checked={rowMenu.isHeaderPinned}
                    onCheckedChange={rowActions.toggleRepeatHeader}
                  >
                    <PinIcon />
                    Repeat header on pages
                  </DropdownMenuCheckboxItem>
                )}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger disabled={!rowMenu.canColor}>
                    <PaintBucketIcon />
                    Background color
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <ToolbarMenuGroup label="Colors">
                      <ColorDropdownMenuItems
                        className="px-2"
                        colors={DEFAULT_BACKGROUND_COLORS}
                        updateColor={(color) => rowActions.setBackground(color)}
                      />
                    </ToolbarMenuGroup>
                    <DropdownMenuItem
                      onSelect={() => rowActions.setBackground(null)}
                    >
                      <EraserIcon />
                      Clear
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem
                  disabled={!rowMenu.canClear}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={rowActions.clearContents}
                >
                  <EraserIcon />
                  Clear contents
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!rowMenu.canDelete}
                  finalFocus={() => focusEditor(editor)}
                  onSelect={rowActions.deleteRow}
                >
                  <Trash2Icon />
                  Delete row
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </div>
  );

  return createPortal(
    <TableFloatingToolbarBase
      authoredPreview={authoredPreview}
      handleMenuOpen={handleMenuOpen}
      onOwnedOverlayOpenChange={handleToolbarOverlayOpenChange}
      selected={isTableSelected}
      selectedCellCount={selectedCellCount}
      tableNodeKey={target.tableNodeKey}
      wrapperEl={target.wrapperEl}
    >
      {overlayContent}
    </TableFloatingToolbarBase>,
    portalHost
  );
}

function ActivePassiveTableControls({
  authoredPreview,
  isTableSelected,
  onBusyChange,
  selectedCellCount,
  target,
}: {
  authoredPreview: boolean;
  isTableSelected: boolean;
  onBusyChange: (busy: boolean) => void;
  selectedCellCount: number;
  target: TableOverlayTarget;
}) {
  const readOnly = useEditorReadOnly();
  const portalHost = useTablePortalHost(
    readOnly || authoredPreview ? null : target.wrapperEl
  );

  if (readOnly || authoredPreview || !portalHost) return null;

  return (
    <ActiveTableSurfaceView
      authoredPreview={authoredPreview}
      isTableSelected={isTableSelected}
      onBusyChange={onBusyChange}
      portalHost={portalHost}
      selectedCellCount={selectedCellCount}
      target={target}
    />
  );
}

function PassiveSelectedTableToolbar({
  authoredPreview,
  onBusyChange,
  selectedCellCount,
  tableNodeKey,
  wrapperEl,
}: {
  authoredPreview: boolean;
  onBusyChange: (busy: boolean) => void;
  selectedCellCount: number;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}) {
  const readOnly = useEditorReadOnly();
  const portalHost = useTablePortalHost(
    readOnly || authoredPreview ? null : wrapperEl
  );

  if (readOnly || authoredPreview || !portalHost) return null;

  return createPortal(
    <TableFloatingToolbarBase
      authoredPreview={authoredPreview}
      onOwnedOverlayOpenChange={onBusyChange}
      selected
      selectedCellCount={selectedCellCount}
      tableNodeKey={tableNodeKey}
      wrapperEl={wrapperEl}
    >
      <div
        className="pointer-events-none absolute inset-0"
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
      />
    </TableFloatingToolbarBase>,
    portalHost
  );
}

export function TableActiveOverlay() {
  const hasTables = useHasTables();

  if (!hasTables) return null;

  return <ActiveTableOverlay />;
}

function buildTableScrollFadeMask(
  frameEl: HTMLElement,
  wrapperEl: HTMLElement,
  table: HTMLTableElement
): string {
  const sections: HTMLTableSectionElement[] = [];

  if (table.tHead) sections.push(table.tHead);
  for (const tbody of table.tBodies) sections.push(tbody);
  if (sections.length === 0) return '';

  let hasGapRow = false;

  for (const section of sections) {
    for (const node of section.children) {
      if (
        node instanceof HTMLTableRowElement &&
        node.getAttribute('data-editor-page-gap-row') === 'true'
      ) {
        hasGapRow = true;
        break;
      }
    }
    if (hasGapRow) break;
  }

  if (!hasGapRow) return '';

  const frameRect = frameEl.getBoundingClientRect();
  const wrapperRect = wrapperEl.getBoundingClientRect();
  const scaleY =
    wrapperEl.offsetHeight > 0 && wrapperRect.height > 0
      ? wrapperRect.height / wrapperEl.offsetHeight
      : 1;
  const safeScaleY = scaleY > 0.01 ? scaleY : 1;
  const beforeTop = Number.parseFloat(
    getComputedStyle(frameEl, '::before').top
  );
  const originTop = Number.isFinite(beforeTop)
    ? frameRect.top + beforeTop * safeScaleY
    : wrapperRect.top;

  const slices: Array<{ bottom: number; top: number }> = [];
  let currentTop: number | null = null;
  let currentBottom = 0;

  const flush = () => {
    if (currentTop === null || currentBottom <= currentTop + 0.5) return;
    slices.push({
      bottom: Math.round(currentBottom * 100) / 100,
      top: Math.round(currentTop * 100) / 100,
    });
    currentTop = null;
    currentBottom = 0;
  };

  for (const section of sections) {
    for (const node of section.children) {
      if (!(node instanceof HTMLTableRowElement)) continue;
      if (node.getAttribute('data-editor-page-gap-row') === 'true') {
        if (node.getBoundingClientRect().height > 0.5) flush();
        continue;
      }
      const rect = node.getBoundingClientRect();

      if (rect.height <= 0) continue;
      const top = Math.max(0, (rect.top - originTop) / safeScaleY);
      const bottom = Math.max(top, (rect.bottom - originTop) / safeScaleY);

      if (currentTop === null) {
        currentTop = top;
        currentBottom = bottom;
      } else {
        currentTop = Math.min(currentTop, top);
        currentBottom = Math.max(currentBottom, bottom);
      }
    }
  }
  flush();

  if (slices.length <= 1) return '';

  const stops: string[] = [];

  for (const slice of slices) {
    stops.push(
      `transparent ${slice.top}px`,
      `#000 ${slice.top}px`,
      `#000 ${slice.bottom}px`,
      `transparent ${slice.bottom}px`
    );
  }

  return `linear-gradient(to bottom, ${stops.join(', ')})`;
}

function useTableScrollIndicators(editor: Editor) {
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- scrollers are observed lazily; cleanup disconnects the shared ResizeObserver
  React.useEffect(() => {
    const root = getEditorRootElement(editor);

    if (!root) return undefined;
    const resizeObserver = createSharedResizeObserver(() => sync());
    const observed = new Set<Element>();
    let frame = 0;

    const syncScroller = (
      frameEl: HTMLElement,
      scroller: HTMLElement,
      updateMask: boolean
    ) => {
      const maxScroll = scroller.scrollWidth - scroller.clientWidth;
      const wrapperEl = scroller.querySelector<HTMLElement>(
        ':scope > [data-table-wrapper="true"]'
      );
      const table =
        wrapperEl?.querySelector<HTMLTableElement>(':scope > table');
      const scrollerRect = scroller.getBoundingClientRect();
      const tableRect = table?.getBoundingClientRect();
      let scrollStart = false;
      let scrollEnd = false;

      if (maxScroll > 2) {
        // Measure the table itself so floating chrome outside the wrapper (such
        // as the Add column bar) never triggers a false scroll fade.
        if (tableRect && tableRect.width > 0 && scrollerRect.width > 0) {
          const rtl = getComputedStyle(scroller).direction === 'rtl';
          const overflowLeft = scrollerRect.left - tableRect.left;
          const overflowRight = tableRect.right - scrollerRect.right;

          scrollStart = (rtl ? overflowRight : overflowLeft) > 2;
          scrollEnd = (rtl ? overflowLeft : overflowRight) > 2;
        } else {
          const scrollOffset = Math.abs(scroller.scrollLeft);

          scrollStart = scrollOffset > 2;
          scrollEnd = maxScroll - scrollOffset > 2;
        }
      }

      if (scrollStart !== frameEl.hasAttribute('data-table-scroll-start')) {
        if (scrollStart) {
          frameEl.setAttribute('data-table-scroll-start', 'true');
        } else frameEl.removeAttribute('data-table-scroll-start');
      }
      if (scrollEnd !== frameEl.hasAttribute('data-table-scroll-end')) {
        if (scrollEnd) frameEl.setAttribute('data-table-scroll-end', 'true');
        else frameEl.removeAttribute('data-table-scroll-end');
      }

      if (updateMask) {
        const nextMask =
          table &&
          wrapperEl &&
          root.getAttribute('data-editor-paged') === 'true'
            ? buildTableScrollFadeMask(frameEl, wrapperEl, table)
            : '';
        const currentMask = frameEl.style.getPropertyValue(
          '--table-scroll-fade-mask'
        );

        if (nextMask !== currentMask) {
          if (nextMask) {
            frameEl.style.setProperty('--table-scroll-fade-mask', nextMask);
          } else {
            frameEl.style.removeProperty('--table-scroll-fade-mask');
          }
        }
      }
    };
    const sync = () => {
      if (root.getAttribute('data-editor-pagination-measuring') === 'true') {
        scheduleSync();
        return;
      }
      for (const el of observed) {
        if (el.isConnected) continue;
        observed.delete(el);
        resizeObserver.unobserve(el);
      }
      for (const frameEl of root.querySelectorAll<HTMLElement>(
        '[data-table-scroll-frame="true"]'
      )) {
        const scroller = frameEl.querySelector<HTMLElement>(
          ':scope > [data-table-scroll="true"]'
        );

        if (!scroller) continue;
        for (const el of [
          scroller,
          scroller.querySelector(':scope > [data-table-wrapper="true"]'),
          scroller.querySelector(
            ':scope > [data-table-wrapper="true"] > table'
          ),
        ]) {
          if (el && !observed.has(el)) {
            observed.add(el);
            resizeObserver.observe(el);
          }
        }
        syncScroller(frameEl, scroller, true);
      }
    };
    const scheduleSync = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    const onScroll = (event: Event) => {
      const { target } = event;

      if (
        target instanceof HTMLElement &&
        target.getAttribute('data-table-scroll') === 'true'
      ) {
        const frameEl = target.parentElement;

        if (frameEl?.getAttribute('data-table-scroll-frame') === 'true') {
          syncScroller(frameEl, target, false);
        }
      }
    };
    const mutationObserver = new MutationObserver(scheduleSync);

    mutationObserver.observe(root, {
      attributeFilter: [
        'style',
        'data-table-fit-width',
        'data-editor-paged',
        'data-editor-pagination-measuring',
      ],
      attributes: true,
      childList: true,
      subtree: true,
    });
    root.addEventListener('scroll', onScroll, { capture: true, passive: true });
    sync();
    scheduleSync();

    return () => {
      cancelAnimationFrame(frame);
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      root.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [editor]);
}

function ActiveTableOverlay() {
  const editor = useEditor();
  useTableScrollIndicators(editor);
  const {
    active,
    authoredPreview,
    selectedCellCount,
    selectedTableKey,
    separateSelectedToolbar,
    setBusy,
  } = useTableActiveOverlay();

  return (
    <>
      {active && (
        <ActivePassiveTableControls
          key={active.tableNodeKey}
          authoredPreview={authoredPreview}
          isTableSelected={selectedTableKey === active.tableNodeKey}
          onBusyChange={setBusy}
          selectedCellCount={
            selectedTableKey === active.tableNodeKey ? selectedCellCount : 0
          }
          target={active}
        />
      )}
      {separateSelectedToolbar && (
        <PassiveSelectedTableToolbar
          key={`toolbar:${separateSelectedToolbar.tableNodeKey}`}
          authoredPreview={authoredPreview}
          onBusyChange={setBusy}
          selectedCellCount={selectedCellCount}
          tableNodeKey={separateSelectedToolbar.tableNodeKey}
          wrapperEl={separateSelectedToolbar.wrapperEl}
        />
      )}
    </>
  );
}

export const TableKit = [
  TablePlugin.configure({ initialState: { defaultTableWidth: null } }),
  nodeView({
    component: TableElement,
    hydrate: 'eager',
    type: TablePlugin.key,
  }),
  provide(slotFacet, {
    component: TableActiveOverlay,
    name: 'afterEditable',
    pluginKey: TablePlugin.key,
  }),
  TableRowPlugin,
  nodeView({
    component: TableRowElement,
    hydrate: 'eager',
    type: TableRowPlugin.key,
  }),
  TableCellPlugin,
  nodeView({
    component: TableCellElement,
    hydrate: 'eager',
    type: TableCellPlugin.key,
  }),
];

function BorderIcon({
  side,
}: {
  side: 'top' | 'right' | 'bottom' | 'left' | 'none' | 'outer';
}) {
  const border = {
    top: 'M1 1h12',
    right: 'M13 1v12',
    bottom: 'M1 13h12',
    left: 'M1 1v12',
    none: '',
    outer: 'M1 1h12v12H1z',
  }[side];

  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="15"
      viewBox="0 0 15 15"
      width="15"
    >
      <path
        d="M1 1h12v12H1z M7 1v12 M1 7h12"
        stroke="currentColor"
        strokeDasharray="0 2"
        strokeLinecap="round"
      />
      <path d={border} stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

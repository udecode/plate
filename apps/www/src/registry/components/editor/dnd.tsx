'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Columns2Icon,
  CopyIcon,
  GripVertical,
  Link2Icon,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  ScissorsIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  allBlocks,
  blockOf,
  byId,
  CalloutPlugin,
  chainAt,
  definePlugin,
  elementOf,
  type ElementNode,
  findAbove,
  FootnoteDefinitionPlugin,
  hasPlugin,
  inject,
  insertBlocks,
  isElementNode,
  keymap,
  lifecycleFacet,
  move,
  type NodeJSON,
  type NodeKey,
  pluginElementType,
  pluginShortcuts,
  point,
  provide,
  rangeOf,
  removeNode,
  replace,
  select,
  selectionOf,
  setProps,
  textOf,
  valueOf,
  widthOf,
} from 'platejs';
import {
  DndPlugin as CoreDndPlugin,
  BLOCK_LINK_KEYS,
  type DndBlockActions,
  DUPLICATE_BLOCK_KEYS,
  dndInsertBlockBelow,
  dndIsDraggable,
  dndSelectBlocks,
  dndBlockActions,
  dndBlockSelection,
  dndHasTableCellSelection,
} from 'platejs/dnd';
import {
  type ActiveEdgeDrop,
  DndExternalDropProvider,
  DndPlugin as BaseReactDndPlugin,
  type ExternalDropEdge,
  type ExternalDropHandler,
  readDndGutterTop,
  setDndDropIndicatorState,
  setExternalDragGhost as setNativeExternalDragGhost,
  startNativeBlockDrag,
  useDndDropIndicator,
} from 'platejs/dnd/react';
import {
  blurEditor,
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  mountedOf,
  resolveDOMNode,
  resolveWindow,
} from 'platejs/dom';
import {
  LockPlugin as CoreLockPlugin,
  isLocked,
  isOwnLocked,
  lockNodes,
  unlockNodes,
} from 'platejs/lock';
import { LockPlugin } from 'platejs/lock/react';
import {
  openComboboxTrigger,
  slotView,
  type Editor,
  type SlotProps,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  useScope,
} from 'platejs/react';
import { TablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  type BlockMenuMetadata,
  BlockMenuFooter as BlockMenuFooterBase,
  BlockMenuMetadataProvider,
  copyBlockLink,
  formatBlockTypeLabel,
  readMenuBlocks,
  useBlockMenuMetadata,
} from '@/registry/components/editor/block-meta';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  useEditorOverlayOpen,
  useFloatingToolbarYielded,
} from '@/registry/components/editor/toolbar-overlay';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import {
  type ShortcutKeys,
  useFormatShortcut,
} from '@/registry/hooks/use-shortcut-props';
import { observeResize } from '@/registry/lib/resize-observer';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export const BLOCK_MENU_KEYS = 'mod+/' as const;

export {
  BLOCK_LINK_KEYS,
  BlockMenuMetadataProvider,
  copyBlockLink,
  DndExternalDropProvider,
  DUPLICATE_BLOCK_KEYS,
  formatBlockTypeLabel,
  useBlockMenuMetadata,
};
export type { BlockMenuMetadata, ExternalDropEdge, ExternalDropHandler };

const COMPACT_DRAG_TYPES = new Set([
  'aiBlock',
  'audio',
  'board',
  'callout',
  'codeBlock',
  'columnGroup',
  'database',
  'details',
  'file',
  'image',
  'mediaEmbed',
  'syncedBlock',
  'table',
  'video',
]);

const SVG_NS = 'http://www.w3.org/2000/svg';

const createGlyph = (document: Document, paths: readonly string[]) => {
  const svg = document.createElementNS(SVG_NS, 'svg');

  svg.setAttribute('class', 'shrink-0 text-muted-foreground');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('height', '14');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');

  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');

    path.setAttribute('d', d);
    svg.append(path);
  }

  return svg;
};

const createCompactDragCard = (
  document: Document,
  { label, snippet }: { label: string; snippet: string }
) => {
  const card = document.createElement('div');
  const title = document.createElement('div');
  const text = document.createElement('span');

  card.className =
    'flex max-w-[260px] flex-col gap-0.5 rounded-lg border border-border/80 bg-popover px-3 py-2 text-popover-foreground shadow-md';
  card.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;';
  card.inert = true;
  card.setAttribute('aria-hidden', 'true');
  card.setAttribute('data-compact-drag-preview', '');
  title.className = 'flex min-w-0 items-center gap-2 font-medium text-sm';
  text.className = 'min-w-0 truncate';
  text.textContent = label;
  title.append(
    createGlyph(document, ['M17 6H3', 'M21 12H3', 'M15 18H3']),
    text
  );
  card.append(title);

  if (snippet) {
    const line = document.createElement('div');

    line.className = 'min-w-0 truncate text-muted-foreground text-xs';
    line.textContent = snippet;
    card.append(line);
  }

  return card;
};

const blockSnippetText = (node: NodeJSON): string => {
  const parts: string[] = [];
  const walk = (n: NodeJSON) => {
    if (!isElementNode(n)) {
      const trimmed = n.text.trim();
      if (trimmed) parts.push(trimmed);
      return;
    }
    for (const child of n.children) walk(child);
  };
  walk(node);
  return parts.join(' ');
};

/**
 * Start a native block drag from a handle and use the dragged blocks as the
 * drag image, held at the pointer's offset from the first block. Tall or heavy
 * blocks, such as tables and media, drag as a compact card instead.
 */
export const startBlockDrag = (
  editor: Editor,
  event: React.DragEvent,
  element: ElementNode
) => {
  const label = formatBlockTypeLabel(element);
  startNativeBlockDrag(editor, event as React.DragEvent<HTMLElement>, element, {
    ghostLabel: label,
  });

  const { dataTransfer } = event;
  if (!dataTransfer || typeof dataTransfer.setDragImage !== 'function') return;

  const target = event.currentTarget;
  const doc =
    target instanceof Node && target.ownerDocument
      ? target.ownerDocument
      : globalThis.document;
  if (!doc) return;

  const domEl =
    typeof element.id === 'string'
      ? (() => {
          const key = byId(editor, element.id);
          return key ? resolveDOMNode(editor, key) : null;
        })()
      : null;
  const isCompact =
    COMPACT_DRAG_TYPES.has(element.type) ||
    (domEl instanceof HTMLElement &&
      domEl.getBoundingClientRect().height > 180);

  if (isCompact) {
    const card = createCompactDragCard(doc, {
      label,
      snippet: blockSnippetText(element),
    });
    doc.body.append(card);
    dataTransfer.setDragImage(card, 16, 16);
    const win = doc.defaultView;
    if (win) win.requestAnimationFrame(() => card.remove());
    else card.remove();
  }
};

/**
 * Use a compact pill, an icon and a label, as the drag image instead of the
 * browser's snapshot of the dragged row.
 */
export const setExternalDragGhost = (
  event: React.DragEvent | DragEvent,
  { icon, label }: { icon?: string | null; label: string }
) => {
  const { dataTransfer } = event;
  const target = event.currentTarget;
  const doc =
    target instanceof Node && target.ownerDocument
      ? target.ownerDocument
      : globalThis.document;
  if (!dataTransfer || !doc) return;

  const ghost = doc.createElement('div');

  ghost.className =
    'inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-border/80 bg-popover px-2.5 py-1.5 font-medium text-popover-foreground text-sm shadow-md';
  ghost.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;';
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');

  const glyph = icon?.trim();

  if (glyph) {
    const emoji = doc.createElement('span');

    emoji.className = 'shrink-0 leading-none';
    emoji.textContent = glyph;
    ghost.append(emoji);
  } else {
    ghost.append(
      createGlyph(doc, [
        'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
        'M14 2v6h6M8 13h8M8 17h5',
      ])
    );
  }

  const text = doc.createElement('span');

  text.className = 'min-w-0 truncate';
  text.textContent = label;
  ghost.append(text);

  doc.body.append(ghost);
  setNativeExternalDragGhost(dataTransfer, ghost);
  const win = doc.defaultView;
  if (win) win.requestAnimationFrame(() => ghost.remove());
  else ghost.remove();
};

type HandleAction = {
  disabled?: boolean;
  icon: React.ReactNode;
  /** A bound hotkey, printed for the current platform. */
  keys?: ShortcutKeys;
  label: string;
  run: () => void;
  shortcut?: string;
};

/** The selected block's type above the menu items, such as `Heading 1`. */
export function BlockMenuHeader() {
  const query = useBlockMenuQuery();
  const label = useEditorSelector((editor) => {
    const blocks = readMenuBlocks(editor);
    const node = blocks[0]?.[0];

    if (blocks.length > 1) return `${blocks.length} blocks`;

    return isElementNode(node) ? formatBlockTypeLabel(node) : null;
  });

  if (query || !label) return null;

  return (
    <div
      className="truncate px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground select-none"
      data-slot="block-menu-header"
    >
      {label}
    </div>
  );
}

/**
 * Who last edited the page, when, and the selected blocks' word and character
 * counts, below the menu items.
 */
export function BlockMenuFooter() {
  const query = useBlockMenuQuery();

  return <BlockMenuFooterBase hidden={Boolean(query)} />;
}

/**
 * Extra items for the block handle menu, placed among its core actions.
 * `BlockMenuKit` provides them when installed, so `DndKit` alone still opens a
 * complete menu.
 */
export type BlockHandleMenuExtension = {
  /** Before Cut, such as Suggest edits. */
  end?: React.ReactNode;
  /** Inside Layout after the moves, such as Align and Indent. */
  layout?: React.ReactNode;
  /** Quick actions between Copy link and Delete, such as Comment and Ask AI. */
  quickActions?: React.ReactNode;
  /** Before Layout, such as Turn into and Color. */
  start?: React.ReactNode;
};

export const BlockHandleMenuContext =
  React.createContext<BlockHandleMenuExtension | null>(null);

const BlockMenuQueryContext = React.createContext('');

/** The block menu's search query, trimmed and lowercased. */
export function useBlockMenuQuery() {
  return React.useContext(BlockMenuQueryContext);
}

/** Whether any of `terms` matches the block menu's search query. */
export function useBlockMenuMatch(...terms: readonly string[]) {
  const query = useBlockMenuQuery();

  return !query || terms.some((term) => term.toLowerCase().includes(query));
}

const firstMenuItem = (from: HTMLElement) =>
  from
    .closest('[role=menu]')
    ?.querySelector<HTMLElement>(
      '[role^=menuitem]:not([data-disabled]):not([aria-disabled=true])'
    );

/**
 * A search field over a block menu's items. Items call `useBlockMenuMatch` to
 * hide themselves; Enter runs the first match.
 */
export function BlockMenuSearch({
  children,
  footer,
}: {
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const [query, setQuery] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);
  const normalizedQuery = query.trim().toLowerCase();

  React.useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;

      if (!input) return;

      const active = input.ownerDocument.activeElement;
      const menu = input.closest('[role="menu"]');

      // Don't steal focus if a menuitem or submenu already took focus or hover
      // (e.g. hovering Layout to open its submenu before the initial rAF fires).
      if (
        active instanceof HTMLElement &&
        (active.matches('[role^="menuitem"]') ||
          active.closest(
            '[data-slot="dropdown-menu-sub-content"], [data-slot="context-menu-sub-content"]'
          ))
      ) {
        return;
      }

      if (
        menu?.querySelector(
          '[role^="menuitem"][data-highlighted], [role^="menuitem"][data-state="open"], [role^="menuitem"][data-popup-open], [role^="menuitem"][aria-expanded="true"]'
        )
      ) {
        return;
      }

      input.focus({ preventScroll: true });
    });

    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <BlockMenuQueryContext value={normalizedQuery}>
      <div className="shrink-0 px-1 pt-0.5 pb-1" data-slot="block-menu-search">
        <input
          ref={inputRef}
          aria-label="Search actions"
          className="h-7 w-full rounded-md border border-border/80 bg-muted/40 px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:text-base"
          placeholder="Search actions..."
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isComposingKeyEvent(event)) return;
            if (
              (event.metaKey || event.ctrlKey) &&
              !event.altKey &&
              event.key === '/'
            ) {
              return;
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              firstMenuItem(event.currentTarget)?.focus({
                preventScroll: true,
              });
            } else if (event.key === 'Enter') {
              event.preventDefault();
              firstMenuItem(event.currentTarget)?.click();
            } else if (event.key !== 'Escape' && event.key !== 'Tab') {
              event.stopPropagation();
            }
          }}
        />
      </div>
      <div
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        data-slot="block-menu-list"
      >
        {children}
        <p className="hidden px-2 py-1.5 text-sm text-muted-foreground [[data-slot=block-menu-list]:not(:has([role^=menuitem]))>&]:block">
          No actions
        </p>
      </div>
      {footer}
    </BlockMenuQueryContext>
  );
}

function HandleActionItem({
  action: { disabled, icon, keys, label, run, shortcut },
}: {
  action: HandleAction;
}) {
  const editor = useEditor();
  const hotkey = useFormatShortcut()(keys);
  const visible = useBlockMenuMatch(label);

  if (!visible) return null;

  const hint = hotkey?.label ?? shortcut;

  return (
    <DropdownMenuItem
      aria-keyshortcuts={hotkey?.ariaKeyShortcuts}
      disabled={disabled}
      finalFocus={() => focusEditor(editor)}
      onSelect={run}
    >
      {icon}
      {label}
      {hint && (
        <DropdownMenuShortcut aria-hidden="true">{hint}</DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  );
}

/** Separates block menu sections while no search filters them. */
export function BlockMenuSeparator() {
  return useBlockMenuQuery() ? null : (
    <DropdownMenuSeparator className="mx-0" />
  );
}

/**
 * The menu primitives the block menu quick actions and Layout submenu render
 * with: the handle menu's dropdown by default, or the context menu's.
 */
export type BlockMenuParts = {
  Item: React.ComponentType<{
    'aria-keyshortcuts'?: string;
    children: React.ReactNode;
    className?: string;
    disabled?: boolean;
    finalFocus?: () => void;
    onSelect?: () => void;
    variant?: 'default' | 'destructive';
  }>;
  Shortcut: React.ComponentType<{ children: React.ReactNode }>;
  Sub: React.ComponentType<{ children: React.ReactNode }>;
  SubContent: React.ComponentType<{
    children: React.ReactNode;
    className?: string;
    onKeyDownCapture?: React.KeyboardEventHandler<HTMLDivElement>;
  }>;
  SubTrigger: React.ComponentType<{
    children: React.ReactNode;
    disabled?: boolean;
  }>;
};

const dropdownParts: BlockMenuParts = {
  Item: DropdownMenuItem,
  Shortcut: DropdownMenuShortcut,
  Sub: DropdownMenuSub,
  SubContent: DropdownMenuSubContent,
  SubTrigger: DropdownMenuSubTrigger,
};

/**
 * The row of `BlockMenuQuickAction` tiles under the block menu header. While
 * the search filters, its actions render as labeled rows instead.
 */
export function BlockMenuQuickActions({
  children,
}: {
  children: React.ReactNode;
}) {
  const query = useBlockMenuQuery();

  if (query) return children;

  return (
    <TooltipProvider>
      <div
        aria-label="Quick actions"
        className="flex gap-0.5 px-1 pb-1"
        data-slot="block-menu-quick-actions"
        role="group"
      >
        {children}
      </div>
    </TooltipProvider>
  );
}

/**
 * One quick action: an icon tile whose tooltip names it and its hotkey, or a
 * row labeled `searchLabel` while the search filters.
 */
export function BlockMenuQuickAction({
  disabled,
  finalFocus,
  icon,
  keys,
  label,
  onSelect,
  parts: { Item, Shortcut } = dropdownParts,
  searchLabel = label,
  shortcut,
  variant,
}: {
  disabled?: boolean;
  /** Runs after the menu closes, such as to move focus into a popover. */
  finalFocus?: () => void;
  icon: React.ReactNode;
  /** A bound hotkey, printed for the current platform. */
  keys?: ShortcutKeys;
  label: string;
  onSelect?: () => void;
  parts?: BlockMenuParts;
  searchLabel?: string;
  shortcut?: string;
  variant?: 'default' | 'destructive';
}) {
  const query = useBlockMenuQuery();
  const hotkey = useFormatShortcut()(keys);
  const visible = useBlockMenuMatch(label, searchLabel);

  if (!visible) return null;

  const hint = hotkey?.label ?? shortcut;

  if (query) {
    return (
      <Item
        aria-keyshortcuts={hotkey?.ariaKeyShortcuts}
        disabled={disabled}
        finalFocus={finalFocus}
        variant={variant}
        onSelect={onSelect}
      >
        {icon}
        {searchLabel}
        {hint && <Shortcut aria-hidden="true">{hint}</Shortcut>}
      </Item>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex flex-1">
          <Item
            aria-keyshortcuts={hotkey?.ariaKeyShortcuts}
            aria-label={label}
            className={cn(
              'flex h-8! w-full flex-1 items-center justify-center rounded-md px-0! py-0! text-muted-foreground hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground [@media(pointer:coarse)]:h-9!',
              variant === 'destructive' &&
                'hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive'
            )}
            data-quick-action=""
            disabled={disabled}
            finalFocus={finalFocus}
            variant={variant}
            onSelect={onSelect}
          >
            {icon}
          </Item>
        </span>
      </TooltipTrigger>
      <TooltipContent className="animate-none! transition-none!">
        {label}
        {hint && <span className="ms-2 opacity-80">{hint}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The Layout submenu: moves, then any alignment, indent and numbering items.
 * While the search filters, its items render flat in the list instead.
 */
export function BlockMenuLayout({
  children,
  parts: { Sub, SubContent, SubTrigger } = dropdownParts,
}: {
  children: React.ReactNode;
  parts?: BlockMenuParts;
}) {
  const query = useBlockMenuQuery();

  if (query) return children;

  return (
    <Sub>
      <SubTrigger>
        <SlidersHorizontalIcon />
        Layout
      </SubTrigger>
      <SubContent
        className="w-52 animate-none! rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        onKeyDownCapture={(event) => {
          if (
            (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            isComposingKeyEvent(event)
          ) {
            return;
          }

          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              '[role^="menuitem"]:not([data-disabled]):not([aria-disabled="true"])'
            )
          );

          if (items.length === 0) return;

          const active = event.currentTarget.ownerDocument.activeElement;
          const currentIndex =
            active instanceof HTMLElement ? items.indexOf(active) : -1;
          const nextIndex =
            currentIndex === -1
              ? event.key === 'ArrowDown'
                ? 0
                : items.length - 1
              : (currentIndex +
                  (event.key === 'ArrowDown' ? 1 : -1) +
                  items.length) %
                items.length;

          // Radix RovingFocusGroup defers ArrowDown/ArrowUp focus via
          // setTimeout(0); move focus synchronously so rapid keyboard stepping
          // never reads a stale activeElement and skips items.
          event.preventDefault();
          event.stopPropagation();
          items[nextIndex]?.focus({ preventScroll: true });
        }}
      >
        {children}
      </SubContent>
    </Sub>
  );
}

/**
 * A drag handle's actions. The handle opens it on click, which a drag never
 * fires, so the anchor stays out of pointer events.
 */
const NO_ACTIONS: readonly HandleAction[] = [];

export function HandleActionsMenu({
  actions = NO_ACTIONS,
  children,
  className,
  footer,
  onOpenChange,
  open,
  rtl,
  style,
  triggerRef,
}: {
  actions?: readonly HandleAction[];
  children?: React.ReactNode;
  className?: string;
  footer?: React.ReactNode;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  rtl: boolean;
  style?: React.CSSProperties;
  triggerRef?: React.RefObject<HTMLElement | null>;
}) {
  const editor = useEditor();

  return (
    <DropdownMenu
      modal={false}
      open={open}
      triggerRef={triggerRef}
      onOpenChange={onOpenChange}
    >
      <DropdownMenuTrigger tabIndex={-1}>
        <span
          aria-hidden
          className={cn('pointer-events-none absolute', className)}
          style={style}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="flex max-h-[min(78dvh,640px)] w-[256px] max-w-[calc(100vw-16px)] animate-none! flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
        data-editor-keep-selection-visible=""
        side={rtl ? 'right' : 'left'}
        onKeyDown={(event) => {
          if (
            (event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            event.key === '/' &&
            !isComposingKeyEvent(event)
          ) {
            event.preventDefault();
            onOpenChange(false);
            focusEditor(editor);
          }
        }}
        onFinalFocus={(event) => {
          event.preventDefault();
          focusEditor(editor);
        }}
      >
        <BlockMenuSearch footer={footer}>
          <HandleActionItems actions={actions} />
          {children}
        </BlockMenuSearch>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Renders handle actions, each hidden while the menu search skips it. */
export function HandleActionItems({
  actions,
}: {
  actions: readonly HandleAction[];
}) {
  return actions.map((action) => (
    <HandleActionItem key={action.label} action={action} />
  ));
}

const addBlockBelow = (editor: Editor, element: ElementNode) => {
  let slash = false;

  if (
    !dndInsertBlockBelow(editor, element, {
      onInsert: ({ hasPlugin: hasEditorPlugin }) => {
        slash = hasEditorPlugin('slashCommand');
      },
    })
  ) {
    return;
  }

  focusEditor(editor);

  if (slash) openComboboxTrigger(editor, '/', { insertTrigger: false });
};

type HandleMenuState = DndBlockActions & { rtl: boolean };

const HOVER_CLOSE_GRACE_MS = 175;
const EMPTY_NODE_KEYS: readonly NodeKey[] = [];

const ADD_BLOCK_ICON = <PlusIcon className="size-4" />;
const DRAG_HANDLE_ICON = <GripVertical />;
const LOCK_HANDLE_ICON = <LockIcon />;

const DND_BLOCK_STYLES = `
[data-editor="true"] [data-editor-node="element"][data-editor-dragging] {
  opacity: 0.5;
}
[data-editor="true"] [data-editor-node="element"]:is([data-actions-open], [data-gutter-active]) {
  border-radius: var(--radius-md);
  background-color: color-mix(in oklab, var(--accent) 70%, transparent);
  outline: 1px solid var(--ring);
  outline-offset: 2px;
}
[data-editor="true"] [data-editor-node="element"][data-block-link-target] {
  border-radius: var(--radius-md);
  background-color: color-mix(in oklab, var(--primary) 12%, transparent);
  outline: 1px solid var(--primary);
  outline-offset: 2px;
}
[data-editor="true"] [data-editor-node="element"][data-actions-open] {
  --node-selection-tint: transparent;
}
`;

const findByAttr = (
  root: ParentNode,
  attr: string,
  value: string,
  selector = `[${attr}]`,
  match?: (el: HTMLElement) => boolean
): HTMLElement | null => {
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    if (el.getAttribute(attr) === value && (!match || match(el))) return el;
  }
  return null;
};

const rootOfEditable = (editable: HTMLElement | null): string | undefined => {
  const raw = editable?.getAttribute('data-editor-root');
  return raw && raw !== 'main' ? raw : undefined;
};

const pathOfBlock = (
  editor: Editor,
  key: NodeKey
): readonly number[] | null => {
  const blk = elementOf(editor, key);
  if (!blk) return null;
  const chain = chainAt(editor.state, point(blk.start, blk.root));
  if (chain.length === 0) return null;
  const path: number[] = [];
  for (let depth = 0; depth < chain.length; depth += 1) {
    const entry = chain[depth];
    const parent = depth > 0 ? chain[depth - 1] : null;
    const docValue = valueOf(editor);
    const siblings = parent
      ? parent.node.children
      : blk.root
        ? (docValue.roots?.[blk.root] ?? [])
        : docValue.children;
    let pos = parent ? parent.at + 1 : 0;
    let found = -1;
    for (let i = 0; i < siblings.length; i += 1) {
      if (pos === entry.at) {
        found = i;
        break;
      }
      pos += widthOf(editor.state, siblings[i]);
    }
    if (found === -1) return null;
    path.push(found);
  }
  return path;
};

const parentBlockOf = (editor: Editor, key: NodeKey) => {
  const blk = elementOf(editor, key);
  if (!blk) return null;
  const chain = chainAt(editor.state, point(blk.start, blk.root));
  return chain.at(-2) ?? null;
};

const siblingMoveTarget = (
  editor: Editor,
  keys: readonly NodeKey[],
  to: 'next' | 'previous'
) => {
  const edgeKey = to === 'previous' ? keys[0] : keys.at(-1);
  if (!edgeKey) return null;
  const blk = elementOf(editor, edgeKey);
  if (!blk) return null;
  const parentBlock = parentBlockOf(editor, edgeKey);
  const siblings = parentBlock
    ? parentBlock.node.children
    : valueOf(editor).children;
  let pos = parentBlock ? parentBlock.at + 1 : 0;
  const positions: Array<{ start: number; end: number }> = [];
  for (const child of siblings) {
    const w = widthOf(editor.state, child);
    positions.push({ end: pos + w, start: pos });
    pos += w;
  }
  const idx = positions.findIndex((p) => p.start === blk.at);
  if (idx === -1) return null;
  if (to === 'previous') {
    const prev = positions[idx - 1];
    return prev ? point(prev.start, blk.root) : null;
  }
  const next = positions[idx + 1];
  return next ? point(next.end, blk.root) : null;
};

const isBlockDraggable = (
  editor: Editor,
  element: ElementNode,
  path: readonly number[],
  nodeKey?: NodeKey
): boolean => {
  if (!dndIsDraggable(editor, nodeKey ?? element, { depth: path.length })) {
    return false;
  }

  // First block inside a callout or footnote definition shares the leading
  // inline marker row (emoji or backlink number), so hovering it should
  // activate the parent's outer handle instead of overlapping the marker.
  if (path.length > 1 && path.at(-1) === 0 && nodeKey) {
    const parent = parentBlockOf(editor, nodeKey)?.node;

    if (parent) {
      if (
        hasPlugin(editor, CalloutPlugin) &&
        parent.type === pluginElementType(editor, CalloutPlugin)
      ) {
        return false;
      }
      if (
        hasPlugin(editor, FootnoteDefinitionPlugin) &&
        parent.type === pluginElementType(editor, FootnoteDefinitionPlugin)
      ) {
        return false;
      }
    }
  }

  return true;
};

const NON_GUTTER_STRUCTURAL_TYPES = new Set([
  'column',
  'detailsSummary',
  'summary',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'table_cell',
  'table_row',
  'td',
  'th',
  'tr',
]);

const isBlockGutterEligible = (
  editor: Editor,
  element: ElementNode,
  path: readonly number[],
  nodeKey?: NodeKey
): boolean => {
  if (editor.readOnly) return false;
  if (NON_GUTTER_STRUCTURAL_TYPES.has(element.type)) return false;
  if (editor.state.schema.nodes[element.type]?.inline) return false;

  if (path.length > 1 && path.at(-1) === 0 && nodeKey) {
    const parent = parentBlockOf(editor, nodeKey)?.node;

    if (
      parent &&
      ((hasPlugin(editor, CalloutPlugin) &&
        parent.type === pluginElementType(editor, CalloutPlugin)) ||
        (hasPlugin(editor, FootnoteDefinitionPlugin) &&
          parent.type === pluginElementType(editor, FootnoteDefinitionPlugin)))
    ) {
      return false;
    }
  }

  return true;
};

const findBlockElement = (
  editable: HTMLElement | null,
  nodeKey: NodeKey
): HTMLElement | null =>
  editable &&
  findByAttr(
    editable,
    'data-editor-node-key',
    nodeKey,
    '[data-editor-node="element"][data-editor-node-key]',
    (el) => el.closest('[data-editor="true"]') === editable
  );

let markerMeasureContext: CanvasRenderingContext2D | null | undefined;

const measureMarkerTextWidth = (
  doc: Document,
  text: string,
  font: string
): number => {
  if (markerMeasureContext === undefined) {
    markerMeasureContext = doc.createElement('canvas').getContext('2d');
  }
  if (!markerMeasureContext) return 0;

  markerMeasureContext.font = font;

  return markerMeasureContext.measureText(text).width;
};

const toAlphabeticMarker = (ordinal: number, upper: boolean): string => {
  if (ordinal <= 0) return String(ordinal);

  let n = Math.trunc(ordinal);
  let out = '';

  while (n > 0) {
    n -= 1;
    out = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + out;
    n = Math.floor(n / 26);
  }

  return out;
};

const toRomanMarker = (ordinal: number, upper: boolean): string => {
  if (ordinal <= 0 || ordinal >= 4000) return String(ordinal);

  const numerals: ReadonlyArray<readonly [number, string]> = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let n = Math.trunc(ordinal);
  let out = '';

  for (const [value, glyph] of numerals) {
    while (n >= value) {
      out += glyph;
      n -= value;
    }
  }

  return upper ? out.toUpperCase() : out;
};

const parseQuotedCssString = (value: string): string | null => {
  const trimmed = value.trim();

  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
  }

  return null;
};

const readListMarkerOverhang = (
  blockEl: HTMLElement,
  blockRect: DOMRect,
  blockStyle: CSSStyleDeclaration,
  isRtl: boolean,
  scaleX: number
): number => {
  const win = blockEl.ownerDocument.defaultView;

  if (!win) return 0;

  let markerHost: HTMLElement | null = null;
  let markerStyle: CSSStyleDeclaration | null = null;
  let listContainer: HTMLElement | null = null;

  if (blockStyle.display === 'list-item') {
    markerHost = blockEl;
    markerStyle = blockStyle;
    listContainer = blockEl;
  } else {
    const directList = blockEl.querySelector<HTMLElement>(
      ':scope > ol, :scope > ul'
    );
    const directItem = directList?.querySelector<HTMLElement>(':scope > li');

    if (directList && directItem) {
      markerHost = directItem;
      markerStyle = win.getComputedStyle(directItem);
      listContainer = directList;
    }
  }

  if (
    !markerHost ||
    !markerStyle ||
    !listContainer ||
    markerStyle.display !== 'list-item' ||
    markerStyle.listStylePosition === 'inside' ||
    markerStyle.listStyleType === 'none'
  ) {
    return 0;
  }

  const fontSize = Number.parseFloat(markerStyle.fontSize) || 16;
  const { listStyleType } = markerStyle;
  const customLabel =
    listContainer.getAttribute('data-list-marker') ??
    parseQuotedCssString(listStyleType);

  let markerWidthCss: number;

  if (customLabel !== null) {
    const text = customLabel.endsWith(' ') ? customLabel : `${customLabel} `;

    markerWidthCss =
      measureMarkerTextWidth(blockEl.ownerDocument, text, markerStyle.font) +
      Math.ceil(fontSize * 0.45);
  } else if (
    listStyleType === 'disc' ||
    listStyleType === 'circle' ||
    listStyleType === 'square' ||
    listStyleType === 'disclosure-open' ||
    listStyleType === 'disclosure-closed'
  ) {
    markerWidthCss = Math.ceil(fontSize * 1.25);
  } else {
    const startAttr = listContainer.getAttribute('start');
    const ordinal = startAttr ? Number.parseInt(startAttr, 10) : 1;
    const safeOrdinal = Number.isFinite(ordinal) ? ordinal : 1;
    let formatted: string;

    switch (listStyleType) {
      case 'decimal-leading-zero': {
        formatted = `${String(safeOrdinal).padStart(2, '0')}.`;
        break;
      }
      case 'lower-alpha':
      case 'lower-latin': {
        formatted = `${toAlphabeticMarker(safeOrdinal, false)}.`;
        break;
      }
      case 'upper-alpha':
      case 'upper-latin': {
        formatted = `${toAlphabeticMarker(safeOrdinal, true)}.`;
        break;
      }
      case 'lower-roman': {
        formatted = `${toRomanMarker(safeOrdinal, false)}.`;
        break;
      }
      case 'upper-roman': {
        formatted = `${toRomanMarker(safeOrdinal, true)}.`;
        break;
      }
      default: {
        formatted = `${safeOrdinal}.`;
        break;
      }
    }

    markerWidthCss =
      measureMarkerTextWidth(
        blockEl.ownerDocument,
        formatted,
        markerStyle.font
      ) + Math.ceil(fontSize * 0.55);
  }

  if (markerHost === blockEl) return markerWidthCss;

  const hostRect = markerHost.getBoundingClientRect();
  const hostInsetCss = isRtl
    ? (blockRect.right - hostRect.right) / (scaleX || 1)
    : (hostRect.left - blockRect.left) / (scaleX || 1);

  return Math.max(0, markerWidthCss - hostInsetCss);
};

const readLeadingChromeOverhang = (
  blockEl: HTMLElement,
  blockRect: DOMRect,
  isRtl: boolean,
  scaleX: number
): number => {
  let overhang = 0;

  for (const chrome of blockEl.querySelectorAll<HTMLElement>(
    '[contenteditable="false"]'
  )) {
    if (
      chrome.hasAttribute('data-editor-root-chrome-ignore') ||
      chrome.hasAttribute('data-table-overlay') ||
      chrome.closest('[data-editor-node="element"]') !== blockEl
    ) {
      continue;
    }

    const rect = chrome.getBoundingClientRect();

    if (rect.width === 0 || rect.height === 0) continue;

    const delta = isRtl
      ? (rect.right - blockRect.right) / (scaleX || 1)
      : (blockRect.left - rect.left) / (scaleX || 1);

    if (delta > overhang) overhang = delta;
  }

  return overhang;
};

// Anchors the delegated gutter outside the block's positive inline-start
// margin, hanging first-line indent, outside CSS ::marker, and leading
// non-editable chrome (todo checkboxes, toggle chevrons) so the handle aligns
// with the document rail without overlapping markers.
const readBlockLeadingOffsetCss = (
  blockEl: HTMLElement,
  blockRect: DOMRect,
  blockStyle: CSSStyleDeclaration | undefined,
  isRtl: boolean,
  isTable: boolean,
  scaleX: number
): number => {
  if (!blockStyle) return 0;

  const marginStart = Math.max(
    0,
    Number.parseFloat(isRtl ? blockStyle.marginRight : blockStyle.marginLeft) ||
      0
  );
  const textIndent = Number.parseFloat(blockStyle.textIndent) || 0;
  const borderStart =
    Number.parseFloat(
      isRtl ? blockStyle.borderRightWidth : blockStyle.borderLeftWidth
    ) || 0;
  const paddingStart =
    Number.parseFloat(
      isRtl ? blockStyle.paddingRight : blockStyle.paddingLeft
    ) || 0;
  const hangingOverhang =
    textIndent < 0 ? Math.max(0, -textIndent - borderStart - paddingStart) : 0;

  if (isTable) {
    // Table blocks with controls already shift their border-box via `-ms-4`.
    return Math.max(marginStart, hangingOverhang);
  }

  const markerOverhang = readListMarkerOverhang(
    blockEl,
    blockRect,
    blockStyle,
    isRtl,
    scaleX
  );
  const chromeOverhang = readLeadingChromeOverhang(
    blockEl,
    blockRect,
    isRtl,
    scaleX
  );

  return Math.max(marginStart, hangingOverhang, markerOverhang, chromeOverhang);
};

type ResolvedDraggable = Readonly<{
  blockEl: HTMLElement;
  element: ElementNode;
  nodeKey: NodeKey;
  path: readonly number[];
}>;

const GUTTER_VERTICAL_SLACK_PX = 6;
const TOP_LEVEL_ADD_BUTTON_WING_PX = 24;
const NESTED_GUTTER_SLACK_PX = 4;

const resolveHoverHost = (editable: HTMLElement): HTMLElement => {
  const container = editable.closest<HTMLElement>(
    '[data-slot="editor-container"]'
  );

  if (container) return container;

  const parent = editable.parentElement;

  if (
    parent &&
    parent !== editable.ownerDocument.body &&
    parent !== editable.ownerDocument.documentElement
  ) {
    return parent;
  }

  return editable;
};

const toTargetElement = (target: EventTarget | null): HTMLElement | null =>
  target instanceof HTMLElement
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;

const getGutterNodeKey = (target: EventTarget | null): NodeKey | null =>
  (toTargetElement(target)
    ?.closest<HTMLElement>('[data-dnd-gutter-for]')
    ?.getAttribute('data-dnd-gutter-for') as NodeKey | null) ?? null;

const isOutsideEditableInteractive = (
  editable: HTMLElement,
  target: EventTarget | null
): boolean => {
  const el = toTargetElement(target);

  if (!el) return true;
  if (el.closest('[data-dnd-gutter-for]')) return true;

  const otherEditor = el.closest('[data-editor="true"]');

  if (otherEditor && otherEditor !== editable) return true;

  return (
    el.closest(
      '[role="menu"], [role="dialog"], [role="toolbar"], [data-slot="fixed-toolbar"], [data-slot="floating-toolbar"], [data-slot="popover-content"], button, a, input, textarea, select, [role="button"]'
    ) !== null
  );
};

const hasDraggableBlockChildren = (
  editor: Editor,
  element: ElementNode
): boolean =>
  element.children.some(
    (child) =>
      isElementNode(child) &&
      editor.state.schema.nodes[child.type]?.inline !== true
  );

const resolveDraggableElement = (
  editor: Editor,
  editable: HTMLElement,
  blockEl: HTMLElement
): ResolvedDraggable | null => {
  if (blockEl.closest('[data-editor="true"]') !== editable) return null;

  const rawKey = blockEl.getAttribute('data-editor-node-key') as NodeKey | null;

  if (!rawKey) return null;

  const blk = elementOf(editor, rawKey);
  const path = blk ? pathOfBlock(editor, blk.key) : null;

  if (!blk || !path || !isBlockDraggable(editor, blk.node, path, blk.key)) {
    return null;
  }

  return {
    blockEl,
    element: blk.node,
    nodeKey: blk.key,
    path,
  };
};

const isPointInBlockGutterZone = (
  editor: Editor,
  candidate: ResolvedDraggable,
  blockRect: DOMRect,
  clientX: number,
  clientY: number,
  currentHoveredKey: NodeKey | null = null
): boolean => {
  if (blockRect.width === 0 && blockRect.height === 0) {
    return false;
  }

  if (
    clientY < blockRect.top - GUTTER_VERTICAL_SLACK_PX ||
    clientY > blockRect.bottom + GUTTER_VERTICAL_SLACK_PX
  ) {
    return false;
  }

  const { blockEl, element, path } = candidate;
  const win = blockEl.ownerDocument.defaultView;
  const blockStyle = win?.getComputedStyle(blockEl);
  const isRtl = (blockStyle?.direction ?? 'ltr') === 'rtl';
  const insideCell = blockEl.closest('td,th') !== null;
  const isTable =
    hasPlugin(editor, TablePlugin) &&
    element.type === pluginElementType(editor, TablePlugin);
  const rawScaleX =
    blockEl.offsetWidth > 0 ? blockRect.width / blockEl.offsetWidth : 1;
  const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0.05 ? rawScaleX : 1;
  const leadingOffset = readBlockLeadingOffsetCss(
    blockEl,
    blockRect,
    blockStyle,
    isRtl,
    isTable,
    scaleX
  );
  const gutterWidth = insideCell ? 12 : 22;
  const outerWing =
    path.length === 1 ? TOP_LEVEL_ADD_BUTTON_WING_PX : NESTED_GUTTER_SLACK_PX;
  // Inside a table cell, an unindented block's 12px gutter sits inside the
  // cell's left padding; don't cold-activate it before the block is hovered so
  // drags starting in cell padding select table cells instead of hijacking into
  // a block drag.
  const gutterReach =
    insideCell && leadingOffset === 0 && candidate.nodeKey !== currentHoveredKey
      ? 0
      : (leadingOffset + gutterWidth + outerWing) * scaleX;

  return isRtl
    ? clientX >= blockRect.left && clientX <= blockRect.right + gutterReach
    : clientX >= blockRect.left - gutterReach && clientX <= blockRect.right;
};

const findBoxAtY = <T,>(
  count: number,
  readAt: (index: number) => Readonly<{ item: T; rect: DOMRect }> | null,
  clientY: number
): Readonly<{ item: T; rect: DOMRect }> | null => {
  if (count === 0) return null;

  const nearest = (mid: number, low: number, high: number) => {
    let down = mid;
    let up = mid + 1;

    while (down >= low || up <= high) {
      if (down >= low) {
        const hit = readAt(down);

        if (hit) return { ...hit, index: down };
        down -= 1;
      }
      if (up <= high) {
        const hit = readAt(up);

        if (hit) return { ...hit, index: up };
        up += 1;
      }
    }

    return null;
  };

  let low = 0;
  let high = count - 1;

  while (low <= high) {
    const hit = nearest((low + high) >> 1, low, high);

    if (!hit) return null;
    if (clientY < hit.rect.top) {
      high = hit.index - 1;
    } else if (clientY > hit.rect.bottom) {
      low = hit.index + 1;
    } else {
      return { item: hit.item, rect: hit.rect };
    }
  }

  const above = high >= 0 ? nearest(high, 0, high) : null;
  const below = low < count ? nearest(low, low, count - 1) : null;
  const aboveDist = above
    ? Math.max(0, clientY - above.rect.bottom)
    : Number.POSITIVE_INFINITY;
  const belowDist = below
    ? Math.max(0, below.rect.top - clientY)
    : Number.POSITIVE_INFINITY;

  if (
    aboveDist <= belowDist &&
    above &&
    aboveDist <= GUTTER_VERTICAL_SLACK_PX
  ) {
    return { item: above.item, rect: above.rect };
  }
  if (below && belowDist <= GUTTER_VERTICAL_SLACK_PX) {
    return { item: below.item, rect: below.rect };
  }

  return null;
};

const findBlockElementInDirectChild = (
  child: HTMLElement,
  editable: HTMLElement
): HTMLElement | null => {
  if (child.getAttribute('data-editor-node') === 'element') return child;

  const nested = child.querySelector<HTMLElement>(
    '[data-editor-node="element"]'
  );

  return nested && nested.closest('[data-editor="true"]') === editable
    ? nested
    : null;
};

const resolveChildDraggableAtPoint = (
  editor: Editor,
  editable: HTMLElement,
  containerKey: NodeKey,
  containerElement: ElementNode,
  containerPath: readonly number[],
  clientX: number,
  clientY: number,
  currentHoveredKey: NodeKey | null = null
): ResolvedDraggable | null => {
  const containerBlock = elementOf(editor, containerKey);
  if (!containerBlock) return null;
  const { children } = containerElement;
  const childEntries: Array<{
    key: NodeKey;
    node: ElementNode;
    index: number;
  }> = [];
  let pos = containerBlock.at + 1;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const w = widthOf(editor.state, child);
    if (isElementNode(child)) {
      const resolved = editor.doc
        .resolve(point(pos + 1, containerBlock.root))
        .at(-1);
      if (resolved) {
        childEntries.push({ index: i, key: resolved.key, node: child });
      }
    }
    pos += w;
  }

  const hit = findBoxAtY(
    childEntries.length,
    (idx) => {
      const childEntry = childEntries[idx];
      const domNode = resolveDOMNode(editor, childEntry.key);

      if (
        !(domNode instanceof HTMLElement) ||
        !editable.contains(domNode) ||
        domNode.closest('[data-editor="true"]') !== editable
      ) {
        return null;
      }

      const rect = domNode.getBoundingClientRect();

      if (rect.width === 0 && rect.height === 0) return null;

      return {
        item: {
          blockEl: domNode,
          element: childEntry.node,
          key: childEntry.key,
          path: [...containerPath, childEntry.index],
        },
        rect,
      };
    },
    clientY
  );

  if (!hit) return null;

  const { blockEl, element, key, path } = hit.item;

  if (
    hasDraggableBlockChildren(editor, element) &&
    !isBlockDraggable(editor, element, path, key) &&
    clientX >= hit.rect.left &&
    clientX <= hit.rect.right
  ) {
    const deeper = resolveChildDraggableAtPoint(
      editor,
      editable,
      key,
      element,
      path,
      clientX,
      clientY,
      currentHoveredKey
    );

    if (deeper) return deeper;
  }

  const candidate = resolveDraggableElement(editor, editable, blockEl);

  if (
    candidate &&
    isPointInBlockGutterZone(
      editor,
      candidate,
      hit.rect,
      clientX,
      clientY,
      currentHoveredKey
    )
  ) {
    return candidate;
  }

  return null;
};

const resolveActiveHoveredDescendant = (
  editor: Editor,
  editable: HTMLElement,
  containerPath: readonly number[],
  clientX: number,
  clientY: number,
  currentHoveredKey: NodeKey | null
): ResolvedDraggable | null => {
  if (!currentHoveredKey) return null;

  const hoveredPath = pathOfBlock(editor, currentHoveredKey);

  if (
    !hoveredPath ||
    hoveredPath.length <= containerPath.length ||
    !containerPath.every((segment, index) => hoveredPath[index] === segment)
  ) {
    return null;
  }

  const blockEl = findBlockElement(editable, currentHoveredKey);

  if (!blockEl) return null;

  const candidate = resolveDraggableElement(editor, editable, blockEl);

  if (!candidate) return null;

  return isPointInBlockGutterZone(
    editor,
    candidate,
    blockEl.getBoundingClientRect(),
    clientX,
    clientY,
    currentHoveredKey
  )
    ? candidate
    : null;
};

const resolveDraggableFromTarget = (
  editor: Editor,
  editable: HTMLElement,
  target: EventTarget | null
): ResolvedDraggable | null => {
  const startNode = toTargetElement(target);

  if (!startNode || !editable.contains(startNode)) return null;

  let current: HTMLElement | null = startNode.closest<HTMLElement>(
    '[data-editor-node="element"]'
  );

  while (current && editable.contains(current)) {
    const resolved = resolveDraggableElement(editor, editable, current);

    if (resolved) return resolved;

    current =
      current.parentElement?.closest<HTMLElement>(
        '[data-editor-node="element"]'
      ) ?? null;
  }

  return null;
};

const resolveDraggableAtPoint = (
  editor: Editor,
  editable: HTMLElement,
  target: EventTarget | null,
  clientX: number | null,
  clientY: number | null,
  currentHoveredKey: NodeKey | null = null
): ResolvedDraggable | null => {
  if (editor.readOnly) return null;

  const hasCoords =
    clientX !== null &&
    clientY !== null &&
    Number.isFinite(clientX) &&
    Number.isFinite(clientY);
  const startNode = toTargetElement(target);

  if (startNode && editable.contains(startNode)) {
    const nearestEl = startNode.closest<HTMLElement>(
      '[data-editor-node="element"]'
    );

    if (
      nearestEl &&
      editable.contains(nearestEl) &&
      nearestEl.closest('[data-editor="true"]') === editable
    ) {
      if (hasCoords) {
        const nearestKey = nearestEl.getAttribute(
          'data-editor-node-key'
        ) as NodeKey | null;
        const nearestBlock = nearestKey ? elementOf(editor, nearestKey) : null;
        const nearestPath = nearestBlock
          ? pathOfBlock(editor, nearestBlock.key)
          : null;

        if (
          nearestBlock &&
          nearestPath &&
          hasDraggableBlockChildren(editor, nearestBlock.node)
        ) {
          const activeChild = resolveActiveHoveredDescendant(
            editor,
            editable,
            nearestPath,
            clientX,
            clientY,
            currentHoveredKey
          );

          if (activeChild) return activeChild;

          if (
            !isBlockDraggable(
              editor,
              nearestBlock.node,
              nearestPath,
              nearestBlock.key
            )
          ) {
            const childMatch = resolveChildDraggableAtPoint(
              editor,
              editable,
              nearestBlock.key,
              nearestBlock.node,
              nearestPath,
              clientX,
              clientY,
              currentHoveredKey
            );

            if (childMatch) return childMatch;
          }
        }
      }

      return resolveDraggableFromTarget(editor, editable, target);
    }
  } else if (isOutsideEditableInteractive(editable, target)) {
    return null;
  }

  if (!hasCoords) return null;

  const editableRect = editable.getBoundingClientRect();

  if (
    clientY < editableRect.top - GUTTER_VERTICAL_SLACK_PX ||
    clientY > editableRect.bottom + GUTTER_VERTICAL_SLACK_PX
  ) {
    return null;
  }

  const findChildBoxAtY = (children: HTMLCollection) =>
    findBoxAtY(
      children.length,
      (index) => {
        const child = children[index];

        if (!(child instanceof HTMLElement)) return null;

        const rect = child.getBoundingClientRect();

        if (rect.width === 0 && rect.height === 0) return null;

        return { item: child, rect };
      },
      clientY
    );

  let hit = findChildBoxAtY(editable.children);

  if (hit?.item.hasAttribute('data-editor-chunk')) {
    hit = findChildBoxAtY(hit.item.children);
  }

  if (!hit) return null;

  const blockEl = findBlockElementInDirectChild(hit.item, editable);

  if (!blockEl) return null;

  const candidate = resolveDraggableElement(editor, editable, blockEl);

  if (!candidate) return null;

  const blockRect =
    blockEl === hit.item ? hit.rect : blockEl.getBoundingClientRect();

  return isPointInBlockGutterZone(
    editor,
    candidate,
    blockRect,
    clientX,
    clientY,
    currentHoveredKey
  )
    ? candidate
    : null;
};

const collectOwnLockedKeys = (
  editor: Editor,
  root?: string
): readonly NodeKey[] => {
  if (!hasPlugin(editor, CoreLockPlugin)) return EMPTY_NODE_KEYS;

  const keys: NodeKey[] = [];
  for (const blk of allBlocks(editor, root)) {
    if (blk.node.locked !== true) continue;
    const path = pathOfBlock(editor, blk.key);
    if (path && isBlockGutterEligible(editor, blk.node, path, blk.key)) {
      keys.push(blk.key);
    }
  }

  return keys.length > 0 ? keys : EMPTY_NODE_KEYS;
};

const cloneForDuplicate = (node: NodeJSON): NodeJSON => {
  if (!isElementNode(node)) return { ...node };
  const { id: _id, ...rest } = node;
  return {
    ...rest,
    children: node.children.map(cloneForDuplicate),
  };
};

const buildHandleMenuActions = (
  editor: Editor,
  element: ElementNode,
  nodeKey: NodeKey
): DndBlockActions => {
  const base = dndBlockActions(editor, nodeKey);
  const keys = base.keys.length > 0 ? base.keys : [nodeKey];
  const hasColumns = Boolean(editor.state.schema.nodes.columnGroup);
  const beside = hasColumns ? base.beside : [];

  let lockState: 'inherited' | 'none' | 'own' = 'none';
  if (hasPlugin(editor, CoreLockPlugin)) {
    if (keys.some((k) => isOwnLocked(editor, k))) {
      lockState = 'own';
    } else if (keys.some((k) => isLocked(editor, k))) {
      lockState = 'inherited';
    }
  }
  const locked = lockState !== 'none';

  const lastKey = keys.at(-1);
  const clones = keys.flatMap((k) => {
    const blk = elementOf(editor, k);
    return blk ? [cloneForDuplicate(blk.node)] : [];
  });
  const lastBlk = lastKey ? elementOf(editor, lastKey) : null;
  const canDuplicate =
    !editor.readOnly &&
    Boolean(lastBlk) &&
    clones.length > 0 &&
    editor.can((tx) => {
      if (!lastBlk) return;
      replace(
        tx,
        lastBlk.end + 1,
        lastBlk.end + 1,
        lastBlk.root,
        clones,
        'precise'
      );
    });

  const canRemove =
    !editor.readOnly &&
    !(
      hasPlugin(editor, CoreLockPlugin) && keys.some((k) => isLocked(editor, k))
    );

  return {
    ...base,
    beside,
    canDuplicate,
    canRemove,
    keys,
    lockState,
    locked,
  };
};

const sameNodeKeys = (left: readonly NodeKey[], right: readonly NodeKey[]) =>
  left.length === right.length &&
  left.every((key, index) => key === right[index]);

const dndBlockMenuOpeners = new WeakMap<Editor, () => boolean>();

const resolveKeyboardBlockMenuTarget = (
  editor: Editor,
  editable: HTMLElement | null
): { element: ElementNode; nodeKey: NodeKey } | null => {
  const entry = readMenuBlocks(editor)[0];

  if (!entry || !isElementNode(entry[0])) return null;

  let currentKey: NodeKey = entry[1];
  let currentNode: ElementNode = entry[0];

  while (true) {
    const currentPath = pathOfBlock(editor, currentKey);
    if (
      currentPath &&
      isBlockDraggable(editor, currentNode, currentPath, currentKey)
    ) {
      return { element: currentNode, nodeKey: currentKey };
    }

    const parentBlock = parentBlockOf(editor, currentKey);
    if (!parentBlock) break;

    currentKey = parentBlock.key;
    currentNode = parentBlock.node;
  }

  if (findBlockElement(editable, entry[1])) {
    return { element: entry[0], nodeKey: entry[1] };
  }

  return null;
};

type DndActiveMenu = Readonly<{
  blockEl: HTMLElement | null;
  editor: Editor;
  element: ElementNode;
  menu: HandleMenuState;
  menuExtension: BlockHandleMenuExtension | null;
  nodeKey: NodeKey;
}>;

type DndOverlayStateValue = Readonly<{
  activeMenu: DndActiveMenu | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  hasTableCellSelection: boolean;
  hoveredKey: NodeKey | null;
  inkDrawActive: boolean;
  isCoarsePointer: boolean;
  lockedKeys: readonly NodeKey[];
  nodeSelectedKeys: readonly NodeKey[];
  onGutterButtonActive: (nodeKey: NodeKey, active: boolean) => void;
  onGutterPointerEnter: (nodeKey: NodeKey) => void;
  onGutterPointerLeave: (
    nodeKey: NodeKey,
    relatedTarget: EventTarget | null
  ) => void;
  onMenuOpenChange: (open: boolean) => void;
  openMenu: (
    event: Pick<React.SyntheticEvent<HTMLButtonElement>, 'currentTarget'>,
    editor: Editor,
    element: ElementNode,
    nodeKey: NodeKey,
    menuExtension: BlockHandleMenuExtension | null
  ) => void;
  suppressTooltip: boolean;
}>;

const DndOverlayStateContext = React.createContext<DndOverlayStateValue | null>(
  null
);

function HandleActionsMenuContent({
  editor,
  element,
  handleRef,
  menu,
  menuExtension: explicitMenuExtension,
  onOpenChange,
  open,
}: {
  editor: Editor;
  element: ElementNode;
  handleRef: React.RefObject<HTMLButtonElement | null>;
  menu: HandleMenuState;
  menuExtension?: BlockHandleMenuExtension | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const contextMenuExtension = React.useContext(BlockHandleMenuContext);
  const menuExtension = explicitMenuExtension ?? contextMenuExtension;
  const nodes = (): readonly NodeKey[] => menu.keys;
  const blockSelection = () => dndBlockSelection(editor, element);
  const moveBlocks = (to: 'next' | 'previous') => {
    const keys = nodes();
    const target = siblingMoveTarget(editor, keys, to);
    if (!target || keys.length === 0) return;
    editor.update((tx) => {
      for (const key of keys) move(tx, key, target);
    });
  };
  const setLocked = (locked: boolean) => {
    const keys = nodes();

    editor.update((tx) => {
      for (const key of keys) {
        if (locked) lockNodes(tx, { at: key });
        else unlockNodes(tx, { at: key });
      }
    });
  };
  const besideActions: HandleAction[] = menu.beside.map(({ direction }) => ({
    icon: <Columns2Icon />,
    label:
      direction === 'previous' ? 'Move beside previous' : 'Move beside next',
    run: () => {
      moveBlocks(direction);
    },
  }));
  const lockKeys = hasPlugin(editor, LockPlugin)
    ? pluginShortcuts(editor, LockPlugin).find(
        (shortcut) => shortcut.name === 'toggle'
      )?.keys
    : undefined;
  const lockAction: HandleAction[] = hasPlugin(editor, CoreLockPlugin)
    ? [
        menu.lockState === 'own'
          ? {
              icon: <LockOpenIcon />,
              keys: lockKeys,
              label: 'Unlock block',
              run: () => setLocked(false),
            }
          : menu.lockState === 'inherited'
            ? {
                disabled: true,
                icon: <LockIcon />,
                label: 'Locked by parent',
                run: () => {},
              }
            : {
                icon: <LockIcon />,
                keys: lockKeys,
                label: 'Lock block',
                run: () => setLocked(true),
              },
      ]
    : [];

  return (
    <HandleActionsMenu
      className="start-0 top-(--editor-gutter-top) h-6 w-4.5"
      footer={<BlockMenuFooter />}
      open={open}
      rtl={menu.rtl}
      triggerRef={handleRef}
      onOpenChange={onOpenChange}
    >
      <BlockMenuHeader />
      <BlockMenuQuickActions>
        <BlockMenuQuickAction
          disabled={!menu.canDuplicate}
          icon={<CopyIcon />}
          keys={DUPLICATE_BLOCK_KEYS}
          label="Duplicate"
          onSelect={() => {
            const at = blockSelection();

            if (at && at.keys.length > 0) {
              editor.update((tx) => {
                const lastKey = at.keys.at(-1);
                if (!lastKey) return;
                const copyNodes = at.keys.flatMap((key) => {
                  const blk = elementOf(tx, key);
                  return blk ? [cloneForDuplicate(blk.node)] : [];
                });
                if (copyNodes.length > 0) {
                  insertBlocks(tx, copyNodes, lastKey, 'after');
                }
              });
            }
          }}
        />
        <BlockMenuQuickAction
          icon={<Link2Icon />}
          keys={BLOCK_LINK_KEYS}
          label="Copy link"
          searchLabel="Copy link to block"
          onSelect={() => {
            void copyBlockLink(editor, element);
          }}
        />
        {menuExtension?.quickActions}
        <BlockMenuQuickAction
          disabled={!menu.canRemove}
          icon={<Trash2Icon />}
          label="Delete"
          shortcut="Del"
          variant="destructive"
          onSelect={() => {
            const at = blockSelection();

            if (at) {
              editor.update((tx) => {
                for (const key of [...at.keys].reverse()) {
                  removeNode(tx, key);
                }
              });
            }
          }}
        />
      </BlockMenuQuickActions>
      <BlockMenuSeparator />
      {menuExtension?.start}
      <BlockMenuLayout>
        <HandleActionItems
          actions={[
            {
              disabled: !menu.canMoveUp,
              icon: <ArrowUpIcon />,
              label: 'Move up',
              run: () => moveBlocks('previous'),
            },
            {
              disabled: !menu.canMoveDown,
              icon: <ArrowDownIcon />,
              label: 'Move down',
              run: () => moveBlocks('next'),
            },
            ...besideActions,
          ]}
        />
        {menuExtension?.layout}
      </BlockMenuLayout>
      <BlockMenuSeparator />
      {menuExtension?.end}
      <HandleActionItems
        actions={[
          {
            disabled: !menu.canRemove,
            icon: <ScissorsIcon />,
            label: 'Cut',
            run: () => {
              const keys = nodes();
              const text = keys.map((key) => textOf(editor, key)).join('\n');
              void globalThis.navigator?.clipboard?.writeText(text);
              editor.update((tx) => {
                for (const key of [...keys].reverse()) {
                  removeNode(tx, key);
                }
              });
            },
          },
          ...lockAction,
        ]}
      />
    </HandleActionsMenu>
  );
}

const preventGutterCopyFlash = (event: React.DragEvent<HTMLDivElement>) => {
  if (
    event.defaultPrevented ||
    !event.dataTransfer?.types.includes('application/x-editor-drag-session')
  ) {
    return;
  }

  event.preventDefault();
  event.dataTransfer.dropEffect =
    event.altKey || event.ctrlKey ? 'copy' : 'move';
};

function DndBlockGutterOverlay({
  activeMenu,
  editableRef,
  inheritedLocked,
  isHovered,
  isNodeSelected,
  nodeKey,
  onGutterButtonActive,
  onGutterPointerEnter,
  onGutterPointerLeave,
  onMenuOpenChange,
  openMenu,
  ownLocked,
  suppressTooltip,
}: {
  activeMenu: DndActiveMenu | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  inheritedLocked: boolean;
  isHovered: boolean;
  isNodeSelected: boolean;
  nodeKey: NodeKey;
  onGutterButtonActive: (nodeKey: NodeKey, active: boolean) => void;
  onGutterPointerEnter: (nodeKey: NodeKey) => void;
  onGutterPointerLeave: (
    nodeKey: NodeKey,
    relatedTarget: EventTarget | null
  ) => void;
  onMenuOpenChange: (open: boolean) => void;
  openMenu: DndOverlayStateValue['openMenu'];
  ownLocked: boolean;
  suppressTooltip: boolean;
}) {
  const editor = useEditor();
  const menuExtension = React.useContext(BlockHandleMenuContext);
  const gutterRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLButtonElement>(null);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const blockMenuShortcut = useFormatShortcut()(BLOCK_MENU_KEYS);

  const entry = useEditorSelector(
    (innerEditor) => {
      const blk = elementOf(innerEditor, nodeKey);
      const path = blk ? pathOfBlock(innerEditor, blk.key) : null;

      if (!blk || !path) return null;

      return { element: blk.node, path };
    },
    {
      editor,
      equalityFn: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.element === right.element &&
          left.path.length === right.path.length &&
          left.path.every((segment, index) => segment === right.path[index])),
    }
  );

  const element = entry?.element ?? null;
  const path = entry?.path ?? null;
  const topLevel = path?.length === 1;
  const isTable =
    element !== null &&
    hasPlugin(editor, TablePlugin) &&
    element.type === pluginElementType(editor, TablePlugin);
  const actionsOpen = activeMenu?.nodeKey === nodeKey;
  const tooltipSuppressed = suppressTooltip || actionsOpen;
  const [prevTooltipSuppressed, setPrevTooltipSuppressed] =
    React.useState(tooltipSuppressed);

  if (prevTooltipSuppressed !== tooltipSuppressed) {
    setPrevTooltipSuppressed(tooltipSuppressed);
    if (tooltipSuppressed && tooltipOpen) {
      setTooltipOpen(false);
    }
  }

  React.useLayoutEffect(() => {
    const gutterEl = gutterRef.current;
    const editable = editableRef.current;

    if (!gutterEl || !editable || !element) return undefined;

    const syncPosition = () => {
      const blockEl = findBlockElement(editable, nodeKey);

      if (!blockEl) {
        gutterEl.style.visibility = 'hidden';
        return;
      }

      const insideCell = blockEl.closest('td,th') !== null;
      const gutterWidth = insideCell ? 12 : 22;

      gutterEl.style.width = `${gutterWidth}px`;
      gutterEl.toggleAttribute('data-dnd-inside-cell', insideCell);

      const offsetParent = gutterEl.offsetParent as HTMLElement | null;
      const blockRect = blockEl.getBoundingClientRect();
      const win = blockEl.ownerDocument.defaultView;
      const blockStyle = win?.getComputedStyle(blockEl);
      const isRtl = (blockStyle?.direction ?? 'ltr') === 'rtl';
      const nextDir = isRtl ? 'rtl' : 'ltr';

      if (gutterEl.dir !== nextDir) {
        gutterEl.dir = nextDir;
      }

      if (offsetParent) {
        const parentRect = offsetParent.getBoundingClientRect();
        const doc = offsetParent.ownerDocument;
        const isRootOffsetParent =
          offsetParent === doc.body || offsetParent === doc.documentElement;
        const scrollLeft = isRootOffsetParent ? 0 : offsetParent.scrollLeft;
        const scrollTop = isRootOffsetParent ? 0 : offsetParent.scrollTop;
        const scaleX =
          offsetParent.offsetWidth > 0
            ? parentRect.width / offsetParent.offsetWidth
            : 1;
        const scaleY =
          offsetParent.offsetHeight > 0
            ? parentRect.height / offsetParent.offsetHeight
            : 1;
        const leadingOffset = readBlockLeadingOffsetCss(
          blockEl,
          blockRect,
          blockStyle,
          isRtl,
          isTable,
          scaleX || 1
        );
        const left = isRtl
          ? (blockRect.right - parentRect.left) / (scaleX || 1) +
            scrollLeft -
            offsetParent.clientLeft +
            leadingOffset
          : (blockRect.left - parentRect.left) / (scaleX || 1) +
            scrollLeft -
            offsetParent.clientLeft -
            gutterWidth -
            leadingOffset;
        const top =
          (blockRect.top - parentRect.top) / (scaleY || 1) +
          scrollTop -
          offsetParent.clientTop;
        const height = blockRect.height / (scaleY || 1);

        gutterEl.style.left = `${left}px`;
        gutterEl.style.top = `${top}px`;
        gutterEl.style.height = `${height}px`;
      } else {
        const leadingOffset = readBlockLeadingOffsetCss(
          blockEl,
          blockRect,
          blockStyle,
          isRtl,
          isTable,
          1
        );

        gutterEl.style.left = isRtl
          ? `${blockRect.right + leadingOffset}px`
          : `${blockRect.left - gutterWidth - leadingOffset}px`;
        gutterEl.style.top = `${blockRect.top}px`;
        gutterEl.style.height = `${blockRect.height}px`;
      }

      const gutterTop = readDndGutterTop(editor, element, blockEl);

      if (gutterTop !== null) {
        gutterEl.style.setProperty(
          '--editor-gutter-top',
          `${Math.round(gutterTop)}px`
        );
      }

      gutterEl.style.visibility = '';
    };

    syncPosition();

    const blockEl = findBlockElement(editable, nodeKey);
    const offsetParent = gutterEl.offsetParent as HTMLElement | null;
    const win = editable.ownerDocument.defaultView;
    const stopResize = observeResize([editable, blockEl], syncPosition);

    const mutationObserver =
      typeof MutationObserver === 'function' && blockEl
        ? new MutationObserver(syncPosition)
        : null;

    if (mutationObserver && blockEl) {
      mutationObserver.observe(blockEl, {
        attributeFilter: ['data-list-marker', 'dir', 'start', 'style'],
        attributes: true,
        subtree: true,
      });
      mutationObserver.observe(editable, {
        attributeFilter: ['dir'],
        attributes: true,
      });
    }

    win?.addEventListener('resize', syncPosition);
    win?.addEventListener('scroll', syncPosition, { passive: true });
    if (offsetParent && offsetParent !== editable) {
      offsetParent.addEventListener('scroll', syncPosition, { passive: true });
    }
    editable.addEventListener('scroll', syncPosition, true);

    return () => {
      stopResize();
      mutationObserver?.disconnect();
      win?.removeEventListener('resize', syncPosition);
      win?.removeEventListener('scroll', syncPosition);
      if (offsetParent && offsetParent !== editable) {
        offsetParent.removeEventListener('scroll', syncPosition);
      }
      editable.removeEventListener('scroll', syncPosition, true);
    };
  }, [editableRef, editor, element, isTable, nodeKey, path]);

  if (!element || !path) return null;

  const showLockHandle = ownLocked || inheritedLocked;
  const handleButton = (
    <button
      ref={handleRef}
      aria-expanded={actionsOpen}
      aria-haspopup="menu"
      aria-label={
        ownLocked
          ? 'Locked block actions'
          : inheritedLocked
            ? 'Locked by parent actions'
            : 'Drag block'
      }
      className={cn(
        'flex h-6 w-4.5 items-center justify-center rounded-sm p-0 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground in-data-dnd-inside-cell:w-3',
        inheritedLocked ? 'cursor-pointer' : 'cursor-grab',
        showLockHandle &&
          'text-amber-700/70 dark:text-amber-400/75 [&_svg]:size-3.5'
      )}
      data-editor-prevent-deselect
      data-editor-selectable
      draggable={!inheritedLocked}
      type="button"
      onClick={(event) => {
        openMenu(event, editor, element, nodeKey, menuExtension);
      }}
      onContextMenu={(event) => {
        dndSelectBlocks(editor, element);

        const editable = editableRef.current;
        const contextTarget = editable?.parentElement;

        if (!contextTarget || event.defaultPrevented) return;

        const win = event.currentTarget.ownerDocument.defaultView;
        const MouseEventCtor = win?.MouseEvent ?? MouseEvent;
        const forwarded = new MouseEventCtor('contextmenu', {
          bubbles: true,
          button: event.button,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
        });

        if (!contextTarget.dispatchEvent(forwarded)) {
          event.preventDefault();
        }
      }}
      onDragStart={
        inheritedLocked
          ? undefined
          : (event) => {
              setTooltipOpen(false);
              onMenuOpenChange(false);
              onGutterButtonActive(nodeKey, false);
              startBlockDrag(editor, event, element);
            }
      }
    >
      {showLockHandle ? LOCK_HANDLE_ICON : DRAG_HANDLE_ICON}
    </button>
  );

  return (
    <Gutter
      ref={gutterRef}
      actionsOpen={actionsOpen}
      className={cn(
        'start-auto end-auto',
        (isHovered || actionsOpen || ownLocked) && 'flex! opacity-100',
        isNodeSelected && 'flex!'
      )}
      data-dnd-gutter-for={nodeKey}
      data-locked={ownLocked ? 'true' : undefined}
      onPointerEnter={() => onGutterPointerEnter(nodeKey)}
      onPointerLeave={(event) =>
        onGutterPointerLeave(nodeKey, event.relatedTarget)
      }
    >
      <div
        className="pointer-events-auto absolute end-1 top-(--editor-gutter-top) flex items-center in-data-dnd-inside-cell:end-0"
        onBlur={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            onGutterButtonActive(nodeKey, false);
          }
        }}
        onDragEnter={preventGutterCopyFlash}
        onDragOver={preventGutterCopyFlash}
        onFocus={() => onGutterButtonActive(nodeKey, true)}
        onPointerEnter={() => onGutterButtonActive(nodeKey, true)}
        onPointerLeave={() => onGutterButtonActive(nodeKey, false)}
      >
        {topLevel &&
          !inheritedLocked &&
          (!ownLocked || isHovered || actionsOpen) && (
            <button
              aria-label="Add block below"
              className="flex h-6 w-4.5 cursor-pointer items-center justify-center rounded-sm p-0 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              data-editor-prevent-deselect
              data-editor-selectable
              type="button"
              onClick={() => addBlockBelow(editor, element)}
            >
              {ADD_BLOCK_ICON}
            </button>
          )}
        <Tooltip
          open={!tooltipSuppressed && tooltipOpen}
          onOpenChange={(next) => {
            setTooltipOpen(tooltipSuppressed ? false : next);
          }}
        >
          <TooltipTrigger asChild>{handleButton}</TooltipTrigger>
          <TooltipContent>
            {ownLocked
              ? 'Locked block, Option/Alt-drag to copy, click for actions'
              : inheritedLocked
                ? 'Locked by parent, click for actions'
                : blockMenuShortcut
                  ? `Drag to move, click for actions (${blockMenuShortcut.label})`
                  : 'Drag to move, click for actions'}
          </TooltipContent>
        </Tooltip>
      </div>
      {actionsOpen && activeMenu && (
        <HandleActionsMenuContent
          editor={activeMenu.editor}
          element={activeMenu.element}
          handleRef={handleRef}
          menu={activeMenu.menu}
          menuExtension={activeMenu.menuExtension}
          open
          onOpenChange={onMenuOpenChange}
        />
      )}
    </Gutter>
  );
}

type SharedHashHub = {
  listeners: Set<() => void>;
  onHashChange: () => void;
};

const SHARED_HASH_HUBS = new WeakMap<Window, SharedHashHub>();

const subscribeSharedHashChange = (
  win: Window,
  listener: () => void
): (() => void) => {
  let hub = SHARED_HASH_HUBS.get(win);

  if (!hub) {
    const listeners = new Set<() => void>();
    const onHashChange = () => {
      for (const callback of listeners) callback();
    };

    win.addEventListener('hashchange', onHashChange);
    hub = { listeners, onHashChange };
    SHARED_HASH_HUBS.set(win, hub);
  }
  hub.listeners.add(listener);

  return () => {
    const activeHub = SHARED_HASH_HUBS.get(win);

    if (!activeHub) return;
    activeHub.listeners.delete(listener);
    if (activeHub.listeners.size === 0) {
      win.removeEventListener('hashchange', activeHub.onHashChange);
      SHARED_HASH_HUBS.delete(win);
    }
  };
};

type SharedDndStyleEntry = {
  count: number;
  element: HTMLStyleElement;
};

const SHARED_DND_STYLES = new WeakMap<Document, SharedDndStyleEntry>();

const retainSharedDndStyles = (doc: Document): (() => void) => {
  let entry = SHARED_DND_STYLES.get(doc);

  if (!entry) {
    const element = doc.createElement('style');

    element.setAttribute('data-dnd-styles', '');
    element.textContent = DND_BLOCK_STYLES;
    (doc.head ?? doc.documentElement)?.append(element);
    entry = { count: 0, element };
    SHARED_DND_STYLES.set(doc, entry);
  }
  entry.count += 1;

  return () => {
    const active = SHARED_DND_STYLES.get(doc);

    if (!active) return;
    active.count -= 1;
    if (active.count <= 0) {
      active.element.remove();
      SHARED_DND_STYLES.delete(doc);
    }
  };
};

const isInsideActiveGutter = (
  node: EventTarget | null,
  key: NodeKey
): boolean => {
  if (!(node instanceof Node)) return false;
  const el = node instanceof HTMLElement ? node : node.parentElement;
  return (
    el
      ?.closest('[data-dnd-gutter-for]')
      ?.getAttribute('data-dnd-gutter-for') === key
  );
};

const isInkFrozenEditable = (editable: HTMLElement | null): boolean =>
  editable?.getAttribute('data-ink-frozen') === 'true' ||
  editable?.getAttribute('data-editor-draw-active') === 'true';

const subscribeInkFrozen = (
  editable: HTMLElement | null,
  listener: () => void
): (() => void) => {
  if (!editable) return () => {};

  editable.addEventListener('editor-dom-freeze-change', listener);

  return () => {
    editable.removeEventListener('editor-dom-freeze-change', listener);
  };
};

const readFalse = () => false;

const COARSE_POINTER_QUERY = '(pointer: coarse)';

function useEditableCoarsePointer(
  editableRef: React.RefObject<HTMLDivElement | null>,
  editor: Editor
): boolean {
  const resolveView = () =>
    editableRef.current?.ownerDocument?.defaultView ??
    resolveWindow(editor) ??
    (typeof window === 'undefined' ? null : window);

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        const view =
          editableRef.current?.ownerDocument?.defaultView ??
          resolveWindow(editor) ??
          (typeof window === 'undefined' ? null : window);
        const media = view?.matchMedia?.(COARSE_POINTER_QUERY);

        if (!media) return () => {};

        media.addEventListener('change', onChange);

        return () => media.removeEventListener('change', onChange);
      },
      [editableRef, editor]
    ),
    () => resolveView()?.matchMedia?.(COARSE_POINTER_QUERY).matches ?? false,
    readFalse
  );
}

function useInkDrawActive(
  editableRef: React.RefObject<HTMLDivElement | null>
): boolean {
  return React.useSyncExternalStore(
    React.useCallback(
      (listener: () => void) =>
        subscribeInkFrozen(editableRef.current, listener),
      [editableRef]
    ),
    () => isInkFrozenEditable(editableRef.current),
    readFalse
  );
}

type ColdDndDocumentHub = {
  count: number;
  detach: () => void;
  roots: WeakMap<HTMLElement, Set<(event: PointerEvent | DragEvent) => void>>;
};

const COLD_DND_HUBS_BY_DOCUMENT = new WeakMap<Document, ColdDndDocumentHub>();
const COLD_DND_WAKE_EVENTS = [
  'pointerover',
  'pointerdown',
  'dragenter',
  'dragover',
] as const;

const getOrCreateColdDndHub = (doc: Document): ColdDndDocumentHub => {
  const existing = COLD_DND_HUBS_BY_DOCUMENT.get(doc);

  if (existing) return existing;

  const handleEvent = (event: Event) => {
    if (hub.count === 0) return;
    let current = event.target as Node | null;

    while (current) {
      if (current.nodeType === 1) {
        const el = current as HTMLElement;
        const wakes = hub.roots.get(el);

        if (wakes && wakes.size > 0) {
          for (const wake of wakes) {
            wake(event as PointerEvent | DragEvent);
          }

          return;
        }
      }
      current = current.parentNode;
    }
  };

  for (const type of COLD_DND_WAKE_EVENTS) {
    doc.addEventListener(type, handleEvent, true);
  }

  const hub: ColdDndDocumentHub = {
    count: 0,
    detach: () => {
      for (const type of COLD_DND_WAKE_EVENTS) {
        doc.removeEventListener(type, handleEvent, true);
      }
      COLD_DND_HUBS_BY_DOCUMENT.delete(doc);
    },
    roots: new WeakMap(),
  };

  COLD_DND_HUBS_BY_DOCUMENT.set(doc, hub);

  return hub;
};

const registerColdDndEditable = (
  editable: HTMLElement,
  wake: (event: PointerEvent | DragEvent) => void
): (() => void) => {
  const doc = editable.ownerDocument;

  if (!doc) return () => {};

  const hub = getOrCreateColdDndHub(doc);
  const hoverHost = resolveHoverHost(editable);
  const targets = hoverHost === editable ? [editable] : [editable, hoverHost];
  let active = true;

  const addWake = (host: HTMLElement) => {
    let set = hub.roots.get(host);

    if (!set) {
      set = new Set();
      hub.roots.set(host, set);
    }
    set.add(wake);
  };

  const removeWake = (host: HTMLElement) => {
    const set = hub.roots.get(host);

    if (!set) return;
    set.delete(wake);
    if (set.size === 0) hub.roots.delete(host);
  };

  const cleanup = () => {
    if (!active) return;
    active = false;
    for (const host of targets) {
      removeWake(host);
    }
    hub.count -= 1;
    if (hub.count <= 0) {
      hub.detach();
    }
  };

  hub.count += 1;
  for (const host of targets) {
    addWake(host);
  }

  return cleanup;
};

type InitialDndWakeState = Readonly<{
  clientX: number | null;
  clientY: number | null;
  editable: HTMLElement;
  pointerOverTarget: EventTarget | null;
}>;

const shouldDndOverlayStartActive = (
  editor: Editor,
  root?: string
): boolean => {
  const win = globalThis.window;

  if (win && decodeBlockHash(win.location.hash)) return true;
  if (selectionOf(editor) !== null) return true;
  if (collectOwnLockedKeys(editor, root).length > 0) return true;

  return false;
};

const POINTER_WAKE_DELTA_PX = 4;

const MODIFIER_ONLY_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift',
]);

const TYPING_NAV_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'Backspace',
  'Delete',
  'Enter',
  'Tab',
]);

const isTypingKeyDown = (event: KeyboardEvent): boolean => {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    typeof event.key !== 'string'
  ) {
    return false;
  }
  if (MODIFIER_ONLY_KEYS.has(event.key)) return false;

  return event.key.length === 1 || TYPING_NAV_KEYS.has(event.key);
};

function ActiveDndOverlayController({
  editableRef,
  initialWakeEventRef,
  openMenuFromKeyboardRef,
  pendingKeyboardOpenRef,
  root,
  stateSetterRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  initialWakeEventRef: React.RefObject<InitialDndWakeState | null>;
  openMenuFromKeyboardRef: React.RefObject<(() => boolean) | null>;
  pendingKeyboardOpenRef: React.RefObject<boolean>;
  root?: string;
  stateSetterRef: React.RefObject<
    React.Dispatch<React.SetStateAction<DndOverlayStateValue | null>>
  >;
}) {
  const editor = useEditor();
  const isCoarsePointer = useEditableCoarsePointer(editableRef, editor);
  const inkDrawActive = useInkDrawActive(editableRef);
  const floatingYielded = useFloatingToolbarYielded('desktop').yielded;
  const genericOverlayOpen = useEditorOverlayOpen();
  const editorOverlayOpen = floatingYielded || genericOverlayOpen;
  const [typingSuppressed, setTypingSuppressed] = React.useState(false);
  const typingSuppressedRef = React.useRef(false);
  const lastPointerPosRef = React.useRef<{ x: number; y: number } | null>(null);
  const suppressedPointerPosRef = React.useRef<{ x: number; y: number } | null>(
    null
  );
  const hasTableCellSelection = useEditorSelector(
    (innerEditor) => {
      const sel = selectionOf(innerEditor);
      if (sel === null) return false;
      if (sel.kind === 'node') {
        return (
          sel.keys.length > 0 &&
          sel.keys.every((k) => {
            const t = elementOf(innerEditor, k)?.node.type;
            return (
              t === 'tableCell' ||
              t === 'td' ||
              t === 'th' ||
              t === 'tableHeader'
            );
          })
        );
      }
      if (sel.kind === 'grid') return true;
      if (
        hasPlugin(innerEditor, CoreDndPlugin) &&
        dndHasTableCellSelection(innerEditor)
      ) {
        return true;
      }
      if (hasPlugin(innerEditor, TablePlugin)) {
        const ts = tableSelection(innerEditor);
        return Boolean(ts && ts.cells.length > 1);
      }
      return false;
    },
    { dependsOn: 'selection' }
  );

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    if (!editable) return undefined;
    if (editorOverlayOpen) {
      editable.setAttribute('data-editor-overlay-open', 'true');
    } else {
      editable.removeAttribute('data-editor-overlay-open');
    }
    return () => {
      editable.removeAttribute('data-editor-overlay-open');
    };
  }, [editableRef, editorOverlayOpen]);
  const [activeMenu, setActiveMenu] = React.useState<DndActiveMenu | null>(
    null
  );
  const [hoveredKey, setHoveredKey] = React.useState<NodeKey | null>(null);

  const hoveredKeyRef = React.useRef<NodeKey | null>(null);
  const hoveredElRef = React.useRef<HTMLElement | null>(null);
  const hoveredIsLeafRef = React.useRef(false);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const actionsOpenKeyRef = React.useRef<NodeKey | null>(null);

  const nodeSelectedKeys = useEditorSelector(
    (innerEditor) => {
      const sel = selectionOf(innerEditor);
      if (!sel || sel.kind !== 'node') {
        return EMPTY_NODE_KEYS;
      }

      const keys: NodeKey[] = [];

      for (const key of sel.keys) {
        const blk = elementOf(innerEditor, key);
        const path = blk ? pathOfBlock(innerEditor, blk.key) : null;
        if (
          !blk ||
          !path ||
          !isBlockDraggable(innerEditor, blk.node, path, key)
        ) {
          continue;
        }

        keys.push(key);
      }

      return keys.length > 0 ? keys : EMPTY_NODE_KEYS;
    },
    { dependsOn: 'selection', equalityFn: sameNodeKeys }
  );

  const lockedKeys = useEditorSelector(
    (innerEditor) =>
      collectOwnLockedKeys(
        innerEditor,
        root ?? rootOfEditable(editableRef.current)
      ),
    {
      dependsOn: 'document',
      equalityFn: sameNodeKeys,
    }
  );

  React.useLayoutEffect(() => {
    const editable = editableRef.current;

    if (!editable || nodeSelectedKeys.length === 0) return undefined;

    const marked: HTMLElement[] = [];

    for (const key of nodeSelectedKeys) {
      const targetEl = findBlockElement(editable, key);

      if (!targetEl) continue;
      targetEl.setAttribute('data-node-selected-gutter', '');
      marked.push(targetEl);
    }

    return () => {
      for (const el of marked) {
        el.removeAttribute('data-node-selected-gutter');
      }
    };
  }, [editableRef, nodeSelectedKeys]);

  React.useLayoutEffect(() => {
    const blockEl = activeMenu?.blockEl;

    if (!blockEl) return undefined;
    blockEl.setAttribute('data-actions-open', '');

    return () => {
      blockEl.removeAttribute('data-actions-open');
    };
  }, [activeMenu]);

  const cancelCloseTimer = React.useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    hoveredElRef.current?.removeAttribute('data-hover-grace');
  }, []);

  const clearHoverDom = React.useCallback(() => {
    cancelCloseTimer();
    const prev = hoveredElRef.current;

    if (prev) {
      prev.removeAttribute('data-hovered');
      prev.removeAttribute('data-hover-grace');
      prev.removeAttribute('data-gutter-active');
      hoveredElRef.current = null;
    }
    hoveredKeyRef.current = null;
    hoveredIsLeafRef.current = false;
  }, [cancelCloseTimer]);

  const clearHoverImmediate = React.useCallback(() => {
    clearHoverDom();
    setHoveredKey(null);
  }, [clearHoverDom]);

  const activateHoveredTarget = React.useCallback(
    (target: ResolvedDraggable) => {
      cancelCloseTimer();

      const previous = hoveredElRef.current;

      if (previous && previous !== target.blockEl) {
        previous.removeAttribute('data-hovered');
        previous.removeAttribute('data-hover-grace');
        previous.removeAttribute('data-gutter-active');
      }

      hoveredElRef.current = target.blockEl;
      hoveredKeyRef.current = target.nodeKey;
      hoveredIsLeafRef.current = !hasDraggableBlockChildren(
        editor,
        target.element
      );
      target.blockEl.setAttribute('data-hovered', '');
      setHoveredKey((current) =>
        current === target.nodeKey ? current : target.nodeKey
      );
    },
    [cancelCloseTimer, editor]
  );

  const scheduleHoverClose = React.useCallback(
    (key: NodeKey, blockEl: HTMLElement) => {
      if (hoveredKeyRef.current !== key || actionsOpenKeyRef.current === key) {
        return;
      }
      cancelCloseTimer();
      blockEl.setAttribute('data-hover-grace', '');
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        if (
          hoveredKeyRef.current !== key ||
          actionsOpenKeyRef.current === key
        ) {
          return;
        }
        hoveredKeyRef.current = null;
        hoveredElRef.current = null;
        hoveredIsLeafRef.current = false;
        blockEl.removeAttribute('data-hovered');
        blockEl.removeAttribute('data-hover-grace');
        blockEl.removeAttribute('data-gutter-active');
        setHoveredKey(null);
      }, HOVER_CLOSE_GRACE_MS);
    },
    [cancelCloseTimer]
  );

  React.useEffect(() => cancelCloseTimer, [cancelCloseTimer]);

  const onInkDrawChange = React.useEffectEvent((active: boolean) => {
    if (!active) return;
    clearHoverImmediate();
    actionsOpenKeyRef.current = null;
    setActiveMenu(null);
  });

  React.useEffect(() => {
    const editable = editableRef.current;

    return subscribeInkFrozen(editable, () => {
      onInkDrawChange(isInkFrozenEditable(editable));
    });
  }, [editableRef]);

  const [prevEditorOverlayOpen, setPrevEditorOverlayOpen] =
    React.useState(editorOverlayOpen);

  if (prevEditorOverlayOpen !== editorOverlayOpen) {
    setPrevEditorOverlayOpen(editorOverlayOpen);
    if (editorOverlayOpen && hoveredKey !== null) {
      setHoveredKey(null);
    }
  }

  React.useLayoutEffect(() => {
    if (editorOverlayOpen) {
      clearHoverDom();
    }
  }, [clearHoverDom, editorOverlayOpen]);

  const suppressForTyping = React.useCallback(() => {
    if (!typingSuppressedRef.current) {
      typingSuppressedRef.current = true;
      suppressedPointerPosRef.current = lastPointerPosRef.current;
      setTypingSuppressed(true);
    }
    clearHoverImmediate();
  }, [clearHoverImmediate]);

  const clearTypingSuppressionIfMoved = React.useCallback(
    (clientX: number | undefined, clientY: number | undefined) => {
      const hasCoords =
        typeof clientX === 'number' &&
        typeof clientY === 'number' &&
        Number.isFinite(clientX) &&
        Number.isFinite(clientY);

      if (!typingSuppressedRef.current) {
        if (hasCoords) {
          lastPointerPosRef.current = { x: clientX, y: clientY };
        }

        return true;
      }

      if (hasCoords) {
        const parked = suppressedPointerPosRef.current;

        if (
          parked &&
          Math.hypot(clientX - parked.x, clientY - parked.y) <
            POINTER_WAKE_DELTA_PX
        ) {
          return false;
        }
        lastPointerPosRef.current = { x: clientX, y: clientY };
      }

      typingSuppressedRef.current = false;
      suppressedPointerPosRef.current = null;
      setTypingSuppressed(false);

      return true;
    },
    []
  );

  const onTypingEvent = React.useEffectEvent(() => {
    suppressForTyping();
  });

  React.useEffect(() => {
    const editable = editableRef.current;

    if (!editable) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isTypingKeyDown(event)) {
        onTypingEvent();
      }
    };
    const handleBeforeInput = () => {
      onTypingEvent();
    };
    const handleCompositionStart = () => {
      onTypingEvent();
    };

    editable.addEventListener('keydown', handleKeyDown);
    editable.addEventListener('beforeinput', handleBeforeInput);
    editable.addEventListener('compositionstart', handleCompositionStart);

    return () => {
      editable.removeEventListener('keydown', handleKeyDown);
      editable.removeEventListener('beforeinput', handleBeforeInput);
      editable.removeEventListener('compositionstart', handleCompositionStart);
    };
  }, [editableRef]);

  const onHostPointerOver = React.useEffectEvent(
    (editable: HTMLElement, event: PointerEvent) => {
      if (inkDrawActive || isInkFrozenEditable(editable)) return;
      if (editorOverlayOpen) {
        clearHoverImmediate();
        return;
      }
      if (event.pointerType === 'touch' || isCoarsePointer) return;
      if (!clearTypingSuppressionIfMoved(event.clientX, event.clientY)) return;

      const gutterKey = getGutterNodeKey(event.target);

      if (gutterKey) {
        if (gutterKey === hoveredKeyRef.current) {
          cancelCloseTimer();
        }

        return;
      }

      const target = resolveDraggableAtPoint(
        editor,
        editable,
        event.target,
        event.clientX ?? null,
        event.clientY ?? null,
        hoveredKeyRef.current
      );

      if (!target) return;

      activateHoveredTarget(target);
    }
  );

  const onHostPointerMove = React.useEffectEvent(
    (editable: HTMLElement, event: PointerEvent) => {
      if (inkDrawActive || isInkFrozenEditable(editable)) return;
      if (editorOverlayOpen) {
        clearHoverImmediate();
        return;
      }
      if (
        event.pointerType === 'touch' ||
        event.buttons !== 0 ||
        isCoarsePointer
      ) {
        return;
      }
      if (!clearTypingSuppressionIfMoved(event.clientX, event.clientY)) return;

      const currentKey = hoveredKeyRef.current;
      const currentEl = hoveredElRef.current;
      const gutterKey = getGutterNodeKey(event.target);

      if (gutterKey) {
        if (gutterKey === currentKey) {
          cancelCloseTimer();
        }

        return;
      }

      if (
        currentEl &&
        hoveredIsLeafRef.current &&
        event.target instanceof Node &&
        currentEl.contains(event.target)
      ) {
        cancelCloseTimer();
        return;
      }

      const target = resolveDraggableAtPoint(
        editor,
        editable,
        event.target,
        event.clientX,
        event.clientY,
        currentKey
      );

      if (target) {
        if (target.nodeKey === currentKey) {
          cancelCloseTimer();
        } else {
          activateHoveredTarget(target);
        }

        return;
      }

      if (currentKey && currentEl && closeTimerRef.current === null) {
        scheduleHoverClose(currentKey, currentEl);
      }
    }
  );

  const onHostPointerOut = React.useEffectEvent((event: PointerEvent) => {
    const key = hoveredKeyRef.current;
    const blockEl = hoveredElRef.current;

    if (!key || !blockEl) return;

    const related = event.relatedTarget;

    if (related instanceof Node && blockEl.contains(related)) return;
    if (isInsideActiveGutter(related, key)) return;

    scheduleHoverClose(key, blockEl);
  });

  const onHostPointerLeaveCapture = React.useEffectEvent(
    (editable: HTMLElement, hoverHost: HTMLElement, event: PointerEvent) => {
      const key = hoveredKeyRef.current;
      const blockEl = hoveredElRef.current;

      if (!key || !blockEl) return;
      if (
        event.target !== blockEl &&
        event.target !== editable &&
        event.target !== hoverHost
      ) {
        return;
      }
      if (isInsideActiveGutter(event.relatedTarget, key)) return;

      scheduleHoverClose(key, blockEl);
    }
  );

  const onEditableCleanup = React.useEffectEvent(() => {
    clearHoverImmediate();
  });

  React.useEffect(() => {
    const editable = editableRef.current;

    if (!editable) return undefined;

    const hoverHost = resolveHoverHost(editable);
    let cancelled = false;
    const clearInitialWake = () => {
      initialWakeEventRef.current = null;
    };
    const handlePointerOver = (event: PointerEvent) => {
      clearInitialWake();
      onHostPointerOver(editable, event);
    };
    const handlePointerMove = (event: PointerEvent) => {
      clearInitialWake();
      onHostPointerMove(editable, event);
    };
    const handlePointerOut = (event: PointerEvent) => {
      clearInitialWake();
      onHostPointerOut(event);
    };
    const handlePointerLeaveCapture = (event: PointerEvent) => {
      clearInitialWake();
      onHostPointerLeaveCapture(editable, hoverHost, event);
    };

    hoverHost.addEventListener('pointerover', handlePointerOver);
    hoverHost.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    hoverHost.addEventListener('pointerout', handlePointerOut);
    hoverHost.addEventListener('pointerleave', handlePointerLeaveCapture, true);

    const initialWake = initialWakeEventRef.current;

    if (initialWake && initialWake.editable === editable) {
      if (initialWake.pointerOverTarget) {
        onHostPointerOver(editable, {
          clientX: initialWake.clientX ?? Number.NaN,
          clientY: initialWake.clientY ?? Number.NaN,
          pointerType: 'mouse',
          target: initialWake.pointerOverTarget,
        } as PointerEvent);
      }
      // Defer clearing past StrictMode's synchronous cleanup-and-remount pass
      // so the second effect mount replays the wake event after cleanup clears hover.
      queueMicrotask(() => {
        if (!cancelled && initialWakeEventRef.current === initialWake) {
          initialWakeEventRef.current = null;
        }
      });
    }

    return () => {
      cancelled = true;
      hoverHost.removeEventListener('pointerover', handlePointerOver);
      hoverHost.removeEventListener('pointermove', handlePointerMove);
      hoverHost.removeEventListener('pointerout', handlePointerOut);
      hoverHost.removeEventListener(
        'pointerleave',
        handlePointerLeaveCapture,
        true
      );
      onEditableCleanup();
    };
  }, [editableRef, initialWakeEventRef]);

  React.useEffect(() => {
    if (!hoveredKey) return undefined;

    const doc = editableRef.current?.ownerDocument;

    if (!doc) return undefined;

    // Keep hover alive while the pointer crosses the indent/marker corridor
    // between an indented block and its rail-aligned gutter controls.
    const handlePointerMove = (event: PointerEvent) => {
      if (closeTimerRef.current === null) return;

      const key = hoveredKeyRef.current;
      const blockEl = hoveredElRef.current;

      if (!key || !blockEl) return;

      const gutterEl = findByAttr(doc, 'data-dnd-gutter-for', key);

      if (!gutterEl) return;

      const blockRect = blockEl.getBoundingClientRect();
      const gutterRect = gutterEl.getBoundingClientRect();
      const addButtonWing = 20;
      const minX = Math.min(gutterRect.left - addButtonWing, blockRect.left);
      const maxX = Math.max(gutterRect.right + addButtonWing, blockRect.right);
      const minY = Math.min(gutterRect.top, blockRect.top) - 2;
      const maxY = Math.max(gutterRect.bottom, blockRect.bottom) + 2;

      if (
        event.clientX >= minX &&
        event.clientX <= maxX &&
        event.clientY >= minY &&
        event.clientY <= maxY
      ) {
        scheduleHoverClose(key, blockEl);
      }
    };

    doc.addEventListener('pointermove', handlePointerMove, { passive: true });

    return () => {
      doc.removeEventListener('pointermove', handlePointerMove);
    };
  }, [editableRef, hoveredKey, scheduleHoverClose]);

  const handleMenuOpenChange = React.useCallback((open: boolean) => {
    if (!open) {
      actionsOpenKeyRef.current = null;
      setActiveMenu(null);
    }
  }, []);

  const onGutterButtonActive = React.useCallback(
    (nodeKey: NodeKey, active: boolean) => {
      const blockEl =
        hoveredKeyRef.current === nodeKey
          ? hoveredElRef.current
          : findBlockElement(editableRef.current, nodeKey);

      blockEl?.toggleAttribute('data-gutter-active', active);
    },
    [editableRef]
  );

  const onGutterPointerEnter = React.useCallback(
    (nodeKey: NodeKey) => {
      const editable = editableRef.current;

      if (
        !editable ||
        isCoarsePointer ||
        inkDrawActive ||
        isInkFrozenEditable(editable) ||
        editorOverlayOpen ||
        typingSuppressedRef.current
      ) {
        return;
      }
      if (hoveredKeyRef.current === nodeKey) {
        cancelCloseTimer();
        return;
      }

      const blockEl = findBlockElement(editable, nodeKey);
      const target = blockEl
        ? resolveDraggableElement(editor, editable, blockEl)
        : null;

      if (target) {
        activateHoveredTarget(target);
      }
    },
    [
      activateHoveredTarget,
      cancelCloseTimer,
      editableRef,
      editor,
      editorOverlayOpen,
      inkDrawActive,
      isCoarsePointer,
    ]
  );

  const onGutterPointerLeave = React.useCallback(
    (nodeKey: NodeKey, relatedTarget: EventTarget | null) => {
      const blockEl = hoveredElRef.current;

      if (hoveredKeyRef.current !== nodeKey || !blockEl) return;
      if (relatedTarget instanceof Node && blockEl.contains(relatedTarget)) {
        return;
      }

      scheduleHoverClose(nodeKey, blockEl);
    },
    [scheduleHoverClose]
  );

  const openMenu = React.useCallback<DndOverlayStateValue['openMenu']>(
    (event, targetEditor, element, nodeKey, menuExtension) => {
      dndSelectBlocks(targetEditor, element);
      const actions = buildHandleMenuActions(targetEditor, element, nodeKey);
      const buttonEl = event.currentTarget;
      const blockEl = findBlockElement(editableRef.current, nodeKey);

      actionsOpenKeyRef.current = nodeKey;
      cancelCloseTimer();
      setActiveMenu({
        blockEl,
        editor: targetEditor,
        element,
        menu: {
          ...actions,
          rtl:
            buttonEl.ownerDocument.defaultView?.getComputedStyle(buttonEl)
              .direction === 'rtl',
        },
        menuExtension,
        nodeKey,
      });
    },
    [cancelCloseTimer, editableRef]
  );

  const openMenuForSelection = React.useCallback((): boolean => {
    const editable = editableRef.current;

    if (
      !editable ||
      isCoarsePointer ||
      inkDrawActive ||
      isInkFrozenEditable(editable) ||
      editor.readOnly
    ) {
      return false;
    }

    if (actionsOpenKeyRef.current !== null) {
      actionsOpenKeyRef.current = null;
      setActiveMenu(null);
      focusEditor(editor);

      return true;
    }

    const target = resolveKeyboardBlockMenuTarget(editor, editable);

    if (!target) return false;
    const blockEl = findBlockElement(editable, target.nodeKey);

    blockEl?.scrollIntoView({ block: 'nearest' });
    dndSelectBlocks(editor, target.element);
    const actions = buildHandleMenuActions(
      editor,
      target.element,
      target.nodeKey
    );
    const view = editable.ownerDocument.defaultView;
    const rtl = view?.getComputedStyle(blockEl ?? editable).direction === 'rtl';

    actionsOpenKeyRef.current = target.nodeKey;
    cancelCloseTimer();
    setActiveMenu({
      blockEl,
      editor,
      element: target.element,
      menu: {
        ...actions,
        rtl,
      },
      menuExtension: null,
      nodeKey: target.nodeKey,
    });

    return true;
  }, [cancelCloseTimer, editableRef, editor, inkDrawActive, isCoarsePointer]);

  React.useLayoutEffect(() => {
    openMenuFromKeyboardRef.current = openMenuForSelection;

    if (pendingKeyboardOpenRef.current) {
      pendingKeyboardOpenRef.current = false;
      openMenuForSelection();
    }

    return () => {
      if (openMenuFromKeyboardRef.current === openMenuForSelection) {
        openMenuFromKeyboardRef.current = null;
      }
    };
  }, [openMenuForSelection, openMenuFromKeyboardRef, pendingKeyboardOpenRef]);

  const hoverSuppressed =
    inkDrawActive || editorOverlayOpen || typingSuppressed;
  const visibleActiveMenu = inkDrawActive ? null : activeMenu;
  const visibleHoveredKey =
    hoverSuppressed || isCoarsePointer ? null : hoveredKey;

  const stateValue = React.useMemo<DndOverlayStateValue>(
    () => ({
      activeMenu: visibleActiveMenu,
      editableRef,
      hasTableCellSelection,
      hoveredKey: visibleHoveredKey,
      inkDrawActive,
      isCoarsePointer,
      lockedKeys,
      nodeSelectedKeys,
      onGutterButtonActive,
      onGutterPointerEnter,
      onGutterPointerLeave,
      onMenuOpenChange: handleMenuOpenChange,
      openMenu,
      suppressTooltip: hoverSuppressed,
    }),
    [
      visibleActiveMenu,
      editableRef,
      handleMenuOpenChange,
      hasTableCellSelection,
      visibleHoveredKey,
      hoverSuppressed,
      inkDrawActive,
      isCoarsePointer,
      lockedKeys,
      nodeSelectedKeys,
      onGutterButtonActive,
      onGutterPointerEnter,
      onGutterPointerLeave,
      openMenu,
    ]
  );

  React.useLayoutEffect(() => {
    stateSetterRef.current(stateValue);
  }, [stateSetterRef, stateValue]);

  return null;
}

function subscribeColdDndWake({
  editableRef,
  editor,
  initialWakeEventRef,
  wake,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  editor: ReturnType<typeof useEditor>;
  initialWakeEventRef: React.RefObject<InitialDndWakeState | null>;
  wake: () => void;
}) {
  const editable = editableRef.current;
  const stopColdPointer = editable
    ? registerColdDndEditable(editable, (event) => {
        if (
          isInkFrozenEditable(editable) ||
          editable.getAttribute('data-editor-overlay-open') === 'true'
        ) {
          return;
        }

        const targetInsideEditable =
          event.target instanceof Node && editable.contains(event.target);

        if (
          !targetInsideEditable &&
          isOutsideEditableInteractive(editable, event.target)
        ) {
          return;
        }

        if ('pointerType' in event && event.pointerType === 'touch') {
          return;
        }

        if (event.type === 'pointerover') {
          initialWakeEventRef.current = {
            clientX: 'clientX' in event ? event.clientX : null,
            clientY: 'clientY' in event ? event.clientY : null,
            editable,
            pointerOverTarget: event.target,
          };
        }
        wake();
      })
    : undefined;
  const stopCommit = editor.subscribe((receipt) => {
    if (
      (receipt.before.selection !== receipt.after.selection &&
        selectionOf(editor) !== null) ||
      (receipt.dirty.length > 0 &&
        collectOwnLockedKeys(editor, rootOfEditable(editable)).length > 0)
    ) {
      wake();
    }
  });

  const win =
    editable?.ownerDocument.defaultView ??
    resolveWindow(editor) ??
    globalThis.window;
  const stopHash = win
    ? subscribeSharedHashChange(win, () => {
        if (decodeBlockHash(win.location.hash)) wake();
      })
    : undefined;

  return () => {
    stopHash?.();
    stopColdPointer?.();
    stopCommit();
  };
}

function ColdDndWakeEffect({
  editableRef,
  editor,
  initialWakeEventRef,
  wakeRef,
}: {
  editableRef: React.RefObject<HTMLDivElement | null>;
  editor: ReturnType<typeof useEditor>;
  initialWakeEventRef: React.RefObject<InitialDndWakeState | null>;
  wakeRef: React.RefObject<() => void>;
}) {
  React.useEffect(
    () =>
      subscribeColdDndWake({
        editableRef,
        editor,
        initialWakeEventRef,
        wake: () => {
          wakeRef.current();
        },
      }),
    [editableRef, editor, initialWakeEventRef, wakeRef]
  );

  return null;
}

function DndOverlayProvider({
  children,
  editableRef,
  root,
}: {
  children: React.ReactNode;
  editableRef: React.RefObject<HTMLDivElement | null>;
  root?: string;
}) {
  const editor = useEditor();
  const { root: scopeRoot } = useScope();
  const [active, setActive] = React.useState(() =>
    shouldDndOverlayStartActive(editor, root ?? scopeRoot)
  );
  const rootFloatingYielded = useFloatingToolbarYielded('desktop').yielded;
  const rootGenericOverlay = useEditorOverlayOpen();
  const rootOverlayOpen = rootFloatingYielded || rootGenericOverlay;
  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    if (!editable) return undefined;
    if (rootOverlayOpen) {
      editable.setAttribute('data-editor-overlay-open', 'true');
    } else {
      editable.removeAttribute('data-editor-overlay-open');
    }
    return () => {
      editable.removeAttribute('data-editor-overlay-open');
    };
  }, [editableRef, rootOverlayOpen]);
  const [overlayState, setOverlayState] =
    React.useState<DndOverlayStateValue | null>(null);
  const initialWakeEventRef = React.useRef<InitialDndWakeState | null>(null);
  const openMenuFromKeyboardRef = React.useRef<(() => boolean) | null>(null);
  const pendingKeyboardOpenRef = React.useRef(false);
  const stateSetterRef = React.useRef(setOverlayState);
  const wakeRef = React.useRef(() => setActive(true));

  React.useEffect(() => {
    const opener = () => {
      if (openMenuFromKeyboardRef.current) {
        return openMenuFromKeyboardRef.current();
      }

      const editable = editableRef.current;

      if (
        !editable ||
        editable.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)')
          .matches ||
        isInkFrozenEditable(editable) ||
        editor.readOnly
      ) {
        return false;
      }

      const target = resolveKeyboardBlockMenuTarget(editor, editable);

      if (!target) return false;

      pendingKeyboardOpenRef.current = true;
      setActive(true);

      return true;
    };

    dndBlockMenuOpeners.set(editor, opener);

    return () => {
      if (dndBlockMenuOpeners.get(editor) === opener) {
        dndBlockMenuOpeners.delete(editor);
      }
    };
  }, [editableRef, editor]);

  return (
    <DndOverlayStateContext value={overlayState}>
      {active ? (
        <ActiveDndOverlayController
          editableRef={editableRef}
          initialWakeEventRef={initialWakeEventRef}
          openMenuFromKeyboardRef={openMenuFromKeyboardRef}
          pendingKeyboardOpenRef={pendingKeyboardOpenRef}
          root={root}
          stateSetterRef={stateSetterRef}
        />
      ) : (
        <ColdDndWakeEffect
          editableRef={editableRef}
          editor={editor}
          initialWakeEventRef={initialWakeEventRef}
          wakeRef={wakeRef}
        />
      )}
      {children}
    </DndOverlayStateContext>
  );
}

const BLOCK_LINK_HIGHLIGHT_MS = 2200;

const decodeBlockHash = (hash: string): string | null => {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;

  if (!raw) return null;

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

const findBlockKeyForHash = (
  editor: Editor,
  hashId: string
): NodeKey | null => {
  const matchedById = byId(editor, hashId);

  if (matchedById) return matchedById;

  if (hashId.startsWith('heading-')) {
    const byHeadingId = byId(editor, hashId.slice('heading-'.length));

    if (byHeadingId) return byHeadingId;
  }

  const byKey = elementOf(editor, hashId as NodeKey);

  return byKey ? byKey.key : null;
};

function DndBlockHashTarget({
  editor,
  hashId,
}: {
  editor: Editor;
  hashId: string;
}) {
  const appliedRef = React.useRef<NodeKey | null>(null);
  const matchedKey = useEditorSelector(
    (innerEditor) => findBlockKeyForHash(innerEditor, hashId),
    { editor }
  );

  React.useEffect(() => {
    if (!matchedKey || appliedRef.current === matchedKey) return undefined;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let highlighted: HTMLElement | null = null;
    const frame = requestAnimationFrame(() => {
      const root = getEditableElement(editor);

      if (!root) return;

      const resolved = resolveDOMNode(editor, matchedKey);
      const targetEl =
        (resolved instanceof HTMLElement && root.contains(resolved)
          ? resolved
          : null) ?? findBlockElement(root, matchedKey);

      if (!targetEl) return;

      appliedRef.current = matchedKey;
      targetEl.scrollIntoView({ block: 'center' });
      targetEl.setAttribute('data-block-link-target', '');
      highlighted = targetEl;
      timer = setTimeout(() => {
        highlighted?.removeAttribute('data-block-link-target');
        highlighted = null;
      }, BLOCK_LINK_HIGHLIGHT_MS);
    });

    return () => {
      cancelAnimationFrame(frame);
      if (timer !== null) clearTimeout(timer);
      highlighted?.removeAttribute('data-block-link-target');
    };
  }, [editor, matchedKey]);

  return null;
}

function DndBlockHashNavigator({ editor }: { editor: Editor }) {
  const [hashState, setHashState] = React.useState<{
    id: string | null;
    seq: number;
  }>(() => {
    const win = resolveWindow(editor) ?? globalThis.window;

    return {
      id: win ? decodeBlockHash(win.location.hash) : null,
      seq: 0,
    };
  });

  React.useEffect(() => {
    const win = resolveWindow(editor) ?? globalThis.window;

    if (!win) return undefined;

    const onHashChange = () => {
      setHashState((current) => ({
        id: decodeBlockHash(win.location.hash),
        seq: current.seq + 1,
      }));
    };

    return subscribeSharedHashChange(win, onHashChange);
  }, [editor]);

  if (!hashState.id) return null;

  return (
    <DndBlockHashTarget
      key={`${hashState.seq}:${hashState.id}`}
      editor={editor}
      hashId={hashState.id}
    />
  );
}

const MOBILE_DRAG_THRESHOLD_PX = 6;
const MOBILE_DRAG_AUTOSCROLL_BAND_PX = 48;
const MOBILE_DRAG_AUTOSCROLL_STEP_PX = 14;
const MOBILE_DRAG_INDENT_STEP_PX = 24;
const MOBILE_DRAG_INDENT_MIN_STEP_PX = 12;
const MOBILE_DRAG_COMPACT_HEIGHT_PX = 140;
const MOBILE_HANDLE_WIDTH_PX = 32;

const getMobileListKind = (
  node: unknown
): 'bulleted' | 'numbered' | 'task' | null => {
  if (!isElementNode(node)) return null;

  const listRec = node as {
    listStyleType?: unknown;
    listType?: unknown;
    type?: unknown;
  };
  const raw =
    typeof listRec.listType === 'string'
      ? listRec.listType
      : typeof listRec.listStyleType === 'string'
        ? listRec.listStyleType
        : listRec.type === 'list'
          ? 'bulleted'
          : undefined;

  if (!raw) return null;
  if (raw === 'task' || raw === 'todo') return 'task';
  if (
    raw === 'numbered' ||
    raw === 'decimal' ||
    raw === 'decimal-leading-zero' ||
    raw === 'lower-alpha' ||
    raw === 'upper-alpha' ||
    raw === 'lower-roman' ||
    raw === 'upper-roman'
  ) {
    return 'numbered';
  }

  return 'bulleted';
};

const getMobileListDepth = (node: unknown): number => {
  if (!isElementNode(node)) return 0;

  const { indent } = node as { indent?: unknown };

  if (typeof indent === 'number' && indent >= 1) {
    return Math.floor(indent);
  }

  return getMobileListKind(node) !== null ? 1 : 0;
};

const collectMobileDragKeys = (
  editor: Editor,
  nodeKey: NodeKey,
  element: ElementNode
): readonly NodeKey[] => {
  const sel = dndBlockSelection(editor, nodeKey);
  const baseKeys: NodeKey[] = sel ? [...sel.keys] : [nodeKey];

  if (baseKeys.length === 1 && getMobileListKind(element) !== null) {
    const baseDepth = getMobileListDepth(element);
    const blk = elementOf(editor, nodeKey);
    const parentBlock = parentBlockOf(editor, nodeKey);
    const siblings = parentBlock
      ? parentBlock.node.children
      : valueOf(editor).children;
    let pos = parentBlock ? parentBlock.at + 1 : 0;
    const siblingEntries: Array<{
      key: NodeKey;
      node: ElementNode;
      start: number;
    }> = [];
    for (const child of siblings) {
      const w = widthOf(editor.state, child);
      if (isElementNode(child)) {
        const entry = editor.doc.resolve(point(pos + 1, blk?.root)).at(-1);
        if (entry) {
          siblingEntries.push({ key: entry.key, node: child, start: pos });
        }
      }
      pos += w;
    }
    const baseIdx = siblingEntries.findIndex((s) => s.key === nodeKey);

    if (baseIdx !== -1) {
      for (let i = baseIdx + 1; i < siblingEntries.length; i += 1) {
        const sibling = siblingEntries[i];
        const rawIndent = (sibling.node as { indent?: unknown }).indent;
        const siblingIndent =
          typeof rawIndent === 'number' && rawIndent >= 1
            ? Math.floor(rawIndent)
            : 0;

        if (siblingIndent <= baseDepth) break;

        if (!baseKeys.includes(sibling.key)) {
          baseKeys.push(sibling.key);
        }
      }
    }
  }

  return baseKeys;
};

const findMobileScrollContainer = (
  el: HTMLElement | null
): HTMLElement | null => {
  const view = el?.ownerDocument.defaultView;

  if (!el || !view) return null;

  let node = el.parentElement;

  while (
    node &&
    node !== el.ownerDocument.documentElement &&
    node !== el.ownerDocument.body
  ) {
    const { overflowY } = view.getComputedStyle(node);

    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      node.clientHeight > 0 &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }

    node = node.parentElement;
  }

  return null;
};

const createMobileDragGhost = (
  editor: Editor,
  editable: HTMLElement,
  doc: Document,
  element: ElementNode,
  keys: readonly NodeKey[]
): { anchorX: number; anchorY: number; node: HTMLDivElement } => {
  const snippet = nodeText(element).replace(/\s+/g, ' ').trim();
  const buildCompact = () => {
    const card = createCompactDragCard(doc, {
      label:
        keys.length > 1
          ? `${keys.length} blocks`
          : formatBlockTypeLabel(element),
      snippet,
    });

    card.style.cssText =
      'position:fixed;left:0;top:0;z-index:60;pointer-events:none;opacity:0.9;will-change:transform;';
    card.setAttribute('data-mobile-drag-ghost', 'compact');

    return { anchorX: 24, anchorY: 28, node: card };
  };

  if (
    editor.state.schema.nodes[element.type]?.void === true ||
    COMPACT_DRAG_TYPES.has(element.type)
  ) {
    return buildCompact();
  }

  const firstEl = findBlockElement(editable, keys[0]);

  if (!firstEl) {
    return buildCompact();
  }

  const firstRect = firstEl.getBoundingClientRect();
  const wrapper = doc.createElement('div');
  const inner = doc.createElement('div');

  wrapper.style.cssText = `position:fixed;left:0;top:0;z-index:60;pointer-events:none;width:${Math.max(160, Math.round(firstRect.width || 280))}px;opacity:0.82;will-change:transform;`;
  wrapper.setAttribute('data-mobile-drag-ghost', 'live');
  wrapper.setAttribute('aria-hidden', 'true');
  wrapper.inert = true;
  inner.style.cssText =
    'transform:scale(0.97);transition:transform 120ms cubic-bezier(0.23,1,0.32,1);';

  const maxPreviews = 3;

  for (const key of keys.slice(0, maxPreviews)) {
    const domEl = findBlockElement(editable, key);

    if (!domEl) continue;

    const clone = domEl.cloneNode(true) as HTMLElement;

    clone.removeAttribute('id');
    clone.removeAttribute('contenteditable');
    clone.removeAttribute('data-editor-dragging');
    for (const descendant of clone.querySelectorAll(
      '[id],[contenteditable],[data-editor-dragging]'
    )) {
      descendant.removeAttribute('id');
      descendant.removeAttribute('contenteditable');
      descendant.removeAttribute('data-editor-dragging');
    }
    inner.append(clone);
  }

  if (keys.length > maxPreviews) {
    const badge = doc.createElement('div');

    badge.className =
      'mt-1 inline-flex rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground text-xs';
    badge.textContent = `+${keys.length - maxPreviews} more`;
    inner.append(badge);
  }

  wrapper.append(inner);
  doc.body.append(wrapper);

  if (wrapper.getBoundingClientRect().height > MOBILE_DRAG_COMPACT_HEIGHT_PX) {
    wrapper.remove();

    return buildCompact();
  }

  const win = doc.defaultView;

  win?.requestAnimationFrame(() => {
    inner.style.transform = 'scale(1)';
  });

  return {
    anchorX: Math.min(Math.max(48, firstRect.width * 0.65), 220),
    anchorY: 22,
    node: wrapper,
  };
};

type MobileDragTarget = Readonly<{
  axis: 'x' | 'y';
  edge: 'after' | 'before';
  key: NodeKey;
  line: Readonly<{ height: number; width: number; x: number; y: number }>;
}>;

type MobileDropResolution = {
  desiredIndent: number | null;
  indicatedTarget: MobileDragTarget;
  rawTarget: MobileDragTarget;
};

const hitMobileDragTarget = (
  editor: Editor,
  editable: HTMLElement,
  probeX: number,
  clientY: number,
  dragKeys: readonly NodeKey[]
): MobileDragTarget | null => {
  const pt = mountedOf(editor)?.view.hit(probeX, clientY);
  let blk = pt ? blockOf(editor, pt) : null;
  if (!blk) {
    const hitEl = editable.ownerDocument
      .elementFromPoint(probeX, clientY)
      ?.closest<HTMLElement>('[data-editor-node="element"]');
    const hitKey = hitEl?.getAttribute(
      'data-editor-node-key'
    ) as NodeKey | null;
    if (hitKey) {
      blk = elementOf(editor, hitKey);
    }
  }
  if (!blk || dragKeys.includes(blk.key)) return null;
  const domEl = findBlockElement(editable, blk.key);
  if (!domEl) return null;
  const rect = domEl.getBoundingClientRect();
  const edge: 'after' | 'before' =
    clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  return {
    axis: 'y',
    edge,
    key: blk.key,
    line: {
      height: 2,
      width: rect.width,
      x: rect.left,
      y: edge === 'before' ? rect.top : rect.bottom,
    },
  };
};

const resolveMobileDropWithIndent = (
  editor: Editor,
  editable: HTMLElement,
  rawTarget: MobileDragTarget | null,
  baseListKind: 'bulleted' | 'numbered' | 'task' | null,
  baseListDepth: number,
  startX: number,
  clientX: number
): MobileDropResolution | null => {
  if (!rawTarget) return null;

  if (baseListKind === null || rawTarget.axis !== 'y') {
    return {
      desiredIndent: null,
      indicatedTarget: rawTarget,
      rawTarget,
    };
  }

  const { edge } = rawTarget;
  const targetBlk = elementOf(editor, rawTarget.key);
  let prevBlock: unknown = null;

  if (edge === 'after') {
    prevBlock = targetBlk?.node ?? null;
  } else if (edge === 'before' && targetBlk) {
    const parentBlock = parentBlockOf(editor, targetBlk.key);
    const siblings = parentBlock
      ? parentBlock.node.children
      : valueOf(editor).children;
    let pos = parentBlock ? parentBlock.at + 1 : 0;
    for (let i = 0; i < siblings.length; i += 1) {
      if (pos === targetBlk.at && i > 0) {
        prevBlock = siblings[i - 1] ?? null;
        break;
      }
      pos += widthOf(editor.state, siblings[i]);
    }
  }

  const prevListDepth =
    getMobileListKind(prevBlock) !== null ? getMobileListDepth(prevBlock) : 0;

  if (prevListDepth <= 0) {
    return {
      desiredIndent: 1,
      indicatedTarget: rawTarget,
      rawTarget,
    };
  }

  const win = editable.ownerDocument.defaultView;
  const editableStyle = win?.getComputedStyle(editable);
  const isRtl = (editableStyle?.direction ?? 'ltr') === 'rtl';
  const paddingLeft = Number.parseFloat(editableStyle?.paddingLeft ?? '0') || 0;
  const editableRect = editable.getBoundingClientRect();
  const contentLeft = editableRect.left + paddingLeft;
  const maxIndent = prevListDepth + 1;
  const anchorIndent = Math.max(1, Math.min(maxIndent, baseListDepth));
  const logicalDeltaX = isRtl ? startX - clientX : clientX - startX;
  let deltaSteps = 0;

  if (logicalDeltaX > 0) {
    const viewportWidth = win?.innerWidth ?? editableRect.right;
    const availableForward = isRtl
      ? Math.max(0, startX)
      : Math.max(0, viewportWidth - startX);
    const firstForwardStep = Math.min(
      MOBILE_DRAG_INDENT_STEP_PX,
      Math.max(MOBILE_DRAG_INDENT_MIN_STEP_PX, availableForward - 4)
    );

    if (logicalDeltaX >= firstForwardStep) {
      deltaSteps =
        1 +
        Math.floor(
          (logicalDeltaX - firstForwardStep) / MOBILE_DRAG_INDENT_STEP_PX
        );
    }
  } else if (logicalDeltaX < 0) {
    deltaSteps = -Math.floor(-logicalDeltaX / MOBILE_DRAG_INDENT_STEP_PX);
  }

  const desiredIndent = Math.max(
    1,
    Math.min(maxIndent, anchorIndent + deltaSteps)
  );
  const indentOffsetPx = (desiredIndent - 1) * MOBILE_DRAG_INDENT_STEP_PX;
  const maxShift = Math.max(0, rawTarget.line.width - 48);
  const clampedShift = Math.min(indentOffsetPx, maxShift);
  const baseLineX = Math.max(rawTarget.line.x, contentLeft);
  const lineRight = rawTarget.line.x + rawTarget.line.width;
  const nextX = isRtl
    ? rawTarget.line.x
    : Math.min(baseLineX + clampedShift, lineRight - 48);
  const nextWidth = isRtl
    ? Math.max(48, rawTarget.line.width - clampedShift)
    : Math.max(48, lineRight - nextX);

  return {
    desiredIndent,
    indicatedTarget: {
      ...rawTarget,
      line: {
        ...rawTarget.line,
        width: nextWidth,
        x: nextX,
      },
    },
    rawTarget,
  };
};

const commitMobileBlockDrop = (
  editor: Editor,
  dragKeys: readonly NodeKey[],
  resolution: MobileDropResolution,
  baseListKind: 'bulleted' | 'numbered' | 'task' | null,
  baseListDepth: number
) => {
  const { desiredIndent, rawTarget } = resolution;
  const { edge } = rawTarget;
  const indentDelta =
    baseListKind !== null &&
    desiredIndent !== null &&
    desiredIndent !== baseListDepth
      ? desiredIndent - baseListDepth
      : 0;
  let donorListId: string | undefined;

  const targetBlk = elementOf(editor, rawTarget.key);
  if (!targetBlk) return;

  if (baseListKind !== null) {
    let prevSib: unknown = null;

    if (edge === 'after') {
      prevSib = targetBlk.node;
    } else if (edge === 'before') {
      const parentBlock = parentBlockOf(editor, targetBlk.key);
      const siblings = parentBlock
        ? parentBlock.node.children
        : valueOf(editor).children;
      let pos = parentBlock ? parentBlock.at + 1 : 0;
      for (let i = 0; i < siblings.length; i += 1) {
        if (pos === targetBlk.at && i > 0) {
          prevSib = siblings[i - 1] ?? null;
          break;
        }
        pos += widthOf(editor.state, siblings[i]);
      }
    }

    const prevListId =
      prevSib &&
      isElementNode(prevSib) &&
      getMobileListKind(prevSib) === baseListKind
        ? (prevSib as { listId?: unknown }).listId
        : undefined;

    if (typeof prevListId === 'string') {
      donorListId = prevListId;
    }
  }

  editor.update((tx) => {
    if (indentDelta !== 0 || donorListId !== undefined) {
      for (const key of dragKeys) {
        const preMoveBlk = elementOf(tx, key);

        if (!preMoveBlk) continue;

        const props: Record<string, number | string> = {};

        if (indentDelta !== 0 && getMobileListKind(preMoveBlk.node) !== null) {
          props.indent = Math.max(
            1,
            getMobileListDepth(preMoveBlk.node) + indentDelta
          );
        }
        if (
          donorListId !== undefined &&
          getMobileListKind(preMoveBlk.node) === baseListKind
        ) {
          props.listId = donorListId;
        }

        if (Object.keys(props).length > 0) {
          setProps(tx, key, props);
        }
      }
    }

    for (let i = 0; i < dragKeys.length; i += 1) {
      const key = dragKeys[i];
      if (i === 0) {
        const curTarget = elementOf(tx, rawTarget.key);
        if (!curTarget) break;
        const firstDest = point(
          edge === 'before'
            ? curTarget.at
            : curTarget.at + widthOf(tx.state, curTarget.node),
          curTarget.root
        );
        move(tx, key, firstDest);
      } else {
        const prevMoved = elementOf(tx, dragKeys[i - 1]);
        if (!prevMoved) break;
        const nextDest = point(
          prevMoved.at + widthOf(tx.state, prevMoved.node),
          prevMoved.root
        );
        move(tx, key, nextDest);
      }
    }
  });
};

const tryCapturePointer = (el: HTMLElement, pointerId: number) => {
  if (typeof el.setPointerCapture !== 'function') return;

  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Ignore synthetic pointer events without an active pointer id.
  }
};

const tryReleasePointer = (el: HTMLElement, pointerId: number) => {
  if (
    typeof el.hasPointerCapture !== 'function' ||
    typeof el.releasePointerCapture !== 'function'
  ) {
    return;
  }

  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore already-released pointer captures.
  }
};

function MobileRightBlockHandle({
  activeMenu,
  editableRef,
  onMenuOpenChange,
  openMenu,
}: {
  activeMenu: DndActiveMenu | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  onMenuOpenChange: (open: boolean) => void;
  openMenu: DndOverlayStateValue['openMenu'];
}) {
  const editor = useEditor();
  const editorFocused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const menuExtension = React.useContext(BlockHandleMenuContext);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLButtonElement>(null);
  const suppressNextClickRef = React.useRef(false);
  const [draggingNodeKey, setDraggingNodeKey] = React.useState<NodeKey | null>(
    null
  );
  const activeMenuKey = activeMenu?.nodeKey ?? null;
  const pinnedKey = activeMenuKey ?? draggingNodeKey;
  const activeBlock = useEditorSelector(
    (currentEditor) => {
      if (readOnly) return null;
      if (pinnedKey) {
        const pinnedBlk = elementOf(currentEditor, pinnedKey);
        const pinnedPath = pinnedBlk
          ? pathOfBlock(currentEditor, pinnedBlk.key)
          : null;

        if (pinnedBlk && pinnedPath) {
          const ownLocked =
            hasPlugin(currentEditor, CoreLockPlugin) &&
            isOwnLocked(currentEditor, pinnedKey);
          const inheritedLocked =
            hasPlugin(currentEditor, CoreLockPlugin) &&
            isLocked(currentEditor, pinnedKey) &&
            !ownLocked;

          return {
            element: pinnedBlk.node,
            inheritedLocked,
            nodeKey: pinnedKey,
            ownLocked,
            path: pinnedPath,
          };
        }
      }

      if (!editorFocused) return null;

      const selection = selectionOf(currentEditor);
      const range = rangeOf(selection);
      let currentKey: NodeKey | null = range
        ? (blockOf(currentEditor, range.focus)?.key ?? null)
        : selection?.kind === 'node'
          ? (selection.keys[0] ?? null)
          : null;

      let candidate: {
        element: ElementNode;
        nodeKey: NodeKey;
        path: readonly number[];
      } | null = null;

      while (currentKey) {
        const blk = elementOf(currentEditor, currentKey);
        const path = blk ? pathOfBlock(currentEditor, blk.key) : null;

        if (
          blk &&
          path &&
          isBlockDraggable(currentEditor, blk.node, path, blk.key)
        ) {
          candidate = { element: blk.node, nodeKey: blk.key, path };
          break;
        }

        currentKey = parentBlockOf(currentEditor, currentKey)?.key ?? null;
      }

      if (!candidate) return null;

      const ownLocked =
        hasPlugin(currentEditor, CoreLockPlugin) &&
        isOwnLocked(currentEditor, candidate.nodeKey);
      const inheritedLocked =
        hasPlugin(currentEditor, CoreLockPlugin) &&
        isLocked(currentEditor, candidate.nodeKey) &&
        !ownLocked;

      return {
        element: candidate.element,
        inheritedLocked,
        nodeKey: candidate.nodeKey,
        ownLocked,
        path: candidate.path,
      };
    },
    {
      dependsOn: ['selection', 'document', 'configuration'],
      equalityFn: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.nodeKey === right.nodeKey &&
          left.element === right.element &&
          left.ownLocked === right.ownLocked &&
          left.inheritedLocked === right.inheritedLocked &&
          left.path.length === right.path.length &&
          left.path.every((segment, index) => segment === right.path[index])),
    }
  );

  React.useLayoutEffect(() => {
    const containerEl = containerRef.current;
    const editable = editableRef.current;

    if (!containerEl || !editable || !activeBlock) return undefined;

    const { element, nodeKey } = activeBlock;

    const syncPosition = () => {
      const blockEl = findBlockElement(editable, nodeKey);

      if (!blockEl) {
        containerEl.style.visibility = 'hidden';

        return;
      }

      const offsetParent = containerEl.offsetParent as HTMLElement | null;
      const blockRect = blockEl.getBoundingClientRect();
      const editableRect = editable.getBoundingClientRect();
      const win = blockEl.ownerDocument.defaultView;
      const computedStyle = win?.getComputedStyle(editable);
      const isRtl = (computedStyle?.direction ?? 'ltr') === 'rtl';
      const rawRailInset = Number.parseFloat(
        computedStyle?.getPropertyValue('--editor-mobile-right-inset') || '0'
      );
      const railInset =
        Number.isFinite(rawRailInset) && rawRailInset > 0 ? rawRailInset : 0;
      const gutterTop = readDndGutterTop(editor, element, blockEl) ?? 0;

      if (offsetParent) {
        const parentRect = offsetParent.getBoundingClientRect();
        const doc = offsetParent.ownerDocument;
        const isRootOffsetParent =
          offsetParent === doc.body || offsetParent === doc.documentElement;
        const scrollLeft = isRootOffsetParent ? 0 : offsetParent.scrollLeft;
        const scrollTop = isRootOffsetParent ? 0 : offsetParent.scrollTop;
        const scaleX =
          offsetParent.offsetWidth > 0
            ? parentRect.width / offsetParent.offsetWidth
            : 1;
        const scaleY =
          offsetParent.offsetHeight > 0
            ? parentRect.height / offsetParent.offsetHeight
            : 1;
        const trailingClientX = isRtl
          ? editableRect.left + 2 + railInset
          : editableRect.right - MOBILE_HANDLE_WIDTH_PX - 2 - railInset;
        const left =
          (trailingClientX - parentRect.left) / (scaleX || 1) +
          scrollLeft -
          offsetParent.clientLeft;
        const top =
          (blockRect.top - parentRect.top) / (scaleY || 1) +
          scrollTop -
          offsetParent.clientTop +
          Math.max(0, Math.round(gutterTop) - 4);

        containerEl.style.left = `${left}px`;
        containerEl.style.top = `${top}px`;
      } else {
        containerEl.style.left = isRtl
          ? `${editableRect.left + 2 + railInset}px`
          : `${editableRect.right - MOBILE_HANDLE_WIDTH_PX - 2 - railInset}px`;
        containerEl.style.top = `${blockRect.top + Math.max(0, Math.round(gutterTop) - 4)}px`;
      }

      containerEl.style.visibility = '';
    };

    syncPosition();

    const blockEl = findBlockElement(editable, nodeKey);
    const offsetParent = containerEl.offsetParent as HTMLElement | null;
    const win = editable.ownerDocument.defaultView;
    const stopResize = observeResize([editable, blockEl], syncPosition);

    win?.addEventListener('resize', syncPosition);
    win?.addEventListener('scroll', syncPosition, { passive: true });
    if (offsetParent && offsetParent !== editable) {
      offsetParent.addEventListener('scroll', syncPosition, { passive: true });
    }
    editable.addEventListener('scroll', syncPosition, true);

    return () => {
      stopResize();
      win?.removeEventListener('resize', syncPosition);
      win?.removeEventListener('scroll', syncPosition);
      if (offsetParent && offsetParent !== editable) {
        offsetParent.removeEventListener('scroll', syncPosition);
      }
      editable.removeEventListener('scroll', syncPosition, true);
    };
  }, [activeBlock, editableRef, editor]);

  const cleanupDragRef = React.useRef<(() => void) | null>(null);

  React.useEffect(
    () => () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    },
    []
  );

  if (!activeBlock) return null;

  const { element, inheritedLocked, nodeKey, ownLocked } = activeBlock;
  const actionsOpen = activeMenu?.nodeKey === nodeKey;
  const showLockHandle = ownLocked || inheritedLocked;
  const canDrag = !ownLocked && !inheritedLocked;

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;

    const button = event.currentTarget;
    const editable = editableRef.current;
    const doc = button.ownerDocument;
    const win = doc.defaultView;

    if (!editable || !win) return;

    event.preventDefault();
    event.stopPropagation();
    tryCapturePointer(button, event.pointerId);

    const { pointerId } = event;
    const startX = event.clientX;
    const startY = event.clientY;
    const baseListKind = getMobileListKind(element);
    const baseListDepth = getMobileListDepth(element);
    let scrollContainer: HTMLElement | null = null;

    let started = false;
    let dragKeys: readonly NodeKey[] = EMPTY_NODE_KEYS;
    let draggedDomEls: HTMLElement[] = [];
    let ghost: {
      anchorX: number;
      anchorY: number;
      node: HTMLDivElement;
    } | null = null;
    let lastResolution: MobileDropResolution | null = null;
    let lastClientX = startX;
    let lastClientY = startY;
    let scrollRaf = 0;

    const updateDrop = (clientX: number, clientY: number) => {
      lastClientX = clientX;
      lastClientY = clientY;

      if (ghost) {
        const ghostWidth = ghost.node.offsetWidth || 240;
        const maxGhostX = Math.max(8, win.innerWidth - ghostWidth - 8);
        const ghostX = Math.max(
          8,
          Math.min(maxGhostX, Math.round(clientX - ghost.anchorX))
        );
        const ghostY = Math.round(clientY - ghost.anchorY - 14);

        ghost.node.style.transform = `translate3d(${ghostX}px, ${ghostY}px, 0)`;
      }

      const editableRect = editable.getBoundingClientRect();
      const editableStyle = win.getComputedStyle(editable);
      const padLeft = Number.parseFloat(editableStyle.paddingLeft || '0') || 0;
      const padRight =
        Number.parseFloat(editableStyle.paddingRight || '0') || 0;
      const minProbeX = editableRect.left + padLeft + 28;
      const maxProbeX = editableRect.right - padRight - 28;
      const probeX =
        minProbeX <= maxProbeX
          ? Math.min(Math.max(clientX, minProbeX), maxProbeX)
          : editableRect.left + editableRect.width / 2;

      const rawTarget = hitMobileDragTarget(
        editor,
        editable,
        probeX,
        clientY,
        dragKeys
      );
      const resolution = resolveMobileDropWithIndent(
        editor,
        editable,
        rawTarget,
        baseListKind,
        baseListDepth,
        startX,
        clientX
      );

      lastResolution = resolution;
      if (resolution) {
        const { axis, line } = resolution.indicatedTarget;
        setDndDropIndicatorState(editor, {
          height: line.height,
          left: line.x,
          orientation: axis === 'x' ? 'vertical' : 'horizontal',
          top: line.y,
          width: line.width,
        });
      } else {
        setDndDropIndicatorState(editor, null);
      }
    };

    const tickAutoScroll = () => {
      if (!started) return;

      const scroller = scrollContainer;
      const boundsTop = scroller
        ? Math.max(0, scroller.getBoundingClientRect().top)
        : 0;
      const boundsBottom = scroller
        ? Math.min(win.innerHeight, scroller.getBoundingClientRect().bottom)
        : win.innerHeight;
      let delta = 0;

      if (lastClientY < boundsTop + MOBILE_DRAG_AUTOSCROLL_BAND_PX) {
        const depth =
          (boundsTop + MOBILE_DRAG_AUTOSCROLL_BAND_PX - lastClientY) /
          MOBILE_DRAG_AUTOSCROLL_BAND_PX;

        delta = -Math.max(
          3,
          Math.round(Math.min(1, depth) * MOBILE_DRAG_AUTOSCROLL_STEP_PX)
        );
      } else if (lastClientY > boundsBottom - MOBILE_DRAG_AUTOSCROLL_BAND_PX) {
        const depth =
          (lastClientY - (boundsBottom - MOBILE_DRAG_AUTOSCROLL_BAND_PX)) /
          MOBILE_DRAG_AUTOSCROLL_BAND_PX;

        delta = Math.max(
          3,
          Math.round(Math.min(1, depth) * MOBILE_DRAG_AUTOSCROLL_STEP_PX)
        );
      }

      if (delta !== 0) {
        if (scroller) {
          scroller.scrollBy(0, delta);
        } else {
          win.scrollBy(0, delta);
        }
        updateDrop(lastClientX, lastClientY);
      }

      scrollRaf = win.requestAnimationFrame(tickAutoScroll);
    };

    const teardown = () => {
      win.removeEventListener('pointermove', onPointerMove, true);
      win.removeEventListener('pointerup', onPointerUp, true);
      win.removeEventListener('pointercancel', onPointerCancel, true);
      if (scrollRaf) {
        win.cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      if (ghost) {
        ghost.node.remove();
        ghost = null;
      }
      for (const el of draggedDomEls) {
        el.removeAttribute('data-editor-dragging');
      }
      draggedDomEls = [];
      setDndDropIndicatorState(editor, null);
      setDraggingNodeKey(null);
      tryReleasePointer(button, pointerId);
      if (cleanupDragRef.current === teardown) {
        cleanupDragRef.current = null;
      }
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;

      if (!started) {
        const dist = Math.hypot(
          moveEvent.clientX - startX,
          moveEvent.clientY - startY
        );

        if (dist < MOBILE_DRAG_THRESHOLD_PX || !canDrag) return;

        started = true;
        suppressNextClickRef.current = true;
        setDraggingNodeKey(nodeKey);
        onMenuOpenChange(false);
        blurEditor(editor);

        dragKeys = collectMobileDragKeys(editor, nodeKey, element);
        draggedDomEls = [];

        for (const key of dragKeys) {
          const domNode = findBlockElement(editable, key);

          if (domNode) {
            domNode.setAttribute('data-editor-dragging', '');
            draggedDomEls.push(domNode);
          }
        }

        ghost = createMobileDragGhost(editor, editable, doc, element, dragKeys);
        if (!ghost.node.isConnected) {
          doc.body.append(ghost.node);
        }
        scrollContainer = findMobileScrollContainer(editable);
        scrollRaf = win.requestAnimationFrame(tickAutoScroll);
      }

      moveEvent.preventDefault();
      updateDrop(moveEvent.clientX, moveEvent.clientY);
    };

    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;

      const didDrag = started;
      const finalResolution = lastResolution;

      teardown();

      if (didDrag) {
        if (finalResolution && dragKeys.length > 0) {
          commitMobileBlockDrop(
            editor,
            dragKeys,
            finalResolution,
            baseListKind,
            baseListDepth
          );
        }
      } else {
        suppressNextClickRef.current = true;
        openMenu(
          { currentTarget: button },
          editor,
          element,
          nodeKey,
          menuExtension
        );
      }
    };

    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;

      teardown();
    };

    cleanupDragRef.current?.();
    cleanupDragRef.current = teardown;
    win.addEventListener('pointermove', onPointerMove, true);
    win.addEventListener('pointerup', onPointerUp, true);
    win.addEventListener('pointercancel', onPointerCancel, true);
  };

  const isDragging = draggingNodeKey !== null;

  return (
    <div
      ref={containerRef}
      className={cn(
        'pointer-events-auto absolute z-40 flex size-8 items-center justify-center select-none print:hidden',
        isDragging && 'pointer-events-none opacity-0'
      )}
      contentEditable={false}
      data-dnd-mobile-handle-for={nodeKey}
      data-dragging={isDragging ? 'true' : undefined}
      data-editor-prevent-deselect
      data-editor-selectable
      data-slot="mobile-block-handle"
    >
      <button
        ref={handleRef}
        aria-expanded={actionsOpen}
        aria-haspopup="menu"
        aria-label={
          ownLocked
            ? 'Locked block actions'
            : inheritedLocked
              ? 'Locked by parent actions'
              : 'Drag or open block menu'
        }
        className={cn(
          'flex size-8 touch-none items-center justify-center rounded-md p-0 text-muted-foreground/70 transition-colors active:bg-accent/70 active:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground',
          showLockHandle &&
            'text-amber-700/70 dark:text-amber-400/75 [&_svg]:size-3.5'
        )}
        data-editor-prevent-deselect
        data-editor-selectable
        type="button"
        onClick={(event) => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;

            return;
          }

          openMenu(event, editor, element, nodeKey, menuExtension);
        }}
        onPointerDown={handlePointerDown}
      >
        {showLockHandle ? LOCK_HANDLE_ICON : DRAG_HANDLE_ICON}
      </button>
      {actionsOpen && activeMenu && (
        <HandleActionsMenuContent
          editor={activeMenu.editor}
          element={activeMenu.element}
          handleRef={handleRef}
          menu={activeMenu.menu}
          menuExtension={activeMenu.menuExtension}
          open
          onOpenChange={onMenuOpenChange}
        />
      )}
    </div>
  );
}

function DndAfterEditable(): React.ReactElement | null {
  const overlayState = React.useContext(DndOverlayStateContext);

  if (!overlayState) return <DropIndicator />;

  return <DndAfterEditableActive overlayState={overlayState} />;
}

function DndAfterEditableActive({
  overlayState,
}: {
  overlayState: DndOverlayStateValue;
}): React.ReactElement | null {
  const editor = useEditor();

  React.useEffect(() => {
    const doc =
      overlayState.editableRef.current?.ownerDocument ??
      resolveWindow(editor)?.document ??
      globalThis.document;

    if (!doc) return undefined;

    return retainSharedDndStyles(doc);
  }, [editor, overlayState.editableRef]);

  const visibleKeys: NodeKey[] = [];
  const lockedSet =
    overlayState && overlayState.lockedKeys.length > 0
      ? new Set(overlayState.lockedKeys)
      : null;
  const nodeSelectedSet =
    overlayState && overlayState.nodeSelectedKeys.length > 0
      ? new Set(overlayState.nodeSelectedKeys)
      : null;
  const checkInheritedKeys: NodeKey[] = [];
  const pushCheckInherited = (key: NodeKey | null | undefined) => {
    if (key && !lockedSet?.has(key) && !checkInheritedKeys.includes(key)) {
      checkInheritedKeys.push(key);
    }
  };

  pushCheckInherited(overlayState?.activeMenu?.nodeKey);
  pushCheckInherited(overlayState?.hoveredKey);
  if (overlayState) {
    for (const key of overlayState.nodeSelectedKeys) {
      pushCheckInherited(key);
    }
  }

  const gutterOverlayInfo = useEditorSelector(
    (currentEditor) => {
      if (checkInheritedKeys.length === 0) {
        return { inherited: [] as NodeKey[], suppressed: [] as NodeKey[] };
      }
      if (
        !hasPlugin(currentEditor, TablePlugin) &&
        !hasPlugin(currentEditor, CoreLockPlugin)
      ) {
        return { inherited: [] as NodeKey[], suppressed: [] as NodeKey[] };
      }

      const inherited: NodeKey[] = [];
      const suppressed: NodeKey[] = [];

      for (const key of checkInheritedKeys) {
        let isSuppressed = false;
        const blk = elementOf(currentEditor, key);

        // Leading table cells already display the row drag handle along their
        // start border, so a nested block handle would sit side-by-side with it.
        if (blk && hasPlugin(currentEditor, TablePlugin)) {
          const cellBlk = findAbove(
            currentEditor,
            (node) => node.type === 'tableCell',
            point(blk.at, blk.root)
          );
          const cellPath = cellBlk
            ? pathOfBlock(currentEditor, cellBlk.key)
            : null;

          if (cellPath && cellPath.at(-1) === 0) {
            const isIndentedOrList =
              Boolean((blk.node as { listType?: unknown }).listType) ||
              Number((blk.node as { indent?: unknown }).indent ?? 0) > 0;

            if (!isIndentedOrList) {
              isSuppressed = true;
            }
          }
        }

        if (
          hasPlugin(currentEditor, CoreLockPlugin) &&
          isLocked(currentEditor, key) &&
          !isOwnLocked(currentEditor, key)
        ) {
          inherited.push(key);

          // Locked blockquotes and table cells already display a lock cue on the
          // container itself; rendering a second inner gutter handle collides with
          // the blockquote left rule or cell text.
          if (
            !isSuppressed &&
            blk &&
            Boolean(
              findAbove(
                currentEditor,
                (node) =>
                  (node as { locked?: boolean }).locked === true &&
                  (node.type === 'blockquote' || node.type === 'tableCell'),
                point(blk.at, blk.root)
              )
            )
          ) {
            isSuppressed = true;
          }
        }

        if (isSuppressed) {
          suppressed.push(key);
        }
      }

      return { inherited, suppressed };
    },
    {
      dependsOn:
        checkInheritedKeys.length > 0
          ? (['configuration', 'document'] as const)
          : (['configuration'] as const),
      editor,
      equalityFn: (left, right) => {
        if (left === right) return true;
        if (
          left.inherited.length !== right.inherited.length ||
          left.suppressed.length !== right.suppressed.length
        ) {
          return false;
        }

        return (
          left.inherited.every(
            (key, index) => key === right.inherited[index]
          ) &&
          left.suppressed.every((key, index) => key === right.suppressed[index])
        );
      },
    }
  );
  const inheritedLockedSet =
    gutterOverlayInfo.inherited.length > 0
      ? new Set(gutterOverlayInfo.inherited)
      : null;
  const suppressedGutterSet =
    gutterOverlayInfo.suppressed.length > 0
      ? new Set(gutterOverlayInfo.suppressed)
      : null;

  if (
    overlayState &&
    !overlayState.isCoarsePointer &&
    !overlayState.hasTableCellSelection &&
    !overlayState.inkDrawActive
  ) {
    const pushUnique = (key: NodeKey | null | undefined) => {
      if (key && !visibleKeys.includes(key)) {
        visibleKeys.push(key);
      }
    };

    if (
      overlayState.hoveredKey &&
      !suppressedGutterSet?.has(overlayState.hoveredKey)
    ) {
      pushUnique(overlayState.hoveredKey);
    }
    pushUnique(overlayState.activeMenu?.nodeKey);

    for (const key of overlayState.nodeSelectedKeys) {
      if (!suppressedGutterSet?.has(key)) {
        pushUnique(key);
      }
    }
    for (const key of overlayState.lockedKeys) {
      pushUnique(key);
    }
  }

  return (
    <>
      <DndBlockHashNavigator editor={editor} />
      <DropIndicator />
      {overlayState &&
        overlayState.isCoarsePointer &&
        !overlayState.hasTableCellSelection &&
        !overlayState.inkDrawActive && (
          <MobileRightBlockHandle
            activeMenu={overlayState.activeMenu}
            editableRef={overlayState.editableRef}
            onMenuOpenChange={overlayState.onMenuOpenChange}
            openMenu={overlayState.openMenu}
          />
        )}
      {overlayState &&
        visibleKeys.map((nodeKey) => (
          <DndBlockGutterOverlay
            key={nodeKey}
            activeMenu={overlayState.activeMenu}
            editableRef={overlayState.editableRef}
            inheritedLocked={inheritedLockedSet?.has(nodeKey) ?? false}
            isHovered={overlayState.hoveredKey === nodeKey}
            isNodeSelected={nodeSelectedSet?.has(nodeKey) ?? false}
            nodeKey={nodeKey}
            ownLocked={lockedSet?.has(nodeKey) ?? false}
            onGutterButtonActive={overlayState.onGutterButtonActive}
            onGutterPointerEnter={overlayState.onGutterPointerEnter}
            onGutterPointerLeave={overlayState.onGutterPointerLeave}
            onMenuOpenChange={overlayState.onMenuOpenChange}
            openMenu={overlayState.openMenu}
            suppressTooltip={overlayState.suppressTooltip}
          />
        ))}
    </>
  );
}

function Gutter({
  actionsOpen,
  children,
  className,
  ...props
}: React.ComponentProps<'div'> & { actionsOpen?: boolean }) {
  return (
    <div
      {...props}
      className={cn(
        'editor-gutterLeft',
        'pointer-events-none absolute end-full top-0 z-50 flex h-full w-[22px] select-none opacity-0 hover:opacity-100 data-dnd-inside-cell:z-35 print:hidden',
        'focus-within:opacity-100',
        className,
        !actionsOpen && 'max-sm:hidden!',
        'pointer-coarse:hidden! [@media(hover:none)]:hidden!'
      )}
      contentEditable={false}
      data-editor-selectable
    >
      {children}
    </div>
  );
}

function ExternalEdgeDropOverlay({
  edgeDrop: { label = 'Open beside', rect, side },
}: {
  edgeDrop: ActiveEdgeDrop;
}) {
  const width = Math.min(168, Math.max(136, Math.round(rect.width * 0.18)));
  const left =
    side === 'left' ? rect.left + 12 : rect.left + rect.width - 12 - width;

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 [left:0] z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-editor-primary/60 bg-editor-primary/8 backdrop-blur-[2px] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 print:hidden"
      data-external-edge-drop={side}
      style={{
        height: Math.max(0, rect.height - 24),
        transform: `translate(${left}px, ${rect.top + 12}px)`,
        width,
      }}
    >
      <span className="inline-flex items-center gap-1.5 rounded-full border border-editor-primary/30 bg-background/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm">
        <Columns2Icon className="size-3.5 text-foreground" />
        {label}
      </span>
    </div>
  );
}

function DropIndicator(): React.ReactElement | null {
  const { root } = useScope();
  const { active, activeEdgeDrop, indicator, win } = useDndDropIndicator();

  if (root !== undefined || !active || !win) return null;
  if (activeEdgeDrop) {
    return createPortal(
      <ExternalEdgeDropOverlay edgeDrop={activeEdgeDrop} />,
      win.document.body
    );
  }
  if (!indicator) return null;

  const isHorizontal = indicator.orientation === 'horizontal';
  const axis = isHorizontal ? 'y' : 'x';

  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 [left:0] z-50 rounded-full bg-editor-primary/50 print:hidden"
      data-drop-indicator={axis}
      style={
        isHorizontal
          ? {
              height: 2,
              transform: `translate(${indicator.left}px, ${indicator.top - 1}px)`,
              width: indicator.width,
            }
          : {
              height: indicator.height,
              transform: `translate(${indicator.left - 1}px, ${indicator.top}px)`,
              width: 2,
            }
      }
    >
      <div
        className={cn(
          'absolute size-2 rounded-full border-2 border-editor-primary bg-background',
          isHorizontal
            ? '-start-1 -translate-y-1/2 top-1/2'
            : '-top-1 -translate-x-1/2 left-1/2'
        )}
        data-drop-indicator-terminal
      />
    </div>,
    win.document.body
  );
}

function DndRoot({ children, mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  return (
    <TooltipProvider>
      <DndOverlayProvider editableRef={editableRef} root={mounted?.root}>
        {children}
      </DndOverlayProvider>
    </TooltipProvider>
  );
}

/**
 * Block handles, the drop indicator, the keyboard block move and drops from
 * outside the editor (see `DndExternalDropProvider`).
 */
export const DndPlugin = BaseReactDndPlugin;

let blockIdCounter = 0;
const nextBlockId = (): string => {
  blockIdCounter += 1;
  return (
    globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 10) ??
    `blk_${Date.now().toString(36)}_${blockIdCounter}`
  );
};

const ensureBlockIdsPlugin = definePlugin({
  key: 'dnd-block-ids',
  build: () => [
    provide(lifecycleFacet, {
      mount({ editor }) {
        if (editor.readOnly || hasPlugin(editor, 'sync')) return;
        const docVal = valueOf(editor);
        const needsId = docVal.children.some(
          (child) =>
            isElementNode(child) &&
            (typeof child.id !== 'string' || child.id.length === 0)
        );
        if (!needsId) return;
        const prevSel = selectionOf(editor);
        editor.update(
          (tx) => {
            const { children } = valueOf(tx);
            let pos = 0;
            for (const child of children) {
              const w = widthOf(tx.state, child);
              if (
                isElementNode(child) &&
                (typeof child.id !== 'string' || child.id.length === 0)
              ) {
                replace(tx, pos, pos + w, undefined, [
                  { ...child, id: nextBlockId() },
                ]);
              }
              pos += w;
            }
            if (prevSel) select(tx, prevSel);
          },
          { save: false }
        );
      },
    }),
  ],
});

const dndUiPlugin = definePlugin({
  key: 'dnd-ui',
  build: () => [
    inject((node) =>
      node.type === 'callout'
        ? { attrs: { 'data-node-type': 'callout' } }
        : null
    ),
    keymap(BaseReactDndPlugin.key, {
      copyBlockLink: {
        keys: [BLOCK_LINK_KEYS.apple, BLOCK_LINK_KEYS.other],
        handler: ({ editor }) => {
          const block = readMenuBlocks(editor)[0]?.[0];

          if (!isElementNode(block)) return false;

          void copyBlockLink(editor, block);

          return true;
        },
      },
      openBlockMenu: {
        keys: BLOCK_MENU_KEYS,
        handler: ({ editor }) => {
          if (editor.readOnly) return false;

          const win = resolveWindow(editor);
          const active = win?.document.activeElement ?? null;
          const ElementCtor = win?.Element ?? Element;

          if (
            active instanceof ElementCtor &&
            active.closest('.cm-editor, input, textarea, select')
          ) {
            return false;
          }

          return dndBlockMenuOpeners.get(editor)?.() ?? false;
        },
      },
    }),
    slotView('afterEditable', DndAfterEditable),
    slotView('wrapRoot', DndRoot),
  ],
});

export const DndKit = [BaseReactDndPlugin, ensureBlockIdsPlugin, dndUiPlugin];

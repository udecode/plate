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
import { type Element, type NodeKey, ElementApi, SelectionApi } from 'platejs';
import {
  BaseDndPlugin,
  BLOCK_LINK_KEYS,
  countBlocksText,
  type DndBlockActions,
  DUPLICATE_BLOCK_KEYS,
} from 'platejs/dnd';
import {
  type ActiveEdgeDrop,
  copyBlockLink as copyNativeBlockLink,
  DndExternalDropProvider,
  DndPlugin as BaseReactDndPlugin,
  DndTableSelectionProvider,
  type ExternalDropEdge,
  type ExternalDropHandler,
  setExternalDragGhost as setNativeExternalDragGhost,
  startNativeBlockDrag,
  useDndBlockHover,
  useDndDropIndicator,
  useDndGutterPosition,
  useDndTableCellSelection,
} from 'platejs/dnd/react';
import { BaseLockPlugin } from 'platejs/lock';
import {
  type Editor,
  type RenderNodeWrapperProps,
  type WrapRootProps,
  useEditor,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import { BaseTablePlugin } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Avatar, AvatarImage } from '@/components/ui/avatar';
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
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import {
  type ShortcutKeys,
  useFormatShortcut,
} from '@/registry/hooks/use-shortcut-props';

export { BLOCK_LINK_KEYS, DndExternalDropProvider, DUPLICATE_BLOCK_KEYS };
export type { ExternalDropEdge, ExternalDropHandler };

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

const BLOCK_TYPE_LABELS: Record<string, string> = {
  aiBlock: 'AI block',
  codeBlock: 'Code block',
  columnGroup: 'Columns',
  details: 'Toggle',
  horizontalRule: 'Divider',
  mediaEmbed: 'Embed',
  paragraph: 'Text',
  syncedBlock: 'Synced block',
  toc: 'Table of contents',
};

const LIST_TYPE_LABELS: Record<string, string> = {
  bulleted: 'Bulleted list',
  numbered: 'Numbered list',
  task: 'To-do list',
};

/** A block's type as the block menu names it, such as `Heading 2`. */
export const formatBlockTypeLabel = (element: Element) => {
  const { level, listType, type } = element;

  if (typeof listType === 'string' && LIST_TYPE_LABELS[listType]) {
    return LIST_TYPE_LABELS[listType];
  }
  if (type === 'heading' && typeof level === 'number') {
    return `Heading ${level}`;
  }

  const words = type
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();

  return (
    BLOCK_TYPE_LABELS[type] ?? words.charAt(0).toUpperCase() + words.slice(1)
  );
};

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

/**
 * Start a native block drag from a handle and use the dragged blocks as the
 * drag image, held at the pointer's offset from the first block. Tall or heavy
 * blocks, such as tables and media, drag as a compact card instead.
 */
export const startBlockDrag = (
  editor: Editor,
  event: React.DragEvent,
  element: Element
) => {
  startNativeBlockDrag(editor, event, element, {
    compactTypes: COMPACT_DRAG_TYPES,
    createCompactPreview: ({ count, document, element: dragged, snippet }) =>
      createCompactDragCard(document, {
        label: count > 1 ? `${count} blocks` : formatBlockTypeLabel(dragged),
        snippet,
      }),
    createOverflowBadge: ({ document, overflow }) => {
      const more = document.createElement('div');

      more.className =
        'mt-1 inline-flex rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground text-xs';
      more.textContent = `+${overflow} more`;

      return more;
    },
  });
};

/**
 * Use a compact pill, an icon and a label, as the drag image instead of the
 * browser's snapshot of the dragged row.
 */
export const setExternalDragGhost = (
  event: React.DragEvent | DragEvent,
  { icon, label }: { icon?: string | null; label: string }
) => {
  setNativeExternalDragGhost(event, {
    icon,
    label,
    render: ({ document, icon: glyphIcon, label: textLabel }) => {
      const ghost = document.createElement('div');

      ghost.className =
        'inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-border/80 bg-popover px-2.5 py-1.5 font-medium text-popover-foreground text-sm shadow-md';
      ghost.style.cssText =
        'position:fixed;top:-1000px;left:-1000px;pointer-events:none;';
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');

      const glyph = glyphIcon?.trim();

      if (glyph) {
        const emoji = document.createElement('span');

        emoji.className = 'shrink-0 leading-none';
        emoji.textContent = glyph;
        ghost.append(emoji);
      } else {
        ghost.append(
          createGlyph(document, [
            'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
            'M14 2v6h6M8 13h8M8 17h5',
          ])
        );
      }

      const text = document.createElement('span');

      text.className = 'min-w-0 truncate';
      text.textContent = textLabel;
      ghost.append(text);

      return ghost;
    },
  });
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

/**
 * Optional page facts for the block menus. The app knows who edited the page
 * and how its blocks are linked; the editor does not.
 */
export type BlockMenuMetadata = {
  editedAt?: Date | number | string | null;
  editedBy?: { avatarUrl?: string | null; name: string } | null;
  /** The URL that opens the page at a block. Returns null when it has none. */
  getBlockUrl?: (blockId: string) => string | null;
};

const BlockMenuMetadataContext = React.createContext<BlockMenuMetadata | null>(
  null
);

/** Provides page facts to the block menus of the editor around it. */
export function BlockMenuMetadataProvider({
  children,
  value,
}: {
  children: React.ReactNode;
  value: BlockMenuMetadata;
}) {
  const editor = useEditor();
  const { getBlockUrl } = value;

  // The copy link shortcut runs outside React, so it reads the per-view store.
  React.useEffect(() => {
    const dnd = editor.plugin(BaseReactDndPlugin);

    if (!dnd.installed) return undefined;
    const next = getBlockUrl ?? null;

    dnd.viewStore.set({ getBlockUrl: next });

    return () => {
      if (dnd.viewStore.get('getBlockUrl') === next) {
        dnd.viewStore.set({ getBlockUrl: null });
      }
    };
  }, [editor, getBlockUrl]);

  return (
    <BlockMenuMetadataContext value={value}>
      {children}
    </BlockMenuMetadataContext>
  );
}

export function useBlockMenuMetadata() {
  return React.useContext(BlockMenuMetadataContext);
}

const fallbackHashBlockUrl = (blockId: string, win: Window) => {
  const { origin, pathname, search } = win.location;

  return `${origin}${pathname}${search}#${encodeURIComponent(blockId)}`;
};

/** Copies a URL that opens the page at `element`, and toasts the result. */
export const copyBlockLink = (editor: Editor, element: Element) =>
  copyNativeBlockLink(editor, element, {
    fallbackUrl: fallbackHashBlockUrl,
    onResult: ({ copied }) => {
      if (copied) toast.success('Block link copied');
      else toast.error('Could not copy block link');
    },
  });

const readMenuBlocks = (editor: Editor) => {
  const dnd = editor.plugin(BaseDndPlugin);

  if (dnd.installed) return dnd.read.menuBlocks();
  if (editor.read.selection.nodeMode()) return editor.read.selection.nodes();
  if (!editor.read.selection()) return [];

  return editor.read.nodes.blocks({ mode: 'highest' });
};

/** The selected block's type above the menu items, such as `Heading 1`. */
export function BlockMenuHeader() {
  const query = useBlockMenuQuery();
  const label = useEditorSelector((editor) => {
    const blocks = readMenuBlocks(editor);
    const node = blocks[0]?.[0];

    if (blocks.length > 1) return `${blocks.length} blocks`;

    return ElementApi.isElement(node) ? formatBlockTypeLabel(node) : null;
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

const countLabel = (count: number, noun: string) =>
  `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const formatEditedAt = (value: Date | number | string) => {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return null;

  const days = Math.round(
    (startOfDay(new Date()) - startOfDay(date)) / 86_400_000
  );
  const time = date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;

  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

/**
 * Who last edited the page, when, and the selected blocks' word and character
 * counts, below the menu items.
 */
export function BlockMenuFooter() {
  const query = useBlockMenuQuery();
  const metadata = useBlockMenuMetadata();
  const counts = useEditorSelector((editor) => {
    const { characters, words } = countBlocksText(readMenuBlocks(editor));

    return `${countLabel(words, 'word')}, ${countLabel(characters, 'character')}`;
  });

  if (query) return null;

  const editedBy = metadata?.editedBy;
  const editedAt = metadata?.editedAt
    ? formatEditedAt(metadata.editedAt)
    : null;

  return (
    <div
      className="-mx-1 mt-1 flex shrink-0 flex-col gap-0.5 border-t border-border/60 px-3 pt-1.5 pb-1 text-xs text-muted-foreground tabular-nums select-none"
      data-slot="block-menu-footer"
    >
      {editedBy ? (
        <>
          <p className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">Last edited by </span>
            {editedBy.avatarUrl && (
              <Avatar className="size-4 shrink-0">
                <AvatarImage alt="" src={editedBy.avatarUrl} />
              </Avatar>
            )}
            <span className="truncate font-medium text-foreground/80">
              {editedBy.name}
            </span>
          </p>
          {editedAt && <p>{editedAt}</p>}
        </>
      ) : (
        editedAt && <p>Last edited {editedAt}</p>
      )}
      <p>{counts}</p>
    </div>
  );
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
      inputRef.current?.focus({ preventScroll: true });
    });

    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <BlockMenuQueryContext value={normalizedQuery}>
      <div className="shrink-0 px-1 pt-0.5 pb-1" data-slot="block-menu-search">
        <input
          ref={inputRef}
          aria-label="Search actions"
          className="h-7 w-full rounded-md border border-border/80 bg-muted/40 px-2 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 [@media(pointer:coarse)]:text-base"
          placeholder="Search actions..."
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              firstMenuItem(event.currentTarget)?.focus();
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
      finalFocus={() => editor.api.dom.focus()}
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

const hiddenWhenClosed = 'data-closed:hidden data-[state=closed]:hidden';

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
      <TooltipContent
        className={cn('animate-none! transition-none!', hiddenWhenClosed)}
      >
        {label}
        {hint && <span className="ms-2 opacity-60">{hint}</span>}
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
      <SubContent className="w-52 animate-none! rounded-xl border border-border/80 p-1 shadow-md transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:gap-2 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4">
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
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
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

// A slash plugin opens on typed input only, so the new block gets a real
// beforeinput once the editor holds focus.
const typeSlash = (editor: Editor) => {
  const editorRoot = editor.api.dom.root();
  const win = editor.api.dom.resolveWindow() as
    | (Window & typeof globalThis)
    | null;
  const active = win?.document.activeElement ?? null;

  if (
    !editorRoot ||
    !win ||
    !active ||
    !(active instanceof win.HTMLElement) ||
    !active.isContentEditable ||
    active.closest('[data-editor-root]') !== editorRoot
  ) {
    return;
  }

  active.dispatchEvent(
    new win.InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      data: '/',
      inputType: 'insertText',
    })
  );
};

const addBlockBelow = (editor: Editor, element: Element) => {
  let slash = false;

  if (
    !editor.plugin(BaseDndPlugin).api.insertBlockBelow(element, {
      onInsert: ({ hasPlugin }) => {
        slash = hasPlugin('slashCommand');
      },
    })
  ) {
    return;
  }

  editor.api.dom.focus();

  if (slash) requestAnimationFrame(() => typeSlash(editor));
};

type HandleMenuState = DndBlockActions & { rtl: boolean };

const HOVER_CLOSE_GRACE_MS = 175;
const EMPTY_NODE_KEYS: readonly NodeKey[] = [];

const ADD_BLOCK_ICON = <PlusIcon className="size-4" />;
const DRAG_HANDLE_ICON = <GripVertical />;

type DndActiveMenu = Readonly<{
  buttonEl: HTMLButtonElement;
  draggableEl: HTMLElement | null;
  editor: Editor;
  element: Element;
  menu: HandleMenuState;
  menuExtension: BlockHandleMenuExtension | null;
}>;

type DndOverlayContextValue = Readonly<{
  hasTableCellSelection: boolean;
  onBlockPointerEnter: (draggableEl: HTMLElement, element: Element) => void;
  onBlockPointerLeave: (draggableEl: HTMLElement) => void;
  onGutterButtonActive: (
    draggableEl: HTMLElement | null,
    active: boolean
  ) => void;
  onGutterPointerEnter: (draggableEl: HTMLElement | null) => void;
  openMenu: (
    event: React.MouseEvent<HTMLButtonElement>,
    editor: Editor,
    element: Element,
    menuExtension: BlockHandleMenuExtension | null
  ) => void;
}>;

const DndOverlayContext = React.createContext<DndOverlayContextValue | null>(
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
  element: Element;
  handleRef: React.RefObject<HTMLButtonElement | null>;
  menu: HandleMenuState;
  menuExtension?: BlockHandleMenuExtension | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const contextMenuExtension = React.useContext(BlockHandleMenuContext);
  const menuExtension = explicitMenuExtension ?? contextMenuExtension;
  const dnd = editor.plugin(BaseDndPlugin);
  const nodes = () => editor.read.transfer.nodes({ node: element });
  const blockSelection = () => dnd.read.blockSelection(element);
  const move = (to: 'next' | 'previous', announce: string) => {
    editor.api.transfer.move({ announce, nodes: nodes(), to });
  };
  const setLocked = (locked: boolean) => {
    const keys = nodes();

    editor.update((tx) => {
      const lock = tx.plugin(BaseLockPlugin);

      for (const key of keys) {
        if (locked) lock.lock({ at: key });
        else lock.unlock({ at: key });
      }
    });
  };
  const besideActions: HandleAction[] = menu.beside.map(
    ({ direction, to }) => ({
      icon: <Columns2Icon />,
      label:
        direction === 'previous' ? 'Move beside previous' : 'Move beside next',
      run: () => {
        editor.api.transfer.move({
          announce: 'Moved beside',
          nodes: menu.keys,
          to,
        });
      },
    })
  );
  const lockAction: HandleAction[] = editor.plugin(BaseLockPlugin).installed
    ? [
        menu.lockState === 'own'
          ? {
              icon: <LockOpenIcon />,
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

            if (at) {
              editor.update((tx) => {
                tx.blocks.duplicate({ at });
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

            if (at) editor.update.nodes.remove({ at });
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
              run: () => move('previous', 'Moved up'),
            },
            {
              disabled: !menu.canMoveDown,
              icon: <ArrowDownIcon />,
              label: 'Move down',
              run: () => move('next', 'Moved down'),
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
              void editor.api.dom.clipboard.cut({ at: nodes() });
            },
          },
          ...lockAction,
        ]}
      />
    </HandleActionsMenu>
  );
}

function DraggableGutter({
  draggableEl,
  editor,
  element,
  isNodeSelected = false,
  isSelected = false,
  ownLocked = false,
  renderPath,
}: {
  draggableEl: HTMLElement | null;
  editor: Editor;
  element: Element;
  isNodeSelected?: boolean;
  isSelected?: boolean;
  ownLocked?: boolean;
  renderPath: readonly number[];
}) {
  const draggableRef = React.useRef<HTMLElement | null>(null);
  const handleRef = React.useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = React.useState<HandleMenuState | null>(null);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const topLevel = renderPath.length === 1;
  const hasTableCellSelection = useDndTableCellSelection();
  const table = editor.plugin(BaseTablePlugin);
  const isTable = table.installed && element.type === table.schema.type;
  const dnd = editor.plugin(BaseDndPlugin);

  React.useLayoutEffect(() => {
    draggableRef.current = draggableEl;
  }, [draggableEl]);

  React.useLayoutEffect(() => {
    if (!draggableEl) return undefined;
    draggableEl.toggleAttribute('data-actions-open', actionsOpen);

    return () => {
      draggableEl.removeAttribute('data-actions-open');
    };
  }, [actionsOpen, draggableEl]);

  useDndGutterPosition({
    draggableRef,
    editor,
    element,
    enabled: Boolean(draggableEl),
  });

  const setGutterActive = (active: boolean) => {
    if (draggableEl) {
      draggableEl.toggleAttribute('data-gutter-active', active);
    }
  };

  const selectBlocks = () => dnd.api.selectBlocks(element);
  const openActions = (event: React.MouseEvent<HTMLElement>) => {
    selectBlocks();
    const actions = dnd.read.blockActions(element);

    setMenu({
      ...actions,
      rtl:
        event.currentTarget.ownerDocument.defaultView?.getComputedStyle(
          event.currentTarget
        ).direction === 'rtl',
    });
    setActionsOpen(true);
  };

  if (hasTableCellSelection) return null;

  return (
    <Gutter
      className={cn(
        isTable && 'end-[calc(100%+1rem)]',
        actionsOpen && 'opacity-100',
        isSelected &&
          '[@media(hover:none)]:flex! [@media(hover:none)]:opacity-100',
        (isNodeSelected || actionsOpen) && 'flex!',
        ownLocked && 'flex! opacity-100'
      )}
    >
      {topLevel && (
        <button
          aria-label="Add block below"
          className={cn(
            'pointer-events-auto absolute end-full top-(--editor-gutter-top) hidden h-6 w-4.5 cursor-pointer items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground sm:flex [@media(hover:none)]:hidden',
            ownLocked &&
              'opacity-0 focus-visible:opacity-100 in-data-hovered:opacity-100'
          )}
          data-editor-prevent-deselect
          data-editor-selectable
          type="button"
          onBlur={() => setGutterActive(false)}
          onClick={() => addBlockBelow(editor, element)}
          onFocus={() => setGutterActive(true)}
          onPointerEnter={() => setGutterActive(true)}
          onPointerLeave={() => setGutterActive(false)}
        >
          {ADD_BLOCK_ICON}
        </button>
      )}
      <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <button
            ref={handleRef}
            aria-expanded={actionsOpen}
            aria-haspopup="menu"
            aria-label={ownLocked ? 'Locked block actions' : 'Drag block'}
            className={cn(
              'pointer-events-auto absolute start-0 top-(--editor-gutter-top) flex h-6 w-4.5 cursor-grab items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground [:is(td,th)_&]:w-3',
              ownLocked && 'text-muted-foreground/70 [&_svg]:size-3.5'
            )}
            data-editor-prevent-deselect
            data-editor-selectable
            draggable
            type="button"
            onBlur={() => setGutterActive(false)}
            onClick={openActions}
            onContextMenu={selectBlocks}
            onDragStart={(event) => startBlockDrag(editor, event, element)}
            onFocus={() => setGutterActive(true)}
            onPointerEnter={() => setGutterActive(true)}
            onPointerLeave={() => setGutterActive(false)}
          >
            {ownLocked ? <LockIcon /> : DRAG_HANDLE_ICON}
          </button>
        </TooltipTrigger>
        <TooltipContent className={hiddenWhenClosed}>
          {ownLocked
            ? 'Locked block, Option/Alt-drag to copy, click for actions'
            : 'Drag to move, click for actions'}
        </TooltipContent>
      </Tooltip>
      {menu && (
        <HandleActionsMenuContent
          editor={editor}
          element={element}
          handleRef={handleRef}
          menu={menu}
          open={actionsOpen}
          onOpenChange={setActionsOpen}
        />
      )}
    </Gutter>
  );
}

function LockedDraggable(props: RenderNodeWrapperProps) {
  const { children, editor, element, renderPath } = props;
  const draggableRef = React.useRef<HTMLDivElement>(null);
  const [draggableEl, setDraggableEl] = React.useState<HTMLDivElement | null>(
    null
  );
  const selected = useElementSelected();
  const nodeSelected = useElementSelected({ mode: 'node' });
  const table = editor.plugin(BaseTablePlugin);
  const isTable = table.installed && element.type === table.schema.type;
  const hoverProps = useDndBlockHover({
    draggableRef,
    editor,
    element,
  });

  React.useLayoutEffect(() => {
    setDraggableEl(draggableRef.current);
  }, []);

  return (
    <div
      ref={draggableRef}
      className={cn(
        'editor-draggable relative data-hovered:[&>.editor-gutterLeft]:opacity-100 [&>.editor-blockWrapper>[data-editor-dragging]]:opacity-50',
        '[&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:rounded-md [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:bg-accent/70 [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:outline-1 [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:outline-offset-2 [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:outline-ring/50',
        '[&[data-block-link-target]>.editor-blockWrapper]:rounded-md [&[data-block-link-target]>.editor-blockWrapper]:bg-primary/12 [&[data-block-link-target]>.editor-blockWrapper]:outline-1 [&[data-block-link-target]>.editor-blockWrapper]:outline-offset-2 [&[data-block-link-target]>.editor-blockWrapper]:outline-primary/40',
        '[--node-selection-tint:color-mix(in_oklab,var(--foreground)_7%,transparent)] dark:[--node-selection-tint:color-mix(in_oklab,var(--foreground)_12%,transparent)] [&[data-actions-open]]:[--node-selection-tint:transparent]',
        isTable &&
          'isolate [&:is(:hover,[data-hover-grace])>.editor-gutterLeft]:opacity-100'
      )}
      data-dnd-key={props.attributes?.['data-editor-node-key']}
      data-locked="true"
      {...hoverProps}
    >
      <DraggableGutter
        draggableEl={draggableEl}
        editor={editor}
        element={element}
        isNodeSelected={nodeSelected}
        isSelected={selected}
        ownLocked
        renderPath={renderPath}
      />
      <div className="editor-blockWrapper flow-root">{children}</div>
    </div>
  );
}

function Draggable(props: RenderNodeWrapperProps) {
  const { attributes, children, editor, element, renderPath } = props;
  const overlay = React.useContext(DndOverlayContext);
  const menuExtension = React.useContext(BlockHandleMenuContext);

  if (element.locked === true) {
    return <LockedDraggable {...props} />;
  }

  const topLevel = renderPath.length === 1;
  const table = editor.plugin(BaseTablePlugin);
  const isTable = table.installed && element.type === table.schema.type;
  const hasTableCellSelection = overlay?.hasTableCellSelection ?? false;

  return (
    <div
      className={cn(
        'editor-draggable relative data-hovered:[&>.editor-gutterLeft]:opacity-100 [&>.editor-blockWrapper>[data-editor-dragging]]:opacity-50',
        '[&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:rounded-md [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:bg-accent/70 [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:outline-1 [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:outline-offset-2 [&:is([data-actions-open],[data-gutter-active])>.editor-blockWrapper]:outline-ring/50',
        '[&[data-block-link-target]>.editor-blockWrapper]:rounded-md [&[data-block-link-target]>.editor-blockWrapper]:bg-primary/12 [&[data-block-link-target]>.editor-blockWrapper]:outline-1 [&[data-block-link-target]>.editor-blockWrapper]:outline-offset-2 [&[data-block-link-target]>.editor-blockWrapper]:outline-primary/40',
        '[--node-selection-tint:color-mix(in_oklab,var(--foreground)_7%,transparent)] dark:[--node-selection-tint:color-mix(in_oklab,var(--foreground)_12%,transparent)] [&[data-actions-open]]:[--node-selection-tint:transparent]',
        'data-actions-open:[&>.editor-gutterLeft]:flex! data-actions-open:[&>.editor-gutterLeft]:opacity-100 data-node-selected-gutter:[&>.editor-gutterLeft]:flex!',
        isTable &&
          'isolate [&:is(:hover,[data-hover-grace])>.editor-gutterLeft]:opacity-100',
        !topLevel &&
          isTable &&
          '[&:not(:hover,[data-hover-grace])>.editor-gutterLeft]:hidden',
        !topLevel &&
          !isTable &&
          'not-data-hovered:[&>.editor-gutterLeft]:hidden'
      )}
      data-dnd-depth={renderPath.length}
      data-dnd-key={attributes?.['data-editor-node-key']}
      data-dnd-table={isTable ? '' : undefined}
      onPointerEnter={(event) => {
        overlay?.onBlockPointerEnter(event.currentTarget, element);
      }}
      onPointerLeave={(event) => {
        overlay?.onBlockPointerLeave(event.currentTarget);
      }}
    >
      {!hasTableCellSelection && (
        <Gutter
          className={isTable ? 'end-[calc(100%+1rem)]' : undefined}
          onPointerEnter={(event) => {
            overlay?.onGutterPointerEnter(event.currentTarget.parentElement);
          }}
        >
          {topLevel && (
            <button
              aria-label="Add block below"
              className="pointer-events-auto absolute end-full top-(--editor-gutter-top) hidden h-6 w-4.5 cursor-pointer items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground sm:flex [@media(hover:none)]:hidden"
              data-editor-prevent-deselect
              data-editor-selectable
              type="button"
              onBlur={(event) => {
                overlay?.onGutterButtonActive(
                  event.currentTarget.closest('.editor-draggable'),
                  false
                );
              }}
              onClick={() => addBlockBelow(editor, element)}
              onFocus={(event) => {
                overlay?.onGutterButtonActive(
                  event.currentTarget.closest('.editor-draggable'),
                  true
                );
              }}
              onPointerEnter={(event) => {
                overlay?.onGutterButtonActive(
                  event.currentTarget.closest('.editor-draggable'),
                  true
                );
              }}
              onPointerLeave={(event) => {
                overlay?.onGutterButtonActive(
                  event.currentTarget.closest('.editor-draggable'),
                  false
                );
              }}
            >
              {ADD_BLOCK_ICON}
            </button>
          )}
          <button
            aria-expanded={false}
            aria-haspopup="menu"
            aria-label="Drag block"
            className="pointer-events-auto absolute start-0 top-(--editor-gutter-top) flex h-6 w-4.5 cursor-grab items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground [:is(td,th)_&]:w-3"
            data-editor-prevent-deselect
            data-editor-selectable
            draggable
            title="Drag to move, click for actions"
            type="button"
            onBlur={(event) => {
              overlay?.onGutterButtonActive(
                event.currentTarget.closest('.editor-draggable'),
                false
              );
            }}
            onClick={(event) => {
              overlay?.openMenu(event, editor, element, menuExtension);
            }}
            onContextMenu={() => {
              editor.plugin(BaseDndPlugin).api.selectBlocks(element);
            }}
            onDragStart={(event) => startBlockDrag(editor, event, element)}
            onFocus={(event) => {
              overlay?.onGutterButtonActive(
                event.currentTarget.closest('.editor-draggable'),
                true
              );
            }}
            onPointerEnter={(event) => {
              overlay?.onGutterButtonActive(
                event.currentTarget.closest('.editor-draggable'),
                true
              );
            }}
            onPointerLeave={(event) => {
              overlay?.onGutterButtonActive(
                event.currentTarget.closest('.editor-draggable'),
                false
              );
            }}
          >
            {DRAG_HANDLE_ICON}
          </button>
        </Gutter>
      )}
      <div className="editor-blockWrapper flow-root">{children}</div>
    </div>
  );
}

function DndHoveredGutterPosition({
  editor,
  target,
}: {
  editor: Editor;
  target: Readonly<{ draggableEl: HTMLElement; element: Element }>;
}) {
  const draggableRef = React.useRef<HTMLElement | null>(null);

  React.useLayoutEffect(() => {
    draggableRef.current = target.draggableEl;
  }, [target.draggableEl]);

  useDndGutterPosition({
    draggableRef,
    editor,
    element: target.element,
    enabled: true,
  });

  return null;
}

function DndActiveMenuHost({
  activeMenu,
  onOpenChange,
}: {
  activeMenu: DndActiveMenu;
  onOpenChange: (open: boolean) => void;
}) {
  const handleRef = React.useRef<HTMLButtonElement | null>(null);

  React.useLayoutEffect(() => {
    handleRef.current = activeMenu.buttonEl;
    activeMenu.buttonEl.setAttribute('aria-expanded', 'true');
    activeMenu.draggableEl?.setAttribute('data-actions-open', '');

    return () => {
      activeMenu.buttonEl.setAttribute('aria-expanded', 'false');
      activeMenu.draggableEl?.removeAttribute('data-actions-open');
    };
  }, [activeMenu]);

  return (
    <HandleActionsMenuContent
      editor={activeMenu.editor}
      element={activeMenu.element}
      handleRef={handleRef}
      menu={activeMenu.menu}
      menuExtension={activeMenu.menuExtension}
      open
      onOpenChange={onOpenChange}
    />
  );
}

type DndOverlayStateValue = Readonly<{
  activeMenu: DndActiveMenu | null;
  hoveredPositionTarget: Readonly<{
    draggableEl: HTMLElement;
    element: Element;
  }> | null;
  onMenuOpenChange: (open: boolean) => void;
}>;

const DndOverlayStateContext = React.createContext<DndOverlayStateValue | null>(
  null
);

function DndOverlayProvider({
  children,
  editableRef,
}: {
  children: React.ReactNode;
  editableRef: React.RefObject<HTMLDivElement | null>;
}) {
  const hasTableCellSelection = useDndTableCellSelection();
  const [activeMenu, setActiveMenu] = React.useState<DndActiveMenu | null>(
    null
  );
  const [hoveredPositionTarget, setHoveredPositionTarget] =
    React.useState<Readonly<{
      draggableEl: HTMLElement;
      element: Element;
    }> | null>(null);
  const hoveredElRef = React.useRef<HTMLElement | null>(null);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const actionsOpenElRef = React.useRef<HTMLElement | null>(null);

  const nodeSelectedKeys = useEditorSelector(
    (innerEditor) => {
      const selection = innerEditor.read.selection();

      if (!selection || !SelectionApi.isNode(selection)) {
        return EMPTY_NODE_KEYS;
      }

      const keys: NodeKey[] = [];

      for (const path of selection.paths) {
        const key = innerEditor.key(path);

        if (key) keys.push(key);
      }

      return keys.length > 0 ? keys : EMPTY_NODE_KEYS;
    },
    {
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every((key, index) => key === right[index]),
    }
  );

  React.useLayoutEffect(() => {
    const editable = editableRef.current;

    if (!editable || nodeSelectedKeys.length === 0) return undefined;

    const marked: HTMLElement[] = [];

    for (const key of nodeSelectedKeys) {
      const targetEl = editable.querySelector(
        `.editor-draggable[data-dnd-key="${key}"]`
      ) as HTMLElement | null;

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

  const cancelCloseTimer = React.useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    hoveredElRef.current?.removeAttribute('data-hover-grace');
  }, []);

  React.useEffect(() => cancelCloseTimer, [cancelCloseTimer]);

  const handleMenuOpenChange = React.useCallback((open: boolean) => {
    if (!open) {
      actionsOpenElRef.current = null;
      setActiveMenu(null);
    }
  }, []);

  const contextValue = React.useMemo<DndOverlayContextValue>(
    () => ({
      hasTableCellSelection,
      onBlockPointerEnter: (draggableEl, element) => {
        cancelCloseTimer();
        const previous = hoveredElRef.current;

        if (previous && previous !== draggableEl) {
          previous.removeAttribute('data-hovered');
          previous.removeAttribute('data-hover-grace');
          previous.removeAttribute('data-gutter-active');
        }

        hoveredElRef.current = draggableEl;
        draggableEl.setAttribute('data-hovered', '');
        setHoveredPositionTarget((current) =>
          current &&
          current.draggableEl === draggableEl &&
          current.element === element
            ? current
            : { draggableEl, element }
        );
      },
      onBlockPointerLeave: (draggableEl) => {
        if (
          hoveredElRef.current !== draggableEl ||
          actionsOpenElRef.current === draggableEl
        ) {
          return;
        }
        cancelCloseTimer();
        draggableEl.setAttribute('data-hover-grace', '');
        closeTimerRef.current = setTimeout(() => {
          closeTimerRef.current = null;
          if (
            hoveredElRef.current !== draggableEl ||
            actionsOpenElRef.current === draggableEl
          ) {
            return;
          }
          hoveredElRef.current = null;
          draggableEl.removeAttribute('data-hovered');
          draggableEl.removeAttribute('data-hover-grace');
          draggableEl.removeAttribute('data-gutter-active');
        }, HOVER_CLOSE_GRACE_MS);
      },
      onGutterButtonActive: (draggableEl, active) => {
        if (draggableEl) {
          draggableEl.toggleAttribute('data-gutter-active', active);
        }
      },
      onGutterPointerEnter: (draggableEl) => {
        if (draggableEl && hoveredElRef.current === draggableEl) {
          cancelCloseTimer();
        }
      },
      openMenu: (event, targetEditor, element, menuExtension) => {
        const dnd = targetEditor.plugin(BaseDndPlugin);

        dnd.api.selectBlocks(element);
        const actions = dnd.read.blockActions(element);
        const buttonEl = event.currentTarget;
        const draggableEl = buttonEl.closest(
          '.editor-draggable'
        ) as HTMLElement | null;

        actionsOpenElRef.current = draggableEl;
        cancelCloseTimer();
        setActiveMenu({
          buttonEl,
          draggableEl,
          editor: targetEditor,
          element,
          menu: {
            ...actions,
            rtl:
              buttonEl.ownerDocument.defaultView?.getComputedStyle(buttonEl)
                .direction === 'rtl',
          },
          menuExtension,
        });
      },
    }),
    [cancelCloseTimer, hasTableCellSelection]
  );

  const stateValue = React.useMemo<DndOverlayStateValue>(
    () => ({
      activeMenu,
      hoveredPositionTarget,
      onMenuOpenChange: handleMenuOpenChange,
    }),
    [activeMenu, handleMenuOpenChange, hoveredPositionTarget]
  );

  return (
    <DndOverlayContext value={contextValue}>
      <DndOverlayStateContext value={stateValue}>
        {children}
      </DndOverlayStateContext>
    </DndOverlayContext>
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
  const byId = editor.read.nodes.byId(hashId);

  if (byId) return byId.key;

  const byKey = editor.read.nodes.get(hashId as NodeKey)?.[0];

  return ElementApi.isElement(byKey) ? (editor.key(byKey) ?? null) : null;
};

function DndBlockHashTarget({
  editor,
  hashId,
}: {
  editor: Editor;
  hashId: string;
}) {
  const appliedRef = React.useRef<NodeKey | null>(null);
  const matchedKey = useEditorSelector(editor, (innerEditor) =>
    findBlockKeyForHash(innerEditor, hashId)
  );

  React.useEffect(() => {
    if (!matchedKey || appliedRef.current === matchedKey) return undefined;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let highlighted: HTMLElement | null = null;
    const frame = requestAnimationFrame(() => {
      const root = editor.api.dom.root();

      if (!root) return;

      const escapedKey = CSS.escape(matchedKey);
      const byAttr = root.querySelector<HTMLElement>(
        `.editor-draggable[data-dnd-key="${escapedKey}"]`
      );
      const byNode = byAttr
        ? null
        : root.querySelector<HTMLElement>(
            `[data-editor-node-key="${escapedKey}"]`
          );
      const targetEl =
        byAttr ??
        byNode?.closest<HTMLElement>('.editor-draggable') ??
        byNode ??
        null;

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
  }>(() => ({
    id:
      typeof window === 'undefined'
        ? null
        : decodeBlockHash(window.location.hash),
    seq: 0,
  }));

  React.useEffect(() => {
    const win = editor.api.dom.resolveWindow() ?? globalThis.window;

    if (!win) return undefined;

    const sync = () => {
      setHashState((current) => ({
        id: decodeBlockHash(win.location.hash),
        seq: current.seq + 1,
      }));
    };

    sync();
    win.addEventListener('hashchange', sync);

    return () => {
      win.removeEventListener('hashchange', sync);
    };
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

function DndAfterEditable(): React.ReactElement | null {
  const editor = useEditor();
  const overlayState = React.useContext(DndOverlayStateContext);

  return (
    <>
      <DndBlockHashNavigator editor={editor} />
      <DropIndicator />
      {overlayState?.hoveredPositionTarget && (
        <DndHoveredGutterPosition
          editor={editor}
          target={overlayState.hoveredPositionTarget}
        />
      )}
      {overlayState?.activeMenu && (
        <DndActiveMenuHost
          activeMenu={overlayState.activeMenu}
          onOpenChange={overlayState.onMenuOpenChange}
        />
      )}
    </>
  );
}

function Gutter({
  children,
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      {...props}
      className={cn(
        'editor-gutterLeft',
        'absolute end-full top-0 z-50 flex h-full w-[22px] cursor-text select-none opacity-0 hover:opacity-100 [:is(td,th)_&]:w-3 print:hidden',
        'focus-within:opacity-100',
        className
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
  const { active, activeEdgeDrop, indicator, win } = useDndDropIndicator();

  if (!active || !win) return null;
  if (activeEdgeDrop) {
    return createPortal(
      <ExternalEdgeDropOverlay edgeDrop={activeEdgeDrop} />,
      win.document.body
    );
  }
  if (!indicator) return null;

  const { axis, line } = indicator;

  return createPortal(
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 [left:0] z-50 rounded-full bg-editor-primary/50 print:hidden"
      data-drop-indicator={axis}
      style={
        axis === 'y'
          ? {
              height: 2,
              transform: `translate(${line.x}px, ${line.y - 1}px)`,
              width: line.width,
            }
          : {
              height: line.height,
              transform: `translate(${line.x - 1}px, ${line.y}px)`,
              width: 2,
            }
      }
    >
      <div
        className={cn(
          'absolute size-2 rounded-full border-2 border-editor-primary bg-background',
          axis === 'y'
            ? '-start-1 -translate-y-1/2 top-1/2'
            : '-top-1 -translate-x-1/2 left-1/2'
        )}
        data-drop-indicator-terminal
      />
    </div>,
    win.document.body
  );
}

function DndRoot({ children, editableRef }: WrapRootProps) {
  return (
    <DndTableSelectionProvider>
      <TooltipProvider>
        <DndOverlayProvider editableRef={editableRef}>
          {children}
        </DndOverlayProvider>
      </TooltipProvider>
    </DndTableSelectionProvider>
  );
}

/**
 * Block handles, the drop indicator, the keyboard block move and drops from
 * outside the editor (see `DndExternalDropProvider`).
 */
export const DndPlugin = BaseReactDndPlugin.extend({
  shortcuts: {
    copyBlockLink: {
      keys: [BLOCK_LINK_KEYS.apple, BLOCK_LINK_KEYS.other],
      handler: ({ editor }) => {
        const block = readMenuBlocks(editor)[0]?.[0];

        if (!ElementApi.isElement(block)) return false;

        void copyBlockLink(editor, block);

        return true;
      },
    },
  },
  slots: {
    afterEditable: DndAfterEditable,
    wrapNode: {
      component: Draggable,
      match: ({ editor, element, renderPath }) => {
        if (
          !editor
            .plugin(BaseDndPlugin)
            .read.isDraggable(element, { depth: renderPath.length })
        ) {
          return false;
        }

        // First block inside a callout shares the emoji row, so hovering it
        // should activate the callout's outer handle instead of overlapping
        // the emoji.
        if (renderPath.length > 1 && renderPath.at(-1) === 0) {
          const parent = editor.read.nodes.parent(element)?.[0];

          if (ElementApi.isElement(parent) && parent.type === 'callout') {
            return false;
          }
        }

        return true;
      },
    },
    wrapRoot: DndRoot,
  },
});

export const DndKit = [DndPlugin];

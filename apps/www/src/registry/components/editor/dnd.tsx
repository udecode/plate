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
  Trash2Icon,
} from 'lucide-react';
import {
  type Element,
  ElementApi,
  type NodeKey,
  NodeApi,
  PathApi,
  SelectionApi,
  TextApi,
} from 'platejs';
import type { DOMDropEdge } from 'platejs/dom';
import { BaseLockPlugin } from 'platejs/lock';
import {
  definePlugin,
  type Editor,
  type RenderNodeWrapperProps,
  type WrapRootProps,
  useDropIndicator,
  useEditor,
  useEditorSelector,
  useElementSelected,
  usePluginStore,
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

const MAX_DRAG_PREVIEWS = 3;

// Taller drags show a compact card, so the drop line stays visible.
const COMPACT_DRAG_HEIGHT = 140;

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

// Nested blocks, such as table cells, read as separate words.
const readSnippet = (element: Element): string =>
  element.children.some((child) => TextApi.isText(child))
    ? NodeApi.string(element)
    : element.children
        .map((child) => (ElementApi.isElement(child) ? readSnippet(child) : ''))
        .filter(Boolean)
        .join(' ');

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
  const drag = editor.api.dom.drag.start(event.nativeEvent, { node: element });

  if (!drag) {
    event.preventDefault();

    return;
  }

  const document = event.currentTarget.ownerDocument;
  const setImage = (image: HTMLElement, x: number, y: number) => {
    document.body.append(image);
    event.dataTransfer.setDragImage(image, x, y);
    // The browser snapshots the image during dragstart.
    requestAnimationFrame(() => image.remove());
  };
  const setCompactImage = () =>
    setImage(
      createCompactDragCard(document, {
        label:
          drag.previews.length > 1
            ? `${drag.previews.length} blocks`
            : formatBlockTypeLabel(element),
        snippet: readSnippet(element).replace(/\s+/g, ' ').trim(),
      }),
      16,
      16
    );

  if (
    editor.read.schema.isVoid(element) ||
    COMPACT_DRAG_TYPES.has(element.type)
  ) {
    setCompactImage();

    return;
  }

  const rect = editor.api.dom.resolveDOMNode(element)?.getBoundingClientRect();
  const image = document.createElement('div');

  image.style.cssText = `position:fixed;pointer-events:none;left:${rect?.left ?? 0}px;top:${rect?.top ?? 0}px;width:${rect?.width ?? 0}px;`;
  image.className = 'flow-root opacity-50';
  image.append(...drag.previews.slice(0, MAX_DRAG_PREVIEWS));

  if (drag.previews.length > MAX_DRAG_PREVIEWS) {
    const more = document.createElement('div');

    more.className =
      'mt-1 inline-flex rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground text-xs';
    more.textContent = `+${drag.previews.length - MAX_DRAG_PREVIEWS} more`;
    image.append(more);
  }

  document.body.append(image);

  if (image.getBoundingClientRect().height > COMPACT_DRAG_HEIGHT) {
    image.remove();
    setCompactImage();

    return;
  }

  setImage(image, drag.origin.x, drag.origin.y);
};

/** The side of the editor pane an external drag can drop on. */
export type ExternalDropEdge = 'left' | 'right';

/** The block edge an external drop lands on. */
export type ExternalDropTarget = DOMDropEdge;

/**
 * Accepts drags from outside the editor, such as a page dragged from an app
 * sidebar. `canDrop` claims the drag; the editor then shows its drop line and
 * calls `onDrop` with the block edge under the pointer. With `edgeDrop`, the
 * strip along a pane side shows a dock instead, and a drop there calls
 * `edgeDrop.onDrop`.
 */
export type ExternalDropHandler = {
  canDrop: (dataTransfer: DataTransfer) => boolean;
  /**
   * The block the drop inserts, used to find edges that admit it. Defaults to
   * the schema's default block.
   */
  createPreviewBlock?: (editor: Editor) => Element | null;
  edgeDrop?: {
    canDrop?: (dataTransfer: DataTransfer, side: ExternalDropEdge) => boolean;
    label?: string;
    onDrop: (params: {
      dataTransfer: DataTransfer;
      editor: Editor;
      event: DragEvent;
      side: ExternalDropEdge;
    }) => void;
    /** Defaults to `['right']`. */
    sides?: readonly ExternalDropEdge[];
  };
  onDrop: (params: {
    dataTransfer: DataTransfer;
    editor: Editor;
    event: DragEvent;
    target: ExternalDropTarget | null;
  }) => void;
};

type DropRect = { height: number; left: number; top: number; width: number };

type ActiveEdgeDrop = { label: string; rect: DropRect; side: ExternalDropEdge };

type DndState = {
  activeEdgeDrop: ActiveEdgeDrop | null;
  externalDrop: ExternalDropHandler | null;
  getBlockUrl: ((blockId: string) => string | null) | null;
};

const dndInitialState: DndState = {
  activeEdgeDrop: null,
  externalDrop: null,
  getBlockUrl: null,
};

type PointerDrag = Pick<
  React.DragEvent,
  'altKey' | 'clientX' | 'clientY' | 'ctrlKey' | 'dataTransfer' | 'target'
>;

// Narrow panes, such as phones, keep the whole width for block drops.
const EDGE_DROP_MIN_WIDTH = 520;

const SCROLL_CLIP = /auto|scroll|hidden|clip/;
const SCROLL_PANE = /auto|scroll/;

/**
 * The visible editor pane box, clipped by outer scroll containers and the
 * viewport. Anchors vertically to the editor's enclosing scroll pane when one
 * exists so an edge dock spans the full document surface, including above-body
 * headers.
 */
const readVisibleRect = (editor: Editor): DropRect | null => {
  const root = editor.api.dom.root();
  const win = root?.ownerDocument.defaultView;

  if (!root || !win) return null;

  const box = root.getBoundingClientRect();
  let left = Math.max(box.left, 0);
  let top = Math.max(box.top, 0);
  let right = Math.min(box.right, win.innerWidth);
  let bottom = Math.min(box.bottom, win.innerHeight);
  let paneAnchored = false;

  for (let node = root.parentElement; node; node = node.parentElement) {
    if (node === win.document.body || node === win.document.documentElement) {
      continue;
    }

    const style = win.getComputedStyle(node);

    if (!SCROLL_CLIP.test(`${style.overflowX} ${style.overflowY}`)) continue;

    const clip = node.getBoundingClientRect();

    if (!paneAnchored && SCROLL_PANE.test(style.overflowY) && clip.top < top) {
      paneAnchored = true;
      top = Math.max(clip.top, 0);
      bottom = Math.min(Math.max(bottom, clip.bottom), win.innerHeight);
    }

    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }

  if (right <= left || bottom <= top) return null;

  return { height: bottom - top, left, top, width: right - left };
};

const resolveEdgeDrop = (
  editor: Editor,
  handler: ExternalDropHandler,
  event: PointerDrag
): ActiveEdgeDrop | null => {
  const { edgeDrop } = handler;

  if (!edgeDrop || !event.dataTransfer) return null;

  const rect = readVisibleRect(editor);

  if (!rect || rect.width < EDGE_DROP_MIN_WIDTH) return null;

  const strip = Math.min(96, Math.max(56, rect.width * 0.12));
  const offset = event.clientX - rect.left;

  for (const side of edgeDrop.sides ?? ['right']) {
    const inside =
      side === 'left'
        ? offset >= 0 && offset <= strip
        : offset <= rect.width && offset >= rect.width - strip;

    if (
      inside &&
      (!edgeDrop.canDrop || edgeDrop.canDrop(event.dataTransfer, side))
    ) {
      return { label: edgeDrop.label ?? 'Open beside', rect, side };
    }
  }

  return null;
};

const sameEdgeDrop = (a: ActiveEdgeDrop | null, b: ActiveEdgeDrop | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.side === b.side &&
    a.label === b.label &&
    a.rect.left === b.rect.left &&
    a.rect.top === b.rect.top &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height);

const defaultPreviewBlock = (editor: Editor): Element => {
  const block = editor.read.schema.createDefaultChild({ at: [0] });

  return ElementApi.isElement(block)
    ? block
    : { children: [{ text: '' }], type: 'paragraph' };
};

// The canvas below the last block, such as an editor's bottom padding, drops
// after that block.
const resolveTailDrop = (
  editor: Editor,
  event: PointerDrag
): ExternalDropTarget | null => {
  const last = editor.read.nodes.children().at(-1);
  const key = ElementApi.isElement(last) ? editor.key(last) : null;
  const rect =
    last && editor.api.dom.resolveDOMNode(last)?.getBoundingClientRect();

  if (!last || !key || !rect || event.clientY <= rect.bottom) return null;

  const lock = editor.plugin(BaseLockPlugin);

  if (lock.installed && lock.read.isLocked(key)) return null;

  return { axis: 'y', edge: 'after', key };
};

const resolveBlockDrop = (
  editor: Editor,
  handler: ExternalDropHandler,
  event: PointerDrag
): ExternalDropTarget | null => {
  const target = editor.api.dom.drag.resolveTarget(event, {
    files: handler.createPreviewBlock?.(editor) ?? defaultPreviewBlock(editor),
  });

  if (target) return 'edge' in target ? target : null;

  return resolveTailDrop(editor, event);
};

/**
 * Use a compact pill, an icon and a label, as the drag image instead of the
 * browser's snapshot of the dragged row.
 */
export const setExternalDragGhost = (
  event: React.DragEvent | DragEvent,
  { icon, label }: { icon?: string | null; label: string }
) => {
  const document =
    event.target instanceof Node
      ? event.target.ownerDocument
      : globalThis.document;
  const { dataTransfer } = event;

  if (!document?.body || typeof dataTransfer?.setDragImage !== 'function') {
    return;
  }

  const ghost = document.createElement('div');

  ghost.className =
    'inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-border/80 bg-popover px-2.5 py-1.5 font-medium text-popover-foreground text-sm shadow-md';
  ghost.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;';
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');

  const glyph = icon?.trim();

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
  text.textContent = label;
  ghost.append(text);

  document.body.append(ghost);
  dataTransfer.setDragImage(ghost, 16, 16);
  // The browser snapshots the image during dragstart.
  requestAnimationFrame(() => ghost.remove());
};

/**
 * Routes external drags over this editor to `handler` while mounted. Pass
 * `null` to turn external drops off.
 */
export function DndExternalDropProvider({
  children,
  handler,
}: {
  children: React.ReactNode;
  handler: ExternalDropHandler | null;
}) {
  const editor = useEditor();

  React.useEffect(() => {
    const dnd = editor.plugin(DndPlugin);

    if (dnd.installed) dnd.store.set({ externalDrop: handler });
  }, [editor, handler]);

  React.useEffect(
    () => () => {
      const dnd = editor.plugin(DndPlugin);

      if (!dnd.installed) return;
      dnd.store.set({ activeEdgeDrop: null, externalDrop: null });
      editor.api.dom.drag.indicate(null);
    },
    [editor]
  );

  return children;
}

type HandleAction = {
  disabled?: boolean;
  icon: React.ReactNode;
  /** A bound hotkey, printed for the current platform. */
  keys?: ShortcutKeys;
  label: string;
  run: () => void;
  shortcut?: string;
};

/** The block link hotkey, as each platform prints it. */
export const BLOCK_LINK_KEYS = {
  apple: 'meta+ctrl+l',
  other: 'ctrl+alt+l',
} as const;

export const DUPLICATE_BLOCK_KEYS = 'mod+d';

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

  // The copy link shortcut runs outside React, so it reads the plugin store.
  React.useEffect(() => {
    const dnd = editor.plugin(DndPlugin);

    if (!dnd.installed) return undefined;
    dnd.store.set({ getBlockUrl: getBlockUrl ?? null });

    return () => {
      dnd.store.set({ getBlockUrl: null });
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

/** Copies a URL that opens the page at `element`, and toasts the result. */
export const copyBlockLink = async (editor: Editor, element: Element) => {
  const win = editor.api.dom.resolveWindow() ?? globalThis.window;
  const blockId = element.id || editor.key(element);
  const dnd = editor.plugin(DndPlugin);
  const getBlockUrl = dnd.installed ? dnd.store.get('getBlockUrl') : null;
  let url: string | null = null;

  if (blockId && getBlockUrl) url = getBlockUrl(blockId);
  else if (blockId && win) {
    const { origin, pathname, search } = win.location;

    url = `${origin}${pathname}${search}#${encodeURIComponent(blockId)}`;
  }

  const copied =
    url !== null &&
    (await win?.navigator.clipboard?.writeText(url).then(
      () => true,
      () => false
    ));

  if (copied) toast.success('Block link copied');
  else toast.error('Could not copy block link');

  return copied;
};

// The blocks a block menu acts on: the selected nodes, or the blocks a text
// selection touches.
const readMenuBlocks = (editor: Editor) => {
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
    let characters = 0;
    let words = 0;

    for (const [node] of readMenuBlocks(editor)) {
      const text = NodeApi.string(node);

      characters += text.length;
      words += text.match(/\S+/g)?.length ?? 0;
    }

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
  /** After Delete, such as Comment and Ask AI. */
  actions?: React.ReactNode;
  /** After the moves, such as Align and Indent. */
  end?: React.ReactNode;
  /** Before Duplicate, such as Turn into and Color. */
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
          className="h-7 w-full rounded-md border border-border/80 bg-muted/40 px-2 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 [@media(pointer:coarse)]:text-base"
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
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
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
  return useBlockMenuQuery() ? null : <DropdownMenuSeparator />;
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
        className="flex max-h-[min(78dvh,640px)] w-[256px] max-w-[calc(100vw-16px)] animate-none! flex-col overflow-hidden rounded-xl border border-border/80 p-1 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] transition-none! data-[state=closed]:animate-none! data-[state=open]:animate-none! dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)] data-open:animate-none! data-closed:animate-none! [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:py-0 [&_svg:not([class*=size-])]:size-4"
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

const HANDLE_HEIGHT = 24;

// The middle of the first editable character, so the handle sits on the first
// line whatever margin, padding or line height the block has.
const firstLineMiddle = (block: HTMLElement): number | null => {
  const document = block.ownerDocument;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = document.createRange();

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue || node.parentElement?.isContentEditable === false) {
      continue;
    }

    range.setStart(node, 0);
    range.setEnd(node, 1);

    const rect = range.getClientRects()[0];

    if (rect && rect.height > 0) return rect.top + rect.height / 2;
  }

  return null;
};

/**
 * The handle's top inside its `.editor-draggable`, in that element's own CSS
 * pixels: on the first line of text, on a table's top border, or at the
 * content top of a void block such as media.
 */
const readGutterTop = (
  editor: Editor,
  element: Element,
  draggable: HTMLElement
): number | null => {
  const block = editor.api.dom.resolveDOMNode(element);

  if (!block) return null;

  const box = draggable.getBoundingClientRect();
  // A scaled page, such as a paged editor's zoom, reports screen pixels.
  const scale =
    draggable.offsetHeight > 0 ? box.height / draggable.offsetHeight : 1;
  const local = (y: number) => (y - box.top) / (scale || 1);
  const tablePlugin = editor.plugin(BaseTablePlugin);
  const table =
    tablePlugin.installed && element.type === tablePlugin.schema.type
      ? block.querySelector('table')
      : null;

  if (table) return local(table.getBoundingClientRect().top);
  if (!editor.read.schema.isVoid(element)) {
    const middle = firstLineMiddle(block);

    if (middle !== null) return local(middle) - HANDLE_HEIGHT / 2;
  }

  const style = block.ownerDocument.defaultView?.getComputedStyle(block);

  return (
    local(block.getBoundingClientRect().top) +
    (Number.parseFloat(style?.borderTopWidth ?? '') || 0) +
    (Number.parseFloat(style?.paddingTop ?? '') || 0)
  );
};

const writeGutterTop = (draggable: HTMLElement, top: number | null) => {
  if (top !== null) {
    draggable.style.setProperty('--editor-gutter-top', `${Math.round(top)}px`);
  }
};

// Handles mounting in one commit measure together: every read runs before any
// write, so a long document lays out once instead of once per block.
const pendingGutters = new Map<HTMLElement, () => number | null>();

const queueGutterTop = (draggable: HTMLElement, read: () => number | null) => {
  if (pendingGutters.size === 0) {
    queueMicrotask(() => {
      const entries = [...pendingGutters];

      pendingGutters.clear();

      const tops = entries.map(([node, readTop]) => [node, readTop()] as const);

      for (const [node, top] of tops) writeGutterTop(node, top);
    });
  }

  pendingGutters.set(draggable, read);
};

// One pointer hovers one block, so a single pending close is enough. Leaving a
// block keeps its handle for a short grace so the pointer can cross the gap to
// the gutter; hovering any other block ends that grace at once.
const HOVER_CLOSE_GRACE_MS = 175;

let pendingHoverClose: {
  close: () => void;
  draggable: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

const cancelHoverClose = (draggable: HTMLElement) => {
  if (pendingHoverClose?.draggable !== draggable) return;
  clearTimeout(pendingHoverClose.timer);
  pendingHoverClose = null;
  draggable.removeAttribute('data-hover-grace');
};

const claimHover = (draggable: HTMLElement) => {
  const pending = pendingHoverClose;

  if (!pending) return;
  cancelHoverClose(pending.draggable);
  if (pending.draggable !== draggable) pending.close();
};

const scheduleHoverClose = (draggable: HTMLElement, close: () => void) => {
  claimHover(draggable);
  draggable.setAttribute('data-hover-grace', '');

  const timer = setTimeout(() => {
    cancelHoverClose(draggable);
    close();
  }, HOVER_CLOSE_GRACE_MS);

  pendingHoverClose = { close, draggable, timer };
};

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
  const key = editor.key(element);
  let inserted = false;
  let slash = false;

  if (!key || editor.read.view.isReadOnly()) return;

  editor.update((tx) => {
    const path = tx.nodes.get(key)?.[1];
    const block =
      path && tx.schema.createDefaultChild({ at: PathApi.next(path) });

    if (!ElementApi.isElement(block)) return;

    inserted = !!tx.blocks.insert(block, { after: key, select: true });
    slash = tx.plugins.has('slashCommand');
  });

  if (!inserted) return;

  editor.api.dom.focus();

  if (slash) requestAnimationFrame(() => typeSlash(editor));
};

type HandleMenu = {
  beside: HandleAction[];
  canDuplicate: boolean;
  canMoveDown: boolean;
  canMoveUp: boolean;
  canRemove: boolean;
  lockState: 'inherited' | 'none' | 'own';
  locked: boolean;
  rtl: boolean;
};

const hiddenWhenClosed = 'data-closed:hidden data-[state=closed]:hidden';

function Draggable(props: RenderNodeWrapperProps) {
  const { children, editor, element, renderPath } = props;
  const draggableRef = React.useRef<HTMLDivElement>(null);
  const handleRef = React.useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = React.useState<HandleMenu | null>(null);
  const [actionsOpen, setActionsOpen] = React.useState(false);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const menuExtension = React.useContext(BlockHandleMenuContext);
  const ownLocked = element.locked === true;
  const topLevel = renderPath.length === 1;
  const selected = useElementSelected();
  // A drag node-selects the handle's blocks, so their gutter stays laid out.
  // Mode 'node' matches those blocks only, so with hover the blocks nested
  // inside them keep their gutters hidden.
  const nodeSelected = useElementSelected({ mode: 'node' });
  const hasTableCellSelection = React.useContext(TableCellSelectionContext);
  const table = editor.plugin(BaseTablePlugin);
  const isTable = table.installed && element.type === table.schema.type;
  const nodes = () => editor.read.transfer.nodes({ node: element });
  const blockSelection = () => {
    const [first, ...rest] = nodes().flatMap((key) => {
      const path = editor.read.nodes.path(key);

      return path ? [path] : [];
    });

    return first
      ? SelectionApi.nodes([first, ...rest], { mode: 'block' })
      : null;
  };
  const move = (to: 'next' | 'previous', announce: string) => {
    editor.api.transfer.move({ announce, nodes: nodes(), to });
  };
  // The siblings around the whole payload, such as a list item with its
  // nested items, not around the handle's own block.
  const besideOf = (keys: readonly NodeKey[]) => {
    const paths = keys.map((key) => editor.read.nodes.path(key));
    const first = paths[0];
    const last = paths.at(-1);

    if (
      !first ||
      !last ||
      !PathApi.equals(PathApi.parent(first), PathApi.parent(last))
    ) {
      return [];
    }

    return [
      {
        label: 'Move beside previous',
        sibling: PathApi.hasPrevious(first) ? PathApi.previous(first) : null,
        side: 'end' as const,
      },
      {
        label: 'Move beside next',
        sibling: PathApi.next(last),
        side: 'start' as const,
      },
    ].flatMap(({ label, sibling, side }) => {
      const key = sibling && editor.key(sibling);

      if (!key) return [];

      const to = { key, side };

      return editor.read.transfer.check({ nodes: keys, to }).admitted
        ? [
            {
              icon: <Columns2Icon />,
              label,
              run: () => {
                editor.api.transfer.move({
                  announce: 'Moved beside',
                  nodes: keys,
                  to,
                });
              },
            },
          ]
        : [];
    });
  };
  const selectBlocks = () => {
    const keys = nodes();
    const selectedEntries = editor.read.selection.nodes();
    const sameBlockSelection =
      editor.read.selection.nodeMode() === 'block' &&
      selectedEntries.length === keys.length &&
      keys.every((key) =>
        selectedEntries.some(([node]) => editor.key(node) === key)
      );

    if (!sameBlockSelection) {
      editor.update.selection.setNodes(keys);
    }
    return keys;
  };
  const openActions = (event: React.MouseEvent<HTMLElement>) => {
    const keys = selectBlocks();
    const lock = editor.plugin(BaseLockPlugin);
    const locked = lock.installed && lock.read.containsLocked(keys);
    const admits = (to: 'next' | 'previous') =>
      !locked && editor.read.transfer.check({ nodes: keys, to }).admitted;
    const at = blockSelection();

    setMenu({
      beside: locked ? [] : besideOf(keys),
      canDuplicate:
        Boolean(at) &&
        editor.can((tx) => {
          if (at) tx.blocks.duplicate({ at });
        }),
      canMoveDown: admits('next'),
      canMoveUp: admits('previous'),
      canRemove:
        !locked &&
        Boolean(at) &&
        editor.can((tx) => {
          if (at) tx.nodes.remove({ at });
        }),
      lockState:
        !lock.installed || keys.length === 0
          ? 'none'
          : keys.every((key) => lock.read.isLocked(key))
            ? keys.some((key) => lock.read.isOwnLocked(key))
              ? 'own'
              : 'inherited'
            : 'none',
      locked,
      rtl:
        event.currentTarget.ownerDocument.defaultView?.getComputedStyle(
          event.currentTarget
        ).direction === 'rtl',
    });
    setActionsOpen(true);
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
  const lockAction: HandleAction[] =
    menu && editor.plugin(BaseLockPlugin).installed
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
  const setHovered = (draggable: HTMLElement, hovered: boolean) => {
    if (hovered) claimHover(draggable);
    else cancelHoverClose(draggable);
    if (hovered && !draggable.hasAttribute('data-hovered')) {
      writeGutterTop(draggable, readGutterTop(editor, element, draggable));
    }

    draggable.toggleAttribute('data-hovered', hovered);

    if (!hovered) setTooltipOpen(false);
  };

  const showGutter = topLevel || ownLocked || nodeSelected || selected;

  React.useEffect(() => {
    const draggable = draggableRef.current;

    return () => {
      if (draggable) cancelHoverClose(draggable);
    };
  }, []);

  // Measured before paint and again on hover, never from React state, so the
  // handle shows where it rests. Nested unlocked blocks stay display: none
  // until hovered, so skip their mount read to keep large tables cheap.
  React.useLayoutEffect(() => {
    const draggable = draggableRef.current;

    if (!draggable || !showGutter) {
      return undefined;
    }

    queueGutterTop(draggable, () => readGutterTop(editor, element, draggable));

    return () => {
      pendingGutters.delete(draggable);
    };
  }, [editor, element, showGutter]);

  return (
    // Only the innermost hovered block shows its handle. The hovered flag is a
    // DOM attribute, not React state, so toggling it re-renders nothing, and a
    // nested gutter is display: none until hovered, so a large table lays out
    // no gutter per cell block.
    <div
      ref={draggableRef}
      className={cn(
        'editor-draggable relative data-hovered:[&>.editor-gutterLeft]:opacity-100 [&>.editor-blockWrapper>[data-editor-dragging]]:opacity-50',
        // Pointing at a handle, focusing it or opening its menu outlines the
        // block it acts on, through CSS alone so hover re-renders nothing.
        '[&:is([data-actions-open],:has(>.editor-gutterLeft_button:is(:hover,:focus-visible)))>.editor-blockWrapper]:rounded-md [&:is([data-actions-open],:has(>.editor-gutterLeft_button:is(:hover,:focus-visible)))>.editor-blockWrapper]:bg-editor-primary/3 [&:is([data-actions-open],:has(>.editor-gutterLeft_button:is(:hover,:focus-visible)))>.editor-blockWrapper]:outline-1 [&:is([data-actions-open],:has(>.editor-gutterLeft_button:is(:hover,:focus-visible)))>.editor-blockWrapper]:outline-offset-2 [&:is([data-actions-open],:has(>.editor-gutterLeft_button:is(:hover,:focus-visible)))>.editor-blockWrapper]:outline-editor-primary/40',
        // A table keeps its handle while the pointer is anywhere inside it, so
        // the handles of its cell blocks do not make it flicker. Its row
        // control column stacks above this gutter, and isolate keeps that
        // stacking below menus and toolbars outside the table.
        isTable &&
          'isolate [&:is(:hover,[data-hover-grace])>.editor-gutterLeft]:opacity-100',
        renderPath.length > 1 &&
          isTable &&
          '[&:not(:hover,[data-hover-grace])>.editor-gutterLeft]:hidden',
        renderPath.length > 1 &&
          !isTable &&
          'not-data-hovered:[&>.editor-gutterLeft]:hidden'
      )}
      data-actions-open={actionsOpen ? '' : undefined}
      data-locked={ownLocked ? 'true' : undefined}
      onPointerLeave={(event) => {
        const draggable = event.currentTarget;

        scheduleHoverClose(draggable, () => setHovered(draggable, false));
      }}
      onPointerOver={(event) =>
        setHovered(
          event.currentTarget,
          (event.target as globalThis.Element).closest('.editor-draggable') ===
            event.currentTarget
        )
      }
    >
      {!hasTableCellSelection && (
        <Gutter
          className={cn(
            // Sit clear of a table's -ms-4 (16px) row-control column.
            isTable && 'end-[calc(100%+1rem)]',
            actionsOpen && 'opacity-100',
            // Without hover, a tap's pointerleave clears data-hovered, so
            // every block the selection touches keeps its gutter.
            selected &&
              '[@media(hover:none)]:flex! [@media(hover:none)]:opacity-100',
            (nodeSelected || actionsOpen) && 'flex!',
            ownLocked && 'flex! opacity-100'
          )}
        >
          {topLevel && (
            <button
              aria-label="Add block below"
              className={cn(
                // Hidden on phones and touch, where the gutter has no room.
                'pointer-events-auto absolute end-full top-(--editor-gutter-top) hidden h-6 w-4.5 cursor-pointer items-center justify-center rounded-sm p-0 text-muted-foreground/55 transition-colors hover:bg-accent hover:text-foreground sm:flex [@media(hover:none)]:hidden',
                ownLocked &&
                  'opacity-0 focus-visible:opacity-100 in-data-hovered:opacity-100'
              )}
              data-editor-prevent-deselect
              data-editor-selectable
              type="button"
              onClick={() => addBlockBelow(editor, element)}
            >
              <PlusIcon className="size-4" />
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
                onClick={openActions}
                onContextMenu={selectBlocks}
                onDragStart={(event) => startBlockDrag(editor, event, element)}
              >
                {ownLocked ? <LockIcon /> : <GripVertical />}
              </button>
            </TooltipTrigger>
            <TooltipContent className={hiddenWhenClosed}>
              {ownLocked
                ? 'Locked block, Option/Alt-drag to copy, click for actions'
                : 'Drag to move, click for actions'}
            </TooltipContent>
          </Tooltip>
          {menu && (
            <HandleActionsMenu
              className="start-0 top-(--editor-gutter-top) h-6 w-4.5"
              footer={<BlockMenuFooter />}
              open={actionsOpen}
              rtl={menu.rtl}
              triggerRef={handleRef}
              onOpenChange={setActionsOpen}
            >
              <BlockMenuHeader />
              {menuExtension?.start}
              <HandleActionItems
                actions={[
                  {
                    icon: <Link2Icon />,
                    keys: BLOCK_LINK_KEYS,
                    label: 'Copy link to block',
                    run: () => {
                      void copyBlockLink(editor, element);
                    },
                  },
                  {
                    disabled: !menu.canDuplicate,
                    icon: <CopyIcon />,
                    keys: DUPLICATE_BLOCK_KEYS,
                    label: 'Duplicate',
                    run: () => {
                      const at = blockSelection();

                      if (at) {
                        editor.update((tx) => {
                          tx.blocks.duplicate({ at });
                        });
                      }
                    },
                  },
                  {
                    disabled: !menu.canRemove,
                    icon: <Trash2Icon />,
                    label: 'Delete',
                    run: () => {
                      const at = blockSelection();

                      if (at) editor.update.nodes.remove({ at });
                    },
                    shortcut: 'Del',
                  },
                ]}
              />
              {menuExtension?.actions}
              <BlockMenuSeparator />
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
                  ...menu.beside,
                ]}
              />
              {menuExtension?.end}
              <BlockMenuSeparator />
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
          )}
        </Gutter>
      )}

      <div className="editor-blockWrapper flow-root">{children}</div>
    </div>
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

const clearExternalDrop = (editor: Editor) => {
  editor.api.dom.drag.indicate(null);
  editor.plugin(DndPlugin).store.set({ activeEdgeDrop: null });
};

function ExternalEdgeDropOverlay({
  edgeDrop: { label, rect, side },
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
        <Columns2Icon className="size-3.5 text-editor-primary" />
        {label}
      </span>
    </div>
  );
}

function DropIndicator(): React.ReactElement | null {
  const editor = useEditor();
  const indicator = useDropIndicator();
  const activeEdgeDrop = usePluginStore(DndPlugin, 'activeEdgeDrop');
  const active = indicator !== null || activeEdgeDrop !== null;

  // A drag that ends anywhere, or leaves the window, leaves no drop state.
  React.useEffect(() => {
    const win = active ? editor.api.dom.resolveWindow() : null;

    if (!win) return undefined;

    const clear = () => clearExternalDrop(editor);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
    };

    win.addEventListener('dragend', clear, true);
    win.addEventListener('drop', clear, true);
    win.addEventListener('blur', clear);
    win.addEventListener('keydown', onKeyDown, true);

    return () => {
      win.removeEventListener('dragend', clear, true);
      win.removeEventListener('drop', clear, true);
      win.removeEventListener('blur', clear);
      win.removeEventListener('keydown', onKeyDown, true);
    };
  }, [active, editor]);

  if (!active) return null;

  // Resolved only while a drop shows: the editor has no window before its
  // editable mounts.
  const win = editor.api.dom.resolveWindow();

  if (!win) return null;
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

const TableCellSelectionContext = React.createContext(false);

/** One table-selection subscription for every handle in the editor. */
function DndRoot({ children }: WrapRootProps) {
  // A selected table node also reports its cells; only a selection of the
  // cells themselves, as text or as nodes, hides the handles, so a drag's own
  // selection never removes its source.
  const hasTableCellSelection = useEditorSelector((editor) => {
    const table = editor.plugin(BaseTablePlugin);
    const cells = table.installed ? (table.read.selection()?.cells ?? []) : [];

    if (cells.length < 2) return false;

    const cellKeys = new Set(cells.map(([cell]) => editor.key(cell)));

    return editor.read.selection
      .nodes()
      .every(([node]) => cellKeys.has(editor.key(node)));
  });

  return (
    <TableCellSelectionContext value={hasTableCellSelection}>
      <TooltipProvider>{children}</TooltipProvider>
    </TableCellSelectionContext>
  );
}

/**
 * Block handles, the drop indicator, the keyboard block move and drops from
 * outside the editor (see `DndExternalDropProvider`).
 */
export const DndPlugin = definePlugin('dnd', {
  initialState: dndInitialState,
  on: {
    dragLeave: ({ editor, event, store }) => {
      const root = editor.api.dom.root();
      const { relatedTarget } = event;

      if (
        !relatedTarget ||
        !(relatedTarget instanceof Node) ||
        !root?.contains(relatedTarget)
      ) {
        store.set({ activeEdgeDrop: null });
        editor.api.dom.drag.indicate(null);
      }

      return undefined;
    },
    dragOver: ({ editor, event, store }) => {
      const handler = store.get('externalDrop');

      if (
        event.defaultPrevented ||
        !event.dataTransfer ||
        !handler?.canDrop(event.dataTransfer)
      ) {
        return undefined;
      }

      const edgeDrop = resolveEdgeDrop(editor, handler, event);

      if (edgeDrop) {
        editor.api.dom.drag.indicate(null);
        if (!sameEdgeDrop(store.get('activeEdgeDrop'), edgeDrop)) {
          store.set({ activeEdgeDrop: edgeDrop });
        }
        // native-override: HTML5 dragover requires preventDefault to accept an external drop and set its dropEffect
        event.preventDefault();
        event.dataTransfer.dropEffect = 'link';

        return true;
      }
      if (store.get('activeEdgeDrop')) store.set({ activeEdgeDrop: null });
      if (editor.read.view.isReadOnly()) {
        editor.api.dom.drag.indicate(null);
        // native-override: a read-only editor refuses the external drop instead of letting the browser insert text
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';

        return true;
      }

      const target = resolveBlockDrop(editor, handler, event);

      editor.api.dom.drag.indicate(target);
      editor.api.dom.drag.autoScroll({ x: event.clientX, y: event.clientY });
      // native-override: HTML5 dragover requires preventDefault to accept an external drop and set its dropEffect
      event.preventDefault();
      event.dataTransfer.dropEffect = target ? 'copy' : 'none';

      return true;
    },
    drop: ({ editor, event, store }) => {
      const handler = store.get('externalDrop');
      const { dataTransfer } = event;

      if (
        event.defaultPrevented ||
        !dataTransfer ||
        !handler?.canDrop(dataTransfer)
      ) {
        return undefined;
      }

      editor.api.dom.drag.indicate(null);
      store.set({ activeEdgeDrop: null });
      // native-override: an external drop must not navigate or insert the dragged text
      event.preventDefault();
      event.stopPropagation();

      const edgeDrop = resolveEdgeDrop(editor, handler, event);

      if (edgeDrop && handler.edgeDrop) {
        handler.edgeDrop.onDrop({
          dataTransfer,
          editor,
          event: event.nativeEvent,
          side: edgeDrop.side,
        });

        return true;
      }
      if (editor.read.view.isReadOnly()) return true;

      handler.onDrop({
        dataTransfer,
        editor,
        event: event.nativeEvent,
        target: resolveBlockDrop(editor, handler, event),
      });

      return true;
    },
  },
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
    // Only a block selection, so mod+d over text keeps the browser's own use.
    duplicateBlock: {
      keys: DUPLICATE_BLOCK_KEYS,
      handler: ({ editor }) => {
        if (editor.read.selection.nodeMode() !== 'block') return false;

        editor.update((tx) => {
          tx.blocks.duplicate();
        });

        return true;
      },
    },
    moveBlockDown: {
      keys: 'mod+shift+arrowdown',
      handler: ({ editor }) =>
        editor.api.transfer.move({ announce: 'Moved down', to: 'next' })
          .status !== 'refused',
    },
    moveBlockUp: {
      keys: 'mod+shift+arrowup',
      handler: ({ editor }) =>
        editor.api.transfer.move({ announce: 'Moved up', to: 'previous' })
          .status !== 'refused',
    },
  },
  slots: {
    afterEditable: DropIndicator,
    wrapNode: {
      component: Draggable,
      // A board refuses every move of a block inside its notes, shapes and
      // arrows, which are objects, so a block whose parent is an object gets
      // no handle.
      match: ({ editor, element, renderPath }) => {
        if (
          editor.read.view.isReadOnly() ||
          !editor.read.schema.isBlockContent(element) ||
          !editor.read.nodes.isSelectable(element)
        ) {
          return false;
        }
        if (renderPath.length === 1) return true;

        const parent = editor.read.nodes.parent(element)?.[0];

        return !parent || !editor.read.schema.isObject(parent);
      },
    },
    wrapRoot: DndRoot,
  },
});

export const DndKit = [DndPlugin];

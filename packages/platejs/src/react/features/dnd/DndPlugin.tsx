import * as React from 'react';

import { type Element, ElementApi } from '../../../core';
import type { DOMDropEdge } from '../../../dom';
import {
  BaseDndPlugin,
  BLOCK_LINK_KEYS,
  type CopyBlockLinkResult,
  readBlockSnippet,
} from '../../../features/dnd';
import { BaseTablePlugin } from '../../../features/table';
import {
  type DefinitionOf,
  type Editor,
  toReactPlugin,
  useDropIndicator,
  useEditor,
  useEditorSelector,
  useViewStore,
} from '../../core';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';

/** The side of the editor pane an external drag can drop on. */
export type ExternalDropEdge = 'left' | 'right';

/** Viewport-relative bounding box for an external edge drop dock. */
export type DndDropRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/** Active edge-dock overlay state for the hovered mounted editor view. */
export type ActiveEdgeDrop = Readonly<{
  label?: string;
  rect: DndDropRect;
  side: ExternalDropEdge;
}>;

/**
 * Accepts drags from outside the editor, such as a page dragged from an app
 * sidebar. `canDrop` claims the drag; the editor then shows its drop line and
 * calls `onDrop` with the admitted block edge under the pointer. With
 * `edgeDrop`, the strip along a pane side shows a dock instead, and a drop
 * there calls `edgeDrop.onDrop`.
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
    target: DOMDropEdge;
  }) => void;
};

/** Per-view DnD interaction state owned by `DndPlugin`. */
export type DndViewState = {
  activeEdgeDrop: ActiveEdgeDrop | null;
  externalDrop: ExternalDropHandler | null;
  getBlockUrl: ((blockId: string) => string | null) | null;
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
export const readVisibleEditorRect = (editor: Editor): DndDropRect | null => {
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

const resolveExternalEdgeDrop = (
  editor: Editor,
  handler: ExternalDropHandler,
  event: PointerDrag
): ActiveEdgeDrop | null => {
  const { edgeDrop } = handler;

  if (!edgeDrop || !event.dataTransfer) return null;

  const rect = readVisibleEditorRect(editor);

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
      return { label: edgeDrop.label, rect, side };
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

const resolveExternalBlockDrop = (
  editor: Editor,
  handler: ExternalDropHandler,
  event: PointerDrag
): DOMDropEdge | null => {
  const target = editor.api.dom.drag.resolveTarget(event, {
    insert: handler.createPreviewBlock?.(editor) ?? defaultPreviewBlock(editor),
  });

  return target && 'edge' in target ? target : null;
};

/** Clear active external drop indicators on the given editor view. */
export const clearExternalDrop = (editor: Editor) => {
  editor.api.dom.drag.indicate(null);

  const dnd = editor.plugin(DndPlugin);

  if (dnd.installed && dnd.viewStore.get('activeEdgeDrop') !== null) {
    dnd.viewStore.set({ activeEdgeDrop: null });
  }
};

/**
 * Copies a URL that opens the page at `element`. Works even when `DndPlugin` is
 * not installed (calling `fallbackUrl` when no view-level `getBlockUrl` is set).
 */
export const copyBlockLink = async (
  editor: Editor,
  element: Element,
  options?: Readonly<{
    fallbackUrl?: (blockId: string, win: Window) => string | null;
    onResult?: (result: CopyBlockLinkResult) => void;
  }>
): Promise<boolean> => {
  const win = editor.api.dom.resolveWindow() ?? globalThis.window;
  const dnd = editor.plugin(DndPlugin);
  const getBlockUrl = dnd.installed ? dnd.viewStore.get('getBlockUrl') : null;
  const persistedId =
    typeof element.id === 'string' && element.id ? element.id : null;
  const blockId = persistedId ?? editor.key(element);
  let url: string | null = null;

  if (blockId && getBlockUrl) {
    url = getBlockUrl(blockId);
  } else if (blockId && win && options?.fallbackUrl) {
    url = options.fallbackUrl(blockId, win);
  }

  const copied =
    url !== null &&
    Boolean(
      await win?.navigator.clipboard?.writeText(url).then(
        () => true,
        () => false
      )
    );
  const result: CopyBlockLinkResult = { copied, url };

  options?.onResult?.(result);
  if (dnd.installed) dnd.store.get('onCopyBlockLink')?.(result);

  return copied;
};

/**
 * React block drag-and-drop engine: external/sidebar-to-editor drop routing,
 * side-peek edge drop resolution, per-view drop state, and block-link shortcut.
 */
export const DndPlugin = toReactPlugin(BaseDndPlugin, {
  initialViewState: (): DndViewState => ({
    activeEdgeDrop: null,
    externalDrop: null,
    getBlockUrl: null,
  }),
}).extend({
  on: {
    dragLeave: ({ editor, event }) => {
      const root = editor.api.dom.root();
      const { relatedTarget } = event;

      if (
        !relatedTarget ||
        !(relatedTarget instanceof Node) ||
        !root?.contains(relatedTarget)
      ) {
        clearExternalDrop(editor);
      }

      return undefined;
    },
    dragOver: ({ editor, event }) => {
      const { viewStore } = editor.plugin(DndPlugin);
      const handler = viewStore.get('externalDrop');

      if (
        event.defaultPrevented ||
        !event.dataTransfer ||
        !handler?.canDrop(event.dataTransfer)
      ) {
        return undefined;
      }

      if (editor.read.view.isReadOnly()) {
        clearExternalDrop(editor);
        // native-override: a read-only editor refuses the external drop instead of letting the browser insert text
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';

        return true;
      }

      const edgeDrop = resolveExternalEdgeDrop(editor, handler, event);

      if (edgeDrop) {
        editor.api.dom.drag.indicate(null);
        if (!sameEdgeDrop(viewStore.get('activeEdgeDrop'), edgeDrop)) {
          viewStore.set({ activeEdgeDrop: edgeDrop });
        }
        // native-override: HTML5 dragover requires preventDefault to accept an external drop and set its dropEffect
        event.preventDefault();
        event.dataTransfer.dropEffect = 'link';

        return true;
      }
      if (viewStore.get('activeEdgeDrop')) {
        viewStore.set({ activeEdgeDrop: null });
      }

      const target = resolveExternalBlockDrop(editor, handler, event);

      editor.api.dom.drag.indicate(target);
      editor.api.dom.drag.autoScroll({ x: event.clientX, y: event.clientY });
      // native-override: HTML5 dragover requires preventDefault to accept an external drop and set its dropEffect
      event.preventDefault();
      event.dataTransfer.dropEffect = target ? 'copy' : 'none';

      return true;
    },
    drop: ({ editor, event }) => {
      const { viewStore } = editor.plugin(DndPlugin);
      const handler = viewStore.get('externalDrop');
      const { dataTransfer } = event;

      if (
        event.defaultPrevented ||
        !dataTransfer ||
        !handler?.canDrop(dataTransfer)
      ) {
        return undefined;
      }

      clearExternalDrop(editor);
      // native-override: an external drop must not navigate or insert the dragged text
      event.preventDefault();
      event.stopPropagation();

      if (editor.read.view.isReadOnly()) return true;

      const edgeDrop = resolveExternalEdgeDrop(editor, handler, event);

      if (edgeDrop && handler.edgeDrop) {
        handler.edgeDrop.onDrop({
          dataTransfer,
          editor,
          event: event.nativeEvent,
          side: edgeDrop.side,
        });

        return true;
      }

      const target = resolveExternalBlockDrop(editor, handler, event);

      if (target) {
        handler.onDrop({
          dataTransfer,
          editor,
          event: event.nativeEvent,
          target,
        });
      }

      return true;
    },
  },
  shortcuts: {
    copyBlockLink: {
      keys: [BLOCK_LINK_KEYS.apple, BLOCK_LINK_KEYS.other],
      handler: ({ editor }) => {
        const block = editor.plugin(BaseDndPlugin).read.menuBlocks()[0]?.[0];

        if (!ElementApi.isElement(block)) return false;

        void copyBlockLink(editor, block);

        return true;
      },
    },
  },
});

/** Definition type inferred from `DndPlugin`. */
export type DndDefinition = DefinitionOf<typeof DndPlugin>;

const DndTableCellSelectionContext = React.createContext<boolean | null>(null);

/**
 * Provides one shared multi-cell table selection subscription for every block
 * handle in the editor view.
 */
export function DndTableSelectionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const hasTableCellSelection = useEditorSelector((editor) => {
    const dnd = editor.plugin(BaseDndPlugin);

    if (dnd.installed) return dnd.read.hasTableCellSelection();

    const table = editor.plugin(BaseTablePlugin);
    const cells = table.installed ? (table.read.selection()?.cells ?? []) : [];

    if (cells.length < 2) return false;

    const cellKeys = new Set(cells.map(([cell]) => editor.key(cell)));

    return editor.read.selection
      .nodes()
      .every(([node]) => cellKeys.has(editor.key(node)));
  });

  return (
    <DndTableCellSelectionContext value={hasTableCellSelection}>
      {children}
    </DndTableCellSelectionContext>
  );
}

/** Whether the nearest `DndTableSelectionProvider` has a multi-cell table selection. */
export function useDndTableCellSelection(): boolean {
  const value = React.useContext(DndTableCellSelectionContext);

  if (value === null) {
    throw new Error(
      'useDndTableCellSelection must be used inside DndTableSelectionProvider.'
    );
  }

  return value;
}

/**
 * Routes external drags over this mounted editor view to `handler` while
 * mounted. Pass `null` to turn external drops off for this view.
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

    if (!dnd.installed) return undefined;
    dnd.viewStore.set({ externalDrop: handler });
    const registered = dnd.viewStore.get('externalDrop');

    return () => {
      if (dnd.viewStore.get('externalDrop') === registered) {
        dnd.viewStore.set({ activeEdgeDrop: null, externalDrop: null });
        editor.api.dom.drag.indicate(null);
      }
    };
  }, [editor, handler]);

  return children;
}

/**
 * Subscribe to the mounted view's drop indicator and external edge dock, and
 * clear stuck drop state on window `dragend`, `drop`, `blur`, or `Escape`.
 */
export function useDndDropIndicator() {
  const editor = useEditor();
  const indicator = useDropIndicator();
  const activeEdgeDrop = useViewStore(
    DndPlugin,
    (state) => state.activeEdgeDrop
  );
  const active = indicator !== null || activeEdgeDrop !== null;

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

  const win = active ? editor.api.dom.resolveWindow() : null;

  return { active, activeEdgeDrop, indicator, win };
}

/** Attach a temporary DOM drag image for the browser's `dragstart` snapshot and remove it on the next animation frame. */
export const attachDragImage = (
  document: Document,
  dataTransfer: DataTransfer,
  image: HTMLElement,
  x: number,
  y: number
) => {
  if (!image.isConnected) document.body.append(image);
  dataTransfer.setDragImage(image, x, y);
  // The browser snapshots the image during dragstart.
  requestAnimationFrame(() => image.remove());
};

/** Options customizing native block drag previews in `startNativeBlockDrag`. */
export type StartNativeBlockDragOptions = Readonly<{
  /** Drag as compact card when rendered preview height exceeds this value (px). Defaults to `140`. */
  compactHeight?: number;
  /** Block types that always drag as a compact card. */
  compactTypes?: ReadonlySet<string>;
  /** Build the compact drag preview DOM node for heavy/void/tall drags. */
  createCompactPreview?: (params: {
    count: number;
    document: Document;
    element: Element;
    snippet: string;
  }) => HTMLElement;
  /** Build the overflow badge DOM node appended when more than `maxPreviews` blocks drag. */
  createOverflowBadge?: (params: {
    document: Document;
    overflow: number;
  }) => HTMLElement;
  /** Maximum cloned block previews before showing an overflow badge. Defaults to `3`. */
  maxPreviews?: number;
  /** Class name applied to the cloned preview wrapper. Defaults to `'flow-root opacity-50'`. */
  previewClassName?: string;
}>;

const defaultCompactPreview = ({
  count,
  document,
  element,
  snippet,
}: {
  count: number;
  document: Document;
  element: Element;
  snippet: string;
}) => {
  const card = document.createElement('div');

  card.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;max-width:260px;padding:6px 10px;border-radius:6px;background:Canvas;color:CanvasText;border:1px solid GrayText;font:500 13px/1.3 system-ui,sans-serif;';
  card.inert = true;
  card.setAttribute('aria-hidden', 'true');
  card.setAttribute('data-editor-compact-drag-preview', '');
  card.textContent = snippet || (count > 1 ? String(count) : element.type);

  return card;
};

/**
 * Start a native block drag via `editor.api.dom.drag.start`, attaching either
 * cloned block previews (capped at `maxPreviews`) or a compact preview card
 * for void, configured heavy, or tall blocks.
 */
export const startNativeBlockDrag = (
  editor: Editor,
  event: React.DragEvent,
  element: Element,
  options: StartNativeBlockDragOptions = {}
): boolean => {
  const drag = editor.api.dom.drag.start(event.nativeEvent, { node: element });

  if (!drag) {
    // native-override: cancel HTML5 dragstart when no drag session could start for this block
    event.preventDefault();

    return false;
  }

  const {
    compactHeight = 140,
    compactTypes,
    createCompactPreview = defaultCompactPreview,
    createOverflowBadge,
    maxPreviews = 3,
    previewClassName = 'flow-root opacity-50',
  } = options;
  const document = event.currentTarget.ownerDocument;
  const setCompactImage = () =>
    attachDragImage(
      document,
      event.dataTransfer,
      createCompactPreview({
        count: drag.previews.length,
        document,
        element,
        snippet: readBlockSnippet(element).replace(/\s+/g, ' ').trim(),
      }),
      16,
      16
    );

  if (editor.read.schema.isVoid(element) || compactTypes?.has(element.type)) {
    setCompactImage();

    return true;
  }

  const rect = editor.api.dom.resolveDOMNode(element)?.getBoundingClientRect();
  const image = document.createElement('div');

  image.style.cssText = `position:fixed;pointer-events:none;left:${rect?.left ?? 0}px;top:${rect?.top ?? 0}px;width:${rect?.width ?? 0}px;`;
  image.className = previewClassName;
  image.append(...drag.previews.slice(0, maxPreviews));

  if (drag.previews.length > maxPreviews && createOverflowBadge) {
    image.append(
      createOverflowBadge({
        document,
        overflow: drag.previews.length - maxPreviews,
      })
    );
  }

  document.body.append(image);

  if (image.getBoundingClientRect().height > compactHeight) {
    image.remove();
    setCompactImage();

    return true;
  }

  attachDragImage(
    document,
    event.dataTransfer,
    image,
    drag.origin.x,
    drag.origin.y
  );

  return true;
};

/**
 * Use a compact pill as the drag image for an external drag source (such as a
 * sidebar page item) instead of the browser's snapshot of the dragged row.
 */
export const setExternalDragGhost = (
  event: React.DragEvent | DragEvent,
  {
    icon,
    label,
    render,
  }: {
    icon?: string | null;
    label: string;
    render?: (params: {
      document: Document;
      icon?: string | null;
      label: string;
    }) => HTMLElement;
  }
) => {
  const document =
    event.target instanceof Node
      ? event.target.ownerDocument
      : globalThis.document;
  const { dataTransfer } = event;

  if (!document?.body || typeof dataTransfer?.setDragImage !== 'function') {
    return;
  }

  let ghost: HTMLElement;

  if (render) {
    ghost = render({ document, icon, label });
  } else {
    ghost = document.createElement('div');
    ghost.style.cssText =
      'position:fixed;top:-1000px;left:-1000px;pointer-events:none;display:inline-flex;align-items:center;gap:8px;max-width:220px;padding:6px 10px;border-radius:8px;border:1px solid rgba(128,128,128,0.35);background:Canvas;color:CanvasText;font:500 13px/1.3 system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.12);';
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');

    const glyph = icon?.trim();

    if (glyph) {
      const emoji = document.createElement('span');

      emoji.style.cssText = 'flex-shrink:0;line-height:1;';
      emoji.textContent = glyph;
      ghost.append(emoji);
    }

    const text = document.createElement('span');

    text.style.cssText =
      'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    text.textContent = label;
    ghost.append(text);
  }

  attachDragImage(document, dataTransfer, ghost, 16, 16);
};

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
 * Measure the handle's vertical offset inside its draggable wrapper in local
 * CSS pixels: on the first line of text, on a table's top border, or at the
 * content top of a void block.
 */
export const readDndGutterTop = (
  editor: Editor,
  element: Element,
  draggable: HTMLElement,
  handleHeight = 24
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

    if (middle !== null) return local(middle) - handleHeight / 2;
  }

  const style = block.ownerDocument.defaultView?.getComputedStyle(block);

  return (
    local(block.getBoundingClientRect().top) +
    (Number.parseFloat(style?.borderTopWidth ?? '') || 0) +
    (Number.parseFloat(style?.paddingTop ?? '') || 0)
  );
};

/** Write `--editor-gutter-top` onto a draggable wrapper without React re-renders. */
export const writeDndGutterTop = (
  draggable: HTMLElement,
  top: number | null
) => {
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

      for (const [node, top] of tops) writeDndGutterTop(node, top);
    });
  }

  pendingGutters.set(draggable, read);
};

/**
 * Batch-measure and sync `--editor-gutter-top` before paint when `enabled` is
 * true, skipping unmounted or hidden nested gutters so large tables stay cheap.
 */
export function useDndGutterPosition({
  draggableRef,
  editor,
  element,
  enabled,
  handleHeight = 24,
}: {
  draggableRef: React.RefObject<HTMLElement | null>;
  editor: Editor;
  element: Element;
  enabled: boolean;
  handleHeight?: number;
}) {
  useIsomorphicLayoutEffect(() => {
    const draggable = draggableRef.current;

    if (!draggable || !enabled) return undefined;

    queueGutterTop(draggable, () =>
      readDndGutterTop(editor, element, draggable, handleHeight)
    );

    return () => {
      pendingGutters.delete(draggable);
    };
  }, [draggableRef, editor, element, enabled, handleHeight]);
}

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

/**
 * Manage innermost-block hover and the 175ms gutter grace period purely via DOM
 * attributes (`data-hovered`, `data-hover-grace`) so pointer movement causes
 * zero React re-renders.
 */
export function useDndBlockHover({
  draggableRef,
  editor,
  element,
  handleHeight = 24,
  onHoverChange,
  selector = '.editor-draggable',
}: {
  draggableRef: React.RefObject<HTMLElement | null>;
  editor: Editor;
  element: Element;
  handleHeight?: number;
  onHoverChange?: (hovered: boolean) => void;
  selector?: string;
}) {
  React.useEffect(() => {
    const draggable = draggableRef.current;

    return () => {
      if (draggable) cancelHoverClose(draggable);
    };
  }, [draggableRef]);

  const setHovered = (draggable: HTMLElement, hovered: boolean) => {
    if (hovered) claimHover(draggable);
    else cancelHoverClose(draggable);
    if (hovered && !draggable.hasAttribute('data-hovered')) {
      writeDndGutterTop(
        draggable,
        readDndGutterTop(editor, element, draggable, handleHeight)
      );
    }

    draggable.toggleAttribute('data-hovered', hovered);
    onHoverChange?.(hovered);
  };

  return {
    onPointerLeave: (event: React.PointerEvent<HTMLElement>) => {
      const draggable = event.currentTarget;

      scheduleHoverClose(draggable, () => setHovered(draggable, false));
    },
    onPointerOver: (event: React.PointerEvent<HTMLElement>) => {
      setHovered(
        event.currentTarget,
        (event.target as globalThis.Element).closest(selector) ===
          event.currentTarget
      );
    },
  };
}

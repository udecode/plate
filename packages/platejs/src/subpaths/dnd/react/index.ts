import React, {
  createContext,
  type DragEvent as ReactDragEvent,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useSyncExternalStore,
} from 'react';

import {
  domEventFacet,
  type ElementNode,
  getPlainText,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  isElementNode,
  keymap,
  type NodeKey,
  type Path,
  pluginElementType,
  pluginStoreFacet,
  provide,
  blockAt,
  blockCount as plateBlockCount,
  childrenGet,
  getEditableElement,
  autoScrollEditorDrag,
  hasEditorDrag,
  resolveEditorDragTarget,
  startEditorDrag,
  getEditorRootElement,
  indicateEditorDrag,
  nodeKey,
  nodesById,
  nodesPath,
  resolveDOMNode,
  resolveWindow,
} from '../../../core';
import type { DOMDropEdge } from '../../../dom';
import {
  DndPlugin as CoreDndPlugin,
  BLOCK_LINK_KEYS,
  type CopyBlockLinkResult,
  dndBlockActions,
  dndBlockSelection,
  dndCancelDrag,
  dndDropBlock,
  dndHasTableCellSelection,
  dndInsertBlockBelow,
  dndIsDraggable,
  dndMenuBlocks,
  dndSelectBlocks,
  dndStartDrag,
} from '../../../features/dnd';
import { TablePlugin } from '../../../features/table';
import {
  externalDrop,
  externalDropOverlay,
} from '../../../react/external-drop';
import { type Editor, useOptionalEditor } from '../../../react/primitives';
import { withReactExtensions } from '../../../react/react-facets';
import { provideOverlay } from '../../../react/view-features';
import { useViewStore } from '../../store/react/hooks';
import { useDropIndicator } from './drop-indicator';

export { externalDrop };

export {
  dndBlockActions,
  dndBlockSelection,
  dndCancelDrag,
  dndDropBlock,
  dndHasTableCellSelection,
  dndInsertBlockBelow,
  dndIsDraggable,
  dndMenuBlocks,
  dndSelectBlocks,
  dndStartDrag,
};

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

export type { DOMDropEdge };

/** Accepts drags from outside the editor (such as a page dragged from an app sidebar). */
export type ExternalDropHandler = {
  canDrop: (dataTransfer: DataTransfer) => boolean;
  createPreviewBlock?: (editor: Editor) => ElementNode | null;
  edgeDrop?: {
    canDrop?: (dataTransfer: DataTransfer, side: ExternalDropEdge) => boolean;
    label?: string;
    onDrop: (params: {
      dataTransfer: DataTransfer;
      editor: Editor;
      event: DragEvent;
      side: ExternalDropEdge;
    }) => void;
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

/** Geometry and axis describing a rendered drag-and-drop insertion line. */
export interface DndDropIndicatorLine {
  readonly axis: 'x' | 'y';
  readonly line: Readonly<{
    height: number;
    width: number;
    x: number;
    y: number;
  }>;
}

/** Live state of the drag-and-drop indicator and edge-dock target. */
export interface DndDropIndicatorState {
  readonly active: boolean;
  readonly activeEdgeDrop: ActiveEdgeDrop | null;
  readonly indicator: DndDropIndicatorLine | null;
  readonly win: Window | null;
}

const IDLE_DROP_INDICATOR: DndDropIndicatorState = Object.freeze({
  active: false,
  activeEdgeDrop: null,
  indicator: null,
  win: null,
});

const dropIndicatorListeners = new Set<() => void>();
let currentDropIndicator: DndDropIndicatorState = IDLE_DROP_INDICATOR;

/** Updates or resets the global drag-and-drop indicator snapshot. */
export function setDndDropIndicatorState(
  next: Partial<DndDropIndicatorState> | null
): void {
  currentDropIndicator =
    next === null
      ? IDLE_DROP_INDICATOR
      : Object.freeze({
          ...currentDropIndicator,
          ...next,
        });
  for (const listener of [...dropIndicatorListeners]) {
    listener();
  }
}

function subscribeDropIndicator(listener: () => void): () => void {
  dropIndicatorListeners.add(listener);
  return () => {
    dropIndicatorListeners.delete(listener);
  };
}

function getDropIndicatorSnapshot(): DndDropIndicatorState {
  return currentDropIndicator;
}

function getServerDropIndicatorSnapshot(): DndDropIndicatorState {
  return IDLE_DROP_INDICATOR;
}

type PointerDrag = Pick<
  ReactDragEvent | DragEvent,
  'altKey' | 'clientX' | 'clientY' | 'ctrlKey' | 'dataTransfer' | 'target'
>;

const EDGE_DROP_MIN_WIDTH = 520;
const SCROLL_CLIP = /auto|scroll|hidden|clip/;
const SCROLL_PANE = /auto|scroll/;

const readVisibleEditorRect = (editor: Editor): DndDropRect | null => {
  const root = getEditableElement(editor) ?? getEditorRootElement(editor);
  const win =
    root instanceof HTMLElement ? root.ownerDocument.defaultView : null;

  if (!(root instanceof HTMLElement) || !win) return null;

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

const sameEdgeDrop = (a: ActiveEdgeDrop | null, b: ActiveEdgeDrop | null) => {
  if (a === b) return true;
  if (!a || !b) return false;

  return (
    a.side === b.side &&
    a.label === b.label &&
    a.rect.left === b.rect.left &&
    a.rect.top === b.rect.top &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height
  );
};

const defaultPreviewBlock = (editor: Editor): ElementNode => {
  const block = editor.state.schema.createDefaultChild?.();

  return isElementNode(block)
    ? block
    : { children: [{ text: '' }], type: 'paragraph' };
};

const clearExternalDrop = (editor: Editor) => {
  indicateEditorDrag(editor, null);
  setDndDropIndicatorState(null);

  try {
    if (hasPlugin(editor, DndPlugin)) {
      const viewStore = getPluginViewStore<DndViewState>(editor, DndPlugin);
      if (viewStore.get('activeEdgeDrop') !== null) {
        viewStore.set({ activeEdgeDrop: null });
      }
    }
  } catch {
    // Ignore when DndPlugin is not installed on this editor.
  }
};

const createInitialDndViewState = (): DndViewState => ({
  activeEdgeDrop: null,
  externalDrop: null,
  getBlockUrl: null,
});

/** React plugin enabling block drag-and-drop and external drop handling. */
export const DndPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreDndPlugin, () => [
    provideOverlay(externalDropOverlay),
    provide(
      pluginStoreFacet,
      {
        initialViewState: createInitialDndViewState,
        key: CoreDndPlugin.key,
      },
      { precedence: 'high' }
    ),
    provide(domEventFacet, {
      on: {
        dragLeave: ({ editor, event }: any) => {
          const root =
            getEditableElement(editor) ?? getEditorRootElement(editor);
          const { relatedTarget } = event;

          if (
            !relatedTarget ||
            !(relatedTarget instanceof Node) ||
            !(root instanceof HTMLElement) ||
            !root.contains(relatedTarget)
          ) {
            clearExternalDrop(editor);
          }

          return undefined;
        },
        dragOver: ({ editor, event }: any) => {
          const viewStore = getPluginViewStore<DndViewState>(editor, DndPlugin);
          const handler: ExternalDropHandler | null =
            viewStore.get('externalDrop') ??
            getEditorExternalDropHandler(editor);

          if (
            event.defaultPrevented ||
            !event.dataTransfer ||
            !handler?.canDrop(event.dataTransfer)
          ) {
            return undefined;
          }

          if (editor.state.readOnly) {
            clearExternalDrop(editor);
            // native-override: a read-only editor refuses the external drop instead of letting the browser insert text
            event.preventDefault();
            event.dataTransfer.dropEffect = 'none';

            return true;
          }

          const edgeDrop = resolveExternalEdgeDrop(editor, handler, event);

          if (edgeDrop) {
            indicateEditorDrag(editor, null);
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

          const target = resolveEditorDragTarget(
            event ? editor : editor,
            event,
            {
              insert:
                handler.createPreviewBlock?.(editor) ??
                defaultPreviewBlock(editor),
            }
          );
          const edgeTarget = target && 'edge' in target ? target : null;

          indicateEditorDrag(editor, edgeTarget);
          autoScrollEditorDrag(editor, {
            x: event.clientX,
            y: event.clientY,
          });
          // native-override: HTML5 dragover requires preventDefault to accept an external drop and set its dropEffect
          event.preventDefault();
          event.dataTransfer.dropEffect = edgeTarget ? 'copy' : 'none';

          return true;
        },
        drop: ({ editor, event }: any) => {
          const viewStore = getPluginViewStore<DndViewState>(editor, DndPlugin);
          const handler: ExternalDropHandler | null =
            viewStore.get('externalDrop') ??
            getEditorExternalDropHandler(editor);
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

          if (editor.state.readOnly) return true;

          const edgeDrop = resolveExternalEdgeDrop(editor, handler, event);

          if (edgeDrop && handler.edgeDrop) {
            handler.edgeDrop.onDrop({
              dataTransfer,
              editor,
              event: event.nativeEvent ?? event,
              side: edgeDrop.side,
            });

            return true;
          }

          const rawTarget = resolveEditorDragTarget(editor, event, {
            insert:
              handler.createPreviewBlock?.(editor) ??
              defaultPreviewBlock(editor),
          }) as DOMDropEdge | null;
          const target = rawTarget && 'edge' in rawTarget ? rawTarget : null;

          if (target) {
            handler.onDrop({
              dataTransfer,
              editor,
              event: event.nativeEvent ?? event,
              target,
            });
          }

          return true;
        },
      },
      pluginKey: CoreDndPlugin.key,
    }),
    keymap(CoreDndPlugin.key, {
      copyBlockLink: {
        handler: ({ editor }: any) => {
          const block = dndMenuBlocks(editor)[0]?.[0];

          if (!isElementNode(block)) return false;

          void copyBlockLink(editor, block);

          return true;
        },
        keys: [BLOCK_LINK_KEYS.apple, BLOCK_LINK_KEYS.other],
      },
    }),
  ]);

/** Plugin handle type for the React drag-and-drop plugin. */
export type DndDefinition = typeof DndPlugin;

const ExternalDropContext = createContext<ExternalDropHandler | null>(null);
const EDITOR_EXTERNAL_DROP = new WeakMap<Editor, ExternalDropHandler | null>();

/** Reads the nearest external drop handler from React context. */
export function useExternalDropHandler(): ExternalDropHandler | null {
  return useContext(ExternalDropContext);
}

/** Returns the external drop handler registered for an editor instance. */
export function getEditorExternalDropHandler(
  editor: Editor
): ExternalDropHandler | null {
  return EDITOR_EXTERNAL_DROP.get(editor) ?? null;
}

const EDGE_DOCK_THRESHOLD_PX = 64;

function resolveExternalDropTarget(
  editor: Editor,
  editable: HTMLElement,
  event: DragEvent
): {
  readonly dropTarget: DOMDropEdge & {
    readonly path: Path;
    readonly rect: DOMRect;
  };
  readonly edgeSide: ExternalDropEdge | null;
  readonly rect: DOMRect;
} {
  const rect = editable.getBoundingClientRect();
  let edgeSide: ExternalDropEdge | null = null;
  if (rect.width > 0) {
    if (event.clientX - rect.left <= EDGE_DOCK_THRESHOLD_PX) {
      edgeSide = 'left';
    } else if (rect.right - event.clientX <= EDGE_DOCK_THRESHOLD_PX) {
      edgeSide = 'right';
    }
  }

  const blockEls = Array.from(
    editable.querySelectorAll<HTMLElement>('[data-editor-node="element"]')
  );
  let targetIndex = Math.max(0, plateBlockCount(editor) - 1);
  let edge: 'after' | 'before' = 'after';
  for (let i = 0; i < blockEls.length; i += 1) {
    const r = blockEls[i].getBoundingClientRect();
    if (event.clientY <= r.top + r.height / 2) {
      targetIndex = i;
      edge = 'before';
      break;
    }
    targetIndex = i;
    edge = 'after';
  }
  const blockCount = plateBlockCount(editor);
  const clampedIndex =
    blockCount > 0 ? Math.min(targetIndex, blockCount - 1) : 0;
  const targetBlock = blockAt(editor, clampedIndex);
  const targetKey =
    (targetBlock
      ? nodeKey(editor, targetBlock)
      : nodeKey(editor, [clampedIndex])) ?? (0 as unknown as NodeKey);

  return {
    dropTarget: {
      edge,
      key: targetKey,
      path: [clampedIndex],
      rect,
    },
    edgeSide,
    rect,
  };
}

/** Provides a custom external drop handler to descendant editors. */
export function DndExternalDropProvider({
  children,
  handler,
  onDrop,
}: {
  readonly children: ReactNode;
  readonly handler?: ExternalDropHandler | null;
  readonly onDrop?: ExternalDropHandler | null;
}): ReactElement {
  const editor = useOptionalEditor();
  const resolved = handler ?? onDrop ?? null;

  useEffect(() => {
    if (!editor) return undefined;
    EDITOR_EXTERNAL_DROP.set(editor, resolved);

    const installed = hasPlugin(editor, DndPlugin);
    const viewStore = installed
      ? getPluginViewStore<DndViewState>(editor, DndPlugin)
      : null;
    if (viewStore) {
      viewStore.set({ externalDrop: resolved });
    }

    const editable = getEditableElement(editor);
    const hasNativeDrag = hasEditorDrag(editor);
    const unregister = () => {
      if (EDITOR_EXTERNAL_DROP.get(editor) !== resolved) return;
      EDITOR_EXTERNAL_DROP.delete(editor);
      if (viewStore) {
        viewStore.set({ activeEdgeDrop: null, externalDrop: null });
        indicateEditorDrag(editor, null);
      }
    };
    if (!editable || !resolved || hasNativeDrag) {
      return unregister;
    }

    const onDragOver = (event: DragEvent) => {
      const dt = event.dataTransfer;
      if (!dt) return;
      const { edgeSide, rect } = resolveExternalDropTarget(
        editor,
        editable,
        event
      );
      const allowedSides = resolved.edgeDrop?.sides ?? ['left', 'right'];
      const wantsEdge =
        edgeSide !== null &&
        Boolean(resolved.edgeDrop) &&
        allowedSides.includes(edgeSide) &&
        (resolved.edgeDrop?.canDrop
          ? resolved.edgeDrop.canDrop(dt, edgeSide)
          : resolved.canDrop(dt));
      const wantsBlock = wantsEdge || resolved.canDrop(dt);
      if (!wantsBlock) return;
      // native-override: accept external drag-over on editor target so browser permits drop
      event.preventDefault();
      dt.dropEffect = 'copy';
      const win = editable.ownerDocument?.defaultView ?? null;
      setDndDropIndicatorState({
        active: true,
        activeEdgeDrop:
          wantsEdge && edgeSide
            ? {
                label: resolved.edgeDrop?.label,
                rect: {
                  height: rect.height,
                  left: edgeSide === 'left' ? rect.left : rect.right - 4,
                  top: rect.top,
                  width: 4,
                },
                side: edgeSide,
              }
            : null,
        indicator: wantsEdge
          ? null
          : {
              axis: 'y',
              line: {
                height: 2,
                width: rect.width,
                x: rect.left,
                y: event.clientY,
              },
            },
        win,
      });
    };

    const onDragLeave = (event: DragEvent) => {
      if (
        event.relatedTarget instanceof Node &&
        editable.contains(event.relatedTarget)
      ) {
        return;
      }
      setDndDropIndicatorState(null);
    };

    const onDropEvent = (event: DragEvent) => {
      const dt = event.dataTransfer;
      if (!dt) return;
      const { dropTarget, edgeSide } = resolveExternalDropTarget(
        editor,
        editable,
        event
      );
      const allowedSides = resolved.edgeDrop?.sides ?? ['left', 'right'];
      const wantsEdge =
        edgeSide !== null &&
        Boolean(resolved.edgeDrop) &&
        allowedSides.includes(edgeSide) &&
        (resolved.edgeDrop?.canDrop
          ? resolved.edgeDrop.canDrop(dt, edgeSide)
          : resolved.canDrop(dt));
      if (wantsEdge && edgeSide && resolved.edgeDrop) {
        // native-override: route external edge-dock drop to handler instead of browser default navigation
        event.preventDefault();
        setDndDropIndicatorState(null);
        resolved.edgeDrop.onDrop({
          dataTransfer: dt,
          editor,
          event,
          side: edgeSide,
        });
        return;
      }
      if (!resolved.canDrop(dt)) return;
      // native-override: route external block drop to handler instead of browser default drop
      event.preventDefault();
      setDndDropIndicatorState(null);
      resolved.onDrop({
        dataTransfer: dt,
        editor,
        event,
        target: dropTarget,
      });
    };

    editable.addEventListener('dragover', onDragOver);
    editable.addEventListener('dragleave', onDragLeave);
    editable.addEventListener('drop', onDropEvent);
    return () => {
      editable.removeEventListener('dragover', onDragOver);
      editable.removeEventListener('dragleave', onDragLeave);
      editable.removeEventListener('drop', onDropEvent);
      unregister();
    };
  }, [editor, resolved]);

  return React.createElement(
    ExternalDropContext.Provider,
    { value: resolved },
    children
  );
}

/** Subscribes to the active drag-and-drop indicator and edge-dock state. */
export function useDndDropIndicator(): DndDropIndicatorState {
  const editor = useOptionalEditor();
  const runtimeIndicator = useDropIndicator();
  const storeEdgeDrop = useViewStore(
    DndPlugin,
    (state) => (state as DndViewState | undefined)?.activeEdgeDrop ?? null
  );
  const manualState = useSyncExternalStore(
    subscribeDropIndicator,
    getDropIndicatorSnapshot,
    getServerDropIndicatorSnapshot
  );

  const normalizedRuntimeIndicator: DndDropIndicatorLine | null =
    runtimeIndicator &&
    typeof runtimeIndicator === 'object' &&
    'line' in runtimeIndicator &&
    runtimeIndicator.line
      ? runtimeIndicator
      : null;

  const indicator = normalizedRuntimeIndicator ?? manualState.indicator;
  const activeEdgeDrop = storeEdgeDrop ?? manualState.activeEdgeDrop;
  const active =
    manualState.active || indicator !== null || activeEdgeDrop !== null;

  useEffect(() => {
    if (!active || !editor) return undefined;
    const win =
      resolveWindow(editor) ?? (typeof window !== 'undefined' ? window : null);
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

  const win = active
    ? (manualState.win ??
      (editor ? resolveWindow(editor) : undefined) ??
      (typeof window !== 'undefined' ? window : null))
    : null;

  return {
    active,
    activeEdgeDrop,
    indicator,
    win,
  };
}

async function writeTextToClipboard(
  text: string,
  win: Window | null
): Promise<boolean> {
  const nav =
    win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : null);
  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  const doc =
    win?.document ?? (typeof document !== 'undefined' ? document : null);
  const legacyExec = doc
    ? (doc as unknown as { execCommand?: (cmd: string) => boolean }).execCommand
    : undefined;
  if (doc?.body && typeof legacyExec === 'function') {
    const textarea = doc.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    doc.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = legacyExec.call(doc, 'copy');
    } catch {
      ok = false;
    } finally {
      textarea.remove();
    }
    return ok;
  }
  return false;
}

function buildDefaultBlockUrl(blockId: string, win: Window | null): string {
  const href = win?.location?.href;
  if (href) {
    try {
      const parsed = new URL(href);
      parsed.hash = encodeURIComponent(blockId);
      return parsed.toString();
    } catch {
      const base = href.split('#')[0];
      return `${base}#${encodeURIComponent(blockId)}`;
    }
  }
  return `#${encodeURIComponent(blockId)}`;
}

/** Copies a deep link for a block element or URL string to the clipboard. */
export async function copyBlockLink(
  editor: Editor,
  element: ElementNode,
  options?: Readonly<{
    fallbackUrl?: (blockId: string, win: Window) => string | null;
    onResult?: (result: CopyBlockLinkResult) => void;
  }>
): Promise<boolean>;
export async function copyBlockLink(url: string): Promise<boolean>;
export async function copyBlockLink(
  editorOrUrl: Editor | string,
  element?: ElementNode,
  options?: Readonly<{
    fallbackUrl?: (blockId: string, win: Window) => string | null;
    onResult?: (result: CopyBlockLinkResult) => void;
  }>
): Promise<boolean> {
  const win = typeof window !== 'undefined' ? window : null;
  if (typeof editorOrUrl === 'string') {
    return writeTextToClipboard(editorOrUrl, win);
  }

  const editor = editorOrUrl;
  const resolvedWin = resolveWindow(editor) ?? win;
  let pluginGetBlockUrl: ((key: any) => string | null | undefined) | null =
    null;
  let pluginOnCopyBlockLink: ((result: CopyBlockLinkResult) => void) | null =
    null;
  try {
    const viewStore = getPluginViewStore<DndViewState>(editor, DndPlugin);
    const store = getPluginStore<Record<string, unknown>>(editor, DndPlugin);
    pluginGetBlockUrl =
      viewStore.get('getBlockUrl') ??
      (store.get('getBlockUrl') as typeof pluginGetBlockUrl) ??
      null;
    pluginOnCopyBlockLink =
      (store.get('onCopyBlockLink') as typeof pluginOnCopyBlockLink) ?? null;
  } catch {
    // Allow copyBlockLink even when DndPlugin is not explicitly registered.
  }

  const persistedId =
    element && typeof element.id === 'string' && element.id.length > 0
      ? element.id
      : element
        ? String(editor.key(element))
        : null;

  let url: string | null = null;
  if (persistedId) {
    const fromPlugin = pluginGetBlockUrl?.(persistedId);
    if (typeof fromPlugin === 'string' && fromPlugin.length > 0) {
      url = fromPlugin;
    } else if (resolvedWin && options?.fallbackUrl) {
      url = options.fallbackUrl(persistedId, resolvedWin);
    } else {
      url = buildDefaultBlockUrl(persistedId, resolvedWin);
    }
  }

  const copied = url !== null && (await writeTextToClipboard(url, resolvedWin));
  const result: CopyBlockLinkResult = { copied, url };
  options?.onResult?.(result);
  (pluginOnCopyBlockLink as ((r: CopyBlockLinkResult) => void) | null)?.(
    result
  );
  return copied;
}

const firstLineMiddle = (block: HTMLElement): number | null => {
  const doc = block.ownerDocument;
  const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (
      !node.nodeValue ||
      parent?.isContentEditable === false ||
      parent?.closest(
        '[data-foreign-surface], [data-editor-zero-width], [data-editor-placeholder]'
      )
    ) {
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
export function readDndGutterTop(
  editor: Editor,
  element: ElementNode,
  draggable: HTMLElement,
  handleHeight?: number
): number | null;
export function readDndGutterTop(el: HTMLElement | null): number;
export function readDndGutterTop(
  editorOrEl: Editor | HTMLElement | null,
  element?: ElementNode,
  draggable?: HTMLElement,
  handleHeight = 24
): number | null {
  if (!editorOrEl) return null;

  if (draggable && element) {
    const editor = editorOrEl as Editor;
    const resolved = resolveDOMNode(editor, element);
    const block =
      resolved instanceof HTMLElement && draggable.contains(resolved)
        ? resolved
        : draggable;

    const box = draggable.getBoundingClientRect();
    const scale =
      draggable.offsetHeight > 0 ? box.height / draggable.offsetHeight : 1;
    const local = (y: number) => (y - box.top) / (scale || 1);

    const isTable =
      (hasPlugin(editor, TablePlugin) &&
        element.type === pluginElementType(editor, TablePlugin)) ||
      element.type === 'table';
    const table = isTable ? block.querySelector('table') : null;

    if (table) return local(table.getBoundingClientRect().top);

    if (!editor.state.schema.isVoid(element)) {
      const middle = firstLineMiddle(block);

      if (middle !== null) return local(middle) - handleHeight / 2;
    }

    const style = block.ownerDocument.defaultView?.getComputedStyle(block);

    return (
      local(block.getBoundingClientRect().top) +
      (Number.parseFloat(style?.borderTopWidth ?? '') || 0) +
      (Number.parseFloat(style?.paddingTop ?? '') || 0)
    );
  }

  if ('getBoundingClientRect' in editorOrEl) {
    return editorOrEl.getBoundingClientRect().top;
  }

  return null;
}

/** Options customizing native block drag previews in `startNativeBlockDrag`. */
export type StartNativeBlockDragOptions = Readonly<{
  compactHeight?: number;
  compactTypes?: ReadonlySet<string>;
  createCompactPreview?: (params: {
    count: number;
    document: Document;
    element: ElementNode;
    snippet: string;
  }) => HTMLElement;
  createOverflowBadge?: (params: {
    document: Document;
    overflow: number;
  }) => HTMLElement;
  maxPreviews?: number;
  previewClassName?: string;
}>;

const attachDragImage = (
  doc: Document,
  dataTransfer: DataTransfer,
  image: HTMLElement,
  x: number,
  y: number
) => {
  if (!image.isConnected) doc.body.append(image);
  dataTransfer.setDragImage(image, x, y);
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => image.remove());
  } else {
    image.remove();
  }
};

const defaultCompactPreview = ({
  count,
  document: doc,
  element,
  snippet,
}: {
  count: number;
  document: Document;
  element: ElementNode;
  snippet: string;
}) => {
  const card = doc.createElement('div');

  card.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;max-width:260px;padding:6px 10px;border-radius:6px;background:Canvas;color:CanvasText;border:1px solid GrayText;font:500 13px/1.3 system-ui,sans-serif;';
  card.inert = true;
  card.setAttribute('aria-hidden', 'true');
  card.setAttribute('data-editor-compact-drag-preview', '');
  card.textContent = snippet || (count > 1 ? String(count) : element.type);

  return card;
};

function resolveElementPath(editor: Editor, target: ElementNode): Path | null {
  const direct = nodesPath(editor, target);
  if (direct && direct.length > 0) return direct;

  if (typeof target.id === 'string' && target.id.length > 0) {
    const byId = nodesById(editor, target.id);
    if (byId) return byId.path;
  }
  const walk = (nodes: readonly unknown[], prefix: Path): Path | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (
        node === target ||
        (typeof target.id === 'string' &&
          target.id.length > 0 &&
          node.id === target.id)
      ) {
        return path;
      }
      const nested = walk(node.children, path);
      if (nested) return nested;
    }
    return null;
  };
  return walk(childrenGet(editor), []);
}

/** Starts a native browser drag session for a document block element. */
export function startNativeBlockDrag(
  editor: Editor,
  event: ReactDragEvent,
  element: ElementNode,
  options: StartNativeBlockDragOptions = {}
): boolean {
  if (hasEditorDrag(editor)) {
    const drag = startEditorDrag(editor, event.nativeEvent, {
      node: element,
    }) as {
      readonly cancel?: () => void;
      readonly origin: { readonly x: number; readonly y: number };
      readonly previews: readonly HTMLElement[];
    } | null;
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
    const doc = event.currentTarget.ownerDocument;
    const setCompactImage = () =>
      attachDragImage(
        doc,
        event.dataTransfer,
        createCompactPreview({
          count: drag.previews.length,
          document: doc,
          element,
          snippet: getPlainText([element]).replace(/\s+/g, ' ').trim(),
        }),
        16,
        16
      );

    if (
      editor.state.schema.isVoid(element) ||
      compactTypes?.has(element.type)
    ) {
      setCompactImage();
      return true;
    }

    const rect = resolveDOMNode(editor, element)?.getBoundingClientRect();
    const image = doc.createElement('div');

    image.style.cssText = `position:fixed;pointer-events:none;left:${rect?.left ?? 0}px;top:${rect?.top ?? 0}px;width:${rect?.width ?? 0}px;`;
    image.className = previewClassName;
    image.append(...drag.previews.slice(0, maxPreviews));

    if (drag.previews.length > maxPreviews && createOverflowBadge) {
      image.append(
        createOverflowBadge({
          document: doc,
          overflow: drag.previews.length - maxPreviews,
        })
      );
    }

    doc.body.append(image);

    if (image.getBoundingClientRect().height > compactHeight) {
      image.remove();
      setCompactImage();
      return true;
    }

    attachDragImage(
      doc,
      event.dataTransfer,
      image,
      drag.origin.x,
      drag.origin.y
    );

    return true;
  }

  const path = resolveElementPath(editor, element);
  if (!path) return false;

  try {
    dndStartDrag(editor, path);
  } catch {
    // Allow drag start even when BaseDndPlugin was not explicitly registered.
  }

  const snippet = getPlainText([element])
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const { dataTransfer } = event;
  if (dataTransfer) {
    dataTransfer.effectAllowed = 'move';
    try {
      dataTransfer.setData(
        'application/x-editor-block',
        JSON.stringify({
          id: typeof element.id === 'string' ? element.id : null,
          path,
          type: element.type,
        })
      );
      dataTransfer.setData('text/plain', snippet);
    } catch {
      // Ignore synthetic DataTransfer restrictions in headless tests.
    }

    const doc =
      typeof Node !== 'undefined' && event.target instanceof Node
        ? event.target.ownerDocument
        : typeof document !== 'undefined'
          ? document
          : null;
    if (
      doc?.body &&
      options.createCompactPreview &&
      typeof dataTransfer.setDragImage === 'function'
    ) {
      const preview = options.createCompactPreview({
        count: 1,
        document: doc,
        element,
        snippet,
      });
      if (options.previewClassName) {
        preview.classList.add(
          ...options.previewClassName.split(/\s+/).filter(Boolean)
        );
      }
      attachDragImage(doc, dataTransfer, preview, 16, 16);
    }
  }

  const win = typeof window !== 'undefined' ? window : null;
  setDndDropIndicatorState({
    active: true,
    activeEdgeDrop: null,
    indicator: null,
    win,
  });

  const targetEl =
    typeof EventTarget !== 'undefined' &&
    event.currentTarget instanceof EventTarget
      ? event.currentTarget
      : win;
  if (targetEl && typeof targetEl.addEventListener === 'function') {
    const onDragEnd = () => {
      targetEl.removeEventListener('dragend', onDragEnd);
      setDndDropIndicatorState(null);
      try {
        dndCancelDrag(editor);
      } catch {
        // Ignore if BaseDndPlugin is unregistered.
      }
    };
    targetEl.addEventListener('dragend', onDragEnd, { once: true });
  }

  return true;
}

/** Options for building a custom drag preview ghost element. */
export interface ExternalDragGhostOptions {
  readonly icon?: string | null;
  readonly label: string;
  readonly render?: (params: {
    document: Document;
    icon?: string | null;
    label: string;
  }) => HTMLElement;
}

/** Attaches a custom drag preview image to an active drag event. */
export function setExternalDragGhost(
  event: ReactDragEvent | DragEvent,
  options: ExternalDragGhostOptions
): void {
  const doc =
    event.target instanceof Node
      ? event.target.ownerDocument
      : typeof document !== 'undefined'
        ? document
        : null;
  const { dataTransfer } = event;
  if (!doc?.body || typeof dataTransfer?.setDragImage !== 'function') return;

  let ghost: HTMLElement;
  if (options.render) {
    ghost = options.render({
      document: doc,
      icon: options.icon,
      label: options.label,
    });
  } else {
    ghost = doc.createElement('div');
    ghost.style.cssText =
      'position:fixed;top:-1000px;left:-1000px;pointer-events:none;display:inline-flex;align-items:center;gap:8px;max-width:220px;padding:6px 10px;border-radius:8px;border:1px solid rgba(128,128,128,0.35);background:Canvas;color:CanvasText;font:500 13px/1.3 system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.12);';
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');

    const glyph = options.icon?.trim();
    if (glyph) {
      const emoji = doc.createElement('span');
      emoji.style.cssText = 'flex-shrink:0;line-height:1;';
      emoji.textContent = glyph;
      ghost.append(emoji);
    }

    const text = doc.createElement('span');
    text.style.cssText =
      'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    text.textContent = options.label;
    ghost.append(text);
  }

  attachDragImage(doc, dataTransfer, ghost, 16, 16);
}

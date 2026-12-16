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
  type ElementNode,
  getPlainText,
  isElementNode,
  type Path,
} from '../../../core';
import type { DOMDropEdge } from '../../../dom';
import { BaseDndPlugin, type CopyBlockLinkResult } from '../../../features/dnd';
import { type Editor, toReactPlugin, useOptionalEditor } from '../../react';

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

export interface DndDropIndicatorLine {
  readonly axis: 'x' | 'y';
  readonly line: Readonly<{
    height: number;
    width: number;
    x: number;
    y: number;
  }>;
}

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

export const DndPlugin = toReactPlugin(BaseDndPlugin);

export type DndDefinition = typeof DndPlugin;

const ExternalDropContext = createContext<ExternalDropHandler | null>(null);
const EDITOR_EXTERNAL_DROP = new WeakMap<Editor, ExternalDropHandler | null>();

export function useExternalDropHandler(): ExternalDropHandler | null {
  return useContext(ExternalDropContext);
}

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
  readonly dropTarget: DOMDropEdge;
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
  let targetIndex = Math.max(0, editor.read.blockCount() - 1);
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
  const blockCount = editor.read.blockCount();
  const clampedIndex =
    blockCount > 0 ? Math.min(targetIndex, blockCount - 1) : 0;

  return {
    dropTarget: {
      edge,
      path: [clampedIndex],
      rect,
    } as unknown as DOMDropEdge,
    edgeSide,
    rect,
  };
}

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
    const editable = editor.api?.dom?.editable?.();
    if (!editable || !resolved) {
      return () => {
        if (EDITOR_EXTERNAL_DROP.get(editor) === resolved) {
          EDITOR_EXTERNAL_DROP.delete(editor);
        }
      };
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
      if (EDITOR_EXTERNAL_DROP.get(editor) === resolved) {
        EDITOR_EXTERNAL_DROP.delete(editor);
      }
    };
  }, [editor, resolved]);

  return React.createElement(
    ExternalDropContext.Provider,
    { value: resolved },
    children
  );
}

export function useDndDropIndicator(): DndDropIndicatorState {
  return useSyncExternalStore(
    subscribeDropIndicator,
    getDropIndicatorSnapshot,
    getServerDropIndicatorSnapshot
  );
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
  let pluginGetBlockUrl: ((key: any) => string | null | undefined) | null =
    null;
  let pluginOnCopyBlockLink: ((result: CopyBlockLinkResult) => void) | null =
    null;
  try {
    const dndAccess = editor.plugin(BaseDndPlugin);
    pluginGetBlockUrl = dndAccess.state.get('getBlockUrl') ?? null;
    pluginOnCopyBlockLink = dndAccess.state.get('onCopyBlockLink') ?? null;
  } catch {
    // Allow copyBlockLink even when BaseDndPlugin is not explicitly registered.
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
    } else if (win && options?.fallbackUrl) {
      url = options.fallbackUrl(persistedId, win);
    } else {
      url = buildDefaultBlockUrl(persistedId, win);
    }
  }

  const copied = url !== null && (await writeTextToClipboard(url, win));
  const result: CopyBlockLinkResult = { copied, url };
  options?.onResult?.(result);
  pluginOnCopyBlockLink?.(result);
  return copied;
}

export function readDndGutterTop(
  editor: Editor,
  element: ElementNode,
  draggable: HTMLElement,
  handleHeight?: number
): number | null;
export function readDndGutterTop(el: HTMLElement | null): number;
export function readDndGutterTop(
  editorOrEl: Editor | HTMLElement | null,
  _element?: ElementNode,
  draggable?: HTMLElement,
  _handleHeight?: number
): number | null {
  if (draggable) {
    return draggable.getBoundingClientRect().top;
  }
  if (editorOrEl && 'getBoundingClientRect' in editorOrEl) {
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

function resolveElementPath(editor: Editor, target: ElementNode): Path | null {
  if (typeof target.id === 'string' && target.id.length > 0) {
    const byId = editor.read.nodes.get(target.id);
    if (byId) return byId[1];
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
  return walk(editor.read.children(), []);
}

export function startNativeBlockDrag(
  editor: Editor,
  event: ReactDragEvent,
  element: ElementNode,
  options: StartNativeBlockDragOptions = {}
): boolean {
  const path = resolveElementPath(editor, element);
  if (!path) return false;

  try {
    editor.use(BaseDndPlugin).do.startDrag(path);
  } catch {
    // Allow drag start even when BaseDndPlugin was not explicitly registered.
  }

  const snippet = getPlainText([element]).slice(0, 120);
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
      if (!preview.isConnected) doc.body.append(preview);
      dataTransfer.setDragImage(preview, 12, 12);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => preview.remove());
      } else {
        preview.remove();
      }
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
        editor.use(BaseDndPlugin).do.cancelDrag();
      } catch {
        // Ignore if BaseDndPlugin is unregistered.
      }
    };
    targetEl.addEventListener('dragend', onDragEnd, { once: true });
  }

  return true;
}

export interface ExternalDragGhostOptions {
  readonly icon?: string | null;
  readonly label: string;
  readonly render?: (params: {
    document: Document;
    icon?: string | null;
    label: string;
  }) => HTMLElement;
}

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

  const ghost = options.render
    ? options.render({
        document: doc,
        icon: options.icon,
        label: options.label,
      })
    : doc.createElement('div');
  if (!options.render) {
    ghost.textContent = options.label;
  }
  if (!ghost.isConnected) doc.body.append(ghost);
  dataTransfer.setDragImage(ghost, 16, 16);
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => ghost.remove());
  } else {
    ghost.remove();
  }
}

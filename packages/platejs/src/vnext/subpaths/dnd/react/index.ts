import React, {
  createContext,
  type DragEvent as ReactDragEvent,
  type ReactElement,
  type ReactNode,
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
import {
  type Editor,
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
} from '../../react';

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

const BaseReactDnd = toReactPlugin(BaseDndPlugin);

type ExtensibleDndPlugin = ReactPluginHandle<typeof BaseDndPlugin> & {
  readonly extend: (
    ext:
      | ReactPluginConfigOptions
      | ((ctx: Record<string, unknown>) => ReactPluginConfigOptions)
  ) => ExtensibleDndPlugin;
};

const wrapExtend = (
  handle: ReactPluginHandle<typeof BaseDndPlugin>
): ExtensibleDndPlugin =>
  Object.freeze({
    ...handle,
    __configured: true as const,
    extend: (
      ext:
        | ReactPluginConfigOptions
        | ((ctx: Record<string, unknown>) => ReactPluginConfigOptions)
    ) => {
      const next =
        typeof ext === 'function'
          ? handle
          : (handle.extend(ext) as unknown as ReactPluginHandle<
              typeof BaseDndPlugin
            >);
      return wrapExtend(next);
    },
    handle: handle.base,
    options: Object.freeze({}),
  }) as unknown as ExtensibleDndPlugin;

export const DndPlugin: ExtensibleDndPlugin = wrapExtend(BaseReactDnd);

export type DndDefinition = typeof DndPlugin;

const ExternalDropContext = createContext<ExternalDropHandler | null>(null);

export function DndExternalDropProvider({
  children,
  handler,
  onDrop,
}: {
  readonly children: ReactNode;
  readonly handler?: ExternalDropHandler | null;
  readonly onDrop?: ExternalDropHandler | null;
}): ReactElement {
  return React.createElement(
    ExternalDropContext.Provider,
    { value: handler ?? onDrop ?? null },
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
  if (typeof editorOrUrl === 'string') {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(editorOrUrl);
      return true;
    }
    return false;
  }

  const win = typeof window !== 'undefined' ? window : null;
  const persistedId =
    element && typeof element.id === 'string' && element.id ? element.id : null;
  const url =
    persistedId && win && options?.fallbackUrl
      ? options.fallbackUrl(persistedId, win)
      : null;
  const copied =
    url !== null &&
    Boolean(
      await win?.navigator.clipboard?.writeText(url).then(
        () => true,
        () => false
      )
    );
  options?.onResult?.({ copied, url });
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

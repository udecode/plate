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
  allBlocks,
  allowsTransfer,
  byId,
  copySlice,
  definePlugin,
  type Editor,
  type ElementNode,
  elementOf,
  getPluginViewStore,
  hasPlugin,
  type NodeKey,
  type Plugin,
  pluginStoreFacet,
  provide,
  span,
  widthOf,
} from '../../../core';
import {
  domEvents,
  getEditableElement,
  mountedOf,
  resolveDOMNode,
  resolveWindow,
  writeDataTransferFragment,
} from '../../../dom';
import {
  DndPlugin as CoreDndPlugin,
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
import { useOptionalEditor } from '../../../react/context';
import {
  type DropIndicator,
  readDropIndicator,
  setDropIndicator,
  useDropIndicator,
} from './drop-indicator';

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
  useDropIndicator,
};

/** Target edge when dropping an external item onto an editor block. */
export interface DOMDropEdge {
  readonly key: NodeKey | null;
  readonly position: 'after' | 'before';
  readonly root?: string;
}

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

/** View-scoped state exposed on `DndPlugin`. */
export type DndViewState = {
  activeEdgeDrop: ActiveEdgeDrop | null;
  externalDrop: ExternalDropHandler | null;
  getBlockUrl: ((element: ElementNode) => string | null) | null;
  indicator: DndDropIndicatorLine | null;
};

/** Viewport geometry of the rendered drop indicator bar. */
export interface DndDropIndicatorLine {
  readonly height: number;
  readonly left: number;
  readonly orientation: 'horizontal' | 'vertical';
  readonly top: number;
  readonly width: number;
}

/** Snapshot returned by `useDndDropIndicator`. */
export interface DndDropIndicatorState {
  readonly active: boolean;
  readonly activeEdgeDrop: ActiveEdgeDrop | null;
  readonly indicator: DndDropIndicatorLine | null;
  readonly win: Window | null;
}

const ExternalDropContext = createContext<ExternalDropHandler | null>(null);
const EXTERNAL_DROP_HANDLERS = new WeakMap<Editor, ExternalDropHandler>();
const INDICATOR_LISTENERS = new WeakMap<Editor, Set<() => void>>();

function notifyIndicator(editor: Editor): void {
  const listeners = INDICATOR_LISTENERS.get(editor);
  if (listeners) {
    for (const fn of [...listeners]) fn();
  }
}

/** Updates the active drop indicator line for `editor`. */
export function setDndDropIndicatorState(
  editor: Editor,
  indicator: DndDropIndicatorLine | null,
  activeEdgeDrop: ActiveEdgeDrop | null = null
): void {
  if (!hasPlugin(editor, DndPlugin)) return;
  getPluginViewStore(editor, DndPlugin).set({ activeEdgeDrop, indicator });
  notifyIndicator(editor);
}

function resolveDropEdgeFromPointer(
  editor: Editor,
  clientY: number,
  root?: string
): DOMDropEdge {
  const blocks = allBlocks(editor, root);
  for (const block of blocks) {
    const el = resolveDOMNode(editor, block.key);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    const mid = rect.top + rect.height / 2;
    if (clientY <= mid) {
      return { key: block.key, position: 'before', root };
    }
  }
  const last = blocks.at(-1);
  return { key: last?.key ?? null, position: 'after', root };
}

function detectEdgeDropSide(
  host: HTMLElement,
  clientX: number,
  sides: readonly ExternalDropEdge[]
): ExternalDropEdge | null {
  const rect = host.getBoundingClientRect();
  const threshold = Math.min(48, rect.width * 0.15);
  if (sides.includes('left') && clientX - rect.left <= threshold) return 'left';
  if (sides.includes('right') && rect.right - clientX <= threshold) {
    return 'right';
  }
  return null;
}

const carriesExternalFiles = (
  dataTransfer: DataTransfer | null | undefined
): boolean =>
  Boolean(dataTransfer && Array.from(dataTransfer.types).includes('Files'));

const isInsideBoardHost = (
  target: EventTarget | null,
  host: HTMLElement
): boolean => {
  if (!(target instanceof Element)) return false;
  const board = target.closest('[data-board]');
  return Boolean(board && host.contains(board));
};

/** Opt-in plugin handling external drops via Wave 2A `domEvents`. */
export function externalDrop(): Plugin {
  return domEvents({
    dragenter: ({ editor, event, mounted }) => {
      const handler = getEditorExternalDropHandler(editor);
      if (editor.readOnly || !event.dataTransfer) {
        return false;
      }
      if (!handler) {
        if (
          hasPlugin(editor, 'upload') &&
          carriesExternalFiles(event.dataTransfer) &&
          isInsideBoardHost(event.target, mounted.host)
        ) {
          setDropIndicator(editor, null);
          setDndDropIndicatorState(editor, null, null);
        }
        return false;
      }
      if (!handler.canDrop(event.dataTransfer)) return false;
      // native-override: accept dragenter for registered external drop handlers
      event.preventDefault();
      return true;
    },
    dragleave: ({ editor, event, mounted }) => {
      if (
        event.relatedTarget instanceof Node &&
        mounted.host.contains(event.relatedTarget)
      ) {
        return false;
      }
      setDropIndicator(editor, null);
      setDndDropIndicatorState(editor, null, null);
      return false;
    },
    dragover: ({ editor, event, mounted }) => {
      const handler = getEditorExternalDropHandler(editor);
      if (editor.readOnly || !event.dataTransfer) {
        return false;
      }
      if (!handler) {
        if (
          !hasPlugin(editor, 'upload') ||
          !carriesExternalFiles(event.dataTransfer)
        ) {
          return false;
        }
        if (
          event.defaultPrevented ||
          isInsideBoardHost(event.target, mounted.host)
        ) {
          setDropIndicator(editor, null);
          setDndDropIndicatorState(editor, null, null);
          return false;
        }
        if (!allowsTransfer(editor, 'drop', null)) return false;
        // native-override: paint drop indicator for external file dragover when UploadPlugin is installed
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        const target = resolveDropEdgeFromPointer(
          editor,
          event.clientY,
          mounted.root
        );
        const targetEl = target.key ? resolveDOMNode(editor, target.key) : null;
        const rect = targetEl?.getBoundingClientRect() ?? null;
        const top = rect
          ? target.position === 'before'
            ? rect.top
            : rect.bottom
          : mounted.host.getBoundingClientRect().top;
        const hostRect = mounted.host.getBoundingClientRect();
        const line: DndDropIndicatorLine = {
          height: 2,
          left: rect?.left ?? hostRect.left,
          orientation: 'horizontal',
          top,
          width: rect?.width ?? hostRect.width,
        };
        setDropIndicator(editor, {
          key: target.key,
          position: target.position,
          rect: line,
          root: mounted.root,
        });
        setDndDropIndicatorState(editor, line, null);
        return true;
      }
      if (!handler.canDrop(event.dataTransfer)) return false;
      if (!allowsTransfer(editor, 'drop', null)) return false;
      // native-override: allow external drop target and paint drop indicator during dragover
      event.preventDefault();

      const edgeCfg = handler.edgeDrop;
      const sides = edgeCfg?.sides ?? [];
      const side =
        edgeCfg && sides.length > 0
          ? detectEdgeDropSide(mounted.host, event.clientX, sides)
          : null;
      if (
        side &&
        edgeCfg &&
        (!edgeCfg.canDrop || edgeCfg.canDrop(event.dataTransfer, side))
      ) {
        const hostRect = mounted.host.getBoundingClientRect();
        const rect: DndDropRect = {
          height: hostRect.height,
          left: side === 'left' ? hostRect.left : hostRect.right - 4,
          top: hostRect.top,
          width: 4,
        };
        setDndDropIndicatorState(editor, null, {
          label: edgeCfg.label,
          rect,
          side,
        });
        return true;
      }

      const target = resolveDropEdgeFromPointer(
        editor,
        event.clientY,
        mounted.root
      );
      const targetEl = target.key ? resolveDOMNode(editor, target.key) : null;
      const rect = targetEl?.getBoundingClientRect() ?? null;
      const top = rect
        ? target.position === 'before'
          ? rect.top
          : rect.bottom
        : mounted.host.getBoundingClientRect().top;
      const hostRect = mounted.host.getBoundingClientRect();
      const line: DndDropIndicatorLine = {
        height: 2,
        left: rect?.left ?? hostRect.left,
        orientation: 'horizontal',
        top,
        width: rect?.width ?? hostRect.width,
      };
      setDropIndicator(editor, {
        key: target.key,
        position: target.position,
        rect: line,
        root: mounted.root,
      });
      setDndDropIndicatorState(editor, line, null);
      return true;
    },
    drop: ({ editor, event, mounted }) => {
      const handler = getEditorExternalDropHandler(editor);
      if (editor.readOnly || !event.dataTransfer) {
        return false;
      }
      if (!handler) {
        if (
          hasPlugin(editor, 'upload') &&
          carriesExternalFiles(event.dataTransfer)
        ) {
          setDropIndicator(editor, null);
          setDndDropIndicatorState(editor, null, null);
        }
        return false;
      }
      if (!handler.canDrop(event.dataTransfer)) return false;
      if (!allowsTransfer(editor, 'drop', null)) {
        setDropIndicator(editor, null);
        setDndDropIndicatorState(editor, null, null);
        return false;
      }
      // native-override: custom external drop handler consumes the drop payload
      event.preventDefault();
      setDropIndicator(editor, null);
      setDndDropIndicatorState(editor, null, null);

      const edgeCfg = handler.edgeDrop;
      const sides = edgeCfg?.sides ?? [];
      const side =
        edgeCfg && sides.length > 0
          ? detectEdgeDropSide(mounted.host, event.clientX, sides)
          : null;
      if (
        side &&
        edgeCfg &&
        (!edgeCfg.canDrop || edgeCfg.canDrop(event.dataTransfer, side))
      ) {
        edgeCfg.onDrop({
          dataTransfer: event.dataTransfer,
          editor,
          event,
          side,
        });
        return true;
      }

      const target = resolveDropEdgeFromPointer(
        editor,
        event.clientY,
        mounted.root
      );
      handler.onDrop({
        dataTransfer: event.dataTransfer,
        editor,
        event,
        target,
      });
      return true;
    },
  });
}

/** React DndPlugin extending CoreDndPlugin with view-scoped external drop and indicator state. */
export const DndPlugin = definePlugin({
  build: () => [
    provide(pluginStoreFacet, {
      initialViewState: (): DndViewState => ({
        activeEdgeDrop: null,
        externalDrop: null,
        getBlockUrl: null,
        indicator: null,
      }),
      key: CoreDndPlugin.key,
    }),
    externalDrop(),
  ],
  key: CoreDndPlugin.key,
  requires: [CoreDndPlugin],
});

/** Plugin handle type for the React drag-and-drop plugin. */
export type DndDefinition = typeof DndPlugin;

/** Returns the external drop handler registered in the nearest `DndExternalDropProvider`. */
export function useExternalDropHandler(): ExternalDropHandler | null {
  return useContext(ExternalDropContext);
}

/** Resolves the active external drop handler attached to `editor`. */
export function getEditorExternalDropHandler(
  editor: Editor
): ExternalDropHandler | null {
  if (hasPlugin(editor, DndPlugin)) {
    const fromStore = getPluginViewStore(editor, DndPlugin).get('externalDrop');
    if (fromStore) return fromStore;
  }
  return EXTERNAL_DROP_HANDLERS.get(editor) ?? null;
}

/** Registers an external drop handler for the nearest editor scope. */
export function DndExternalDropProvider({
  children,
  handler,
}: {
  readonly children: ReactNode;
  readonly handler: ExternalDropHandler | null;
}): ReactElement {
  const editor = useOptionalEditor();
  useEffect(() => {
    if (!editor) return undefined;
    if (handler) {
      EXTERNAL_DROP_HANDLERS.set(editor, handler);
    } else {
      EXTERNAL_DROP_HANDLERS.delete(editor);
    }
    if (hasPlugin(editor, DndPlugin)) {
      getPluginViewStore(editor, DndPlugin).set({ externalDrop: handler });
    }
    return () => {
      if (EXTERNAL_DROP_HANDLERS.get(editor) === handler) {
        EXTERNAL_DROP_HANDLERS.delete(editor);
      }
      if (
        hasPlugin(editor, DndPlugin) &&
        getPluginViewStore(editor, DndPlugin).get('externalDrop') === handler
      ) {
        getPluginViewStore(editor, DndPlugin).set({ externalDrop: null });
      }
    };
  }, [editor, handler]);

  return React.createElement(
    ExternalDropContext.Provider,
    { value: handler },
    children
  );
}

/** Subscribes to the active drop indicator line and edge-drop state for the editor. */
export function useDndDropIndicator(): DndDropIndicatorState {
  const editor = useOptionalEditor();
  const store =
    editor && hasPlugin(editor, DndPlugin)
      ? getPluginViewStore(editor, DndPlugin)
      : null;
  const viewSnapshot = useSyncExternalStore(
    (cb) => (store ? store.subscribe(cb) : () => {}),
    () => (store ? store.get() : null),
    () => null
  );
  const indicator = viewSnapshot?.indicator ?? null;
  const activeEdgeDrop = viewSnapshot?.activeEdgeDrop ?? null;
  const domIndicator = useDropIndicator(editor);
  const resolvedIndicator: DndDropIndicatorLine | null =
    indicator ??
    (domIndicator?.rect
      ? {
          height: domIndicator.rect.height,
          left: domIndicator.rect.left,
          orientation: 'horizontal',
          top: domIndicator.rect.top,
          width: domIndicator.rect.width,
        }
      : null);

  const hasResolvedIndicator = Boolean(resolvedIndicator);

  useEffect(() => {
    if (!editor || !hasResolvedIndicator) return undefined;
    const win = resolveWindow(editor);
    const doc = win?.document;
    if (!doc) return undefined;
    const clearOnBoardDrag = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-board]')
      ) {
        setDropIndicator(editor, null);
        setDndDropIndicatorState(editor, null, null);
      }
    };
    doc.addEventListener('dragenter', clearOnBoardDrag, true);
    doc.addEventListener('dragover', clearOnBoardDrag, true);
    doc.addEventListener('drop', clearOnBoardDrag, true);
    return () => {
      doc.removeEventListener('dragenter', clearOnBoardDrag, true);
      doc.removeEventListener('dragover', clearOnBoardDrag, true);
      doc.removeEventListener('drop', clearOnBoardDrag, true);
    };
  }, [editor, hasResolvedIndicator]);

  return {
    active: Boolean(resolvedIndicator || activeEdgeDrop),
    activeEdgeDrop,
    indicator: resolvedIndicator,
    win: editor ? resolveWindow(editor) : null,
  };
}

/** Copies a deep link to a block (or an explicit URL) to the clipboard. */
export async function copyBlockLink(
  editor: Editor,
  element: ElementNode
): Promise<CopyBlockLinkResult>;
export async function copyBlockLink(url: string): Promise<boolean>;
export async function copyBlockLink(
  editorOrUrl: Editor | string,
  element?: ElementNode
): Promise<CopyBlockLinkResult | boolean> {
  if (typeof editorOrUrl === 'string') {
    try {
      await navigator.clipboard?.writeText(editorOrUrl);
      return true;
    } catch {
      return false;
    }
  }
  const editor = editorOrUrl;
  const customUrl =
    element && hasPlugin(editor, DndPlugin)
      ? getPluginViewStore(editor, DndPlugin).get('getBlockUrl')?.(element)
      : null;
  const win = resolveWindow(editor);
  const id = typeof element?.id === 'string' ? element.id : null;
  const url =
    customUrl ??
    (win && id
      ? `${win.location.origin}${win.location.pathname}${win.location.search}#${encodeURIComponent(id)}`
      : null);
  if (!url) {
    return { copied: false, url: null };
  }
  let copied = false;
  try {
    await win?.navigator.clipboard?.writeText(url);
    copied = true;
  } catch {
    copied = false;
  }
  return { copied, url };
}

/** Reads the vertical offset from a block wrapper to its first visual text line for drag handle alignment. */
export function readDndGutterTop(
  editor: Editor,
  element: ElementNode,
  wrapperEl?: HTMLElement | null
): number;
export function readDndGutterTop(el: HTMLElement | null): number;
export function readDndGutterTop(
  first: Editor | HTMLElement | null,
  element?: ElementNode,
  wrapperEl?: HTMLElement | null
): number {
  let target: HTMLElement | null = null;
  if (first instanceof HTMLElement) {
    target = first;
  } else if (wrapperEl) {
    target = wrapperEl;
  } else if (first && element?.id) {
    const key = byId(first, element.id);
    if (key) target = resolveDOMNode(first, key);
  }
  if (!target) return 0;
  const style = target.ownerDocument.defaultView?.getComputedStyle(target);
  const padTop = style ? Number.parseFloat(style.paddingTop) || 0 : 0;
  return Math.max(0, Math.round(padTop));
}

/** Options for starting a native HTML5 block drag operation. */
export type StartNativeBlockDragOptions = Readonly<{
  ghostLabel?: string;
  key?: NodeKey;
  root?: string;
}>;

/** Initiates a native HTML5 drag carrying the serialized Plate slice for a block. */
export function startNativeBlockDrag(
  editor: Editor,
  event: DragEvent | ReactDragEvent<HTMLElement>,
  element: ElementNode,
  options?: StartNativeBlockDragOptions
): boolean {
  const dt = event.dataTransfer;
  if (!dt || editor.readOnly) return false;
  const key =
    options?.key ??
    (typeof element.id === 'string'
      ? byId(editor, element.id, options?.root)
      : null);
  const block = key ? elementOf(editor, key) : null;
  if (!block) return false;
  const range = span(
    block.at,
    block.at + widthOf(editor.state, block.node),
    block.root
  );
  if (!allowsTransfer(editor, 'move', range)) return false;
  const slice = copySlice(editor, range);
  writeDataTransferFragment(editor, dt, slice);
  dt.effectAllowed = 'move';
  return true;
}

/** Visual options for attaching a drag preview ghost element. */
export interface ExternalDragGhostOptions {
  readonly className?: string;
  readonly label?: string;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

/** Attaches a lightweight drag preview ghost element to a native DataTransfer. */
export function setExternalDragGhost(
  dataTransfer: DataTransfer,
  element: HTMLElement | null,
  options?: ExternalDragGhostOptions
): void {
  if (!element || typeof dataTransfer.setDragImage !== 'function') return;
  dataTransfer.setDragImage(
    element,
    options?.offsetX ?? 12,
    options?.offsetY ?? 12
  );
}

/** Reads the active drop indicator geometry for `editor`, if any. */
export const readActiveDndIndicator = (editor: Editor): DropIndicator | null =>
  readDropIndicator(editor);

/** Subscribes to the mounted editable DOM element for the nearest editor scope. */
export function useDndEditableElement(): HTMLElement | null {
  const editor = useOptionalEditor();
  return useSyncExternalStore(
    (cb) => (editor ? editor.subscribe(cb) : () => {}),
    () =>
      editor ? (mountedOf(editor)?.host ?? getEditableElement(editor)) : null,
    () => null
  );
}

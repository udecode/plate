import * as React from 'react';

import {
  type ContentSlice,
  createEditorView,
  type Descendant,
  type Element,
  ElementApi,
  type Node,
  type NodeKey,
  PathApi,
  PLUGINS,
  type PluginTransaction,
  SelectionApi,
} from '../../../core';
import {
  getPluginContributions,
  getViewPresentation,
  hasNonWritableAt,
  hasNonWritableContributors,
  isDocumentView,
  nonWritableRoot,
  readAuthoredView,
  subscribeEditorViewState,
} from '../../../facade';
import {
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  BaseBoardTextPlugin,
  type BoardMemberEntry,
  type BoardPlace,
  type BoardRestackDirection,
} from '../../../features/board/lib';
import { shapeIdOf } from '../../../features/board/lib/boardCopy.internal';
import { frameTakes } from '../../../features/board/lib/boardFrame.internal';
import { lendBoardHeights } from '../../../features/board/lib/boardHeights.internal';
import { keepsBoardRatio } from '../../../features/board/lib/boardRatio.internal';
import {
  BOARD_SHAPES_SLOT,
  shapeSelectionMode,
} from '../../../features/board/lib/boardShape.internal';
import { boardTypesOf } from '../../../features/board/lib/boardTypes.internal';
import { getCompiledPlateModelBinding } from '../../../internal/plugin/compilePlateModel';
import type { BasePluginInput } from '../../../lib';
import {
  type Editor,
  type EditorHistoryController,
  HistoryPlugin,
} from '../../core';
import { type BoardCamera, createBoardCamera } from './boardCamera.internal';
import { attachBoardClipboard } from './boardClipboard.internal';
import { attachBoardGestures } from './boardGesture.internal';
import {
  type BoardBox,
  type BoardCorner,
  type BoardIndex,
  type BoardShapeLayout,
  createBoardIndex,
} from './boardIndex.internal';
import { attachBoardKeys, takeTextTab } from './boardKeys.internal';
import { createBoardLanding, FILE_DRAG_EVENTS } from './boardLanding.internal';
import {
  type BoardShownStyles,
  type BoardStyle,
  createBoardStyleView,
  sameBoardValue,
} from './boardStyleView.internal';
import { createBoardTextFit } from './boardTextFit.internal';
import {
  type BoardMessages,
  type BoardVoice,
  createBoardVoice,
} from './boardVoice.internal';
import { attachBoardWindow } from './boardWindow.internal';

export type { BoardCamera } from './boardCamera.internal';
export type { BoardArrowPath, BoardShapeLayout } from './boardIndex.internal';
export type {
  BoardShownStyle,
  BoardShownStyles,
  BoardStyle,
} from './boardStyleView.internal';

/**
 * What a press on the board does: `hand` pans the view on a drag that starts
 * anywhere on the board, shapes included, and never selects, moves or edits.
 * Its press moves focus to the board unless focus is in the text of a shape on
 * this board, so a note being edited keeps its edit. `arrow` draws an arrow
 * from the press to the release, and `pen` draws a line along the drag, or a
 * dot at a click, and stays the tool after it draws. `eraser` marks every note,
 * shape, arrow and pen line a click or drag passes over, but never a frame, and
 * removes them as one undo step on release, and stays the tool. A marked shape
 * shows `data-erasing`. `frame`, `geo`, `note` and `text` draw a frame, a
 * shape of the next style's geo kind, a note or free text over a drag, or add
 * one of the tool's default size at a click, over empty board or over other
 * shapes. Clicking with `text` adds auto-sized free text and begins editing
 * it, while dragging with `text` adds fixed-width free text and begins editing
 * it. During the drag Shift keeps the sides equal and Alt centers the box on
 * the press point. `select` acts on an empty part of the board, which includes
 * the inside of a frame: it selects the shapes a mouse or pen drag's box holds
 * wholly, adding them to the selection with Shift, and pans on a touch drag.
 * Double-clicking empty board with `select` adds auto-sized free text at that
 * point and begins editing it.
 */
export type BoardTool =
  | 'arrow'
  | 'eraser'
  | 'frame'
  | 'geo'
  | 'hand'
  | 'note'
  | 'pen'
  | 'select'
  | 'text';

export type BoardPlaceTool = Extract<
  BoardTool,
  'frame' | 'geo' | 'note' | 'text'
>;

/**
 * One mounted view's state. It lives in the view and never in the document, so
 * two views of one board each keep their own camera, tool and next style.
 */
export type BoardViewState = Readonly<{
  camera: BoardCamera;
  /** The style the next shape this view adds gets, merged from every pick. */
  nextStyle: BoardStyle;
  /**
   * Each style a pick would set, with the value its targets share, or `mixed`
   * when they differ. With the select tool the targets are the selected shapes
   * and the shape whose text is being edited; with a drawing tool, the next
   * shape, which shows its next style or its kind's default. A style no
   * target takes is absent, so the select tool with nothing to style shows
   * none. The object stays the same until a target, the tool or the next
   * style changes.
   */
  styles: BoardShownStyles;
  /**
   * The selected shapes of this view's board in stored order, each with its
   * node as this view shows it, or none when the selection holds no shape of
   * this board. The array stays the same until the selection or a listed shape
   * changes.
   */
  selectedShapes: readonly BoardMemberEntry[];
  /**
   * Whether the board lands picture files from `upload`, a paste or a drop,
   * which needs a view that can write, the upload plugin, and an image shape
   * that holds both the upload draft and the image element.
   */
  takesPictureFiles: boolean;
  tool: BoardTool;
  /**
   * Whether the note, text, shape, frame and arrow tools stay picked after
   * they add a shape. Off when the view mounts, kept per view and never
   * stored. The pen and eraser stay picked either way.
   */
  toolLocked: boolean;
  /** Whether the view can write: false when it is read-only, a preview, or locked. */
  writable: boolean;
}>;

/** How `exportPicture` draws the board. */
export type BoardPictureOptions = Readonly<{
  /** `png` draws pixels, and `svg` keeps the shapes as markup. */
  format: 'png' | 'svg';
  /**
   * The static plugins that draw each shape and its content, as
   * `renderStaticHtml`'s `presentation` takes them, or a promise of them, such
   * as a dynamic import. The export reads the selection before it waits for
   * the promise.
   */
  kit: Promise<readonly BasePluginInput[]> | readonly BasePluginInput[];
}>;

/**
 * Something the picture shows differently from the board. `content-undrawn`
 * means the kit has no static drawing for some content, `downscaled` that the
 * PNG is the SVG drawn at less than twice its size, and `font-missing` that a
 * font the text uses could not be read. `image-unreadable` means an image in
 * `shapeId` could not be read and draws as a gray box, or stays a web link in
 * an SVG, and `shape-undrawn` that the kit draws no shape for `shapeId`, so a
 * gray box stands in for it.
 */
export type BoardPictureWarning =
  | Readonly<{ code: 'content-undrawn' | 'downscaled' | 'font-missing' }>
  | Readonly<{ code: 'image-unreadable' | 'shape-undrawn'; shapeId: string }>;

/** A picture of the board, with its size in pixels and what it could not show. */
export type BoardPicture = Readonly<{
  blob: Blob;
  height: number;
  warnings: readonly BoardPictureWarning[];
  width: number;
}>;

export type BoardViewActions = Readonly<{
  /**
   * Draw the board as a picture with `kit`. With shapes selected when it is
   * called, it draws only those and the members of each selected frame. The
   * PNG is the SVG drawn at twice its size, or smaller when that passes 16,384
   * px a side or 16,777,216 px in all. It resolves null when there is nothing
   * to draw, such as on an empty board. It rejects when the board surface is
   * not on the page, or leaves it before the picture is drawn. It loads its
   * drawing code on the first call.
   */
  exportPicture: (options: BoardPictureOptions) => Promise<BoardPicture | null>;
  /** Move the camera so every shape is in view, at most at full size, and clear of the toolbar when the board has room. A focused board says the new zoom when it changes. */
  fit: () => void;
  /** Move focus to the board and keep its selection, such as after a toolbar menu closes. A shape whose text is being edited ends its edit and stays selected. */
  focus: () => void;
  /** Remove the frame `id` and keep its shapes where they are, as one undo step. */
  removeFrame: (id: string) => void;
  /** Zoom to 100 percent around the view's center, as Shift+0 does. A focused board says the new zoom when it changes. */
  resetZoom: () => void;
  /**
   * Merge `style` into the style the next added shape gets. With the select
   * tool, also write each of its styles to every selected shape that takes it
   * and to the shape whose text is being edited, as one undo step that keeps
   * the caret and the edit. A drawing tool's pick styles only the next shape.
   * It skips a value outside the board's values for a style, such as an
   * opacity outside 0.1 to 1. A non-writable view changes nothing.
   */
  setStyle: (style: BoardStyle) => void;
  setTool: (tool: BoardTool) => void;
  /**
   * Turn the tool lock on or off, as Q does. It changes neither the tool nor
   * the selection, and the focused view says `toolLock` when it changes.
   */
  setToolLocked: (locked: boolean) => void;
  /**
   * Upload each of `files` as an image shape, in a row centered on the view,
   * as one undo step, and select the shapes. The shapes land once the
   * pictures load. A landing that still waits lands nothing after another
   * landing starts, a key or press on the board, any paste, a document or
   * selection change, focus leaving the board, or the view turning read-only.
   * The upload plugin reports a file that is not a picture, and the pictures
   * beside it still land. An empty list changes nothing, and neither does a
   * view whose `takesPictureFiles` is false.
   */
  upload: (files: readonly File[]) => void;
  /** Zoom in to the next of 10, 25, 50, 100, 200, 400 and 800 percent around the view's center, as `+` does, and do nothing at 800. A focused board says the new zoom. */
  zoomIn: () => void;
  /** Zoom out to the next lower of 10, 25, 50, 100, 200, 400 and 800 percent around the view's center, as `-` does, and do nothing at 10. A focused board says the new zoom. */
  zoomOut: () => void;
}>;

export type BoardWrite =
  | Readonly<{
      kind: 'move';
      delta: BoardPlace;
      ids: readonly string[];
      merge?: boolean;
    }>
  | Readonly<{ kind: 'remove'; ids: readonly string[] }>
  | Readonly<{ kind: 'removeFrame'; id: string }>
  | Readonly<{ kind: 'resize'; id: string; rect: BoardBox }>
  | Readonly<{
      kind: 'restack';
      direction: BoardRestackDirection;
      ids: readonly string[];
    }>;

type BoardInteraction = Readonly<
  {
    cancel: () => void;
    follow?: () => void;
  } & (
    | { kind: 'connect'; startShape: () => string | undefined }
    | { kind: 'drag' | 'draw' }
    | { corner: () => BoardCorner; kind: 'resize'; shape: () => string }
    | { kind: 'pick'; cursor: () => string }
  )
>;

export type BoardViewCore = Readonly<{
  board: NodeKey;
  boardPointAt: (client: BoardPlace) => BoardPlace;
  replaceInteraction: (interaction: BoardInteraction) => () => void;
  boardSelected: () => boolean;
  cancelInteraction: () => boolean;
  interactionKind: () => BoardInteraction['kind'] | undefined;
  isClipboardBridge: (node: globalThis.Node | null) => boolean;
  /** Unmark every shape the eraser marked, and return their ids. */
  clearErasing: () => readonly string[];
  viewCenter: () => BoardPlace;
  viewBox: () => BoardBox;
  commit: (change: BoardWrite) => void;
  edit: (key: NodeKey, edge?: 'end' | 'start') => void;
  editedShape: () => BoardShapeLayout | null;
  editor: Editor;
  fit: () => void;
  focusBoard: () => boolean;
  focusTarget: React.RefObject<HTMLDivElement | null>;
  hasLocks: () => boolean;
  inView: (layout: BoardShapeLayout) => boolean;
  index: BoardIndex;
  insertAndSelect: (
    insert: (tx: PluginTransaction) => string | undefined
  ) => boolean;
  deselectOnBoard: () => boolean;
  land: (slice: ContentSlice, place?: BoardPlace) => boolean;
  landPictureFiles: (
    files: readonly File[],
    point: BoardPlace,
    refused?: () => void
  ) => void;
  landPictures: (
    images: readonly Element[],
    point: BoardPlace,
    fallbackFiles?: readonly File[]
  ) => void;
  leaveBoard: (backward: boolean) => boolean;
  /** Mark the shapes `ids` as ones the eraser will remove. */
  markErasing: (ids: readonly string[]) => void;
  /** Unmark any erasing shapes for which `keep(id)` returns false. */
  pruneErasing: (keep: (id: string) => boolean) => void;
  measure: () => void;
  mounted: Editor;
  pan: (viewFraction: BoardPlace) => void;
  paste: (data: DataTransfer) => boolean;
  pasteNote: (data: DataTransfer, point: BoardPlace) => boolean;
  penStyle: () => BoardStyle;
  place: (
    tool: BoardPlaceTool,
    box: BoardBox,
    options: Readonly<{
      autoSize?: boolean;
      ephemeral?: boolean;
      style: BoardStyle;
      takesShapes?: boolean;
    }>
  ) => boolean;
  redo: () => void;
  resetZoom: () => void;
  reveal: (
    path: readonly number[],
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
  select: (keys: readonly NodeKey[]) => void;
  selectBoard: () => void;
  selectedShapes: () => BoardShapeLayout[];
  setCamera: (camera: BoardCamera) => void;
  setStyle: (style: BoardStyle) => void;
  setTool: (tool: BoardTool) => void;
  setToolLocked: (locked: boolean) => void;
  canRemove: (ids: readonly string[]) => boolean;
  shapeAt: (at: BoardPlace, except?: string) => BoardShapeLayout | undefined;
  shapeLocked: (key: NodeKey) => boolean;
  shapeWritable: (key: NodeKey) => boolean;
  shapesAlong: (from: BoardPlace, to: BoardPlace) => readonly string[];
  slice: (ids: readonly string[]) => ContentSlice | null;
  state: () => BoardViewState;
  styleFor: (type: string | undefined, style: BoardStyle) => BoardStyle;
  syncTextSize: (id: string) => void;
  takesPictureFiles: () => boolean;
  toggleSelected: (key: NodeKey) => void;
  undo: () => void;
  voice: Pick<
    BoardVoice,
    | 'aim'
    | 'connecting'
    | 'free'
    | 'hold'
    | 'pick'
    | 'picking'
    | 'quiet'
    | 'release'
    | 'repeatSelection'
    | 'resize'
    | 'resizing'
    | 'sayShape'
    | 'starting'
  >;
  writable: () => boolean;
  /**
   * Run `change` as one undo step when the view can write, and return its
   * result.
   */
  write: <T>(change: (tx: PluginTransaction) => T) => T | undefined;
  zoomIn: () => void;
  zoomLayer: () => HTMLElement | null;
  zoomOut: () => void;
}>;

const sameKeys = (a: ReadonlySet<NodeKey>, b: ReadonlySet<NodeKey>) =>
  a.size === b.size && [...a].every((key) => b.has(key));

const sameShapes = (
  next: readonly BoardMemberEntry[],
  previous: readonly BoardMemberEntry[]
) =>
  next.length === previous.length &&
  next.every(
    (entry, at) =>
      entry.node === previous[at].node && sameBoardValue(entry, previous[at])
  );

const subscribeTo = (listeners: Set<() => void>) => (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const SHAPES_EDITABLE = `[data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] [data-editor="true"][contenteditable="true"]`;

// Prepending a private layer keeps both rules below every host CSS layer and
// unlayered stylesheet, and keeps them paired so a strict style-src-elem CSP
// that blocks the sheet still leaves visible shapes and handles clickable.
const SHAPE_POINTER_EVENTS_RULE = `@layer board-shapes { :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { pointer-events: none; } :where([data-board-shape]) { pointer-events: auto; } }`;

const mountedPointerStyles = new WeakMap<
  Document | ShadowRoot,
  { count: number; style: HTMLStyleElement }
>();

const isDocumentRoot = (node: globalThis.Node): node is Document =>
  node.nodeType === 9;

const isShadowRootNode = (node: globalThis.Node): node is ShadowRoot =>
  node.nodeType === 11 && 'host' in node;

const mountPointerStyle = (host: HTMLElement) => {
  const root = host.getRootNode();
  const target = isDocumentRoot(root)
    ? root.head
    : isShadowRootNode(root)
      ? root
      : null;
  const key = isDocumentRoot(root) || isShadowRootNode(root) ? root : null;

  if (!target || !key) {
    const style = host.ownerDocument.createElement('style');

    style.setAttribute('data-board-pointer-events', '');
    style.textContent = SHAPE_POINTER_EVENTS_RULE;
    host.prepend(style);

    return () => {
      style.remove();
    };
  }

  let entry = mountedPointerStyles.get(key);

  if (!entry) {
    const style = host.ownerDocument.createElement('style');

    style.setAttribute('data-board-pointer-events', '');
    style.textContent = SHAPE_POINTER_EVENTS_RULE;
    target.prepend(style);
    entry = { count: 0, style };
    mountedPointerStyles.set(key, entry);
  } else if (!entry.style.isConnected) {
    target.prepend(entry.style);
  }
  entry.count += 1;

  return () => {
    entry.count -= 1;
    if (entry.count === 0) {
      entry.style.remove();
      mountedPointerStyles.delete(key);
    }
  };
};

const setShapeSelection = (tx: PluginTransaction, keys: readonly NodeKey[]) =>
  tx.selection.setNodes(keys, {
    mode: shapeSelectionMode(
      tx.schema,
      keys.flatMap((key) => tx.nodes.get(key)?.[0] ?? [])
    ),
  });

export const createBoardView = (
  editor: Editor,
  mounted: Editor,
  element: Element,
  initialMessages: BoardMessages,
  // The shapes root's editor reads the lock of the view that shows the
  // shapes, which can differ from the page's, and owns shape-root selections.
  shapes: Editor
) => {
  const keyOf = (node: Descendant) => editor.read((state) => state.key(node));
  const root =
    editor.read.schema.getElementContentRoots(element)[BOARD_SHAPES_SLOT] ?? '';
  const shownBoard = mounted.read((state) => state.key(element));
  const ownerBoard = editor.read.roots().find((entry) => entry.root === root)
    ?.owners[0];
  const board =
    ownerBoard &&
    (ownerBoard.root
      ? createEditorView(editor, { root: ownerBoard.root })
      : editor
    ).key(ownerBoard.path);

  if (!board) throw new Error('A board view needs its board in the editor.');

  const rootView = createEditorView(editor, { root });
  const boards = editor.plugin(BaseBoardPlugin);
  const shownBoards = mounted.plugin(BaseBoardPlugin);

  const viewWritable = () => {
    const authored = readAuthoredView(shapes);

    return (
      !shapes.read.view.isReadOnly() && !(authored && 'preview' in authored)
    );
  };

  const rootNonWritable = () => {
    if (!hasNonWritableContributors(editor)) return false;

    const rootPredicates = getPluginContributions(editor, nonWritableRoot);

    if (rootPredicates.some((predicate) => predicate(root, editor))) {
      return true;
    }

    return hasNonWritableAt(editor, board, { includeReadOnly: false });
  };

  const writable = () => viewWritable() && !rootNonWritable();

  const shapeLocked = (key: NodeKey) =>
    hasNonWritableContributors(editor) &&
    (rootNonWritable() ||
      hasNonWritableAt(editor, key, { includeReadOnly: false }));

  const shapeWritable = (key: NodeKey) => viewWritable() && !shapeLocked(key);

  const suggesting = () => {
    const authored = readAuthoredView(shapes);

    return !!authored && 'intent' in authored && authored.intent === 'propose';
  };

  const takesPictureFiles = () => {
    const image = editor.plugin(BaseBoardImagePlugin);
    const holds =
      (image.installed &&
        editor.read.schema.element(image.schema.type)?.content
          ?.allowedElementTypes) ||
      [];

    return (
      writable() &&
      [PLUGINS.upload, PLUGINS.image].every((name) => {
        const type = getCompiledPlateModelBinding(editor, name)?.elementType;

        return !!type && holds.includes(type);
      })
    );
  };

  let state: BoardViewState = {
    camera: { x: 0, y: 0, zoom: 1 },
    nextStyle: {},
    selectedShapes: [],
    styles: {},
    takesPictureFiles: takesPictureFiles(),
    tool: 'select',
    toolLocked: false,
    writable: writable(),
  };
  let penStyle: BoardStyle = {};
  const stateListeners = new Set<() => void>();
  const shapeListeners = new Map<string, Set<() => void>>();
  const everyShapeListeners = new Set<() => void>();
  const viewportListeners = new Set<() => void>();
  const erasing = new Set<string>();
  const erasingListeners = new Map<string, Set<() => void>>();
  const resizeListeners = new Map<string, Set<() => void>>();

  const listenTo =
    (listeners: Map<string, Set<() => void>>) =>
    (id: string, listener: () => void) => {
      const forId = listeners.get(id) ?? new Set();

      forId.add(listener);
      listeners.set(id, forId);

      return () => {
        forId.delete(listener);
        if (forId.size === 0) listeners.delete(id);
      };
    };

  const notifyErasing = (ids: Iterable<string>) => {
    for (const id of ids) {
      for (const listener of erasingListeners.get(id) ?? []) listener();
    }
  };

  const notifyResize = (id: string) => {
    for (const listener of resizeListeners.get(id) ?? []) listener();
  };

  const notifyShapes = (ids?: Iterable<string>) => {
    for (const listener of everyShapeListeners) listener();
    if (!ids) {
      for (const forId of shapeListeners.values()) {
        for (const listener of forId) listener();
      }

      return;
    }
    for (const id of ids) {
      for (const listener of shapeListeners.get(id) ?? []) listener();
    }
  };
  const subscribeShape = listenTo(shapeListeners);

  const types = boardTypesOf(editor);
  const toolShapes: Readonly<
    Partial<Record<BoardTool, () => string | undefined>>
  > = {
    arrow: types.arrow,
    frame: types.frame,
    geo: types.geo,
    note: types.note,
    pen: types.stroke,
    text: types.text,
  };

  const publish = (next: BoardViewState) => {
    state = next;
    for (const listener of stateListeners) listener();
  };

  let shownView = createEditorView(mounted, { root });
  let renderedKeyOf = new Map<NodeKey, NodeKey>();
  const index = createBoardIndex({
    children: () => shownView.read.children(),
    isEmpty: (block) => editor.read.nodes.isEmpty(block),
    keepsRatio: keepsBoardRatio(editor),
    members: () => {
      const shown = new Map(
        shownView.read
          .children()
          .map((node, at) => [
            ElementApi.isElement(node) ? shapeIdOf(node) : '',
            shownView.key([at]),
          ])
      );
      const entries = shownBoards.read
        .shapes(shownBoard)
        .filter(({ id }) => shown.has(id));

      renderedKeyOf = new Map(
        entries.flatMap(({ id, key }) => {
          const rendered = shown.get(id);

          return rendered ? [[key, rendered]] : [];
        })
      );

      return entries;
    },
    nodeOf: (key) => {
      const node = mounted.read.nodes.get(key)?.[0];

      return ElementApi.isElement(node) ? node : undefined;
    },
    previewCleared: (cleared) => textFit.previewCleared(cleared),
    takesText: ({ type }) =>
      editor.read.schema
        .element(type)
        ?.content?.allowedElementTypes.some((childType) => {
          const behavior = editor.read.schema.element(childType)?.behavior;

          return !!behavior && !behavior.object && !behavior.void;
        }) ?? false,
    types,
  });

  let shownVersion = 0;
  let mountedKeys: ReadonlySet<NodeKey> = new Set();
  const focusTarget = React.createRef<HTMLDivElement>();
  let pictureHost: HTMLDivElement | null = null;
  let gestures: ReturnType<typeof attachBoardGestures> | null = null;
  let clipboardBridgeCheck: (node: globalThis.Node | null) => boolean = () =>
    false;
  let interaction: BoardInteraction | null = null;
  let commits = 0;
  let lastMoveStep: unknown;
  let connected = false;
  let messages = initialMessages;
  let history: Pick<EditorHistoryController, 'redo' | 'undo'> | null = null;

  const cancelInteraction = () => {
    const held = interaction;

    if (!held) return false;
    const resizingId = held.kind === 'resize' ? held.shape() : undefined;

    interaction = null;
    held.cancel();
    if (resizingId) notifyResize(resizingId);

    return true;
  };

  const shownLayoutOf = (node: Node | undefined) =>
    ElementApi.isElement(node) ? index.byId(shapeIdOf(node)) : undefined;

  const selectedNodes = () =>
    editor.read.selection.nodeMode() ? editor.read.selection.nodes() : [];

  const selectedKeys = (): ReadonlySet<NodeKey> =>
    new Set(
      selectedNodes().flatMap(([node]) => shownLayoutOf(node)?.key ?? [])
    );

  const selectedShapes = (): BoardShapeLayout[] => {
    const keys = selectedKeys();

    return index.entries().flatMap((entry) => {
      const layout = keys.has(entry.key) && index.layout(entry.key);

      return layout ? [layout] : [];
    });
  };

  const editedKey = () => {
    const range = editor.read.selection();

    if (
      editor.read.selection.nodeMode() !== null ||
      range?.anchor.root !== root
    ) {
      return undefined;
    }

    return rootView.key([range.anchor.path[0]]);
  };

  const editedShape = () => {
    const key = editedKey();

    return (key && shownLayoutOf(editor.read.nodes.get(key)?.[0])) ?? null;
  };

  const write = <T>(
    change: (tx: PluginTransaction) => T,
    historyMode: 'merge' | 'new-batch' = 'new-batch'
  ) => {
    if (!writable()) return undefined;
    const hasHistory = mounted.plugin(HistoryPlugin).installed;

    return mounted.update((tx) => {
      if (hasHistory) {
        if (historyMode === 'merge') tx.history.merge();
        else tx.history.newBatch();
      }

      return change(tx);
    });
  };

  const styleView = createBoardStyleView({
    board,
    editedKey,
    editedShape,
    editor,
    geoType: types.geo,
    keyOf,
    mounted,
    selectedNodes,
    shapeWritable,
    writable,
    write,
  });

  const stylesOf = (target: BoardViewState) =>
    styleView.stylesOf({
      isSelect: target.tool === 'select',
      nextStyle: target.tool === 'pen' ? penStyle : target.nextStyle,
      nextType: toolShapes[target.tool]?.(),
      previous: state.styles,
      selectedShapes: target.selectedShapes,
    });

  const applyViewStyle = (style: BoardStyle) => {
    const valid = styleView.applyStyle(style, state.tool === 'select');

    if (!valid) return;
    if (state.tool === 'pen') {
      penStyle = { ...penStyle, ...valid };
      publish({ ...state, styles: stylesOf(state) });

      return;
    }

    const selected = state.tool === 'select' ? selectedShapes() : [];

    if (selected.length > 0 && selected.every((shape) => shape.ink)) {
      penStyle = { ...penStyle, ...valid };
    }
    setState({ nextStyle: { ...state.nextStyle, ...valid } });
  };

  const setState = (next: Partial<Omit<BoardViewState, 'styles'>>) => {
    const merged = { ...state, ...next };

    publish({ ...merged, styles: stylesOf(merged) });
  };

  const voice = createBoardVoice({
    editing: () => editedShape() !== null,
    editor,
    index,
    members: () => {
      index.update();

      return index.entries();
    },
    messages: () => messages,
    selectedShapes,
    surface: () => camera.surface(),
  });

  const camera = createBoardCamera({
    camera: () => state.camera,
    index,
    onAfterCamera: () => gestures?.follow(),
    onCamera: (nextCamera) => {
      publish({ ...state, camera: nextCamera });
    },
    onRefresh: (force) => refresh(force),
    onSettleCheck: () => textFit.requeuePendingConfirm(),
    onZoomChange: (percent) => voice.zoom(percent),
  });

  let viewport = { mountedKeys, reveal: camera.reveal };

  const refresh = (force = false) => {
    const shown = camera.viewBox();
    const found = new Set(
      index
        .search({
          maxX: shown.x + shown.width,
          maxY: shown.y + shown.height,
          minX: shown.x,
          minY: shown.y,
        })
        .flatMap((box) => renderedKeyOf.get(box.key) ?? [])
    );
    const next = camera.isAnimating()
      ? new Set([...mountedKeys, ...found])
      : found;

    if (!force && sameKeys(next, mountedKeys)) return;
    mountedKeys = next;
    viewport = { mountedKeys, reveal: camera.reveal };
    for (const listener of viewportListeners) listener();
  };

  const withShownNode = (entry: BoardMemberEntry) => {
    const node = mounted.read.nodes.get(entry.key)?.[0];

    return ElementApi.isElement(node) && node !== entry.node
      ? { ...entry, node }
      : entry;
  };

  const showSelection = () => {
    const keys = selectedKeys();
    const listed =
      keys.size === 0
        ? []
        : index
            .entries()
            .filter((entry) => keys.has(entry.key))
            .map(withShownNode);
    const selected = sameShapes(listed, state.selectedShapes)
      ? state.selectedShapes
      : listed;
    const canWrite = writable();
    const takesFiles = takesPictureFiles();
    const styles = stylesOf({ ...state, selectedShapes: selected });

    if (
      selected !== state.selectedShapes ||
      canWrite !== state.writable ||
      takesFiles !== state.takesPictureFiles ||
      styles !== state.styles
    ) {
      publish({
        ...state,
        selectedShapes: selected,
        styles,
        takesPictureFiles: takesFiles,
        writable: canWrite,
      });
    }
  };

  const focusRoot = () => {
    camera
      .surface()
      ?.querySelector<HTMLElement>(SHAPES_EDITABLE)
      ?.focus({ preventScroll: true });
  };

  const parentEditable = () =>
    camera
      .surface()
      ?.parentElement?.closest<HTMLElement>('[contenteditable="true"]');

  const focusDocument = () => {
    parentEditable()?.focus({ preventScroll: true });
  };

  const deselectOnBoard = () => {
    if (!focusTarget.current) return false;
    focusTarget.current.focus({ preventScroll: true });
    // Chrome and Firefox keep the editable's caret after focus leaves it.
    editor.api.dom.deselect();

    return true;
  };

  // A read-only root view rejects `.update()` even for selection-only changes;
  // writable views select through the shapes root view so node selections park there.
  const selectionEditor = () =>
    shapes.read.view.isReadOnly() ? editor : shapes;

  const selectIds = (ids: readonly string[]) => {
    const order = new Map(index.entries().map((entry, at) => [entry.id, at]));
    const sorted = ids.toSorted(
      (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
    );

    deselectOnBoard();
    selectionEditor().update((tx) =>
      setShapeSelection(
        tx,
        sorted.flatMap((id) => tx.unique.holder('shapeId', id)?.key ?? [])
      )
    );
  };

  const select = (keys: readonly NodeKey[]) =>
    selectIds(keys.flatMap((key) => index.layout(key)?.id ?? []));

  const focusBoard = () => {
    const edited = editedShape();

    if (edited) select([edited.key]);
    else focusTarget.current?.focus({ preventScroll: true });

    return !!focusTarget.current;
  };

  const textFit = createBoardTextFit({
    camera: () => state.camera,
    clearOfToolbar: camera.clearOfToolbar,
    deselectOnBoard,
    editedShape,
    editor,
    hasInteraction: () => interaction !== null,
    index,
    isAnimating: camera.isAnimating,
    isConnected: () => connected,
    measure: camera.measure,
    mounted,
    onLayoutChanged: (changed, allShapes) => {
      if (changed) shownVersion = index.version();
      notifyShapes(allShapes ? undefined : []);
      if (changed) {
        refresh();
        interaction?.follow?.();
        gestures?.follow();
      }
    },
    selectedShapes,
    setCamera: camera.setCamera,
    size: camera.size,
    suggesting,
    surface: camera.surface,
    writable,
  });

  const follow = () => {
    const rendered = renderedKeyOf;

    index.update();
    if (renderedKeyOf !== rendered) refresh();
    interaction?.follow?.();
    if (index.version() === shownVersion) return;
    shownVersion = index.version();
    notifyShapes();
    gestures?.follow();
  };

  const keyById = (id: string) => {
    if (!index.byId(id)) index.update();

    return index.byId(id)?.key;
  };

  const commit = (change: BoardWrite) => {
    const before = boards.read.shapes(board).length;
    const connectStart =
      interaction?.kind === 'connect' ? interaction.startShape() : undefined;

    if (
      change.kind === 'remove' &&
      connectStart !== undefined &&
      change.ids.includes(connectStart)
    ) {
      cancelInteraction();
    }
    if (change.kind === 'remove' || change.kind === 'removeFrame') {
      textFit.flushPendingConfirm();
    }

    const hasHistory = mounted.plugin(HistoryPlugin).installed;
    const merges =
      change.kind === 'move' &&
      Boolean(change.merge) &&
      hasHistory &&
      lastMoveStep !== undefined &&
      mounted.read.history().undos.at(-1) === lastMoveStep;
    const commitsBefore = commits;

    const written = write(
      (tx) => {
        const commands = tx.plugin(BaseBoardPlugin);

        if (change.kind === 'move') commands.move(change.ids, change.delta);
        else if (change.kind === 'remove') {
          commands.remove(change.ids);
          tx.selection.set(null);
        } else if (change.kind === 'removeFrame') {
          commands.removeFrame(change.id);
        } else if (change.kind === 'resize') {
          commands.resize(change.id, change.rect);
        } else commands.restack(change.ids, change.direction);

        return true;
      },
      merges ? 'merge' : 'new-batch'
    );

    if (change.kind === 'move') {
      lastMoveStep =
        written && hasHistory && commits - commitsBefore === 1
          ? mounted.read.history().undos.at(-1)
          : undefined;
    } else {
      lastMoveStep = undefined;
    }

    if (!written) return;
    if (change.kind === 'remove') deselectOnBoard();
    else if (change.kind === 'removeFrame') focusBoard();
    else return;
    voice.removed(before - boards.read.shapes(board).length);
  };

  const insertAndSelect = (
    insert: (tx: PluginTransaction) => string | undefined
  ) => {
    if (!writable()) return false;

    const id = write((tx) => {
      const written = insert(tx);
      const holder = written && tx.unique.holder('shapeId', written);

      if (holder) setShapeSelection(tx, [holder.key]);

      return written;
    });
    if (!id || !boards.read.shape(id)) return false;
    if (!state.toolLocked) setState({ tool: 'select' });
    selectIds([id]);

    return true;
  };

  const placeShape: BoardViewCore['place'] = (
    tool,
    box,
    { autoSize, ephemeral = false, style, takesShapes = false }
  ) => {
    if (tool === 'text') {
      if (!writable() || types.text() === undefined) return false;

      textFit.flushEphemeralText();

      const trackEphemeral = ephemeral && !suggesting();
      const id = write((tx) =>
        tx.plugin(BaseBoardTextPlugin).insert(
          {
            ...box,
            ...(autoSize !== undefined ? { autoSize } : {}),
            ...styleView.styleFor(types.text(), style),
          },
          { board }
        )
      );
      const created = id ? boards.read.shape(id) : undefined;

      if (!id || !created || created.kind !== 'shape') return false;
      if (!state.toolLocked) setState({ tool: 'select' });
      index.update();
      core.edit(created.key);
      if (trackEphemeral) textFit.trackEphemeralText(id, created.node);
      else textFit.clearEphemeralText();

      return true;
    }

    if (tool === 'frame' && takesShapes) {
      const at = {
        place: { x: box.x, y: box.y },
        size: { height: box.height, width: box.width },
      };

      index.update();
      if (
        !index.entries().some(
          (entry) =>
            entry.kind === 'shape' &&
            frameTakes(at, {
              ...entry,
              content: mounted.read.nodes.isContent(entry.node),
            })
        )
      ) {
        return false;
      }
    }

    return insertAndSelect((tx) => {
      if (tool === 'frame') {
        return tx.plugin(BaseBoardFramePlugin).insert(box, { board });
      }
      if (tool === 'note') {
        return tx
          .plugin(BaseBoardNotePlugin)
          .insert(
            { ...box, ...styleView.styleFor(types.note(), style) },
            { board }
          );
      }

      return tx
        .plugin(BaseBoardGeoPlugin)
        .insert(
          { ...box, ...styleView.styleFor(types.geo(), style) },
          { board }
        );
    });
  };

  const landing = createBoardLanding({
    board,
    boardPointAt: camera.boardPointAt,
    editedShape,
    editor,
    insertAndSelect,
    isClipboardBridge: (node) => clipboardBridgeCheck(node),
    measure: camera.measure,
    mounted,
    noteStyle: () => styleView.styleFor(types.note(), state.nextStyle),
    root,
    selectIds,
    selectedKeys: () => selectedShapes().map(({ key }) => key),
    setShapeSelection,
    shapes,
    shownView: () => shownView,
    surface: camera.surface,
    takesPictureFiles,
    writable,
    write,
  });

  const core: BoardViewCore = {
    board,
    boardPointAt: camera.boardPointAt,
    boardSelected: () => {
      const nodes = editor.read.selection.nodes();
      const range = editor.read.selection();

      if (nodes.length > 0) {
        return nodes.length === 1 && keyOf(nodes[0][0]) === board;
      }
      if (!range || !editor.read.selection.isCollapsed()) return false;

      const path = createEditorView(editor, {
        root: SelectionApi.root(range),
      }).read.nodes.path(board);

      return !!path && PathApi.isAncestor(path, range.anchor.path);
    },
    cancelInteraction,
    clearErasing: () => {
      const ids = [...erasing];

      erasing.clear();
      notifyErasing(ids);

      return ids;
    },
    commit,
    deselectOnBoard,
    edit: (key, edge = 'end') => {
      const id = index.layout(key)?.id;

      if (!id || !boards.read.shape(id)) return;
      focusRoot();
      selectionEditor().update((tx) => {
        const owned = tx.unique.holder('shapeId', id)?.key;
        const point =
          owned &&
          (edge === 'start' ? tx.points.start(owned) : tx.points.end(owned));

        if (point) tx.selection.set(point);
      });
    },
    editedShape,
    editor,
    fit: camera.fit,
    focusBoard,
    focusTarget,
    hasLocks: () => hasNonWritableContributors(editor),
    inView: camera.inView,
    index,
    insertAndSelect,
    interactionKind: () => interaction?.kind,
    isClipboardBridge: (node) => clipboardBridgeCheck(node),
    land: landing.land,
    landPictureFiles: landing.landPictureFiles,
    landPictures: landing.landPictures,
    leaveBoard: (backward) => {
      if (!viewWritable()) {
        editor.update((tx) => tx.selection.set(null));

        return false;
      }

      const path = editor.read.nodes.path(board);
      const point =
        path &&
        (backward
          ? editor.read.points.before(path)
          : editor.read.points.after(path));

      if (!point) return false;
      focusDocument();
      editor.update((tx) => tx.selection.set(point));

      return true;
    },
    markErasing: (ids) => {
      const added = ids.filter((id) => !erasing.has(id));

      for (const id of added) erasing.add(id);
      notifyErasing(added);
    },
    pruneErasing: (keep) => {
      const removed = [...erasing].filter((id) => !keep(id));

      if (removed.length === 0) return;
      for (const id of removed) erasing.delete(id);
      notifyErasing(removed);
    },
    measure: camera.measure,
    mounted,
    pan: camera.pan,
    paste: landing.paste,
    pasteNote: landing.pasteNote,
    penStyle: () => penStyle,
    place: placeShape,
    redo: () => {
      if (writable()) history?.redo();
    },
    replaceInteraction: (next) => {
      cancelInteraction();
      interaction = next;
      if (next.kind === 'resize') notifyResize(next.shape());

      return () => {
        if (interaction === next) {
          interaction = null;
          if (next.kind === 'resize') notifyResize(next.shape());
        }
      };
    },
    resetZoom: () => camera.zoomTo(1),
    reveal: camera.reveal,
    select,
    selectBoard: () => {
      if (viewWritable()) focusDocument();
      editor.update((tx) => tx.selection.setNodes([board], { mode: 'block' }));
    },
    selectedShapes,
    setCamera: camera.setCamera,
    setStyle: applyViewStyle,
    setTool: (tool) => {
      if (
        (interaction?.kind === 'connect' || interaction?.kind === 'draw') &&
        tool !== state.tool
      ) {
        cancelInteraction();
      }
      setState({ tool });
      voice.tool(tool);
    },
    setToolLocked: (locked) => {
      if (locked === state.toolLocked) return;
      setState({ toolLocked: locked });
      voice.toolLock(locked);
    },
    canRemove: (ids) => {
      if (!writable() || ids.length === 0) return false;
      const removing = new Set<string>();
      const keys = new Set<NodeKey>();

      for (const id of ids) {
        removing.add(id);
        for (const member of index.membersOf(id) ?? []) removing.add(member);
      }
      for (const id of removing) {
        const layout = index.byId(id);

        if (layout) keys.add(layout.key);
        for (const arrowKey of index.arrowsTo(id) ?? []) {
          keys.add(arrowKey);
        }
      }
      if (keys.size === 0) return false;
      if (!hasNonWritableContributors(editor)) return true;

      const paths = [...keys].flatMap((key) => {
        const entry = rootView.read.nodes.get(key);

        return entry ? [entry[1]] : [];
      });

      return (
        paths.length === keys.size &&
        paths.every(
          (path) =>
            !hasNonWritableAt(
              editor,
              {
                anchorPath: path,
                focusPath: path,
                kind: 'node',
                mode: 'block',
                paths: [path],
                root,
              },
              { includeReadOnly: false }
            )
        )
      );
    },
    shapeAt: (at, except) => index.shapeAt(at, state.camera.zoom, except),
    shapeLocked,
    shapeWritable,
    shapesAlong: (from, to) => index.shapesAlong(from, to, state.camera.zoom),
    slice: (ids) => boards.read.slice(ids),
    state: () => state,
    styleFor: styleView.styleFor,
    syncTextSize: textFit.syncTextSize,
    takesPictureFiles,
    toggleSelected: (key) => {
      const keys = selectedShapes().map((shape) => shape.key);

      select(
        keys.includes(key)
          ? keys.filter((held) => held !== key)
          : [...keys, key]
      );
    },
    undo: () => {
      if (writable()) history?.undo();
    },
    viewBox: camera.viewBox,
    viewCenter: camera.viewCenter,
    voice,
    writable,
    write,
    zoomIn: () => camera.zoomStep(1),
    zoomLayer: camera.zoomLayer,
    zoomOut: () => camera.zoomStep(-1),
  };

  const attach = (node: HTMLElement) => {
    const host = node.parentElement;

    if (!host) return undefined;
    camera.attach(host, node);

    const unmountPointerStyle = mountPointerStyle(host);
    const resizeObserver = new ResizeObserver(camera.measure);

    resizeObserver.observe(host);

    const onSelectionChange = () => {
      if (editedShape()) textFit.scheduleCaretPan();
    };
    const keys = attachBoardKeys(host, core);

    gestures = attachBoardGestures(host, core, keys.spaceHeld);

    const clipboard = attachBoardClipboard(host, core);
    const activeGestures = gestures;

    clipboardBridgeCheck = clipboard.ownsBridge;
    const detachWindow = attachBoardWindow({
      cancelDrag: keys.cancelDrag,
      disarmClipboardBridge: clipboard.disarmBridge,
      focusTarget: () => focusTarget.current,
      host,
      isBridgeRepeatKey: clipboard.isBridgeRepeatKey,
      onAncestorKeyDown: keys.onAncestorKeyDown,
      onBlur: keys.onBlur,
      onClick: activeGestures.onClick,
      onClipboard: clipboard.onClipboard,
      onClipboardKeyDown: clipboard.onClipboardKeyDown,
      onDoubleClick: activeGestures.onDoubleClick,
      onKeyDown: keys.onKeyDown,
      onKeyDownTrack: (event, target) => {
        activeGestures.onModifierKey(event);
        keys.onKeyDownTrack(event, target);
      },
      onKeyUp: (event, target) => {
        activeGestures.onModifierKey(event);
        keys.onKeyUp(event, target);
      },
      onPointerDown: keys.onPointerDown,
      ownsClipboardBridge: clipboard.ownsBridge,
    });

    host.addEventListener('wheel', camera.onWheel, { passive: false });
    host.ownerDocument.addEventListener('selectionchange', onSelectionChange);
    for (const type of FILE_DRAG_EVENTS) {
      host.addEventListener(type, landing.onFileDrag);
    }

    return () => {
      detachWindow();
      gestures?.detach();
      gestures = null;
      camera.detach();
      textFit.detach();
      unmountPointerStyle();
      resizeObserver.disconnect();
      host.removeEventListener('wheel', camera.onWheel);
      host.ownerDocument.removeEventListener(
        'selectionchange',
        onSelectionChange
      );
      for (const type of FILE_DRAG_EVENTS) {
        host.removeEventListener(type, landing.onFileDrag);
      }
      keys.detach();
      clipboard.detach();
      clipboardBridgeCheck = () => false;
      landing.cancel();
    };
  };

  index.update();
  shownVersion = index.version();
  refresh();

  const actions: BoardViewActions = {
    exportPicture: async ({ format, kit }) => {
      const selected = selectedShapes().map(({ id }) => id);
      const [{ drawBoardPicture }, plugins] = await Promise.all([
        import('./boardExport.internal'),
        kit,
      ]);

      return drawBoardPicture(view, selected, format, plugins);
    },
    fit: camera.fit,
    focus: () => {
      core.focusBoard();
    },
    removeFrame: (id) => commit({ id, kind: 'removeFrame' }),
    resetZoom: core.resetZoom,
    setStyle: applyViewStyle,
    setTool: core.setTool,
    setToolLocked: core.setToolLocked,
    upload: (files) => {
      if (takesPictureFiles()) {
        landing.landPictureFiles(files, camera.viewCenter());
      }
    },
    zoomIn: core.zoomIn,
    zoomOut: core.zoomOut,
  };

  const view = {
    actions,
    arrowPathOf: (id: string) => {
      const key = keyById(id);

      return key ? index.arrowPathOf(key) : undefined;
    },
    arrowType: types.arrow,
    attach,
    connect: () => {
      connected = true;
      let schema = editor.read.schema.identity();
      let wasWritable = writable();
      const unsubscribe = editor.subscribeCommit(({ changed }) => {
        if (!changed.hasAny('snapshot')) return;
        commits += 1;
        const reshaped =
          changed.hasAny('properties') ||
          changed.hasAny('structure') ||
          changed.hasAny('replace');
        const nextSchema = editor.read.schema.identity();
        const reschemed = nextSchema !== schema;

        schema = nextSchema;
        const nextWritable = writable();
        const writabilityChanged = nextWritable !== wasWritable;

        wasWritable = nextWritable;
        if (writabilityChanged) {
          lastMoveStep = undefined;
          gestures?.refuseWrites();
          if (!nextWritable) cancelInteraction();
          syncLending();
        } else if (reshaped && hasNonWritableContributors(editor)) {
          gestures?.refuseWrites();
          if (interaction?.kind === 'resize') {
            const layout = index.byId(interaction.shape());

            if (!layout || !shapeWritable(layout.key)) cancelInteraction();
          }
        }
        if (reshaped) follow();
        if (
          reshaped ||
          reschemed ||
          writabilityChanged ||
          changed.hasAny('selection') ||
          editor.read.selection.nodeMode()
        ) {
          showSelection();
        }
        if (changed.hasAny('selection')) {
          voice.selectionChanged();
          textFit.syncEphemeralText();
          if (editedShape()) textFit.scheduleCaretPan();
        }
      });

      const subscribeRootText = () =>
        shownView.subscribeCommit(({ changed }) => {
          const reshaped =
            changed.hasAny('properties') ||
            changed.hasAny('structure') ||
            changed.hasAny('replace');

          if (changed.has('text', root)) {
            textFit.syncEphemeralText();
            if (editedShape()) textFit.scheduleCaretPan();
          }
          if (
            (!reshaped && !changed.has('text', root)) ||
            !index.hasHeights()
          ) {
            return;
          }

          const nodes = shownView.read.children();
          const stale = new Map<string, null>();
          const confirmIds: string[] = [];

          for (const [start, end] of changed.topLevelRanges(root)) {
            for (let at = start; at <= end; at += 1) {
              const node = nodes[at];

              if (!ElementApi.isElement(node)) continue;

              const id = shapeIdOf(node);

              if (!reshaped && index.isStaleStamp(id)) stale.set(id, null);
              if (textFit.hasMountedText(id) && index.hasHeight(id)) {
                confirmIds.push(id);
              }
            }
          }
          if (stale.size > 0) textFit.layOutText(stale);
          if (confirmIds.length > 0) textFit.queueConfirm(confirmIds);
        });

      let unsubscribeRootText = subscribeRootText();

      let unlendMounted: (() => void) | undefined;
      let unlendEditor: (() => void) | undefined;
      const syncLending = () => {
        if (writable()) {
          if (!unlendMounted) {
            const mountedPresentation = getViewPresentation(mounted);
            const editorPresentation = getViewPresentation(editor);

            unlendMounted = lendBoardHeights(
              mountedPresentation,
              root,
              index.lentHeightOf
            );
            if (editorPresentation !== mountedPresentation) {
              unlendEditor = lendBoardHeights(
                editorPresentation,
                root,
                index.lentHeightOf,
                true
              );
            }
          }
        } else {
          unlendMounted?.();
          unlendEditor?.();
          unlendMounted = undefined;
          unlendEditor = undefined;
        }
      };

      const unsubscribeViewState = subscribeEditorViewState(
        shapes,
        (change) => {
          if (change !== 'readOnly' && change !== 'authored') return;

          lastMoveStep = undefined;
          wasWritable = writable();
          gestures?.refuseWrites();
          if (!wasWritable) cancelInteraction();
          syncLending();
          unsubscribeRootText();
          shownView = createEditorView(mounted, { root });
          unsubscribeRootText = subscribeRootText();
          if (change === 'authored') index.dropUnmountedHeights();
          follow();
          textFit.queueConfirm(textFit.mountedTextIds());
          showSelection();
        }
      );

      syncLending();
      follow();
      showSelection();

      return () => {
        connected = false;
        lastMoveStep = undefined;
        unlendMounted?.();
        unlendEditor?.();
        textFit.disconnect();
        unsubscribe();
        unsubscribeRootText();
        unsubscribeViewState();
        landing.cancel();
      };
    },
    dropText: textFit.dropText,
    erasing: (id: string) => erasing.has(id),
    focusTarget,
    holdPictureHost: (host: HTMLDivElement | null) => {
      pictureHost = host;
    },
    isCursor: (id: string) =>
      interaction?.kind === 'pick' && interaction.cursor() === id,
    layoutOf: (id: string) => {
      if (!index.byId(id)) index.update();

      return index.shownLayout(id);
    },
    observeText: textFit.observeText,
    pictureSource: (selected: readonly string[]) => {
      const host = pictureHost;

      if (!host?.isConnected) return null;
      index.update();

      const picked = new Set(selected);

      for (const id of selected) {
        for (const member of index.membersOf(id) ?? []) picked.add(member);
      }

      const authored = isDocumentView(editor)
        ? undefined
        : readAuthoredView(shapes);

      return {
        editor,
        host,
        ids: [...index.layouts()]
          .filter(({ id }) => selected.length === 0 || picked.has(id))
          .sort((a, b) => a.rank - b.rank)
          .map(({ id }) => id),
        projection: authored && (authored.preview ?? ('proposed' as const)),
        root,
      };
    },
    placementOf: (id: string) => {
      if (!index.byId(id)) index.update();

      return index.placementOf(id);
    },
    renderWith: (
      next: Readonly<{
        history: Pick<EditorHistoryController, 'redo' | 'undo'>;
        messages: BoardMessages;
      }>
    ) => {
      ({ history, messages } = next);
    },
    resizeCorner: (id: string) =>
      interaction?.kind === 'resize' && interaction.shape() === id
        ? interaction.corner()
        : undefined,
    root,
    shapeWritable: (id: string) => {
      const key = keyById(id);

      return !!key && shapeWritable(key);
    },
    state: () => state,
    strokePathOf: (id: string) => {
      const key = keyById(id);

      return key ? index.strokePathOf(key) : undefined;
    },
    subscribe: subscribeTo(stateListeners),
    subscribeArrow: (id: string, listener: () => void) => {
      const key = keyById(id);
      const stop = key ? index.subscribeArrow(key, listener) : () => {};
      const stopShape = subscribeShape(id, listener);

      return () => {
        stop();
        stopShape();
      };
    },
    subscribeErasing: listenTo(erasingListeners),
    subscribeResize: listenTo(resizeListeners),
    subscribeShape,
    subscribeShapes: subscribeTo(everyShapeListeners),
    subscribeViewport: subscribeTo(viewportListeners),
    takeTextTab: (event: React.KeyboardEvent) =>
      takeTextTab(core, shapes, event),
    viewport: () => viewport,
  };

  return view;
};

export type BoardView = ReturnType<typeof createBoardView>;

export const BoardViewContext = React.createContext<BoardView | null>(null);

export const useBoardViewContext = () => {
  const view = React.useContext(BoardViewContext);

  if (!view) {
    throw new Error(
      'Board hooks and BoardShape must render inside a BoardSurface.'
    );
  }

  return view;
};

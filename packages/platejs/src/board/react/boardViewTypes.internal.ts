import * as React from 'react';

import type { BoardMemberEntry, BoardPlace, BoardRestackDirection } from '..';
import type {
  ContentSlice,
  Editor,
  ElementNode,
  NodeKey,
  Transaction,
} from '../../core';
import type { BasePluginInput } from '../../subpaths/root';
import type { BoardIndex, BoardShapeLayout } from '../boardIndex.internal';
import type { BoardBox, BoardCorner } from '../lib/boardBounds.internal';
import type { BoardCamera } from './boardCamera.internal';
import type { BoardShownStyles, BoardStyle } from './boardStyleView.internal';
import type { BoardVoice } from './boardVoice.internal';

export type { BoardArrowPath } from '../boardIndex.internal';
export type { BoardCamera } from './boardCamera.internal';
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

/** Imperative actions exposed on the active board view instance. */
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
  /** Legacy card-move helper retained for vNext M2/M3 probe compatibility. */
  moveCard?: (boardId: string, cardId: string, x: number, y: number) => void;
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

export type BoardInteraction = Readonly<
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
    insert: (tx: Transaction) => string | undefined,
    after?: (id: string) => void
  ) => boolean;
  deselectOnBoard: () => boolean;
  land: (slice: ContentSlice, place?: BoardPlace) => boolean;
  landPictureFiles: (
    files: readonly File[],
    point: BoardPlace,
    refused?: () => void
  ) => void;
  landPictures: (
    images: readonly ElementNode[],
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
  write: <T>(change: (tx: Transaction) => T) => T | undefined;
  zoomIn: () => void;
  zoomLayer: () => HTMLElement | null;
  zoomOut: () => void;
}>;

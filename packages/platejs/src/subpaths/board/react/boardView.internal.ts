import * as React from 'react';

import {
  AuthoredPolicyPort,
  childrenGet,
  type Commit,
  type ContentSlice,
  createView,
  type Descendant,
  deselectEditor,
  type Editor,
  type ElementNode,
  hasPlugin,
  historySnapshot,
  isElementNode,
  LockPolicyPort,
  nodeKey,
  type NodeKey,
  nodesGet,
  nodesIsContent,
  nodesIsEmpty,
  nodesPath,
  type Path,
  pathIsAncestor,
  pluginOptions,
  pointsAfter,
  pointsBefore,
  pointsEnd,
  pointsStart,
  resolveDOMPoint,
  rootsGet,
  selectionGet,
  selectionIsCollapsed,
  selectionNodeEntries,
  selectionNodeMode,
  selectionRoot,
  selectionSet,
  selectionSetNodes,
  subscribeEditorViewState,
  type Transaction,
  valueGet,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { getEditorViewAuthored } from '../../../core/scope';
import {
  BoardImagePlugin,
  boardFrameInsert,
  boardGeoInsert,
  boardMove,
  boardMoveCard,
  boardNoteInsert,
  boardRemove,
  boardRemoveFrame,
  boardResize,
  boardRestack,
  boardShape,
  boardShapes,
  boardSlice,
  boardTextInsert,
  type BoardMemberEntry,
  type BoardPlace,
  type BoardRestackDirection,
} from '../../../features/board';
import { shapeIdOf } from '../../../features/board/boardCopy.internal';
import { frameTakes } from '../../../features/board/boardFrame.internal';
import {
  getBoardPresentationToken,
  lendBoardHeights,
} from '../../../features/board/boardHeights.internal';
import {
  type BoardBox,
  type BoardCorner,
  type BoardIndex,
  type BoardIndexTreeObserver,
  type BoardShapeLayout,
  createBoardIndex,
} from '../../../features/board/boardIndex.internal';
import { findUniqueShapeHolder } from '../../../features/board/boardMember.internal';
import { keepsBoardRatio } from '../../../features/board/boardRatio.internal';
import {
  BOARD_SHAPES_SLOT,
  shapeSelectionMode,
} from '../../../features/board/boardShape.internal';
import { boardTypesOf } from '../../../features/board/boardTypes.internal';
import type { useEditorHistory } from '../../history/react/hooks';
import type { BasePluginInput } from '../../root';
import { HistoryPlugin } from '../../root/base';
import { type BoardCamera, createBoardCamera } from './boardCamera.internal';
import { attachBoardClipboard } from './boardClipboard.internal';
import { attachBoardGestures } from './boardGesture.internal';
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
  mountBoardLiveRegion,
} from './boardVoice.internal';
import {
  attachBoardWindow,
  captureDOMSelection,
  isElementFocused,
  writeEditableDOMSelection,
} from './boardWindow.internal';

type EditorHistoryController = ReturnType<typeof useEditorHistory>;

const hasNonWritableContributors = (editor: Editor): boolean =>
  editor.getPort(LockPolicyPort) !== undefined;

const isBoardRootNonWritable = (
  editor: Editor,
  root: string,
  boardKey: NodeKey
): boolean => {
  const lock = editor.getPort(LockPolicyPort);

  if (!lock) return false;
  if (lock.isRootLocked(root)) return true;
  const boardPath = nodesPath(editor, boardKey);

  return Boolean(boardPath && lock.isPathLocked(boardPath));
};

const hasNonWritableAt = (
  editor: Editor,
  target: NodeKey | Readonly<{ paths: readonly Path[]; root?: string }>
): boolean => {
  const lock = editor.getPort(LockPolicyPort);

  if (!lock) return false;
  if (typeof target !== 'string' && typeof target !== 'number') {
    return target.paths.some((path) =>
      lock.isPathLocked(path, target.root, { includeDescendants: true })
    );
  }
  const roots = ['main', ...Object.keys(valueGet(editor).roots ?? {})];

  for (const rootName of roots) {
    const hit = nodesGet(editor, target, rootName);

    if (!hit) continue;
    const [node, path] = hit;

    return (
      (isElementNode(node) && (node as { locked?: boolean }).locked === true) ||
      lock.isPathLocked(path, rootName)
    );
  }

  return false;
};

const readAuthoredView = (
  editor: Editor
):
  | Readonly<{
      intent?: 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>
  | undefined => {
  const viewAuthored = getEditorViewAuthored(editor);

  if (viewAuthored) return viewAuthored;
  try {
    const port = editor.getPort(AuthoredPolicyPort) as
      | { readonly getMode?: () => string; readonly getViewMode?: () => string }
      | undefined;
    const viewMode = port?.getViewMode?.();

    if (viewMode === 'accepted' || viewMode === 'proposed') {
      return { preview: viewMode };
    }
    if (port?.getMode?.() === 'suggesting') return { intent: 'propose' };
  } catch {
    // ignore
  }

  return undefined;
};

const commitHasSnapshot = (commit: Commit): boolean =>
  Boolean(
    commit.changed.document || commit.changed.selection || commit.steps?.length
  );

const commitReshaped = (commit: Commit): boolean =>
  Boolean(commit.changed.document) &&
  (!commit.steps?.length ||
    commit.steps.some(
      (step) => step.kind !== 'spliceText' && step.kind !== 'setSelection'
    ));

const commitHasTextInRoot = (commit: Commit, root: string): boolean =>
  Boolean(commit.changed.document) &&
  (!commit.steps?.length ||
    commit.steps.some(
      (step) =>
        step.kind === 'spliceText' && 'root' in step && step.root === root
    ));

const commitTopLevelRanges = (
  commit: Commit,
  root: string
): Array<readonly [number, number]> => {
  const indices: number[] = [];

  for (const step of commit.steps ?? []) {
    if ('root' in step && step.root !== root) continue;
    if ('path' in step && Array.isArray(step.path) && step.path.length > 0) {
      indices.push(step.path[0]);
    } else if (step.kind === 'moveNode') {
      if (step.fromRoot === root && step.from.length > 0) {
        indices.push(step.from[0]);
      }
      if (step.toRoot === root && step.to.length > 0) {
        indices.push(step.to[0]);
      }
    }
  }

  return indices.length === 0
    ? []
    : [[Math.min(...indices), Math.max(...indices)] as const];
};

export type { BoardCamera } from './boardCamera.internal';
export type {
  BoardArrowPath,
  BoardShapeLayout,
} from '../../../features/board/boardIndex.internal';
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

// Prepending a private layer keeps the pointer-events and fill-host rules below
// every host CSS layer and unlayered stylesheet, and keeps them paired so a
// strict style-src-elem CSP that blocks the sheet still leaves visible shapes
// and handles clickable. Keeping the shape slot origin reset unlayered with
// !important prevents host block-spacing rules (such as
// `[data-editor] > :not(:first-child)`) from offsetting shapes when a relative
// `wrapNode` wrapper is present.
const SHAPE_POINTER_EVENTS_RULE = `@layer board-shapes { :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { pointer-events: none; } :where([data-board-shape]) { pointer-events: auto; } :where([data-board-fill-host="true"]) { height: 100%; } } :where([data-editor-content-root-slot="${BOARD_SHAPES_SLOT}"] > [data-editor="true"] > div) { border: 0 !important; left: 0 !important; margin: 0 !important; padding: 0 !important; position: absolute !important; top: 0 !important; }`;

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

export const resolveBoardElementRoot = (
  editor: Editor,
  element: ElementNode
): string => {
  const fromChildRoots = element.childRoots?.[BOARD_SHAPES_SLOT];

  if (typeof fromChildRoots === 'string' && fromChildRoots.length > 0) {
    return fromChildRoots;
  }

  const fromContentRoots = (
    element as { readonly contentRoots?: Readonly<Record<string, unknown>> }
  ).contentRoots?.[BOARD_SHAPES_SLOT];

  if (typeof fromContentRoots === 'string' && fromContentRoots.length > 0) {
    return fromContentRoots;
  }

  const fromSchema =
    editor.state.schema.getElementContentRoots(element)[BOARD_SHAPES_SLOT];

  if (
    typeof fromSchema === 'string' &&
    fromSchema.length > 0 &&
    fromSchema !== BOARD_SHAPES_SLOT
  ) {
    return fromSchema;
  }

  return '';
};

const findBoardOwnerKey = (
  editor: Editor,
  root: string,
  shownBoard: NodeKey,
  element: ElementNode
): NodeKey => {
  const ownerBoard = rootsGet(editor).find((entry) => entry.root === root)
    ?.owners[0];

  if (ownerBoard) {
    const foundKey = (
      ownerBoard.root ? createView(editor, { root: ownerBoard.root }) : editor
    ).key(ownerBoard.path);

    if (foundKey) return foundKey;
  }
  if (shownBoard && nodesGet(editor, shownBoard)) {
    return shownBoard;
  }
  const directKey = nodeKey(editor, element);

  if (directKey && nodesGet(editor, directKey)) {
    return directKey;
  }

  const doc = valueGet(editor);
  const findInList = (
    nodes: readonly Descendant[],
    pathPrefix: readonly number[],
    rootName?: string
  ): NodeKey | undefined => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!isElementNode(node)) continue;

      const path = [...pathPrefix, i];

      if (
        (root && resolveBoardElementRoot(editor, node) === root) ||
        (element.id && node.id === element.id)
      ) {
        const view = rootName ? createView(editor, { root: rootName }) : editor;

        return view.key(path);
      }

      const nested = findInList(node.children, path, rootName);

      if (nested) return nested;
    }

    return undefined;
  };
  const inMain = findInList(doc.children, []);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const [rName, children] of Object.entries(doc.roots)) {
      if (rName === root) continue;
      const found = findInList(children, [], rName);

      if (found) return found;
    }
  }

  return shownBoard || directKey || '';
};

export const createBoardView = (
  editor: Editor,
  mounted: Editor,
  element: ElementNode,
  initialMessages: BoardMessages,
  // The shapes root's editor reads the lock of the view that shows the
  // shapes, which can differ from the page's, and owns shape-root selections.
  shapes: Editor
) => {
  const keyOf = (node: Descendant): NodeKey => {
    const raw = nodeKey(editor, node);

    return raw == null ? '' : String(raw);
  };
  const root = resolveBoardElementRoot(editor, element);
  const rawShownBoard = nodeKey(mounted, element);
  const shownBoard = (
    rawShownBoard == null ? '' : String(rawShownBoard)
  ) as NodeKey;
  const board = findBoardOwnerKey(editor, root, shownBoard, element);

  if (!board) throw new Error('A board view needs its board in the editor.');

  const setShapeSelection = (tx: Transaction, keys: readonly NodeKey[]) => {
    const nodes = keys.flatMap((key) => {
      const entry = nodesGet(tx, key);

      return entry ? [entry[0]] : [];
    });

    selectionSetNodes(tx, keys, {
      mode: shapeSelectionMode(tx.schema, nodes),
      root,
    });
  };

  const rootView = createView(editor, { root });

  let shapesReadOnly = false;
  const viewWritable = () => {
    const authored = readAuthoredView(shapes);

    return (
      !shapesReadOnly &&
      !shapes.state.readOnly &&
      !(authored && 'preview' in authored)
    );
  };

  const rootNonWritable = () => isBoardRootNonWritable(editor, root, board);

  const writable = () => viewWritable() && !rootNonWritable();

  const shapeLocked = (key: NodeKey) =>
    hasNonWritableContributors(editor) &&
    (rootNonWritable() || hasNonWritableAt(editor, key));

  const shapeWritable = (key: NodeKey) => viewWritable() && !shapeLocked(key);

  const suggesting = () => {
    const authored = readAuthoredView(shapes);

    return !!authored && 'intent' in authored && authored.intent === 'propose';
  };

  const takesPictureFiles = () => {
    if (!writable() || !hasPlugin(editor, BoardImagePlugin)) {
      return false;
    }
    const opts = pluginOptions<{
      readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
    }>(editor, BoardImagePlugin);
    const targets = opts?.targetPlugins;
    const holds = (key: string) =>
      hasPlugin(editor, key) &&
      (!Array.isArray(targets) ||
        targets.some(
          (target) => (typeof target === 'string' ? target : target.key) === key
        ));
    return holds('upload') && (holds('image') || holds('img'));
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

  let shownView = createView(mounted, { root });
  let renderedKeyOf = new Map<NodeKey, NodeKey>();
  const index = createBoardIndex({
    children: () => childrenGet(shownView),
    getTreeObservers: () =>
      (globalThis as Record<symbol, Set<BoardIndexTreeObserver> | undefined>)[
        Symbol.for('platejs.boardIndexTreeObservers')
      ],
    isEmpty: (block) => nodesIsEmpty(editor, block),
    keepsRatio: keepsBoardRatio(editor),
    members: () => {
      const shown = new Map(
        childrenGet(shownView).map((node, at) => [
          isElementNode(node) ? shapeIdOf(node) : '',
          shownView.key([at]),
        ])
      );
      const entries = (
        boardShapes(mounted, shownBoard) as readonly BoardMemberEntry[]
      ).filter(({ id }) => shown.has(id));

      renderedKeyOf = new Map(
        entries.flatMap(({ id, key }) => {
          const rendered = shown.get(id);

          return rendered ? [[key, rendered]] : [];
        })
      );

      return entries;
    },
    nodeOf: (key) => {
      const node = nodesGet(mounted, key)?.[0];

      return isElementNode(node) ? node : undefined;
    },
    previewCleared: (cleared) => textFit.previewCleared(cleared),
    takesText: (node) =>
      !(isElementNode(node) && editor.state.schema.isVoid(node.type)) &&
      node.type !== types.image() &&
      node.type !== types.frame() &&
      node.type !== types.stroke(),
    types,
  });

  let shownVersion = 0;
  let hasViewport = false;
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

  const shownLayoutOf = (node: Descendant | undefined) =>
    isElementNode(node) ? index.byId(shapeIdOf(node)) : undefined;

  const selectedNodes = () =>
    selectionNodeMode(editor) ? selectionNodeEntries(editor) : [];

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
    const range = selectionGet(editor);

    if (!range || selectionNodeMode(editor)) {
      return undefined;
    }

    const rangeRoot =
      (range as { readonly root?: string }).root ??
      (range.anchor as { readonly root?: string }).root;

    if (rangeRoot !== root) {
      return undefined;
    }

    return rootView.key([range.anchor.path[0]]);
  };

  const editedShape = (): BoardShapeLayout | null => {
    const key = editedKey();

    return (key && shownLayoutOf(nodesGet(editor, key)?.[0])) || null;
  };

  const write = <T>(
    change: (tx: Transaction) => T,
    historyMode: 'merge' | 'new-batch' = 'new-batch'
  ): T | undefined => {
    if (!writable()) return undefined;
    const hasHistory = hasPlugin(mounted, HistoryPlugin);
    let out: T | undefined;

    mounted.update(
      hasHistory ? { merge: historyMode === 'merge' } : {},
      (tx) => {
        if (hasHistory) {
          if (historyMode === 'merge') {
            (tx.history as { readonly merge?: () => void }).merge?.();
          } else {
            tx.history?.newBatch?.();
          }
        }

        out = change(tx);
      }
    );

    return out;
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

    if (shown.width > 0 && shown.height > 0) hasViewport = true;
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

    for (const key of selectedKeys()) {
      const rendered = renderedKeyOf.get(key) ?? key;

      if (rendered) found.add(rendered);
    }
    const range = selectionGet(editor);

    if (range && !selectionNodeMode(editor)) {
      const rangeRoot =
        (range as { readonly root?: string }).root ??
        (range.anchor as { readonly root?: string }).root;

      if (rangeRoot === root) {
        for (const path of [range.anchor.path, range.focus.path]) {
          if (path.length > 0) {
            const key = shownView.key([path[0]]);

            if (key) found.add(key);
          }
        }
      }
    }
    const next = camera.isAnimating()
      ? new Set([...mountedKeys, ...found])
      : found;

    if (!force && sameKeys(next, mountedKeys)) return;
    mountedKeys = next;
    viewport = { mountedKeys, reveal: camera.reveal };
    for (const listener of viewportListeners) listener();
  };

  const resolveDOMPointInShape = (
    shapeElement: HTMLElement,
    point: Readonly<{ offset: number; path: readonly number[] }>
  ): readonly [globalThis.Node, number] | null => {
    const fromApi = resolveDOMPoint(shapes, {
      ...point,
      root,
    });

    if (fromApi && shapeElement.contains(fromApi[0])) return fromApi;

    let scope: globalThis.Element = shapeElement;

    if (point.path.length >= 2) {
      const blocks = Array.from(
        shapeElement.querySelectorAll('[data-editor-node="element"]')
      );
      const block = blocks[point.path[1]];

      if (block) scope = block;
    }

    const leaves = Array.from(
      scope.querySelectorAll('[data-editor-node="text"]')
    );
    const leafIdx = point.path.length >= 3 ? (point.path.at(-1) ?? 0) : 0;
    const leaf = leaves[leafIdx] ?? leaves[0] ?? scope;
    const stringHost = leaf.querySelector('[data-editor-string="true"]');

    if (stringHost) {
      const textNode = Array.from(stringHost.childNodes).find(
        (child): child is Text => child.nodeType === 3
      );

      if (textNode) {
        return [
          textNode,
          Math.max(0, Math.min(point.offset, textNode.data.length)),
        ];
      }
    }

    const zwHost = leaf.querySelector('[data-editor-zero-width]');

    if (zwHost?.firstChild && zwHost.firstChild.nodeType === 3) {
      return [zwHost.firstChild, 0];
    }

    return [leaf, 0];
  };

  const withShownNode = (entry: BoardMemberEntry) => {
    const node = nodesGet(mounted, entry.key)?.[0];

    return isElementNode(node) && node !== entry.node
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
    deselectEditor(editor);

    return true;
  };

  // A read-only root view rejects `.update()` even for selection-only changes;
  // writable views select through the shapes root view so node selections park there.
  const selectionEditor = () => (shapes.state.readOnly ? editor : shapes);

  const selectIds = (ids: readonly string[]) => {
    const order = new Map(index.entries().map((entry, at) => [entry.id, at]));
    const sorted = ids.toSorted(
      (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
    );

    deselectOnBoard();
    selectionEditor().update((tx) =>
      setShapeSelection(
        tx,
        sorted.flatMap((id) => findUniqueShapeHolder(tx, id)?.[0].key ?? [])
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
    const before = boardShapes(editor, board).length;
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

    const hasHistory = hasPlugin(mounted, HistoryPlugin);
    const merges =
      change.kind === 'move' &&
      Boolean(change.merge) &&
      hasHistory &&
      lastMoveStep !== undefined &&
      historySnapshot(mounted).undos.at(-1) === lastMoveStep;
    const commitsBefore = commits;

    const written = write(
      (tx) => {
        if (change.kind === 'move') boardMove(tx, change.ids, change.delta);
        else if (change.kind === 'remove') {
          boardRemove(tx, change.ids);
          selectionSet(tx, null);
        } else if (change.kind === 'removeFrame') {
          boardRemoveFrame(tx, change.id);
          selectionSet(tx, null);
        } else if (change.kind === 'resize') {
          boardResize(tx, change.id, change.rect);
        } else boardRestack(tx, change.ids, change.direction);

        return true;
      },
      merges ? 'merge' : 'new-batch'
    );

    if (change.kind === 'move') {
      lastMoveStep =
        written && hasHistory && commits - commitsBefore === 1
          ? historySnapshot(mounted).undos.at(-1)
          : undefined;
    } else {
      lastMoveStep = undefined;
    }

    if (!written) return;
    if (change.kind === 'remove') deselectOnBoard();
    else if (change.kind === 'removeFrame') {
      editor.update((tx) => selectionSetNodes(tx, [board], { mode: 'block' }));
      focusTarget.current?.focus({ preventScroll: true });
    } else return;
    voice.removed(before - boardShapes(editor, board).length);
  };

  const insertAndSelect = (
    insert: (tx: Transaction) => string | undefined,
    after?: (id: string) => void
  ) => {
    if (!writable()) return false;

    const id = write((tx) => {
      const written = insert(tx);

      if (!after && written) {
        const holder = findUniqueShapeHolder(tx, written)?.[0];

        if (holder) setShapeSelection(tx, [holder.key]);
      }

      return written;
    });
    if (!id || !boardShape(editor, id)) return false;
    after?.(id);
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
        boardTextInsert(
          tx,
          {
            ...box,
            ...(autoSize !== undefined ? { autoSize } : {}),
            ...styleView.styleFor(types.text(), style),
          },
          { board }
        )
      );
      const created = id ? boardShape(editor, id) : undefined;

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
              content: nodesIsContent(mounted, entry.node),
            })
        )
      ) {
        return false;
      }
    }

    return insertAndSelect((tx) => {
      if (tool === 'frame') {
        return boardFrameInsert(tx, box, { board });
      }
      if (tool === 'note') {
        return boardNoteInsert(
          tx,
          { ...box, ...styleView.styleFor(types.note(), style) },
          { board }
        );
      }

      return boardGeoInsert(
        tx,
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
      const nodes = selectionNodeEntries(editor);
      const range = selectionGet(editor);

      if (nodes.length > 0) {
        return nodes.length === 1 && keyOf(nodes[0][0]) === board;
      }
      if (!range || !selectionIsCollapsed(editor)) return false;

      const path = nodesPath(
        createView(editor, {
          root: selectionRoot(range),
        }),
        board
      );

      return !!path && pathIsAncestor(path, range.anchor.path);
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

      if (!id || !boardShape(editor, id)) return;
      selectionEditor().update((tx) => {
        const holder = findUniqueShapeHolder(tx, id)?.[0];
        const point =
          holder &&
          (edge === 'start'
            ? pointsStart(tx, holder.path, holder.root)
            : pointsEnd(tx, holder.path, holder.root));

        if (point) {
          selectionSet(tx, {
            anchor: point,
            focus: point,
            kind: 'text',
            root: holder.root,
          });
        }
      });
      focusRoot();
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
        if (!editor.state.readOnly) {
          editor.update((tx) => selectionSet(tx, null));
        }

        return false;
      }

      const path = nodesPath(editor, board);
      const point =
        path &&
        (backward ? pointsBefore(editor, path) : pointsAfter(editor, path));

      if (!point) return false;
      focusDocument();
      editor.update((tx) => selectionSet(tx, point));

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
      if (!editor.state.readOnly) {
        editor.update((tx) =>
          selectionSetNodes(tx, [board], { mode: 'block' })
        );
      }
      if (viewWritable()) focusDocument();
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
        const entry = nodesGet(rootView, key);

        return entry ? [entry[1]] : [];
      });

      return (
        paths.length === keys.size &&
        paths.every(
          (path) =>
            !hasNonWritableAt(editor, {
              paths: [path],
              root,
            })
        )
      );
    },
    shapeAt: (at, except) => index.shapeAt(at, state.camera.zoom, except),
    shapeLocked,
    shapeWritable,
    shapesAlong: (from, to) => index.shapesAlong(from, to, state.camera.zoom),
    slice: (ids) => boardSlice(editor, ids),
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
    const unmountRegion = mountBoardLiveRegion(host.ownerDocument);
    const Observer =
      host.ownerDocument.defaultView?.ResizeObserver ??
      globalThis.ResizeObserver;
    const resizeObserver = Observer ? new Observer(camera.measure) : null;

    resizeObserver?.observe(host);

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
      host.addEventListener(type, landing.onFileDrag, true);
    }

    return () => {
      detachWindow();
      gestures?.detach();
      gestures = null;
      camera.detach();
      textFit.detach();
      unmountPointerStyle();
      unmountRegion();
      resizeObserver?.disconnect();
      host.removeEventListener('wheel', camera.onWheel);
      host.ownerDocument.removeEventListener(
        'selectionchange',
        onSelectionChange
      );
      for (const type of FILE_DRAG_EVENTS) {
        host.removeEventListener(type, landing.onFileDrag, true);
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
    moveCard: (boardId, cardId, x, y) => {
      write((tx) => {
        boardMoveCard(tx, boardId, cardId, x, y);
      });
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
    setShapesReadOnly: (next: boolean) => {
      if (next === shapesReadOnly) return;
      shapesReadOnly = next;
      if (next) {
        gestures?.refuseWrites();
        landing.cancel();
        cancelInteraction();
      }
      showSelection();
    },
    focusAfterReplay: () => {
      const { current } = focusTarget;
      if (!current || !isElementFocused(current)) return;
      const selection = selectionGet(editor);
      if (!selection) return;
      let page = parentEditable();
      if (!page) return;
      for (;;) {
        const outer: HTMLElement | null | undefined =
          page.parentElement?.closest<HTMLElement>('[data-editor="true"]');
        if (!outer) break;
        page = outer;
      }
      const name = selection.root ?? 'main';
      const target =
        page.dataset.editorRoot === name
          ? page
          : Array.from(
              page.querySelectorAll<HTMLElement>('[data-editor="true"]')
            ).find((el) => el.dataset.editorRoot === name);
      if (!target) return;
      const restore =
        selection.kind === 'node' && selection.mode === 'object'
          ? target
              .closest('[data-board]')
              ?.querySelector<HTMLElement>(':scope > [data-board-focus]')
          : target;
      restore?.focus({ preventScroll: true });
    },
    attach,
    connect: () => {
      connected = true;
      let schema = editor.state.schema.identity();
      let wasWritable = writable();
      const unsubscribe = editor.subscribeCommit((commitEvent) => {
        if (
          !commitHasSnapshot(commitEvent) &&
          editor.state.schema.identity() === schema
        ) {
          return;
        }
        commits += 1;
        const reshaped = commitReshaped(commitEvent);
        const nextSchema = editor.state.schema.identity();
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
          commitEvent.changed.selection ||
          selectionNodeMode(editor)
        ) {
          showSelection();
        }
        if (commitEvent.changed.selection) {
          refresh();
          voice.selectionChanged();
          textFit.syncEphemeralText();
          if (editedShape()) textFit.scheduleCaretPan();
        }
      });

      const subscribeRootText = () =>
        shownView.subscribeCommit((commitEvent) => {
          const reshaped = commitReshaped(commitEvent);
          const hasText = commitHasTextInRoot(commitEvent, root);

          if (hasText) {
            textFit.syncEphemeralText();
            if (editedShape()) textFit.scheduleCaretPan();
          }
          if ((!reshaped && !hasText) || !index.hasHeights()) {
            return;
          }

          if (!commitEvent.steps.length && index.hasUnmountedHeights()) {
            follow();
          }
          const nodes = childrenGet(shownView);
          const stale = new Map<string, null>();
          const confirmIds: string[] = [];

          for (const [start, end] of commitTopLevelRanges(commitEvent, root)) {
            for (let at = start; at <= end; at += 1) {
              const node = nodes[at];

              if (!isElementNode(node)) continue;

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
            const mountedPresentation = getBoardPresentationToken(mounted);
            const editorPresentation = getBoardPresentationToken(editor);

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

      const unsubscribeViewState = subscribeEditorViewState(shapes, () => {
        lastMoveStep = undefined;
        wasWritable = writable();
        gestures?.refuseWrites();
        if (!wasWritable) cancelInteraction();
        syncLending();
        unsubscribeRootText();
        shownView = createView(mounted, { root });
        unsubscribeRootText = subscribeRootText();
        // A preview switch can detach visible portals before their new refs mount.
        index.dropUnmountedHeights((key) =>
          mountedKeys.has(renderedKeyOf.get(key) ?? key)
        );
        follow();
        textFit.queueConfirm(textFit.mountedTextIds());
        showSelection();
      });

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
    isShapeMounted: (id: string) => {
      if (!hasViewport) return true;
      const entry = index.byId(id);

      if (!entry) return true;
      const rendered = renderedKeyOf.get(entry.key) ?? entry.key;

      return mountedKeys.has(rendered);
    },
    layoutOf: (id: string) => {
      if (!index.byId(id)) index.update();

      return index.shownLayout(id);
    },
    observeText: textFit.observeText,
    onShapeMounted: (id: string, shapeElement: HTMLElement | null) => {
      if (!shapeElement || editedShape()?.id !== id) return;
      const sel = selectionGet(editor);

      if (!sel || selectionNodeMode(editor)) return;
      const selRoot =
        (sel as { readonly root?: string }).root ??
        (sel.anchor as { readonly root?: string }).root;

      if (selRoot !== root) return;

      const tree = shapeElement.getRootNode();
      const snap = captureDOMSelection(
        tree.nodeType === 9 || tree.nodeType === 11
          ? (tree as Document | ShadowRoot)
          : shapeElement.ownerDocument
      );

      if (
        snap &&
        shapeElement.contains(snap.anchorNode) &&
        shapeElement.contains(snap.focusNode)
      ) {
        return;
      }

      const shapesEditable = shapeElement.closest<HTMLElement>(
        '[data-editor="true"]'
      );

      if (!shapesEditable) return;
      const anchor = resolveDOMPointInShape(shapeElement, sel.anchor);
      const focus = resolveDOMPointInShape(shapeElement, sel.focus);

      if (!anchor || !focus) return;
      if (shapeElement.ownerDocument.activeElement !== shapesEditable) {
        shapesEditable.focus({ preventScroll: true });
      }
      writeEditableDOMSelection(shapesEditable, { anchor, focus });
      if (sel.anchor.path.length > 0) {
        camera.reveal([sel.anchor.path[0]], 'auto');
      }
      textFit.scheduleCaretPan();
    },
    pictureSource: (selected: readonly string[]) => {
      const host = pictureHost;

      if (!host?.isConnected) return null;
      index.update();

      const picked = new Set(selected);

      for (const id of selected) {
        for (const member of index.membersOf(id) ?? []) picked.add(member);
      }

      const authored = EDITOR_INTERNALS.get(editor)?.isView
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

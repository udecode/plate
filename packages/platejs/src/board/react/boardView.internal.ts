import * as React from 'react';

import {
  boardFrameInsert,
  boardGeoInsert,
  type BoardMemberEntry,
  boardMove,
  boardNoteInsert,
  boardRemove,
  boardRemoveFrame,
  boardResize,
  boardRestack,
  boardShape,
  boardShapes,
  boardSlice,
  boardTextInsert,
} from '..';
import {
  chainAt,
  type Doc,
  type Editor,
  type ElementNode,
  hasEdits,
  historyOf,
  isElementNode,
  type NodeKey,
  nodeOf,
  type Receipt,
  select as selectTx,
  selectionOf,
  type Transaction,
} from '../../core';
import type { useEditorHistory } from '../../react';
import { shapeIdOf } from '../boardCopy.internal';
import { frameTakes } from '../boardFrame.internal';
import {
  boardRootChildren,
  boardRootEntries,
  collectNodeText,
} from '../boardGeometry.internal';
import {
  getBoardPresentationToken,
  lendBoardHeights,
} from '../boardHeights.internal';
import { createBoardIndex } from '../boardIndex.internal';
import { findUniqueShapeHolder } from '../boardMember.internal';
import { keepsBoardRatio } from '../boardRatio.internal';
import { boardTypesOf } from '../boardTypes.internal';
import { createBoardListeners } from '../lib/boardListeners.internal';
import {
  boardAccess,
  findBoardOwnerKey,
  hasNonWritableContributors,
  readAuthoredView,
  resolveBoardElementRoot,
} from './boardAccess.internal';
import { createBoardCamera } from './boardCamera.internal';
import { createBoardInput } from './boardInput.internal';
import { takeTextTab } from './boardKeys.internal';
import { createBoardLanding } from './boardLanding.internal';
import { createBoardSelection } from './boardSelection.internal';
import {
  type BoardStyle,
  createBoardStyleView,
  sameBoardValue,
} from './boardStyleView.internal';
import { createBoardTextFit } from './boardTextFit.internal';
import type {
  BoardInteraction,
  BoardTool,
  BoardViewActions,
  BoardViewCore,
  BoardViewState,
  BoardWrite,
} from './boardViewTypes.internal';
import { type BoardMessages, createBoardVoice } from './boardVoice.internal';

type EditorHistoryController = ReturnType<typeof useEditorHistory>;

const receiptHasSnapshot = (receipt: Receipt): boolean =>
  hasEdits(receipt) || receipt.before.selection !== receipt.after.selection;

const receiptReshaped = (receipt: Receipt): boolean =>
  hasEdits(receipt) &&
  (!receipt.change.steps.length ||
    receipt.change.steps.some((step) => step.kind !== 'selection'));

const receiptHasTextInRoot = (receipt: Receipt, root: string): boolean =>
  hasEdits(receipt) &&
  receipt.change.steps.some(
    (step) => step.kind === 'replace' && step.range.focus.root === root
  );

const receiptTopLevelRanges = (
  receipt: Receipt,
  root: string
): Array<readonly [number, number]> => {
  const indices: number[] = [];

  for (const step of receipt.change.steps) {
    const pt =
      'range' in step ? step.range.anchor : 'at' in step ? step.at : undefined;
    if (!pt || pt.root !== root) continue;
    const located = receipt.after.doc.path(pt) ?? receipt.before.doc.path(pt);
    if (located && located.path.length > 0) {
      indices.push(located.path[0]);
    }
  }

  return indices.length === 0
    ? []
    : [[Math.min(...indices), Math.max(...indices)] as const];
};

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

export const createBoardView = (
  editor: Editor,
  mounted: Editor,
  element: ElementNode,
  shownBoard: NodeKey,
  initialMessages: BoardMessages,
  shapes: Editor
) => {
  const root = resolveBoardElementRoot(editor, element);
  const board = findBoardOwnerKey(editor, root, shownBoard, element);

  if (!board) throw new Error('A board view needs its board in the editor.');

  const rootView = editor;

  let shapesReadOnly = false;
  const {
    canRemove,
    shapeLocked,
    shapeWritable,
    viewWritable,
    writable,
    suggesting,
    takesPictureFiles,
  } = boardAccess(editor, shapes, root, board, () => shapesReadOnly);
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
  const shapeListeners = createBoardListeners<string>();
  const everyShapeListeners = new Set<() => void>();
  const viewportListeners = new Set<() => void>();
  const erasing = new Set<string>();
  const erasingListeners = createBoardListeners<string>();
  const resizeListeners = createBoardListeners<string>();

  const notifyShapes = (ids?: Iterable<string>) => {
    for (const listener of everyShapeListeners) listener();
    shapeListeners.notifyMany(ids);
  };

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

  const shownView = mounted;
  let renderedKeyOf = new Map<NodeKey, NodeKey>();
  let rootState: {
    doc: Doc;
    hasRoot: boolean;
    schemaId: string;
    token: readonly unknown[];
  } | null = null;
  const boardChildrenToken = () => {
    const { doc, schema } = shownView.state;
    const exists = doc.roots().includes(root);
    if (
      rootState &&
      rootState.schemaId === schema.id &&
      rootState.hasRoot === exists &&
      (rootState.doc === doc || doc.splices(rootState.doc, root).length === 0)
    ) {
      rootState.doc = doc;
      return rootState.token;
    }
    const token: readonly unknown[] = [];
    rootState = { doc, hasRoot: exists, schemaId: schema.id, token };
    return token;
  };
  const index = createBoardIndex({
    children: boardChildrenToken,
    isEmpty: (block) => collectNodeText(block).length === 0,
    keepsRatio: keepsBoardRatio(editor),
    members: () => {
      const shown = new Map(
        boardRootEntries(shownView, root).map(([key, , node]) => [
          shapeIdOf(node),
          key,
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
      const node = nodeOf(mounted, key);

      return node && isElementNode(node) ? node : undefined;
    },
    previewCleared: (cleared) => textFit.previewCleared(cleared),
    takesText: (node) =>
      !(
        isElementNode(node) &&
        editor.state.schema.nodes[node.type]?.void === true
      ) &&
      node.type !== types.image() &&
      node.type !== types.frame() &&
      node.type !== types.stroke(),
    types,
  });

  let shownVersion = 0;
  let hasViewport = false;
  let mountedKeys: ReadonlySet<NodeKey> = new Set();

  let pictureHost: HTMLDivElement | null = null;
  const input = createBoardInput();
  let interaction: BoardInteraction | null = null;
  let commits = 0;
  let lastMoveStep: string | undefined;
  let lastReceiptId: string | undefined;
  let connected = false;
  let messages = initialMessages;
  let history: Pick<EditorHistoryController, 'redo' | 'undo'> | null = null;

  const cancelInteraction = () => {
    const held = interaction;

    if (!held) return false;
    const resizingId = held.kind === 'resize' ? held.shape() : undefined;

    interaction = null;
    held.cancel();
    if (resizingId) resizeListeners.notify(resizingId);

    return true;
  };

  const selection = createBoardSelection({
    editor,
    shapes,
    root,
    board,
    index,
    rootView,
    viewWritable,
    surface: () => camera.surface(),
  });
  const {
    keyOf,
    focusTarget,
    editedKey,
    editedShape,
    selectedNodes,
    selectedKeys,
    selectedShapes,
    setShapeSelection,
    deselectOnBoard,
    selectIds,
    select,
    focusBoard,
  } = selection;
  const write = <T>(
    change: (tx: Transaction) => T,
    historyMode: 'merge' | 'new-batch' = 'new-batch'
  ): T | undefined => {
    if (!writable()) return undefined;
    let out: T | undefined;

    const commit = mounted.updateResult(
      (tx) => {
        out = change(tx);
      },
      { merge: historyMode === 'merge' }
    );

    return commit.status === 'committed' ? out : undefined;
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
    onAfterCamera: () => input.gestures?.follow(),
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
      index.search(shown).flatMap((key) => renderedKeyOf.get(key) ?? [])
    );

    for (const key of selectedKeys()) {
      const rendered = renderedKeyOf.get(key) ?? key;

      if (rendered) found.add(rendered);
    }
    const range = selection.textSelection();
    if (range) {
      for (const pt of [range.anchor, range.focus]) {
        const key = chainAt(shownView, pt)[0]?.key;
        if (key) found.add(key);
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

  const withShownNode = (entry: BoardMemberEntry) => {
    const node = nodeOf(mounted, entry.key);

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
        input.gestures?.follow();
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
    input.gestures?.follow();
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

    const hasHistory = historyOf(mounted) !== null;
    const merges =
      change.kind === 'move' &&
      Boolean(change.merge) &&
      hasHistory &&
      lastMoveStep !== undefined &&
      lastReceiptId === lastMoveStep;
    const commitsBefore = commits;

    const written = write(
      (tx) => {
        if (change.kind === 'move') boardMove(tx, change.ids, change.delta);
        else if (change.kind === 'remove') {
          boardRemove(tx, change.ids);
          selectTx(tx, null);
        } else if (change.kind === 'removeFrame') {
          boardRemoveFrame(tx, change.id);
          selectTx(tx, null);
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
          ? lastReceiptId
          : undefined;
    } else {
      lastMoveStep = undefined;
    }

    if (!written) return;
    if (change.kind === 'remove') deselectOnBoard();
    else if (change.kind === 'removeFrame') {
      editor.update((tx) =>
        selectTx(tx, { keys: [board], kind: 'node', mode: 'block' })
      );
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
              content: !(entry.node as { readonly authoredDeleted?: boolean })
                .authoredDeleted,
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
    isClipboardBridge: input.isClipboardBridge,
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
    boardSelected: selection.boardSelected,
    cancelInteraction,
    clearErasing: () => {
      const ids = [...erasing];

      erasing.clear();
      erasingListeners.notifyMany(ids);

      return ids;
    },
    commit,
    deselectOnBoard,
    edit: selection.edit,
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
    isClipboardBridge: input.isClipboardBridge,
    land: landing.land,
    landPictureFiles: landing.landPictureFiles,
    landPictures: landing.landPictures,
    leaveBoard: selection.leaveBoard,
    markErasing: (ids) => {
      const added = ids.filter((id) => !erasing.has(id));

      for (const id of added) erasing.add(id);
      erasingListeners.notifyMany(added);
    },
    pruneErasing: (keep) => {
      const removed = [...erasing].filter((id) => !keep(id));

      if (removed.length === 0) return;
      for (const id of removed) erasing.delete(id);
      erasingListeners.notifyMany(removed);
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
      if (next.kind === 'resize') resizeListeners.notify(next.shape());

      return () => {
        if (interaction === next) {
          interaction = null;
          if (next.kind === 'resize') resizeListeners.notify(next.shape());
        }
      };
    },
    resetZoom: () => camera.zoomTo(1),
    reveal: camera.reveal,
    select,
    selectBoard: selection.selectBoard,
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
    canRemove: (ids) => canRemove(index, rootView, ids),
    shapeAt: (at, except) => index.shapeAt(at, state.camera.zoom, except),
    shapeLocked,
    shapeWritable,
    shapesAlong: (from, to) => index.shapesAlong(from, to, state.camera.zoom),
    slice: (ids) => boardSlice(editor, ids),
    state: () => state,
    styleFor: styleView.styleFor,
    syncTextSize: textFit.syncTextSize,
    takesPictureFiles,
    toggleSelected: selection.toggleSelected,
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
    setShapesReadOnly: (next: boolean) => {
      if (next === shapesReadOnly) return;
      shapesReadOnly = next;
      if (next) {
        input.gestures?.refuseWrites();
        landing.cancel();
        cancelInteraction();
      }
      showSelection();
    },
    focusAfterReplay: selection.focusAfterReplay,
    attach: (node: HTMLElement) =>
      input.attach(node, core, camera, landing, textFit),
    connect: () => {
      connected = true;
      let schema = editor.state.schema.id;
      let wasWritable = writable();
      const unsubscribe = editor.subscribe((receipt) => {
        lastReceiptId = receipt.change.id;
        const selectionChanged =
          receipt.before.selection !== receipt.after.selection;
        if (!receiptHasSnapshot(receipt) && editor.state.schema.id === schema) {
          return;
        }
        commits += 1;
        const reshaped = receiptReshaped(receipt);
        const nextSchema = editor.state.schema.id;
        const reschemed = nextSchema !== schema;

        schema = nextSchema;
        const nextWritable = writable();
        const writabilityChanged = nextWritable !== wasWritable;

        wasWritable = nextWritable;
        if (writabilityChanged) {
          lastMoveStep = undefined;
          input.gestures?.refuseWrites();
          if (!nextWritable) cancelInteraction();
          syncLending();
        } else if (reshaped && hasNonWritableContributors(editor)) {
          input.gestures?.refuseWrites();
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
          selectionChanged ||
          selectionOf(editor)?.kind === 'node'
        ) {
          showSelection();
        }
        if (selectionChanged) {
          refresh();
          voice.selectionChanged();
          textFit.syncEphemeralText();
          if (editedShape()) textFit.scheduleCaretPan();
        }

        const hasText = receiptHasTextInRoot(receipt, root);
        if (hasText) {
          textFit.syncEphemeralText();
          if (editedShape()) textFit.scheduleCaretPan();
        }
        if ((reshaped || hasText) && index.hasHeights()) {
          if (!receipt.change.steps.length && index.hasUnmountedHeights()) {
            follow();
          }
          const ranges = receiptTopLevelRanges(receipt, root);

          if (ranges.length > 0) {
            const nodes = boardRootChildren(shownView, root);
            const stale = new Map<string, null>();
            const confirmIds: string[] = [];

            for (const [start, end] of ranges) {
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
          }
        }
      });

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

      const unsubscribeViewState = shapes.onConfigure(() => {
        lastMoveStep = undefined;
        wasWritable = writable();
        input.gestures?.refuseWrites();
        if (!wasWritable) cancelInteraction();
        syncLending();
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
    onShapeMounted: (id: string, shape: HTMLElement | null) =>
      selection.onShapeMounted(
        id,
        shape,
        camera.reveal,
        textFit.scheduleCaretPan
      ),
    pictureSource: (selected: readonly string[]) => {
      const host = pictureHost;

      if (!host?.isConnected) return null;
      index.update();

      const picked = index.withFrameMembers(selected);

      const authored = readAuthoredView(shapes);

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
      const stopShape = shapeListeners.subscribe(id, listener);

      return () => {
        stop();
        stopShape();
      };
    },
    subscribeErasing: erasingListeners.subscribe,
    subscribeResize: resizeListeners.subscribe,
    subscribeShape: shapeListeners.subscribe,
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

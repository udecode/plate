import * as React from 'react';

import {
  boardArrowInsert,
  boardStrokeInsert,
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
  boardSlice,
  boardTextInsert,
} from '..';
import {
  chainAt,
  compilePlugins,
  type CompiledPlugins,
  contributionFacet,
  type Editor,
  type ElementNode,
  hasEdits,
  historyOf,
  type NodeKey,
  type Receipt,
  select as selectTx,
  selectionOf,
  type Transaction,
} from '../../core';
import type { useEditorHistory } from '../../react';
import { frameTakes } from '../boardFrame.internal';
import { resolveBoardElementRoot } from '../boardGeometry.internal';
import { lendBoardHeights } from '../boardHeights.internal';
import { createBoardIndex } from '../boardIndex.internal';
import { findUniqueShapeHolder } from '../boardMember.internal';
import {
  BOARD_OFF_PAGE,
  type BoardPictureSource,
  type DrawBoardPicture,
} from '../boardPicture.internal';
import { boardTypesOf } from '../boardTypes.internal';
import { createBoardListeners } from '../lib/boardListeners.internal';
import {
  boardAccess,
  findBoardOwnerKey,
  hasNonWritableContributors,
} from './boardAccess.internal';
import { createBoardCamera } from './boardCamera.internal';
import { createInputRouter } from './boardInput.internal';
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
  BoardTool,
  BoardSession,
  BoardViewActions,
  BoardViewCore,
  BoardViewState,
} from './boardViewTypes.internal';
import { type BoardMessages, createBoardVoice } from './boardVoice.internal';

type EditorHistoryController = ReturnType<typeof useEditorHistory>;

const receiptHasSnapshot = (receipt: Receipt): boolean =>
  hasEdits(receipt) || receipt.before.selection !== receipt.after.selection;

const receiptHasTextInRoot = (receipt: Receipt, root: string): boolean =>
  hasEdits(receipt) &&
  receipt.change.steps.some(
    (step) => step.kind === 'replace' && step.range.focus.root === root
  );

const pictureDrawerOf = (plugins: CompiledPlugins) =>
  plugins
    .getFacet(contributionFacet)
    .find(({ id }) => id === 'board.exportPicture')?.value as
    | DrawBoardPicture
    | undefined;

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
  element: ElementNode,
  shownBoard: NodeKey,
  initialMessages: BoardMessages
) => {
  const root = resolveBoardElementRoot(element);
  const board = findBoardOwnerKey(editor, root, shownBoard, element);

  if (!board) throw new Error('A board view needs its board in the editor.');

  let shapesReadOnly = false;
  const access = boardAccess(editor, board, () => shapesReadOnly);
  const {
    writable,
    viewWritable,
    shapeWritable,
    canRemove,
    takesPictureFiles,
  } = access;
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

  const index = createBoardIndex(editor, root, (ids) =>
    textFit.previewCleared(ids)
  );
  let shownVersion = 0;
  let hasViewport = false;
  let mountedKeys: ReadonlySet<NodeKey> = new Set();

  const input = createInputRouter(resizeListeners.notify);
  const { cancelInteraction } = input;
  let commits = 0;
  let lastMoveStep: string | undefined;
  let lastReceiptId: string | undefined;
  let connected = false;
  let messages = initialMessages;
  let history: Pick<EditorHistoryController, 'redo' | 'undo'> | null = null;

  const selection = createBoardSelection({
    editor,
    root,
    board,
    index,
    viewWritable,
    surface: () => camera.surface(),
  });
  const {
    focusTarget,
    editedKey,
    editedShape,
    selectedKeys,
    selectedShapes,
    setShapeSelection,
    deselectOnBoard,
    selectIds,
  } = selection;
  const write = <T>(
    change: (tx: Transaction) => T,
    historyMode: 'merge' | 'new-batch' = 'new-batch'
  ): T | undefined => {
    if (!writable()) return undefined;
    const commit = editor.updateResult(change, {
      merge: historyMode === 'merge',
    });
    return commit.status === 'committed' ? commit.value : undefined;
  };

  const styleView = createBoardStyleView({
    editedKey,
    editor,
    geoType: types.geo,
    selectedKeys,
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

  const refresh = (force = false) => {
    const shown = camera.viewBox();

    if (shown.width > 0 && shown.height > 0) hasViewport = true;
    const found = new Set(index.search(shown));
    for (const key of selectedKeys()) found.add(key);
    const range = selection.textSelection();
    if (range) {
      for (const pt of [range.anchor, range.focus]) {
        const key = chainAt(editor, pt)[0]?.key;
        if (key) found.add(key);
      }
    }
    const next = camera.isAnimating()
      ? new Set([...mountedKeys, ...found])
      : found;

    if (!force && sameKeys(next, mountedKeys)) return;
    mountedKeys = next;
    for (const listener of viewportListeners) listener();
  };

  const showSelection = () => {
    const listed = selection.selectedEntries();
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

  const session: BoardSession = {
    ...camera,
    ...selection,
    ...access,
    board,
    editor,
    index,
    state: () => state,
    write,
    isClipboardBridge: input.isClipboardBridge,
  };
  const textFit = createBoardTextFit(
    session,
    () => input.current !== null,
    () => connected,
    (changed, allShapes) => {
      if (changed) shownVersion = index.version();
      notifyShapes(allShapes ? undefined : []);
      if (changed) {
        refresh();
        input.current?.follow?.();
        input.gestures?.follow();
      }
    }
  );

  const follow = () => {
    index.update();
    if (index.version() !== shownVersion) refresh();
    input.current?.follow?.();
    if (index.version() === shownVersion) return;
    shownVersion = index.version();
    notifyShapes();
    input.gestures?.follow();
  };

  const keyById = (id: string) => {
    if (!index.byId(id)) index.update();

    return index.byId(id)?.key;
  };

  const move: BoardViewCore['move'] = (ids, delta, repeat) => {
    const historyEnabled = historyOf(editor) !== null;
    const merge =
      repeat &&
      historyEnabled &&
      lastMoveStep !== undefined &&
      lastMoveStep === lastReceiptId;
    const before = commits;
    const moved = write(
      (tx) => boardMove(tx, ids, delta),
      merge ? 'merge' : 'new-batch'
    );
    lastMoveStep =
      moved && historyEnabled && commits === before + 1
        ? lastReceiptId
        : undefined;
  };

  function remove(ids: readonly string[], frameOnly = false) {
    const start =
      input.current?.kind === 'connect'
        ? input.current.startShape()
        : undefined;
    if (!frameOnly && start !== undefined && ids.includes(start)) {
      cancelInteraction();
    }
    const before = index.entries().length;
    textFit.flushPendingConfirm();
    lastMoveStep = undefined;
    if (
      !write((tx) => {
        const removed = frameOnly
          ? boardRemoveFrame(tx, ids[0])
          : boardRemove(tx, ids);
        if (removed) selectTx(tx, null);
        return removed;
      })
    ) {
      return;
    }
    if (frameOnly) {
      editor.update((tx) =>
        selectTx(tx, { keys: [board], kind: 'node', mode: 'block' })
      );
      focusTarget.current?.focus({ preventScroll: true });
    } else deselectOnBoard();
    index.update();
    voice.removed(before - index.entries().length);
  }

  function replay(command: 'redo' | 'undo') {
    if (history && writable()) {
      history[command]();
      selection.focusAfterReplay();
    }
  }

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
      if (ephemeral) textFit.trackEphemeralText(id, created.node);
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

    if (tool === 'frame') {
      return insertAndSelect((tx) => boardFrameInsert(tx, box, { board }));
    }
    const insert = tool === 'note' ? boardNoteInsert : boardGeoInsert;
    return insertAndSelect((tx) =>
      insert(
        tx,
        { ...box, ...styleView.styleFor(types[tool](), style) },
        { board }
      )
    );
  };

  const landing = createBoardLanding(session, insertAndSelect, () =>
    styleView.styleFor(types.note(), state.nextStyle)
  );
  const core: BoardViewCore = {
    ...session,
    ...landing,
    cancelInteraction,
    clearErasing: () => {
      const ids = [...erasing];

      erasing.clear();
      erasingListeners.notifyMany(ids);

      return ids;
    },
    move,
    remove,
    resize: (id, box) => {
      lastMoveStep = undefined;
      write((tx) => boardResize(tx, id, box));
    },
    restack: (ids, direction) => {
      lastMoveStep = undefined;
      write((tx) => boardRestack(tx, ids, direction));
    },
    hasLocks: () => hasNonWritableContributors(editor),
    arrow: (start, end, style) =>
      insertAndSelect((tx) =>
        boardArrowInsert(
          tx,
          { ...styleView.styleFor(types.arrow(), style), start, end },
          { board }
        )
      ),
    stroke: (points, style) =>
      write((tx) =>
        boardStrokeInsert(
          tx,
          { ...styleView.styleFor(types.stroke(), style), points },
          { board }
        )
      ),
    interactionKind: () => input.current?.kind,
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
    penStyle: () => penStyle,
    place: placeShape,
    redo: () => replay('redo'),
    replaceInteraction: input.replaceInteraction,
    resetZoom: () => camera.zoomTo(1),
    setStyle: applyViewStyle,
    setTool: (tool) => {
      if (
        (input.current?.kind === 'connect' || input.current?.kind === 'draw') &&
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
    canRemove: (ids) => canRemove(index, ids),
    shapeAt: (at, except) => index.shapeAt(at, state.camera.zoom, except),
    shapesAlong: (from, to) => index.shapesAlong(from, to, state.camera.zoom),
    slice: (ids) => boardSlice(editor, ids),
    syncTextSize: textFit.syncTextSize,
    undo: () => replay('undo'),
    voice,
    zoomIn: () => camera.zoomStep(1),
    zoomOut: () => camera.zoomStep(-1),
  };

  index.update();
  shownVersion = index.version();
  refresh();

  const actions: BoardViewActions = {
    exportPicture: async ({ format, kit }) => {
      const selected = selectedShapes().map(({ id }) => id);
      const plugins = await kit;
      const draw =
        pictureDrawerOf(editor.plugins) ??
        pictureDrawerOf(compilePlugins(plugins));

      if (!draw) {
        throw new Error(
          "exportPicture needs BoardExportPlugin from 'platejs/board/export' in the kit or the editor."
        );
      }
      const source = view.pictureSource(selected);

      if (!source) throw new Error(BOARD_OFF_PAGE);
      return draw(source, { format, kit: plugins });
    },
    fit: camera.fit,
    focus: core.focusBoard,
    removeFrame: (id) => remove([id], true),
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
    attach: (node: HTMLElement) => input.attach(node, core, textFit),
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

        const reschemed = editor.state.schema.id !== schema;
        schema = editor.state.schema.id;
        index.update();
        const reshaped = shownVersion !== index.version();
        const nextWritable = writable();
        const writabilityChanged = nextWritable !== wasWritable;

        wasWritable = nextWritable;
        if (writabilityChanged) {
          lastMoveStep = undefined;
          input.gestures?.refuseWrites();
          if (!nextWritable) cancelInteraction();
          syncLending();
        } else if (hasEdits(receipt) && hasNonWritableContributors(editor)) {
          input.gestures?.refuseWrites();
          if (input.current?.kind === 'resize') {
            const layout = index.byId(input.current.shape());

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
        }

        const hasText = receiptHasTextInRoot(receipt, root);
        if (selectionChanged || hasText) {
          textFit.syncEphemeralText();
          if (editedShape()) textFit.scheduleCaretPan();
        }
        if ((reshaped || hasText) && index.hasHeights()) {
          const touched = new Set<string>();
          for (const step of receipt.change.steps) {
            const at =
              'range' in step
                ? step.range.anchor
                : 'at' in step
                  ? step.at
                  : undefined;
            if (at?.root !== root) continue;
            const key = chainAt(editor, at)[0]?.key;
            const layout = key && index.layout(key);
            if (layout && index.hasHeight(layout.id)) touched.add(layout.id);
          }
          if (touched.size) textFit.queueConfirm(touched);
        }
      });

      let unlend: (() => void) | undefined;
      const syncLending = () => {
        if (writable()) {
          unlend ??= lendBoardHeights(editor, root, index.lentHeightOf);
        } else {
          unlend?.();
          unlend = undefined;
        }
      };
      const unsubscribeViewState = editor.onConfigure(() => {
        lastMoveStep = undefined;
        wasWritable = writable();
        input.gestures?.refuseWrites();
        if (!wasWritable) cancelInteraction();
        syncLending();
        index.dropUnmountedHeights((key) => mountedKeys.has(key));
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
        unlend?.();
        textFit.disconnect();
        unsubscribe();
        unsubscribeViewState();
        landing.cancel();
      };
    },
    dropText: textFit.dropText,
    erasing: (id: string) => erasing.has(id),
    focusTarget,
    isCursor: (id: string) =>
      input.current?.kind === 'pick' && input.current.cursor() === id,
    isShapeMounted: (id: string) => {
      if (!hasViewport) return true;
      const entry = index.byId(id);

      return !entry || mountedKeys.has(entry.key);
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
    pictureSource: (selected: readonly string[]): BoardPictureSource | null => {
      const host = focusTarget.current;

      if (!host?.isConnected) return null;
      index.update();

      const picked = index.withFrameMembers(selected);

      return {
        editor,
        host,
        ids: [...index.layouts()]
          .filter(({ id }) => selected.length === 0 || picked.has(id))
          .sort((a, b) => a.rank - b.rank)
          .map(({ id }) => id),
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
      input.current?.kind === 'resize' && input.current.shape() === id
        ? input.current.corner()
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
    takeTextTab: (event: React.KeyboardEvent) => takeTextTab(core, event),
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

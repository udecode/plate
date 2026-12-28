import {
  createView,
  type Editor,
  isElementNode,
  nodesById,
  nodesInsert,
  nodesMove,
  nodesSet,
  nodeText,
  recordSet,
  valueGet,
} from 'platejs';
import {
  authoredChanges,
  authoredDecide,
  authoredPropose,
} from 'platejs/authored';
import { boardMove, boardResize } from 'platejs/labs/board';

import {
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';

import { applyWordDiffHunks, diffWordHunks } from '../preview-utils';
import * as model from './doc-canvas-morph-model';
import * as wire from './doc-canvas-morph-wire';

export const MORPH_AGENT_ID = 'agent-wire';

export const detectSpatialEdits = (
  editor: Editor,
  baseline: model.BoardMorphBaseline,
  quote: wire.LaunchQuoteState,
  docQuote: wire.LaunchQuoteState,
  board = model.readBoard(editor)
) => {
  const moves: Array<{ itemId: string; toLane: model.LaneId }> = [];
  const textEdits: Array<{ after: string; itemId: string }> = [];
  const addedNotes: model.BoardItem[] = [];
  for (const note of board.notes) {
    const text = nodeText(note.node).trim();
    const itemId = model.itemIdForShape(note.id);
    const prev = baseline.items[itemId];
    const { laneId } = note;
    if (!prev) {
      const distanceTo = ({ box }: (typeof board.frames)[number]) =>
        Math.abs(box.x + box.width / 2 - (note.place.x + note.size.width / 2));
      const nearest =
        laneId ??
        board.frames.toSorted((a, b) => distanceTo(a) - distanceTo(b))[0]
          ?.laneId;
      if (text && nearest) {
        addedNotes.push({ laneId: nearest, shapeId: note.id, text });
      }
      continue;
    }
    if (laneId && laneId !== prev.laneId) {
      moves.push({ itemId, toLane: laneId });
    }
    if (text && text !== prev.text) textEdits.push({ after: text, itemId });
  }
  const quoteChanged = wire.quoteDeltaBetween(docQuote, quote).length > 0;
  const boardCount = moves.length + textEdits.length + addedNotes.length;
  return {
    addedNotes,
    boardCount,
    moves,
    quote,
    quoteChanged,
    textEdits,
    totalCount: boardCount + (quoteChanged ? 1 : 0),
  };
};
type SpatialEditSummary = ReturnType<typeof detectSpatialEdits>;

export const promoteItemToShipNow = (editor: Editor, itemId: string) => {
  const { frames, notes } = model.readBoard(editor);
  const ship = frames.find((frame) => frame.laneId === 'lane-ship');
  const shapeId = model.shapeIdForItem(itemId);
  const card = notes.find((note) => note.id === shapeId);
  if (!ship || !card || card.frame === ship.id) return false;
  const slot = notes.filter((note) => note.frame === ship.id).length;
  const height = model.frameHeight(slot + 1);
  editor.update((tx) => {
    tx.history.newBatch();
    if (height > ship.box.height) {
      boardResize(tx, ship.id, { ...ship.box, height });
    }
    boardMove(tx, [shapeId], {
      x: ship.box.x + model.CARD_INSET - card.place.x,
      y: ship.box.y + model.CARD_INSET + slot * model.CARD_PITCH - card.place.y,
    });
  });
  return true;
};

const indexOfBlock = (blocks: readonly unknown[], id: string) =>
  blocks.findIndex((node) => isElementNode(node) && node.id === id);
const laneEnd = (blocks: readonly unknown[], laneId: model.LaneId) => {
  const start = indexOfBlock(blocks, laneId);
  if (start === -1) return -1;
  const end = blocks.findIndex(
    (node, i) =>
      i > start &&
      isElementNode(node) &&
      (node.type === 'heading' || node.id === model.MORPH_BOARD_ID)
  );
  return end === -1 ? blocks.length : end;
};

/** Folds board and quote edits into the doc as one undoable tracked proposal. */
export const foldSpatialEditsIntoDoc = (
  editor: Editor,
  summary: SpatialEditSummary,
  spec: LiveBlockSpec | null
) => {
  const { addedNotes, moves, quote, quoteChanged, textEdits } = summary;
  const embed =
    spec && (quoteChanged || !nodesById(editor, model.MORPH_LIVE_BLOCK_ID))
      ? { ...spec, state: { ...spec.state, quote } }
      : null;
  if (summary.totalCount === 0 && !embed) return;
  const rewrites = textEdits.map(({ after, itemId }) => ({
    after,
    id: itemId,
  }));
  if (quoteChanged) {
    rewrites.push({ after: model.describeQuote(quote), id: 'spec-intro' });
  }
  const superseded = rewrites.flatMap(({ id }) => {
    const at = nodesById(editor, id)?.path;
    return at
      ? authoredChanges(editor, { at, authorId: MORPH_AGENT_ID }).items.filter(
          (change) => change.kind !== 'move' && change.kind !== 'structure'
        )
      : [];
  });
  createView(editor, { authorId: MORPH_AGENT_ID }).update((tx) => {
    tx.history.newBatch();
    if (superseded.length > 0) {
      authoredDecide(tx, { action: 'reject', changes: superseded });
    }
    authoredPropose(tx, { data: { reason: 'Folded from Board + Quote' } });
    for (const { after, id } of rewrites) {
      const node = model.elementById(tx, id)?.node;
      if (!node) continue;
      const before =
        id === 'spec-intro' ? nodeText(node) : model.titleOf(editor, node);
      applyWordDiffHunks(tx, id, diffWordHunks(before, after));
    }
    for (const { itemId, toLane } of moves) {
      const blocks = valueGet(tx).children;
      const from = indexOfBlock(blocks, itemId);
      const end = laneEnd(blocks, toLane);
      if (from !== -1 && end !== -1) {
        nodesMove(tx, { at: [from], to: [from < end ? end - 1 : end] });
      }
    }
    for (const { laneId, shapeId, text } of addedNotes) {
      const id = model.itemIdForShape(shapeId);
      const end = laneEnd(valueGet(tx).children, laneId);
      if (end !== -1 && !nodesById(tx, id)) {
        nodesInsert(tx, model.itemParagraph(id, text), { at: [end] });
      }
    }
    if (!embed) return;
    const live = model.elementById(tx, model.MORPH_LIVE_BLOCK_ID);
    if (live) {
      const version = live.node.stateVersion;
      const stateVersion = typeof version === 'number' ? version + 1 : 2;
      nodesSet(tx, { spec: embed, stateVersion }, { at: live.path });
      return;
    }
    const blocks = valueGet(tx).children;
    const at =
      indexOfBlock(blocks, 'spec-intro') + 1 ||
      indexOfBlock(blocks, 'spec-title') + 1 ||
      Math.max(0, indexOfBlock(blocks, model.MORPH_BOARD_ID));
    nodesInsert(
      tx,
      {
        children: [{ text: '' }],
        id: model.MORPH_LIVE_BLOCK_ID,
        spec: embed,
        stateMode: 'document',
        stateVersion: 1,
        title: embed.title,
        type: LIVE_BLOCK_TYPE,
      },
      { at: [at] }
    );
    recordSet(tx, liveBlockDocStateSet, model.MORPH_LIVE_BLOCK_ID, { $v: 1 });
  });
};

export const decideTrackedDiffs = (
  editor: Editor,
  action: 'accept' | 'reject'
) =>
  editor.update((tx) => {
    tx.history.newBatch();
    authoredDecide(tx, { action, all: true });
  });
export const countTrackedDiffs = (editor: Editor) =>
  authoredChanges(editor).items.length;

/** Reads everything the morph UI shows, in one pass over the board and the doc. */
export const readMorphSnapshot = (
  editor: Editor,
  baseline: model.BoardMorphBaseline,
  quote: wire.LaunchQuoteState
) => {
  const board = model.readBoard(editor);
  const laneByShapeId = Object.fromEntries(
    board.notes.map(({ id, laneId }) => [id, laneId])
  );
  const lanes = Object.values(laneByShapeId);
  const prorationLane = laneByShapeId[model.shapeIdForItem('spec-proration')];
  return {
    canPromote: Boolean(prorationLane) && prorationLane !== 'lane-ship',
    cardByKey: model.readSpecCards(editor),
    docHasLiveBlock: Boolean(nodesById(editor, model.MORPH_LIVE_BLOCK_ID)),
    emptyFrames: model.LANE_IDS.filter((id) => !lanes.includes(id))
      .map(model.frameIdOf)
      .join(' '),
    laneByShapeId,
    pendingCount: countTrackedDiffs(editor),
    specItems: model.readSpecItems(editor),
    summary: detectSpatialEdits(
      editor,
      baseline,
      quote,
      model.readDocQuote(editor),
      board
    ),
  };
};
export type MorphSnapshot = ReturnType<typeof readMorphSnapshot>;

/** Structural equality for the plain data in a morph snapshot. */
export const isSameData = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => isSameData(Reflect.get(a, key), Reflect.get(b, key)))
  );
};

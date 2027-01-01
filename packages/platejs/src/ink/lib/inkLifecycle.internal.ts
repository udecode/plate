import {
  blockOf,
  type Doc,
  type Editor,
  editorOf,
  type EditorState,
  facet,
  type Mapping,
  point,
  proposalScopeFacet,
  type Receipt,
  recordGet,
  recordSet,
  type Span,
  span,
  type Transaction,
} from '../../core';
import type {
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkMarkInput,
  InkRun,
} from '../types';
import { orUndefined } from './inkCodec.internal';
import { marginLinesOf, matchRuns } from './inkReflow.internal';
import {
  changedBlocks,
  COPIES,
  copiesOf,
  deleteMark,
  DIGITIZED,
  findBlock,
  type InkBlock,
  inkMark,
  inkPlacedIn,
  isLive,
  isPlacedAs,
  keepLive,
  lostCopies,
  MARKS,
  marksByBlock,
  placeMark,
} from './inkStore.internal';
import {
  holdsText,
  type InkStretch,
  inkText,
  type InkText,
  isTextBlock,
  lineStart,
  mapCopyText,
  mapSpan,
  readStretches,
} from './inkText.internal';

type Range = Pick<InkRun, 'end' | 'start'>;
type Piece = InkMarkInput['blocks'][number];
type TextBlock = InkBlock &
  InkText &
  Readonly<{ id: string; stretches: readonly InkStretch[] }>;
/** The blocks that have characters of an old block now, with the place of each character in their text, or -1. */
type Homes = ReadonlyMap<TextBlock, Int32Array>;
type OldBlock = TextBlock & Readonly<{ homes: Homes }>;
/** Two documents, and where the text of the first one is in the second. */
type Edit = Readonly<{
  after: EditorState;
  before: EditorState;
  map: (target: Span) => Mapping;
}>;

const textOf = (
  state: EditorState,
  block: InkBlock | null
): TextBlock | null =>
  block && isTextBlock(state.schema, block.node)
    ? {
        ...block,
        ...inkText(state.schema, block.node),
        id: typeof block.node.id === 'string' ? block.node.id : '',
        stretches: readStretches(state, block.start, block.end, block.root),
      }
    : null;
const isKept = (at: number) => at >= 0;
/** The place of a character in the document. */
const posOf = (stretches: readonly InkStretch[], offset: number) => {
  const found = stretches.findLast(({ start }) => start <= offset);
  const { pos, start } = found ?? stretches[0];
  return pos + offset - start;
};
/** The characters that a run stands on. A caret goes with the one before it. */
const charsOf = ({ end, start }: Range): Range => {
  const first = start === end ? Math.max(0, start - 1) : start;
  return { end: Math.max(end, first + 1), start: first };
};

/** Reads the old blocks of an edit, and follows their characters into the new document. */
const followText = ({ after, before, map }: Edit) => {
  const olds = new Map<string, OldBlock | null>();
  const news = new Map<string, TextBlock | null>();
  const blockAt = (pos: number, root?: string): TextBlock | null => {
    const found = blockOf(after, point(pos, root));
    if (!found) return null;
    const known = news.get(found.key);
    const block = known === undefined ? textOf(after, found) : known;
    news.set(found.key, block);
    return block;
  };
  const startHomes = ({ root, text }: TextBlock) => {
    const homes = new Map<TextBlock, Int32Array>();
    /** Notes that some characters stand side by side from a place on. */
    const keep = (start: number, end: number, pos: number) => {
      const block = blockAt(pos, root);
      const stretch = block?.stretches.findLast((each) => each.pos <= pos);
      if (!block || !stretch) return;
      const places = homes.get(block) ?? new Int32Array(text.length).fill(-1);
      const first = stretch.start + pos - stretch.pos;
      for (let at = start; at < end; at += 1) places[at] = first + at - start;
      homes.set(block, places);
    };
    return { homes, keep };
  };
  const trace = (block: TextBlock): Homes => {
    const { root, stretches, text } = block;
    const { homes, keep } = startHomes(block);
    const visit = (start: number, end: number, pos: number) => {
      const { pieces } = map(span(pos, pos + end - start, root));
      if (pieces.length === 0) return;
      const [{ anchor, focus }] = pieces;
      if (pieces.length === 1 && focus.pos - anchor.pos === end - start) {
        keep(start, end, anchor.pos);
        return;
      }
      let half = Math.floor((start + end) / 2);
      // The document has no place inside a surrogate pair.
      if (/[\uDC00-\uDFFF]/.test(text.charAt(half))) half += 1;
      if (half === start || half === end) return;
      visit(start, half, pos);
      visit(half, end, pos + half - start);
    };
    for (const { pos, start, text: own } of stretches) {
      visit(start, start + own.length, pos);
    }
    return homes;
  };
  const oldBlock = (id: string) => {
    const known = olds.get(id);
    if (known !== undefined) return known;
    const block = textOf(before, findBlock(before, id));
    const old = block && { ...block, homes: trace(block) };
    olds.set(id, old);
    return old;
  };
  /**
   * Finds deleted characters in what was written in their place, as when a
   * block comes back with another ID: all that was deleted there and all that
   * is new read the same from one end to the characters, or the whole block is
   * there in another place. `null` when nothing was written there.
   */
  const rewritten = (
    old: TextBlock,
    ranges: readonly Range[]
  ): Homes | null => {
    const { root, stretches, text: oldText } = old;
    const { homes, keep } = startHomes(old);
    let isWritten = false;
    for (const range of ranges) {
      const [head, tail] = [
        span(0, posOf(stretches, range.start), root),
        span(posOf(stretches, range.end - 1) + 1, before.doc.size(root), root),
      ].map(map);
      const from = head.pieces.at(-1)?.focus.pos ?? 0;
      const to = tail.pieces[0]?.anchor.pos ?? after.doc.size(root);
      const written = readStretches(after, from, to, root);
      isWritten ||= written.length > 0;
      const [first, last] = [head, tail].map(({ deleted }) =>
        deleted
          .filter(({ at }) => at && at.pos >= from && at.pos <= to)
          .map(
            ({ slice }) =>
              inkText(before.schema, { ...slice.value, type: '' }).text
          )
          .join('')
      );
      const text = written.map((each) => each.text).join('');
      const words = oldText.slice(range.start, range.end);
      const block = written.find((each) => each.text === oldText);
      const start = text.startsWith(first + words)
        ? first.length
        : text.endsWith(words + last)
          ? text.length - last.length - words.length
          : block && block.start + range.start;
      if (start === undefined) continue;
      const end = start + words.length;
      const back = range.start - start;
      for (const each of written) {
        const low = Math.max(each.start, start);
        const high = Math.min(each.start + each.text.length, end);
        if (low < high) keep(low + back, high + back, posOf([each], low));
      }
    }
    return isWritten ? homes : null;
  };
  /** The block that an empty one went into: the one before it, if there is one. */
  const blockBefore = ({ at, root }: TextBlock) => {
    const pos = map(span(0, at, root)).pieces.at(-1)?.focus.pos ?? 0;
    return pos > 0 ? blockAt(pos - 1, root) : null;
  };
  return { blockBefore, oldBlock, rewritten };
};

/** The place of marked words in a text that does not have them: beside the nearest text that is still there. */
const placeOf = (copy: InkCopy, { end, start }: Range, now: InkText) => {
  const map = mapCopyText(copy, now);
  const before = map.subarray(0, start).findLastIndex(isKept);
  const after = map.subarray(end).findIndex(isKept);
  return after !== -1 && (before === -1 || after < start - 1 - before)
    ? map[end + after] - 1
    : (map[before] ?? now.text.length) + 1;
};
/** A saved block with its lines and runs on the text that it has in a document, or null when its words are not there. */
const rebase = (
  copy: InkCopy,
  block: InkMarkBlock,
  before: InkText
): Piece | null => {
  if (holdsText(copy, before)) return { ...copy, ...block };
  const runs = matchRuns(copy, block, before) ?? [];
  if (runs.length === 0 && block.runs.length > 0) return null;
  const map = mapCopyText(copy, before);
  let end = 0;
  const lines = copy.lines.map((line, index): InkLine => {
    const last = map.subarray(0, line.end).findLast(isKept) ?? -1;
    const ends = runs.filter(({ copyEnd }) => copyEnd <= line.end);
    end = Math.max(end, last + 1, ...ends.map((run) => run.end));
    const isLast = index === copy.lines.length - 1;
    return { ...line, end: isLast ? before.text.length : end };
  });
  return { ...copy, ...block, text: before.text, lines, runs };
};

/** A block of a mark in the block where it is now. */
type Landing = Readonly<{
  home?: TextBlock;
  id: string;
  /** Nothing about it changed, or it is ink that waits for its words and keeps its copy of them. */
  isAsSaved: boolean;
  piece: Piece;
  /** Where its characters are at home. An empty block has none, and only takes its lines along. */
  places?: Int32Array;
}>;
/** Copies a block as it is now, with the lines and runs that its characters had where the mark was drawn. */
const compose = (
  home: TextBlock,
  parts: readonly Landing[],
  { direction }: InkMark
): Piece => {
  const lines: InkLine[] = [];
  const runs: InkRun[] = [];
  let [height, width] = [0, 0];
  let origin: Readonly<{ left: number; top: number }> | undefined;
  const startOf = ({ places }: Landing) => places?.find(isKept) ?? 0;
  for (const { piece, places } of parts.toSorted(
    (a, b) => startOf(a) - startOf(b)
  )) {
    const shown = piece.lines.flatMap((line, index) => {
      const start = lineStart(piece.lines, index);
      const own = places?.subarray(start, line.end) ?? [];
      const end = Math.max(-1, ...own) + 1;
      return end > 0 || !places ? [{ ...line, end }] : [];
    });
    const top = shown[0]?.top ?? 0;
    origin ??= { left: piece.left, top: piece.top + top };
    const dx = piece.left - origin.left;
    const dy = Math.max(height, piece.top + top - origin.top) - top;
    for (const line of shown) {
      const end = Math.max(lines.at(-1)?.end ?? 0, line.end);
      lines.push({ ...line, end, left: line.left + dx, top: line.top + dy });
    }
    for (const run of places ? piece.runs : []) {
      const isCaret = run.start === run.end;
      const share = run.width / Math.max(1, run.end - run.start);
      const { end: stop, start: first } = charsOf(run);
      for (let from = first, next = first; from < stop; from = next) {
        next += 1;
        const at = places?.[from] ?? -1;
        if (!isKept(at)) continue;
        while (next < stop && places?.[next] === at + next - from) next += 1;
        const [start, end] = isCaret ? [run.start, run.end] : [from, next];
        const before = direction === 'rtl' ? run.end - end : start - run.start;
        runs.push({
          end: at + end - from,
          left: run.left + dx + before * share,
          start: at + start - from,
          width: isCaret ? run.width : (end - start) * share,
        });
      }
    }
    const last = shown.at(-1);
    const bottom = last ? last.top + last.height : top;
    const isWhole = isKept(places?.at(-1) ?? 0);
    height = dy + (isWhole ? Math.max(bottom, piece.height) : bottom);
    width = Math.max(width, piece.width + dx);
  }
  const last = lines.pop();
  if (last) lines.push({ ...last, end: home.text.length });
  return {
    block: home.id,
    height,
    lines,
    runs: runs.sort((a, b) => a.start - b.start),
    text: home.text,
    width,
    ...(origin ?? { left: 0, top: 0 }),
  };
};

/** Who moved the words: the edit that runs, an undo or a redo, or an edit that is over. */
type Mover = 'edit' | 'over' | 'undo';
type Follow = Edit &
  Readonly<{
    /** Whether ink leaves with deleted words. The ink of others does not, because an undo brings back words alone. */
    canLose: boolean;
    mover: Mover;
    text: ReturnType<typeof followText>;
  }>;

/** Finds where one block of a mark is after an edit. Nowhere when its words were deleted. */
const landingsOf = (
  { after, before, canLose, mover, text }: Follow,
  mark: InkMark,
  index: number
): readonly Landing[] => {
  const copy = copiesOf(mark)[index];
  const id = copy.block;
  const own = { ...copy, ...mark.blocks[index] };
  const stay = { id, isAsSaved: true, piece: own };
  if (!findBlock(before, id)) return [stay];
  const holder = findBlock(after, id);
  const isThere = holder !== null;
  const leave = canLose ? [] : [stay];
  const old = text.oldBlock(id);
  if (!old) return isThere ? [stay] : leave;
  const piece = rebase(copy, mark.blocks[index], old);
  // Ink on no words goes with the text of its block, and ink on words that are not there now with what is left of them.
  const isBeside = !piece || (!mark.margin && piece.runs.length === 0);
  const whole = [{ end: old.text.length, start: 0 }];
  let ranges = isBeside ? whole : piece.runs.map(charsOf);
  if (piece && mark.margin) {
    const { from, to } = marginLinesOf(piece.lines, mark, piece.top);
    const end = piece.lines[to]?.end ?? old.text.length;
    ranges = [charsOf({ end, start: lineStart(piece.lines, from) })];
  }
  let kept = old.homes;
  const homesOf = () =>
    [...kept]
      .filter(([, places]) =>
        ranges.some(({ end, start }) =>
          places.subarray(start, end).some(isKept)
        )
      )
      .map(([home]) => home)
      .sort((a, b) => a.at - b.at);
  let homes = homesOf();
  if (homes.length === 0 && mark.margin && !isThere) {
    ranges = whole;
    homes = homesOf().slice(0, 1);
  }
  if (homes.length === 0 && old.text) {
    const found = text.rewritten(old, ranges);
    kept = found ?? kept;
    homes = homesOf();
    if (homes.length === 0 && holder) {
      const isEmptied =
        old.text.trim() && !inkText(after.schema, holder.node).text.trim();
      const isCut = isBeside ? isEmptied : !found && !mark.margin;
      return isCut && !recordGet(after, DIGITIZED, mark.id) ? leave : [stay];
    }
  } else if (!old.text && !isThere) {
    homes = [text.blockBefore(old)].flatMap((home) => home ?? []);
  }
  if (!piece) {
    const at = placeOf(copy, own.runs[0], old);
    const home =
      homes.find((each) => matchRuns(copy, mark.blocks[index], each)) ??
      homes.find((each) => isKept(kept.get(each)?.[at] ?? -1));
    // An undo can bring the words back to where they were.
    if (!home && isThere) return [stay];
    homes = home ? [home] : homes.slice(0, 1);
  } else if (isBeside && homes.length > 0) {
    homes = [homes.find((home) => home.id === id) ?? homes[0]];
  }
  // Without an id, ink cannot name the block that its words are in.
  homes = homes.filter((home) => home.id);
  if (homes.length === 0) return isThere ? [stay] : leave;
  const isSame = homes.length === 1 && homes[0].id === id;
  // The same word twice can hide which one is marked, but its characters know.
  const isHidden = () => {
    const places = kept.get(homes[0]);
    return (
      mover !== 'undo' &&
      places &&
      piece?.runs.length &&
      !matchRuns(copy, mark.blocks[index], homes[0]) &&
      ranges.every(
        ({ end, start }) => mapSpan(places, start, end) !== undefined
      )
    );
  };
  // The saved text of words that are not there now has other offsets than the text of the block.
  const saved = piece ? null : mapCopyText(copy, old);
  return homes.map((home) => {
    const places = kept.get(home);
    return {
      home,
      id: home.id,
      isAsSaved: !piece || (isSame && !isHidden()),
      piece: piece ?? { ...own, block: home.id },
      places:
        saved && places ? saved.map((each) => places[each] ?? -1) : places,
    };
  });
};

/**
 * Where a mark is after an edit, or null when it stays as it is. New blocks
 * take the place of the one that they come from. An empty list says that the
 * words of the mark are deleted.
 */
const followMark = (follow: Follow, mark: InkMark): readonly Piece[] | null => {
  const copies = copiesOf(mark);
  const byBlock = new Map<string, Landing[]>();
  for (const index of copies.keys()) {
    for (const landing of landingsOf(follow, mark, index)) {
      const all = byBlock.get(landing.id) ?? [];
      byBlock.set(landing.id, [...all, landing]);
    }
  }
  const landings = [...byBlock.values()].map((all) => {
    const [first] = all;
    const moved = all.filter(({ home }) => home);
    const home = moved[0]?.home;
    if (!home || (all.length === 1 && first.isAsSaved)) return first;
    const piece = compose(home, moved, mark);
    const hadWords = moved.some((each) => each.places && each.piece.runs[0]);
    // Ink waits while none of its words are there.
    return hadWords && piece.runs.length === 0
      ? first
      : { ...first, isAsSaved: false, piece };
  });
  const isSame =
    landings.length === copies.length &&
    landings.every(
      ({ id, isAsSaved }, at) => isAsSaved && id === copies[at].block
    );
  return isSame
    ? null
    : landings.map(({ id, piece }) => ({ ...piece, block: id }));
};

/** Whether all characters of a block are still in it. */
const isSettled = ({ homes, id }: OldBlock) =>
  [...homes].some(([home, places]) => home.id === id && places.every(isKept));
/** Moves ink with its words, unless whoever moved the words did so. */
const moveInk = (
  tx: Transaction,
  edit: Edit,
  blocks: ReadonlySet<string>,
  mover: Mover,
  canLose: boolean,
  isAsked: (id: string) => boolean = () => true
): void => {
  const { before } = edit;
  const text = followText(edit);
  const follow = { ...edit, canLose, mover, text };
  const onBlocks = marksByBlock(before);
  const ids = [...blocks].flatMap((id) => {
    const old = text.oldBlock(id);
    return old && isSettled(old) ? [] : [...(onBlocks.get(id) ?? [])];
  });
  for (const id of new Set(ids)) {
    const mark = inkMark(before, id);
    const now = inkMark(tx, id);
    if (!mark || !now || !isAsked(id)) continue;
    const isMoved = !isPlacedAs(before, tx, id);
    // Two people can move the same words at once, and only the last record counts.
    const isLeft = () => isLive(tx, now) || !isLive(before, mark);
    const isDone = {
      edit: () => isMoved,
      over: () => isMoved && isLeft(),
      // An edit that wrote nothing about a mark did not move it, unless the mark came later.
      undo: () =>
        isMoved ||
        (isLeft() && copiesOf(mark).every(({ block }) => findBlock(tx, block))),
    }[mover]();
    const pieces = isDone ? null : followMark(follow, mark);
    if (pieces?.length === 0) deleteMark(tx, id);
    // A copy that the codec refuses leaves the mark where it was.
    else if (pieces) orUndefined(() => placeMark(tx, now, pieces));
  }
};

const started = new WeakMap<Doc, Transaction>();
/** The editors that got edits from a room. The undo steps of the others have all that they moved. */
const shared = new WeakSet<Editor>();
/** Remembers the transaction of an edit, for the rule that corrects it. */
export const startInkEdit = (tx: Transaction): void => {
  started.set(tx.start.doc, tx);
};
/**
 * Moves ink inside of the edit that moves its words, so both are one change
 * and one undo step. Ink that the edit itself put somewhere goes with the words
 * from there on. A suggestion moves no ink until it is accepted.
 */
export const followInkEdit = (old: Doc, next: Doc): readonly [] => {
  const tx = started.get(old);
  if (!tx || tx.state.doc !== next) return [];
  const placed = inkPlacedIn(tx).map(({ ids, state }) => ({
    ids: new Set(ids),
    state,
  }));
  if (placed.length === 0 && marksByBlock(tx.start).size === 0) return [];
  const [scope] = facet(tx, proposalScopeFacet);
  if (scope?.proposal(editorOf(tx).state)) return [];
  const { state: after } = tx;
  const follow = (before: EditorState, isAsked: (id: string) => boolean) => {
    const blocks = changedBlocks(before, after);
    if (blocks.size === 0) return;
    const map = (target: Span) => next.locate(before.doc.anchor(target));
    moveInk(tx, { after, before, map }, blocks, 'edit', true, isAsked);
  };
  follow(tx.start, (id) => !placed.some(({ ids }) => ids.has(id)));
  for (const { ids, state } of placed) follow(state, (id) => ids.has(id));
  return [];
};

/** Moves ink in a copy of a document that suggestions changed, as it moves when they are accepted. */
export const followInkInto = (
  copy: Editor,
  before: EditorState,
  map: Edit['map']
): void => {
  const edit = { after: copy.state, before, map };
  const blocks = new Set(marksByBlock(before).keys());
  copy.update((tx) => moveInk(tx, edit, blocks, 'edit', true));
};

/** The marks that an undo or a redo took away, each with the last document that had it. */
const undone = new WeakMap<Editor, Map<string, EditorState>>();
/**
 * The marks that an undo or a redo brought back, each with the document that it
 * was on. Others can have moved its words while it was gone.
 */
const returnedBy = (
  editor: Editor,
  { after, before }: Receipt
): ReadonlyArray<readonly [id: string, state: EditorState]> => {
  const gone = undone.get(editor) ?? new Map<string, EditorState>();
  undone.set(editor, gone);
  const [was, now] = [before, after].map(({ doc }) => doc.records(MARKS));
  for (const id of Object.keys(was)) if (!now[id]) gone.set(id, before);
  return [...gone].filter(([id]) => now[id] && gone.delete(id));
};

/**
 * Repairs what nobody could write in the edit itself: ink that somebody drew
 * while another person moved its words, and ink on words that an undo, an
 * accepted suggestion or the kernel moves after the rules ran. Everyone who had
 * the ink on its words writes the same records.
 */
export const followInkCommit = (editor: Editor, receipt: Receipt): void => {
  const { after, before, change } = receipt;
  const { origin } = change;
  const lost = lostCopies(receipt);
  let blocks = changedBlocks(before, after);
  if (blocks.size === 0) keepLive(receipt);
  let edit: Edit = receipt;
  if (origin === 'user') {
    const ruled = started.get(before.doc)?.state ?? after;
    const map = (target: Span) => after.doc.locate(ruled.doc.anchor(target));
    edit = { after, before: ruled, map };
    blocks = changedBlocks(ruled, after);
    undone.delete(editor);
  }
  const isUndo = origin === 'undo' || origin === 'redo';
  if (origin === 'remote') shared.add(editor);
  if (isUndo && !shared.has(editor)) return;
  const returned = isUndo ? returnedBy(editor, receipt) : [];
  if (
    editor.readOnly ||
    (blocks.size === 0 && lost.length === 0 && returned.length === 0)
  ) {
    return;
  }
  // The person who edits also writes their own ink, and one undo takes both back.
  const canLose = origin === 'user' || origin === 'review';
  editor.update(
    (tx) => {
      for (const { id, record } of lost) recordSet(tx, COPIES, id, record);
      moveInk(tx, edit, blocks, isUndo ? 'undo' : 'over', canLose);
      for (const [id, state] of returned) {
        const map = (target: Span) =>
          after.doc.locate(state.doc.anchor(target));
        const was = { after, before: state, map };
        const on = changedBlocks(state, after);
        moveInk(tx, was, on, 'over', false, (each) => each === id);
      }
    },
    { ...(canLose ? { merge: true } : { save: false }), tags: ['ink:follow'] }
  );
};

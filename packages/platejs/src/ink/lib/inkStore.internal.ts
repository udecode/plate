import {
  byId,
  contributionFacet,
  type Doc,
  type Editor,
  type EditorState,
  elementOf,
  facet,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  pluginStoreFacet,
  type Point,
  type Props,
  provide,
  type Reader,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  span,
  stateOf,
  type Transaction,
} from '../../core';
import { sameJson } from '../../core/json';
import { nanoid } from '../../core/nanoid';
import type {
  InkCopy,
  InkDigitizedMeta,
  InkMark,
  InkMarkInput,
  InkViewState,
} from '../types';
import { decodeCopy, decodeMark, encodeMark } from './inkCodec.internal';
import { matchRuns } from './inkReflow.internal';
import { digest, INK_VOID, inkText, isVoidBlock } from './inkText.internal';

export const COPIES = 'ink-copies';
export const DIGITIZED = 'ink-digitized';
export const MARKS = 'ink-marks';
/**
 * Where a mark went with its words since somebody drew it. It is not in the
 * record of the mark: whoever moves the words would write over the drawing
 * then, and its author could not undo it any more.
 */
export const PLACES = 'ink-places';
export const ROUNDS = 'ink-rounds';
type InkSet =
  | typeof COPIES
  | typeof DIGITIZED
  | typeof MARKS
  | typeof PLACES
  | typeof ROUNDS;

/** What another plugin offers under an id, when it is there. */
export const offeredBy = (editor: Editor, id: string): unknown =>
  facet(editor, contributionFacet).find((entry) => entry.id === id)?.value;
/** The ids in a set. In a transaction, also what it wrote so far. */
export const recordIds = (reader: Reader, set: InkSet): readonly string[] =>
  Object.keys(stateOf(reader).doc.records(set));
const copyIdsOf = (record: Props | undefined): readonly string[] =>
  typeof record?.copies === 'string'
    ? record.copies.split(' ').filter(Boolean)
    : [];
/** The copies that the marks are on, and those that they were drawn on. */
export const namedCopies = (reader: Reader): ReadonlySet<string> =>
  new Set(
    recordIds(reader, MARKS).flatMap((id) =>
      [MARKS, PLACES].flatMap((set) => copyIdsOf(recordGet(reader, set, id)))
    )
  );
const stamps = new WeakMap<Props, string>();
/** Names the place where a mark was drawn, so that a later place counts only for that one. */
const stampOf = (record: Props): string => {
  const { copies, origins, points, runs = null } = record;
  const stamp =
    stamps.get(record) ??
    digest(JSON.stringify([copies, origins, points, runs]));
  stamps.set(record, stamp);
  return stamp;
};
const atPlace = (record: Props, place: Props): Props => {
  const { copies, of, origins, runs } = place;
  return of === stampOf(record)
    ? { ...record, copies, origins, ...(runs !== undefined && { runs }) }
    : record;
};
const placed = new WeakMap<Props, Readonly<{ place: Props; record: Props }>>();
/** The record of a mark with the place where it is now. */
export const markRecord = (reader: Reader, id: string): Props | undefined => {
  const record = recordGet(reader, MARKS, id);
  const place = record && recordGet(reader, PLACES, id);
  if (!place) return record;
  const known = placed.get(record);
  if (known?.place === place) return known.record;
  const now = atPlace(record, place);
  placed.set(record, { place, record: now });
  return now;
};
type Records<R> = Readonly<Record<string, Readonly<Record<string, R>>>>;
/**
 * The records of a document for somebody who can only read it. Each mark is
 * where its words are now, and `ink-places`, which says how it got there, is
 * not in them.
 */
export const foldInkPlaces = <R extends object>(
  records: Records<R>
): Records<R> => {
  const { [PLACES]: places, ...rest } = records;
  const marks = rest[MARKS];
  if (!places || !marks) return rest;
  const folded = Object.entries(marks).map(([id, record]) => {
    const place = Object.hasOwn(places, id) ? places[id] : undefined;
    return [
      id,
      place ? (atPlace(record as Props, place as Props) as R) : record,
    ];
  });
  return { ...rest, [MARKS]: Object.fromEntries(folded) };
};
/** Whether a mark is in the same place in two documents. Its pen can differ. */
export const isPlacedAs = (a: Reader, b: Reader, id: string): boolean => {
  const [now, was] = [a, b].map((reader) => markRecord(reader, id));
  return now && was ? stampOf(now) === stampOf(was) : now === was;
};
/** Keeps what is read from the marks until one of their records changes. */
const perMarks = <R extends Reader, T>(read: (reader: R) => T) => {
  // The document keeps a set as the same object while none of its records changes.
  const known = new WeakMap<
    object,
    Readonly<{ sets: readonly object[]; value: T }>
  >();
  return (reader: R): T => {
    const { doc } = stateOf(reader);
    const sets = [COPIES, PLACES].map((set) => doc.records(set));
    const marks = doc.records(MARKS);
    const last = known.get(marks);
    if (last?.sets.every((set, at) => set === sets[at])) return last.value;
    const value = read(reader);
    known.set(marks, { sets, value });
    return value;
  };
};
type OnBlocks = ReadonlyMap<string, ReadonlySet<string>>;
/** The marks on each block that has any. */
export const marksByBlock =
  /*#__PURE__*/
  perMarks((reader: Reader): OnBlocks => {
    const onBlocks = new Map<string, Set<string>>();
    for (const id of recordIds(reader, MARKS)) {
      for (const copyId of copyIdsOf(markRecord(reader, id))) {
        const block = recordGet(reader, COPIES, copyId)?.block;
        if (typeof block !== 'string') continue;
        onBlocks.set(block, (onBlocks.get(block) ?? new Set()).add(id));
      }
    }
    return onBlocks;
  });
const topNodes = (doc: Doc, from: number, to: number, root?: string) => {
  const found: NodeJSON[] = [];
  const start = to > from && doc.point([from], 0, root);
  if (!start) return found;
  const nodes: Iterator<readonly [NodeKey, Point, NodeJSON], unknown, boolean> =
    doc.nodes(span(start.pos, doc.size(root), root))[Symbol.iterator]();
  while (found.length < to - from) {
    const step = nodes.next(true);
    if (step.done) break;
    found.push(step.value[2]);
  }
  return found;
};

/**
 * The marked blocks that differ between two documents: changed, added or gone.
 * `receipt.dirty` cannot tell, because a deleted block leaves nothing dirty.
 */
export const changedBlocks = (
  before: EditorState,
  after: EditorState
): ReadonlySet<string> => {
  const [old, now] = [before.doc, after.doc];
  const changed = new Set<string>();
  const marked = marksByBlock(before);
  if (marked.size === 0 || old === now) return changed;
  for (const root of new Set([undefined, ...old.roots(), ...now.roots()])) {
    const ranges = now.splices(old, root);
    let gone = ranges.flatMap(([from, to]) => topNodes(old, from, to, root));
    let come = ranges.flatMap((range) =>
      topNodes(now, range[2], range[3], root)
    );
    // An unchanged node is the same object, so only the ways to a change are followed.
    while (gone.length + come.length > 0) {
      const [known, kept] = [new Set(gone), new Set(come)];
      gone = gone.filter((node) => !kept.has(node));
      come = come.filter((node) => !known.has(node));
      for (const node of [...gone, ...come]) {
        if (
          isElementNode(node) &&
          typeof node.id === 'string' &&
          marked.has(node.id)
        ) {
          changed.add(node.id);
        }
      }
      [gone, come] = [gone, come].map((nodes) =>
        nodes.flatMap((node) => (isElementNode(node) ? node.children : []))
      );
    }
  }
  return changed;
};

/**
 * The copies that a commit deleted while a mark names them. Two people who
 * mark the same text share its copy, and an undo by one takes it back.
 */
export const lostCopies = ({ after, before }: Receipt) => {
  const saved = before.doc.records(COPIES);
  const now = after.doc.records(COPIES);
  if (saved === now) return [];
  const lost = Object.keys(saved).filter((id) => !now[id]);
  const named = lost.length > 0 ? namedCopies(after) : undefined;
  return lost.flatMap((id) =>
    named?.has(id) ? [{ id, record: saved[id] }] : []
  );
};
export type InkBlock = NonNullable<ReturnType<typeof elementOf>>;
export const findBlock = (reader: Reader, id: string): InkBlock | null => {
  const state = stateOf(reader);
  let key = byId(state, id);
  for (const root of key ? [] : state.doc.roots()) {
    key ??= byId(state, id, root);
  }
  return key && elementOf(state, key);
};
// The document keeps an unchanged record as the same object.
const decodedCopies = new WeakMap<Props, InkCopy | undefined>();
const decodedMarks = new WeakMap<
  Props,
  Readonly<{ from: ReadonlyArray<InkCopy | undefined>; mark?: InkMark }>
>();
const copiesByMark = new WeakMap<InkMark, readonly InkCopy[]>();
/** Reads the saved copy of a block's text by its ID, if it is there. */
export const inkCopy = (reader: Reader, id: string): InkCopy | undefined => {
  const record = recordGet(reader, COPIES, id);
  if (!record) return undefined;
  if (!decodedCopies.has(record)) {
    decodedCopies.set(record, decodeCopy(id, record));
  }
  return decodedCopies.get(record);
};
/** Looks up an ink mark by its ID. */
export const inkMark = (reader: Reader, id: string): InkMark | undefined => {
  const record = markRecord(reader, id);
  if (!record) return undefined;
  const from = copyIdsOf(record).map((copyId) => inkCopy(reader, copyId));
  const known = decodedMarks.get(record);
  if (known?.from.every((copy, at) => copy === from[at])) return known.mark;
  const mark = decodeMark(id, record, from);
  decodedMarks.set(record, { from, mark });
  if (!mark) return undefined;
  copiesByMark.set(
    mark,
    from.flatMap((copy) => copy ?? [])
  );
  return mark;
};

/** The copies of the blocks of a mark, in their order. */
export const copiesOf = (mark: InkMark): readonly InkCopy[] =>
  copiesByMark.get(mark) ?? [];
export const byTime = (a: InkMark, b: InkMark) =>
  a.at - b.at || (a.id < b.id ? -1 : 1);
type Lists = Partial<Record<'live' | 'marks' | 'shown', readonly InkMark[]>>;
const listsByEditor = new WeakMap<Editor, Lists>();
/** Gives a list that reads as before as the same object, so views that show it can skip it. */
const steady = (
  editor: Editor,
  name: keyof Lists,
  marks: readonly InkMark[]
): readonly InkMark[] => {
  const lists = listsByEditor.get(editor) ?? {};
  const last = lists[name];
  if (
    last?.length === marks.length &&
    marks.every((mark, at) => mark === last[at])
  ) {
    return last;
  }
  lists[name] = Object.freeze(marks);
  listsByEditor.set(editor, lists);
  return marks;
};
/** Returns all stored ink marks that can be read, the oldest first. */
export const inkMarks: (editor: Editor) => readonly InkMark[] =
  /*#__PURE__*/
  perMarks((editor: Editor) => {
    const ids = recordIds(editor, MARKS);
    const found = ids.flatMap((id) => inkMark(editor, id) ?? []);
    return steady(editor, 'marks', found.sort(byTime));
  });
export const idsIn = (value: unknown): readonly string[] => {
  const ids: readonly unknown[] = Array.isArray(value) ? value : [];
  return [
    ...new Set(
      ids.filter((id): id is string => typeof id === 'string' && id !== '')
    ),
  ];
};
export const digitizedFields = (
  record: Props | InkDigitizedMeta
): InkDigitizedMeta => {
  const { at, by, roundId } = record;
  const changeIds = idsIn(record.changeIds);
  const threadIds = idsIn(record.threadIds);
  return {
    ...(typeof at === 'number' && Number.isFinite(at) && { at }),
    ...(typeof by === 'string' && by && { by }),
    ...(changeIds.length > 0 && { changeIds }),
    ...(typeof roundId === 'string' && roundId && { roundId }),
    ...(threadIds.length > 0 && { threadIds }),
  };
};
const linkedChanges = ({ changeIds, threadIds }: InkDigitizedMeta) =>
  threadIds ? undefined : changeIds;
/** What dealt with a mark. A mark whose suggestions were all rejected still waits for an answer. */
export const readDigitized = (
  editor: Editor,
  id: string,
  reader: Reader = editor
): InkDigitizedMeta | undefined => {
  const record = recordGet(reader, DIGITIZED, id);
  if (!record) return undefined;
  const meta = digitizedFields(record);
  const review = offeredBy(editor, 'authored.changes') as
    | ((editor: Editor) => Readonly<{ outcome: (id: string) => unknown }>)
    | undefined;
  const outcomeOf =
    review?.(editor).outcome ??
    ((change: string) =>
      recordGet(reader, 'authored-verdicts', change)?.outcome);
  return linkedChanges(meta)?.every(
    (change) => outcomeOf(change) === 'rejected'
  )
    ? undefined
    : meta;
};
/** Returns the marks that nobody dealt with yet. */
export const inkShownMarks = (editor: Editor): readonly InkMark[] => {
  const marks = inkMarks(editor);
  // A verdict on a suggestion can bring back the ink that led to it, and is not in the document.
  return recordIds(editor, DIGITIZED).length > 0
    ? steady(
        editor,
        'shown',
        marks.filter(({ id }) => !readDigitized(editor, id))
      )
    : marks;
};
/** Whether the blocks of a mark still have the words or media that it marks. */
export const isLive = (reader: Reader, mark: InkMark): boolean => {
  const { schema } = stateOf(reader);
  return mark.blocks.every((block) => {
    const copy = inkCopy(reader, block.copy);
    const holder = copy && findBlock(reader, copy.block);
    if (!holder) return false;
    const now = inkText(schema, holder.node);
    return copy.lines.length === 0
      ? isVoidBlock(schema, holder.node) &&
          (copy.voids === undefined || copy.voids === now.voids)
      : mark.margin !== undefined || matchRuns(copy, block, now) !== null;
  });
};
type Live = Readonly<Record<'live' | 'shown', readonly InkMark[]>>;
const liveByDoc = new WeakMap<Doc, Live>();
/**
 * Says that a commit changed no marked block. The same marks are live then,
 * unless it changed which marks there are or what they are on: a mark that is
 * gone for a while does not hear what happens to its block.
 */
export const keepLive = ({ after, before }: Receipt): void => {
  const known = liveByDoc.get(before.doc);
  const isSame = [COPIES, DIGITIZED, MARKS, PLACES].every(
    (set) => before.doc.records(set) === after.doc.records(set)
  );
  if (known && isSame) liveByDoc.set(after.doc, known);
};
/** Returns the shown marks whose blocks still have the words or media they mark. */
export const inkLiveMarks = (editor: Editor): readonly InkMark[] => {
  const { doc } = editor.state;
  const shown = inkShownMarks(editor);
  const known = liveByDoc.get(doc);
  if (known?.shown === shown) return known.live;
  const live = steady(
    editor,
    'live',
    shown.filter((mark) => isLive(editor, mark))
  );
  liveByDoc.set(doc, { live, shown });
  return live;
};
export const authorOf = (editor: Editor): string => editor.userId || 'local';
type PlacedIn = Array<{ ids: Set<string>; state: EditorState }>;
const placedIn = new WeakMap<Transaction, PlacedIn>();
/** The marks that a transaction put somewhere, each with the document that it put them on. */
export const inkPlacedIn = (tx: Transaction): Readonly<PlacedIn> =>
  placedIn.get(tx) ?? [];
/** Says that a mark is on the words of the document as it is now, for what the transaction does to them next. */
export const notePlaced = (tx: Transaction, id: string): void => {
  const { state } = tx;
  const all = placedIn.get(tx) ?? [];
  const last = all.at(-1);
  for (const { ids } of all) ids.delete(id);
  const isSameText =
    last &&
    [undefined, ...state.doc.roots()].every(
      (root) => state.doc.splices(last.state.doc, root).length === 0
    );
  if (isSameText) {
    last.ids.add(id);
    last.state = state;
  } else {
    all.push({ ids: new Set([id]), state });
  }
  placedIn.set(tx, all);
};
/** Writes the copies that a mark needs, and returns its record. */
const encodeIn = (
  tx: Transaction,
  input: InkMarkInput,
  author: string
): Props => {
  const encoded = encodeMark(input, author, (block, text) => {
    const holder =
      !text || text.includes(INK_VOID) ? findBlock(tx, block) : null;
    const now = holder && inkText(tx.state.schema, holder.node);
    return now?.text === text ? now.voids : undefined;
  });
  const copies = encoded.copies.map(({ id: name, record }) => {
    const saved = recordGet(tx, COPIES, name);
    if (saved && sameJson(saved, record)) return name;
    const copyId = saved ? `${name}_${nanoid()}` : name;
    recordSet(tx, COPIES, copyId, record);
    return copyId;
  });
  return { ...encoded.record, copies: copies.join(' ') };
};
/** Adds a mark, or draws one again in another place. That one keeps its pen and its author. */
export const writeMark = (
  tx: Transaction,
  id: string,
  input: InkMarkInput,
  author: string
): void => {
  const encoded = encodeIn(tx, input, author);
  const saved = recordGet(tx, MARKS, id);
  const { at, author: by, color, opacity, size, style, ...place } = encoded;
  const { reach, runs, side, ...known } = saved ?? {
    at,
    author: by,
    color,
    opacity,
    size,
    ...(style !== undefined && { style }),
  };
  recordSet(tx, MARKS, id, { ...known, ...place });
  if (recordGet(tx, PLACES, id)) recordDelete(tx, PLACES, id);
  notePlaced(tx, id);
};
/** Puts a mark on the blocks where its words are now, and leaves its drawing as it is. */
export const placeMark = (
  tx: Transaction,
  { author, ...mark }: InkMark,
  blocks: InkMarkInput['blocks']
): void => {
  const { id } = mark;
  const drawn = recordGet(tx, MARKS, id);
  if (!drawn) return;
  const { copies, origins, runs } = encodeIn(tx, { ...mark, blocks }, author);
  const isBack =
    copies === drawn.copies && origins === drawn.origins && runs === drawn.runs;
  if (!isBack) {
    const place = { copies, of: stampOf(drawn), origins };
    recordSet(tx, PLACES, id, runs === undefined ? place : { ...place, runs });
  } else if (recordGet(tx, PLACES, id)) recordDelete(tx, PLACES, id);
  notePlaced(tx, id);
};

/**
 * Deletes a mark and what dealt with it. Its copies stay until the document is
 * opened again: someone else may be drawing on the same text right now.
 */
export const deleteMark = (tx: Transaction, id: string): void => {
  recordDelete(tx, MARKS, id);
  for (const set of [DIGITIZED, PLACES]) {
    if (recordGet(tx, set, id)) recordDelete(tx, set, id);
  }
};

const initialViewState = (): InkViewState => ({
  digitizedMode: 'hide',
  fingerDraws: false,
  hidden: false,
  hiddenAuthors: [],
  picked: [],
  printInk: true,
  replaying: false,
  ruler: { angle: 0, visible: false, x: 260, y: 180 },
  tool: null,
});
export const inkViewStore = () =>
  provide(pluginStoreFacet, {
    initialState: initialViewState,
    initialViewState,
    key: 'ink',
  });

import {
  type EditorCommit,
  type EditorCoreStateView,
  ElementApi,
  getActiveEditorUpdateId,
  getEditorCommitValue,
  getInternalEditorRuntimeOwner,
  getRecordSetVersion,
  getSnapshotVersion,
  getValueRecords,
  type Node,
  type NodeKey,
  readCommitNodeKeys,
  type RecordSetVersion,
  recordSetChanges,
  readRecord,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  type RuntimeAnyEditor,
  withStoredAuthoredRead,
} from '../headlessCompat.internal';
import type { InkCopy, InkCopyPlace, InkMark } from '../types';
import { matchMarkBlock } from './inkAnchor.internal';
import {
  cached,
  COPIES,
  copiesOf,
  DIGITIZED,
  hasChangeLinkedDigitized,
  isLiveVoidBlock,
  MARKS,
  markIn,
  readEffectiveDigitized,
  recordSetIds,
  referencedCopyIds,
} from './inkCodec.internal';
import { inkWorkMetrics } from './inkDiff.internal';
import { type InkText, inkHolds, inkText } from './inkMatch.internal';

export const isInkMarkShown = (
  digitized: RecordSetVersion | undefined,
  id: string
) => digitized === undefined || readRecord(digitized, id) === undefined;

export const idOf = (node: Node | null | undefined): string | undefined =>
  node && ElementApi.isElement(node) && typeof node.id === 'string'
    ? node.id
    : undefined;

type BlockHolder = ReturnType<typeof readShownElementById>;

type BlockEntry = {
  copies: Map<string, InkCopy>;
  holder: BlockHolder | null;
  marks: Set<InkMark>;
  text?: InkText;
};

type InkPlaces = {
  blockOfKey: Map<NodeKey, string>;
  blocks: Map<string, BlockEntry>;
  copies: Map<string, InkCopy>;
  derivedShownMarks?: readonly InkMark[];
  held: Map<string, InkCopyPlace>;
  identity: object;
  indexed: Map<InkMark, InkIndexedMark>;
  liveMarks?: readonly InkMark[];
  liveMarksListed?: readonly InkMark[];
  schema: InkState['schema'];
};

type MarkSetIndex = {
  byBlock?: ReadonlyMap<string, readonly string[]>;
  marks?: readonly InkMark[];
  shownByDigitized?: WeakMap<object, readonly InkMark[]>;
};

type CommittedPlaces = {
  places: InkPlaces;
  sets: Record<
    typeof COPIES | typeof DIGITIZED | typeof MARKS,
    RecordSetVersion
  >;
  version: number;
};

type InkState = EditorCoreStateView;

export type InkPlaceRead = Readonly<{
  copy: (id: string) => InkCopy | undefined;
  editor: RuntimeAnyEditor;
  state: InkState;
}>;

export type InkIndexedMark = Readonly<{
  aligned: boolean;
  copies: readonly InkCopy[];
}>;

const committed = new WeakMap<object, CommittedPlaces>();
const shownPlaces = new WeakMap<
  object,
  Readonly<{ places: InkPlaces; version: number }>
>();
const markSetIndexes = new WeakMap<object, WeakMap<object, MarkSetIndex>>();
const EMPTY_SET = {} as NonNullable<RecordSetVersion>;

export const byMark = (a: InkMark, b: InkMark) =>
  a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const getMarkSetIndex = (
  marks: RecordSetVersion | undefined,
  copies: RecordSetVersion | undefined
): MarkSetIndex =>
  cached(
    cached(markSetIndexes, marks ?? EMPTY_SET, () => new WeakMap()),
    copies ?? EMPTY_SET,
    () => ({})
  );

const collectDecodedMarks = (
  saved: RecordSetVersion | undefined,
  copies: RecordSetVersion | undefined,
  include?: (id: string) => boolean
): readonly InkMark[] => {
  if (!saved || !copies) return Object.freeze([]);

  return Object.freeze(
    recordSetIds(saved)
      .flatMap((id) => {
        if (include && !include(id)) return [];
        const record = readRecord(saved, id);

        return (record && markIn(id, record, copies)) ?? [];
      })
      .sort(byMark)
  );
};

export const readInkMarks = (
  marks: RecordSetVersion | undefined,
  copies: RecordSetVersion | undefined
): readonly InkMark[] => {
  const index = getMarkSetIndex(marks, copies);

  return (index.marks ??= collectDecodedMarks(marks, copies));
};

export const readInkBlockIndex = (
  marks: RecordSetVersion | undefined,
  copies: RecordSetVersion | undefined
): ReadonlyMap<string, readonly string[]> => {
  const index = getMarkSetIndex(marks, copies);

  if (index.byBlock) return index.byBlock;

  inkWorkMetrics.indexBuilds += 1;

  const byBlock = new Map<string, string[]>();

  if (marks && copies) {
    for (const id of recordSetIds(marks)) {
      const rec = readRecord(marks, id);

      if (!rec) continue;
      const seenBlocks = new Set<string>();

      for (const copyId of copiesOf(rec) ?? []) {
        const copyRec = readRecord(copies, copyId);
        const blockId =
          copyRec && typeof copyRec.block === 'string' ? copyRec.block : null;

        if (!blockId || seenBlocks.has(blockId)) continue;
        seenBlocks.add(blockId);
        let list = byBlock.get(blockId);

        if (!list) byBlock.set(blockId, (list = []));
        list.push(id);
      }
    }
  }

  return (index.byBlock = byBlock);
};

export const readInkShownMarks = (
  read: InkPlaceRead,
  marks: RecordSetVersion | undefined,
  copies: RecordSetVersion | undefined,
  digitized: RecordSetVersion | undefined
): readonly InkMark[] => {
  if (!digitized) return readInkMarks(marks, copies);
  if (hasChangeLinkedDigitized(digitized)) {
    const build = () =>
      collectDecodedMarks(
        marks,
        copies,
        (id) => readEffectiveDigitized(read.editor, digitized, id) === undefined
      );

    if (
      readShownDocument(read.editor) ||
      getActiveEditorUpdateId(read.editor)
    ) {
      return build();
    }

    return (placesOf(read).derivedShownMarks ??= build());
  }

  const index = getMarkSetIndex(marks, copies);

  return cached((index.shownByDigitized ??= new WeakMap()), digitized, () =>
    collectDecodedMarks(marks, copies, (id) => isInkMarkShown(digitized, id))
  );
};

const setsOf = (records: ReturnType<typeof readShownRecords>) => ({
  [COPIES]: getRecordSetVersion(records, COPIES) ?? EMPTY_SET,
  [DIGITIZED]: getRecordSetVersion(records, DIGITIZED) ?? EMPTY_SET,
  [MARKS]: getRecordSetVersion(records, MARKS) ?? EMPTY_SET,
});

const emptyPlaces = (schema: InkState['schema']): InkPlaces => ({
  blockOfKey: new Map(),
  blocks: new Map(),
  copies: new Map(),
  held: new Map(),
  identity: schema.identity?.() ?? schema,
  indexed: new Map(),
  schema,
});

const placesOf = (read: InkPlaceRead): InkPlaces => {
  const owner = getInternalEditorRuntimeOwner(read.editor);
  const version = getSnapshotVersion(owner);
  const identity = read.state.schema.identity?.() ?? read.state.schema;
  const document =
    readShownDocument(read.editor) ??
    (getActiveEditorUpdateId(read.editor) ? read.state.value() : null);

  if (document) {
    const shown = shownPlaces.get(document);

    if (shown?.version === version && shown.places.identity === identity) {
      return shown.places;
    }
    const places = emptyPlaces(read.state.schema);

    shownPlaces.set(document, { places, version });

    return places;
  }

  const sets = setsOf(readShownRecords(read.editor));
  const kept = committed.get(owner);

  if (
    kept &&
    kept.version === version &&
    kept.places.identity === identity &&
    kept.sets[COPIES] === sets[COPIES] &&
    kept.sets[DIGITIZED] === sets[DIGITIZED] &&
    kept.sets[MARKS] === sets[MARKS]
  ) {
    return kept.places;
  }

  const places = emptyPlaces(read.state.schema);

  committed.set(owner, { places, sets, version });

  return places;
};

const holderText = (places: InkPlaces, entry: BlockEntry) =>
  entry.holder
    ? (entry.text ??= inkText(places.schema, entry.holder.node))
    : undefined;

const trackCopy = (
  places: InkPlaces,
  read: InkPlaceRead,
  copyId: string
): InkCopy | undefined => {
  let copy = places.copies.get(copyId);

  if (!copy) {
    copy = read.copy(copyId);
    if (!copy) return undefined;
    places.copies.set(copyId, copy);

    let block = places.blocks.get(copy.block);

    if (!block) {
      const holder = readShownElementById(read.editor, copy.block);

      block = { copies: new Map(), holder: holder ?? null, marks: new Set() };
      places.blocks.set(copy.block, block);
      if (holder) places.blockOfKey.set(holder.key, copy.block);
    }

    block.copies.set(copy.id, copy);
    if (block.holder) {
      const now = holderText(places, block);

      places.held.set(copy.id, {
        key: block.holder.key,
        kind: now && inkHolds(copy, now) ? 'live' : 'changed',
      });
    }
  }

  return copy;
};

const invalidateBlockMarks = (places: InkPlaces, entry: BlockEntry) => {
  for (const mark of entry.marks) {
    const indexed = places.indexed.get(mark);

    places.indexed.delete(mark);
    if (indexed) {
      for (const copy of indexed.copies) {
        const sibling = places.blocks.get(copy.block);

        if (sibling && sibling !== entry) sibling.marks.delete(mark);
      }
    }
  }
  entry.marks.clear();
};

const untrackCopy = (places: InkPlaces, copyId: string) => {
  const copy = places.copies.get(copyId);

  if (!copy) return;
  places.copies.delete(copyId);
  places.held.delete(copyId);

  const entry = places.blocks.get(copy.block);

  if (!entry) return;
  entry.copies.delete(copyId);
  invalidateBlockMarks(places, entry);
  if (entry.copies.size === 0) {
    if (entry.holder) places.blockOfKey.delete(entry.holder.key);
    places.blocks.delete(copy.block);
  }
};

export const advanceInkPlaces = (
  editor: RuntimeAnyEditor,
  commit: EditorCommit
) => {
  const owner = getInternalEditorRuntimeOwner(editor);
  const kept = committed.get(owner);

  if (!kept || commit.version <= kept.version) return;
  if (
    commit.version - 1 !== kept.version ||
    commit.changed.hasAny('replace') ||
    (kept.places.schema.identity?.() ?? kept.places.identity) !==
      kept.places.identity
  ) {
    committed.delete(owner);

    return;
  }

  const { places, sets } = kept;
  const { changed } = commit;
  const store = getValueRecords(getEditorCommitValue(commit));
  const changedIn = (set: keyof typeof sets) => {
    const before = sets[set];

    sets[set] = getRecordSetVersion(store, set) ?? EMPTY_SET;

    return recordSetChanges(before, sets[set]);
  };

  const copiesChanged = changedIn(COPIES);
  const marksChanged = changedIn(MARKS);
  const digitizedChanged = changedIn(DIGITIZED);

  for (const id of copiesChanged) untrackCopy(places, id);
  if (marksChanged.length > 0) {
    const changedIds = new Set(marksChanged);

    for (const [mark, indexed] of [...places.indexed.entries()]) {
      if (!changedIds.has(mark.id)) continue;
      places.indexed.delete(mark);
      for (const copy of indexed.copies) {
        places.blocks.get(copy.block)?.marks.delete(mark);
      }
    }
    if (places.copies.size > 0) {
      const referenced = referencedCopyIds(sets[MARKS]);

      for (const cid of [...places.copies.keys()]) {
        if (!referenced.has(cid)) untrackCopy(places, cid);
      }
    }
  }

  const moved = changed.hasAny('structure') || changed.hasAny('properties');
  const dirty: string[] = moved
    ? [...places.blocks.keys()]
    : [
        ...new Set(
          readCommitNodeKeys(commit).flatMap((key) => {
            const block = places.blockOfKey.get(key);

            return block === undefined ? [] : [block];
          })
        ),
      ];

  let anyBlockChanged = false;

  if (dirty.length > 0) {
    withStoredAuthoredRead(editor, () => {
      for (const blockId of dirty) {
        const entry = places.blocks.get(blockId);

        if (!entry) continue;
        const prevKey = entry.holder?.key;
        const prevNode = entry.holder?.node;

        if (entry.holder) places.blockOfKey.delete(entry.holder.key);
        const next = readShownElementById(editor, blockId);

        entry.holder = next ?? null;
        if (next) places.blockOfKey.set(next.key, blockId);
        if (prevKey === next?.key && prevNode === next?.node) continue;

        anyBlockChanged = true;
        entry.text = undefined;
        for (const copy of entry.copies.values()) {
          if (next) {
            const now = holderText(places, entry);

            places.held.set(copy.id, {
              key: next.key,
              kind: now && inkHolds(copy, now) ? 'live' : 'changed',
            });
          } else {
            places.held.delete(copy.id);
          }
        }
        invalidateBlockMarks(places, entry);
      }
    });
  }

  const recordInvalidated =
    copiesChanged.length > 0 ||
    marksChanged.length > 0 ||
    digitizedChanged.length > 0 ||
    (sets[DIGITIZED] !== EMPTY_SET &&
      hasChangeLinkedDigitized(sets[DIGITIZED]));

  if (recordInvalidated) places.derivedShownMarks = undefined;
  if (recordInvalidated || anyBlockChanged) {
    places.liveMarks = undefined;
    places.liveMarksListed = undefined;
  }

  kept.version = commit.version;
};

export const readInkPlace = (
  read: InkPlaceRead,
  copyId: string
): InkCopyPlace | undefined => {
  const places = placesOf(read);
  const copy = trackCopy(places, read, copyId);

  return copy ? places.held.get(copy.id) : undefined;
};

export const readInkIndexedMark = (
  read: InkPlaceRead,
  mark: InkMark
): InkIndexedMark | undefined => {
  const places = placesOf(read);
  const hit = places.indexed.get(mark);

  if (hit) return hit;

  const copies: InkCopy[] = [];
  let aligned = true;

  for (const block of mark.blocks) {
    const copy = trackCopy(places, read, block.copy);

    if (!copy) return undefined;
    copies.push(copy);
    if (!aligned) continue;

    const entry = places.blocks.get(copy.block);
    const place = places.held.get(copy.id);

    if (!place) {
      aligned = false;
    } else if (copy.lines.length === 0) {
      if (
        !isLiveVoidBlock(places.schema, entry?.holder?.node, copy.voids, () =>
          entry ? holderText(places, entry)?.voids : undefined
        )
      ) {
        aligned = false;
      }
    } else if (place.kind !== 'live' && !mark.margin) {
      const now = entry && holderText(places, entry);

      if (!now || matchMarkBlock(copy, block, now).kind === 'changed') {
        aligned = false;
      }
    }
  }

  for (const copy of copies) places.blocks.get(copy.block)?.marks.add(mark);
  const indexed: InkIndexedMark = { aligned, copies };

  places.indexed.set(mark, indexed);

  return indexed;
};

export const readInkLiveMarks = (
  read: InkPlaceRead & Readonly<{ marks: () => readonly InkMark[] }>
): readonly InkMark[] => {
  const places = placesOf(read);
  const shown = read.marks();

  if (places.liveMarks && places.liveMarksListed === shown) {
    return places.liveMarks;
  }

  const live = Object.freeze(
    shown.filter((mark) => readInkIndexedMark(read, mark)?.aligned === true)
  );

  places.liveMarks = live;
  places.liveMarksListed = shown;

  return live;
};

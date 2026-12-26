import {
  type Commit as EditorCommit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  nodeKey,
  type NodeKey,
  nodesById,
  type Path,
  recordsGet,
  valueGet,
} from '../../../core';
import { getRawDocumentValue } from '../../../core/commit-pipeline';
import type { InkCopy, InkCopyPlace, InkMark } from '../types';
import { matchMarkBlock } from './inkAnchor.internal';
import {
  cached,
  COPIES,
  DIGITIZED,
  getInternalEditorRuntimeOwner,
  getRecordSetVersion,
  getValueRecords,
  hasChangeLinkedDigitized,
  type InkSchemaLike,
  isLiveVoidBlock,
  MARKS,
  markIn,
  readEffectiveDigitized,
  readRecord,
  type RecordSetVersion,
  recordSetChanges,
  recordSetIds,
  referencedCopyIds,
} from './inkCodec.internal';
import { type InkText, inkHolds, inkText } from './inkMatch.internal';

type RuntimeAnyEditor = Editor;

export type EditorCoreStateView = Readonly<{
  nodes?: Readonly<{
    blocks: (options?: any) => Iterable<readonly [ElementNode, Path]>;
    byId: (
      id: string
    ) => Readonly<{ key: NodeKey; node: ElementNode; path: Path }> | undefined;
    children: (root?: string) => readonly Descendant[];
    get: (
      target: any,
      options?: any
    ) => readonly [Descendant, Path] | undefined;
  }>;
  schema: InkSchemaLike;
  value?: () => DocumentValue;
}>;

const STORED_AUTHORED_READ_DEPTH = new WeakMap<Editor, number>();

const isInStoredAuthoredRead = (editor: Editor): boolean =>
  (STORED_AUTHORED_READ_DEPTH.get(editor) ?? 0) > 0 ||
  (STORED_AUTHORED_READ_DEPTH.get(getInternalEditorRuntimeOwner(editor)) ?? 0) >
    0;

const findElementByIdInNodes = (
  nodes: readonly Descendant[],
  id: string,
  prefix: Path = []
): Readonly<{ node: ElementNode; path: Path }> | undefined => {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (!isElementNode(child)) continue;
    const path = [...prefix, i];
    if (child.id === id) return { node: child, path };
    const nested = findElementByIdInNodes(child.children, id, path);
    if (nested) return nested;
  }
  return undefined;
};

const readShownDocument = (editor: Editor): DocumentValue | undefined => {
  if (isInStoredAuthoredRead(editor)) return undefined;
  const shown = valueGet(editor);
  return shown === getRawDocumentValue(getInternalEditorRuntimeOwner(editor))
    ? undefined
    : shown;
};

export const readShownRecords = (
  editor: Editor
): Readonly<Record<string, Readonly<Record<string, unknown>>>> =>
  isInStoredAuthoredRead(editor)
    ? (getRawDocumentValue(getInternalEditorRuntimeOwner(editor)).records ?? {})
    : recordsGet(editor);

export const readShownElementById = (
  editor: Editor,
  id: string
):
  | Readonly<{
      element: ElementNode;
      key: NodeKey;
      node: ElementNode;
      path: Path;
    }>
  | undefined => {
  if (isInStoredAuthoredRead(editor)) {
    const owner = getInternalEditorRuntimeOwner(editor);
    const rawDoc = getRawDocumentValue(owner);
    let hit = findElementByIdInNodes(rawDoc.children, id);
    if (!hit) {
      for (const nodes of Object.values(rawDoc.roots ?? {})) {
        hit = findElementByIdInNodes(nodes, id);
        if (hit) break;
      }
    }
    if (!hit) return undefined;
    const shown = nodesById(editor, id);
    const key =
      shown?.key ?? nodeKey(owner, hit.node) ?? nodeKey(owner, hit.path) ?? id;
    return {
      element: hit.node,
      key,
      node: hit.node,
      path: hit.path,
    };
  }
  let found = nodesById(editor, id);
  if (!found) {
    for (const root of Object.keys(valueGet(editor).roots ?? {})) {
      found = nodesById(editor, id, root);
      if (found) break;
    }
  }

  if (!found || !isElementNode(found.node)) return undefined;

  return {
    element: found.node,
    key: found.key,
    node: found.node,
    path: found.path,
  };
};

const withStoredAuthoredRead = <T>(editor: Editor, fn: () => T): T => {
  const prev = STORED_AUTHORED_READ_DEPTH.get(editor) ?? 0;
  STORED_AUTHORED_READ_DEPTH.set(editor, prev + 1);
  try {
    return fn();
  } finally {
    if (prev <= 0) {
      STORED_AUTHORED_READ_DEPTH.delete(editor);
    } else {
      STORED_AUTHORED_READ_DEPTH.set(editor, prev);
    }
  }
};

const getSnapshotVersion = (editor: Editor): number => {
  try {
    return editor.state.version;
  } catch {
    return 0;
  }
};

const isInkMarkShown = (digitized: RecordSetVersion | undefined, id: string) =>
  digitized === undefined || readRecord(digitized, id) === undefined;

export const idOf = (
  node: Descendant | null | undefined
): string | undefined =>
  node && isElementNode(node) && typeof node.id === 'string'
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

    if (readShownDocument(read.editor)) {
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
  const document = readShownDocument(read.editor);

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
  const store = getValueRecords(commit.after);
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
  const dirty = new Set(moved ? places.blocks.keys() : []);
  if (!moved) {
    const trackKey = (key: NodeKey) => {
      const block = places.blockOfKey.get(key);
      if (block !== undefined) dirty.add(block);
    };
    for (const key of commit.changed?.nodeKeys?.() ?? []) trackKey(key);
    // Text steps can name only the leaf. The placement index keys its block.
    for (const step of commit.steps) {
      if (step.kind !== 'spliceText' && step.kind !== 'setLeafMarks') continue;
      for (let depth = 1; depth < step.path.length; depth++) {
        const key = nodeKey(editor, step.path.slice(0, depth), step.root);
        if (key) trackKey(key);
      }
    }
  }

  let anyBlockChanged = false;

  if (dirty.size > 0) {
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

import {
  type DocumentChange,
  type EditorCoreStateView,
  type EditorDocumentValue,
  ElementApi,
  getActiveEditorUpdateId,
  getRecordSetVersion,
  getValueRecords,
  isEditorDraftView,
  type Node,
  type Path,
  type RecordSetVersion,
  type RuntimeAnyEditor,
  readCommitRootIndex,
  readRecord,
  recordSetChanges,
  TextApi,
  visitDocumentChangeSections,
} from '../../../facade';
import type { InkCopy, InkMark, InkMarkInput } from './BaseInkPlugin';
import { INK_VOID, type InkText } from './inkDiff.internal';
import {
  applyMergeToWorkingMark,
  applySplitToWorkingMark,
  isWorkingMarkPurelyDeleted,
  type LifecycleOp,
  type StepEdit,
  type WorkingBlock,
  type WorkingMark,
} from './inkLifecycleGeometry.internal';
import { inkText } from './inkMatch.internal';
import { COPIES, DIGITIZED, idOf, MARKS } from './inkPlaces.internal';

type SavedRecord = Readonly<Record<string, unknown>>;
type Schema = EditorCoreStateView['schema'];
type LifecycleTx = Readonly<{
  nodes: Readonly<{ byId: (id: string) => Readonly<{ node: Node }> | null }>;
  records: Readonly<{
    drop: (set: string, id: string) => void;
    patch: (
      set: string,
      id: string,
      delta: Readonly<{ set?: SavedRecord }>
    ) => void;
    put: (set: string, id: string, record: SavedRecord) => void;
  }>;
  schema: Schema;
  tags: Readonly<{ has: (tag: string) => boolean }>;
  value: () => EditorDocumentValue;
}>;
type EncodedMark = Readonly<{
  copies: ReadonlyArray<Readonly<{ id: string; record: SavedRecord }>>;
  mark: SavedRecord;
}>;

export type InkLifecycleCodec = Readonly<{
  canRemoveMarkAuthor: (editor: RuntimeAnyEditor, author: unknown) => boolean;
  copiesOf: (record: SavedRecord) => readonly string[] | null;
  decodeMark: (
    id: string,
    record: SavedRecord,
    copies: RecordSetVersion
  ) => InkMark | undefined;
  encodeMark: (
    input: InkMarkInput,
    author: string,
    voidsOf: (block: string, text: string) => string | undefined
  ) => EncodedMark;
  isDigitized: (
    editor: RuntimeAnyEditor,
    digitized: RecordSetVersion | undefined,
    id: string
  ) => boolean;
  isInkRefusal: (error: unknown) => boolean;
  readCopy: (copies: RecordSetVersion, id: string) => InkCopy | undefined;
  writeEncodedMark: (
    tx: LifecycleTx,
    id: string,
    encoded: EncodedMark,
    points: string,
    replaceExisting: boolean
  ) => void;
}>;

type PendingLifecycle = {
  ops: LifecycleOp[];
};

type IndexedBlock = Readonly<{
  from: number;
  id: string;
  node: Node;
  to: number;
}>;

type MarkBlockIndex = Readonly<{
  byBlock: ReadonlyMap<string, readonly string[]>;
  copyRefCounts: ReadonlyMap<string, number>;
}>;

const EMPTY_SET_KEY = {};
const pendingLifecycles = new WeakMap<object, PendingLifecycle>();
const markBlockIndexes = new WeakMap<object, WeakMap<object, MarkBlockIndex>>();
const recordSetIds = (v: RecordSetVersion) => recordSetChanges(null, v);
const isTextBlock = (s: Schema, n: Node): boolean =>
  ElementApi.isElement(n) && !s.isInline(n) && !s.isVoid(n) && !s.isObject(n);
const asNode = (n: unknown): Node | undefined =>
  ElementApi.isElement(n) || TextApi.isText(n) ? n : undefined;

const getMarkBlockIndex = (
  marks: RecordSetVersion | undefined,
  copies: RecordSetVersion | undefined,
  copiesOf: InkLifecycleCodec['copiesOf']
): MarkBlockIndex => {
  const marksKey = marks ?? EMPTY_SET_KEY;
  const copiesKey = copies ?? EMPTY_SET_KEY;
  let byCopies = markBlockIndexes.get(marksKey);

  if (!byCopies) {
    byCopies = new WeakMap();
    markBlockIndexes.set(marksKey, byCopies);
  }

  const cached = byCopies.get(copiesKey);

  if (cached) return cached;

  const byBlock = new Map<string, string[]>();
  const copyRefCounts = new Map<string, number>();

  if (marks && copies) {
    for (const id of recordSetIds(marks)) {
      const rec = readRecord(marks, id);

      if (!rec) continue;
      const seenBlocks = new Set<string>();

      for (const copyId of copiesOf(rec) ?? []) {
        copyRefCounts.set(copyId, (copyRefCounts.get(copyId) ?? 0) + 1);
        const copyRec = readRecord(copies, copyId);

        if (
          copyRec &&
          typeof copyRec.block === 'string' &&
          !seenBlocks.has(copyRec.block)
        ) {
          seenBlocks.add(copyRec.block);
          let list = byBlock.get(copyRec.block);

          if (!list) {
            list = [];
            byBlock.set(copyRec.block, list);
          }
          list.push(id);
        }
      }
    }
  }

  const built: MarkBlockIndex = { byBlock, copyRefCounts };

  byCopies.set(copiesKey, built);

  return built;
};

const lowestBlockAt = (
  index: NonNullable<ReturnType<typeof readCommitRootIndex>>,
  pos: number,
  schema: Schema
): IndexedBlock | undefined => {
  const stack = index.openContextAt(pos);

  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const entry = stack[i];
    const node =
      entry.path.length > 0 ? asNode(index.find(entry.path)) : undefined;
    const id = idOf(node);

    if (node && id && ElementApi.isElement(node) && !schema.isInline(node)) {
      return { from: entry.from, id, node, to: entry.to };
    }
  }

  return undefined;
};

/** Plite wraps elements and text leaves with open/close tokens (`L + 2`). */
const tokenSizeOf = (node: Node): number =>
  TextApi.isText(node)
    ? node.text.length + 2
    : ElementApi.isElement(node)
      ? node.children.reduce((sum, child) => sum + tokenSizeOf(child), 2)
      : 0;

const tokenToInkOffset = (
  block: IndexedBlock,
  target: number,
  schema: Schema
): number => {
  if (!ElementApi.isElement(block.node) || target <= block.from + 1) return 0;

  let tok = block.from + 1;
  let ink = 0;
  const walk = (node: Node): boolean => {
    if (TextApi.isText(node)) {
      if (target <= tok + 1) return true;
      if (target <= tok + 1 + node.text.length) {
        ink += target - (tok + 1);

        return true;
      }
      tok += node.text.length + 2;
      ink += node.text.length;

      return target <= tok;
    }
    if (!ElementApi.isElement(node)) return false;
    for (const child of node.children) {
      if (
        ElementApi.isElement(child) &&
        schema.isInline(child) &&
        schema.isVoid(child)
      ) {
        const size = tokenSizeOf(child);

        if (target < tok + size) return true;
        tok += size;
        ink += 1;
      } else if (ElementApi.isElement(child)) {
        if (target <= tok) return true;
        tok += 1;
        if (walk(child) || target <= tok) return true;
        tok += 1;
      } else if (walk(child)) {
        return true;
      }
    }

    return false;
  };

  walk(block.node);

  return ink;
};

export const hasPendingInkLifecycle = (editor: RuntimeAnyEditor): boolean => {
  const updateId = getActiveEditorUpdateId(editor);

  return updateId !== null && pendingLifecycles.has(updateId);
};

export const recordInkTransactionChange = ({
  after,
  before,
  change,
  changed,
  editor,
  tx,
}: Readonly<{
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  change: DocumentChange;
  changed: Readonly<{
    has: (kind: 'properties' | 'structure' | 'text') => boolean;
    paths: () => readonly Path[];
    removed: () => ReadonlyArray<Readonly<{ node: Node; path: Path }>>;
  }>;
  editor: RuntimeAnyEditor;
  tx: LifecycleTx;
}>): void => {
  if (
    tx.tags.has('collaboration') ||
    tx.tags.has('historic') ||
    isEditorDraftView(editor) ||
    !getRecordSetVersion(getValueRecords(tx.value()), MARKS)
  ) {
    return;
  }

  const updateId = getActiveEditorUpdateId(editor);

  if (!updateId) return;

  let pending = pendingLifecycles.get(updateId);

  if (!pending) {
    pending = { ops: [] };
    pendingLifecycles.set(updateId, pending);
  }

  const inkAt = (b: IndexedBlock, p: number) =>
    tokenToInkOffset(b, p, tx.schema);
  const deltaByBlock = new Map<string, number>();
  const mergedSecondIds = new Set<string>();
  const emittedRemoves = new Set<string>();
  const emitRemove = (id: string) => {
    if (!emittedRemoves.has(id) && !tx.nodes.byId(id)) {
      emittedRemoves.add(id);
      pending.ops.push({ blockId: id, kind: 'remove' });
    }
  };

  visitDocumentChangeSections(change, (s) => {
    const bIdx = readCommitRootIndex(before, s.root);
    const aIdx = readCommitRootIndex(after, s.root);

    if (s.kind === 'properties') {
      if (!bIdx || !aIdx) return;
      if (!s.modifications.some((m) => m.key === 'id')) return;

      const bOpen = lowestBlockAt(bIdx, s.fromA, tx.schema);
      const aOpen = lowestBlockAt(aIdx, s.fromB, tx.schema);

      if (bOpen && bOpen.id !== aOpen?.id) emitRemove(bOpen.id);

      const afterIds = new Map<number, string>();

      aIdx.elementsOpeningIn(s.fromB, s.toB, (raw, at) => {
        const id = idOf(asNode(raw));

        if (id) afterIds.set(at - s.fromB, id);
      });
      bIdx.elementsOpeningIn(s.fromA, s.toA, (raw, at) => {
        const id = idOf(asNode(raw));

        if (id && id !== afterIds.get(at - s.fromA)) emitRemove(id);
      });

      return;
    }

    if (!bIdx) return;
    if (!aIdx) {
      bIdx.elementsOpeningIn(0, bIdx.length, (raw) => {
        const id = idOf(asNode(raw));

        if (id) emitRemove(id);
      });

      return;
    }

    const b0 = lowestBlockAt(bIdx, s.fromA, tx.schema);
    const a0 = lowestBlockAt(aIdx, s.fromB, tx.schema);

    if (
      !b0 ||
      !a0 ||
      b0.id !== a0.id ||
      !isTextBlock(tx.schema, b0.node) ||
      !isTextBlock(tx.schema, a0.node)
    ) {
      bIdx.elementsOpeningIn(s.fromA, s.toA, (raw) => {
        const id = idOf(asNode(raw));

        if (id) emitRemove(id);
      });

      return;
    }

    const b1 = s.toA > s.fromA ? lowestBlockAt(bIdx, s.toA - 1, tx.schema) : b0;
    const a1 = s.toB > s.fromB ? lowestBlockAt(aIdx, s.toB - 1, tx.schema) : a0;
    const sameB = b1?.id === b0.id && s.toA <= b0.to - 1;
    const sameA = a1?.id === a0.id && s.toB <= a0.to - 1;
    const beforeFirstText = inkText(tx.schema, b0.node);
    const afterFirstText = inkText(tx.schema, a0.node);
    const becameEmpty =
      beforeFirstText.text.trim().length > 0 &&
      afterFirstText.text.trim().length === 0;

    if (sameB && sameA) {
      const shift = deltaByBlock.get(b0.id) ?? 0;
      const rawStart = inkAt(b0, s.fromA);
      const rawEnd = inkAt(b0, s.toA);
      const insLen = Math.max(0, inkAt(a0, s.toB) - inkAt(a0, s.fromB));

      pending.ops.push({
        beforeText: beforeFirstText,
        blockId: b0.id,
        delEnd: rawEnd + shift,
        delStart: rawStart + shift,
        insLen,
        kind: 'edit',
      });
      deltaByBlock.set(b0.id, shift + insLen - (rawEnd - rawStart));
      if (becameEmpty) pending.ops.push({ blockId: b0.id, kind: 'empty' });

      return;
    }

    if (sameB) {
      let openedId: string | undefined;

      aIdx.elementsOpeningIn(s.fromB, s.toB, (raw) => {
        const n = asNode(raw);
        const id = idOf(n);

        if (n && id && id !== b0.id && isTextBlock(tx.schema, n)) openedId = id;
      });
      if (openedId) {
        pending.ops.push({
          beforeFirstText,
          firstId: b0.id,
          kind: 'split',
          secondId: openedId,
          splitEnd: inkAt(b0, s.toA),
          splitStart: inkAt(b0, s.fromA),
        });
      }
      if (becameEmpty) pending.ops.push({ blockId: b0.id, kind: 'empty' });

      return;
    }

    let merged: IndexedBlock | undefined;
    const completelyRemoved: string[] = [];

    bIdx.elementsOpeningIn(s.fromA, s.toA, (raw, at) => {
      const n = asNode(raw);
      const id = idOf(n);

      if (!n || !id || id === b0.id) return;
      const end = at + tokenSizeOf(n);

      if (isTextBlock(tx.schema, n) && s.toA < end) {
        merged = { from: at, id, node: n, to: end };
      } else if (end <= s.toA) {
        completelyRemoved.push(id);
      }
    });

    for (const id of completelyRemoved) emitRemove(id);

    if (merged) {
      const leftOff = inkAt(b0, s.fromA);
      const rightTrim = inkAt(merged, s.toA);
      const beforeSecondText = inkText(tx.schema, merged.node);
      const insLen = sameA
        ? Math.max(0, inkAt(a0, s.toB) - inkAt(a0, s.fromB))
        : 0;

      mergedSecondIds.add(merged.id);
      if (leftOff < beforeFirstText.text.length) {
        pending.ops.push({
          beforeText: beforeFirstText,
          blockId: b0.id,
          delEnd: beforeFirstText.text.length,
          delStart: leftOff,
          insLen,
          kind: 'edit',
        });
      }
      if (rightTrim > 0) {
        pending.ops.push({
          beforeText: beforeSecondText,
          blockId: merged.id,
          delEnd: rightTrim,
          delStart: 0,
          insLen,
          kind: 'edit',
        });
      }
      pending.ops.push({
        beforeFirstText,
        beforeSecondText,
        firstId: b0.id,
        kind: 'merge',
        mergeInsLen: insLen,
        mergeLeftOffset: leftOff,
        mergeRightTrim: rightTrim,
        secondId: merged.id,
      });

      if (!sameA) {
        let openedId: string | undefined;

        aIdx.elementsOpeningIn(s.fromB, s.toB, (raw) => {
          const n = asNode(raw);
          const id = idOf(n);

          if (n && id && id !== b0.id && isTextBlock(tx.schema, n)) {
            openedId = id;
          }
        });
        if (openedId) {
          const combinedText =
            beforeFirstText.text.slice(0, leftOff) +
            beforeSecondText.text.slice(rightTrim);

          pending.ops.push({
            beforeFirstText: { text: combinedText },
            firstId: b0.id,
            kind: 'split',
            secondId: openedId,
            splitEnd: leftOff,
            splitStart: leftOff,
          });
        }
      }
      if (becameEmpty) pending.ops.push({ blockId: b0.id, kind: 'empty' });
    }
  });

  if (changed.has('structure')) {
    for (const { node } of changed.removed()) {
      const id = idOf(node);

      if (id && !mergedSecondIds.has(id)) emitRemove(id);
    }
  }
};

const collectTouchedBlocks = (ops: readonly LifecycleOp[]): Set<string> => {
  const touched = new Set<string>();

  for (const op of ops) {
    switch (op.kind) {
      case 'edit':
      case 'empty':
      case 'remove': {
        touched.add(op.blockId);
        break;
      }
      case 'merge': {
        touched.add(op.firstId);
        touched.add(op.secondId);
        break;
      }
      case 'split': {
        touched.add(op.firstId);
        touched.add(op.secondId);
        break;
      }
    }
  }

  return touched;
};

const toWorkingMark = (
  id: string,
  mark: InkMark,
  points: string,
  copies: RecordSetVersion,
  codec: InkLifecycleCodec,
  isDigitized: boolean
): WorkingMark | null => {
  const blocks: WorkingBlock[] = [];

  for (const block of mark.blocks) {
    const copy = codec.readCopy(copies, block.copy);

    if (!copy) return null;
    blocks.push({
      block: copy.block,
      height: copy.height,
      left: block.left,
      lines: copy.lines,
      liveVoids: false,
      runs: block.runs,
      text: copy.text,
      top: block.top,
      ...(copy.voids === undefined ? {} : { voids: copy.voids }),
      width: copy.width,
    });
  }

  return {
    at: mark.at,
    author: mark.author,
    blocks,
    brush: mark.brush,
    changed: false,
    direction: mark.direction,
    dropped: false,
    id,
    isDigitized,
    ...(mark.margin ? { margin: mark.margin } : {}),
    points,
    samples: mark.samples,
  };
};

export const reconcileInkLifecycle = (
  editor: RuntimeAnyEditor,
  tx: LifecycleTx,
  codec: InkLifecycleCodec
): void => {
  if (
    tx.tags.has('collaboration') ||
    tx.tags.has('historic') ||
    isEditorDraftView(editor)
  ) {
    return;
  }

  const updateId = getActiveEditorUpdateId(editor);
  const pending = updateId ? pendingLifecycles.get(updateId) : undefined;

  if (!updateId || !pending) return;
  pendingLifecycles.delete(updateId);
  if (pending.ops.length === 0) return;

  const store = getValueRecords(tx.value());
  const marks = getRecordSetVersion(store, MARKS);
  const copies = getRecordSetVersion(store, COPIES);

  if (!marks || !copies) return;

  const touched = collectTouchedBlocks(pending.ops);
  const blockIndex = getMarkBlockIndex(marks, copies, codec.copiesOf);
  const candidateIdSet = new Set<string>();

  for (const blockId of touched) {
    for (const markId of blockIndex.byBlock.get(blockId) ?? []) {
      candidateIdSet.add(markId);
    }
  }
  if (candidateIdSet.size === 0) return;

  const digitized = getRecordSetVersion(store, DIGITIZED);
  const working: WorkingMark[] = [];
  const originalCopyIds = new Map<string, readonly string[]>();

  for (const id of candidateIdSet) {
    const rec = readRecord(marks, id);

    if (
      !rec ||
      typeof rec.points !== 'string' ||
      !codec.canRemoveMarkAuthor(editor, rec.author)
    ) {
      continue;
    }

    const decoded = codec.decodeMark(id, rec, copies);

    if (!decoded) continue;

    const wm = toWorkingMark(
      id,
      decoded,
      rec.points,
      copies,
      codec,
      codec.isDigitized(editor, digitized, id)
    );

    if (!wm) continue;
    working.push(wm);
    originalCopyIds.set(id, codec.copiesOf(rec) ?? []);
  }
  if (working.length === 0) return;

  const emptiedBlocks = new Set<string>();
  const pendingEdits = new Map<
    string,
    { beforeText: InkText; edits: StepEdit[]; hasDeletion: boolean }
  >();

  const flushPendingEdits = (blockIds?: readonly string[]) => {
    if (pendingEdits.size === 0) return;

    const activeTracks = new Map<
      string,
      Readonly<{ beforeText: InkText; edits: readonly StepEdit[] }>
    >();

    if (blockIds) {
      for (const bid of blockIds) {
        const track = pendingEdits.get(bid);

        if (track?.hasDeletion) activeTracks.set(bid, track);
        pendingEdits.delete(bid);
      }
    } else {
      for (const [bid, track] of pendingEdits) {
        if (track.hasDeletion) activeTracks.set(bid, track);
      }
      pendingEdits.clear();
    }

    if (activeTracks.size === 0) return;

    for (const wm of working) {
      if (isWorkingMarkPurelyDeleted(wm, activeTracks)) {
        wm.dropped = true;
        wm.changed = true;
      }
    }
  };

  for (const op of pending.ops) {
    switch (op.kind) {
      case 'edit': {
        let track = pendingEdits.get(op.blockId);

        if (!track) {
          track = { beforeText: op.beforeText, edits: [], hasDeletion: false };
          pendingEdits.set(op.blockId, track);
        }
        track.edits.push({
          delEnd: op.delEnd,
          delStart: op.delStart,
          insLen: op.insLen,
        });
        if (op.delEnd > op.delStart) track.hasDeletion = true;
        break;
      }
      case 'empty': {
        emptiedBlocks.add(op.blockId);
        break;
      }
      case 'merge': {
        flushPendingEdits([op.firstId, op.secondId]);
        for (const wm of working) applyMergeToWorkingMark(wm, op);
        break;
      }
      case 'remove': {
        flushPendingEdits([op.blockId]);
        for (const wm of working) {
          if (!wm.dropped && wm.blocks.some((b) => b.block === op.blockId)) {
            wm.dropped = true;
            wm.changed = true;
          }
        }
        break;
      }
      case 'split': {
        flushPendingEdits([op.firstId]);
        for (const wm of working) applySplitToWorkingMark(wm, op);
        break;
      }
    }
  }

  flushPendingEdits();

  const finalEmptied = new Set<string>();

  for (const bid of emptiedBlocks) {
    const holder = tx.nodes.byId(bid);

    if (
      holder &&
      isTextBlock(tx.schema, holder.node) &&
      inkText(tx.schema, holder.node).text.trim().length === 0
    ) {
      finalEmptied.add(bid);
    }
  }

  const supersededCopies = new Set<string>();
  const dropMark = (id: string) => {
    tx.records.drop(MARKS, id);
    if (readRecord(digitized, id)) tx.records.drop(DIGITIZED, id);
    for (const cid of originalCopyIds.get(id) ?? []) supersededCopies.add(cid);
  };

  for (const wm of working) {
    if (!wm.dropped) {
      const missingOrEmptied = wm.blocks.some(
        (b) =>
          !tx.nodes.byId(b.block) ||
          (!wm.margin && b.lines.length > 0 && finalEmptied.has(b.block))
      );

      if (missingOrEmptied) {
        wm.dropped = true;
        wm.changed = true;
      }
    }

    if (wm.dropped) {
      dropMark(wm.id);
      continue;
    }
    if (!wm.changed || wm.blocks.length === 0) continue;

    const liveVoidsByBlock = new Map<string, string | undefined>();
    const blocksInput: InkMarkInput['blocks'] = wm.blocks.map((b) => {
      let resolvedVoids: string | undefined;

      if (b.text.includes(INK_VOID)) {
        if (b.liveVoids) {
          if (!liveVoidsByBlock.has(b.block)) {
            const holder = tx.nodes.byId(b.block);

            liveVoidsByBlock.set(
              b.block,
              holder ? inkText(tx.schema, holder.node).voids : undefined
            );
          }
          resolvedVoids = liveVoidsByBlock.get(b.block) ?? b.voids;
        } else {
          resolvedVoids = b.voids;
        }
      }

      return {
        block: b.block,
        height: b.height,
        left: b.left,
        lines: b.lines,
        runs: b.runs,
        text: b.text,
        top: b.top,
        ...(resolvedVoids === undefined ? {} : { voids: resolvedVoids }),
        width: b.width,
      };
    });

    let encoded: EncodedMark;

    try {
      encoded = codec.encodeMark(
        {
          at: wm.at,
          blocks: blocksInput,
          brush: wm.brush,
          direction: wm.direction,
          ...(wm.margin ? { margin: wm.margin } : {}),
          samples: wm.samples,
        },
        wm.author,
        (blockId, text) => {
          if (!text.includes(INK_VOID)) return undefined;
          const holder = tx.nodes.byId(blockId);

          return holder ? inkText(tx.schema, holder.node).voids : undefined;
        }
      );
    } catch (error) {
      if (codec.isInkRefusal(error)) continue;
      throw error;
    }

    codec.writeEncodedMark(tx, wm.id, encoded, wm.points, true);
    for (const cid of originalCopyIds.get(wm.id) ?? []) {
      supersededCopies.add(cid);
    }
  }

  if (tx.tags.has('history-skip') && supersededCopies.size > 0) {
    const finalStore = getValueRecords(tx.value());
    const finalMarks = getRecordSetVersion(finalStore, MARKS);
    const finalCopies = getRecordSetVersion(finalStore, COPIES);
    const finalIndex = getMarkBlockIndex(
      finalMarks,
      finalCopies,
      codec.copiesOf
    );

    for (const cid of supersededCopies) {
      if (
        !finalIndex.copyRefCounts.has(cid) &&
        readRecord(finalCopies, cid) !== undefined
      ) {
        tx.records.drop(COPIES, cid);
      }
    }
  }
};

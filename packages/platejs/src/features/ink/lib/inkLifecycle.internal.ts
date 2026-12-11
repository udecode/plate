import {
  type DocumentChange,
  type Editor,
  type EditorCommit,
  type EditorCoreStateView,
  type EditorDocumentValue,
  ElementApi,
  getActiveEditorUpdateId,
  getEditorCommitValue,
  getInternalEditorRuntimeOwner,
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
import type { InkMark, InkMarkInput } from './BaseInkPlugin';
import { matchMarkBlock } from './inkAnchor.internal';
import {
  canRemoveMarkAuthor,
  COPIES,
  copiesOf,
  copyIn,
  DIGITIZED,
  encodeMark,
  type InkRecordTx,
  isInkRefusal,
  isTextBlock,
  MARKS,
  markIn,
  pruneUnreferencedCopies,
  readEffectiveDigitized,
  writeEncodedMark,
} from './inkCodec.internal';
import { INK_VOID, type InkText, inkWorkMetrics } from './inkDiff.internal';
import {
  applyMergeToWorkingMark,
  applySplitToWorkingMark,
  asCopy,
  asMarkBlock,
  type LifecycleOp,
  type StepEdit,
  type WorkingBlock,
  type WorkingMark,
} from './inkLifecycleGeometry.internal';
import { inkText } from './inkMatch.internal';
import { idOf, readInkBlockIndex } from './inkPlaces.internal';

type Schema = EditorCoreStateView['schema'];

export type LifecycleTx = InkRecordTx &
  Readonly<{
    nodes: Readonly<{
      byId: (
        id: string
      ) => Readonly<{ node: Node; path: Path; root?: string }> | null;
    }>;
    schema: Schema;
    tags: Readonly<{ has: (tag: string) => boolean }>;
  }>;

type IndexedBlock = Readonly<{
  from: number;
  id: string;
  node: Node;
  path: Path;
  to: number;
}>;

const pendingLifecycles = new WeakMap<object, LifecycleOp[]>();
const pendingRemoteCandidates = new WeakMap<
  object,
  { ids: Set<string>; scheduled: boolean }
>();

const asNode = (n: unknown): Node | undefined =>
  ElementApi.isElement(n) || TextApi.isText(n) ? n : undefined;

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
      return { from: entry.from, id, node, path: entry.path, to: entry.to };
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

const findOpenedTextBlockId = (
  index: NonNullable<ReturnType<typeof readCommitRootIndex>>,
  from: number,
  to: number,
  excludeId: string,
  schema: Schema
): string | undefined => {
  const atEnd = lowestBlockAt(index, to, schema);

  if (atEnd && atEnd.id !== excludeId && isTextBlock(schema, atEnd.node)) {
    return atEnd.id;
  }

  let openedId: string | undefined;

  index.elementsOpeningIn(from, to, (raw) => {
    if (openedId !== undefined) return;
    const n = asNode(raw);
    const id = idOf(n);

    if (n && id && id !== excludeId && isTextBlock(schema, n)) openedId = id;
  });

  return openedId;
};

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

const isSpanPurelyDeleted = (
  start: number,
  end: number,
  edits: readonly StepEdit[]
): boolean => {
  const isPoint = start === end;
  let s = start;
  let e = end;
  let collapsed = false;

  for (const { delEnd, delStart, insLen } of edits) {
    const hit =
      collapsed || isPoint
        ? delStart <= s && delEnd >= s
        : delStart <= e && delEnd >= s;

    if (insLen > 0 && hit) return false;

    const delta = insLen - (delEnd - delStart);

    if (
      (isPoint && delStart < s && s < delEnd) ||
      (!isPoint && delStart <= s && e <= delEnd && delEnd > delStart)
    ) {
      s = delStart;
      e = delStart;
      collapsed = true;
    } else if (delEnd <= s) {
      s += delta;
      e += delta;
    } else if (!isPoint && delStart < e) {
      s = delStart <= s ? delStart + insLen : s;
      e = delEnd >= e && delStart > s ? delStart : e + delta;
      if (e <= s) {
        e = s;
        collapsed = true;
      }
    }
  }

  return collapsed;
};

const isWorkingMarkPurelyDeleted = (
  wm: WorkingMark,
  tracks: ReadonlyMap<
    string,
    Readonly<{ beforeText: InkText; edits: readonly StepEdit[] }>
  >
): boolean => {
  if (wm.dropped || wm.mark.margin || wm.isDigitized) return false;

  let sawAny = false;

  for (const block of wm.blocks) {
    const track =
      block.lines.length > 0 && block.runs.length > 0
        ? tracks.get(block.block)
        : undefined;

    if (!track) return false;
    const matched = matchMarkBlock(
      asCopy(block),
      asMarkBlock(block),
      track.beforeText
    );

    if (matched.kind === 'changed' || matched.runs.length === 0) return false;
    for (const run of matched.runs) {
      sawAny = true;
      if (!isSpanPurelyDeleted(run.start, run.end, track.edits)) return false;
    }
  }

  return sawAny;
};

const toWorkingMark = (
  mark: InkMark,
  points: string,
  copies: RecordSetVersion,
  isDigitized: boolean
): WorkingMark | null => {
  const blocks: WorkingBlock[] = [];

  for (const block of mark.blocks) {
    const copy = copyIn(copies, block.copy);

    if (!copy) return null;
    blocks.push({
      block: copy.block,
      height: copy.height,
      left: block.left,
      lines: copy.lines,
      liveVoids: false,
      runs: block.runs,
      sourceCopy: copy,
      text: copy.text,
      top: block.top,
      ...(copy.voids === undefined ? {} : { voids: copy.voids }),
      width: copy.width,
    });
  }

  return { blocks, changed: false, dropped: false, isDigitized, mark, points };
};

const encodeAndWriteWorkingMark = (
  tx: LifecycleTx,
  wm: WorkingMark
): boolean => {
  const liveVoids = new Map<string, string | undefined>();
  const readVoids = (blockId: string) => {
    if (!liveVoids.has(blockId)) {
      const holder = tx.nodes.byId(blockId);

      liveVoids.set(
        blockId,
        holder ? inkText(tx.schema, holder.node).voids : undefined
      );
    }

    return liveVoids.get(blockId);
  };
  const blocksInput: InkMarkInput['blocks'] = wm.blocks.map((b) => {
    const voids = b.text.includes(INK_VOID)
      ? b.liveVoids
        ? (readVoids(b.block) ?? b.voids)
        : b.voids
      : undefined;

    return {
      block: b.block,
      height: b.height,
      left: b.left,
      lines: b.lines,
      runs: b.runs,
      text: b.text,
      top: b.top,
      ...(voids === undefined ? {} : { voids }),
      width: b.width,
    };
  });

  try {
    const encoded = encodeMark(
      {
        at: wm.mark.at,
        blocks: blocksInput,
        brush: wm.mark.brush,
        direction: wm.mark.direction,
        ...(wm.mark.margin ? { margin: wm.mark.margin } : {}),
        samples: wm.mark.samples,
      },
      wm.mark.author,
      (blockId, text) =>
        text.includes(INK_VOID) ? readVoids(blockId) : undefined
    );

    writeEncodedMark(tx, wm.mark.id, encoded, wm.points, true);

    return true;
  } catch (error) {
    if (isInkRefusal(error)) return false;
    throw error;
  }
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

  let ops = pendingLifecycles.get(updateId);

  if (!ops) pendingLifecycles.set(updateId, (ops = []));

  const inkAt = (b: IndexedBlock, p: number) =>
    tokenToInkOffset(b, p, tx.schema);
  const deltaByBlock = new Map<string, number>();
  const mergedSecondIds = new Set<string>();
  const emittedRemoves = new Set<string>();
  const emitRemove = (id: string | undefined) => {
    if (id && !emittedRemoves.has(id) && !tx.nodes.byId(id)) {
      emittedRemoves.add(id);
      ops.push({ blockId: id, kind: 'remove' });
    }
  };
  const emitOpeningRemoves = (
    idx: NonNullable<ReturnType<typeof readCommitRootIndex>>,
    from: number,
    to: number
  ) => {
    idx.elementsOpeningIn(from, to, (raw) => emitRemove(idOf(asNode(raw))));
  };

  visitDocumentChangeSections(change, (s) => {
    const bIdx = readCommitRootIndex(before, s.root);
    const aIdx = readCommitRootIndex(after, s.root);

    if (s.kind === 'properties') {
      if (!bIdx || !aIdx || !s.modifications.some((m) => m.key === 'id')) {
        return;
      }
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
      emitOpeningRemoves(bIdx, 0, bIdx.length);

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
      emitOpeningRemoves(bIdx, s.fromA, s.toA);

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

      ops.push({
        beforeText: beforeFirstText,
        blockId: b0.id,
        delEnd: rawEnd + shift,
        delStart: rawStart + shift,
        insLen,
        kind: 'edit',
      });
      deltaByBlock.set(b0.id, shift + insLen - (rawEnd - rawStart));
      if (becameEmpty) ops.push({ blockId: b0.id, kind: 'empty' });

      return;
    }

    if (sameB) {
      const openedId = findOpenedTextBlockId(
        aIdx,
        s.fromB,
        s.toB,
        b0.id,
        tx.schema
      );

      if (openedId) {
        ops.push({
          beforeFirstText,
          firstId: b0.id,
          kind: 'split',
          secondId: openedId,
          splitEnd: inkAt(b0, s.toA),
          splitStart: inkAt(b0, s.fromA),
        });
      }
      if (becameEmpty) ops.push({ blockId: b0.id, kind: 'empty' });

      return;
    }

    let merged: IndexedBlock | undefined;

    bIdx.elementsOpeningIn(s.fromA, s.toA, (raw, at) => {
      const n = asNode(raw);
      const id = idOf(n);

      if (!n || !id || id === b0.id) return;
      const end = at + tokenSizeOf(n);

      if (isTextBlock(tx.schema, n) && s.toA < end) {
        merged = { from: at, id, node: n, path: [], to: end };
      } else if (end <= s.toA) {
        emitRemove(id);
      }
    });

    if (!merged) return;

    const leftOff = inkAt(b0, s.fromA);
    const rightTrim = inkAt(merged, s.toA);
    const beforeSecondText = inkText(tx.schema, merged.node);
    const insLen = sameA
      ? Math.max(0, inkAt(a0, s.toB) - inkAt(a0, s.fromB))
      : 0;

    mergedSecondIds.add(merged.id);
    if (leftOff < beforeFirstText.text.length) {
      ops.push({
        beforeText: beforeFirstText,
        blockId: b0.id,
        delEnd: beforeFirstText.text.length,
        delStart: leftOff,
        insLen,
        kind: 'edit',
      });
    }
    if (rightTrim > 0) {
      ops.push({
        beforeText: beforeSecondText,
        blockId: merged.id,
        delEnd: rightTrim,
        delStart: 0,
        insLen,
        kind: 'edit',
      });
    }
    ops.push({
      beforeFirstText,
      beforeSecondText,
      firstId: b0.id,
      kind: 'merge',
      mergeLeftOffset: leftOff,
      mergeRightTrim: rightTrim,
      secondId: merged.id,
    });
    if (!sameA) {
      const openedId = findOpenedTextBlockId(
        aIdx,
        s.fromB,
        s.toB,
        b0.id,
        tx.schema
      );

      if (openedId) {
        ops.push({
          beforeFirstText: {
            text:
              beforeFirstText.text.slice(0, leftOff) +
              beforeSecondText.text.slice(rightTrim),
          },
          firstId: b0.id,
          kind: 'split',
          secondId: openedId,
          splitEnd: leftOff,
          splitStart: leftOff,
        });
      }
    }
    if (becameEmpty) ops.push({ blockId: b0.id, kind: 'empty' });
  });

  if (changed.has('structure')) {
    for (const { node } of changed.removed()) {
      const id = idOf(node);

      if (id && !mergedSecondIds.has(id)) emitRemove(id);
    }
  }
};

export const reconcileInkLifecycle = (
  editor: RuntimeAnyEditor,
  tx: LifecycleTx
): void => {
  if (
    tx.tags.has('collaboration') ||
    tx.tags.has('historic') ||
    isEditorDraftView(editor)
  ) {
    return;
  }

  const updateId = getActiveEditorUpdateId(editor);
  const ops = updateId ? pendingLifecycles.get(updateId) : undefined;

  if (!updateId || !ops) return;
  pendingLifecycles.delete(updateId);
  if (ops.length === 0) return;

  const store = getValueRecords(tx.value());
  const marks = getRecordSetVersion(store, MARKS);
  const copies = getRecordSetVersion(store, COPIES);

  if (!marks || !copies) return;

  const byBlock = readInkBlockIndex(marks, copies);
  const candidateIdSet = new Set<string>();
  const addBlock = (id: string) => {
    for (const markId of byBlock.get(id) ?? []) candidateIdSet.add(markId);
  };

  for (const op of ops) {
    if (op.kind === 'merge' || op.kind === 'split') {
      addBlock(op.firstId);
      addBlock(op.secondId);
    } else {
      addBlock(op.blockId);
    }
  }
  inkWorkMetrics.candidateMarks += candidateIdSet.size;
  if (candidateIdSet.size === 0) return;

  const digitized = getRecordSetVersion(store, DIGITIZED);
  const working: WorkingMark[] = [];
  const originalCopyIds = new Map<string, readonly string[]>();

  for (const id of candidateIdSet) {
    const rec = readRecord(marks, id);

    if (
      !rec ||
      typeof rec.points !== 'string' ||
      !canRemoveMarkAuthor(editor, rec.author)
    ) {
      continue;
    }

    inkWorkMetrics.marksDecoded += 1;
    const decoded = markIn(id, rec, copies);
    const wm =
      decoded &&
      toWorkingMark(
        decoded,
        rec.points,
        copies,
        readEffectiveDigitized(editor, digitized, id) !== undefined
      );

    if (!wm) continue;
    working.push(wm);
    originalCopyIds.set(id, copiesOf(rec) ?? []);
  }
  if (working.length === 0) return;

  const emptiedBlocks = new Set<string>();
  const pendingEdits = new Map<
    string,
    { beforeText: InkText; edits: StepEdit[]; hasDeletion: boolean }
  >();
  const flushPendingEdits = (blockIds?: readonly string[]) => {
    if (pendingEdits.size === 0) return;
    const active = new Map<
      string,
      Readonly<{ beforeText: InkText; edits: readonly StepEdit[] }>
    >();

    for (const bid of blockIds ?? [...pendingEdits.keys()]) {
      const track = pendingEdits.get(bid);

      if (track?.hasDeletion) active.set(bid, track);
      pendingEdits.delete(bid);
    }
    if (active.size === 0) return;
    for (const wm of working) {
      if (isWorkingMarkPurelyDeleted(wm, active)) {
        wm.dropped = true;
        wm.changed = true;
      }
    }
  };

  for (const op of ops) {
    if (op.kind === 'edit') {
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
    } else if (op.kind === 'empty') {
      emptiedBlocks.add(op.blockId);
    } else if (op.kind === 'merge') {
      flushPendingEdits([op.firstId, op.secondId]);
      for (const wm of working) applyMergeToWorkingMark(wm, op);
    } else if (op.kind === 'remove') {
      flushPendingEdits([op.blockId]);
      for (const wm of working) {
        if (!wm.dropped && wm.blocks.some((b) => b.block === op.blockId)) {
          wm.dropped = true;
          wm.changed = true;
        }
      }
    } else if (op.kind === 'split') {
      flushPendingEdits([op.firstId]);
      for (const wm of working) applySplitToWorkingMark(wm, op);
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

  for (const wm of working) {
    if (
      !wm.dropped &&
      wm.blocks.some(
        (b) =>
          !tx.nodes.byId(b.block) ||
          (!wm.mark.margin &&
            !wm.isDigitized &&
            b.lines.length > 0 &&
            finalEmptied.has(b.block))
      )
    ) {
      wm.dropped = true;
      wm.changed = true;
    }

    if (wm.dropped) {
      tx.records.drop(MARKS, wm.mark.id);
      if (readRecord(digitized, wm.mark.id)) {
        tx.records.drop(DIGITIZED, wm.mark.id);
      }
      for (const cid of originalCopyIds.get(wm.mark.id) ?? []) {
        supersededCopies.add(cid);
      }
    } else if (
      wm.changed &&
      wm.blocks.length > 0 &&
      encodeAndWriteWorkingMark(tx, wm)
    ) {
      for (const cid of originalCopyIds.get(wm.mark.id) ?? []) {
        supersededCopies.add(cid);
      }
    }
  }

  if (tx.tags.has('history-skip') && supersededCopies.size > 0) {
    pruneUnreferencedCopies(tx, supersededCopies);
  }
};

const childrenAtParent = (
  doc: EditorDocumentValue,
  path: Path,
  root?: string
): readonly Node[] | undefined => {
  let children: readonly Node[] | undefined =
    root && root !== 'main'
      ? doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : undefined
      : doc.children;

  for (let i = 0; i < path.length - 1; i += 1) {
    const child = children?.[path[i]];

    if (!child || !ElementApi.isElement(child)) return undefined;
    ({ children } = child);
  }

  return children;
};

const collectConvergedSplitOps = (
  doc: EditorDocumentValue,
  byId: LifecycleTx['nodes']['byId'],
  schema: Schema,
  copies: RecordSetVersion,
  decoded: InkMark
) => {
  const ops: Array<{
    before: string;
    firstId: string;
    secondId: string;
    splitAt: number;
  }> = [];

  for (const block of decoded.blocks) {
    const copy = copyIn(copies, block.copy);
    const holder = copy && copy.lines.length > 0 ? byId(copy.block) : null;

    if (!copy || !holder || !isTextBlock(schema, holder.node)) continue;

    const headText = inkText(schema, holder.node).text;

    if (
      headText.length >= copy.text.length ||
      !copy.text.startsWith(headText)
    ) {
      continue;
    }
    const parentChildren = childrenAtParent(doc, holder.path, holder.root);

    if (!parentChildren) continue;

    const siblings = [{ id: copy.block, text: headText }];
    let combined = headText;
    const startIndex = holder.path.at(-1) ?? 0;

    for (
      let step = 1;
      step <= 8 && combined.length < copy.text.length;
      step += 1
    ) {
      const nextNode = parentChildren[startIndex + step];
      const nextId =
        nextNode && isTextBlock(schema, nextNode) ? idOf(nextNode) : undefined;

      if (!nextNode || !nextId) break;
      const nextText = inkText(schema, nextNode).text;

      if (!copy.text.startsWith(combined + nextText)) break;
      combined += nextText;
      siblings.push({ id: nextId, text: nextText });
    }
    if (siblings.length < 2 || combined !== copy.text) continue;

    let remaining = copy.text;

    for (let i = 0; i < siblings.length - 1; i += 1) {
      const splitAt = siblings[i].text.length;

      ops.push({
        before: remaining,
        firstId: siblings[i].id,
        secondId: siblings[i + 1].id,
        splitAt,
      });
      remaining = remaining.slice(splitAt);
    }
  }

  return ops;
};

const isStrictSubsequence = (needle: string, haystack: string): boolean => {
  if (needle.length >= haystack.length) return false;
  let i = 0;

  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (needle[i] === haystack[j]) i += 1;
  }

  return i === needle.length;
};

const shouldPruneRemotelyDeletedMark = (
  byId: LifecycleTx['nodes']['byId'],
  schema: Schema,
  copies: RecordSetVersion,
  decoded: InkMark
): boolean => {
  if (decoded.margin) return false;

  for (const block of decoded.blocks) {
    const copy = copyIn(copies, block.copy);
    const holder = copy && copy.lines.length > 0 ? byId(copy.block) : null;

    // Keep zero remote write-back on deleted blocks so concurrent block delete +
    // mark add restores both cleanly on undo.
    if (!copy || !holder) continue;

    const now = inkText(schema, holder.node);

    if (copy.text.length > 0 && now.text.length === 0) return true;
    if (
      block.runs.length > 0 &&
      matchMarkBlock(copy, block, now).kind === 'changed' &&
      isStrictSubsequence(now.text, copy.text) &&
      block.runs.every((run) => {
        const snippet = copy.text.slice(run.start, run.end).trim();

        return snippet.length > 0 && !now.text.includes(snippet);
      })
    ) {
      return true;
    }
  }

  return false;
};

const reconcileRemoteCandidates = (
  editor: RuntimeAnyEditor,
  doc: EditorDocumentValue,
  byId: LifecycleTx['nodes']['byId'],
  schema: Schema,
  candidateIds: Iterable<string>,
  tx?: LifecycleTx
): boolean => {
  const store = getValueRecords(doc);
  const marks = getRecordSetVersion(store, MARKS);
  const copies = getRecordSetVersion(store, COPIES);

  if (!marks || !copies) return false;

  const digitized = getRecordSetVersion(store, DIGITIZED);
  const supersededCopies = new Set<string>();

  for (const id of candidateIds) {
    const rec = readRecord(marks, id);

    if (
      !rec ||
      typeof rec.points !== 'string' ||
      !canRemoveMarkAuthor(editor, rec.author)
    ) {
      continue;
    }

    const decoded = markIn(id, rec, copies);

    if (!decoded) continue;

    const ops = collectConvergedSplitOps(doc, byId, schema, copies, decoded);
    const isDigitized =
      readEffectiveDigitized(editor, digitized, id) !== undefined;

    if (ops.length > 0) {
      const wm = toWorkingMark(decoded, rec.points, copies, isDigitized);

      if (!wm) continue;
      for (const s of ops) {
        applySplitToWorkingMark(wm, {
          beforeFirstText: { text: s.before },
          firstId: s.firstId,
          kind: 'split',
          secondId: s.secondId,
          splitEnd: s.splitAt,
          splitStart: s.splitAt,
        });
      }
      if (!wm.changed || wm.dropped || wm.blocks.length === 0) continue;
      if (!tx) return true;
      if (encodeAndWriteWorkingMark(tx, wm)) {
        for (const cid of copiesOf(rec) ?? []) supersededCopies.add(cid);
      }
    } else if (
      !isDigitized &&
      shouldPruneRemotelyDeletedMark(byId, schema, copies, decoded)
    ) {
      if (!tx) return true;
      tx.records.drop(MARKS, id);
      if (readRecord(digitized, id) !== undefined) {
        tx.records.drop(DIGITIZED, id);
      }
      for (const cid of copiesOf(rec) ?? []) supersededCopies.add(cid);
    }
  }

  if (tx && supersededCopies.size > 0) {
    pruneUnreferencedCopies(tx, supersededCopies);
  }

  return supersededCopies.size > 0;
};

const enqueuePendingRemoteReconcile = (
  editor: Editor,
  candidates: ReadonlySet<string>,
  isWriteBlocked: (editor: RuntimeAnyEditor) => boolean
): void => {
  const owner = getInternalEditorRuntimeOwner(editor);
  let state = pendingRemoteCandidates.get(owner);

  if (candidates.size > 0) {
    if (!state) {
      state = { ids: new Set(), scheduled: false };
      pendingRemoteCandidates.set(owner, state);
    }
    for (const id of candidates) state.ids.add(id);
  }
  if (!state || state.ids.size === 0 || state.scheduled) return;

  state.scheduled = true;
  queueMicrotask(() => {
    const current = pendingRemoteCandidates.get(owner);

    if (!current) return;
    current.scheduled = false;
    if (current.ids.size === 0) {
      pendingRemoteCandidates.delete(owner);

      return;
    }
    if (isWriteBlocked(editor)) return;

    const batch = [...current.ids];

    pendingRemoteCandidates.delete(owner);
    try {
      const hasWork = editor.read((view) =>
        reconcileRemoteCandidates(
          editor,
          view.value(),
          view.nodes.byId,
          view.schema,
          batch
        )
      );

      if (!hasWork) return;
      editor.update.result((tx) => {
        tx.tags.add('history-skip');
        reconcileRemoteCandidates(
          editor,
          tx.value(),
          tx.nodes.byId,
          tx.schema,
          batch,
          tx
        );
      });
    } catch {
      // Editor may have been destroyed before the microtask ran.
    }
  });
};

export const flushPendingConvergedInkReconcile = (
  editor: Editor,
  isWriteBlocked: (editor: RuntimeAnyEditor) => boolean
): void => {
  const owner = getInternalEditorRuntimeOwner(editor);

  if (pendingRemoteCandidates.has(owner)) {
    enqueuePendingRemoteReconcile(editor, new Set(), isWriteBlocked);
  }
};

export const scheduleConvergedInkReconcile = (
  editor: Editor,
  commit: EditorCommit,
  isWriteBlocked: (editor: RuntimeAnyEditor) => boolean
): void => {
  const afterDoc = getEditorCommitValue(commit);
  const afterStore = getValueRecords(afterDoc);
  const marks = getRecordSetVersion(afterStore, MARKS);
  const copies = getRecordSetVersion(afterStore, COPIES);

  if (!marks || !copies) return;

  const byBlock = readInkBlockIndex(marks, copies);

  if (byBlock.size === 0) return;

  const candidates = new Set<string>();
  const addBlock = (id: string | undefined) => {
    if (!id) return;
    for (const markId of byBlock.get(id) ?? []) candidates.add(markId);
  };
  const beforeDoc = getEditorCommitValue(commit, 'before');
  const beforeStore = getValueRecords(beforeDoc);

  if (commit.changed.hasAny('replace')) {
    for (const list of byBlock.values()) {
      for (const markId of list) candidates.add(markId);
    }
  } else if (
    commit.changed.hasAny('text') ||
    commit.changed.hasAny('structure')
  ) {
    const { schema } = editor.read;
    const isStructure = commit.changed.hasAny('structure');
    const collectIdx = (
      idx: ReturnType<typeof readCommitRootIndex>,
      from: number,
      to: number
    ) => {
      if (!idx) return;
      addBlock(lowestBlockAt(idx, from, schema)?.id);
      if (to > from) addBlock(lowestBlockAt(idx, to - 1, schema)?.id);
      idx.elementsOpeningIn(from, to, (raw) => addBlock(idOf(asNode(raw))));
    };
    const addPrecedingSiblings = (
      idx: ReturnType<typeof readCommitRootIndex>,
      pos: number,
      root: string | undefined
    ) => {
      if (!idx) return;
      const seenAnchors = new Set<string>();

      for (const probe of pos > 0 ? [pos, pos - 1] : [pos]) {
        const anchor = lowestBlockAt(idx, probe, schema);

        if (!anchor || anchor.path.length === 0 || seenAnchors.has(anchor.id)) {
          continue;
        }
        seenAnchors.add(anchor.id);

        const siblings = childrenAtParent(afterDoc, anchor.path, root);
        const anchorIndex = anchor.path.at(-1);

        if (!siblings || anchorIndex === undefined) continue;
        for (let step = 0; step <= 8 && anchorIndex - step >= 0; step += 1) {
          addBlock(idOf(siblings[anchorIndex - step]));
        }
      }
    };

    visitDocumentChangeSections(commit.changes, (s) => {
      if (s.kind === 'properties') return;
      const aIdx = readCommitRootIndex(afterDoc, s.root);

      collectIdx(readCommitRootIndex(beforeDoc, s.root), s.fromA, s.toA);
      collectIdx(aIdx, s.fromB, s.toB);
      if (isStructure) {
        addPrecedingSiblings(aIdx, s.fromB, s.root);
        if (s.toB > s.fromB) addPrecedingSiblings(aIdx, s.toB, s.root);
      }
    });
  }

  for (const id of recordSetChanges(
    getRecordSetVersion(beforeStore, MARKS),
    marks
  )) {
    if (readRecord(marks, id)) candidates.add(id);
  }
  for (const cid of recordSetChanges(
    getRecordSetVersion(beforeStore, COPIES),
    copies
  )) {
    const copyRec = readRecord(copies, cid);

    if (copyRec && typeof copyRec.block === 'string') addBlock(copyRec.block);
  }

  enqueuePendingRemoteReconcile(editor, candidates, isWriteBlocked);
};

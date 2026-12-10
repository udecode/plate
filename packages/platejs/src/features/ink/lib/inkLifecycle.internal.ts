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
import type {
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkMarkInput,
  InkRun,
} from './BaseInkPlugin';
import {
  type InkMatchedRun,
  lineStart,
  marginLineSpanOf,
  matchMarkBlock,
} from './inkAnchor.internal';
import { diffInkCopy, INK_VOID, type InkText } from './inkDiff.internal';
import { inkText } from './inkMatch.internal';
import { COPIES, DIGITIZED, idOf, MARKS } from './inkPlaces.internal';

type SavedRecord = Readonly<Record<string, unknown>>;
type BlockInput = InkMarkInput['blocks'][number];
type Schema = EditorCoreStateView['schema'];
type LifecycleTx = Readonly<{
  nodes: Readonly<{ byId: (id: string) => Readonly<{ node: Node }> | null }>;
  records: Readonly<{
    drop: (set: string, id: string) => void;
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
  readCopy: (copies: RecordSetVersion, id: string) => InkCopy | undefined;
  writeEncodedMark: (
    tx: LifecycleTx,
    id: string,
    encoded: EncodedMark,
    points: string,
    replaceExisting: boolean
  ) => void;
}>;
type StepEdit = Readonly<{ delEnd: number; delStart: number; insLen: number }>;
type BlockTrack = {
  beforeText: InkText;
  edits: StepEdit[];
  hasDeletion: boolean;
};
type SplitOp = Readonly<{
  beforeFirstText: InkText;
  firstId: string;
  secondId: string;
  splitEnd: number;
  splitStart: number;
}>;
type MergeOp = Readonly<{
  beforeFirstText: InkText;
  beforeSecondText: InkText;
  firstId: string;
  mergeLeftOffset: number;
  mergeRightTrim: number;
  secondId: string;
}>;
type PendingLifecycle = {
  blocks: Map<string, BlockTrack>;
  emptiedBlocks: Set<string>;
  merges: MergeOp[];
  removedBlocks: Set<string>;
  splits: SplitOp[];
};
type IndexedBlock = Readonly<{
  from: number;
  id: string;
  node: Node;
  to: number;
}>;

const pendingLifecycles = new WeakMap<object, PendingLifecycle>();
const recordSetIds = (v: RecordSetVersion) => recordSetChanges(null, v);
const savedRunOf = (r: InkMatchedRun): InkRun => ({
  end: r.copyEnd,
  left: r.left,
  start: r.copyStart,
  width: r.width,
});
const isTextBlock = (s: Schema, n: Node): boolean =>
  ElementApi.isElement(n) && !s.isInline(n) && !s.isVoid(n) && !s.isObject(n);
const asNode = (n: unknown): Node | undefined =>
  ElementApi.isElement(n) || TextApi.isText(n) ? n : undefined;
const shiftLines = (ls: readonly InkLine[], dEnd: number, dTop: number) =>
  ls.map((l) => ({ ...l, end: l.end + dEnd, top: l.top + dTop }));
const shiftRuns = (rs: readonly InkRun[], d: number) =>
  rs.map((r) => ({ ...r, end: r.end + d, start: r.start + d }));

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
    pending = {
      blocks: new Map(),
      emptiedBlocks: new Set(),
      merges: [],
      removedBlocks: new Set(),
      splits: [],
    };
    pendingLifecycles.set(updateId, pending);
  }

  const bMain = readCommitRootIndex(before, 'main');

  if (changed.has('structure') || changed.has('properties')) {
    for (const { node } of changed.removed()) {
      const id = idOf(node);

      if (id) pending.removedBlocks.add(id);
    }
    if (!changed.has('structure')) {
      const aMain = readCommitRootIndex(after, 'main');

      for (const path of changed.paths()) {
        const id = idOf(asNode(bMain?.find(path)));

        if (id && id !== idOf(asNode(aMain?.find(path)))) {
          pending.removedBlocks.add(id);
        }
      }
    }
  }
  if (!changed.has('text') && !changed.has('structure')) return;

  const inkAt = (b: IndexedBlock, p: number) =>
    tokenToInkOffset(b, p, tx.schema);
  const addEdit = (id: string, beforeText: InkText, edit: StepEdit) => {
    let track = pending.blocks.get(id);

    if (!track) {
      track = { beforeText, edits: [], hasDeletion: false };
      pending.blocks.set(id, track);
    }
    track.edits.push(edit);
    if (edit.delEnd > edit.delStart) track.hasDeletion = true;
  };

  visitDocumentChangeSections(change, (s) => {
    if (s.kind !== 'replace') return;

    const bIdx = readCommitRootIndex(before, s.root);
    const aIdx = readCommitRootIndex(after, s.root);
    const b0 = bIdx && lowestBlockAt(bIdx, s.fromA, tx.schema);
    const a0 = aIdx && lowestBlockAt(aIdx, s.fromB, tx.schema);

    if (
      !bIdx ||
      !aIdx ||
      !b0 ||
      !a0 ||
      b0.id !== a0.id ||
      !isTextBlock(tx.schema, b0.node) ||
      !isTextBlock(tx.schema, a0.node)
    ) {
      return;
    }

    const b1 = s.toA > s.fromA ? lowestBlockAt(bIdx, s.toA - 1, tx.schema) : b0;
    const a1 = s.toB > s.fromB ? lowestBlockAt(aIdx, s.toB - 1, tx.schema) : a0;
    const sameB = b1?.id === b0.id && s.toA <= b0.to - 1;
    const sameA = a1?.id === a0.id && s.toB <= a0.to - 1;
    const beforeFirstText = inkText(tx.schema, b0.node);

    if (sameB && sameA) {
      addEdit(b0.id, beforeFirstText, {
        delEnd: inkAt(b0, s.toA),
        delStart: inkAt(b0, s.fromA),
        insLen: Math.max(0, inkAt(a0, s.toB) - inkAt(a0, s.fromB)),
      });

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
        pending.splits.push({
          beforeFirstText,
          firstId: b0.id,
          secondId: openedId,
          splitEnd: inkAt(b0, s.toA),
          splitStart: inkAt(b0, s.fromA),
        });
      }

      return;
    }
    if (sameA) {
      let merged: IndexedBlock | undefined;

      bIdx.elementsOpeningIn(s.fromA, s.toA, (raw, at) => {
        const n = asNode(raw);
        const id = idOf(n);

        if (
          n &&
          id &&
          id !== b0.id &&
          isTextBlock(tx.schema, n) &&
          s.toA < at + tokenSizeOf(n)
        ) {
          merged = { from: at, id, node: n, to: at + tokenSizeOf(n) };
        }
      });
      if (merged) {
        const leftOff = inkAt(b0, s.fromA);
        const insLen = Math.max(0, inkAt(a0, s.toB) - inkAt(a0, s.fromB));

        pending.merges.push({
          beforeFirstText,
          beforeSecondText: inkText(tx.schema, merged.node),
          firstId: b0.id,
          mergeLeftOffset: leftOff,
          mergeRightTrim: inkAt(merged, s.toA),
          secondId: merged.id,
        });
        if (leftOff < beforeFirstText.text.length) {
          addEdit(b0.id, beforeFirstText, {
            delEnd: beforeFirstText.text.length,
            delStart: leftOff,
            insLen,
          });
        }
      }
    }
  });

  for (const path of changed.paths()) {
    for (let len = path.length; len >= 1; len -= 1) {
      const prev = asNode(bMain?.find(path.slice(0, len)));
      const id = idOf(prev);

      if (!id || !prev) continue;
      if (!isTextBlock(tx.schema, prev)) break;

      const next = tx.nodes.byId(id);

      if (
        inkText(tx.schema, prev).text.trim().length > 0 &&
        next &&
        isTextBlock(tx.schema, next.node) &&
        inkText(tx.schema, next.node).text.trim().length === 0
      ) {
        pending.emptiedBlocks.add(id);
      }
      break;
    }
  }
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

const copyOffsetFor = (
  copy: InkCopy,
  beforeText: InkText,
  liveOffset: number,
  maxCopy: number
): number => {
  const alignment = diffInkCopy(copy, beforeText);

  if (!alignment) return Math.min(liveOffset, maxCopy, copy.text.length);

  let best = 0;

  for (const s of alignment.stretches) {
    const bEnd = s.bStart + s.length;

    if (liveOffset >= s.bStart && liveOffset <= bEnd) {
      return Math.min(
        s.aStart + (liveOffset - s.bStart),
        maxCopy,
        copy.text.length
      );
    }
    if (bEnd <= liveOffset) best = s.aStart + s.length;
  }

  return Math.min(best, maxCopy, copy.text.length);
};

const migrateCopy = (
  copy: InkCopy,
  block: InkMarkBlock,
  destId: string,
  sliceStart: number,
  runs: readonly InkRun[],
  prefix = ''
): BlockInput | null => {
  if (sliceStart < 0 || sliceStart > copy.text.length) return null;

  const text = copy.text.slice(sliceStart);
  const kept = copy.lines.filter((l) => l.end > sliceStart);

  if (text.length > 0 && kept.length === 0) return null;

  const topShift = kept[0]?.top ?? 0;
  const shiftedRuns = shiftRuns(runs, -sliceStart);

  if (shiftedRuns.some((r) => r.start < 0 || r.end > text.length)) return null;

  const baseLines = shiftLines(kept, -sliceStart, -topShift);
  const baseH =
    baseLines.length > 0
      ? Math.max(
          0,
          ...baseLines.map((l) => l.top + l.height),
          copy.height - topShift
        )
      : 0;

  if (prefix.length === 0) {
    return {
      block: destId,
      height: baseH,
      left: block.left,
      lines: baseLines,
      runs: shiftedRuns,
      text,
      top: block.top + topShift,
      width: copy.width,
    };
  }

  const prefixH = baseLines[0]?.height ?? 24;

  return {
    block: destId,
    height: baseH + prefixH,
    left: block.left,
    lines: [
      {
        end: prefix.length,
        height: prefixH,
        left: 0,
        top: 0,
        width: copy.width,
      },
      ...shiftLines(baseLines, prefix.length, prefixH),
    ],
    runs: shiftRuns(shiftedRuns, prefix.length),
    text: prefix + text,
    top: block.top + topShift - prefixH,
    width: copy.width,
  };
};

const toBlockInput = (copy: InkCopy, block: InkMarkBlock): BlockInput => ({
  ...copy,
  ...block,
});

const combineMerged = (a: BlockInput, b: BlockInput): BlockInput => {
  const gap = Math.max(a.height, b.top - a.top);

  return {
    block: a.block,
    height: Math.max(a.height, gap + b.height),
    left: a.left,
    lines: [...a.lines, ...shiftLines(b.lines, a.text.length, gap)],
    runs: [...a.runs, ...shiftRuns(b.runs, a.text.length)],
    text: a.text + b.text,
    top: a.top,
    width: Math.max(a.width, b.width),
  };
};

type BlockTransform = 'drop' | 'keep' | readonly BlockInput[];
type BlockTransformFn = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock,
  id: string,
  copies: RecordSetVersion
) => BlockTransform;

const applyMarkMigrations = (
  tx: LifecycleTx,
  codec: InkLifecycleCodec,
  candidateIds: readonly string[],
  dropMark: (id: string) => void,
  transform: BlockTransformFn
): Set<string> => {
  const handled = new Set<string>();

  for (const id of candidateIds) {
    const store = getValueRecords(tx.value());
    const copies = getRecordSetVersion(store, COPIES);
    const record = readRecord(getRecordSetVersion(store, MARKS), id);
    const mark = record && codec.decodeMark(id, record, copies);

    if (!record || !mark || typeof record.points !== 'string') continue;

    let changed = false;
    let shouldDrop = false;
    const byBlock = new Map<string, BlockInput>();
    const push = (input: BlockInput) => {
      const prev = byBlock.get(input.block);

      byBlock.set(
        input.block,
        prev ? (mark.margin ? prev : combineMerged(prev, input)) : input
      );
    };

    for (const block of mark.blocks) {
      const copy = codec.readCopy(copies, block.copy);

      if (!copy) {
        changed = false;
        break;
      }

      const res = transform(mark, copy, block, id, copies);

      if (res === 'drop') {
        shouldDrop = true;
        break;
      }
      if (res === 'keep') {
        push(toBlockInput(copy, block));
        continue;
      }
      changed = true;
      for (const input of res) push(input);
    }

    if (shouldDrop) {
      dropMark(id);
      handled.add(id);
    } else if (changed && byBlock.size > 0) {
      try {
        const encoded = codec.encodeMark(
          {
            at: mark.at,
            blocks: [...byBlock.values()],
            brush: mark.brush,
            direction: mark.direction,
            ...(mark.margin ? { margin: mark.margin } : {}),
            samples: mark.samples,
          },
          mark.author,
          (blockId, text) => {
            if (!text.includes(INK_VOID)) return undefined;

            const holder = tx.nodes.byId(blockId);
            const now = holder && inkText(tx.schema, holder.node);

            return now?.text === text ? now.voids : undefined;
          }
        );

        codec.writeEncodedMark(tx, id, encoded, record.points, true);
        handled.add(id);
      } catch {
        // Keep the existing mark record if re-encoding fails validation.
      }
    }
  }

  return handled;
};

const migrateSplitBlock = (
  tx: LifecycleTx,
  split: SplitOp,
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock,
  isDigitized: boolean
): BlockTransform => {
  if (copy.lines.length === 0) return 'keep';
  if (mark.margin) {
    const [fromLine, toLine] = marginLineSpanOf(copy.lines, mark, block.top);
    const copySplit = copyOffsetFor(
      copy,
      split.beforeFirstText,
      split.splitEnd,
      copy.text.length
    );
    const fromStart = lineStart(copy.lines, fromLine);
    const toEnd = copy.lines[toLine]?.end ?? copy.text.length;
    const second = tx.nodes.byId(split.secondId);
    const secondNonEmpty =
      second !== null && inkText(tx.schema, second.node).text.length > 0;

    if (fromStart < copySplit && (toEnd <= copySplit || !secondNonEmpty)) {
      return 'keep';
    }

    const migrated = migrateCopy(copy, block, split.secondId, copySplit, []);

    return migrated
      ? fromStart >= copySplit
        ? [migrated]
        : [toBlockInput(copy, block), migrated]
      : 'keep';
  }

  const matched = matchMarkBlock(copy, block, split.beforeFirstText);

  if (matched.kind === 'changed' || matched.runs.length === 0) return 'keep';

  const left: InkRun[] = [];
  const right: InkRun[] = [];
  let deleted = 0;

  for (const run of matched.runs) {
    if (run.end <= split.splitStart) left.push(savedRunOf(run));
    else if (run.start >= split.splitEnd) right.push(savedRunOf(run));
    else if (
      split.splitEnd > split.splitStart &&
      run.start >= split.splitStart &&
      run.end <= split.splitEnd
    ) {
      deleted += 1;
    } else {
      return 'keep';
    }
  }
  if (left.length === 0 && right.length === 0 && deleted > 0 && !isDigitized) {
    return 'drop';
  }
  if (right.length === 0) return 'keep';

  const copySplit = copyOffsetFor(
    copy,
    split.beforeFirstText,
    split.splitEnd,
    Math.min(...right.map((r) => r.start))
  );
  const migratedRight = migrateCopy(
    copy,
    block,
    split.secondId,
    copySplit,
    right
  );

  return migratedRight
    ? left.length > 0
      ? [{ ...toBlockInput(copy, block), runs: left }, migratedRight]
      : [migratedRight]
    : 'keep';
};

const migrateMergeBlock = (
  merge: MergeOp,
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock,
  isDigitized: boolean,
  hasFirstBlock: boolean
): BlockTransform => {
  if (copy.lines.length === 0) return 'drop';

  const prefix = hasFirstBlock
    ? ''
    : merge.beforeFirstText.text.slice(0, merge.mergeLeftOffset);
  const finish = (trim: number, runs: readonly InkRun[]): BlockTransform => {
    const migrated = migrateCopy(
      copy,
      block,
      merge.firstId,
      trim,
      runs,
      prefix
    );

    return migrated ? [migrated] : 'drop';
  };

  if (mark.margin) return finish(0, []);

  const matched = matchMarkBlock(copy, block, merge.beforeSecondText);

  if (matched.kind === 'changed' || matched.runs.length === 0) {
    return finish(0, block.runs);
  }

  const kept: InkRun[] = [];
  let deleted = 0;

  for (const run of matched.runs) {
    if (merge.mergeRightTrim > 0 && run.end <= merge.mergeRightTrim) {
      deleted += 1;
    } else kept.push(savedRunOf(run));
  }
  if (kept.length === 0 && deleted > 0 && !isDigitized) return 'drop';

  const copyTrim =
    merge.mergeRightTrim > 0
      ? copyOffsetFor(
          copy,
          merge.beforeSecondText,
          merge.mergeRightTrim,
          kept.length > 0
            ? Math.min(...kept.map((r) => r.start))
            : copy.text.length
        )
      : 0;

  return finish(copyTrim, kept);
};

const isMarkPurelyDeleted = (
  mark: InkMark,
  copies: RecordSetVersion,
  deletedBlocks: ReadonlyMap<string, BlockTrack>,
  codec: InkLifecycleCodec
): boolean => {
  let sawAny = false;

  for (const block of mark.blocks) {
    const copy = codec.readCopy(copies, block.copy);
    const track =
      copy && copy.lines.length > 0 && block.runs.length > 0
        ? deletedBlocks.get(copy.block)
        : undefined;

    if (!copy || !track) return false;

    const matched = matchMarkBlock(copy, block, track.beforeText);

    if (matched.kind === 'changed' || matched.runs.length === 0) return false;
    for (const run of matched.runs) {
      sawAny = true;
      if (!isSpanPurelyDeleted(run.start, run.end, track.edits)) return false;
    }
  }

  return sawAny;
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

  const dead = new Set(
    [...pending.removedBlocks].filter((id) => !tx.nodes.byId(id))
  );
  const emptied = new Set(
    [...pending.emptiedBlocks].filter((id) => {
      const h = tx.nodes.byId(id);

      return (
        h &&
        isTextBlock(tx.schema, h.node) &&
        inkText(tx.schema, h.node).text.trim().length === 0
      );
    })
  );
  const deleted = new Map(
    [...pending.blocks].filter(
      ([id, track]) => track.hasDeletion && tx.nodes.byId(id)
    )
  );

  const splits = pending.splits.filter(
    (s) => tx.nodes.byId(s.firstId) && tx.nodes.byId(s.secondId)
  );
  const merges = pending.merges.filter(
    (m) => tx.nodes.byId(m.firstId) && !tx.nodes.byId(m.secondId)
  );
  const touched = new Set<string>([
    ...dead,
    ...emptied,
    ...deleted.keys(),
    ...splits.map((s) => s.firstId),
    ...merges.map((m) => m.secondId),
  ]);

  if (touched.size === 0) return;

  const store = getValueRecords(tx.value());
  const marks = getRecordSetVersion(store, MARKS);
  const copies = getRecordSetVersion(store, COPIES);

  if (!marks || !copies) return;

  const digitized = getRecordSetVersion(store, DIGITIZED);
  const candidates: string[] = [];

  for (const id of recordSetIds(marks)) {
    const rec = readRecord(marks, id);

    if (!rec || !codec.canRemoveMarkAuthor(editor, rec.author)) continue;
    for (const copyId of codec.copiesOf(rec) ?? []) {
      const copyRec = readRecord(copies, copyId);

      if (
        copyRec &&
        typeof copyRec.block === 'string' &&
        touched.has(copyRec.block)
      ) {
        candidates.push(id);
        break;
      }
    }
  }
  if (candidates.length === 0) return;

  const dropMark = (id: string) => {
    tx.records.drop(MARKS, id);
    if (readRecord(digitized, id)) tx.records.drop(DIGITIZED, id);
  };
  const isDig = (id: string) => readRecord(digitized, id) !== undefined;
  const handled = new Set<string>();
  const runPass = (fn: BlockTransformFn) => {
    for (const id of applyMarkMigrations(tx, codec, candidates, dropMark, fn)) {
      handled.add(id);
    }
  };

  if (splits.length > 0) {
    const byFirst = new Map(splits.map((s) => [s.firstId, s]));

    runPass((m, c, b, mid) => {
      const sp = byFirst.get(c.block);

      return sp ? migrateSplitBlock(tx, sp, m, c, b, isDig(mid)) : 'keep';
    });
  }
  if (merges.length > 0) {
    const bySecond = new Map(merges.map((m) => [m.secondId, m]));

    runPass((m, c, b, mid, curCopies) => {
      const mg = bySecond.get(c.block);

      if (!mg) return 'keep';

      const hasFirst = m.blocks.some(
        (mb) => codec.readCopy(curCopies, mb.copy)?.block === mg.firstId
      );

      return migrateMergeBlock(mg, m, c, b, isDig(mid), hasFirst);
    });
  }

  const finalStore = getValueRecords(tx.value());
  const finalMarks = getRecordSetVersion(finalStore, MARKS);
  const finalCopies = getRecordSetVersion(finalStore, COPIES);
  const finalDig = getRecordSetVersion(finalStore, DIGITIZED);

  if (!finalMarks || !finalCopies) return;

  for (const id of candidates) {
    if (handled.has(id)) continue;

    const rec = readRecord(finalMarks, id);

    if (!rec || !codec.canRemoveMarkAuthor(editor, rec.author)) continue;

    const isMargin = rec.side !== undefined;
    const dropByBlock = (codec.copiesOf(rec) ?? []).some((cid) => {
      const cr = readRecord(finalCopies, cid);

      return (
        typeof cr?.block === 'string' &&
        (dead.has(cr.block) ||
          (!isMargin &&
            typeof cr.lines === 'string' &&
            cr.lines.length > 0 &&
            emptied.has(cr.block)))
      );
    });
    const mark =
      !dropByBlock && !isMargin && !readRecord(finalDig, id) && deleted.size > 0
        ? codec.decodeMark(id, rec, finalCopies)
        : undefined;

    if (
      dropByBlock ||
      (mark && isMarkPurelyDeleted(mark, finalCopies, deleted, codec))
    ) {
      dropMark(id);
    }
  }
};

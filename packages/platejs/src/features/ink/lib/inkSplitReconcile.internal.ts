import {
  type EditorCoreStateView,
  type EditorDocumentValue,
  ElementApi,
  getRecordSetVersion,
  getValueRecords,
  type Node,
  type Path,
  type RecordSetVersion,
  type RuntimeAnyEditor,
  readRecord,
  recordSetChanges,
} from '../../../facade';
import type { InkCopy, InkMark, InkMarkInput } from './BaseInkPlugin';
import { matchMarkBlock } from './inkAnchor.internal';
import { INK_VOID, type InkText } from './inkDiff.internal';
import {
  applySplitToWorkingMark,
  asCopy,
  asMarkBlock,
  type StepEdit,
  type WorkingBlock,
  type WorkingMark,
} from './inkLifecycleGeometry.internal';
import { inkText } from './inkMatch.internal';
import { COPIES, DIGITIZED, idOf, MARKS } from './inkPlaces.internal';

type SavedRecord = Readonly<Record<string, unknown>>;
type Schema = EditorCoreStateView['schema'];

export type LifecycleTx = Readonly<{
  nodes: Readonly<{
    byId: (
      id: string
    ) => Readonly<{ node: Node; path: Path; root?: string }> | null;
  }>;
  records: Readonly<{
    drop: (set: string, id: string) => void;
    patch: (
      set: string,
      id: string,
      delta: Readonly<{ set?: SavedRecord; unset?: readonly string[] }>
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

const recordSetIds = (v: RecordSetVersion) => recordSetChanges(null, v);
const isTextBlock = (s: Schema, n: Node): boolean =>
  ElementApi.isElement(n) && !s.isInline(n) && !s.isVoid(n) && !s.isObject(n);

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

export const isWorkingMarkPurelyDeleted = (
  mark: WorkingMark,
  tracks: ReadonlyMap<
    string,
    Readonly<{ beforeText: InkText; edits: readonly StepEdit[] }>
  >
): boolean => {
  if (mark.dropped || mark.margin || mark.isDigitized) return false;

  let sawAny = false;

  for (const block of mark.blocks) {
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

export const toWorkingMark = (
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
      sourceCopy: copy,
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

export const encodeAndWriteWorkingMark = (
  tx: LifecycleTx,
  wm: WorkingMark,
  codec: InkLifecycleCodec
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
    const encoded = codec.encodeMark(
      {
        at: wm.at,
        blocks: blocksInput,
        brush: wm.brush,
        direction: wm.direction,
        ...(wm.margin ? { margin: wm.margin } : {}),
        samples: wm.samples,
      },
      wm.author,
      (blockId, text) =>
        text.includes(INK_VOID) ? readVoids(blockId) : undefined
    );

    codec.writeEncodedMark(tx, wm.id, encoded, wm.points, true);

    return true;
  } catch (error) {
    if (codec.isInkRefusal(error)) return false;
    throw error;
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
  tx: LifecycleTx,
  copies: RecordSetVersion,
  decoded: InkMark,
  readCopy: InkLifecycleCodec['readCopy']
) => {
  const doc = tx.value();
  const ops: Array<{
    before: string;
    firstId: string;
    secondId: string;
    splitAt: number;
  }> = [];

  for (const block of decoded.blocks) {
    const copy = readCopy(copies, block.copy);
    const holder =
      copy && copy.lines.length > 0 ? tx.nodes.byId(copy.block) : null;

    if (!copy || !holder || !isTextBlock(tx.schema, holder.node)) continue;

    const headText = inkText(tx.schema, holder.node).text;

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
      step++
    ) {
      const nextNode = parentChildren[startIndex + step];
      const nextId =
        nextNode && isTextBlock(tx.schema, nextNode)
          ? idOf(nextNode)
          : undefined;

      if (!nextNode || !nextId) break;

      const nextText = inkText(tx.schema, nextNode).text;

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
  tx: LifecycleTx,
  copies: RecordSetVersion,
  decoded: InkMark,
  readCopy: InkLifecycleCodec['readCopy']
): boolean => {
  for (const block of decoded.blocks) {
    const copy = readCopy(copies, block.copy);

    if (!copy || copy.lines.length === 0) continue;
    const holder = tx.nodes.byId(copy.block);

    // Never write back on a missing block: concurrent block delete + mark add
    // keeps zero remote write-back so undo restores both cleanly.
    if (!holder) continue;

    const now = inkText(tx.schema, holder.node);

    if (copy.text.length > 0 && now.text.length === 0) return true;
    if (
      !decoded.margin &&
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

export const reconcileConvergedSplitMarks = (
  editor: RuntimeAnyEditor,
  tx: LifecycleTx,
  codec: InkLifecycleCodec
): void => {
  const store = getValueRecords(tx.value());
  const marks = getRecordSetVersion(store, MARKS);
  const copies = getRecordSetVersion(store, COPIES);

  if (!marks || !copies) return;

  const digitized = getRecordSetVersion(store, DIGITIZED);
  const droppedIds: string[] = [];

  for (const id of recordSetIds(marks)) {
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

    const ops = collectConvergedSplitOps(tx, copies, decoded, codec.readCopy);

    if (ops.length === 0) {
      if (shouldPruneRemotelyDeletedMark(tx, copies, decoded, codec.readCopy)) {
        tx.records.drop(MARKS, id);
        if (readRecord(digitized, id) !== undefined) {
          tx.records.drop(DIGITIZED, id);
        }
        droppedIds.push(id);
      }
      continue;
    }

    const wm = toWorkingMark(
      id,
      decoded,
      rec.points,
      copies,
      codec,
      codec.isDigitized(editor, digitized, id)
    );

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
    if (wm.changed && !wm.dropped && wm.blocks.length > 0) {
      encodeAndWriteWorkingMark(tx, wm, codec);
    }
  }

  if (droppedIds.length > 0) {
    const afterStore = getValueRecords(tx.value());
    const afterMarks = getRecordSetVersion(afterStore, MARKS);
    const afterCopies = getRecordSetVersion(afterStore, COPIES);

    if (afterCopies) {
      const referenced = new Set<string>();

      for (const markId of recordSetIds(afterMarks)) {
        const markRec = readRecord(afterMarks, markId);

        if (!markRec) continue;
        for (const copyId of codec.copiesOf(markRec) ?? []) {
          referenced.add(copyId);
        }
      }
      for (const copyId of recordSetIds(afterCopies)) {
        if (!referenced.has(copyId)) tx.records.drop(COPIES, copyId);
      }
    }
  }
};

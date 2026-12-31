import {
  type Doc,
  type Editor,
  type EditorState,
  historyOf,
  isElementNode,
  type NodeJSON,
  type Receipt,
  recordDelete,
  span,
  type Step,
  type Transaction,
} from '../../core';
import type { InkMark, InkMarkInput } from '../types';
import { matchMarkBlock } from './inkAnchor.internal';
import {
  copyIn,
  encodeMark,
  isInkRefusal,
  markIn,
  writeEncodedMark,
} from './inkCodec.internal';
import { INK_VOID, type InkText } from './inkDiff.internal';
import {
  applyMergeToWorkingMark,
  applySplitToWorkingMark,
  asCopy,
  asMarkBlock,
  type WorkingBlock,
  workingBlock,
  type WorkingMark,
} from './inkLifecycleGeometry.internal';
import { inkText } from './inkMatch.internal';
import { idOf } from './inkPlaces.internal';
import {
  canRemoveMarkAuthor,
  COPIES,
  copiesOf,
  DIGITIZED,
  docValueOf,
  findBlockById,
  getValueRecords,
  type InkPath,
  type InkSchemaLike,
  isTextBlock,
  MARKS,
  pathNext,
  readEditorSyncAccess,
  readEffectiveDigitized,
  readRecord,
  type RecordSetVersion,
  type SavedRecord,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
} from './inkRecords.internal';

type BlockSnapshot = Readonly<{
  id: string;
  isText: boolean;
  node: NodeJSON;
  path: InkPath;
  root?: string;
  text: InkText;
}>;

interface InkMarkTracker {
  doc: Doc | null;
  initialized: boolean;
  markIds: Set<string>;
  referencedBlocks: Set<string> | null;
}

const editorMarkTrackers = new WeakMap<Editor, InkMarkTracker>();

const isSavedRecord = (value: unknown): value is SavedRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pathPrev = (path: InkPath): InkPath | null => {
  if (path.length === 0) return null;
  const last = path.at(-1);
  if (last === undefined || last <= 0) return null;
  return [...path.slice(0, -1), last - 1];
};

const getNodeAtPathNative = (
  state: EditorState,
  path: InkPath,
  root?: string
): NodeJSON | undefined => {
  if (path.length === 0) return undefined;
  const pt = state.doc.point(path, 0, root);
  if (!pt) return undefined;
  const limit = state.doc.size(root);
  if (pt.pos >= limit) return undefined;
  for (const [, at, node] of state.doc.nodes(
    span(pt.pos, Math.min(pt.pos + 1, limit), root)
  )) {
    if (at.pos === pt.pos) return node;
  }
  return undefined;
};

const toBlockSnapshot = (
  schema: InkSchemaLike,
  node: NodeJSON,
  path: InkPath,
  root?: string
): BlockSnapshot | undefined => {
  if (!isElementNode(node) || schemaIsInline(schema, node)) return undefined;
  const id = idOf(node);
  if (!id) return undefined;
  const voidOrObj = schemaIsVoid(schema, node) || schemaIsObject(schema, node);
  const textBlock = isTextBlock(schema, node);
  if (!voidOrObj && !textBlock) return undefined;
  return {
    id,
    isText: textBlock,
    node,
    path,
    ...(root !== undefined ? { root } : {}),
    text: inkText(schema, node),
  };
};

const readBlockSnapshotById = (
  state: EditorState,
  id: string,
  cache: Map<string, BlockSnapshot | null>
): BlockSnapshot | undefined => {
  if (cache.has(id)) return cache.get(id) ?? undefined;
  const hit = findBlockById(state, id);
  const snap = hit
    ? toBlockSnapshot(state.schema, hit.node, hit.path, hit.root)
    : undefined;
  cache.set(id, snap ?? null);
  return snap;
};

const collectBlocksById = (
  nodes: readonly NodeJSON[],
  schema: InkSchemaLike,
  out = new Map<string, BlockSnapshot>(),
  prefix: InkPath = []
): Map<string, BlockSnapshot> => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];

    if (!isElementNode(node)) continue;
    if (schemaIsInline(schema, node)) continue;

    const snap = toBlockSnapshot(schema, node, path);
    const voidOrObj =
      schemaIsVoid(schema, node) || schemaIsObject(schema, node);

    if (snap) {
      out.set(snap.id, snap);
    }
    if (!voidOrObj) {
      collectBlocksById(node.children, schema, out, path);
    }
  }

  return out;
};

const getNodeAtPath = (
  nodes: readonly NodeJSON[],
  path: InkPath
): NodeJSON | undefined => {
  let cur: NodeJSON | undefined;
  let children: readonly NodeJSON[] = nodes;

  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];

    cur = children[idx];
    if (!cur) return undefined;
    if (i < path.length - 1) {
      if (!isElementNode(cur)) return undefined;
      ({ children } = cur);
    }
  }

  return cur;
};

const getCommitSteps = (receipt: Receipt): readonly Step[] =>
  receipt.changes.length > 0
    ? receipt.changes.flatMap((c) => c.steps)
    : receipt.change.steps;

/**
 * Tracks active `ink-marks` IDs per editor incrementally from commit steps so
 * text keystrokes never invoke `doc.toJSON()`.
 */
const syncTrackedMarks = (editor: Editor, receipt: Receipt): InkMarkTracker => {
  let tracker = editorMarkTrackers.get(editor);
  if (!tracker) {
    tracker = {
      doc: null,
      initialized: false,
      markIds: new Set(),
      referencedBlocks: null,
    };
    editorMarkTrackers.set(editor, tracker);
  }

  if (tracker.initialized && tracker.doc === receipt.after.doc) {
    return tracker;
  }

  const steps = getCommitSteps(receipt);
  const isCheckpointReplacement =
    receipt.changes.length === 0 &&
    receipt.change.steps.length === 0 &&
    receipt.before.doc !== receipt.after.doc;

  if (isCheckpointReplacement) {
    const afterMarks = readRecord(
      getValueRecords(docValueOf(receipt.after)),
      MARKS
    );
    tracker.markIds = new Set(afterMarks ? Object.keys(afterMarks) : []);
    tracker.referencedBlocks = null;
    tracker.doc = receipt.after.doc;
    tracker.initialized = true;
    return tracker;
  }

  if (!tracker.initialized) {
    const beforeMarks = readRecord(
      getValueRecords(docValueOf(receipt.before)),
      MARKS
    );
    tracker.markIds = new Set(beforeMarks ? Object.keys(beforeMarks) : []);
    tracker.referencedBlocks = null;
    tracker.doc = receipt.before.doc;
    tracker.initialized = true;
  } else if (tracker.doc !== receipt.before.doc) {
    const afterMarks = readRecord(
      getValueRecords(docValueOf(receipt.after)),
      MARKS
    );
    tracker.markIds = new Set(afterMarks ? Object.keys(afterMarks) : []);
    tracker.referencedBlocks = null;
    tracker.doc = receipt.after.doc;
    return tracker;
  }

  for (const step of steps) {
    if (step.kind !== 'record') continue;
    if (step.collection === MARKS) {
      tracker.referencedBlocks = null;
      if (receipt.after.doc.record(MARKS, step.id) !== undefined) {
        tracker.markIds.add(step.id);
      } else {
        tracker.markIds.delete(step.id);
      }
    } else if (step.collection === COPIES) {
      tracker.referencedBlocks = null;
    }
  }
  tracker.doc = receipt.after.doc;
  return tracker;
};

const readTrackedBlocks = (
  tracker: InkMarkTracker,
  doc: Doc
): ReadonlySet<string> => {
  if (tracker.referencedBlocks) return tracker.referencedBlocks;
  const blocks = new Set<string>();
  for (const id of tracker.markIds) {
    const rawMark = doc.record(MARKS, id);
    if (!isSavedRecord(rawMark)) continue;
    for (const cid of copiesOf(rawMark) ?? []) {
      const rawCopy = doc.record(COPIES, cid);
      if (isSavedRecord(rawCopy) && typeof rawCopy.block === 'string') {
        blocks.add(rawCopy.block);
      }
    }
  }
  tracker.referencedBlocks = blocks;
  return blocks;
};

const blockIdentity = (
  doc: Doc,
  blockId: string
): readonly [string | null, NodeJSON | undefined] => {
  const mainKey = doc.byId(blockId);
  if (mainKey !== null) {
    return [mainKey, doc.node(mainKey)?.value];
  }
  for (const root of doc.roots()) {
    const key = doc.byId(blockId, root);
    if (key !== null) return [key, doc.node(key)?.value];
  }
  return [null, undefined];
};

const anyTrackedBlockChanged = (
  beforeDoc: Doc,
  afterDoc: Doc,
  blockIds: ReadonlySet<string>
): boolean => {
  for (const blockId of blockIds) {
    const [beforeKey, beforeNode] = blockIdentity(beforeDoc, blockId);
    const [afterKey, afterNode] = blockIdentity(afterDoc, blockId);
    if (beforeKey !== afterKey || beforeNode !== afterNode) return true;
  }
  return false;
};

const readCopiesForMark = (
  doc: Doc,
  record: SavedRecord
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const cid of copiesOf(record) ?? []) {
    const raw = doc.record(COPIES, cid);
    if (raw !== undefined) out[cid] = raw;
  }
  return out;
};

const toWorkingMark = (
  mark: InkMark,
  copies: RecordSetVersion,
  points: string,
  isDigitized: boolean
): WorkingMark | null => {
  const blocks: WorkingBlock[] = [];

  for (const block of mark.blocks) {
    const saved = copyIn(copies, block.copy);

    if (!saved) return null;
    blocks.push(workingBlock(saved, block));
  }

  return {
    blocks,
    changed: false,
    dropped: false,
    isDigitized,
    mark,
    points,
  };
};

const commitWorkingMark = (tx: Transaction, working: WorkingMark): void => {
  const { id } = working.mark;
  const { doc } = tx.state;

  if (working.dropped || working.blocks.length === 0) {
    if (doc.record(MARKS, id) !== undefined) recordDelete(tx, MARKS, id);
    if (doc.record(DIGITIZED, id) !== undefined) {
      recordDelete(tx, DIGITIZED, id);
    }

    return;
  }

  if (!working.changed) return;

  const input: InkMarkInput = {
    at: working.mark.at,
    blocks: working.blocks.map((b) => ({
      block: b.block,
      height: b.height,
      left: b.left,
      lines: b.lines,
      runs: b.runs,
      text: b.text,
      top: b.top,
      ...(b.voids === undefined ? {} : { voids: b.voids }),
      width: b.width,
    })),
    brush: working.mark.brush,
    direction: working.mark.direction,
    ...(working.mark.margin ? { margin: working.mark.margin } : {}),
    samples: working.mark.samples,
  };

  try {
    const encoded = encodeMark(input, working.mark.author, (blockId, text) => {
      if (text.length > 0 && !text.includes(INK_VOID)) return undefined;
      const holder = findBlockById(tx, blockId);
      const now = holder ? inkText(tx.state.schema, holder.node) : undefined;

      return now?.text === text ? now.voids : undefined;
    });

    writeEncodedMark(tx, id, encoded, working.points, true);
  } catch (error) {
    if (!isInkRefusal(error)) throw error;
    if (doc.record(MARKS, id) !== undefined) recordDelete(tx, MARKS, id);
    if (doc.record(DIGITIZED, id) !== undefined) {
      recordDelete(tx, DIGITIZED, id);
    }
  }
};

const pruneSupersededCopies = (
  tx: Transaction,
  markIds: ReadonlySet<string>,
  candidates: ReadonlySet<string>
): void => {
  const { doc } = tx.state;
  const referenced = new Set<string>();
  for (const markId of markIds) {
    const rec = doc.record(MARKS, markId);
    if (!isSavedRecord(rec)) continue;
    for (const copyId of copiesOf(rec) ?? []) referenced.add(copyId);
  }
  for (const copyId of candidates) {
    if (!referenced.has(copyId) && doc.record(COPIES, copyId) !== undefined) {
      recordDelete(tx, COPIES, copyId);
    }
  }
};

const pendingSplits = new WeakSet<Editor>();

export const reconcileRemoteInk = (editor: Editor, receipt: Receipt) => {
  if (receipt.change.origin === 'remote') {
    const { markIds } = syncTrackedMarks(editor, receipt);
    if (markIds.size > 0) {
      pendingSplits.add(editor);
    }
  }
  if (!pendingSplits.has(editor)) return;
  queueMicrotask(() => {
    if (
      !pendingSplits.has(editor) ||
      editor.readOnly ||
      readEditorSyncAccess(editor) === 'read'
    ) {
      return;
    }
    pendingSplits.delete(editor);
    const doc = docValueOf(editor);
    const marks = doc.records?.[MARKS];
    const copies = doc.records?.[COPIES];
    if (!marks || !copies) return;
    const blocks = collectBlocksById(doc.children, editor.state.schema);
    const updates: WorkingMark[] = [];
    for (const [id, record] of Object.entries(marks)) {
      if (
        !canRemoveMarkAuthor(editor, record.author) ||
        typeof record.points !== 'string'
      ) {
        continue;
      }
      const decoded = markIn(id, record, copies);
      if (!decoded || decoded.margin) continue;
      const working = toWorkingMark(
        decoded,
        copies,
        record.points,
        readEffectiveDigitized(editor, doc.records?.[DIGITIZED], id) !==
          undefined
      );
      if (!working) continue;
      for (const block of [...working.blocks]) {
        const first = blocks.get(block.block);
        if (
          !first?.isText ||
          !first.text.text ||
          first.text.text.length >= block.text.length
        ) {
          continue;
        }
        const secondId = idOf(
          getNodeAtPath(doc.children, pathNext(first.path))
        );
        const second = secondId && blocks.get(secondId);
        if (
          !second ||
          !second.isText ||
          first.text.text + second.text.text !== block.text
        ) {
          continue;
        }
        applySplitToWorkingMark(working, {
          kind: 'split',
          beforeFirstText: block,
          firstId: block.block,
          secondId: second.id,
          splitStart: first.text.text.length,
          splitEnd: first.text.text.length,
        });
      }
      if (working.changed) updates.push(working);
    }
    if (updates.length) {
      editor.update(
        (tx) => {
          for (const working of updates) commitWorkingMark(tx, working);
        },
        { save: false, tags: ['ink:split'] }
      );
    }
  });
};

type BlockStepEdit = Readonly<{
  delEnd: number;
  delStart: number;
  insLen: number;
}>;

const isSpanPurelyDeleted = (
  start: number,
  end: number,
  edits: readonly BlockStepEdit[]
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

const pureDeletedRange = (
  before: string,
  after: string
): readonly [number, number] | null => {
  if (after.length >= before.length) return null;
  let prefix = 0;
  const maxPrefix = after.length;

  while (
    prefix < maxPrefix &&
    before.charCodeAt(prefix) === after.charCodeAt(prefix)
  ) {
    prefix += 1;
  }

  let suffix = 0;
  const maxSuffix = after.length - prefix;

  while (
    suffix < maxSuffix &&
    before.charCodeAt(before.length - 1 - suffix) ===
      after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix += 1;
  }

  if (prefix + suffix !== after.length) return null;

  return [prefix, before.length - suffix] as const;
};

const isMeaningfulDocStep = (step: Step): boolean =>
  step.kind === 'replace' ||
  step.kind === 'split' ||
  step.kind === 'join' ||
  step.kind === 'move' ||
  step.kind === 'wrap' ||
  step.kind === 'unwrap';

const breakNextHistoryMerge = new WeakSet<Editor>();

/**
 * Reconcile ink marks after a commit when blocks are deleted, emptied,
 * split (Enter), merged (Backspace), or have their anchored words purely deleted.
 */
export const reconcileVnextInkLifecycle = (
  editor: Editor,
  receipt: Receipt
): void => {
  const tracker = syncTrackedMarks(editor, receipt);
  const trackedMarkIds = tracker.markIds;
  const { origin, tags } = receipt.change;

  if (origin === 'undo' || origin === 'redo') {
    breakNextHistoryMerge.delete(editor);
    return;
  }
  if (
    tags.includes('ink:reconciled') ||
    tags.includes('ink:init') ||
    tags.includes('ink:split')
  ) {
    return;
  }

  const allSteps = getCommitSteps(receipt);

  if (allSteps.length === 0 || !allSteps.some(isMeaningfulDocStep)) return;

  const remote = origin === 'remote';

  if (breakNextHistoryMerge.has(editor)) {
    breakNextHistoryMerge.delete(editor);
    historyOf(editor)?.boundary();
  }

  if (trackedMarkIds.size === 0) return;

  const afterDoc = receipt.after.doc;
  const trackedBlocks = readTrackedBlocks(tracker, afterDoc);

  if (
    trackedBlocks.size === 0 ||
    !anyTrackedBlockChanged(receipt.before.doc, afterDoc, trackedBlocks)
  ) {
    return;
  }

  const { schema } = receipt.after;

  const decodedMarks: Array<{
    readonly record: SavedRecord;
    readonly working: WorkingMark;
  }> = [];
  const referencedBlockIds = new Set<string>();

  for (const id of trackedMarkIds) {
    const rawRecord = afterDoc.record(MARKS, id);
    if (
      !isSavedRecord(rawRecord) ||
      !canRemoveMarkAuthor(editor, rawRecord.author)
    ) {
      continue;
    }
    const localCopies = readCopiesForMark(afterDoc, rawRecord);
    const decoded = markIn(id, rawRecord, localCopies);
    if (!decoded) continue;

    const points = typeof rawRecord.points === 'string' ? rawRecord.points : '';
    const rawDigitized = afterDoc.record(DIGITIZED, id);
    const isDigitized =
      rawDigitized !== undefined &&
      readEffectiveDigitized(editor, { [id]: rawDigitized }, id) !== undefined;
    const working = toWorkingMark(decoded, localCopies, points, isDigitized);
    if (!working) continue;

    decodedMarks.push({ record: rawRecord, working });
    for (const blk of working.blocks) {
      referencedBlockIds.add(blk.block);
    }
  }

  if (decodedMarks.length === 0) return;

  const beforeCache = new Map<string, BlockSnapshot | null>();
  const afterCache = new Map<string, BlockSnapshot | null>();
  const candidateFirstIds = new Set<string>(referencedBlockIds);

  for (const blockId of referencedBlockIds) {
    const beforeSnap = readBlockSnapshotById(
      receipt.before,
      blockId,
      beforeCache
    );
    const afterSnap = readBlockSnapshotById(receipt.after, blockId, afterCache);
    if (beforeSnap && !afterSnap) {
      // Include previous sibling so merges of an unmarked block with a marked block are detected.
      const prevPath = pathPrev(beforeSnap.path);
      if (prevPath) {
        const prevNode = getNodeAtPathNative(
          receipt.before,
          prevPath,
          beforeSnap.root
        );
        const prevId = idOf(prevNode);
        if (prevId) candidateFirstIds.add(prevId);
      }
    }
  }

  if (
    remote &&
    ![...referencedBlockIds].some((id) => {
      const before = readBlockSnapshotById(receipt.before, id, beforeCache);
      const after = readBlockSnapshotById(receipt.after, id, afterCache);
      return (
        before?.isText &&
        before.text.text.trim() &&
        after?.isText &&
        !after.text.text.trim()
      );
    })
  ) {
    return;
  }

  // Detect splits and merges from before/after block structure via native Doc queries
  const splits: Array<{
    beforeFirstText: InkText;
    firstId: string;
    secondId: string;
    splitEnd: number;
    splitStart: number;
  }> = [];
  const merges: Array<{
    beforeFirstText: InkText;
    beforeSecondText: InkText;
    firstId: string;
    mergeLeftOffset: number;
    mergeRightTrim: number;
    secondId: string;
  }> = [];

  for (const firstId of candidateFirstIds) {
    const beforeSnap = readBlockSnapshotById(
      receipt.before,
      firstId,
      beforeCache
    );
    const afterFirst = readBlockSnapshotById(
      receipt.after,
      firstId,
      afterCache
    );
    if (!beforeSnap?.isText || !afterFirst?.isText) continue;

    // Split detection: first block shortened and next sibling is a new text block whose text was the suffix
    if (afterFirst.text.text.length < beforeSnap.text.text.length) {
      const nextSibling = getNodeAtPathNative(
        receipt.after,
        pathNext(afterFirst.path),
        afterFirst.root
      );
      const secondId = idOf(nextSibling);
      const afterSecond =
        secondId && nextSibling
          ? toBlockSnapshot(
              schema,
              nextSibling,
              pathNext(afterFirst.path),
              afterFirst.root
            )
          : undefined;
      if (
        secondId &&
        secondId !== firstId &&
        !readBlockSnapshotById(receipt.before, secondId, beforeCache) &&
        afterSecond?.isText
      ) {
        const prefix = afterFirst.text.text;
        const suffix = afterSecond.text.text;
        if (
          beforeSnap.text.text.startsWith(prefix) &&
          beforeSnap.text.text.endsWith(suffix) &&
          prefix.length + suffix.length <= beforeSnap.text.text.length
        ) {
          splits.push({
            beforeFirstText: beforeSnap.text,
            firstId,
            secondId,
            splitEnd: beforeSnap.text.text.length - suffix.length,
            splitStart: prefix.length,
          });
        }
      }
    }

    // Merge detection: next sibling in before is gone in after and its text joined onto firstId
    const beforeNextNode = getNodeAtPathNative(
      receipt.before,
      pathNext(beforeSnap.path),
      beforeSnap.root
    );
    const secondId = idOf(beforeNextNode);
    const snapSecond =
      secondId && beforeNextNode
        ? toBlockSnapshot(
            schema,
            beforeNextNode,
            pathNext(beforeSnap.path),
            beforeSnap.root
          )
        : undefined;
    if (
      secondId &&
      secondId !== firstId &&
      snapSecond?.isText &&
      !readBlockSnapshotById(receipt.after, secondId, afterCache)
    ) {
      const leftText = beforeSnap.text.text;
      const rightText = snapSecond.text.text;
      const mergedText = afterFirst.text.text;
      if (mergedText === leftText + rightText) {
        merges.push({
          beforeFirstText: beforeSnap.text,
          beforeSecondText: snapSecond.text,
          firstId,
          mergeLeftOffset: leftText.length,
          mergeRightTrim: 0,
          secondId,
        });
      } else {
        let mergeLeftOffset = 0;
        while (
          mergeLeftOffset < leftText.length &&
          mergeLeftOffset < mergedText.length &&
          leftText[mergeLeftOffset] === mergedText[mergeLeftOffset]
        ) {
          mergeLeftOffset += 1;
        }
        const trailing = mergedText.slice(mergeLeftOffset);
        if (trailing && rightText.endsWith(trailing)) {
          merges.push({
            beforeFirstText: beforeSnap.text,
            beforeSecondText: snapSecond.text,
            firstId,
            mergeLeftOffset,
            mergeRightTrim: rightText.length - trailing.length,
            secondId,
          });
        }
      }
    }
  }

  const updates: WorkingMark[] = [];
  const supersededCopies = new Set<string>();

  for (const { record, working } of decodedMarks) {
    if (remote) {
      if (working.mark.margin || working.isDigitized) continue;
      const kept = working.blocks.filter((block) => {
        const before = readBlockSnapshotById(
          receipt.before,
          block.block,
          beforeCache
        );
        const after = readBlockSnapshotById(
          receipt.after,
          block.block,
          afterCache
        );
        return (
          !before?.isText ||
          !after?.isText ||
          block.text !== before.text.text ||
          !before.text.text.trim() ||
          Boolean(after.text.text.trim())
        );
      });
      if (kept.length !== working.blocks.length) {
        working.blocks = kept;
        working.changed = true;
        updates.push(working);
      }
      continue;
    }

    // 1. Apply splits
    for (const split of splits) {
      if (working.dropped) break;
      applySplitToWorkingMark(working, { kind: 'split', ...split });
    }

    // 2. Apply merges
    for (const merge of merges) {
      if (working.dropped) break;
      applyMergeToWorkingMark(working, { kind: 'merge', ...merge });
    }

    // 3. Handle block deletions, emptied text blocks, and pure-deletion word drops
    if (!working.dropped) {
      const keptBlocks: WorkingBlock[] = [];

      for (const blk of working.blocks) {
        const afterSnap = readBlockSnapshotById(
          receipt.after,
          blk.block,
          afterCache
        );
        const beforeSnap = readBlockSnapshotById(
          receipt.before,
          blk.block,
          beforeCache
        );

        if (!afterSnap && beforeSnap) {
          working.changed = true;
          continue;
        }
        if (!afterSnap) {
          keptBlocks.push(blk);
          continue;
        }
        if (
          !working.mark.margin &&
          afterSnap.isText &&
          afterSnap.text.text.trim().length === 0 &&
          (!beforeSnap || beforeSnap.text.text.trim().length > 0)
        ) {
          working.changed = true;
          continue;
        }
        if (
          afterSnap.isText &&
          !working.mark.margin &&
          !working.isDigitized &&
          blk.runs.length > 0
        ) {
          const diffDel =
            beforeSnap && beforeSnap.isText
              ? pureDeletedRange(beforeSnap.text.text, afterSnap.text.text)
              : null;

          if (beforeSnap && diffDel !== null) {
            const beforeMatched = matchMarkBlock(
              asCopy(blk),
              asMarkBlock(blk),
              beforeSnap.text
            );
            const afterMatched = matchMarkBlock(
              asCopy(blk),
              asMarkBlock(blk),
              afterSnap.text
            );

            if (
              beforeMatched.kind !== 'changed' &&
              beforeMatched.runs.length > 0 &&
              afterMatched.kind === 'changed' &&
              beforeMatched.runs.every((run) =>
                isSpanPurelyDeleted(run.start, run.end, [
                  { delEnd: diffDel[1], delStart: diffDel[0], insLen: 0 },
                ])
              )
            ) {
              working.changed = true;
              continue;
            }
          }
        }
        keptBlocks.push(blk);
      }

      if (keptBlocks.length !== working.blocks.length) {
        working.blocks = keptBlocks;
        if (keptBlocks.length === 0) working.dropped = true;
      }
    }

    if (working.dropped || working.changed) {
      if (!working.dropped) {
        for (const cid of copiesOf(record) ?? []) supersededCopies.add(cid);
      }
      updates.push(working);
    }
  }

  if (updates.length > 0) {
    editor.update(
      (tx) => {
        for (const working of updates) commitWorkingMark(tx, working);
        if (supersededCopies.size > 0) {
          pruneSupersededCopies(tx, trackedMarkIds, supersededCopies);
        }
      },
      { merge: true, tags: ['ink:reconciled'] }
    );
    historyOf(editor)?.boundary();
    breakNextHistoryMerge.add(editor);
  }
};

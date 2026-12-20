import {
  ElementApi,
  getInternalEditorRuntimeOwner,
  getRecordSetVersion,
  getValueRecords,
  type EditorCommit,
  type InkSchemaLike,
  readEditorSyncAccess,
  type Descendant,
  type Path,
  PathApi,
  readRecord,
  type RecordSetVersion,
  type RuntimeAnyEditor,
  schemaIsInline,
  schemaIsObject,
  schemaIsVoid,
  type Step,
  TextApi,
  type Transaction,
} from '../headlessCompat.internal';
import type { InkMark, InkMarkInput } from '../types';
import { matchMarkBlock } from './inkAnchor.internal';
import {
  canRemoveMarkAuthor,
  COPIES,
  copiesOf,
  copyIn,
  DIGITIZED,
  encodeMark,
  isInkRefusal,
  isTextBlock,
  MARKS,
  markIn,
  pruneUnreferencedCopies,
  readEffectiveDigitized,
  writeEncodedMark,
} from './inkCodec.internal';
import { INK_VOID, type InkText } from './inkDiff.internal';
import {
  applyMergeToWorkingMark,
  applySplitToWorkingMark,
  asCopy,
  asMarkBlock,
  type WorkingBlock,
  type WorkingMark,
} from './inkLifecycleGeometry.internal';
import { inkText } from './inkMatch.internal';
import { idOf } from './inkPlaces.internal';

type BlockSnapshot = Readonly<{
  id: string;
  isText: boolean;
  node: Descendant;
  path: Path;
  text: InkText;
}>;

const collectBlocksById = (
  nodes: readonly Descendant[],
  schema: InkSchemaLike,
  out = new Map<string, BlockSnapshot>(),
  prefix: Path = []
): Map<string, BlockSnapshot> => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const path = [...prefix, i];

    if (!ElementApi.isElement(node)) continue;
    if (schemaIsInline(schema, node)) continue;

    const id = idOf(node);
    const voidOrObj =
      schemaIsVoid(schema, node) || schemaIsObject(schema, node);
    const textBlock = isTextBlock(schema, node);

    if (id && (voidOrObj || textBlock)) {
      out.set(id, {
        id,
        isText: textBlock,
        node,
        path,
        text: inkText(schema, node),
      });
    }
    if (!voidOrObj) {
      collectBlocksById(node.children, schema, out, path);
    }
  }

  return out;
};

const getNodeAtPath = (
  nodes: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  let cur: Descendant | undefined;
  let children: readonly Descendant[] = nodes;

  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];

    cur = children[idx];
    if (!cur) return undefined;
    if (i < path.length - 1) {
      if (!ElementApi.isElement(cur)) return undefined;
      ({ children } = cur);
    }
  }

  return cur;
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
    blocks.push({
      block: saved.block,
      height: saved.height,
      left: block.left,
      lines: saved.lines,
      liveVoids: false,
      runs: block.runs,
      sourceCopy: saved,
      text: saved.text,
      top: block.top,
      ...(saved.voids === undefined ? {} : { voids: saved.voids }),
      width: saved.width,
    });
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
  const store = getValueRecords(tx.value());
  const marks = getRecordSetVersion(store, MARKS);
  const digitized = getRecordSetVersion(store, DIGITIZED);

  if (working.dropped || working.blocks.length === 0) {
    if (readRecord(marks, id)) tx.records.drop(MARKS, id);
    if (readRecord(digitized, id)) tx.records.drop(DIGITIZED, id);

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
      const holder = tx.nodes.byId(blockId);
      const now = holder ? inkText(tx.schema, holder.node) : undefined;

      return now?.text === text ? now.voids : undefined;
    });

    writeEncodedMark(tx, id, encoded, working.points, true);
  } catch (error) {
    if (!isInkRefusal(error)) throw error;
    if (readRecord(marks, id)) tx.records.drop(MARKS, id);
    if (readRecord(digitized, id)) tx.records.drop(DIGITIZED, id);
  }
};

const pendingSplits = new WeakSet<RuntimeAnyEditor>();

export const reconcileRemoteInk = (
  editor: RuntimeAnyEditor,
  commit: EditorCommit
) => {
  if (
    commit.tags.includes('collaboration') &&
    commit.after.records?.[MARKS] &&
    (commit.meta.origin === 'sync:remote' ||
      commit.steps.some(
        (step) => step.kind === 'spliceChildren' && step.removed.length > 0
      ))
  ) {
    pendingSplits.add(editor);
  }
  if (!pendingSplits.has(editor)) return;
  queueMicrotask(() => {
    if (
      !pendingSplits.has(editor) ||
      editor.read.view.isReadOnly() ||
      readEditorSyncAccess(editor) === 'read'
    ) {
      return;
    }
    pendingSplits.delete(editor);
    const doc = editor.read.value();
    const marks = doc.records?.[MARKS];
    const copies = doc.records?.[COPIES];
    if (!marks || !copies) return;
    const blocks = collectBlocksById(doc.children, editor.read.schema);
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
          getNodeAtPath(doc.children, PathApi.next(first.path))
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
      editor.tx(
        (tx) => {
          for (const working of updates) commitWorkingMark(tx, working);
        },
        { origin: 'ink:split', save: false }
      );
    }
  });
};

const charOffsetOfChildIndex = (
  block: Descendant,
  childIndex: number,
  schema: InkSchemaLike
): number => {
  if (!ElementApi.isElement(block)) return 0;
  let offset = 0;
  const limit = Math.min(childIndex, block.children.length);

  for (let i = 0; i < limit; i += 1) {
    const child = block.children[i];

    if (TextApi.isText(child)) {
      offset += child.text.length;
    } else if (ElementApi.isElement(child)) {
      offset += schemaIsVoid(schema, child)
        ? 1
        : inkText(schema, child).text.length;
    }
  }

  return offset;
};

type BlockStepEdit = Readonly<{
  delEnd: number;
  delStart: number;
  insLen: number;
}>;

const charOffsetOfRelativePath = (
  node: Descendant,
  relPath: readonly number[],
  schema: InkSchemaLike
): number | null => {
  let cur: Descendant = node;
  let offset = 0;

  for (const idx of relPath) {
    if (!ElementApi.isElement(cur)) return null;

    if (idx < 0 || idx >= cur.children.length) return null;
    offset += charOffsetOfChildIndex(cur, idx, schema);
    cur = cur.children[idx];
  }

  return offset;
};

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

const collectPureTextDeletionEdits = (
  steps: readonly Step[],
  beforeSnap: BlockSnapshot,
  schema: InkSchemaLike
): readonly BlockStepEdit[] | null => {
  const edits: BlockStepEdit[] = [];
  const blockPath = beforeSnap.path;

  for (const step of steps) {
    if (step.kind === 'spliceText') {
      if (
        step.path.length > blockPath.length &&
        PathApi.isAncestor(blockPath, step.path)
      ) {
        if (step.insert.length > 0) return null;
        if (step.removed.length === 0) continue;
        const rel = step.path.slice(blockPath.length);
        const leafStart = charOffsetOfRelativePath(
          beforeSnap.node,
          rel,
          schema
        );

        if (leafStart === null) return null;
        const delStart = leafStart + step.offset;

        edits.push({
          delEnd: delStart + step.removed.length,
          delStart,
          insLen: 0,
        });
      }
    } else if (
      step.kind === 'spliceChildren' &&
      (PathApi.equals(step.path, blockPath) ||
        PathApi.isAncestor(blockPath, step.path))
    ) {
      return null;
    }
  }

  return edits.length > 0 ? edits : null;
};

const hasPureDeletion = (steps: readonly Step[], blockPath: Path): boolean => {
  let removed = 0;
  let inserted = 0;

  for (const step of steps) {
    if (step.kind === 'spliceText') {
      if (
        step.path.length > blockPath.length &&
        PathApi.isAncestor(blockPath, step.path)
      ) {
        removed += step.removed.length;
        inserted += step.insert.length;
      }
    } else if (
      step.kind === 'spliceChildren' &&
      (PathApi.equals(step.path, blockPath) ||
        PathApi.isAncestor(blockPath, step.path))
    ) {
      removed += step.removed.length;
      inserted += step.insert.length;
    }
  }

  return removed > 0 && inserted === 0;
};

const isMeaningfulDocStep = (step: Step): boolean =>
  step.kind === 'spliceText' ||
  step.kind === 'spliceChildren' ||
  step.kind === 'splitNode' ||
  step.kind === 'joinNodes' ||
  step.kind === 'moveNode';

const breakNextHistoryMerge = new WeakSet<object>();

/**
 * Reconcile ink marks in the same transaction when blocks are deleted, emptied,
 * split (Enter), merged (Backspace), or have their anchored words purely deleted.
 */
export const reconcileVnextInkLifecycle = (
  editor: RuntimeAnyEditor,
  tx: Transaction
): void => {
  const owner = getInternalEditorRuntimeOwner(editor);

  if (tx.tags.has?.('historic')) {
    breakNextHistoryMerge.delete(owner);
    return;
  }
  if (tx.tags?.has?.('ink:reconciled')) {
    return;
  }

  const { steps } = tx;

  if (!steps || steps.length === 0 || !steps.some(isMeaningfulDocStep)) return;

  const remote = tx.tags.has?.('collaboration');
  if (
    remote &&
    !steps.some(
      (step) =>
        step.kind === 'spliceText' && !step.insert && step.removed.length > 0
    )
  ) {
    return;
  }

  if (breakNextHistoryMerge.has(owner)) {
    breakNextHistoryMerge.delete(owner);
    tx.history?.newBatch?.();
  }

  const afterDoc = tx.value();
  const afterStore = getValueRecords(afterDoc);
  const marks = getRecordSetVersion(afterStore, MARKS);
  const copies = getRecordSetVersion(afterStore, COPIES);
  const digitized = getRecordSetVersion(afterStore, DIGITIZED);

  if (!marks || !copies) return;

  const markIds = Object.keys(marks);

  if (markIds.length === 0) return;

  const schema = tx.schema as InkSchemaLike;
  const beforeDoc = editor.read.value();
  const beforeBlocks = collectBlocksById(beforeDoc.children, schema);
  const afterBlocks = collectBlocksById(afterDoc.children, schema);

  if (
    remote &&
    ![...beforeBlocks].some(([id, before]) => {
      const after = afterBlocks.get(id);
      return (
        before.isText &&
        before.text.text.trim() &&
        after?.isText &&
        !after.text.text.trim()
      );
    })
  ) {
    return;
  }

  // Detect splits and merges from steps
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

  for (const step of steps) {
    if (step.kind === 'splitNode') {
      const beforeNode = getNodeAtPath(beforeDoc.children, step.path);
      const firstId = idOf(beforeNode);
      const nextPath = PathApi.next(step.path);
      const afterSecond = getNodeAtPath(afterDoc.children, nextPath);
      const secondId =
        typeof step.props.id === 'string' ? step.props.id : idOf(afterSecond);
      const beforeSnap = firstId ? beforeBlocks.get(firstId) : undefined;
      const afterFirst = firstId ? afterBlocks.get(firstId) : undefined;
      const afterSecondSnap = secondId ? afterBlocks.get(secondId) : undefined;

      if (
        firstId &&
        secondId &&
        firstId !== secondId &&
        beforeSnap?.isText &&
        afterFirst?.isText &&
        afterSecondSnap?.isText
      ) {
        const leafSplit = steps.find(
          (s) =>
            s.kind === 'splitNode' &&
            s.path.length === step.path.length + 1 &&
            PathApi.isAncestor(step.path, s.path)
        );
        const splitAt =
          leafSplit?.kind === 'splitNode' && leafSplit.path.at(-1) === 0
            ? leafSplit.position
            : afterFirst.text.text.length;

        // A break across paragraphs moves the surviving suffix through the first
        // paragraph before splitting it back out under a fresh id.
        const removed = steps.find(
          (s) =>
            s.kind === 'spliceChildren' &&
            s.removed.length > 0 &&
            PathApi.equals([...s.path, s.index], nextPath)
        );
        const last =
          removed?.kind === 'spliceChildren'
            ? removed.removed.at(-1)
            : undefined;
        const sourceId = idOf(last);
        const source = sourceId ? beforeBlocks.get(sourceId) : undefined;
        const suffix = afterSecondSnap.text.text;
        if (
          last &&
          source?.isText &&
          !afterBlocks.has(source.id) &&
          suffix &&
          source.text.text.endsWith(suffix) &&
          inkText(schema, last).text === suffix
        ) {
          splits.push({
            beforeFirstText: source.text,
            firstId: source.id,
            secondId,
            splitEnd: source.text.text.length - suffix.length,
            splitStart: 0,
          });
          splits.push({
            beforeFirstText: beforeSnap.text,
            firstId,
            secondId,
            splitEnd: beforeSnap.text.text.length,
            splitStart: splitAt,
          });
          continue;
        }
        splits.push({
          beforeFirstText: beforeSnap.text,
          firstId,
          secondId,
          splitEnd: Math.max(
            splitAt,
            beforeSnap.text.text.length - afterSecondSnap.text.text.length
          ),
          splitStart: splitAt,
        });
      }
    } else if (step.kind === 'joinNodes') {
      const prevPath = PathApi.previous(step.path);
      const beforeFirst = prevPath
        ? getNodeAtPath(beforeDoc.children, prevPath)
        : undefined;
      const beforeSecond = getNodeAtPath(beforeDoc.children, step.path);
      const firstId = idOf(beforeFirst);
      const secondId = idOf(beforeSecond);
      const snapFirst = firstId ? beforeBlocks.get(firstId) : undefined;
      const snapSecond = secondId ? beforeBlocks.get(secondId) : undefined;

      if (
        firstId &&
        secondId &&
        firstId !== secondId &&
        snapFirst?.isText &&
        snapSecond?.isText &&
        afterBlocks.has(firstId) &&
        !afterBlocks.has(secondId)
      ) {
        const leftLen = snapFirst.text.text.length;

        merges.push({
          beforeFirstText: snapFirst.text,
          beforeSecondText: snapSecond.text,
          firstId,
          mergeLeftOffset: leftLen,
          mergeRightTrim: 0,
          secondId,
        });
      }
    } else if (
      step.kind === 'spliceChildren' &&
      step.removed.length > 0 &&
      step.index > 0
    ) {
      const prevPath = [...step.path, step.index - 1];
      const beforeFirst = getNodeAtPath(beforeDoc.children, prevPath);
      const firstId = idOf(beforeFirst);
      const snapFirst = firstId ? beforeBlocks.get(firstId) : undefined;
      const afterFirst = firstId ? afterBlocks.get(firstId) : undefined;

      if (firstId && snapFirst?.isText && afterFirst?.isText) {
        const removedLastPath = [
          ...step.path,
          step.index + step.removed.length - 1,
        ];
        const beforeSecond = getNodeAtPath(beforeDoc.children, removedLastPath);
        const secondId = idOf(beforeSecond);
        const snapSecond = secondId ? beforeBlocks.get(secondId) : undefined;

        if (
          secondId &&
          firstId !== secondId &&
          snapSecond?.isText &&
          !afterBlocks.has(secondId) &&
          !merges.some((m) => m.firstId === firstId && m.secondId === secondId)
        ) {
          const leftText = snapFirst.text.text;
          const rightText = snapSecond.text.text;
          const mergedText = afterFirst.text.text;
          let prefixLen = 0;

          while (
            prefixLen < leftText.length &&
            prefixLen < mergedText.length &&
            leftText[prefixLen] === mergedText[prefixLen]
          ) {
            prefixLen += 1;
          }

          const trailingMerged = mergedText.slice(prefixLen);

          if (trailingMerged.length > 0 && rightText.endsWith(trailingMerged)) {
            merges.push({
              beforeFirstText: snapFirst.text,
              beforeSecondText: snapSecond.text,
              firstId,
              mergeLeftOffset: prefixLen,
              mergeRightTrim: rightText.length - trailingMerged.length,
              secondId,
            });
          }
        }
      }
    }
  }

  // Also detect structural splits when splitNode happened at a child text path
  for (const step of steps) {
    if (step.kind === 'splitNode' && step.path.length > 1) {
      const parentPath = step.path.slice(0, -1);
      const beforeParent = getNodeAtPath(beforeDoc.children, parentPath);
      const firstId = idOf(beforeParent);
      const nextParentPath = PathApi.next(parentPath);
      const afterNextParent = getNodeAtPath(afterDoc.children, nextParentPath);
      const secondId = idOf(afterNextParent);

      if (
        firstId &&
        secondId &&
        firstId !== secondId &&
        !splits.some((s) => s.firstId === firstId)
      ) {
        const beforeSnap = beforeBlocks.get(firstId);
        const afterFirst = afterBlocks.get(firstId);
        const afterSecondSnap = afterBlocks.get(secondId);

        if (
          beforeSnap?.isText &&
          afterFirst?.isText &&
          afterSecondSnap?.isText
        ) {
          const splitAt = afterFirst.text.text.length;

          splits.push({
            beforeFirstText: beforeSnap.text,
            firstId,
            secondId,
            splitEnd: Math.max(
              splitAt,
              beforeSnap.text.text.length - afterSecondSnap.text.text.length
            ),
            splitStart: splitAt,
          });
        }
      }
    }
  }

  let didMutate = false;
  const supersededCopies = new Set<string>();

  for (const id of markIds) {
    const record = readRecord(marks, id);

    if (!record || !canRemoveMarkAuthor(editor, record.author)) continue;
    const decoded = markIn(id, record, copies);

    if (!decoded) continue;

    const points = typeof record.points === 'string' ? record.points : '';
    const isDigitized =
      readEffectiveDigitized(editor, digitized, id) !== undefined;
    const working = toWorkingMark(decoded, copies, points, isDigitized);

    if (!working) continue;
    if (remote) {
      if (working.mark.margin || working.isDigitized) continue;
      const kept = working.blocks.filter((block) => {
        const before = beforeBlocks.get(block.block);
        const after = afterBlocks.get(block.block);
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
        commitWorkingMark(tx, working);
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
        const afterSnap = afterBlocks.get(blk.block);

        if (!afterSnap && beforeBlocks.has(blk.block)) {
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
          afterSnap.text.text.trim().length === 0
        ) {
          const beforeSnap = beforeBlocks.get(blk.block);

          if (!beforeSnap || beforeSnap.text.text.trim().length > 0) {
            working.changed = true;
            continue;
          }
        }
        if (
          afterSnap.isText &&
          !working.mark.margin &&
          !working.isDigitized &&
          blk.runs.length > 0 &&
          hasPureDeletion(steps, afterSnap.path)
        ) {
          const beforeSnap = beforeBlocks.get(blk.block);
          const beforeMatched = beforeSnap
            ? matchMarkBlock(asCopy(blk), asMarkBlock(blk), beforeSnap.text)
            : null;
          const afterMatched = matchMarkBlock(
            asCopy(blk),
            asMarkBlock(blk),
            afterSnap.text
          );

          if (
            beforeSnap &&
            beforeMatched &&
            beforeMatched.kind !== 'changed' &&
            beforeMatched.runs.length > 0 &&
            afterMatched.kind === 'changed'
          ) {
            const diffDel = pureDeletedRange(
              beforeSnap.text.text,
              afterSnap.text.text
            );
            const stepEdits = collectPureTextDeletionEdits(
              steps,
              beforeSnap,
              schema
            );
            const coveredByDiff =
              diffDel !== null &&
              beforeMatched.runs.every((run) =>
                isSpanPurelyDeleted(run.start, run.end, [
                  { delEnd: diffDel[1], delStart: diffDel[0], insLen: 0 },
                ])
              );
            const coveredBySteps =
              stepEdits === null
                ? true
                : beforeMatched.runs.every((run) =>
                    isSpanPurelyDeleted(run.start, run.end, stepEdits)
                  );

            if (coveredByDiff && coveredBySteps) {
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
      // A deleted mark's copy can still be placed in the review view.
      if (!working.dropped || tx.tags.has?.('history-skip')) {
        for (const cid of copiesOf(record) ?? []) supersededCopies.add(cid);
      }
      commitWorkingMark(tx, working);
      didMutate = true;
    }
  }

  if (didMutate) {
    tx.tags?.add?.('ink:reconciled');
    // Dropping superseded copies in the same edit lets undo restore them
    // alongside the previous mark, and bounds storage when history is off.
    if (supersededCopies.size > 0) {
      pruneUnreferencedCopies(tx, supersededCopies);
    }
    if (!tx.tags?.has?.('history-skip')) {
      tx.history?.newBatch?.();
      breakNextHistoryMerge.add(owner);
    }
  }
};

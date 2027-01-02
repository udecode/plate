import {
  type Editor,
  editorOf,
  recordDelete,
  recordGet,
  recordPatch,
  recordSet,
  type Transaction,
} from '../core';
import { nanoid } from '../core/nanoid';
import { brushPatch, encodeSamples } from './lib/inkCodec.internal';
import { mapSamples } from './lib/inkGeometry.internal';
import {
  authorOf,
  deleteMark,
  DIGITIZED,
  digitizedFields,
  findBlock,
  idsIn,
  inkMark,
  markRecord,
  MARKS,
  notePlaced,
  readDigitized,
  recordIds,
  ROUNDS,
  writeMark,
} from './lib/inkStore.internal';
import type {
  InkBrush,
  InkDigitizedMeta,
  InkMarkInput,
  InkPoint,
  InkRoundRecord,
  InkSubmitRoundOptions,
} from './types';

export {
  foldInkPlaces,
  inkCopy,
  inkLiveMarks,
  inkMark,
  inkMarks,
  inkShownMarks,
} from './lib/inkStore.internal';
type Target = Editor | Transaction;
const isEditor = (target: Target): target is Editor => 'updateResult' in target;

/**
 * Runs a write in the caller's transaction, or in an update of its own. A
 * refused update answers `refused`, because nothing that `run` returned is in
 * the document then.
 */
const write = <T, R>(
  target: Target,
  refused: R,
  run: (tx: Transaction, editor: Editor) => T
): R | T => {
  if (!isEditor(target)) return run(target, editorOf(target));
  const result = target.updateResult((tx) => run(tx, target));
  return result.status === 'refused' ? refused : result.value;
};
const once = (ids: Iterable<string>) => [...new Set(ids)];

/** Whether a mark is there, nobody dealt with it, and this editor may change it. */
const isOpen = (tx: Transaction, editor: Editor, id: string) =>
  !editor.readOnly &&
  recordGet(tx, MARKS, id) !== undefined &&
  !readDigitized(editor, id, tx);

/** Returns whether the current author can remove ink mark `id` on `editor`. */
export const inkCanRemoveMark = (editor: Editor, id: string): boolean =>
  !editor.readOnly && recordGet(editor, MARKS, id) !== undefined;

/** Returns digitization metadata for ink mark `id` on `editor`, if digitized. */
export const inkDigitized = (
  editor: Editor,
  id: string
): InkDigitizedMeta | undefined => readDigitized(editor, id);

/** Looks up a submitted ink round by `id`. A pending round is `answered` when all its marks are gone or dealt with. */
export const inkRound = (
  editor: Editor,
  id: string
): InkRoundRecord | undefined => {
  const record = recordGet(editor, ROUNDS, id);
  const { author, status, submittedAt } = record ?? {};
  if (
    typeof author !== 'string' ||
    (status !== 'approved' && status !== 'pending') ||
    typeof submittedAt !== 'number' ||
    !Number.isFinite(submittedAt)
  ) {
    return undefined;
  }
  const markIds = idsIn(record?.markIds);
  const isAnswered =
    status === 'pending' &&
    markIds.length > 0 &&
    markIds.every(
      (mark) => !recordGet(editor, MARKS, mark) || readDigitized(editor, mark)
    );
  return {
    author,
    id,
    markIds,
    status: isAnswered ? 'answered' : status,
    submittedAt,
  };
};

/** Lists all ink rounds on `editor` in the order they were submitted. */
export const inkRounds = (editor: Editor): readonly InkRoundRecord[] =>
  recordIds(editor, ROUNDS)
    .flatMap((id) => inkRound(editor, id) ?? [])
    .sort((a, b) => a.submittedAt - b.submittedAt || (a.id < b.id ? -1 : 1));

/** Serializes points as an SVG path of straight lines, without a DOM. */
export const strokeToSvgPath = (points: readonly InkPoint[]): string => {
  let path = '';
  for (const { x, y } of points) {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      path += `${path ? ' L' : 'M'} ${x} ${y}`;
    }
  }
  return path;
};

/** Adds an anchored ink mark and returns its ID, or `null` when the document refused it. */
export function inkAdd(target: Transaction, input: InkMarkInput): string;
export function inkAdd(target: Target, input: InkMarkInput): string | null;
export function inkAdd(target: Target, input: InkMarkInput): string | null {
  return write(target, null, (tx, editor) => {
    const id = `m_${nanoid()}`;
    writeMark(tx, id, input, authorOf(editor));
    return id;
  });
}

/** Removes ink marks. Returns `false` when the document refused it, or the editor only reads. */
export const inkRemove = (target: Target, ids: readonly string[]): boolean =>
  write(target, false, (tx, editor) => {
    if (editor.readOnly) return false;
    for (const id of once(ids)) {
      if (recordGet(tx, MARKS, id)) deleteMark(tx, id);
    }
    return true;
  });

/** Updates brush properties of ink marks that nobody dealt with, and returns the IDs it changed. */
export const inkUpdateMarks = (
  target: Target,
  ids: readonly string[],
  patch: Readonly<{ brush: Partial<InkBrush> }>
): string[] =>
  write(target, [], (tx, editor) => {
    const brush = brushPatch(patch.brush);
    const updated = brush
      ? once(ids).filter((id) => isOpen(tx, editor, id))
      : [];
    for (const id of updated) recordPatch(tx, MARKS, id, brush ?? {});
    return updated;
  });

/** Duplicates ink marks, moved by `offset`, and returns the new IDs. */
export const inkDuplicateMarks = (
  target: Target,
  ids: readonly string[],
  { dx = 12, dy = 12 }: Readonly<{ dx?: number; dy?: number }> = {}
): string[] =>
  write(target, [], (tx, editor) =>
    once(ids).flatMap((id) => {
      const record = markRecord(tx, id);
      const mark = isOpen(tx, editor, id) && inkMark(tx, id);
      if (!record || !mark) return [];
      const created = `m_${nanoid()}`;
      recordSet(tx, MARKS, created, {
        ...record,
        at: Date.now(),
        author: authorOf(editor),
        points: encodeSamples(
          mapSamples(mark.samples, ([x, y]) => [x + dx, y + dy])
        ),
      });
      notePlaced(tx, created);
      return [created];
    })
  );

/** Gives ink marks new blocks and samples, and returns the IDs it changed. */
export const inkReanchor = (
  target: Target,
  entries: ReadonlyArray<Readonly<{ id: string; input: InkMarkInput }>>
): string[] =>
  write(target, [], (tx, editor) => {
    const inputs = new Map(entries.map(({ id, input }) => [id, input]));
    return [...inputs].flatMap(([id, input]) => {
      if (
        !isOpen(tx, editor, id) ||
        !input.blocks.every(({ block }) => findBlock(tx, block))
      ) {
        return [];
      }
      writeMark(tx, id, input, authorOf(editor));
      return [id];
    });
  });

/** Marks ink as dealt with, or as open again. Returns `false` when the document refused it. */
export const inkSetDigitized = (
  target: Target,
  ids: readonly string[],
  value: InkDigitizedMeta | boolean
): boolean =>
  write(target, false, (tx, editor) => {
    for (const id of once(ids)) {
      if (!recordGet(tx, MARKS, id)) continue;
      if (typeof value === 'object') {
        recordSet(tx, DIGITIZED, id, digitizedFields(value));
      } else if (value) {
        if (!readDigitized(editor, id, tx)) recordSet(tx, DIGITIZED, id, {});
      } else if (recordGet(tx, DIGITIZED, id)) {
        recordDelete(tx, DIGITIZED, id);
      }
    }
    return true;
  });

/** Deletes ink that was dealt with (all of it, or `ids`) with the rounds it answered, and returns the IDs. */
export const inkDropDigitized = (
  target: Target,
  ids?: readonly string[]
): string[] =>
  write(target, [], (tx, editor) => {
    const dropped = once(ids ?? recordIds(tx, DIGITIZED)).filter(
      (id) =>
        !editor.readOnly &&
        recordGet(tx, MARKS, id) !== undefined &&
        readDigitized(editor, id, tx) !== undefined
    );
    if (dropped.length === 0) return dropped;
    for (const id of dropped) deleteMark(tx, id);
    for (const id of recordIds(tx, ROUNDS)) {
      const markIds = idsIn(recordGet(tx, ROUNDS, id)?.markIds);
      if (
        markIds.length > 0 &&
        markIds.every((mark) => !recordGet(tx, MARKS, mark))
      ) {
        recordDelete(tx, ROUNDS, id);
      }
    }
    return dropped;
  });

/** Submits marks as one round to answer, or approves. Returns `null` without a mark to answer. */
export const inkSubmitRound = (
  target: Target,
  markIds: readonly string[] = [],
  { status = 'pending' }: InkSubmitRoundOptions = {}
): InkRoundRecord | null =>
  write(target, null, (tx, editor) => {
    const found = once(markIds).filter((id) => recordGet(tx, MARKS, id));
    if (status === 'pending' && found.length === 0) return null;
    const round = {
      author: authorOf(editor),
      markIds: found,
      status,
      submittedAt: Date.now(),
    };
    const id = `r_${nanoid()}`;
    recordSet(tx, ROUNDS, id, round);
    return { ...round, id };
  });

import { type DocumentValue, sameValue, type Step } from '../../../core';
import { isPlainRecord } from '../../../core/step-validate';
import { type InkSchemaLike, readRecord } from '../headlessCompat.internal';
import type { InkMarkInput } from '../types';
import { collectLowestInkBlocks } from './inkClipboard.internal';
import {
  COPIES,
  copyIn,
  DIGITIZED,
  encodeMark,
  encodeSamples,
  MARKS,
  markIn,
  normalizeDigitizedMeta,
  readSaved,
} from './inkCodec.internal';

export function validateSuggestedInk(
  schema: InkSchemaLike,
  doc: DocumentValue,
  writes: ReadonlyArray<Extract<Step, { kind: 'recordOp' }>>,
  actor: string
) {
  const copies = { ...doc.records?.[COPIES] };
  const pending = new Set<string>();
  const touched = new Set<string>();
  const marks = doc.records?.[MARKS];
  for (const { collection, id, next, prev } of writes) {
    if (!sameValue(doc.records?.[collection]?.[id], prev)) return false;
    if (collection === COPIES) {
      if (prev !== undefined || !isPlainRecord(next) || pending.has(id)) {
        return false;
      }
      pending.add(id);
      copies[id] = next;
    } else {
      if (touched.has(id)) return false;
      touched.add(id);
    }
  }

  const blocks = new Map(
    collectLowestInkBlocks(doc.children, schema).map((block) => [
      block.id,
      block,
    ])
  );
  for (const { collection, id, next, prev } of writes) {
    if (collection === COPIES) continue;
    const existing = readRecord(marks, id);
    if (collection === DIGITIZED) {
      if (
        prev !== undefined ||
        !isPlainRecord(next) ||
        next.by !== actor ||
        !sameValue(next, normalizeDigitizedMeta(next)) ||
        !existing
      ) {
        return false;
      }
    } else {
      if (prev !== undefined && existing?.author !== actor) return false;
      if (next === undefined) {
        if (!existing) return false;
        continue;
      }
    }

    const record = collection === MARKS ? next : existing;
    if (
      !isPlainRecord(record) ||
      (collection === MARKS && record.author !== actor)
    ) {
      return false;
    }
    const mark = markIn(
      id,
      record,
      collection === MARKS ? copies : doc.records?.[COPIES]
    );
    if (!mark) return false;
    const input: Array<InkMarkInput['blocks'][number]> = [];
    for (const block of mark.blocks) {
      const copy = copyIn(copies, block.copy);
      const live = copy && blocks.get(copy.block);
      if (
        !copy ||
        !live ||
        live.text !== copy.text ||
        live.voids !== copy.voids
      ) {
        return false;
      }
      input.push({ ...copy, ...block });
    }
    const encoded = readSaved(() => ({
      ...encodeMark({ ...mark, blocks: input }, mark.author, () => undefined),
      points: encodeSamples(mark.samples),
    }));
    if (
      !encoded ||
      !sameValue(record, { ...encoded.mark, points: encoded.points })
    ) {
      return false;
    }
    for (const copy of encoded.copies) {
      if (!sameValue(copy.record, copies[copy.id])) return false;
      if (collection === MARKS && prev === undefined) pending.delete(copy.id);
    }
  }
  return pending.size === 0;
}

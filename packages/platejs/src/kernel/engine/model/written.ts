import { recall } from '../../model/types';
import { type Core, birthOf, writeOf } from './core';
import { submittedAt } from './dependencies';
import {
  type Piece,
  type RootId,
  addPieces,
  isClose,
  isOpen,
  isTextPiece,
} from './doc';
import { type Attrs, patch } from './edit';
import { mergeMembers, must } from './loom-helpers';
import { type Write, foldWrites } from './op';
import type { Schema } from './schema';
import { isUntyped } from './untyped';
import { type Span, REPAIR } from './weave';

interface Run extends Pick<Core, 'base' | 'ops' | 'suggested'> {
  readonly schema: Schema;
}
/** What the writes and the repair of a span make of one of its pieces. `refitted` names what they have to set. */
export function attrsOf(
  { ops, suggested, schema }: Run,
  span: Span,
  piece: Piece,
  refitted: Attrs | null = null
): Attrs | null {
  if (!span.writes.length && !span.refit && !refitted) return null;
  if (isClose(piece)) return null;
  const props = isOpen(piece) ? piece.open : piece;
  const lists = new Map<string, Array<{ write: Write; order: number }>>();
  for (const key of Object.keys(refitted ?? {})) lists.set(key, []);
  for (const name of span.writes) {
    const { record, act } = must(writeOf(ops, name));
    if (isTextPiece(piece) === (act.node === true)) continue;
    const order = submittedAt(suggested, record);
    for (const [key, write] of Object.entries(act.writes)) {
      const list = recall(lists, key, () => []);
      if (record.on) list.push({ write, order });
    }
  }
  const attrs = [...lists].map(([key, writes]) => {
    if (writes.every(({ write }) => 'members' in write)) {
      writes.sort((a, b) => a.order - b.order);
    }
    const list = writes.map(({ write }) => write);
    const initial = props[key];
    if (key === 'authored' && isTextPiece(piece) && isUntyped(schema)) {
      writes.sort((a, b) => a.order - b.order);
      return [key, mergeMembers(initial, writes)];
    }
    return [key, foldWrites(initial, list)];
  });
  return { ...Object.fromEntries(attrs), ...span.refit };
}
/** What a span is with its writes and its repair. */
export function writtenOf(
  run: Run,
  root: RootId,
  span: Span
): readonly Piece[] {
  const { writer, at, size } = span;
  if (writer === REPAIR) return must(span.hidden);
  const out: Piece[] = [];
  for (const piece of birthOf(run, root, [writer, at, size])) {
    const attrs = attrsOf(run, span, piece);
    // Two texts can have the same marks now.
    addPieces(
      out,
      attrs ? patch([piece], attrs, !isTextPiece(piece) || undefined) : [piece]
    );
  }
  return out;
}

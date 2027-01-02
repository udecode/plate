import type { Op } from '../engine/model/op';
import { type Sum, SUM_BYTES, sumBytes, sumFrom } from '../engine/model/sum';
import { BadBytesError, type In, type Out, bytesOf } from './bytes';
import { type Names, readOp, writeOp } from './codec';

// From a client
export const HELLO = 1;
export const EDIT = 2;
export const SEEN = 3;
export const RESUME = 4;
// Both ways
export const PRESENCE = 5;
// From the room. A store holds the first four too.
export const NAME = 8;
export const OP = 9;
export const SETTLE = 10;
export const ACK = 11;
export const BASE = 13;
export const REFUSED = 14;
export const LIVE = 15;
export const CLOSED = 16;
// Only in the store of a client, next to its edits
export const QUEUE = 12;
export const KEPT = 17;

/** An event of the log. Its number and the checksum of the document after it come first. */
export interface Event {
  readonly order: number;
  readonly sum: Sum;
  /** Null for a checkpoint. */
  readonly op: Op | null;
  /** Where a checkpoint has moved the horizon to. */
  readonly horizon: number;
}
export const opFrame = (
  order: number,
  sum: Sum,
  writer: string,
  op: Op,
  names: Names
) =>
  bytesOf((out) => {
    writeAt(out.u(OP), order, sum);
    names.write(out, writer);
    writeOp(out, op, names, order);
  });
/** The place of a copy in the log, and what its document is there. */
export const writeAt = (out: Out, order: number, sum: Sum) =>
  out.u(order).raw(sumBytes(sum));
export const settleFrame = (order: number, sum: Sum, horizon: number) =>
  bytesOf((out) => writeAt(out.u(SETTLE), order, sum).u(horizon));
export const ackFrame = (order: number, sum: Sum) =>
  bytesOf((out) => writeAt(out.u(ACK), order, sum));
export const readSum = (input: In): Sum => sumFrom(input.raw(SUM_BYTES));
/** Reads an event after its kind. */
export function readEvent(kind: number, input: In, names: Names): Event {
  const order = input.u();
  const sum = readSum(input);
  if (kind === SETTLE) return { order, sum, op: null, horizon: input.u() };
  return {
    order,
    sum,
    op: readOp(input, names.read(input), names, order),
    horizon: 0,
  };
}
/** A name and the number that stands for it from now on. */
export const nameFrame = (name: string, names: Names) =>
  bytesOf((out) => out.u(NAME).u(names.list.indexOf(name)).s(name));
export function readName(input: In, names: Names): boolean {
  const [index, name] = [input.u(), input.s()];
  // The same name can come twice, but never with another number.
  const isNew = names.add(name);
  if (names.list[index] !== name) throw new BadBytesError('Names out of order');
  return isNew;
}
export const writeEdit = (out: Out, op: Op, names: Names) =>
  writeOp(out.u(EDIT), op, names, 0);

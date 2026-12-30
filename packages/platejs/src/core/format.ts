import {
  canMark,
  covered,
  ends,
  isCollapsed,
  marksAt,
  point,
  runsIn,
  textblocksIn,
} from './read';
import { type Reader, stateOf } from './reader';
import type { Block, Json, NodeKey, Props, Span, Transaction } from './types';
import { fitContent, markRange, onEach, rangeIn, writeProps } from './verbs';

/** Sets a mark on the selection or a range, and null removes it. At a caret it goes to the text typed next. */
export function setMark(
  tx: Transaction,
  name: string,
  value: Json,
  target?: Span
): void {
  const range = rangeIn(tx, target);
  if (isCollapsed(range)) {
    if (!canMark(tx.state, name, range.anchor)) return;
    tx.marks({ ...tx.state.storedMarks, [name]: value });
  } else onEach(tx, target, (each) => markRange(tx, name, value, each));
}
/** Whether all selected text that can have a mark has it, or the text typed next would get it. */
export function hasMark(reader: Reader, name: string): boolean {
  const state = stateOf(reader);
  let isAny = false;
  for (const range of covered(state)) {
    const { from, to, root } = ends(range);
    if (from === to) return marksAt(state, range.anchor)[name] !== undefined;
    for (const { from: at, marks } of runsIn(state.doc, range)) {
      if (marks[name] !== undefined) isAny = true;
      else if (canMark(state, name, point(at, root))) return false;
    }
  }
  return isAny;
}
/** Toggles a text mark on the current selection or stored marks. */
export const toggleMark = (
  tx: Transaction,
  name: string,
  value: Json = true
): void => setMark(tx, name, hasMark(tx, name) ? null : value);

/** Sets properties of an element. Null removes one. */
export function setProps(tx: Transaction, key: NodeKey, props: Props): void {
  const { at, value } = tx.state.doc.node(key) ?? tx.refuse('missing-node');
  writeProps(tx, value, at, props);
}
/** Sets properties of several blocks. They stay where they are, so all can be found first. */
export function setEach(
  tx: Transaction,
  blocks: readonly Block[],
  props: Props
): void {
  for (const { node, at, root } of blocks) {
    writeProps(tx, node, point(at, root), props);
  }
}
/**
 * Turns every selected block of text into a type. A null property is removed, and so is what the type cannot hold. An
 * edit that leaves out a property which the type needs is refused.
 */
export const setBlock = (
  tx: Transaction,
  props: Readonly<{ type: string }> & Props,
  target?: Span
): void =>
  onEach(tx, target, (range) => {
    for (const block of textblocksIn(tx.state, range).reverse()) {
      fitContent(tx, block, props.type);
      writeProps(tx, block.node, point(block.at, block.root), props);
    }
  });

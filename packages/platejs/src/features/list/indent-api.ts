import type { Editor, Transaction } from '../../core';
import { runBlockUpdate } from '../basic/block-utils';
import {
  clearIndent,
  type IndentChangeOptions,
  type ParagraphIndentInput,
  setIndent,
  setParagraphIndent,
  setTabStops,
  shiftIndent,
} from './indent-commands';

export type { IndentChangeOptions, ParagraphIndentInput };

/** Clears block indentation and first-line indent properties on `target`. */
export function indentClear(
  target: Editor | Transaction,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx) => clearIndent(tx, opts));
}

/** Decreases block indentation level by one step on `target`. */
export function indentDecrease(
  target: Editor | Transaction,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx) => shiftIndent(tx, -1, opts));
}

/** Increases block indentation level by one step on `target`. */
export function indentIncrease(
  target: Editor | Transaction,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx) => shiftIndent(tx, 1, opts));
}

/** Sets an explicit block indentation level on `target`. */
export function indentSet(
  target: Editor | Transaction,
  level: number,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx) => setIndent(tx, level, opts));
}

/** Sets paragraph start, end, and first-line indentation measurements on `target`. */
export function indentSetParagraphIndent(
  target: Editor | Transaction,
  patch: ParagraphIndentInput,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx) => setParagraphIndent(tx, patch, opts));
}

/** Sets normalized paragraph tab stops on `target`. */
export function indentSetTabStops(
  target: Editor | Transaction,
  stops: unknown,
  opts?: IndentChangeOptions
): boolean {
  return runBlockUpdate(target, (tx) => setTabStops(tx, stops, opts));
}

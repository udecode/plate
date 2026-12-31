import type { InputIntent } from '../kernel/view/types';
import {
  type Command,
  commandFacet,
  defineCommand,
  type OverrideHandler,
} from './command';
import { type FacetNode, type Precedence, provide } from './facet';
import { inputFacet } from './facets';
import type { Slice, Transaction } from './types';
import {
  deleteUnit,
  insertSlice,
  insertText,
  resetRoot,
  split,
  type Unit,
} from './verbs';

// What a user does in a view goes through these, so a plugin can change it with `override`.

/** Built-in command inserting plain text at the current selection. */
export const InsertText =
  /*#__PURE__*/
  defineCommand<string>('insertText', (tx, text) => {
    insertText(tx, text);
    return true;
  });
/** Enter, or Shift and Enter for a soft break. */
export const InsertBreak =
  /*#__PURE__*/
  defineCommand<{ soft: boolean }>('insertBreak', (tx, { soft }) => {
    if (soft) insertText(tx, '\n');
    else split(tx);
    return true;
  });
/** Deletes the selection, or a unit next to the caret. */
export const Delete =
  /*#__PURE__*/
  defineCommand<{
    backward: boolean;
    unit?: Unit;
  }>('delete', (tx, { backward, unit }) => {
    if (!resetRoot(tx)) deleteUnit(tx, backward ? -1 : 1, unit);
    return true;
  });
/** Puts in what was pasted or dropped. */
export const InsertSlice =
  /*#__PURE__*/
  defineCommand<Slice>('insertSlice', (tx, slice) => {
    insertSlice(tx, slice);
    return true;
  });

function runInput(intent: InputIntent, tx: Transaction): boolean {
  if (intent.kind === 'insert') InsertText(tx, intent.text);
  else if (intent.kind === 'break') InsertBreak(tx, intent);
  else if (intent.kind === 'delete') Delete(tx, intent);
  else InsertSlice(tx, intent.slice);
  return true;
}
/** Makes views run the commands above. A view edits paragraphs by itself, but it knows nothing about other elements. */
export const inputCommands: FacetNode =
  /*#__PURE__*/
  provide(inputFacet, runInput);
/** Changes what a command does. */
export const override = <In, Out>(
  command: Command<In, Out>,
  handler: OverrideHandler<In, Out>,
  options?: Readonly<{ precedence?: Precedence }>
): readonly FacetNode[] => [
  provide(
    commandFacet,
    Object.freeze({
      command,
      handler: handler as OverrideHandler<never, unknown>,
    }),
    options
  ),
  inputCommands,
];

import type { Command } from './command';
import {
  type CommandLocation,
  Delete,
  DeleteSlice,
  InitializeSelection,
  InsertBreak,
  InsertData,
  InsertNodes,
  InsertText,
  MoveSelection,
  RemoveNodes,
  ReplaceSlice,
  type ReplaceSliceInput,
  SetNodes,
  ToggleMark,
} from './commands';
import { getEditorPluginRuntime, resolveCommandName } from './editor-plugins';
import type { Editor } from './editor-types';
import { isString } from './plugin-utils';
import { isPlainRecord } from './step-validate';
import type { Transaction } from './tx-types';
import { marksAdd, marksRemove } from './verbs/marks';

const SIMPLE_CMDS: Readonly<Record<string, Command<any>>> = {
  delete: Delete,
  deleteSlice: DeleteSlice,
  initializeSelection: InitializeSelection,
  insertBreak: InsertBreak,
  insertData: InsertData,
  insertNodes: InsertNodes,
  moveSelection: MoveSelection,
  removeNodes: RemoveNodes,
  setNodes: SetNodes,
};

export function dispatchTransactionCommand(
  editor: Editor,
  tx: Transaction,
  cmd: unknown,
  rawInput?: unknown
): boolean {
  const name = resolveCommandName(cmd);
  if (!name) return false;
  const input = (
    typeof rawInput === 'string' ? { text: rawInput } : (rawInput ?? {})
  ) as Readonly<Record<string, unknown>>;
  const simple = SIMPLE_CMDS[name];
  if (simple) {
    return tx.run(
      simple,
      name === 'insertData'
        ? rawInput
        : name === 'initializeSelection'
          ? (rawInput ?? null)
          : input
    );
  }
  if (name === 'addMark' || name === 'toggleMark' || name === 'removeMark') {
    const { key } = input;
    if (!isString(key) || !key) return false;
    if (name === 'toggleMark') {
      return tx.run(
        ToggleMark,
        input.value !== undefined ? { key, value: input.value } : { key }
      );
    }
    if (name === 'removeMark') marksRemove(tx, key);
    else marksAdd(tx, key, input.value ?? true);
    return true;
  }
  if (name === 'insertText') {
    return tx.run(InsertText, {
      ...(isPlainRecord(input.options) ? input.options : undefined),
      ...(input.at !== undefined
        ? { at: input.at as CommandLocation }
        : undefined),
      ...(isString(input.root) ? { root: input.root } : undefined),
      text: isString(input.text) ? input.text : '',
    });
  }
  if (name === 'replaceSlice') {
    return isPlainRecord(input) && input.slice !== undefined
      ? tx.run(ReplaceSlice, input as unknown as ReplaceSliceInput)
      : false;
  }
  return Boolean(
    getEditorPluginRuntime(editor)?.runWithCommandMiddleware(
      name,
      input,
      () => false,
      editor
    )
  );
}

import type { Command } from './command';
import { runNormalizedCommandMiddleware } from './command-middleware';
import {
  Delete,
  DeleteSlice,
  InitializeSelection,
  type InitializeSelectionInput,
  InsertBreak,
  InsertText,
  type InsertTextInput,
  MoveSelection,
  ReplaceSlice,
  type ReplaceSliceInput,
  ToggleMark,
} from './commands';
import { getEditorPluginRuntime, resolveCommandName } from './editor-plugins';
import type { Editor } from './editor-types';
import { isPlainRecord } from './step-validate';
import type { Transaction } from './tx-types';

const TX_COMMAND_HANDLER = Symbol.for('platejs.txCommand');
const SIMPLE_CMDS: Readonly<Record<string, Command<any>>> = {
  delete: Delete,
  deleteSlice: DeleteSlice,
  insertBreak: InsertBreak,
  moveSelection: MoveSelection,
};

export function dispatchTransactionCommand(
  editor: Editor,
  tx: Transaction,
  cmd: unknown,
  rawInput?: unknown
): boolean {
  const cmdName = resolveCommandName(cmd);
  if (!cmdName) return false;

  for (const entry of editor.kit?.pluginsOrdered ?? []) {
    const handler = (
      editor.plugin(entry.handle)?.api as
        | Record<PropertyKey, unknown>
        | undefined
    )?.[TX_COMMAND_HANDLER];
    if (typeof handler === 'function') {
      const handled = handler(tx, cmdName, rawInput);
      if (handled !== undefined) return handled;
    }
  }

  const runtime = getEditorPluginRuntime(editor);
  const input = (
    typeof rawInput === 'string' ? { text: rawInput } : (rawInput ?? {})
  ) as Readonly<Record<string, unknown>>;
  const runMw = (
    fn: (resolved: unknown) => boolean,
    norm = false,
    arg: unknown = input
  ): boolean =>
    runtime
      ? norm
        ? runNormalizedCommandMiddleware(
            runtime.runWithCommandMiddleware,
            cmdName,
            arg,
            fn,
            editor
          )
        : Boolean(runtime.runWithCommandMiddleware(cmdName, arg, fn, editor))
      : fn(arg);

  switch (cmdName) {
    case 'addMark':
    case 'toggleMark':
    case 'removeMark': {
      const { key } = input;
      if (typeof key !== 'string' || !key) return false;
      if (cmdName === 'toggleMark') {
        return tx.run(
          ToggleMark,
          input.value !== undefined ? { key, value: input.value } : { key }
        );
      }
      if (cmdName === 'removeMark') tx.marks.remove(key);
      else tx.marks.add(key, input.value ?? true);
      return true;
    }
    case 'insertBreak':
    case 'deleteSlice':
    case 'delete':
    case 'moveSelection': {
      return runMw(
        (resolved) =>
          tx.run(
            SIMPLE_CMDS[cmdName],
            isPlainRecord(resolved) ? resolved : input
          ),
        true
      );
    }
    case 'insertData': {
      tx.tags.add('paste');
      return Boolean(editor.update.command(cmdName, rawInput));
    }
    case 'insertText': {
      return runMw((resolved) => {
        const r = isPlainRecord(resolved) ? resolved : input;
        const text =
          typeof resolved === 'string'
            ? resolved
            : typeof r.text === 'string'
              ? r.text
              : '';
        const opts = isPlainRecord(r.options) ? r.options : undefined;
        return tx.run(InsertText, {
          ...opts,
          ...(r.at !== undefined ? { at: r.at } : {}),
          ...(typeof r.root === 'string' ? { root: r.root } : {}),
          text,
        } as InsertTextInput);
      }, true);
    }
    case 'initializeSelection': {
      return runMw(
        (v) =>
          tx.run(InitializeSelection, (v ?? null) as InitializeSelectionInput),
        false,
        rawInput ?? null
      );
    }
    case 'replaceSlice': {
      return runMw((v) =>
        isPlainRecord(v) && v.slice !== undefined
          ? tx.run(ReplaceSlice, v as unknown as ReplaceSliceInput)
          : false
      );
    }
    default: {
      return runMw(() => false);
    }
  }
}

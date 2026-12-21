import { runNormalizedCommandMiddleware } from './command-middleware';
import { getEditorPluginRuntime } from './editor-plugins';
import type { Editor } from './editor-types';
import { isPlainRecord } from './step-validate';
import type { Transaction } from './tx-types';

const TX_COMMAND_HANDLER = Symbol.for('platejs.txCommand');

export function dispatchTransactionCommand(
  editor: Editor,
  tx: Transaction,
  cmd: unknown,
  rawInput?: unknown
): boolean {
  const cmdName =
    typeof cmd === 'string'
      ? cmd
      : isPlainRecord(cmd)
        ? (cmd.key ?? cmd.name)
        : undefined;
  if (typeof cmdName !== 'string' || !cmdName) return false;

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
  const input = (rawInput ?? {}) as Readonly<Record<string, unknown>>;
  const runMw = (fn: (resolved: unknown) => boolean, norm = false): boolean =>
    runtime
      ? norm
        ? runNormalizedCommandMiddleware(
            runtime.runWithCommandMiddleware,
            cmdName,
            input,
            fn,
            editor
          )
        : Boolean(runtime.runWithCommandMiddleware(cmdName, input, fn, editor))
      : fn(input);

  switch (cmdName) {
    case 'addMark':
    case 'toggleMark':
    case 'removeMark': {
      const { key } = input;
      if (typeof key !== 'string' || !key) return false;
      if (cmdName === 'removeMark') tx.marks.remove(key);
      else {
        tx.marks[cmdName === 'toggleMark' ? 'toggle' : 'add'](
          key,
          input.value ?? true
        );
      }
      return true;
    }
    case 'insertBreak':
    case 'deleteSlice':
    case 'delete': {
      return runMw((resolved) => {
        const o = isPlainRecord(resolved) ? resolved : input;
        if (cmdName === 'insertBreak') tx.break.insert(o);
        else if (cmdName === 'deleteSlice') tx.slice.delete(o);
        else {
          tx.text[
            o.direction === 'forward' || o.reverse === false
              ? 'deleteForward'
              : 'deleteBackward'
          ](o);
        }
        return true;
      }, true);
    }
    case 'insertData': {
      tx.tags.add('paste');
      return Boolean(editor.update.command(cmdName, rawInput));
    }
    case 'insertText': {
      const text = typeof input.text === 'string' ? input.text : '';
      const opts = isPlainRecord(input.options) ? input.options : undefined;
      if (editor.kit.inputRules.length) editor.update.text.insert(text, opts);
      else tx.text.insert(text, opts);
      return true;
    }
    case 'replaceSlice': {
      return runMw((v) => {
        if (
          !v ||
          typeof v !== 'object' ||
          !('slice' in v) ||
          v.slice === undefined
        ) {
          return false;
        }
        tx.slice.replace(v.slice, v);
        return true;
      });
    }
    default: {
      return runtime
        ? Boolean(
            runtime.runWithCommandMiddleware(
              cmdName,
              input,
              () => false,
              editor
            )
          )
        : false;
    }
  }
}

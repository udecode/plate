import {
  type Editor,
  type Transaction,
  runNormalizedCommandMiddleware,
} from '../core';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { isPlainRecord } from '../core/step-validate';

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
  if (typeof cmdName !== 'string') return false;
  if (!cmdName) return false;

  const pluginsOrdered = editor.kit?.pluginsOrdered ?? [];
  for (const entry of pluginsOrdered) {
    const inst = editor.plugin(entry.handle);
    const apiBag = inst?.api as unknown as
      | Readonly<{
          readonly [TX_COMMAND_HANDLER]?: (
            tx: Transaction,
            name: string,
            input?: unknown
          ) => boolean | undefined;
        }>
      | undefined;
    const handler = apiBag?.[TX_COMMAND_HANDLER];
    if (typeof handler === 'function') {
      const handled = handler(tx, cmdName, rawInput);
      if (handled !== undefined) return handled;
    }
  }

  const input = (rawInput ?? {}) as Readonly<Record<string, unknown>>;
  switch (cmdName) {
    case 'addMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.add(key, input.value ?? true);
      return true;
    }
    case 'insertBreak':
    case 'deleteSlice':
    case 'delete': {
      const execute = (resolved: unknown) => {
        const options = isPlainRecord(resolved) ? resolved : input;
        if (cmdName === 'insertBreak') tx.break.insert(options);
        else if (cmdName === 'deleteSlice') tx.slice.delete(options);
        else if (options.direction === 'forward' || options.reverse === false) {
          tx.text.deleteForward(options);
        } else tx.text.deleteBackward(options);
        return true;
      };
      const runtime = getEditorPluginRuntime(editor);
      return runtime
        ? runNormalizedCommandMiddleware(
            runtime.runWithCommandMiddleware,
            cmdName,
            input,
            execute,
            editor
          )
        : execute(input);
    }
    case 'insertData': {
      tx.tags.add('paste');
      return Boolean(editor.update.command(cmdName, rawInput));
    }
    case 'insertText': {
      const text = typeof input.text === 'string' ? input.text : '';
      const opts =
        input.options && typeof input.options === 'object'
          ? (input.options as Record<string, unknown>)
          : undefined;
      if (editor.kit.inputRules.length) editor.update.text.insert(text, opts);
      else tx.text.insert(text, opts);
      return true;
    }
    case 'removeMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.remove(key);
      return true;
    }
    case 'replaceSlice': {
      const replace = (value: unknown) => {
        if (
          !value ||
          typeof value !== 'object' ||
          !('slice' in value) ||
          value.slice === undefined
        ) {
          return false;
        }
        tx.slice.replace(value.slice, value);
        return true;
      };
      const runtime = getEditorPluginRuntime(editor);
      return runtime
        ? runtime.runWithCommandMiddleware(cmdName, input, replace, editor)
        : replace(input);
    }
    case 'toggleMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.toggle(key, input.value ?? true);
      return true;
    }
    default: {
      const runtime = getEditorPluginRuntime(editor);
      return (
        runtime?.runWithCommandMiddleware(
          cmdName,
          input,
          () => false,
          editor
        ) ?? false
      );
    }
  }
}

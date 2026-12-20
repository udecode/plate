import type { Editor, EditorRead } from './editor-types';
import { asObject, asString, isObj, isString } from './plugin-utils';
import type { Transaction } from './tx';

export const commandCancelled = new Error('command-cancelled');

type CommandBuilder = (context: {
  editor: Editor;
  input: unknown;
  state: unknown;
}) => unknown;

export function commandBuilder(command: unknown) {
  const build = asObject(asObject(command)?.spec)?.build;
  return typeof build === 'function' ? (build as CommandBuilder) : undefined;
}

export function runCommandBuild(
  build: CommandBuilder,
  editor: Editor,
  read: EditorRead,
  tx: Transaction,
  input: unknown
) {
  const state = Object.setPrototypeOf(
    <T>(fn: (value: EditorRead) => T) => read(fn),
    read
  );
  Object.defineProperty(state, 'transaction', {
    value(fn: (draft: Transaction) => void) {
      fn(tx);
      return { __txSpec: true };
    },
  });
  const result = build({ editor, input, state });
  return result !== false && result != null;
}

/** Normalizes command input shapes before invoking editor command middleware. */
export function runNormalizedCommandMiddleware<T>(
  runner: (
    cmdName: string,
    initialInput: unknown,
    baseFn: (resolvedInput: unknown) => T,
    invokingEditor?: Editor
  ) => T,
  cmdName: string,
  initialInput: unknown,
  baseFn: (resolvedInput: unknown) => T,
  invokingEditor?: Editor
): T {
  if (cmdName === 'insertText' && isString(initialInput)) {
    return runner(
      cmdName,
      { text: initialInput },
      (resolved) =>
        baseFn(
          asString(resolved) ??
            asString(asObject(resolved)?.text) ??
            initialInput
        ),
      invokingEditor
    );
  }
  if (
    cmdName === 'delete' &&
    (initialInput === undefined ||
      (isObj(initialInput) &&
        !Array.isArray(initialInput) &&
        (!('direction' in initialInput) || !('unit' in initialInput))))
  ) {
    const rec = initialInput ?? {};
    const normalized = {
      direction: rec.reverse === false ? 'forward' : 'backward',
      unit: 'character',
      ...rec,
    };
    return runner(
      cmdName,
      normalized,
      (resolved) => baseFn(resolved === normalized ? initialInput : resolved),
      invokingEditor
    );
  }
  return runner(cmdName, initialInput, baseFn, invokingEditor);
}

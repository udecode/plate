import type { Editor } from './editor-types';
import { asObject, asString, isObj, isString } from './plugin-utils';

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

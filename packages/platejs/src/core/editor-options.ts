import type { CreateEditorOptions } from './editor-types';
import { failErr, failType, isPlainObj, isString } from './plugin-utils';

/** Closed set of public keys accepted by `createEditor` and `useCreateEditor`. */
const EDITOR_OPTION_KEYS = {
  id: true,
  initialSelection: true,
  initialValue: true,
  lifecycleErrorSink: true,
  maxLength: true,
  plugins: true,
  readOnly: true,
  schema: true,
  unknownRecords: true,
  userId: true,
} as const satisfies Record<keyof CreateEditorOptions, true>;

export type EditorOptionKey = keyof typeof EDITOR_OPTION_KEYS;

/** Validates closed public option keys across own and inherited prototypes and reads each selected key once. */
export function readEditorOptions(
  options?: CreateEditorOptions,
  pick?: readonly EditorOptionKey[],
  omit?: readonly EditorOptionKey[]
): CreateEditorOptions {
  const out = Object.create(null) as Record<string, unknown>;
  if (options === undefined) return out;
  if (!isPlainObj(options)) failType('Editor options must be an object.');
  const own = Object.create(null) as Record<string, object>;
  for (
    let c: object | null = options;
    c &&
    c !== Object.prototype &&
    (c === options ||
      Object.getPrototypeOf(c) !== null ||
      !Object.hasOwn(c, 'hasOwnProperty'));
    c = Object.getPrototypeOf(c)
  ) {
    for (const k of Object.getOwnPropertyNames(c)) {
      if (Object.hasOwn(EDITOR_OPTION_KEYS, k)) own[k] ??= c;
      else if (!omit) {
        const d: PropertyDescriptor | undefined =
          c !== options && k === 'constructor'
            ? Object.getOwnPropertyDescriptor(c, k)
            : undefined;
        if (
          d &&
          !d.enumerable &&
          typeof d.value === 'function' &&
          d.value.prototype === c
        ) {
          continue;
        }
        failType(
          `Unknown editor option "${k}".${k === 'value' ? ' Use "initialValue" to set the document.' : k === 'selection' ? ' Use "initialSelection" to set the caret.' : ''}`
        );
      }
    }
  }
  for (const k of pick ??
    (Object.getOwnPropertyNames(own) as EditorOptionKey[])) {
    if (!own[k] || omit?.includes(k)) continue;
    const v = Reflect.get(own[k], k, options);
    if (k === 'userId' && v !== undefined) {
      if (!isString(v)) failType('userId must be a string.');
      if (v.includes('\u0000')) {
        failErr('createEditor({ userId }) cannot contain a NUL character.');
      }
    }
    out[k] = v;
  }
  return out;
}

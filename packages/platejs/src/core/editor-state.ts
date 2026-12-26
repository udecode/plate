import type { DocumentValue, Editor } from './index';
import type { EditorStateField } from './public-types';

export { defineCommand } from './command';
export { defineEffect, type EditorEffectType } from './effect';

/** Computes a deterministic FNV-1a hex digest of a document value. */
export function canonicalDocumentDigest(doc: DocumentValue): string {
  const str = JSON.stringify(doc);
  let hash = 2_166_136_261;
  for (let i = 0; i < str.length; i += 1) {
    hash = Math.imul(hash ^ str.charCodeAt(i), 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Freezes and returns a typed editor state field descriptor. */
export const defineStateField = <T>(
  spec: EditorStateField<T>
): EditorStateField<T> => Object.freeze(spec);

/** Creates a derived document index definition computed from editor nodes and roots. */
export const defineIndex = <T, TArg = any>(
  name: string,
  spec: {
    readonly compute?: (ctx: Editor, key: TArg) => T;
    readonly equals?: (a: T, b: T) => boolean;
    readonly keyed?: boolean | ((ctx: any, key: any) => any);
    readonly [key: string]: unknown;
  }
) => Object.freeze({ ...spec, name });

/** Defines a named record collection schema for editor state storage. */
export const defineRecordSet = (
  key: string,
  spec: Record<string, unknown> = {}
) => Object.freeze({ key, name: key, spec });

import type { DocumentValue, Editor } from './index';
import { persistedFieldKey, readPersistedStateField } from './persistence';
import { isFunction, isNumber } from './plugin-utils';
import { PERSISTED_FIELD_RUNNER } from './ports';
import type { EditorStateField } from './public-types';

export { defineCommand } from './command';
export { defineEffect, type EditorEffectType } from './effect';

type ExtraRec = { readonly [key: string]: unknown };

/** Computes a deterministic FNV-1a hex digest of a document value. */
export function canonicalDocumentDigest(doc: DocumentValue): string {
  const str = JSON.stringify(doc);
  let hash = 2_166_136_261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Freezes and returns a typed editor state field descriptor. */
export const defineStateField = <T>(
  spec: EditorStateField<T>
): EditorStateField<T> => {
  const key = persistedFieldKey(spec);
  if (!key) return Object.freeze(spec);
  const out = { ...spec };
  Object.defineProperty(out, PERSISTED_FIELD_RUNNER, {
    value: {
      read: (
        doc: Pick<DocumentValue, 'meta' | 'records'>,
        src: 'read' | 'transaction'
      ) => readPersistedStateField(doc, key, spec as any, src),
      write: (
        tx: {
          setMeta: (p: any) => void;
          setRecord: (c: string, id: string, v: any) => void;
        },
        value: T
      ) => {
        const p = (spec as any).persist;
        const encoded = isFunction(p?.encode) ? p.encode(value) : value;
        if ((spec as any).collab === 'shared') {
          tx.setRecord('shared-state', key, { value: encoded });
        } else {
          tx.setMeta({
            [key]: isNumber(p?.version)
              ? { value: encoded, version: p.version }
              : { value: encoded },
          });
        }
      },
    },
  });
  return Object.freeze(out);
};

/** Creates a derived document index definition computed from editor nodes and roots. */
export const defineIndex = <T, TArg = any>(
  name: string,
  spec: ExtraRec & {
    readonly compute?: (ctx: Editor, key: TArg) => T;
    readonly equals?: (a: T, b: T) => boolean;
    readonly keyed?: boolean | ((ctx: any, key: any) => any);
  }
) => Object.freeze({ ...spec, name });

/** Defines a named record collection schema for editor state storage. */
export const defineRecordSet = (
  key: string,
  spec: Record<string, unknown> = {}
) => Object.freeze({ key, name: key, spec });

import type { DocumentValue, ElementNode, Editor } from '../core';
import type { EditorStateField } from './editor-types';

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
export function defineStateField<T>(
  spec: EditorStateField<T>
): EditorStateField<T> {
  return Object.freeze(spec);
}

/** Creates a derived document index definition computed from editor nodes and roots. */
export function defineIndex<T, TArg = any>(
  name: string,
  spec: {
    readonly compute?: (
      ctx: {
        readonly index: (idx: any, arg?: any) => any;
        readonly nodes: import('../core').ReadNodesHelper;
        readonly roots: () => ReadonlyArray<{
          readonly owners: readonly any[];
          readonly root: string;
        }>;
        readonly value: () => {
          readonly children: readonly ElementNode[];
          readonly meta?: DocumentValue['meta'];
          readonly records?: DocumentValue['records'];
          readonly roots?: DocumentValue['roots'];
          readonly [key: string]: unknown;
        };
      },
      key: TArg
    ) => T;
    readonly equals?: (a: T, b: T) => boolean;
    readonly keyed?: boolean | ((ctx: any, key: any) => any);
    readonly [key: string]: unknown;
  }
) {
  return Object.freeze({ ...spec, name });
}

/** Typed token identifying a custom transaction effect and its history behavior. */
export interface EditorEffectType<TPayload = any, _TResult = any> {
  readonly __payload?: TPayload;
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
  readonly name: string;
  readonly [key: string]: unknown;
}

/** Creates a named or configured EditorEffectType token. */
export function defineEffect<TPayload = any>(
  name: string
): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(spec: {
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
  readonly [key: string]: unknown;
}): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(
  nameOrSpec:
    | string
    | {
        readonly history?: any;
        readonly invert?: (step: TPayload) => TPayload;
        readonly key: string;
        readonly [key: string]: unknown;
      }
): EditorEffectType<TPayload> {
  if (typeof nameOrSpec === 'string') {
    return Object.freeze({
      __payload: undefined as unknown as TPayload,
      key: nameOrSpec,
      name: nameOrSpec,
    });
  }
  return Object.freeze({
    ...nameOrSpec,
    __payload: undefined as unknown as TPayload,
    key: nameOrSpec.key,
    name: nameOrSpec.key,
  });
}

/** Defines a reusable editor command function or specification. */
export function defineCommand<TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn;
export function defineCommand<const Name extends string>(
  name: Name
): { readonly name: Name; readonly spec: undefined };
export function defineCommand<TInput = any, TEditor = Editor>(
  name: string,
  spec: {
    readonly build: (ctx: {
      readonly editor: TEditor;
      readonly input: TInput;
      readonly state: {
        readonly nodes: import('../core').ReadNodesHelper;
        readonly selection: any;
        readonly transaction: (
          fn: (tx: import('../core').Transaction) => void
        ) => any;
        readonly [key: string]: unknown;
      };
      readonly [key: string]: unknown;
    }) => any;
    readonly [key: string]: unknown;
  }
): {
  readonly name: string;
  readonly spec: any;
  readonly [key: string]: unknown;
};
export function defineCommand(fnOrName: any, spec?: any): any {
  if (typeof fnOrName === 'string') {
    return Object.freeze({ name: fnOrName, spec });
  }
  return fnOrName;
}

/** Defines a named record collection schema for editor state storage. */
export function defineRecordSet(
  key: string,
  spec: Record<string, unknown> = {}
) {
  return Object.freeze({ key, name: key, spec });
}

/** Namespace helper and token map for core editor mutation commands. */
export const editorCommands =
  /*#__PURE__*/
  Object.assign(<T extends Record<string, unknown>>(cmds: T): T => cmds, {
    addMark: 'addMark',
    delete: 'delete',
    deleteSlice: 'deleteSlice',
    insertBreak: 'insertBreak',
    insertNodes: 'insertNodes',
    insertText: 'insertText',
    removeMark: 'removeMark',
    removeNodes: 'removeNodes',
    replaceSlice: 'replaceSlice',
    select: 'select',
    setNodes: 'setNodes',
    splitNodes: 'splitNodes',
    toggleMark: 'toggleMark',
    unwrapNodes: 'unwrapNodes',
    wrapNodes: 'wrapNodes',
  } as Record<string, unknown>);

const SLICE_READ_TOKENS =
  /*#__PURE__*/
  Object.freeze({
    export: 'slice.export',
    import: 'slice.import',
    landing: 'slice.landing',
    toString: () => 'slice',
  });

/** Namespace helper and slice token map for core editor read queries. */
export const editorReads =
  /*#__PURE__*/
  Object.assign(<T extends Record<string, unknown>>(reads: T): T => reads, {
    nodes: { isSelectable: 'nodes.isSelectable' },
    slice: SLICE_READ_TOKENS as any,
  });

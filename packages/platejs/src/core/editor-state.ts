import { type Command, defineCommand as defineAxCommand } from './command';
import type { DocumentValue, Editor, ElementNode } from './index';
import type { EditorStateField } from './public-types';
import type { Transaction } from './tx-types';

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
): EditorStateField<T> => Object.freeze(spec);

/** Creates a derived document index definition computed from editor nodes and roots. */
export const defineIndex = <T, TArg = any>(
  name: string,
  spec: ExtraRec & {
    readonly compute?: (
      ctx: {
        readonly index: (idx: any, arg?: any) => any;
        readonly nodes: import('./index').ReadNodesHelper;
        readonly roots: () => ReadonlyArray<{
          readonly owners: readonly any[];
          readonly root: string;
        }>;
        readonly value: () => ExtraRec & {
          readonly children: readonly ElementNode[];
          readonly meta?: DocumentValue['meta'];
          readonly records?: DocumentValue['records'];
          readonly roots?: DocumentValue['roots'];
        };
      },
      key: TArg
    ) => T;
    readonly equals?: (a: T, b: T) => boolean;
    readonly keyed?: boolean | ((ctx: any, key: any) => any);
  }
) => Object.freeze({ ...spec, name });

/** Typed token identifying a custom transaction effect and its history behavior. */
export interface EditorEffectType<
  TPayload = any,
  _TResult = any,
> extends ExtraRec {
  readonly __payload?: TPayload;
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
  readonly name: string;
}

type EffectSpec<TPayload> = ExtraRec & {
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
};

/** Creates a named or configured EditorEffectType token. */
export function defineEffect<TPayload = any>(
  name: string
): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(
  spec: EffectSpec<TPayload>
): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(
  nameOrSpec: string | EffectSpec<TPayload>
): EditorEffectType<TPayload> {
  const isStr = typeof nameOrSpec === 'string';
  const key = isStr ? nameOrSpec : nameOrSpec.key;
  return Object.freeze({
    ...(isStr ? undefined : nameOrSpec),
    __payload: undefined as unknown as TPayload,
    key,
    name: key,
  });
}

/** Defines an overridable AX command token or legacy reusable editor command spec. */
export function defineCommand<In = void, Out = boolean>(
  name: string,
  run: (tx: Transaction, input: In) => Out
): Command<In, Out>;
export function defineCommand<TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn;
export function defineCommand<const Name extends string>(
  name: Name
): { readonly name: Name; readonly spec: undefined };
export function defineCommand<TInput = any, TEditor = Editor>(
  name: string,
  spec: ExtraRec & {
    readonly build: (
      ctx: ExtraRec & {
        readonly editor: TEditor;
        readonly input: TInput;
        readonly state: ExtraRec & {
          readonly nodes: import('./index').ReadNodesHelper;
          readonly selection: any;
          readonly transaction: (
            fn: (tx: import('./index').Transaction) => void
          ) => any;
        };
      }
    ) => any;
  }
): ExtraRec & { readonly name: string; readonly spec: any };
export function defineCommand(fnOrName: any, spec?: any): any {
  if (typeof fnOrName === 'string' && typeof spec === 'function') {
    return defineAxCommand(fnOrName, spec);
  }
  return typeof fnOrName === 'string'
    ? Object.freeze({ name: fnOrName, spec })
    : fnOrName;
}

/** Defines a named record collection schema for editor state storage. */
export const defineRecordSet = (
  key: string,
  spec: Record<string, unknown> = {}
) => Object.freeze({ key, name: key, spec });

/** Namespace helper and token map for core editor mutation commands. */
export const editorCommands =
  /*#__PURE__*/
  Object.assign(
    <T extends Record<string, unknown>>(cmds: T): T => cmds,
    Object.fromEntries(
      'addMark delete deleteSlice insertBreak insertNodes insertText removeMark removeNodes replaceSlice select setNodes splitNodes toggleMark unwrapNodes wrapNodes'
        .split(' ')
        .map((k) => [k, k])
    )
  );

/** Namespace helper and slice token map for core editor read queries. */
export const editorReads =
  /*#__PURE__*/
  Object.assign(<T extends Record<string, unknown>>(reads: T): T => reads, {
    nodes: { isSelectable: 'nodes.isSelectable' },
    slice: Object.freeze({
      export: 'slice.export',
      import: 'slice.import',
      landing: 'slice.landing',
      toString: () => 'slice',
    }) as any,
  });

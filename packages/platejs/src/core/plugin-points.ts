import { updateLocators } from './editor-plugins';
import { collectContributions } from './editor-read';
import type { Editor, ElementNode } from './index';
import { asObject, asString, isObj } from './plugin-utils';
import { rememberTargets } from './schema-targets';
import { wrapRootScopedTransaction } from './scope';

const makePoint = <TId extends string, TFn extends object, TValue>(
  id: TId,
  fn: TFn
) => {
  const point = Object.assign(fn, {
    id,
    of: (value: TValue) => Object.freeze({ point, value }),
  });
  return point;
};

/** Extension point for scrolling or unfolding a document target into view. */
export const revealTarget =
  /*#__PURE__*/
  makePoint<
    'dom.revealTarget',
    (editor: Editor, targetArg: unknown) => boolean,
    (viewEditor: Editor, target: any) => boolean | void
  >('dom.revealTarget', (editor, targetArg) => {
    let revealed = false;
    for (const fn of collectContributions(editor, 'dom.revealTarget', true)) {
      try {
        if (fn(editor, targetArg) === true) revealed = true;
      } catch {
        // Ignore failing reveal contribution
      }
    }
    return revealed;
  });

export function evaluateSchema(schema: unknown): unknown {
  if (typeof schema !== 'function') return schema;
  try {
    return schema({
      plugins: { blockContent: () => ({}), inlineContent: () => ({}) },
      targetElementTypes: [],
    });
  } catch {
    return undefined;
  }
}

export const resolveTargetTypeName = (source: unknown): string => {
  if (!isObj(source)) return asString(source) ?? '';
  if (source.__configured === true && source.handle) {
    return resolveTargetTypeName(source.handle);
  }
  const spec = asObject(source.spec);
  const schema = asObject(evaluateSchema(spec?.schema));
  const declared = spec?.schema as { element?: { type?: unknown } } | undefined;
  return (
    asString(asObject(schema?.element)?.type) ??
    asString(declared?.element?.type) ??
    asString(asObject(spec?.node)?.type) ??
    asString(asObject(source.node)?.type) ??
    asString(source.type) ??
    asString(source.key) ??
    asString(source.name) ??
    ''
  );
};

type InferTargetElementType<TSource> = TSource extends string
  ? TSource
  : TSource extends { readonly handle: infer H }
    ? InferTargetElementType<H>
    : TSource extends {
          readonly __pluginConfig?: {
            readonly schema?: {
              readonly element?: { readonly type: infer T extends string };
            };
          };
        }
      ? T
      : TSource extends {
            readonly __pluginConfig?: { readonly name: infer N extends string };
          }
        ? N
        : TSource extends { readonly key: infer K extends string }
          ? K
          : string;

/** Builder helpers for constructing element and node target predicates. */
export const target =
  /*#__PURE__*/
  Object.assign(<T>(value: T): T => value, {
    all: () => Object.freeze({ kind: 'all' as const }),
    and: <const TTargets extends readonly any[]>(...targets: TTargets) =>
      Object.freeze({
        kind: 'and' as const,
        targets: [...targets] as unknown as TTargets,
      }),
    element: <const TSource>(source: TSource) =>
      rememberTargets(
        Object.freeze({
          kind: 'type' as const,
          type: resolveTargetTypeName(
            source
          ) as InferTargetElementType<TSource>,
        }),
        [source]
      ),
    elements: <const TSources extends readonly any[]>(sources: TSources) =>
      rememberTargets(
        Object.freeze({
          kind: 'types' as const,
          types: sources.map(resolveTargetTypeName),
        }),
        sources
      ),
    group: <const TGroup extends string>(name: TGroup) =>
      Object.freeze({ group: name, kind: 'group' as const }),
    not: <const TInner>(inner: TInner) =>
      Object.freeze({ inner, kind: 'not' as const, target: inner }),
    or: <const TTargets extends readonly any[]>(...targets: TTargets) =>
      Object.freeze({
        kind: 'or' as const,
        targets: [...targets] as unknown as TTargets,
      }),
    parent: <const TInner>(inner: TInner) =>
      Object.freeze({ inner, kind: 'parent' as const, target: inner }),
    root: <const TRoot extends string = 'main'>(rootName?: TRoot) =>
      Object.freeze({
        kind: 'root' as const,
        root: (rootName ?? 'main') as TRoot,
      }),
    type: <const TType extends string>(typeName: TType) =>
      Object.freeze({ kind: 'type' as const, type: typeName }),
    types: <const TTypes extends readonly string[]>(types: TTypes) =>
      Object.freeze({
        kind: 'types' as const,
        types: [...types] as unknown as TTypes,
      }),
  });

/** Defines a typed plugin extension point token with an .of() binder. */
export const definePluginPoint = <TValue = any>(id: string) => {
  const point = Object.freeze({
    id,
    of: (value: TValue) => Object.freeze({ point, value }),
  });
  return point;
};

/** Extension point allowing plugins to veto drag, drop, or clipboard transfers. */
export const transferVeto =
  /*#__PURE__*/
  makePoint('transfer.veto', (reason: string) =>
    Object.freeze({ allow: false as const, reason })
  );

/** Extension point allowing plugins to declare accepted transfer payloads. */
export const transferAccept =
  /*#__PURE__*/
  definePluginPoint('transfer.accept');
/** Extension point for registering named UI or behavior slots on an editor. */
export const editorSlot =
  /*#__PURE__*/
  definePluginPoint('editor.slot');
/** Extension point for projecting document content into alternate views. */
export const documentProjection =
  /*#__PURE__*/
  definePluginPoint('document.projection');
/** Extension point allowing plugins to veto authored change operations. */
export const authoredVeto =
  /*#__PURE__*/
  definePluginPoint('authored.veto');
/** Extension point declaring node properties written directly without authored tracking. */
export const authoredDirectProperties =
  /*#__PURE__*/
  definePluginPoint<readonly string[]>('authored.direct-properties');
/** Extension point governing which nodes and properties are admitted into a document. */
export const documentAdmission =
  /*#__PURE__*/
  definePluginPoint('document.admission');
/** Extension point marking content ranges as non-writable. */
export const nonWritableContent =
  /*#__PURE__*/
  definePluginPoint('content.non-writable');
/** Extension point marking entire document roots as non-writable. */
export const nonWritableRoot =
  /*#__PURE__*/
  definePluginPoint('root.non-writable');

/** Creates an indexed location token for transaction locators. */
export const locateAt = (index: number, ..._keys: string[]) =>
  Object.freeze({ index });

/** Wraps a transaction callback with a target locator specification. */
export function txLocate<TFn extends (...args: never[]) => unknown>(
  locator: unknown,
  fn: TFn
): TFn {
  if (isObj(locator) && typeof locator.index === 'number') {
    const { index } = locator;
    updateLocators.set(fn, (editor, tx, args) => {
      const arg = args[index];
      const at = isObj(arg) ? arg.at : undefined;
      if (typeof at !== 'string' || !editor.read.nodes.get(at)) return tx;
      const root = editor.read.nodes.get(at, 'main')
        ? 'main'
        : Object.keys(editor.read.value().roots ?? {}).find((name) =>
            editor.read.nodes.get(at, name)
          );
      return root ? wrapRootScopedTransaction(tx, root) : tx;
    });
  }
  return fn;
}

/** Identity wrapper annotating a transaction selection helper function. */
export const txSelection = <TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn => fn;

/** Extension point allowing plugins to veto writes to specific nodes. */
export const nodeWriteVeto =
  /*#__PURE__*/
  makePoint<
    'node.write.veto',
    (reason?: string) => Readonly<{ kind: 'node-write-veto'; reason?: string }>,
    (write: { kind: string; node: ElementNode }) => boolean
  >('node.write.veto', (reason) =>
    Object.freeze({
      kind: 'node-write-veto' as const,
      ...(reason ? { reason } : {}),
    })
  );

/** Utility namespace providing direct text formatting helpers such as clearing marks. */
export const formatting =
  /*#__PURE__*/
  Object.freeze(
    /*#__PURE__*/
    makePoint('formatting', {
      clear: (editor: Editor, keys?: readonly string[]) => {
        editor.tx((tx) => {
          const sel = editor.read.selection();
          if (!sel || !('anchor' in sel) || !('focus' in sel)) return;
          tx.setLeafMarks(
            sel.anchor.path,
            Object.fromEntries(
              (
                keys ?? ['bold', 'italic', 'underline', 'strikethrough', 'code']
              ).map((k) => [k, undefined])
            )
          );
        });
      },
    })
  );

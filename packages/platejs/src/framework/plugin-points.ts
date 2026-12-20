import type { Editor, ElementNode } from '../core';
import { updateLocators } from '../core/editor-plugins';
import { rememberTargets } from '../core/schema-targets';
import { wrapRootScopedTransaction } from '../view/editor-view';

/** Extension point for scrolling or unfolding a document target into view. */
export const revealTarget =
  /*#__PURE__*/
  Object.assign(
    (editor: Editor, targetArg: unknown): boolean => {
      let revealed = false;
      for (const entry of editor.kit.pluginsOrdered) {
        const contribs = entry.handle.spec.contributions;
        if (!Array.isArray(contribs)) continue;
        for (const item of contribs) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as {
            readonly point?: { readonly id?: unknown };
            readonly value?: unknown;
          };
          if (
            rec.point?.id === 'dom.revealTarget' &&
            typeof rec.value === 'function'
          ) {
            try {
              const res = (
                rec.value as (viewEditor: Editor, target: unknown) => unknown
              )(editor, targetArg);
              if (res === true) revealed = true;
            } catch {
              // Ignore failing reveal contribution
            }
          }
        }
      }
      return revealed;
    },
    {
      id: 'dom.revealTarget' as const,
      of: (handler: (viewEditor: Editor, target: any) => boolean | void) =>
        Object.freeze({ point: revealTarget, value: handler }),
    }
  );

export const resolveTargetTypeName = (source: unknown): string => {
  if (typeof source === 'string') return source;
  if (source && typeof source === 'object') {
    const rec = source as {
      readonly __configured?: unknown;
      readonly handle?: unknown;
      readonly key?: unknown;
      readonly name?: unknown;
      readonly node?: { readonly type?: unknown };
      readonly spec?: {
        readonly node?: { readonly type?: unknown };
        readonly schema?: {
          readonly element?: { readonly type?: unknown };
        };
      };
      readonly type?: unknown;
    };
    if (rec.__configured === true && rec.handle) {
      return resolveTargetTypeName(rec.handle);
    }
    const rawSchema = rec.spec?.schema;
    if (typeof rawSchema === 'function') {
      try {
        const evaluated = (
          rawSchema as (ctx: Record<string, unknown>) => unknown
        )({
          plugins: {
            blockContent: () => ({}),
            inlineContent: () => ({}),
          },
          targetElementTypes: [],
        }) as { readonly element?: { readonly type?: unknown } } | undefined;
        if (typeof evaluated?.element?.type === 'string') {
          return evaluated.element.type;
        }
      } catch {
        // Fall through to static key lookup
      }
    }
    if (typeof rec.spec?.schema?.element?.type === 'string') {
      return rec.spec.schema.element.type;
    }
    if (typeof rec.spec?.node?.type === 'string') return rec.spec.node.type;
    if (typeof rec.node?.type === 'string') return rec.node.type;
    if (typeof rec.type === 'string') return rec.type;
    if (typeof rec.key === 'string') return rec.key;
    if (typeof rec.name === 'string') return rec.name;
  }
  return '';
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
export function definePluginPoint<TValue = any>(id: string) {
  const point = Object.freeze({
    id,
    of(value: TValue) {
      return Object.freeze({ point, value });
    },
  });
  return point;
}

/** Extension point allowing plugins to veto drag, drop, or clipboard transfers. */
export const transferVeto =
  /*#__PURE__*/
  Object.assign(
    (reason: string) => Object.freeze({ allow: false as const, reason }),
    {
      id: 'transfer.veto',
      of: <T = any>(handler: T) =>
        Object.freeze({ point: transferVeto, value: handler }),
    }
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
export function locateAt(index: number, ..._keys: string[]) {
  return Object.freeze({ index });
}

/** Wraps a transaction callback with a target locator specification. */
export function txLocate<TFn extends (...args: never[]) => unknown>(
  locator: unknown,
  fn: TFn
): TFn {
  if (
    locator &&
    typeof locator === 'object' &&
    'index' in locator &&
    typeof locator.index === 'number'
  ) {
    const { index } = locator;
    updateLocators.set(fn, (editor, tx, args) => {
      const arg = args[index];
      const at =
        arg && typeof arg === 'object' && 'at' in arg ? arg.at : undefined;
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
export function txSelection<TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn {
  return fn;
}

/** Extension point allowing plugins to veto writes to specific nodes. */
export const nodeWriteVeto =
  /*#__PURE__*/
  Object.assign(
    (reason?: string): Readonly<{ kind: 'node-write-veto'; reason?: string }> =>
      Object.freeze({
        kind: 'node-write-veto' as const,
        ...(reason ? { reason } : {}),
      }),
    {
      id: 'node.write.veto',
      of: (handler: (write: { kind: string; node: ElementNode }) => boolean) =>
        Object.freeze({ point: nodeWriteVeto, value: handler }),
    }
  );

/** Utility namespace providing direct text formatting helpers such as clearing marks. */
export const formatting =
  /*#__PURE__*/
  Object.freeze({
    clear: (editor: Editor, keys?: readonly string[]) => {
      editor.tx((tx) => {
        const sel = editor.read.selection();
        if (!sel || !('anchor' in sel) || !('focus' in sel)) return;
        const cleared: Record<string, unknown> = {};
        for (const k of keys ?? [
          'bold',
          'italic',
          'underline',
          'strikethrough',
          'code',
        ]) {
          cleared[k] = undefined;
        }
        tx.setLeafMarks(sel.anchor.path, cleared);
      });
    },
    id: 'formatting',
    of: <T = any>(value: T) => Object.freeze({ point: formatting, value }),
  });

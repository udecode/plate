import type { BlockSpecFn } from './contracts';
import type { Editor } from './editor-types';
import { provide } from './facet';
import { contributionFacet, schemaFacet } from './facets';
import { PLUGIN_NODE } from './plugin-core';
import { asObject, asString, isFunction, isObj } from './plugin-utils';
import { selectionGet } from './queries/selection';
import { rememberTargets } from './schema-targets';
import { collectContributions } from './transfer-plan';
import type { ElementNode, NodeKey } from './types';

const makePoint = <TId extends string, TFn extends object, TValue>(
  id: TId,
  fn: TFn
) => {
  const point = Object.assign(fn, {
    id,
    of: (value: TValue) => provide(contributionFacet, { id, value }),
  });
  return point;
};

/** Plugin point for scrolling or unfolding a document target into view. */
export const revealTarget =
  /*#__PURE__*/
  makePoint<
    'dom.revealTarget',
    (editor: Editor, targetArg: unknown) => boolean,
    (viewEditor: Editor, target: any) => boolean | void
  >('dom.revealTarget', (editor, targetArg) => {
    let revealed = false;
    for (const fn of collectContributions<
      (viewEditor: Editor, target: any) => boolean | void
    >(editor, 'dom.revealTarget')) {
      try {
        if (isFunction(fn) && fn(editor, targetArg) === true) revealed = true;
      } catch {
        // Ignore failing reveal contribution
      }
    }
    return revealed;
  });

function evaluateSchema(schema: unknown): unknown {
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

const findBuiltSchemaType = (item: unknown): string | undefined => {
  if (Array.isArray(item)) {
    for (const entry of item) {
      const found = findBuiltSchemaType(entry);
      if (found) return found;
    }
    return undefined;
  }
  if (
    !isObj(item) ||
    (item as Record<PropertyKey, unknown>)[PLUGIN_NODE] !== 'facet' ||
    item.facet !== schemaFacet ||
    !isObj(item.value)
  ) {
    return undefined;
  }
  if (item.value.kind === 'node' && isObj(item.value.node)) {
    return asString(item.value.node.type);
  }
  if (item.value.kind === 'raw') {
    return asString(
      asObject(asObject(evaluateSchema(item.value.schema))?.element)?.type
    );
  }
  return undefined;
};

export const resolveTargetTypeName = (source: unknown): string => {
  if (!isObj(source)) return asString(source) ?? '';
  if (
    (source as Record<PropertyKey, unknown>)[PLUGIN_NODE] === 'configured' &&
    'definition' in source
  ) {
    return resolveTargetTypeName(source.definition);
  }
  if ('base' in source && isObj(source.base)) {
    return resolveTargetTypeName(source.base);
  }
  const spec = asObject(source.spec);
  if (spec && isFunction(spec.build)) {
    try {
      const builtType = findBuiltSchemaType(
        (
          spec.build as (ctx: {
            readonly options: Record<string, unknown>;
          }) => unknown
        )({
          options: asObject(spec.options) ?? {},
        })
      );
      if (builtType) return builtType;
    } catch {
      // Fall through to static metadata lookup.
    }
  }
  const schema = asObject(evaluateSchema(spec?.schema));
  return (
    asString(asObject(schema?.element)?.type) ??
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

/** Defines a typed plugin point token whose `.of(value)` returns an AX `Plugin` contribution. */
export const definePluginPoint = <TValue = any>(id: string) =>
  Object.freeze({
    id,
    of: (value: TValue) => provide(contributionFacet, { id, value }),
  });

/** Plugin point allowing plugins to veto drag, drop, or clipboard transfers. */
export const transferVeto =
  /*#__PURE__*/
  makePoint('transfer.veto', (reason: string) =>
    Object.freeze({ allow: false as const, reason })
  );

/** Plugin point allowing plugins to declare accepted transfer payloads. */
export const transferAccept =
  /*#__PURE__*/
  definePluginPoint('transfer.accept');
/** Plugin point for registering named UI or behavior slots on an editor. */
export const editorSlot =
  /*#__PURE__*/
  definePluginPoint('editor.slot');
/** Plugin point for projecting document content into alternate views. */
export const documentProjection =
  /*#__PURE__*/
  definePluginPoint('document.projection');
/** Plugin point allowing plugins to veto authored change operations. */
export const authoredVeto =
  /*#__PURE__*/
  definePluginPoint('authored.veto');
/** Plugin point declaring node properties written directly without authored tracking. */
export const authoredDirectProperties =
  /*#__PURE__*/
  definePluginPoint<readonly string[]>('authored.direct-properties');
/** Plugin point governing which nodes and properties are admitted into a document. */
export const documentAdmission =
  /*#__PURE__*/
  definePluginPoint('document.admission');
/** Plugin point marking content ranges as non-writable. */
export const nonWritableContent =
  /*#__PURE__*/
  definePluginPoint('content.non-writable');
/** Plugin point marking entire document roots as non-writable. */
export const nonWritableRoot =
  /*#__PURE__*/
  definePluginPoint('root.non-writable');

/** Creates an indexed location token for transaction locators. */
export const locateAt = (index: number, ..._keys: string[]) =>
  Object.freeze({ index });

/** Identity wrapper annotating a transaction callback with a target locator specification. */
export const txLocate = <TFn extends (...args: never[]) => unknown>(
  _locator: unknown,
  fn: TFn
): TFn => fn;

/** Identity wrapper annotating a transaction selection helper function. */
export const txSelection = <TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn => fn;

/** Plugin point allowing plugins to veto writes to specific nodes. */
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

/** Per-block pagination flow hints contributed by plugins through `blockFlow`. */
export interface BlockFlow {
  readonly columnBreakBefore?: true;
  readonly columnSpan?: 'all' | 'none';
  readonly keepLinesTogether?: true;
  readonly keepWithNext?: true;
  readonly pageBreakAfter?: true;
  readonly pageBreakBefore?: true;
  readonly widowControl?: false;
}

/** Footnote citation metadata emitted by a `blockFlow` contributor for a block. */
export interface FlowNote {
  readonly estimatedHeight: number;
  readonly id: string;
  readonly originOffset: number;
}

/** Multi-contributor source registered on the Layer 0 `blockFlow` plugin point. */
export interface BlockFlowSource {
  readonly flowOf?: (block: ElementNode, key: NodeKey) => BlockFlow | undefined;
  readonly notesOf?: (block: ElementNode, key: NodeKey) => readonly FlowNote[];
}

/** Multi-contributor plugin point supplying pagination flow hints and footnote citations. */
export const blockFlow =
  /*#__PURE__*/
  definePluginPoint<BlockFlowSource>('document.block-flow');

/** Path-free block tile registration entry contributed through `blockSpec`. */
export interface BlockTileSpecEntry {
  readonly block: BlockSpecFn;
  readonly type: string;
}

/** Plugin point registering path-free `block(props) => TileSpec` render compilers. */
export const blockSpec =
  /*#__PURE__*/
  definePluginPoint<BlockTileSpecEntry>('view.block-spec');

/** Utility namespace providing direct text formatting helpers such as clearing marks. */
export const formatting =
  /*#__PURE__*/
  Object.freeze(
    /*#__PURE__*/
    makePoint('formatting', {
      clear: (editor: Editor, keys?: readonly string[]) => {
        editor.tx((tx) => {
          const sel = selectionGet(editor);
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

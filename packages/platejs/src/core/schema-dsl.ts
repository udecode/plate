import { extractExcludedContentTypes } from './content-expression';
import { type PluginNode, provide } from './facet';
import { schemaFacet } from './facets';
import { definePlugin } from './plugin';
import { resolveTargetTypeName as targetName } from './plugin-points';
import * as U from './plugin-utils';
import type * as PT from './public-types';
import {
  normalizeInlineDoc,
  repairInlineBoundaries,
  repairRootPrefix,
} from './repair';
import * as S from './schema';
import {
  computeSchemaPropertyId,
  rememberTargets,
  type SchemaPropertyKey,
  type SchemaTarget,
} from './schema-targets';
import { setRootStorageContract } from './set-root-storage';
import type { EditorJsonValue } from './tree';
import { FULL_SCHEMA_DSL_HOOK } from './validate';

const { freeze } = Object;
const {
  asArr,
  asObject: asO,
  asString: asS,
  isObj,
  isPlainObj,
  isString: isS,
  nonEmptyString: neS,
} = U;
type Rec = Readonly<Record<string, unknown>>;
type Obj = Record<string, unknown>;
type DefinedSchema<T> = PT.EditorSchemaHandle<
  T extends { readonly elements?: infer E extends Obj } ? E : Obj,
  T extends { readonly textProperties?: infer P extends Obj } ? P : Obj
>;
/** Compiles node schema definitions with set-root storage contracts into a validated runtime schema. */
export const compileSchema = (
  defs: readonly S.NodeSchema[],
  cfg?: S.SchemaIdentityConfig,
  aliases?: ReadonlyMap<string, string>
): S.CompiledSchema =>
  S.compileSchema(defs, cfg, aliases, setRootStorageContract);
const tagSym = <T extends object>(o: T, s: symbol, v: unknown, e = true): T =>
  Object.defineProperty(o, s, { enumerable: e, value: v });
const dsl = <T extends object>(o: T): Readonly<T> =>
  freeze(tagSym(o, S.SCHEMA_DSL_HOOK, FULL_SCHEMA_DSL_HOOK, false));
/** Contributes a raw `schema.element` / `schema.document` / `schema.property` descriptor to `schemaFacet`. */
export function schemaContribution<const TSchema = unknown>(
  rawSchema: TSchema,
  pluginKey?: string
): PluginNode & { readonly __schemaContribution?: TSchema } {
  return provide(schemaFacet, {
    [S.INLINE_REPAIR_HOOKS]: {
      normalize: S.normalizeElementChildren,
      normalizeDoc: normalizeInlineDoc,
      repair: repairInlineBoundaries,
    },
    [S.SCHEMA_DSL_HOOK]: FULL_SCHEMA_DSL_HOOK,
    [S.STORAGE_CONTRACT_BUILDER]: setRootStorageContract,
    kind: 'raw',
    ...(pluginKey !== undefined && { pluginKey }),
    schema: rawSchema,
  } as any);
}
/** Defines a named editor schema plugin from element and text property declarations. */
export const defineEditorSchema = <const TDef extends Obj = Obj>(
  name: string,
  definition: TDef
): DefinedSchema<TDef> =>
  Object.assign(
    {},
    definePlugin({
      build: () => [schemaContribution(definition, name)],
      key: name,
    }),
    { schema: definition }
  );
/** Validation, default, and generation options for a schema property field. */
export interface PropertyFieldOptions {
  readonly default?: any;
  readonly generate?: () => any;
  readonly omitDefault?: boolean;
  readonly required?: boolean;
  readonly validate?: (value: unknown) => boolean;
  readonly validationVersion?: number;
  readonly [key: string]: unknown;
}
type JsonOpts<T> = Omit<PropertyFieldOptions, 'default' | 'generate'> & {
  readonly default?: T;
  readonly generate?: () => T;
};
type FieldOpts = PropertyFieldOptions | ((v: unknown) => boolean);
const propMeta = (o?: FieldOpts): Obj =>
  !isObj(o)
    ? { omitDefault: false, required: false }
    : {
        ...(o.default !== undefined && { default: o.default }),
        ...(U.isFunction(o.generate) && { generated: true }),
        omitDefault: Boolean(o.omitDefault),
        required: Boolean(o.required),
        ...(U.isNumber(o.validationVersion) && {
          validationVersion: o.validationVersion,
        }),
      };
const field = <K extends string, T, O extends FieldOpts = FieldOpts>(
  k: K,
  o?: O
) => dsl({ ...propMeta(o), __valueType: undefined as T, kind: k, opts: o });
function propertyJson<T>(
  opts: JsonOpts<T> & { readonly validate: (value: unknown) => value is T }
): PT.PropertyJsonDescriptor<T>;
function propertyJson<T = EditorJsonValue>(
  opts?: JsonOpts<T> | ((v: unknown) => v is T) | ((v: unknown) => boolean)
): PT.PropertyJsonDescriptor<T>;
function propertyJson(opts?: any): PT.PropertyJsonDescriptor<any> {
  return field<'json', any>(
    'json',
    opts
  ) as unknown as PT.PropertyJsonDescriptor<any>;
}
/** Schema builder namespace for defining typed element and text properties. */
export const property =
  /*#__PURE__*/
  freeze({
    array: <T = any>(o?: FieldOpts) => field<'array', readonly T[]>('array', o),
    boolean: (o?: FieldOpts) => field<'boolean', boolean>('boolean', o),
    counter: (o?: PropertyFieldOptions) =>
      field<'counter', number, PropertyFieldOptions>('counter', o),
    enum: <const V extends readonly string[]>(
      values: V,
      o?: PropertyFieldOptions
    ) =>
      dsl({
        ...propMeta(o),
        __valueType: undefined as unknown as V[number],
        kind: 'enum' as const,
        values: freeze([...values]) as unknown as V,
      }),
    json: propertyJson,
    number: (o?: FieldOpts) => field<'number', number>('number', o),
    object: <T = Obj>(o?: FieldOpts) => field<'object', T>('object', o),
    set: <const TItem, TOptions = PropertyFieldOptions | undefined>(
      item: TItem,
      o?: PropertyFieldOptions & TOptions
    ) =>
      dsl({
        ...propMeta(o),
        __valueType: undefined,
        item,
        kind: 'set' as const,
        opts: o,
      }) as PT.PropertySetDescriptor<TItem, TOptions>,
    string: (o?: FieldOpts) => field<'string', string>('string', o),
  });
const unwrap = (x: unknown) => (isObj(x) && 'allowed' in x ? x.allowed : x);
const compileRoot = (raw: Obj): S.CompiledRootConstraint | undefined => {
  const prefix = S.contentPrefix(asArr(raw.prefix), true);
  if (!prefix.length) return undefined;
  const rem = isPlainObj(raw.remainder) ? raw.remainder : undefined;
  const rd = rem?.default;
  const a = asO(rem?.allowed);
  const dObj = isPlainObj(rd) && isS(rd.type) ? rd : null;
  const dt =
    (dObj?.type as string | undefined) ??
    neS(rd) ??
    (a?.kind === 'type'
      ? asS(a.type)
      : a?.kind === 'types' || a?.kind === 'elements'
        ? asS(asArr(a.types)[0])
        : undefined);
  const { type: _t, ...dp } = dObj ?? {};
  const remDef =
    dt !== undefined
      ? freeze(
          Object.keys(dp).length
            ? { properties: freeze(dp), type: dt }
            : { type: dt }
        )
      : undefined;
  return freeze({
    prefix: freeze(prefix),
    ...(remDef && { remainderDefault: remDef }),
    remainderMin: S.contentLimit(rem?.min) || 0,
    repair: repairRootPrefix,
  });
};
const mkSpec = (allowed: Rec, o?: Rec) => {
  const ex =
    allowed.kind === 'not' || allowed.kind === 'all'
      ? extractExcludedContentTypes(allowed)
      : undefined;
  if (ex?.size) tagSym(allowed, S.EXCLUDED_CONTENT_TYPES, ex);
  const spec = { ...o, allowed: freeze(allowed) };
  if (ex?.size) tagSym(spec, S.EXCLUDED_CONTENT_TYPES, ex);
  return dsl(spec);
};
const argsSpec =
  (kind: string) =>
  (...args: unknown[]) =>
    mkSpec({ args, kind });
const rulesSpec = (kind: string) => (xs: readonly unknown[], o?: Rec) =>
  mkSpec({ kind, rules: freeze(xs.map(unwrap)) }, o);
const kindSpec = (kind: string) => (o?: Rec) => mkSpec({ kind }, o);
/** Schema builder namespace for composing element content expression rules. */
export const content =
  /*#__PURE__*/
  Object.freeze({
    all:
      /*#__PURE__*/
      rulesSpec('all'),
    any:
      /*#__PURE__*/
      rulesSpec('any'),
    choice:
      /*#__PURE__*/
      argsSpec('choice'),
    element: (s: unknown, o?: Rec) =>
      mkSpec(rememberTargets({ kind: 'type', type: targetName(s) }, [s]), o),
    elements: (s: readonly any[], o?: Rec) => {
      const ns = freeze(s.map(targetName));
      return mkSpec(
        rememberTargets({ elements: ns, kind: 'elements', types: ns }, s),
        o
      );
    },
    group: (group: string, o?: Rec) =>
      mkSpec(
        { group, kind: 'group', ...(o?.open === true && { open: true }) },
        o
      ),
    not: (x: unknown, o?: Rec) => mkSpec({ kind: 'not', rule: unwrap(x) }, o),
    openBlocks:
      /*#__PURE__*/
      kindSpec('openBlocks'),
    optional:
      /*#__PURE__*/
      argsSpec('optional'),
    prefix: <
      const T extends ReadonlyArray<{
        element?: unknown;
        properties?: Record<string, unknown>;
        type?: string;
      }>,
    >(
      slots: T,
      remainder?: any,
      o?: Rec
    ) =>
      dsl(
        tagSym(
          {
            ...o,
            allowed:
              isObj(remainder) && 'allowed' in remainder
                ? remainder.allowed
                : freeze({ kind: 'never' }),
            prefix: freeze(
              slots.map((s) =>
                freeze({
                  element: s?.element,
                  properties: freeze({ ...s?.properties }),
                  type: targetName(s?.element ?? s?.type),
                })
              )
            ),
            ...(remainder !== undefined && { remainder }),
          },
          S.ROOT_PREFIX_REPAIR,
          compileRoot
        )
      ),
    repeat:
      /*#__PURE__*/
      argsSpec('repeat'),
    sequence:
      /*#__PURE__*/
      argsSpec('sequence'),
    text:
      /*#__PURE__*/
      kindSpec('text'),
    type: (type: string, o?: Rec) => mkSpec({ kind: 'type', type }, o),
    types: (types: readonly string[], o?: Rec) =>
      mkSpec({ kind: 'types', types: freeze([...types]) }, o),
  });
const makeDeny = (...args: unknown[]) =>
  freeze({ args, kind: 'deny' as const });
/** Schema rule helper explicitly forbidding matching nodes or operations. */
export const deny =
  /*#__PURE__*/
  Object.assign(makeDeny, { of: makeDeny });
type PropOpts<TTarget = any> = Readonly<{
  exclusiveGroupIds?: readonly string[];
  lifecycle?: Rec;
  role?: 'content' | 'metadata' | (string & {});
  target?: TTarget;
  [key: string]: unknown;
}>;
function schemaProperty<P extends 'element' | 'text'>(placement: P) {
  function build<const D, const O extends PropOpts = {}>(
    d: D,
    o?: O
  ): Readonly<{ placement: P; value: D }> & O;
  function build<
    const K extends SchemaPropertyKey,
    const D,
    const O extends PropOpts = {},
  >(k: K, d: D, o?: O): Readonly<{ key: K; placement: P; value: D }> & O;
  function build(a: unknown, b?: unknown, c?: unknown) {
    const hasK = isS(a) || (isObj(a) && a.kind === 'prefix' && isS(a.prefix));
    const base = hasK
      ? { ...asO(c), key: a, placement, value: b }
      : { ...asO(b), placement, value: a };
    if (placement === 'element') {
      tagSym(base, S.STORAGE_CONTRACT_BUILDER, setRootStorageContract, false);
    }
    return dsl(base);
  }
  return build;
}
/** Top-level schema authoring namespace combining elements, properties, content, and deny rules. */
export const schema =
  /*#__PURE__*/
  Object.freeze({
    content,
    deny,
    element:
      /*#__PURE__*/
      Object.freeze({
        block: (o?: Rec) => freeze({ ...o }),
        inline: (o?: Rec) => freeze({ ...o, inline: true as const }),
        textBlock: (o?: Rec) =>
          freeze({
            ...o,
            content: content.any(
              [content.text(), content.group('inline', { open: true })],
              { default: 'text', min: 1 }
            ),
          }),
        void: (o?: Rec) => freeze({ ...o, void: 'block' as const }),
      }),
    elementProperty:
      /*#__PURE__*/
      schemaProperty('element'),
    handle:
      /*#__PURE__*/
      Object.freeze({
        element: (x: any) => {
          const type = targetName(x);
          return freeze({ id: type, kind: 'schema-element' as const, type });
        },
        property: (x: any, ek?: string) => {
          const isEl = isObj(x) && x.kind === 'schema-element' && isS(ek);
          const placement: 'element' | 'text' =
            !isEl && x?.placement === 'text' ? 'text' : 'element';
          const key: SchemaPropertyKey = isEl
            ? ek
            : isS(x?.key)
              ? x.key
              : isObj(x?.key) && isS(x.key.prefix)
                ? freeze({ kind: 'prefix' as const, prefix: x.key.prefix })
                : isS(x?.id)
                  ? x.id
                  : 'property';
          const target: SchemaTarget | null = isEl
            ? {
                kind: 'type',
                type: isS(x.type) ? x.type : isS(x.id) ? x.id : '',
              }
            : (x?.target ?? null);
          const id =
            !isEl && isS(x?.id)
              ? x.id
              : computeSchemaPropertyId({ key, placement, target });
          return freeze({
            id,
            key,
            kind: 'schema-property' as const,
            placement,
          });
        },
      }),
    key:
      /*#__PURE__*/
      Object.freeze({
        prefix: <const TPrefix extends string>(prefix: TPrefix) =>
          freeze({ kind: 'prefix' as const, prefix }),
      }),
    override: (...args: unknown[]) =>
      tagSym(
        { args, kind: 'override' as const },
        S.SCHEMA_DSL_HOOK,
        FULL_SCHEMA_DSL_HOOK,
        false
      ),
    property:
      /*#__PURE__*/
      Object.freeze({
        exclusive: (id: string) => freeze({ id, kind: 'exclusive' as const }),
      }),
    textProperty:
      /*#__PURE__*/
      schemaProperty('text'),
  });

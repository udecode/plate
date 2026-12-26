import { extractExcludedContentTypes } from './content-expression';
import { type PluginNode, provide } from './facet';
import { schemaFacet } from './facets';
import { definePlugin } from './plugin';
import { resolveTargetTypeName } from './plugin-points';
import {
  asArr,
  asObject,
  asString,
  failErr,
  failType,
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from './plugin-utils';
import type {
  EditorSchemaHandle,
  PropertyJsonDescriptor,
  PropertySetDescriptor,
} from './public-types';
import { repairInlineBoundaries, repairRootPrefix } from './repair';
import {
  compileSchema as _compileCoreSchema,
  type CompiledRootConstraint,
  type CompiledSchema,
  contentExpression,
  contentLimit,
  contentPrefix,
  contentToken,
  EditorSchemaValidationError,
  EXCLUDED_CONTENT_TYPES,
  INLINE_REPAIR_HOOKS,
  type NodeSchema,
  normalizeElementChildren,
  ROOT_PREFIX_REPAIR,
  type SchemaIdentityConfig,
  STORAGE_CONTRACT_BUILDER,
} from './schema';
import {
  computeSchemaPropertyId,
  rememberTargets,
  type SchemaPropertyKey,
  type SchemaTarget,
} from './schema-targets';
import { setRootStorageContract } from './set-root-storage';
import type { EditorJsonValue } from './tree';
import { normalizeMarkProperty, normalizePropertiesList } from './validate';

const { freeze } = Object;
type OptRec = Readonly<Record<string, unknown>>;

type DefinedSchema<TDefinition> = EditorSchemaHandle<
  TDefinition extends {
    readonly elements?: infer E extends Record<string, unknown>;
  }
    ? E
    : Record<string, unknown>,
  TDefinition extends {
    readonly textProperties?: infer P extends Record<string, unknown>;
  }
    ? P
    : Record<string, unknown>
>;

/** Compiles node schema definitions with set-root storage contracts into a validated runtime schema. */
export function compileSchema(
  defs: readonly NodeSchema[],
  schemaConfig?: SchemaIdentityConfig,
  aliases?: ReadonlyMap<string, string>
): CompiledSchema {
  return _compileCoreSchema(
    defs,
    schemaConfig,
    aliases,
    setRootStorageContract
  );
}

function extractContentRuleMeta(raw: unknown): Partial<NodeSchema> {
  if (isString(raw)) return { content: raw };
  if (!isObj(raw)) return {};
  if (Array.isArray(raw.prefix) && raw.prefix.length) {
    const prefix = contentPrefix(raw.prefix);
    const rest = extractContentRuleMeta(raw.remainder);
    return prefix.length ? { ...rest, contentPrefix: prefix } : rest;
  }
  const allowed = asObject(raw.allowed) ?? raw;
  let content = contentExpression(allowed);
  let excludedChildren: string[] | undefined;
  if (Array.isArray(allowed.rules)) {
    if (allowed.kind === 'all') {
      const pos = allowed.rules.filter((r) => isObj(r) && r.kind !== 'not');
      if (pos.length === 1) ({ content } = extractContentRuleMeta(pos[0]));
      const ex = extractExcludedContentTypes(allowed);
      if (ex.size) excludedChildren = [...ex];
    } else if (allowed.kind === 'any') {
      const tokens = allowed.rules
        .map((r) => (isObj(r) ? contentToken(r) : undefined))
        .filter(isString);
      if (tokens.length) content = tokens.join(' | ');
    }
  }
  return {
    content,
    contentMax: contentLimit(raw.max),
    contentMin: contentLimit(raw.min),
    defaultChild: asString(asObject(raw.default)?.type),
    excludedChildren,
  };
}

function extractNodeSchemaFromRaw(
  pluginKey: string,
  rawSchema: Record<string, unknown> | null
): NodeSchema | null {
  const el = asObject(rawSchema?.element);
  if (!el) return null;
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(extractContentRuleMeta(el.content))) {
    if (v !== undefined) result[k] = v;
  }
  const roots = rawSchema?.contentRoots;
  const groups = Array.isArray(el.groups)
    ? el.groups.filter(isString)
    : undefined;
  const ev = el.void;
  const extra: Record<string, unknown> = {
    blockContent:
      typeof el.blockContent === 'boolean' ? el.blockContent : undefined,
    contentRoots: Array.isArray(roots)
      ? Object.fromEntries(
          roots.filter((r) => isString(r?.slot)).map((r) => [r.slot, r])
        )
      : asObject(el.contentRoots),
    group: asString(el.group),
    groups: groups?.length ? groups : undefined,
    inline:
      el.inline === true ||
      ev === 'inline' ||
      ev === 'markable-inline' ||
      el.kind === 'inline' ||
      undefined,
    isolating: el.isolating === true || undefined,
    markableVoid: ev === 'markable-inline' || undefined,
    object: el.object === true || undefined,
    readOnly: el.readOnly === true || undefined,
    selectable: typeof el.selectable === 'boolean' ? el.selectable : undefined,
    slice: asObject(el.slice),
    structure: asObject(el.structure),
    void: ev === true || isString(ev) || el.kind === 'void' || undefined,
  };
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) result[k] = v;
  }
  const elProps = asObject(el.properties);
  const scProps = asObject(rawSchema?.properties);
  if (elProps || scProps) {
    result.properties = {
      ...(scProps &&
        Object.fromEntries(
          Object.entries(scProps).filter(([, v]) => !isObj(v) || !v.placement)
        )),
      ...elProps,
    };
  }
  result.type = asString(el.type) ?? pluginKey;
  return result as unknown as NodeSchema;
}

function applyRawSchemaContribution(
  item: { readonly pluginKey?: string; readonly schema: unknown },
  ctx: {
    readonly aliases: Map<string, string>;
    readonly claimOwner: (id: string, pluginKey: string, label: string) => void;
    readonly markMerged: () => void;
    readonly mergedDraft: Record<string, unknown>;
    readonly nodeTypeOwners: Map<string, string>;
    readonly overrides: Map<string, string>;
    readonly pluginKeys?: ReadonlySet<string>;
    readonly pluginOptions?: ReadonlyMap<
      string,
      Readonly<Record<string, unknown>>
    >;
    readonly recordSetNames: Set<string>;
    readonly recordSets: Record<string, unknown>;
    readonly registerNode: (node: NodeSchema, pluginKey: string) => void;
  }
): void {
  const { aliases, mergedDraft, overrides, pluginKeys, pluginOptions } = ctx;
  const pKey = item.pluginKey ?? '<schema>';
  let raw: Record<string, unknown> | null = null;
  if (isFunction(item.schema)) {
    try {
      const opts = pluginOptions?.get(pKey) ?? {};
      const keyOf = (r: unknown) =>
        isString(r)
          ? r
          : isObj(r)
            ? (asString(r.key) ?? asString(r.name))
            : undefined;
      const resolveRef = (r: unknown) => {
        const k = keyOf(r);
        return k && (!pluginKeys || pluginKeys.has(k))
          ? (overrides.get(k) ?? aliases.get(k) ?? k)
          : undefined;
      };
      raw =
        asObject(
          (item.schema as (c: Record<string, unknown>) => unknown)({
            initialState: asObject(opts.initialState) ?? {},
            name: pKey,
            options: opts,
            plugins: {
              blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
              elementType: resolveRef,
              has: (r: unknown) => {
                const k = keyOf(r);
                return Boolean(k && pluginKeys?.has(k));
              },
              inlineContent: () => ({ allowed: { kind: 'inline' } }),
              options: (r: unknown) => {
                const k = keyOf(r);
                return k ? pluginOptions?.get(k) : undefined;
              },
              targetType: resolveRef,
              type: resolveRef,
              types: (refs?: readonly unknown[]) =>
                (refs ?? []).map(resolveRef).filter(isString),
            },
            targetElementTypes: asArr(opts.targetPlugins).map((p: any) =>
              isString(p)
                ? p
                : (overrides.get(p?.key) ?? aliases.get(p?.key) ?? p?.key ?? '')
            ),
          })
        ) ?? null;
    } catch (error) {
      if (error instanceof EditorSchemaValidationError) throw error;
    }
  } else raw = asObject(item.schema) ?? null;
  if (!raw) return;
  const schemaNode = extractNodeSchemaFromRaw(pKey, raw);
  if (schemaNode) ctx.registerNode(schemaNode, pKey);
  if (isObj(raw.records)) {
    for (const [name, set] of Object.entries(raw.records)) {
      if (Object.hasOwn(ctx.recordSets, name)) {
        failErr(`Duplicate record set "${name}".`);
      }
      ctx.recordSets[name] = set;
      ctx.recordSetNames.add(name);
    }
  }
  if (isObj(raw.roots)) {
    for (const name of Object.keys(raw.roots)) {
      if (!name || name === 'main') failErr('Invalid named root.');
      ctx.claimOwner(`root:${name}`, pKey, `named root "${name}"`);
    }
    mergedDraft.roots = { ...asObject(mergedDraft.roots), ...raw.roots };
    ctx.markMerged();
  }
  if (isObj(raw.elements)) {
    for (const [elType, rawEl] of Object.entries(raw.elements)) {
      if (!isObj(rawEl) || ctx.nodeTypeOwners.has(elType)) continue;
      const def = extractNodeSchemaFromRaw(elType, {
        element: { ...rawEl, type: elType },
      });
      if (def) ctx.registerNode(def, elType);
    }
  }
  for (const patch of asArr(raw.overrides)) {
    const p = asObject(patch);
    if (p?.kind === 'element' && p.type && p.type !== p.source) {
      failType(`Cannot rename plugin element ${String(p.source)}`);
    }
  }
  if (!schemaNode && isObj(raw.mark)) {
    mergedDraft.properties = [
      ...asArr(mergedDraft.properties),
      normalizeMarkProperty(raw.mark, pKey),
    ];
    ctx.markMerged();
  }
  const nextProps = normalizePropertiesList(
    raw.properties,
    Boolean(schemaNode)
  );
  if (nextProps) {
    for (const prop of nextProps) {
      if (isObj(prop) && prop.placement === 'element' && isString(prop.key)) {
        ctx.claimOwner(
          `prop:${prop.key}:${JSON.stringify(prop.target)}`,
          pKey,
          'element property'
        );
      }
    }
    mergedDraft.properties = [...nextProps, ...asArr(mergedDraft.properties)];
    ctx.markMerged();
  }
  for (const field of ['id', 'version', 'unknown', 'root'] as const) {
    const val = raw[field];
    if (
      mergedDraft[field] === undefined &&
      val !== undefined &&
      (field !== 'id' || isString(val)) &&
      (field !== 'version' || typeof val === 'number')
    ) {
      mergedDraft[field] = val;
      ctx.markMerged();
    }
  }
}

/** Contributes a raw `schema.element` / `schema.document` / `schema.property` descriptor to `schemaFacet`. */
export function schemaContribution<const TSchema = unknown>(
  rawSchema: TSchema,
  pluginKey?: string
): PluginNode & { readonly __schemaContribution?: TSchema } {
  return provide(schemaFacet, {
    [INLINE_REPAIR_HOOKS]: {
      normalize: normalizeElementChildren,
      repair: repairInlineBoundaries,
    },
    applyRaw: applyRawSchemaContribution,
    kind: 'raw',
    ...(pluginKey !== undefined ? { pluginKey } : {}),
    schema: rawSchema,
    storageContractBuilder: setRootStorageContract,
  } as any);
}

/** Defines a named editor schema plugin from element and text property declarations. */
export function defineEditorSchema<
  const TDefinition extends Record<string, unknown> = Record<string, unknown>,
>(name: string, definition: TDefinition): DefinedSchema<TDefinition> {
  return Object.assign(
    {},
    definePlugin({
      build: () => [schemaContribution(definition, name)],
      key: name,
    }),
    {
      schema: definition,
    }
  );
}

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

const buildPropertyMeta = (
  opts?: PropertyFieldOptions | ((v: unknown) => boolean)
): Record<string, unknown> => {
  if (!isObj(opts)) return { omitDefault: false, required: false };
  return {
    ...(opts.default !== undefined ? { default: opts.default } : {}),
    ...(isFunction(opts.generate) ? { generated: true } : {}),
    omitDefault: Boolean(opts.omitDefault),
    required: Boolean(opts.required),
    ...(isNumber(opts.validationVersion)
      ? { validationVersion: opts.validationVersion }
      : {}),
  };
};

type JsonOptions<T> = Omit<PropertyFieldOptions, 'default' | 'generate'> & {
  readonly default?: T;
  readonly generate?: () => T;
};
type FieldOptions = PropertyFieldOptions | ((v: unknown) => boolean);

const field = <K extends string, T, O extends FieldOptions = FieldOptions>(
  kind: K,
  opts?: O
) =>
  freeze({
    ...buildPropertyMeta(opts),
    __valueType: undefined as T,
    kind,
    opts,
  });

function propertyJson<T>(
  opts: JsonOptions<T> & { readonly validate: (value: unknown) => value is T }
): PropertyJsonDescriptor<T>;
function propertyJson<T = EditorJsonValue>(
  opts?: JsonOptions<T> | ((v: unknown) => v is T) | ((v: unknown) => boolean)
): PropertyJsonDescriptor<T>;
function propertyJson(opts?: any): PropertyJsonDescriptor<any> {
  return field<'json', any>(
    'json',
    opts
  ) as unknown as PropertyJsonDescriptor<any>;
}

/** Schema builder namespace for defining typed element and text properties. */
export const property =
  /*#__PURE__*/
  freeze({
    array: <T = any>(opts?: FieldOptions) =>
      field<'array', readonly T[]>('array', opts),
    boolean: (opts?: FieldOptions) =>
      field<'boolean', boolean>('boolean', opts),
    counter: (opts?: PropertyFieldOptions) =>
      field<'counter', number, PropertyFieldOptions>('counter', opts),
    enum: <const TValues extends readonly string[]>(
      values: TValues,
      opts?: PropertyFieldOptions
    ) =>
      freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as TValues[number],
        kind: 'enum' as const,
        values: freeze([...values]) as unknown as TValues,
      }),
    json: propertyJson,
    number: (opts?: FieldOptions) => field<'number', number>('number', opts),
    object: <T = Record<string, unknown>>(opts?: FieldOptions) =>
      field<'object', T>('object', opts),
    set: <const TItem, TOptions = PropertyFieldOptions | undefined>(
      item: TItem,
      opts?: PropertyFieldOptions & TOptions
    ): PropertySetDescriptor<TItem, TOptions> =>
      freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined,
        item,
        kind: 'set' as const,
        opts,
      }) as PropertySetDescriptor<TItem, TOptions>,
    string: (opts?: FieldOptions) => field<'string', string>('string', opts),
  });

const unwrapContentRule = (input: unknown): unknown =>
  isObj(input) && 'allowed' in input ? input.allowed : input;

const compileRootConstraint = (
  rawRoot: Record<string, unknown>
): CompiledRootConstraint | undefined => {
  const prefixSlots = contentPrefix(asArr(rawRoot.prefix), true);
  if (!prefixSlots.length) return undefined;
  const rem = isPlainObj(rawRoot.remainder) ? rawRoot.remainder : undefined;
  const rawDef = rem?.default;
  const allowed = asObject(rem?.allowed);
  const defObj = isPlainObj(rawDef) && isString(rawDef.type) ? rawDef : null;
  const defType =
    (defObj?.type as string | undefined) ??
    nonEmptyString(rawDef) ??
    (allowed?.kind === 'type'
      ? asString(allowed.type)
      : allowed?.kind === 'types' || allowed?.kind === 'elements'
        ? asString(asArr(allowed.types)[0])
        : undefined);
  const { type: _t, ...defProps } = defObj ?? {};
  return freeze({
    prefix: freeze(prefixSlots),
    ...(defType !== undefined && {
      remainderDefault: freeze(
        Object.keys(defProps).length
          ? { properties: freeze(defProps), type: defType }
          : { type: defType }
      ),
    }),
    remainderMin: contentLimit(rem?.min) || 0,
    repair: repairRootPrefix,
  });
};

const tagSym = <T extends object>(o: T, s: symbol, v: unknown, e = true): T =>
  Object.defineProperty(o, s, { enumerable: e, value: v });

const makeContentSpec = (allowed: OptRec, options?: OptRec) => {
  const ex =
    allowed.kind === 'not' || allowed.kind === 'all'
      ? extractExcludedContentTypes(allowed)
      : undefined;
  if (ex?.size) tagSym(allowed, EXCLUDED_CONTENT_TYPES, ex);
  const spec = { ...options, allowed: freeze(allowed) };
  return freeze(ex?.size ? tagSym(spec, EXCLUDED_CONTENT_TYPES, ex) : spec);
};
function createContentNamespace() {
  const argsSpec =
    (kind: string) =>
    (...args: unknown[]) =>
      makeContentSpec({ args, kind });
  const rulesSpec =
    (kind: string) => (inputs: readonly unknown[], options?: OptRec) =>
      makeContentSpec(
        { kind, rules: freeze(inputs.map(unwrapContentRule)) },
        options
      );
  const kindSpec = (kind: string) => (options?: OptRec) =>
    makeContentSpec({ kind }, options);
  return freeze({
    all: rulesSpec('all'),
    any: rulesSpec('any'),
    choice: argsSpec('choice'),
    element: (source: unknown, options?: OptRec) =>
      makeContentSpec(
        rememberTargets({ kind: 'type', type: resolveTargetTypeName(source) }, [
          source,
        ]),
        options
      ),
    elements: (sources: readonly any[], options?: OptRec) => {
      const names = freeze(sources.map(resolveTargetTypeName));
      return makeContentSpec(
        rememberTargets(
          { elements: names, kind: 'elements', types: names },
          sources
        ),
        options
      );
    },
    group: (group: string, options?: OptRec) =>
      makeContentSpec(
        options?.open === true
          ? { group, kind: 'group', open: true }
          : { group, kind: 'group' },
        options
      ),
    not: (input: unknown, options?: OptRec) =>
      makeContentSpec({ kind: 'not', rule: unwrapContentRule(input) }, options),
    openBlocks: kindSpec('openBlocks'),
    optional: argsSpec('optional'),
    prefix: <
      const T extends ReadonlyArray<{
        element?: unknown;
        properties?: Record<string, unknown>;
        type?: string;
      }>,
    >(
      slots: T & {
        readonly [K in keyof T]: T[K] extends {
          element: { key: 'heading' };
          properties: infer Props;
        }
          ? keyof Props extends 'level'
            ? T[K] extends { properties: { level: 1 | 2 | 3 | 4 | 5 | 6 } }
              ? T[K]
              : never
            : never
          : T[K];
      },
      remainder?: any,
      options?: OptRec
    ) =>
      freeze(
        tagSym(
          {
            ...options,
            allowed:
              isObj(remainder) && 'allowed' in remainder
                ? remainder.allowed
                : freeze({ kind: 'never' }),
            prefix: freeze(
              slots.map((s) =>
                freeze({
                  element: s?.element,
                  properties: freeze({ ...s?.properties }),
                  type: resolveTargetTypeName(s?.element ?? s?.type),
                })
              )
            ),
            ...(remainder !== undefined && { remainder }),
          },
          ROOT_PREFIX_REPAIR,
          compileRootConstraint
        )
      ),
    repeat: argsSpec('repeat'),
    sequence: argsSpec('sequence'),
    text: kindSpec('text'),
    type: (typeName: string, options?: OptRec) =>
      makeContentSpec({ kind: 'type', type: typeName }, options),
    types: (typeNames: readonly string[], options?: OptRec) =>
      makeContentSpec(
        { kind: 'types', types: freeze([...typeNames]) },
        options
      ),
  });
}

/** Schema builder namespace for composing element content expression rules. */
export const content =
  /*#__PURE__*/
  createContentNamespace();

const makeDeny = (...args: unknown[]) =>
  freeze({ args, kind: 'deny' as const });

/** Schema rule helper explicitly forbidding matching nodes or operations. */
export const deny =
  /*#__PURE__*/
  Object.assign(makeDeny, { of: makeDeny });

type SchemaPropertyAuthoringOptions<TTarget = any> = Readonly<{
  exclusiveGroupIds?: readonly string[];
  lifecycle?: OptRec;
  role?: 'content' | 'metadata' | (string & {});
  target?: TTarget;
  [key: string]: unknown;
}>;

function schemaProperty<P extends 'element' | 'text'>(placement: P) {
  function build<const D, const O extends SchemaPropertyAuthoringOptions = {}>(
    descriptor: D,
    options?: O
  ): Readonly<{ placement: P; value: D }> & O;
  function build<
    const K extends SchemaPropertyKey,
    const D,
    const O extends SchemaPropertyAuthoringOptions = {},
  >(
    key: K,
    descriptor: D,
    options?: O
  ): Readonly<{ key: K; placement: P; value: D }> & O;
  function build(
    first: unknown,
    second?: unknown,
    options?: unknown
  ): Record<string, unknown> {
    const base =
      isString(first) ||
      (isObj(first) && first.kind === 'prefix' && isString(first.prefix))
        ? { ...asObject(options), key: first, placement, value: second }
        : { ...asObject(second), placement, value: first };
    if (placement === 'element') {
      tagSym(base, STORAGE_CONTRACT_BUILDER, setRootStorageContract, false);
    }
    return freeze(base);
  }
  return build;
}

const createSchemaNamespace = () =>
  freeze({
    content,
    deny,
    element: freeze({
      block: (opts?: OptRec) => freeze({ ...opts }),
      inline: (opts?: OptRec) => freeze({ ...opts, inline: true as const }),
      textBlock: (opts?: OptRec) =>
        freeze({
          ...opts,
          content: content.any(
            [content.text(), content.group('inline', { open: true })],
            { default: 'text', min: 1 }
          ),
        }),
      void: (opts?: OptRec) => freeze({ ...opts, void: 'block' as const }),
    }),
    elementProperty: schemaProperty('element'),
    handle: freeze({
      element: (input: any) => {
        const type = resolveTargetTypeName(input);
        return freeze({ id: type, kind: 'schema-element' as const, type });
      },
      property: (input: any, explicitKey?: string) => {
        const isEl =
          isObj(input) &&
          input.kind === 'schema-element' &&
          isString(explicitKey);
        const placement: 'element' | 'text' =
          !isEl && input?.placement === 'text' ? 'text' : 'element';
        const key: SchemaPropertyKey = isEl
          ? explicitKey
          : isString(input?.key)
            ? input.key
            : isObj(input?.key) && isString(input.key.prefix)
              ? freeze({ kind: 'prefix' as const, prefix: input.key.prefix })
              : isString(input?.id)
                ? input.id
                : 'property';
        const target = isEl
          ? ({
              kind: 'type',
              type: isString(input.type)
                ? input.type
                : isString(input.id)
                  ? input.id
                  : '',
            } satisfies SchemaTarget)
          : (input?.target ?? null);
        return freeze({
          id:
            !isEl && isString(input?.id)
              ? input.id
              : computeSchemaPropertyId({ key, placement, target }),
          key,
          kind: 'schema-property' as const,
          placement,
        });
      },
    }),
    key: freeze({
      prefix: <const TPrefix extends string>(prefix: TPrefix) =>
        freeze({ kind: 'prefix' as const, prefix }),
    }),
    override: (...args: unknown[]) => ({ args, kind: 'override' as const }),
    property: freeze({
      exclusive: (id: string) => freeze({ id, kind: 'exclusive' as const }),
    }),
    textProperty: schemaProperty('text'),
  });

/** Top-level schema authoring namespace combining elements, properties, content, and deny rules. */
export const schema =
  /*#__PURE__*/
  createSchemaNamespace();

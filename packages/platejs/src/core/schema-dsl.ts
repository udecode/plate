import { resolveTargetTypeName } from './plugin-points';
import {
  asObject,
  isFunction,
  isNumber,
  isObj,
  isString,
} from './plugin-utils';
import { definePlugin as _defineCorePlugin } from './plugins';
import { ensureRichKitCompiler } from './plugins-rich';
import type {
  EditorSchemaHandle,
  PropertyJsonDescriptor,
  PropertySetDescriptor,
} from './public-types';
import {
  compileSchema as _compileCoreSchema,
  type CompiledSchema,
  type NodeSchema,
  registerStorageContractBuilder,
  type SchemaIdentityConfig,
} from './schema';
import { ensureRichSchemaCompiler } from './schema-rich';
import {
  computeSchemaPropertyId,
  rememberTargets,
  type SchemaPropertyKey,
  type SchemaTarget,
} from './schema-targets';
import { registerSetRootSelection } from './service-registry';
import { setRootStorageContract } from './set-root-storage';
import type { EditorJsonValue } from './tree-api';
import { settleSetRootSelection } from './verbs/selection';

const { freeze } = Object;
type OptRec = Readonly<Record<string, unknown>>;

const enableStorageContract = () => {
  ensureRichKitCompiler();
  ensureRichSchemaCompiler();
  registerStorageContractBuilder(setRootStorageContract);
  registerSetRootSelection(settleSetRootSelection);
};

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
  enableStorageContract();
  return _compileCoreSchema(
    defs,
    schemaConfig,
    aliases,
    setRootStorageContract
  );
}

/** Defines a named editor schema plugin from element and text property declarations. */
export function defineEditorSchema<
  const TDefinition extends Record<string, unknown> = Record<string, unknown>,
>(name: string, definition: TDefinition): DefinedSchema<TDefinition> {
  enableStorageContract();
  return Object.assign(
    {},
    _defineCorePlugin({ key: name, schema: definition }),
    {
      schema: definition,
    }
  ) as unknown as DefinedSchema<TDefinition>;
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
  enableStorageContract();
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

const makeContentSpec = (allowed: OptRec, options?: OptRec) => {
  enableStorageContract();
  return freeze({ ...options, allowed: freeze(allowed) });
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
        {
          group,
          kind: 'group',
          ...(options?.open === true ? { open: true } : {}),
        },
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
      freeze({
        ...options,
        allowed:
          isObj(remainder) && 'allowed' in remainder
            ? remainder.allowed
            : freeze({ kind: 'never' }),
        prefix: freeze(
          slots.map((slot) =>
            freeze({
              element: slot?.element,
              properties: freeze({ ...slot?.properties }),
              type: resolveTargetTypeName(slot?.element ?? slot?.type),
            })
          )
        ),
        ...(remainder !== undefined ? { remainder } : {}),
      }),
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
    enableStorageContract();
    return isString(first) ||
      (isObj(first) && first.kind === 'prefix' && isString(first.prefix))
      ? freeze({ ...asObject(options), key: first, placement, value: second })
      : freeze({ ...asObject(second), placement, value: first });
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
        if (
          isObj(input) &&
          input.kind === 'schema-element' &&
          isString(explicitKey)
        ) {
          const target: SchemaTarget = {
            kind: 'type',
            type: isString(input.type)
              ? input.type
              : isString(input.id)
                ? input.id
                : '',
          };
          return freeze({
            id: computeSchemaPropertyId({
              key: explicitKey,
              placement: 'element',
              target,
            }),
            key: explicitKey,
            kind: 'schema-property' as const,
            placement: 'element' as const,
          });
        }
        const placement: 'element' | 'text' =
          input?.placement === 'text' ? 'text' : 'element';
        const key: SchemaPropertyKey = isString(input?.key)
          ? input.key
          : isObj(input?.key) && isString(input.key.prefix)
            ? freeze({ kind: 'prefix' as const, prefix: input.key.prefix })
            : isString(input?.id)
              ? input.id
              : 'property';
        return freeze({
          id: isString(input?.id)
            ? input.id
            : computeSchemaPropertyId({
                key,
                placement,
                target: input?.target ?? null,
              }),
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

import {
  type SchemaPropertyKey,
  type SchemaTarget,
  computeSchemaPropertyId,
} from '../compiler';
import {
  definePlugin as _defineCorePlugin,
  type EditorJsonValue,
} from '../core';
import { rememberTargets } from '../core/schema-targets';
import type {
  EditorSchemaHandle,
  PropertyJsonDescriptor,
  PropertySetDescriptor,
} from './editor-types';
import { resolveTargetTypeName } from './plugin-points';

/** Defines a named editor schema plugin from element and text property declarations. */
export function defineEditorSchema<
  const TDefinition extends Record<string, unknown> = Record<string, unknown>,
>(
  name: string,
  definition: TDefinition
): EditorSchemaHandle<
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
> {
  const handle = _defineCorePlugin({
    key: name,
    schema: definition,
  });
  return Object.assign({}, handle, {
    schema: definition,
  }) as unknown as EditorSchemaHandle<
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
  if (!opts || typeof opts !== 'object') {
    return { omitDefault: false, required: false };
  }
  return {
    ...('default' in opts && opts.default !== undefined
      ? { default: opts.default }
      : {}),
    ...(typeof opts.generate === 'function' ? { generated: true } : {}),
    omitDefault: Boolean(opts.omitDefault),
    required: Boolean(opts.required),
    ...(typeof opts.validationVersion === 'number'
      ? { validationVersion: opts.validationVersion }
      : {}),
  };
};

function propertyJson<T>(opts: {
  readonly default?: T;
  readonly generate?: () => T;
  readonly omitDefault?: boolean;
  readonly required?: boolean;
  readonly validate: (value: unknown) => value is T;
  readonly validationVersion?: number;
  readonly [key: string]: unknown;
}): PropertyJsonDescriptor<T>;
function propertyJson<T = EditorJsonValue>(
  opts?:
    | {
        readonly default?: T;
        readonly generate?: () => T;
        readonly omitDefault?: boolean;
        readonly required?: boolean;
        readonly validate?: (value: unknown) => boolean;
        readonly validationVersion?: number;
        readonly [key: string]: unknown;
      }
    | ((v: unknown) => v is T)
    | ((v: unknown) => boolean)
): PropertyJsonDescriptor<T>;
function propertyJson(opts?: any): PropertyJsonDescriptor<any> {
  return Object.freeze({
    ...buildPropertyMeta(opts),
    __valueType: undefined as any,
    kind: 'json' as const,
    opts,
  });
}

/** Schema builder namespace for defining typed element and text properties. */
export const property =
  /*#__PURE__*/
  Object.freeze({
    array: <T = any>(opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as readonly T[],
        kind: 'array' as const,
        opts,
      }),
    boolean: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as boolean,
        kind: 'boolean' as const,
        opts,
      }),
    counter: (opts?: PropertyFieldOptions) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as number,
        kind: 'counter' as const,
        opts,
      }),
    enum: <const TValues extends readonly string[]>(
      values: TValues,
      opts?: PropertyFieldOptions
    ) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as TValues[number],
        kind: 'enum' as const,
        values: Object.freeze([...values]) as unknown as TValues,
      }),
    json: propertyJson,
    number: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as number,
        kind: 'number' as const,
        opts,
      }),
    object: <T = Record<string, unknown>>(
      opts?: PropertyFieldOptions | ((v: unknown) => boolean)
    ) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as T,
        kind: 'object' as const,
        opts,
      }),
    set: <const TItem, TOptions = PropertyFieldOptions | undefined>(
      item: TItem,
      opts?: PropertyFieldOptions & TOptions
    ): PropertySetDescriptor<TItem, TOptions> =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as ReadonlyArray<
          TItem extends {
            readonly __valueType?: infer V;
          }
            ? V
            : TItem
        >,
        item,
        kind: 'set' as const,
        opts,
      }) as PropertySetDescriptor<TItem, TOptions>,
    string: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as string,
        kind: 'string' as const,
        opts,
      }),
  });

const unwrapContentRule = (input: unknown): unknown =>
  input && typeof input === 'object' && 'allowed' in input
    ? (input as { readonly allowed: unknown }).allowed
    : input;

const makeContentSpec = (
  allowed: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
) =>
  Object.freeze({
    ...options,
    allowed: Object.freeze(allowed),
  });

/** Schema builder namespace for composing element content expression rules. */
export const content =
  /*#__PURE__*/
  Object.freeze({
    all: (
      inputs: readonly unknown[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        { kind: 'all', rules: Object.freeze(inputs.map(unwrapContentRule)) },
        options
      ),
    any: (
      inputs: readonly unknown[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        { kind: 'any', rules: Object.freeze(inputs.map(unwrapContentRule)) },
        options
      ),
    choice: (...args: unknown[]) => makeContentSpec({ args, kind: 'choice' }),
    element: (source: unknown, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec(
        rememberTargets({ kind: 'type', type: resolveTargetTypeName(source) }, [
          source,
        ]),
        options
      ),
    elements: (
      sources: readonly any[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        rememberTargets(
          {
            elements: Object.freeze(sources.map(resolveTargetTypeName)),
            kind: 'elements',
            types: Object.freeze(sources.map(resolveTargetTypeName)),
          },
          sources
        ),
        options
      ),
    group: (group: string, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec(
        {
          group,
          kind: 'group',
          ...(options?.open === true ? { open: true } : {}),
        },
        options
      ),
    not: (input: unknown, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'not', rule: unwrapContentRule(input) }, options),
    openBlocks: (options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'openBlocks' }, options),
    optional: (...args: unknown[]) =>
      makeContentSpec({ args, kind: 'optional' }),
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
      options?: Readonly<Record<string, unknown>>
    ) =>
      Object.freeze({
        ...options,
        allowed:
          remainder && typeof remainder === 'object' && 'allowed' in remainder
            ? remainder.allowed
            : Object.freeze({ kind: 'never' }),
        prefix: Object.freeze(
          slots.map((slot) =>
            Object.freeze({
              element: slot?.element,
              properties: Object.freeze({ ...slot?.properties }),
              type: resolveTargetTypeName(slot?.element ?? slot?.type),
            })
          )
        ),
        ...(remainder !== undefined ? { remainder } : {}),
      }),
    repeat: (...args: unknown[]) => makeContentSpec({ args, kind: 'repeat' }),
    sequence: (...args: unknown[]) =>
      makeContentSpec({ args, kind: 'sequence' }),
    text: (options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'text' }, options),
    type: (typeName: string, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'type', type: typeName }, options),
    types: (
      typeNames: readonly string[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        { kind: 'types', types: Object.freeze([...typeNames]) },
        options
      ),
  });

/** Schema rule helper explicitly forbidding matching nodes or operations. */
export const deny =
  /*#__PURE__*/
  Object.assign(
    (...args: unknown[]) => Object.freeze({ args, kind: 'deny' as const }),
    {
      of: (...args: unknown[]) =>
        Object.freeze({ args, kind: 'deny' as const }),
    }
  );

type SchemaPropertyAuthoringOptions<TTarget = any> = Readonly<{
  exclusiveGroupIds?: readonly string[];
  lifecycle?: Readonly<Record<string, unknown>>;
  role?: 'content' | 'metadata' | (string & {});
  target?: TTarget;
  [key: string]: unknown;
}>;

function isPropertyKeyArg(value: unknown): value is SchemaPropertyKey {
  return (
    typeof value === 'string' ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { readonly kind?: unknown }).kind === 'prefix' &&
      typeof (value as { readonly prefix?: unknown }).prefix === 'string')
  );
}

function makeElementProperty<
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly placement: 'element';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeElementProperty<
  const TKey extends SchemaPropertyKey,
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  key: TKey,
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly key: TKey;
  readonly placement: 'element';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeElementProperty(
  keyOrDescriptor: unknown,
  descriptorOrOptions?: unknown,
  maybeOptions?: unknown
): Record<string, unknown> {
  if (isPropertyKeyArg(keyOrDescriptor)) {
    const opts =
      maybeOptions && typeof maybeOptions === 'object'
        ? (maybeOptions as Record<string, unknown>)
        : {};
    return Object.freeze({
      ...opts,
      key: keyOrDescriptor,
      placement: 'element' as const,
      value: descriptorOrOptions,
    });
  }
  const opts =
    descriptorOrOptions && typeof descriptorOrOptions === 'object'
      ? (descriptorOrOptions as Record<string, unknown>)
      : {};
  return Object.freeze({
    ...opts,
    placement: 'element' as const,
    value: keyOrDescriptor,
  });
}

function makeTextProperty<
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly placement: 'text';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeTextProperty<
  const TKey extends SchemaPropertyKey,
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  key: TKey,
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly key: TKey;
  readonly placement: 'text';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeTextProperty(
  keyOrDescriptor: unknown,
  descriptorOrOptions?: unknown,
  maybeOptions?: unknown
): Record<string, unknown> {
  if (isPropertyKeyArg(keyOrDescriptor)) {
    const opts =
      maybeOptions && typeof maybeOptions === 'object'
        ? (maybeOptions as Record<string, unknown>)
        : {};
    return Object.freeze({
      ...opts,
      key: keyOrDescriptor,
      placement: 'text' as const,
      value: descriptorOrOptions,
    });
  }
  const opts =
    descriptorOrOptions && typeof descriptorOrOptions === 'object'
      ? (descriptorOrOptions as Record<string, unknown>)
      : {};
  return Object.freeze({
    ...opts,
    placement: 'text' as const,
    value: keyOrDescriptor,
  });
}

function createSchemaNamespace() {
  return Object.freeze({
    content,
    deny,
    element: Object.freeze({
      block: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({ ...opts }),
      inline: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({ ...opts, inline: true as const }),
      textBlock: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({
          ...opts,
          content: content.any(
            [content.text(), content.group('inline', { open: true })],
            { default: 'text', min: 1 }
          ),
        }),
      void: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({ ...opts, void: 'block' as const }),
    }),
    elementProperty: makeElementProperty,
    handle: Object.freeze({
      element: (input: any) =>
        Object.freeze({
          id: resolveTargetTypeName(input),
          kind: 'schema-element' as const,
          type: resolveTargetTypeName(input),
        }),
      property: (input: any, explicitKey?: string) => {
        if (
          input &&
          typeof input === 'object' &&
          input.kind === 'schema-element' &&
          typeof explicitKey === 'string'
        ) {
          const targetObj: SchemaTarget = {
            kind: 'type',
            type: String(input.type ?? input.id ?? ''),
          };
          return Object.freeze({
            id: computeSchemaPropertyId({
              key: explicitKey,
              placement: 'element',
              target: targetObj,
            }),
            key: explicitKey,
            kind: 'schema-property' as const,
            placement: 'element' as const,
          });
        }
        const placement: 'element' | 'text' =
          input?.placement === 'text' ? 'text' : 'element';
        const key: SchemaPropertyKey =
          typeof input?.key === 'string'
            ? input.key
            : input?.key &&
                typeof input.key === 'object' &&
                typeof input.key.prefix === 'string'
              ? Object.freeze({
                  kind: 'prefix' as const,
                  prefix: input.key.prefix,
                })
              : typeof input?.id === 'string'
                ? input.id
                : 'property';
        const id =
          typeof input?.id === 'string'
            ? input.id
            : computeSchemaPropertyId({
                key,
                placement,
                target: input?.target ?? null,
              });
        return Object.freeze({
          id,
          key,
          kind: 'schema-property' as const,
          placement,
        });
      },
    }),
    key: Object.freeze({
      prefix: <const TPrefix extends string>(prefix: TPrefix) =>
        Object.freeze({ kind: 'prefix' as const, prefix }),
    }),
    override: (...args: unknown[]) => ({ args, kind: 'override' as const }),
    property: Object.freeze({
      exclusive: (id: string) =>
        Object.freeze({ id, kind: 'exclusive' as const }),
    }),
    textProperty: makeTextProperty,
  });
}

/** Top-level schema authoring namespace combining elements, properties, content, and deny rules. */
export const schema =
  /*#__PURE__*/
  createSchemaNamespace();

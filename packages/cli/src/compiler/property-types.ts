import type { Json } from 'platejs/core';

type PropertyDescriptorValue<D> = D extends {
  readonly kind: 'set';
  readonly item: infer I;
}
  ? ReadonlyArray<PropertyDescriptorValue<I>>
  : D extends { readonly __valueType?: infer V }
    ? [V] extends [never]
      ? Json
      : unknown extends V
        ? D extends { readonly kind: 'json' }
          ? Json
          : V
        : V
    : D extends { readonly kind: 'string' }
      ? string
      : D extends { readonly kind: 'number' }
        ? number
        : D extends { readonly kind: 'boolean' }
          ? boolean
          : D extends {
                readonly kind: 'enum';
                readonly values: ReadonlyArray<infer E>;
              }
            ? E
            : D extends { readonly kind: 'json' }
              ? Json
              : unknown;

type UnwrapPluginConfig<P> = P extends { readonly handle: infer H }
  ? UnwrapPluginConfig<H>
  : P extends { readonly __pluginConfig?: infer C }
    ? NonNullable<C>
    : never;

type CollectPluginConfigs<
  TPlugins,
  TDepth extends readonly unknown[] = [],
> = TDepth['length'] extends 6
  ? never
  : TPlugins extends ReadonlyArray<infer P>
    ? UnwrapPluginConfig<P> extends infer C
      ?
          | C
          | (C extends { readonly dependencies?: readonly unknown[] }
              ? CollectPluginConfigs<
                  NonNullable<C['dependencies']>,
                  [...TDepth, 1]
                >
              : never)
          | (C extends { readonly requires?: readonly unknown[] }
              ? CollectPluginConfigs<NonNullable<C['requires']>, [...TDepth, 1]>
              : never)
      : never
    : never;

type PluginConfigName<C> = C extends { readonly name: infer N extends string }
  ? N
  : C extends { readonly key: infer K extends string }
    ? K
    : never;

type PluginConfigElementType<C> = C extends {
  readonly schema: { readonly element: infer E };
}
  ? E extends { readonly type: infer T extends string }
    ? T
    : PluginConfigName<C>
  : never;

type PropertyEntryRecord<TProps, TPlacement extends 'element' | 'text'> =
  TProps extends Readonly<Record<string, unknown>>
    ? {
        [K in keyof TProps & string]: TProps[K] extends {
          readonly placement: TPlacement;
          readonly value: infer V;
        }
          ? {
              readonly key: TProps[K] extends { readonly key: infer PK }
                ? PK
                : K;
              readonly target: TProps[K] extends { readonly target: infer TT }
                ? TT
                : null;
              readonly value: PropertyDescriptorValue<V>;
            }
          : never;
      }[keyof TProps & string]
    : never;

type ElementOwnPropertyEntries<C> = C extends {
  readonly schema: {
    readonly element: {
      readonly properties: infer P extends Readonly<Record<string, unknown>>;
    };
  };
}
  ? {
      [K in keyof P & string]: {
        readonly key: K;
        readonly target: Readonly<{
          kind: 'type';
          type: PluginConfigElementType<C>;
        }>;
        readonly value: PropertyDescriptorValue<P[K]>;
      };
    }[keyof P & string]
  : never;

type PluginMarkPropertyEntries<C> = C extends {
  readonly schema: { readonly mark: infer M };
}
  ? {
      readonly key: PluginConfigName<C>;
      readonly target: null;
      readonly value: PropertyDescriptorValue<M>;
    }
  : never;

type PluginSchemaPropertyEntries<
  C,
  TPlacement extends 'element' | 'text',
> = C extends {
  readonly schema: {
    readonly properties: infer P extends Readonly<Record<string, unknown>>;
  };
}
  ? PropertyEntryRecord<P, TPlacement>
  : never;

type OwnedElementEntries<C> =
  | ElementOwnPropertyEntries<C>
  | PluginSchemaPropertyEntries<C, 'element'>;

type OwnedTextEntries<C> =
  | PluginMarkPropertyEntries<C>
  | PluginSchemaPropertyEntries<C, 'text'>;

type TargetMatchesType<TTarget, TType extends string> = TTarget extends null
  ? true
  : TTarget extends undefined
    ? true
    : TTarget extends { readonly kind: 'type'; readonly type: infer T }
      ? TType extends T
        ? true
        : false
      : TTarget extends {
            readonly kind: 'types';
            readonly types: ReadonlyArray<infer T>;
          }
        ? TType extends T
          ? true
          : false
        : TTarget extends {
              readonly kind: 'and';
              readonly targets: ReadonlyArray<infer Child>;
            }
          ? false extends TargetMatchesType<Child, TType>
            ? false
            : true
          : true;

type FilterEntriesForType<TEntries, TType extends string> = TEntries extends {
  readonly target: infer TT;
}
  ? TargetMatchesType<TT, TType> extends true
    ? TEntries
    : never
  : never;

type EntryValue<E> = E extends { readonly value: infer V } ? V : never;

type ExactEntriesToRecord<TEntries> = [
  Extract<TEntries, { readonly key: string }>,
] extends [never]
  ? Readonly<Record<never, never>>
  : {
      readonly [
        K in Extract<TEntries, { readonly key: string }>['key']
      ]?: EntryValue<Extract<TEntries, { readonly key: K }>>;
    };

type PrefixEntriesToRecord<TEntries> = [
  Extract<TEntries, { readonly key: { readonly prefix: string } }>,
] extends [never]
  ? Readonly<Record<never, never>>
  : {
      readonly [
        P in Extract<
          TEntries,
          { readonly key: { readonly prefix: string } }
        >['key']['prefix']
      ]: EntryValue<
        Extract<TEntries, { readonly key: { readonly prefix: P } }>
      >;
    };

type ApplicationSchemaPropertyTypes<TSchema> = TSchema extends {
  readonly properties: infer TProperties extends Readonly<
    Record<string, unknown>
  >;
}
  ? {
      readonly [TLocalId in keyof TProperties]: TProperties[TLocalId] extends {
        readonly value: infer TDescriptor;
      }
        ? PropertyDescriptorValue<TDescriptor>
        : never;
    }
  : Readonly<Record<never, never>>;

type AllConfigByName<TConfigs, TName extends string> = Extract<
  TConfigs,
  { readonly name: TName } | { readonly key: TName }
>;

type CollapseRecord<T> = [T] extends [never]
  ? Readonly<Record<never, never>>
  : T;

/** Derived map of typed element, text, and application schema properties for plugins. */
export type EditorPropertyTypes<
  TPlugins extends readonly unknown[] = readonly unknown[],
  TSchema = undefined,
> =
  CollectPluginConfigs<TPlugins> extends infer TConfigs
    ? Readonly<{
        application: ApplicationSchemaPropertyTypes<TSchema>;
        elementPrefixes: {
          readonly [
            TType in PluginConfigElementType<TConfigs>
          ]: PrefixEntriesToRecord<
            FilterEntriesForType<OwnedElementEntries<TConfigs>, TType>
          >;
        };
        elements: {
          readonly [TName in PluginConfigName<TConfigs>]: CollapseRecord<
            ExactEntriesToRecord<
              | ElementOwnPropertyEntries<AllConfigByName<TConfigs, TName>>
              | FilterEntriesForType<
                  OwnedElementEntries<TConfigs>,
                  PluginConfigElementType<AllConfigByName<TConfigs, TName>>
                >
            >
          >;
        };
        ownerPrefixes: {
          readonly [TName in PluginConfigName<TConfigs>]: PrefixEntriesToRecord<
            OwnedElementEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        owners: {
          readonly [TName in PluginConfigName<TConfigs>]: ExactEntriesToRecord<
            OwnedElementEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        text: ExactEntriesToRecord<OwnedTextEntries<TConfigs>>;
        textByParent: {
          readonly [
            TType in PluginConfigElementType<TConfigs>
          ]: ExactEntriesToRecord<
            FilterEntriesForType<OwnedTextEntries<TConfigs>, TType>
          >;
        };
        textOwnerPrefixes: {
          readonly [TName in PluginConfigName<TConfigs>]: PrefixEntriesToRecord<
            OwnedTextEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        textOwners: {
          readonly [TName in PluginConfigName<TConfigs>]: ExactEntriesToRecord<
            OwnedTextEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        textPrefixesByParent: {
          readonly [
            TType in PluginConfigElementType<TConfigs>
          ]: PrefixEntriesToRecord<
            FilterEntriesForType<OwnedTextEntries<TConfigs>, TType>
          >;
        };
      }>
    : never;

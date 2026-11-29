import {
  freezePluginDescriptorValue,
  isConfiguredPluginDescriptor,
  isNominalPluginDescriptor,
} from '../../internal/utils/mergePlugins';
import type {
  AnyBasePlugin,
  BasePluginContext,
  BasePluginShortcutRecord,
  InternalBasePluginAuthorExtension,
  InternalBasePluginAuthorRead,
  InternalBasePluginAuthorStageCompatibility,
  InternalBasePluginAuthorStageInput,
  InternalBasePluginAuthorStageKeys,
  InternalBasePluginAuthorState,
} from './BasePlugin';
import type {
  AnyBasePluginDefinition,
  PluginReference,
  PluginSelectors,
} from './PluginDefinition';
import type { InternalPluginDefinitionOf } from './pluginDefinitionLookup.internal';

interface BasePluginFactoryTypeLambda {
  readonly input: object;
  readonly output: object;
}

type ApplyBasePluginFactory<
  TType extends BasePluginFactoryTypeLambda,
  TInput extends TType['input'],
> = (TType & Readonly<{ input: TInput }>)['output'];

type BasePluginFactoryDefinition<
  TType extends BasePluginFactoryTypeLambda,
  TInput extends TType['input'],
> =
  InternalPluginDefinitionOf<
    ApplyBasePluginFactory<TType, TInput>
  > extends infer C
    ? C extends AnyBasePluginDefinition
      ? C
      : never
    : never;

type RequireDefined<TInput, TKey extends keyof TInput> = Omit<TInput, TKey> & {
  readonly [K in TKey]-?: NonNullable<TInput[K]>;
};

declare class PrivateBasePluginFactoryWitness<
  TType extends BasePluginFactoryTypeLambda,
  TAllowedInput extends TType['input'],
> {
  protected readonly basePluginFactory: readonly [TType, TAllowedInput];
}

interface MappedBasePluginFactoryType<
  TSource extends BasePluginFactoryTypeLambda,
  TKeys extends PropertyKey,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
> extends BasePluginFactoryTypeLambda {
  readonly input: TSource['input'];
  readonly output: InternalBasePluginAuthorExtension<
    ApplyBasePluginFactory<TSource, this['input']>,
    BasePluginFactoryDefinition<TSource, this['input']>,
    TKeys,
    S,
    TApi,
    TRead,
    TSelectors,
    TUpdate,
    TConflictNames,
    TEnabled,
    TTargetPlugins
  >;
}

type MappedBasePluginFactory<
  TSource extends BasePluginFactoryTypeLambda,
  TAllowedInput extends TSource['input'],
  TKeys extends PropertyKey,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
> = BasePluginFactory<
  MappedBasePluginFactoryType<
    TSource,
    TKeys,
    S,
    TApi,
    TRead,
    TSelectors,
    TUpdate,
    TConflictNames,
    TEnabled,
    TTargetPlugins
  >,
  TAllowedInput
>;

export interface BasePluginFactory<
  TType extends BasePluginFactoryTypeLambda,
  TAllowedInput extends TType['input'] = TType['input'],
> extends PrivateBasePluginFactoryWitness<TType, TAllowedInput> {
  create<const TInput extends TAllowedInput>(
    input: TInput
  ): ApplyBasePluginFactory<TType, TInput>;
  map<
    const TKeys extends InternalBasePluginAuthorStageKeys<
      BasePluginFactoryDefinition<TType, TAllowedInput>
    >,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends InternalBasePluginAuthorRead<
      BasePluginFactoryDefinition<TType, TAllowedInput>
    > = {},
    const TSelectors extends PluginSelectors<
      InternalBasePluginAuthorState<
        BasePluginFactoryDefinition<TType, TAllowedInput>
      >
    > = {},
    const TUpdate extends object = {},
    const TConflictNames extends readonly string[] = readonly [],
    const TEnabled extends boolean = boolean,
    const TTargetPlugins extends ReadonlyArray<PluginReference | string> =
      readonly [],
    const TShortcuts extends BasePluginShortcutRecord = {},
  >(
    stage: (
      context: BasePluginContext<
        BasePluginFactoryDefinition<TType, TAllowedInput>
      >
    ) => InternalBasePluginAuthorStageInput<
      BasePluginFactoryDefinition<TType, TAllowedInput>,
      TKeys,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate,
      TConflictNames,
      TEnabled,
      TTargetPlugins,
      TShortcuts
    >,
    ...compatibility: InternalBasePluginAuthorStageCompatibility<
      BasePluginFactoryDefinition<TType, TAllowedInput>,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate
    >
  ): MappedBasePluginFactory<
    TType,
    TAllowedInput,
    TKeys,
    S,
    TApi,
    TRead,
    TSelectors,
    TUpdate,
    TConflictNames,
    TEnabled,
    TTargetPlugins
  >;
  map<
    const TKeys extends InternalBasePluginAuthorStageKeys<
      BasePluginFactoryDefinition<TType, TAllowedInput>
    >,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends InternalBasePluginAuthorRead<
      BasePluginFactoryDefinition<TType, TAllowedInput>
    > = {},
    const TSelectors extends PluginSelectors<
      InternalBasePluginAuthorState<
        BasePluginFactoryDefinition<TType, TAllowedInput>
      >
    > = {},
    const TUpdate extends object = {},
    const TConflictNames extends readonly string[] = readonly [],
    const TEnabled extends boolean = boolean,
    const TTargetPlugins extends ReadonlyArray<PluginReference | string> =
      readonly [],
    const TShortcuts extends BasePluginShortcutRecord = {},
  >(
    stage: Readonly<{ call?: never }> &
      InternalBasePluginAuthorStageInput<
        BasePluginFactoryDefinition<TType, TAllowedInput>,
        TKeys,
        S,
        TApi,
        TRead,
        TSelectors,
        TUpdate,
        TConflictNames,
        TEnabled,
        TTargetPlugins,
        TShortcuts
      >,
    ...compatibility: InternalBasePluginAuthorStageCompatibility<
      BasePluginFactoryDefinition<TType, TAllowedInput>,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate
    >
  ): MappedBasePluginFactory<
    TType,
    TAllowedInput,
    TKeys,
    S,
    TApi,
    TRead,
    TSelectors,
    TUpdate,
    TConflictNames,
    TEnabled,
    TTargetPlugins
  >;
  require<const TKey extends keyof TAllowedInput>(
    key: TKey,
    ...keys: readonly TKey[]
  ): BasePluginFactory<
    TType,
    RequireDefined<TAllowedInput, TKey> & TType['input']
  >;
}

type RuntimeBasePluginFactorySource = (input: never) => unknown;
type RuntimeBasePluginFactoryStage = object | ((context: unknown) => object);

type RuntimeBasePluginFactory = Readonly<{
  create: (input: object) => AnyBasePlugin;
  map: (stage: RuntimeBasePluginFactoryStage) => RuntimeBasePluginFactory;
  require: (
    key: PropertyKey,
    ...keys: readonly PropertyKey[]
  ) => RuntimeBasePluginFactory;
}>;

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

const isBasePluginFactoryOutput = (value: unknown): value is AnyBasePlugin =>
  isNominalPluginDescriptor(value) &&
  !isConfiguredPluginDescriptor(value) &&
  typeof Reflect.get(value, 'extend') === 'function' &&
  typeof Reflect.get(value, 'configure') === 'function';

const createBasePluginFactoryRuntime = (
  source: RuntimeBasePluginFactorySource,
  requiredKeys: readonly PropertyKey[] = [],
  stages: readonly RuntimeBasePluginFactoryStage[] = []
): RuntimeBasePluginFactory => {
  const capturedRequiredKeys = Object.freeze([...requiredKeys]);
  const capturedStages = Object.freeze([...stages]);

  return Object.freeze({
    create(input: object) {
      if (!isObject(input)) {
        throw new TypeError('Plugin factory input must be an object.');
      }
      for (const key of capturedRequiredKeys) {
        if (Reflect.get(input, key) == null) {
          throw new Error(`Plugin factory requires \`${String(key)}\`.`);
        }
      }

      const created: unknown = Reflect.apply(source, undefined, [input]);

      if (!isBasePluginFactoryOutput(created)) {
        throw new TypeError('Plugin factory source must create a descriptor.');
      }

      let plugin = created;

      for (const stage of capturedStages) {
        const extend = Reflect.get(plugin, 'extend');

        if (typeof extend !== 'function') {
          throw new TypeError(
            'Plugin factory source must create a descriptor.'
          );
        }
        const next: unknown = Reflect.apply(extend, plugin, [stage]);

        if (!isBasePluginFactoryOutput(next)) {
          throw new TypeError(
            'Plugin factory mapping must create a descriptor.'
          );
        }
        plugin = next;
      }

      return plugin;
    },
    map(stage: RuntimeBasePluginFactoryStage) {
      if (typeof stage !== 'function' && !isObject(stage)) {
        throw new TypeError('Plugin factory .map() requires an author stage.');
      }

      const capturedStage =
        typeof stage === 'function'
          ? stage
          : freezePluginDescriptorValue(stage);

      return createBasePluginFactoryRuntime(source, capturedRequiredKeys, [
        ...capturedStages,
        capturedStage,
      ]);
    },
    require(key: PropertyKey, ...keys: readonly PropertyKey[]) {
      if (key === undefined) {
        throw new TypeError(
          'Plugin factory .require() requires at least one key.'
        );
      }

      return createBasePluginFactoryRuntime(
        source,
        [...capturedRequiredKeys, key, ...keys],
        capturedStages
      );
    },
  });
};

export function createBasePluginFactory<
  TType extends BasePluginFactoryTypeLambda,
>(source: (input: TType['input']) => AnyBasePlugin): BasePluginFactory<TType>;
export function createBasePluginFactory(
  source: RuntimeBasePluginFactorySource
): object {
  return createBasePluginFactoryRuntime(source);
}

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
import type { PluginReference, PluginSelectors } from './PluginDefinition';
import {
  type ApplyPluginFactory,
  createPluginFactoryRuntime,
  type PluginFactoryDefinition,
  type PluginFactoryTypeLambda,
  type RequireDefined,
  type RuntimePluginFactorySource,
} from './pluginFactoryRuntime.internal';

declare class PrivateBasePluginFactoryWitness<
  TType extends PluginFactoryTypeLambda,
  TAllowedInput extends TType['input'],
> {
  protected readonly basePluginFactory: readonly [TType, TAllowedInput];
}

interface MappedBasePluginFactoryType<
  TSource extends PluginFactoryTypeLambda,
  TKeys extends PropertyKey,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
> extends PluginFactoryTypeLambda {
  readonly input: TSource['input'];
  readonly output: InternalBasePluginAuthorExtension<
    ApplyPluginFactory<TSource, this['input']>,
    PluginFactoryDefinition<TSource, this['input']>,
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
  TSource extends PluginFactoryTypeLambda,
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
  TType extends PluginFactoryTypeLambda,
  TAllowedInput extends TType['input'] = TType['input'],
> extends PrivateBasePluginFactoryWitness<TType, TAllowedInput> {
  create<const TInput extends TAllowedInput>(
    input: TInput
  ): ApplyPluginFactory<TType, TInput>;
  map<
    const TKeys extends InternalBasePluginAuthorStageKeys<
      PluginFactoryDefinition<TType, TAllowedInput>
    >,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends InternalBasePluginAuthorRead<
      PluginFactoryDefinition<TType, TAllowedInput>
    > = {},
    const TSelectors extends PluginSelectors<
      InternalBasePluginAuthorState<
        PluginFactoryDefinition<TType, TAllowedInput>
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
      context: BasePluginContext<PluginFactoryDefinition<TType, TAllowedInput>>
    ) => InternalBasePluginAuthorStageInput<
      PluginFactoryDefinition<TType, TAllowedInput>,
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
      PluginFactoryDefinition<TType, TAllowedInput>,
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
      PluginFactoryDefinition<TType, TAllowedInput>
    >,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends InternalBasePluginAuthorRead<
      PluginFactoryDefinition<TType, TAllowedInput>
    > = {},
    const TSelectors extends PluginSelectors<
      InternalBasePluginAuthorState<
        PluginFactoryDefinition<TType, TAllowedInput>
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
        PluginFactoryDefinition<TType, TAllowedInput>,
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
      PluginFactoryDefinition<TType, TAllowedInput>,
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

export function createBasePluginFactory<TType extends PluginFactoryTypeLambda>(
  source: (input: TType['input']) => AnyBasePlugin
): BasePluginFactory<TType>;
export function createBasePluginFactory(
  source: RuntimePluginFactorySource
): object {
  return createPluginFactoryRuntime(source);
}

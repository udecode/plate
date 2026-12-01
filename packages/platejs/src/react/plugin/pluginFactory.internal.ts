import type { PluginReference, PluginSelectors } from '../../lib';
import {
  type ApplyPluginFactory,
  createPluginFactoryRuntime,
  type PluginFactoryDefinition,
  type PluginFactoryTypeLambda,
  type RequireDefined,
  type RuntimePluginFactorySource,
} from '../../lib/plugin/pluginFactoryRuntime.internal';
import type {
  AnyPlugin,
  InternalPluginAuthorExtension,
  InternalPluginAuthorState,
  InternalPluginAuthorStageCompatibility,
  InternalPluginAuthorStageInput,
  InternalPluginAuthorStageKeys,
  PluginContext,
  Shortcuts,
} from './PlatePlugin';

declare class PrivatePluginFactoryWitness<
  TType extends PluginFactoryTypeLambda,
  TAllowedInput extends TType['input'],
> {
  protected readonly pluginFactory: readonly [TType, TAllowedInput];
}

interface MappedPluginFactoryType<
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
  TViewState extends object = {},
> extends PluginFactoryTypeLambda {
  readonly input: TSource['input'];
  readonly output: InternalPluginAuthorExtension<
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
    TTargetPlugins,
    TViewState
  >;
}

type MappedPluginFactory<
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
  TViewState extends object = {},
> = PluginFactory<
  MappedPluginFactoryType<
    TSource,
    TKeys,
    S,
    TApi,
    TRead,
    TSelectors,
    TUpdate,
    TConflictNames,
    TEnabled,
    TTargetPlugins,
    TViewState
  >,
  TAllowedInput
>;

export interface PluginFactory<
  TType extends PluginFactoryTypeLambda,
  TAllowedInput extends TType['input'] = TType['input'],
> extends PrivatePluginFactoryWitness<TType, TAllowedInput> {
  create<const TInput extends TAllowedInput>(
    input: TInput
  ): ApplyPluginFactory<TType, TInput>;
  map<
    const TKeys extends InternalPluginAuthorStageKeys<
      PluginFactoryDefinition<TType, TAllowedInput>
    >,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends object = {},
    const TSelectors extends PluginSelectors<
      InternalPluginAuthorState<PluginFactoryDefinition<TType, TAllowedInput>>
    > = {},
    const TUpdate extends object = {},
    const TConflictNames extends readonly string[] = readonly [],
    const TEnabled extends boolean = boolean,
    const TTargetPlugins extends ReadonlyArray<PluginReference | string> =
      readonly [],
    const TShortcuts extends Shortcuts = {},
    TViewState extends object = {},
  >(
    stage: (
      context: PluginContext<PluginFactoryDefinition<TType, TAllowedInput>>
    ) => InternalPluginAuthorStageInput<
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
      TShortcuts,
      TViewState
    >,
    ...compatibility: InternalPluginAuthorStageCompatibility<
      PluginFactoryDefinition<TType, TAllowedInput>,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate
    >
  ): MappedPluginFactory<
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
    TTargetPlugins,
    TViewState
  >;
  map<
    const TKeys extends InternalPluginAuthorStageKeys<
      PluginFactoryDefinition<TType, TAllowedInput>
    >,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends object = {},
    const TSelectors extends PluginSelectors<
      InternalPluginAuthorState<PluginFactoryDefinition<TType, TAllowedInput>>
    > = {},
    const TUpdate extends object = {},
    const TConflictNames extends readonly string[] = readonly [],
    const TEnabled extends boolean = boolean,
    const TTargetPlugins extends ReadonlyArray<PluginReference | string> =
      readonly [],
    const TShortcuts extends Shortcuts = {},
    TViewState extends object = {},
  >(
    stage: Readonly<{ call?: never }> &
      InternalPluginAuthorStageInput<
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
        TShortcuts,
        TViewState
      >,
    ...compatibility: InternalPluginAuthorStageCompatibility<
      PluginFactoryDefinition<TType, TAllowedInput>,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate
    >
  ): MappedPluginFactory<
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
    TTargetPlugins,
    TViewState
  >;
  require<const TKey extends keyof TAllowedInput>(
    key: TKey,
    ...keys: readonly TKey[]
  ): PluginFactory<TType, RequireDefined<TAllowedInput, TKey> & TType['input']>;
}

export function createPluginFactory<TType extends PluginFactoryTypeLambda>(
  source: (input: TType['input']) => AnyPlugin
): PluginFactory<TType>;
export function createPluginFactory(
  source: RuntimePluginFactorySource
): object {
  return createPluginFactoryRuntime(source);
}

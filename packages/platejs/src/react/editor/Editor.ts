import type {
  RuntimePluginCapabilities,
  RuntimePluginPortal,
  RuntimePluginReference,
  RuntimePluginTypeProvider,
  Value,
} from '../../facade';
import type {
  AnyBasePlugin,
  AnyBasePluginDefinition,
  AnyPluginBase,
  BasePluginInput,
  EditorReference,
  InferPlugins,
  InferEditorRuntimePlugins,
  InternalInstalledSchemaMutationProvider,
  InternalBaseEditorWithInstalledPlugins,
  MergeInstalledPluginDefinitions,
  PluginPortalContext,
  PluginReference,
} from '../../lib';
import type { SpecializePluginApi } from '../../lib/editor/conversionApiSpecialization.internal';
import type {
  DisabledExplicitNames,
  DisabledOptionalCoreNames,
  ExcludeInstalledNames,
  ReactOptionalCorePluginName,
} from '../../lib/editor/pluginRuntimeTypes';
import type { InternalPluginDefinitionOf } from '../../lib/plugin/pluginDefinitionLookup.internal';
import type {
  CorePluginDefinition,
  CorePlugins,
} from '../../lib/plugins/getCorePlugins.internal';
import type { ReactApi } from '../plite-react';
import type {
  AnyResolvedPlugin,
  AnyPlugin,
  AnyPluginPortal,
  ResolvedPluginPortal,
} from '../plugin/PlatePlugin';
import type { ReactCorePlugins } from './getPlateCorePlugins.internal';

export type { EditorReference };

type ReactApiRuntimePlugin = Readonly<{ name: 'react' }> &
  RuntimePluginTypeProvider<
    RuntimePluginCapabilities<{
      api: { react: ReactApi };
    }>
  >;

type InternalReactEditorBase<
  V extends Value,
  D,
  S,
  TRuntimePlugins extends readonly unknown[],
  TExcludedCore extends PropertyKey = never,
> = Omit<
  InternalBaseEditorWithInstalledPlugins<
    V,
    D,
    S,
    readonly [...TRuntimePlugins, ReactApiRuntimePlugin],
    TExcludedCore
  >,
  'plugin'
>;

type PortalFor<TPlugin, S, V extends Value> = TPlugin extends unknown
  ? [InternalPluginDefinitionOf<TPlugin>] extends [never]
    ? AnyPluginPortal
    : ResolvedPluginPortal<
        InternalPluginDefinitionOf<TPlugin>,
        S,
        SpecializePluginApi<
          PluginPortalContext<InternalPluginDefinitionOf<TPlugin>>['api'],
          V
        >
      >
  : never;

type InternalPluginPortal<V extends Value, S> = {
  <TPlugin extends PluginReference>(plugin: TPlugin): PortalFor<TPlugin, S, V>;
  (
    plugin: AnyResolvedPlugin | AnyPlugin | AnyBasePlugin | AnyPluginBase
  ): AnyPluginPortal;
  <const TPlugin extends RuntimePluginReference>(
    plugin: TPlugin
  ): RuntimePluginPortal<TPlugin, V>;
};

type NormalizePluginInput<TPlugins> =
  TPlugins extends readonly BasePluginInput[]
    ? TPlugins
    : TPlugins extends BasePluginInput
      ? readonly [TPlugins]
      : readonly [];

type InstalledRuntimeCorePlugin = MergeInstalledPluginDefinitions<
  InferEditorRuntimePlugins<CorePlugins>,
  InferEditorRuntimePlugins<ReactCorePlugins>
>;

type PlateInstalledSchemaCorePlugin = MergeInstalledPluginDefinitions<
  CorePluginDefinition,
  InferPlugins<ReactCorePlugins>
>;

type ReactDisabledCoreNames<TPlugins> = Exclude<
  DisabledExplicitNames<NormalizePluginInput<TPlugins>>,
  'debug' | 'dom' | 'html' | 'inputRules' | 'override' | 'transfer'
>;

/**
 * Lower a configured plugin input into the installed Plate graph.
 *
 * @internal
 */
export type InferEditorPlugins<TPlugins> =
  NormalizePluginInput<TPlugins>[number] extends never
    ? InstalledRuntimeCorePlugin
    : MergeInstalledPluginDefinitions<
        ExcludeInstalledNames<
          InstalledRuntimeCorePlugin,
          ReactDisabledCoreNames<TPlugins>
        >,
        InferEditorRuntimePlugins<NormalizePluginInput<TPlugins>>
      >;

/**
 * Lower schema definitions separately from runtime capabilities.
 *
 * @internal
 */
export type InferPlateEditorSchemaPlugins<TPlugins> =
  NormalizePluginInput<TPlugins>[number] extends never
    ? PlateInstalledSchemaCorePlugin
    : MergeInstalledPluginDefinitions<
        ExcludeInstalledNames<
          PlateInstalledSchemaCorePlugin,
          ReactDisabledCoreNames<TPlugins>
        >,
        InferPlugins<NormalizePluginInput<TPlugins>>
      >;

export type InternalReactEditorMutationProvider<
  _TPlugins,
  TRuntime,
  TSchema = undefined,
> = InternalInstalledSchemaMutationProvider<TRuntime, TSchema>;

/**
 * React editor whose plugin definition union is already lowered.
 *
 * @internal
 */
export type InternalReactEditorWithInstalledPlugins<
  V extends Value,
  D,
  S = D,
  TRuntimePlugins extends readonly unknown[] = readonly [],
  TExcludedCore extends PropertyKey = never,
> = InternalReactEditorBase<V, D, S, TRuntimePlugins, TExcludedCore> & {
  plugin: InternalPluginPortal<V, S>;
};

type ResolvedReactEditorDefinitions<TPlugins> = [TPlugins] extends [never]
  ? AnyBasePluginDefinition
  : InferEditorPlugins<TPlugins>;

type ResolvedReactEditorMutationProvider<TPlugins, D, TSchema> = [
  TPlugins,
] extends [never]
  ? AnyBasePluginDefinition
  : InternalReactEditorMutationProvider<TPlugins, D, TSchema>;

type ResolvedReactRuntimePlugins<
  TPlugins,
  TRuntimePlugins extends readonly unknown[],
> = [TRuntimePlugins] extends [never]
  ? [TPlugins] extends [never]
    ? readonly RuntimePluginReference[]
    : readonly []
  : TRuntimePlugins;

type ResolvedReactExcludedCore<TPlugins> = [TPlugins] extends [never]
  ? never
  : DisabledOptionalCoreNames<
      NormalizePluginInput<TPlugins>,
      ReactOptionalCorePluginName
    >;

type ReactEditorBody<
  V extends Value,
  TRuntimePlugins extends readonly unknown[],
  TPlugins,
  TSchema,
  D = ResolvedReactEditorDefinitions<TPlugins>,
  S = ResolvedReactEditorMutationProvider<TPlugins, D, TSchema>,
> = Omit<
  InternalReactEditorBase<
    V,
    D,
    S,
    ResolvedReactRuntimePlugins<TPlugins, TRuntimePlugins>,
    ResolvedReactExcludedCore<TPlugins>
  >,
  'userId'
> & {
  plugin: InternalPluginPortal<V, S>;
};

/** Editor selected by value, runtime plugins, Plate plugins, and schema. */
export interface Editor<
  V extends Value = Value,
  TRuntimePlugins extends readonly unknown[] = never,
  TPlugins = never,
  TSchema = undefined,
> extends ReactEditorBody<V, TRuntimePlugins, TPlugins, TSchema> {
  /**
   * The user this editor writes and comments as, fixed for its life: the
   * `createEditor` `userId`, or the local user, `'local'`, without one.
   */
  readonly userId: string;
}

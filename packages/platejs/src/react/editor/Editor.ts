import type {
  RuntimePluginCapabilities,
  RuntimePluginPortal,
  RuntimePluginReference,
  RuntimePluginTypeProvider,
  Value,
} from '../../facade';
import type { GeneratedEditorMutations } from '../../internal/editor/generatedEditorTypes';
import type {
  AnyBasePlugin,
  AnyBasePluginDefinition,
  AnyPluginBase,
  BasePluginInput,
  EditorReference,
  InferPlugins,
  InferEditorRuntimePlugins,
  InternalEditorMutationProvider,
  InternalInstalledSchemaMutationProvider,
  InternalBaseEditorWithInstalledPlugins,
  MergeInstalledPluginDefinitions,
  PluginReference,
} from '../../lib';
import type { CoreEditorApi } from '../../lib/editor/coreEditorCapabilityDefinition.internal';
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
> = Omit<
  InternalBaseEditorWithInstalledPlugins<
    V,
    D,
    S,
    readonly [...TRuntimePlugins, ReactApiRuntimePlugin]
  >,
  'plugin'
>;

type PortalFor<TPlugin, S> = TPlugin extends unknown
  ? [InternalPluginDefinitionOf<TPlugin>] extends [never]
    ? AnyPluginPortal
    : ResolvedPluginPortal<InternalPluginDefinitionOf<TPlugin>, S>
  : never;

type InternalPluginPortal<V extends Value, S> = {
  <TPlugin extends PluginReference>(plugin: TPlugin): PortalFor<TPlugin, S>;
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

type MergeEditorRuntimePlugins<D> = MergeInstalledPluginDefinitions<
  InstalledRuntimeCorePlugin,
  D
>;

type MergePlateEditorSchemaPlugins<D> = MergeInstalledPluginDefinitions<
  PlateInstalledSchemaCorePlugin,
  D
>;

/**
 * Lower a configured plugin input into the installed Plate graph.
 *
 * @internal
 */
export type InferEditorPlugins<TPlugins> =
  NormalizePluginInput<TPlugins>[number] extends never
    ? InstalledRuntimeCorePlugin
    : MergeEditorRuntimePlugins<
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
    : MergePlateEditorSchemaPlugins<
        InferPlugins<NormalizePluginInput<TPlugins>>
      >;

export type InternalReactEditorMutationProvider<
  TPlugins,
  TRuntime,
  TSchema = undefined,
> = [GeneratedEditorMutations<TPlugins>] extends [never]
  ? InternalInstalledSchemaMutationProvider<TRuntime, TSchema>
  : InternalEditorMutationProvider<GeneratedEditorMutations<TPlugins>>;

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
> = InternalReactEditorBase<V, D, S, TRuntimePlugins> & {
  readonly api: InternalBaseEditorWithInstalledPlugins<
    V,
    D,
    S,
    TRuntimePlugins
  >['api'] &
    CoreEditorApi<V> & {
      react: ReactApi;
    };
  plugin: InternalPluginPortal<V, S>;
};

/** Editor selected by value, runtime plugins, Plate plugins, and schema. */
export type Editor<
  V extends Value = Value,
  TRuntimePlugins extends readonly unknown[] = never,
  TPlugins = never,
  TSchema = undefined,
> = [TPlugins] extends [never]
  ? InternalReactEditorWithInstalledPlugins<
      V,
      AnyBasePluginDefinition,
      AnyBasePluginDefinition,
      [TRuntimePlugins] extends [never]
        ? readonly RuntimePluginReference[]
        : TRuntimePlugins
    >
  : InferEditorPlugins<TPlugins> extends infer D
    ? InternalReactEditorWithInstalledPlugins<
        V,
        D,
        InternalReactEditorMutationProvider<TPlugins, D, TSchema>,
        [TRuntimePlugins] extends [never] ? readonly [] : TRuntimePlugins
      >
    : never;

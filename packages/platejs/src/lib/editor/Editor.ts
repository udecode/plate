import type {
  RuntimePluginPortal,
  RuntimePluginReference,
  Value,
} from '../../facade';
import type {
  AnyBasePlugin,
  AnyBasePluginPortal,
  AnyPluginBase,
  InternalBasePluginPortal,
} from '../plugin/BasePlugin';
import type {
  AnyBasePluginDefinition,
  PluginPortalContext,
  PluginReference,
} from '../plugin/PluginDefinition';
import type { InternalPluginDefinitionOf } from '../plugin/pluginDefinitionLookup.internal';
import type { CorePlugins } from '../plugins/getCorePlugins.internal';
import type { SpecializePluginApi } from './conversionApiSpecialization.internal';
import type {
  BasePluginInput,
  DisabledExplicitNames,
  DisabledOptionalCoreNames,
  ExcludeInstalledNames,
  InternalEditorWithInstalledPluginDefinitions,
  EditorWithPlugins,
  InferEditorRuntimePlugins,
  InternalInstalledSchemaMutationProvider,
  MergeInstalledPluginDefinitions,
} from './pluginRuntimeTypes';

export type {
  BasePluginInput,
  InferPlugins,
  InferEditorRuntimePlugins,
  InferRuntimePlugins,
  MergeInstalledPluginDefinitions,
} from './pluginRuntimeTypes';

declare const plateEditorReference: unique symbol;

/** Nominal identity shared by every Plate editor specialization. */
export type EditorReference = Readonly<{
  [plateEditorReference]: true;
}>;

type PluginEditorUser = {
  /**
   * The user this editor writes and comments as, fixed for its life: the
   * `createEditor` `userId`, or the local user, `'local'`, without one.
   */
  readonly userId: string;
};

type BasePortalFor<P, S, V extends Value> = P extends unknown
  ? [InternalPluginDefinitionOf<P>] extends [never]
    ? AnyBasePluginPortal
    : InternalBasePluginPortal<
        InternalPluginDefinitionOf<P>,
        S,
        SpecializePluginApi<
          PluginPortalContext<InternalPluginDefinitionOf<P>>['api'],
          V
        >
      >
  : never;

type GetBasePluginPortal<V extends Value, S> = {
  <P extends PluginReference>(plugin: P): BasePortalFor<P, S, V>;
  (
    plugin: AnyBasePlugin | AnyPluginBase | PluginReference
  ): AnyBasePluginPortal;
  <const TPlugin extends RuntimePluginReference>(
    plugin: TPlugin
  ): RuntimePluginPortal<TPlugin, V>;
};

type PluginRuntime<V extends Value, S> = {
  plugin: GetBasePluginPortal<V, S>;
};

type NormalizeBasePluginInput<TPlugins> =
  TPlugins extends readonly BasePluginInput[]
    ? TPlugins
    : TPlugins extends BasePluginInput
      ? readonly [TPlugins]
      : readonly [];

export type InferBaseEditorPlugins<TPlugins> = MergeInstalledPluginDefinitions<
  ExcludeInstalledNames<
    InferEditorRuntimePlugins<CorePlugins>,
    DisabledExplicitNames<NormalizeBasePluginInput<TPlugins>>
  >,
  InferEditorRuntimePlugins<NormalizeBasePluginInput<TPlugins>>
>;

export type InternalBaseEditorMutationProvider<
  _TPlugins,
  TRuntime,
  TSchema = undefined,
> = InternalInstalledSchemaMutationProvider<TRuntime, TSchema>;

/**
 * Base runtime projected from one authored plugin definition.
 *
 * @internal
 */
export type InternalBaseEditorWithPlugins<
  V extends Value,
  P extends AnyBasePluginDefinition,
> = Omit<EditorWithPlugins<V, P>, 'plugin'> &
  PluginEditorUser &
  PluginRuntime<V, P> &
  EditorReference;

type ResolvedBaseEditorDefinitions<TPlugins> = [TPlugins] extends [never]
  ? AnyBasePluginDefinition
  : InferBaseEditorPlugins<TPlugins>;

type ResolvedBaseEditorMutationProvider<TPlugins, D, TSchema> = [
  TPlugins,
] extends [never]
  ? AnyBasePluginDefinition
  : InternalBaseEditorMutationProvider<TPlugins, D, TSchema>;

type ResolvedBaseRuntimePlugins<
  TPlugins,
  TRuntimePlugins extends readonly unknown[],
> = [TRuntimePlugins] extends [never]
  ? [TPlugins] extends [never]
    ? readonly RuntimePluginReference[]
    : readonly []
  : TRuntimePlugins;

type ResolvedBaseExcludedCore<TPlugins> = [TPlugins] extends [never]
  ? never
  : DisabledOptionalCoreNames<NormalizeBasePluginInput<TPlugins>>;

type BaseEditorBody<
  V extends Value,
  TRuntimePlugins extends readonly unknown[],
  TPlugins,
  TSchema,
  D = ResolvedBaseEditorDefinitions<TPlugins>,
  S = ResolvedBaseEditorMutationProvider<TPlugins, D, TSchema>,
> = Omit<
  InternalEditorWithInstalledPluginDefinitions<
    V,
    D,
    S,
    ResolvedBaseRuntimePlugins<TPlugins, TRuntimePlugins>,
    ResolvedBaseExcludedCore<TPlugins>
  >,
  'plugin'
> &
  PluginRuntime<V, S> &
  EditorReference;

/** Editor selected by value, runtime plugins, Plate plugins, and schema. */
export interface Editor<
  V extends Value = Value,
  TRuntimePlugins extends readonly unknown[] = never,
  TPlugins = never,
  TSchema = undefined,
> extends BaseEditorBody<V, TRuntimePlugins, TPlugins, TSchema> {
  /**
   * The user this editor writes and comments as, fixed for its life: the
   * `createEditor` `userId`, or the local user, `'local'`, without one.
   */
  readonly userId: string;
}

/**
 * Editor whose plugin definition union is already lowered.
 *
 * @internal
 */
export type InternalBaseEditorWithInstalledPlugins<
  V extends Value,
  D,
  S = D,
  TRuntimePlugins extends readonly unknown[] = readonly [],
  TExcludedCore extends PropertyKey = never,
> = Omit<
  InternalEditorWithInstalledPluginDefinitions<
    V,
    D,
    S,
    TRuntimePlugins,
    TExcludedCore
  >,
  'plugin'
> &
  PluginEditorUser &
  PluginRuntime<V, S> &
  EditorReference;

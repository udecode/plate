import {
  isRuntimePlugin,
  type RuntimePluginReference,
  setPluginPortalFactory,
} from '../../facade';
import {
  brandPluginDescriptor,
  freezePluginDescriptorValue,
  getPluginDescriptorMetadata,
  getPluginSchemaFamily,
  isConfiguredPluginDescriptor,
  isNominalPluginDescriptor,
  isLazyApiSafePlugin,
  markLazyApiSafePlugin,
  setPluginDescriptorMetadata,
} from '../../internal/utils/mergePlugins';
import type {
  AnyBasePlugin,
  AnyBasePluginDefinition,
  ConfiguredPluginDescriptor,
  PluginReference,
} from '../../lib';
import { assertNoPrepareDocument } from '../../lib/plugin/assertNoPrepareDocument.internal';
import { createPlatePluginPortal } from '../../lib/plugin/createPluginContext.internal';
import {
  assertAllowedPluginKeys,
  PLATE_PLUGIN_EXTEND_KEYS,
} from '../../lib/plugin/defineBasePlugin.internal';
import type { PluginDefinitionWitness } from '../../lib/plugin/PluginDefinition';
import type { InternalPluginDefinitionOf } from '../../lib/plugin/pluginDefinitionLookup.internal';
import type { MergePluginDefinitions } from '../../lib/plugin/pluginDefinitionMerge.internal';
import type {
  ConfiguredPlugin,
  Plugin,
  PluginContext,
  PluginDefinitionInput,
  PluginExtendInput,
} from './PlatePlugin';
import type { NormalizePluginInput } from './platePluginCompiler.internal';

type AdapterContribution<C extends AnyBasePluginDefinition> = Exclude<
  PluginExtendInput<C>,
  RuntimePluginReference | ((...args: never[]) => unknown)
>;

type BasePluginAdapterSource = PluginReference &
  Pick<AnyBasePlugin, 'configure' | 'extend'>;

type BasePluginDefinitionOf<TPlugin extends BasePluginAdapterSource> =
  InternalPluginDefinitionOf<TPlugin> extends infer C extends
    AnyBasePluginDefinition
    ? C
    : never;

type AdapterObject<C extends AnyBasePluginDefinition> = AdapterContribution<C> &
  Pick<PluginDefinitionInput<C>, 'component' | 'dependencies'>;

type AdapterObjectWithoutDependencies<C extends AnyBasePluginDefinition> = Omit<
  AdapterObject<C>,
  'dependencies'
>;

type AdapterInput<C extends AnyBasePluginDefinition> =
  | AdapterObject<C>
  | ((
      context: PluginContext<C>
    ) => Exclude<PluginExtendInput<C>, (...args: never[]) => unknown>);

type AdapterResult<TInput> = TInput extends (...args: never[]) => infer TResult
  ? TResult
  : TInput;

type NormalizePluginAdapterInput<
  TInput,
  TFallbackName extends string,
> = NormalizePluginInput<TInput, TFallbackName>;

type NormalizePluginAdapterWithDependencies<
  TInput,
  TFallbackName extends string,
  TDependencies extends ReadonlyArray<RuntimePluginReference | PluginReference>,
> = NormalizePluginInput<
  Omit<TInput, 'dependencies'> & Readonly<{ dependencies: TDependencies }>,
  TFallbackName
>;

type DependencyName<T> =
  T extends Readonly<{ name: infer TName extends string }>
    ? string extends TName
      ? never
      : TName
    : never;

type FilterReplacedDependencies<
  TBase extends readonly unknown[],
  TReplacedNames extends string,
> = [TReplacedNames] extends [never]
  ? TBase
  : number extends TBase['length']
    ? ReadonlyArray<Exclude<TBase[number], Readonly<{ name: TReplacedNames }>>>
    : TBase extends readonly [infer THead, ...infer TTail]
      ? [DependencyName<THead>] extends [never]
        ? readonly [THead, ...FilterReplacedDependencies<TTail, TReplacedNames>]
        : DependencyName<THead> extends TReplacedNames
          ? FilterReplacedDependencies<TTail, TReplacedNames>
          : readonly [
              THead,
              ...FilterReplacedDependencies<TTail, TReplacedNames>,
            ]
      : readonly [];

type MergeAdapterDependencies<
  C extends AnyBasePluginDefinition,
  TAdapterDependencies extends ReadonlyArray<
    RuntimePluginReference | PluginReference
  >,
> =
  C extends Readonly<{
    dependencies: infer TBaseDependencies extends readonly unknown[];
  }>
    ? readonly [
        ...FilterReplacedDependencies<
          TBaseDependencies,
          DependencyName<TAdapterDependencies[number]>
        >,
        ...TAdapterDependencies,
      ]
    : TAdapterDependencies;

type AdaptedBasePluginDefinition<
  C extends AnyBasePluginDefinition,
  TNormalized,
> = Omit<
  MergePluginDefinitions<C, TNormalized, TNormalized>,
  'dependencies' | 'name'
> &
  Readonly<{ name: C['name'] }> &
  (TNormalized extends {
    dependencies: infer TDependencies extends ReadonlyArray<
      RuntimePluginReference | PluginReference
    >;
  }
    ? Readonly<{
        dependencies: MergeAdapterDependencies<C, TDependencies>;
      }>
    : 'dependencies' extends keyof C
      ? Pick<C, 'dependencies'>
      : Readonly<Record<never, never>>);

/**
 * Exact Plate result of adapting one Base descriptor.
 *
 * @internal
 */
export type InternalReactPluginAdapterResult<
  TBasePlugin extends BasePluginAdapterSource,
  TAdapter,
> = Plugin<
  AdaptedBasePluginDefinition<
    BasePluginDefinitionOf<TBasePlugin>,
    NormalizePluginAdapterInput<
      AdapterResult<TAdapter>,
      BasePluginDefinitionOf<TBasePlugin>['name']
    >
  >
>;

type PluginRecord = Record<PropertyKey, unknown>;

const TO_REACT_PLUGIN_KEYS: ReadonlySet<string> = new Set([
  ...PLATE_PLUGIN_EXTEND_KEYS,
  'component',
  'dependencies',
]);

const isRawPliteDescriptor = (value: unknown) =>
  isRuntimePlugin(value) && !isNominalPluginDescriptor(value);

const isObjectRecord = (value: unknown): value is PluginRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRuntimeBasePlugin = (value: unknown): value is AnyBasePlugin =>
  isNominalPluginDescriptor(value) &&
  typeof Reflect.get(value, 'configure') === 'function' &&
  typeof Reflect.get(value, 'extend') === 'function';

const assertAdapterObject = (value: PluginRecord) => {
  assertNoPrepareDocument(value);
  for (const field of ['name', 'schema', 'type'] as const) {
    if (Object.hasOwn(value, field)) {
      throw new Error(
        `toReactPlugin() cannot define \`${field}\`; declare model identity on the Base plugin.`
      );
    }
  }
  if (Object.hasOwn(value, 'api') && typeof value.api !== 'function') {
    throw new Error('Plate plugin `api` must be a factory.');
  }
  assertAllowedPluginKeys(value, TO_REACT_PLUGIN_KEYS, 'toReactPlugin()');
};

const assertPlateExtendObject = (value: PluginRecord) => {
  if (Object.hasOwn(value, 'component')) {
    throw new Error(
      'Plate plugin .extend() cannot define `component`; bind it in definePlugin(), toReactPlugin(), or terminal .configure().'
    );
  }
  if (Object.hasOwn(value, 'api') && typeof value.api !== 'function') {
    throw new Error('Plate plugin `api` must be a factory.');
  }
};

type PlateBinding = Readonly<{
  component?: unknown;
  dependencies?: readonly unknown[];
}>;

const mergeAdapterDependencies = (
  baseDependencies: readonly unknown[] | undefined,
  adapterDependencies: readonly unknown[]
): readonly unknown[] => {
  if (!baseDependencies?.length) {
    return Object.freeze([...adapterDependencies]);
  }

  const adapterSet = new Set<unknown>(adapterDependencies);
  const adapterFamilies = new Set<object>();

  for (const dependency of adapterDependencies) {
    if (typeof dependency === 'object' && dependency !== null) {
      const family = getPluginSchemaFamily(dependency);

      if (family) adapterFamilies.add(family);
    }
  }

  const preserved = baseDependencies.filter((dependency) => {
    if (adapterSet.has(dependency)) return false;
    if (typeof dependency === 'object' && dependency !== null) {
      const family = getPluginSchemaFamily(dependency);

      if (family && adapterFamilies.has(family)) return false;
    }

    return true;
  });

  return Object.freeze([...preserved, ...adapterDependencies]);
};

const prepareAdapterObject = (
  value: PluginRecord,
  baseDependencies: readonly unknown[] | undefined
): Readonly<{ binding: PlateBinding; contribution: PluginRecord }> => {
  assertAdapterObject(value);
  const { component, dependencies, ...contribution } = value;

  return {
    binding: {
      ...(Object.hasOwn(value, 'component') ? { component } : {}),
      ...(dependencies === undefined
        ? {}
        : {
            dependencies: mergeAdapterDependencies(
              baseDependencies,
              dependencies as readonly unknown[]
            ),
          }),
    },
    contribution,
  };
};

const callBaseMethod = (
  basePlugin: AnyBasePlugin,
  method: 'configure' | 'extend',
  input: unknown
) => {
  const baseMethod = Reflect.get(basePlugin, method);

  if (typeof baseMethod !== 'function') {
    throw new TypeError(`Plate plugin method "${method}" is not callable.`);
  }

  return Reflect.apply(baseMethod, basePlugin, [input]) as AnyBasePlugin;
};

const wrapPlatePlugin = (
  basePlugin: AnyBasePlugin,
  binding: PlateBinding = {},
  sourcePlugin?: AnyBasePlugin,
  configuredFrom?: AnyBasePlugin
): AnyBasePlugin => {
  const plugin = brandPluginDescriptor(
    { ...basePlugin, ...binding },
    basePlugin
  ) as AnyBasePlugin;

  if (isLazyApiSafePlugin(basePlugin)) {
    markLazyApiSafePlugin(plugin);
  }

  if (sourcePlugin) {
    const metadata = getPluginDescriptorMetadata(plugin);

    setPluginDescriptorMetadata(plugin, {
      ...metadata,
      ...(configuredFrom ? { baseDescriptor: configuredFrom } : {}),
      sourceReferences: Object.freeze([
        ...metadata.sourceReferences,
        sourcePlugin,
      ]),
    });
  }

  Reflect.set(plugin, 'configure', (input: unknown) => {
    const normalizedInput =
      typeof input === 'function'
        ? (context: unknown) => {
            const configuration = Reflect.apply(input, undefined, [context]);

            if (!isObjectRecord(configuration)) {
              throw new Error(
                'Plate plugin .configure() callbacks must return an object.'
              );
            }

            return configuration;
          }
        : (() => {
            if (!isObjectRecord(input)) {
              throw new Error(
                'Plate plugin .configure() values must be objects.'
              );
            }

            return input;
          })();
    const nextBasePlugin = callBaseMethod(
      basePlugin,
      'configure',
      normalizedInput
    );

    return wrapPlatePlugin(nextBasePlugin, binding, plugin, plugin);
  });

  Reflect.set(plugin, 'extend', (input: unknown) => {
    const normalizedInput =
      typeof input === 'function'
        ? (context: unknown) => {
            const contribution = Reflect.apply(input, undefined, [context]);

            if (!isObjectRecord(contribution)) {
              throw new Error(
                'Plate plugin .extend() callbacks must return an object.'
              );
            }

            if (!isRawPliteDescriptor(contribution)) {
              assertPlateExtendObject(contribution);
            }

            return contribution;
          }
        : (() => {
            if (!isObjectRecord(input)) return input;
            if (!isRawPliteDescriptor(input)) {
              assertPlateExtendObject(input);
            }

            return input;
          })();
    const nextBasePlugin = callBaseMethod(
      basePlugin,
      'extend',
      normalizedInput
    );

    return wrapPlatePlugin(nextBasePlugin, binding, plugin);
  });

  Object.freeze(plugin);
  setPluginPortalFactory(plugin, createPlatePluginPortal);

  return plugin;
};

const toReactPluginRuntime = (
  basePlugin: unknown,
  adapter?: unknown
): AnyBasePlugin => {
  if (!isRuntimeBasePlugin(basePlugin)) {
    throw new Error(
      'toReactPlugin requires a descriptor created by definePlugin.'
    );
  }
  if (adapter === undefined) return wrapPlatePlugin(basePlugin);

  if (isConfiguredPluginDescriptor(basePlugin)) {
    throw new Error(
      `Plate plugin "${basePlugin.name}" is already configured and cannot be extended.`
    );
  }

  if (typeof adapter === 'function') {
    return wrapPlatePlugin(callBaseMethod(basePlugin, 'extend', adapter));
  }
  if (!isObjectRecord(adapter)) {
    throw new Error('Plate plugin adapter values must be objects.');
  }

  const baseDependencies = Array.isArray(
    Reflect.get(basePlugin, 'dependencies')
  )
    ? (Reflect.get(basePlugin, 'dependencies') as readonly unknown[])
    : undefined;
  const { binding, contribution } = prepareAdapterObject(
    adapter,
    baseDependencies
  );
  const extendedBasePlugin =
    Reflect.ownKeys(contribution).length === 0
      ? basePlugin
      : callBaseMethod(
          basePlugin,
          'extend',
          freezePluginDescriptorValue(contribution)
        );

  return wrapPlatePlugin(extendedBasePlugin, binding);
};

/**
 * Lift one semantic Base descriptor into the React layer.
 *
 * The returned value remains the same single Base plugin descriptor;
 * this adapter only adds React authoring context and component binding.
 */
export function toReactPlugin<const C extends AnyBasePluginDefinition>(
  basePlugin: BasePluginAdapterSource &
    PluginDefinitionWitness<C> &
    ConfiguredPluginDescriptor
): ConfiguredPlugin<C>;

export function toReactPlugin<const C extends AnyBasePluginDefinition>(
  basePlugin: BasePluginAdapterSource & PluginDefinitionWitness<C>
): Plugin<C>;

export function toReactPlugin<
  const TBasePlugin extends BasePluginAdapterSource,
  const TDependencies extends ReadonlyArray<
    RuntimePluginReference | PluginReference
  >,
  const TAdapter extends AdapterObjectWithoutDependencies<
    NoInfer<BasePluginDefinitionOf<TBasePlugin>>
  >,
>(
  basePlugin: TBasePlugin &
    (TBasePlugin extends ConfiguredPluginDescriptor ? never : unknown),
  adapter: TAdapter & Readonly<{ dependencies: TDependencies }>
): Plugin<
  AdaptedBasePluginDefinition<
    BasePluginDefinitionOf<TBasePlugin>,
    NormalizePluginAdapterWithDependencies<
      AdapterResult<TAdapter>,
      BasePluginDefinitionOf<TBasePlugin>['name'],
      TDependencies
    >
  >
>;

export function toReactPlugin<
  const TBasePlugin extends BasePluginAdapterSource,
  const TAdapter extends AdapterInput<
    NoInfer<BasePluginDefinitionOf<TBasePlugin>>
  >,
>(
  basePlugin: TBasePlugin &
    (TBasePlugin extends ConfiguredPluginDescriptor ? never : unknown),
  adapter: TAdapter
): Plugin<
  AdaptedBasePluginDefinition<
    BasePluginDefinitionOf<TBasePlugin>,
    NormalizePluginAdapterInput<
      AdapterResult<TAdapter>,
      BasePluginDefinitionOf<TBasePlugin>['name']
    >
  >
>;

export function toReactPlugin(basePlugin: unknown, adapter?: unknown): unknown {
  return toReactPluginRuntime(basePlugin, adapter);
}

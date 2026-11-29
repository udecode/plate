import {
  freezePluginDescriptorValue,
  isConfiguredPluginDescriptor,
  isNominalPluginDescriptor,
} from '../../internal/utils/mergePlugins';
import type { AnyBasePluginDefinition } from './PluginDefinition';
import type { InternalPluginDefinitionOf } from './pluginDefinitionLookup.internal';

export interface PluginFactoryTypeLambda {
  readonly input: object;
  readonly output: object;
}

export type ApplyPluginFactory<
  TType extends PluginFactoryTypeLambda,
  TInput extends TType['input'],
> = (TType & Readonly<{ input: TInput }>)['output'];

export type PluginFactoryDefinition<
  TType extends PluginFactoryTypeLambda,
  TInput extends TType['input'],
> =
  InternalPluginDefinitionOf<ApplyPluginFactory<TType, TInput>> extends infer C
    ? C extends AnyBasePluginDefinition
      ? C
      : never
    : never;

export type RequireDefined<TInput, TKey extends keyof TInput> = Omit<
  TInput,
  TKey
> & {
  readonly [K in TKey]-?: NonNullable<TInput[K]>;
};

export type RuntimePluginFactorySource = (input: never) => unknown;
export type RuntimePluginFactoryStage = object | ((context: unknown) => object);

export type RuntimePluginFactory = Readonly<{
  create: (input: object) => object;
  map: (stage: RuntimePluginFactoryStage) => RuntimePluginFactory;
  require: (
    key: PropertyKey,
    ...keys: readonly PropertyKey[]
  ) => RuntimePluginFactory;
}>;

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

const isPluginFactoryOutput = (value: unknown): value is object =>
  isNominalPluginDescriptor(value) &&
  !isConfiguredPluginDescriptor(value) &&
  typeof Reflect.get(value, 'extend') === 'function' &&
  typeof Reflect.get(value, 'configure') === 'function';

export const createPluginFactoryRuntime = (
  source: RuntimePluginFactorySource,
  requiredKeys: readonly PropertyKey[] = [],
  stages: readonly RuntimePluginFactoryStage[] = []
): RuntimePluginFactory => {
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

      if (!isPluginFactoryOutput(created)) {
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

        if (!isPluginFactoryOutput(next)) {
          throw new TypeError(
            'Plugin factory mapping must create a descriptor.'
          );
        }
        plugin = next;
      }

      return plugin;
    },
    map(stage: RuntimePluginFactoryStage) {
      if (typeof stage !== 'function' && !isObject(stage)) {
        throw new TypeError('Plugin factory .map() requires an author stage.');
      }

      const capturedStage =
        typeof stage === 'function'
          ? stage
          : freezePluginDescriptorValue(stage);

      return createPluginFactoryRuntime(source, capturedRequiredKeys, [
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

      return createPluginFactoryRuntime(
        source,
        [...capturedRequiredKeys, key, ...keys],
        capturedStages
      );
    },
  });
};

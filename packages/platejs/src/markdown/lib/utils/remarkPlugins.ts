import type { Pluggable, Plugin, Settings } from 'unified';

import type { NormalizePluginState } from '../../../lib/plugin/PluginDefinition';
import { MarkdownPluginConfigurationError } from '../internal/markdownDiagnostics';
import type {
  MarkdownSyncPluggable,
  MarkdownSyncPlugin,
  MarkdownSyncTransformer,
} from '../types';

type MaterializableUnsafe = NormalizePluginState<
  NonNullable<Settings['unsafe']>[number]
>;
type MaterializableSettings = Omit<Settings, 'join' | 'unsafe'> &
  Readonly<{
    join?: ReadonlyArray<NonNullable<Settings['join']>[number]> | null;
    unsafe?: readonly MaterializableUnsafe[] | null;
  }>;

export type MaterializedRemarkUnsafe = NonNullable<Settings['unsafe']>[number];

export type MaterializedRemarkPlugins = Readonly<{
  localPlugins: ReadonlySet<MarkdownSyncPlugin>;
  parsePlugins: Pluggable[];
  serializePlugins: Pluggable[];
  serializeUnsafe: readonly MaterializedRemarkUnsafe[];
}>;

const materializeConstructs = (
  constructs: MaterializableUnsafe['inConstruct']
) =>
  typeof constructs === 'string' || constructs == null
    ? constructs
    : [...constructs];

const materializeUnsafeEntry = ({
  _compiled,
  inConstruct,
  notInConstruct,
  ...entry
}: MaterializableUnsafe): MaterializedRemarkUnsafe => ({
  ...entry,
  ...(inConstruct !== undefined
    ? { inConstruct: materializeConstructs(inConstruct) }
    : {}),
  ...(notInConstruct !== undefined
    ? { notInConstruct: materializeConstructs(notInConstruct) }
    : {}),
});

export const materializeMarkdownSettings = ({
  join,
  unsafe,
  ...rest
}: MaterializableSettings): Settings => ({
  ...rest,
  ...(join !== undefined ? { join: join ? [...join] : join } : {}),
  ...(unsafe !== undefined
    ? {
        unsafe: unsafe ? unsafe.map(materializeUnsafeEntry) : unsafe,
      }
    : {}),
});

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'then') === 'function';

type MarkdownPluginBoundary = (
  this: Parameters<MarkdownSyncPlugin['apply']>[0],
  ...parameters: unknown[]
) => MarkdownSyncTransformer | void;

type MarkdownTransformerBoundary = (
  tree: Parameters<MarkdownSyncTransformer>[0],
  file: Parameters<MarkdownSyncTransformer>[1]
) => ReturnType<MarkdownSyncTransformer>;

type RemarkTransformerObserver = (
  plugin: MarkdownSyncPlugin,
  parameters: readonly unknown[],
  transformer: MarkdownSyncTransformer
) => void;

let activeTransformerObserver: RemarkTransformerObserver | null = null;

export const withRemarkTransformerObserver = <T>(
  observer: RemarkTransformerObserver,
  run: () => T
): T => {
  const previous = activeTransformerObserver;

  activeTransformerObserver = observer;
  try {
    return run();
  } finally {
    activeTransformerObserver = previous;
  }
};

const wrapSyncPlugin = (plugin: MarkdownSyncPlugin, index: number): Plugin => {
  const syncPlugin: Plugin = function syncPlugin(...parameters: unknown[]) {
    const transformer = (plugin as MarkdownPluginBoundary).apply(
      this,
      parameters
    );

    if (isThenable(transformer)) {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin at index ${index} returned a thenable attacher result.`
      );
    }
    if (transformer === undefined) return undefined;
    if (typeof transformer !== 'function') {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin at index ${index} must return a synchronous transformer or undefined.`
      );
    }
    if (transformer.length >= 3) {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin at index ${index} returned a callback-style transformer. Only synchronous transformers are supported.`
      );
    }

    activeTransformerObserver?.(plugin, parameters, transformer);

    const wrappedTransformer = (tree: unknown, file: unknown) => {
      const result = (transformer as MarkdownTransformerBoundary)(
        tree as Parameters<MarkdownSyncTransformer>[0],
        file as Parameters<MarkdownSyncTransformer>[1]
      );

      if (isThenable(result)) {
        throw new MarkdownPluginConfigurationError(
          `Markdown remark plugin at index ${index} returned a thenable transformer result.`
        );
      }

      return result;
    };

    return wrappedTransformer;
  };

  return syncPlugin;
};

const VALID_PHASES = new Set(['both', 'parse', 'serialize']);
const VALID_DESCRIPTOR_KEYS = new Set(['local', 'phase', 'plugin', 'unsafe']);

type ParsedPluginEntry = Readonly<{
  disabled: boolean;
  local: boolean;
  parameters: readonly unknown[];
  phase: 'both' | 'parse' | 'serialize';
  plugin: MarkdownSyncPlugin;
  unsafe: readonly MaterializedRemarkUnsafe[];
}>;

const parseRawPluggable = (
  value: unknown,
  index: number
): Readonly<{
  disabled: boolean;
  parameters: readonly unknown[];
  plugin: MarkdownSyncPlugin;
}> => {
  if (typeof value === 'function') {
    return {
      disabled: false,
      parameters: [],
      plugin: value as MarkdownSyncPlugin,
    };
  }
  if (!Array.isArray(value) || typeof value[0] !== 'function') {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin at index ${index} must be a function, plugin tuple, or descriptor object.`
    );
  }
  const [plugin, ...parameters] = value as unknown[];

  return {
    disabled: parameters[0] === false,
    parameters,
    plugin: plugin as MarkdownSyncPlugin,
  };
};

const parseEntry = (value: unknown, index: number): ParsedPluginEntry => {
  if (typeof value === 'function' || Array.isArray(value)) {
    const raw = parseRawPluggable(value, index);

    return {
      ...raw,
      local: false,
      phase: 'both',
      unsafe: [],
    };
  }

  if (typeof value !== 'object' || value === null) {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin at index ${index} must be a function, plugin tuple, or descriptor object.`
    );
  }

  const descriptor = value as Record<string, unknown>;

  for (const key of Object.keys(descriptor)) {
    if (!VALID_DESCRIPTOR_KEYS.has(key)) {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin descriptor at index ${index} has unknown option "${key}".`
      );
    }
  }

  const raw = parseRawPluggable(descriptor.plugin, index);

  if (descriptor.local !== undefined && typeof descriptor.local !== 'boolean') {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin descriptor at index ${index} must set boolean "local".`
    );
  }

  const phase = descriptor.phase === undefined ? 'both' : descriptor.phase;

  if (typeof phase !== 'string' || !VALID_PHASES.has(phase)) {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin descriptor at index ${index} must set "phase" to "both", "parse", or "serialize".`
    );
  }

  if (descriptor.unsafe !== undefined && !Array.isArray(descriptor.unsafe)) {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin descriptor at index ${index} must set "unsafe" to an array.`
    );
  }

  const unsafe: MaterializedRemarkUnsafe[] = [];

  if (descriptor.unsafe !== undefined) {
    for (const pattern of descriptor.unsafe) {
      if (
        typeof pattern !== 'object' ||
        pattern === null ||
        Array.isArray(pattern)
      ) {
        throw new MarkdownPluginConfigurationError(
          `Markdown remark plugin descriptor at index ${index} has an invalid "unsafe" pattern.`
        );
      }
      const record = pattern as Record<string, unknown>;

      if (
        typeof record.character !== 'string' ||
        record.character.length === 0
      ) {
        throw new MarkdownPluginConfigurationError(
          `Markdown remark plugin descriptor at index ${index} requires a non-empty string "character" on every "unsafe" pattern.`
        );
      }
      for (const field of ['before', 'after'] as const) {
        const expr = record[field];

        if (expr === undefined) continue;
        if (typeof expr !== 'string') {
          throw new MarkdownPluginConfigurationError(
            `Markdown remark plugin descriptor at index ${index} must set string "${field}" on "unsafe" patterns.`
          );
        }
        try {
          // Trial-compile so invalid regex syntax fails upfront with MarkdownPluginConfigurationError.
          const compiled = new RegExp(expr);

          void compiled;
        } catch {
          throw new MarkdownPluginConfigurationError(
            `Markdown remark plugin descriptor at index ${index} has an invalid "${field}" regular expression.`
          );
        }
      }
      unsafe.push(materializeUnsafeEntry(pattern as MaterializableUnsafe));
    }
  }

  return {
    ...raw,
    local: descriptor.local ?? false,
    phase: phase as 'both' | 'parse' | 'serialize',
    unsafe,
  };
};

export const materializeRemarkPlugins = (
  plugins: ReadonlyArray<NormalizePluginState<MarkdownSyncPluggable>>
): MaterializedRemarkPlugins => {
  const wrappers = new Map<MarkdownSyncPlugin, Plugin>();
  const localByPlugin = new Map<MarkdownSyncPlugin, boolean>();
  const unsafeByPlugin = new Map<
    MarkdownSyncPlugin,
    MaterializedRemarkUnsafe[]
  >();
  const parsePlugins: Pluggable[] = [];
  const serializePlugins: Pluggable[] = [];

  const getWrapped = (plugin: MarkdownSyncPlugin, index: number): Plugin => {
    let wrapped = wrappers.get(plugin);

    if (!wrapped) {
      wrapped = wrapSyncPlugin(plugin, index);
      wrappers.set(plugin, wrapped);
    }

    return wrapped;
  };

  plugins.forEach((entry, index) => {
    const parsed = parseEntry(entry, index);
    const wrapped = getWrapped(parsed.plugin, index);
    const pluggable: Pluggable =
      parsed.parameters.length > 0
        ? ([wrapped, ...parsed.parameters] as Pluggable)
        : wrapped;

    if (parsed.phase === 'both' || parsed.phase === 'parse') {
      parsePlugins.push(pluggable);
      if (!parsed.disabled) {
        localByPlugin.set(parsed.plugin, parsed.local);
      }
    }
    if (parsed.phase === 'both' || parsed.phase === 'serialize') {
      serializePlugins.push(pluggable);
    }
    if (parsed.disabled) {
      unsafeByPlugin.delete(parsed.plugin);
    } else if (parsed.unsafe.length > 0) {
      const existing = unsafeByPlugin.get(parsed.plugin);

      if (existing) {
        existing.push(...parsed.unsafe);
      } else {
        unsafeByPlugin.set(parsed.plugin, [...parsed.unsafe]);
      }
    }
  });

  const localPlugins = new Set<MarkdownSyncPlugin>();

  for (const [plugin, isLocal] of localByPlugin) {
    if (isLocal) localPlugins.add(plugin);
  }

  const serializeUnsafe: MaterializedRemarkUnsafe[] = [];

  for (const patterns of unsafeByPlugin.values()) {
    serializeUnsafe.push(...patterns);
  }

  return {
    localPlugins,
    parsePlugins,
    serializePlugins,
    serializeUnsafe,
  };
};

import {
  type Editor,
  type PluginFormatRegistry,
  type RootKey,
  sameValue,
} from '../../../core';
import {
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../interchange/conversion-laws';
import type { MarkdownPluginState } from '../MarkdownPlugin';
import type {
  EditorDocumentValue,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
} from '../types';
import {
  type MaterializedRemarkPlugins,
  materializeMarkdownSettings,
  materializeRemarkPlugins,
} from '../utils/remarkPlugins';
import type {
  DeserializeMdContext,
  MarkdownConversionContext,
  SerializeMdContext,
} from './conversionTypes';
import {
  createMarkdownModelLocator,
  createMarkdownSourceLocation,
  MarkdownDiagnostics,
} from './markdownDiagnostics';
import {
  buildMarkdownHostFromEditor,
  type CompiledMarkdownHost,
  type MarkdownHostState,
} from './markdownHost';
import {
  type CompiledMarkdownMappings,
  compileMarkdownMappingsFromHost,
} from './markdownMappings';

export type MarkdownRuntimeState = Readonly<MarkdownPluginState>;

type MarkdownRuntimeOptions = Readonly<{
  plainMarks: readonly string[] | null;
  remarkPlugins: NonNullable<MarkdownRuntimeState['remarkPlugins']>;
  remarkStringifyOptions: NonNullable<
    MarkdownRuntimeState['remarkStringifyOptions']
  > | null;
}>;

export type MarkdownRuntime = Readonly<{
  formats: CompiledMarkdownMappings;
  options: MarkdownRuntimeOptions;
  registry: PluginFormatRegistry;
  state: MarkdownHostState;
}>;

export const createMarkdownRuntimeFromHost = (
  host: CompiledMarkdownHost,
  optionsOverride?: Partial<MarkdownRuntimeState>
): MarkdownRuntime => {
  const formats = compileMarkdownMappingsFromHost(host);
  const options: MarkdownRuntimeState = {
    plainMarks: optionsOverride?.plainMarks ?? host.markdownState.plainMarks,
    remarkPlugins: (optionsOverride?.remarkPlugins ??
      host.markdownState
        .remarkPlugins) as MarkdownRuntimeState['remarkPlugins'],
    remarkStringifyOptions:
      optionsOverride?.remarkStringifyOptions ??
      host.markdownState.remarkStringifyOptions,
  };

  return Object.freeze({
    formats,
    options: Object.freeze(options),
    registry: host.registry,
    state: host.state,
  });
};

export const buildEditorRuntime = (
  editor: Editor,
  storeGet?: () => MarkdownPluginState,
  options?: Readonly<{ fallbackMath?: boolean }>
): MarkdownRuntime => {
  const host = buildMarkdownHostFromEditor(editor, options);
  return createMarkdownRuntimeFromHost(
    host,
    storeGet ? storeGet() : (host.markdownState as MarkdownRuntimeState)
  );
};

export const withMarkdownRuntime = <T>(
  editor: Editor,
  options: MarkdownRuntimeState,
  run: (runtime: MarkdownRuntime) => T
): T => {
  const host = buildMarkdownHostFromEditor(editor);
  return run(createMarkdownRuntimeFromHost(host, options));
};

export const createConversionContext = (
  runtime: MarkdownRuntime
): MarkdownConversionContext => ({
  isBlock: (node) => runtime.state.schema.isBlock(node),
  isInline: (node) => runtime.state.schema.isInline(node),
  operation: {},
  registry: runtime.registry,
});

const sameRemarkPluginEntry = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => Object.is(item, right[index]))
    );
  }
  if (
    typeof left === 'object' &&
    left !== null &&
    typeof right === 'object' &&
    right !== null &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);

    if (
      keysA.length !== keysB.length ||
      keysA.some((key) => !Object.hasOwn(b, key))
    ) {
      return false;
    }

    return (
      Object.is(a.local, b.local) &&
      Object.is(a.phase, b.phase) &&
      sameRemarkPluginEntry(a.plugin, b.plugin) &&
      sameValue(a.unsafe, b.unsafe)
    );
  }

  return false;
};

// The editor keeps its compiled mappings while its plugins stay the same, so
// they key each cache that outlives one call. A copy clones the plugin state,
// so the remark plugins compare one by one.
export const samePlugins = (
  cached: Readonly<{ remarkPlugins: readonly unknown[] }>,
  remarkPlugins: readonly unknown[]
) =>
  cached.remarkPlugins.length === remarkPlugins.length &&
  cached.remarkPlugins.every((plugin, index) =>
    sameRemarkPluginEntry(plugin, remarkPlugins[index])
  );

const materializedPluginsCache = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{
    materialized: MaterializedRemarkPlugins;
    remarkPlugins: readonly unknown[];
  }>
>();

export const getCachedRemarkPlugins = (
  runtime: MarkdownRuntime
): MaterializedRemarkPlugins => {
  const { remarkPlugins } = runtime.options;
  const cached = materializedPluginsCache.get(runtime.formats);

  if (cached && samePlugins(cached, remarkPlugins)) return cached.materialized;
  const materialized = materializeRemarkPlugins(remarkPlugins);

  materializedPluginsCache.set(runtime.formats, {
    materialized,
    remarkPlugins,
  });

  return materialized;
};

const materializedStringifyOptionsCache = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{
    materialized: SerializeMdContext['remarkStringifyOptions'];
    raw: MarkdownRuntimeOptions['remarkStringifyOptions'];
  }>
>();

const getCachedRemarkStringifyOptions = (
  runtime: MarkdownRuntime
): SerializeMdContext['remarkStringifyOptions'] => {
  const raw = runtime.options.remarkStringifyOptions;

  if (!raw) return raw;
  const cached = materializedStringifyOptionsCache.get(runtime.formats);

  if (cached && (cached.raw === raw || sameValue(cached.raw, raw))) {
    return cached.materialized;
  }
  const materialized = materializeMarkdownSettings(raw);

  materializedStringifyOptionsCache.set(runtime.formats, {
    materialized,
    raw,
  });

  return materialized;
};

export const getMergedOptionsDeserialize = (
  runtime: MarkdownRuntime,
  options: MarkdownParsePolicy = {},
  operation: Readonly<{
    diagnostics?: MarkdownDiagnostics;
    positionsReferToSource?: boolean;
    source?: string;
    sourceOffset?: number;
    suppressEndTagRepair?: boolean;
  }> = {}
): DeserializeMdContext => {
  const diagnostics = operation.diagnostics ?? new MarkdownDiagnostics();
  const source = operation.source ?? '';
  const sourceOffset = operation.sourceOffset ?? 0;

  return {
    ...createConversionContext(runtime),
    limits: resolveTextParseLimits('Markdown', options.limits),
    lossPolicy: resolveLossPolicy(options.lossPolicy),
    mappings: runtime.formats,
    remarkPlugins: getCachedRemarkPlugins(runtime).parsePlugins,
    report: diagnostics.report,
    sourceLocation: (node) =>
      createMarkdownSourceLocation(
        node,
        source,
        operation.positionsReferToSource ?? false,
        sourceOffset
      ),
    state: runtime.state,
    suppressEndTagRepair: operation.suppressEndTagRepair,
  };
};

export const getMergedOptionsSerialize = (
  runtime: MarkdownRuntime,
  options: MarkdownSerializePolicy = {},
  documentOverride?: EditorDocumentValue,
  diagnostics = new MarkdownDiagnostics(),
  readRoots = new Set<RootKey>(),
  clipboardUnwrapTypes?: ReadonlySet<string>
): SerializeMdContext => {
  const { plainMarks } = runtime.options;
  const document = documentOverride ?? runtime.state.value();
  let locate: ReturnType<typeof createMarkdownModelLocator> | undefined;
  const plain =
    options.plainMarks ?? (plainMarks ? [...plainMarks] : plainMarks);

  return {
    ...createConversionContext(runtime),
    ...(clipboardUnwrapTypes ? { clipboardUnwrapTypes } : {}),
    document,
    lossPolicy: resolveLossPolicy(options.lossPolicy),
    mappings: runtime.formats,
    modelLocation: (node) =>
      (locate ??= createMarkdownModelLocator(document))(node),
    plainMarks: plain,
    preserveEmptyParagraphs: options.preserveEmptyParagraphs,
    readRoots,
    remarkPlugins: getCachedRemarkPlugins(runtime).parsePlugins,
    remarkStringifyOptions:
      options.remarkStringifyOptions ??
      getCachedRemarkStringifyOptions(runtime),
    report: diagnostics.report,
    spread: options.spread,
    state: runtime.state,
    value: [...document.children],
  };
};

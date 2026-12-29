import type { Editor, PluginFormatRegistry, RootKey } from '../core';
import {
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import {
  createMarkdownModelLocator,
  createMarkdownSourceLocation,
  MarkdownDiagnostics,
} from './diagnostics';
import {
  buildMarkdownHostFromEditor,
  type CompiledMarkdownHost,
  type MarkdownHostState,
} from './host';
import type {
  CompiledMarkdownMappings,
  DeserializeMdContext,
  MarkdownConversionContext,
  SerializeMdContext,
} from './mapping-types';
import { compileMarkdownMappingsFromHost } from './mappings';
import type { MarkdownPluginState } from './plugin';
import type {
  EditorDocumentValue,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
} from './types';

export type MarkdownRuntimeState = Readonly<MarkdownPluginState>;

export type MarkdownRuntime = Readonly<{
  formats: CompiledMarkdownMappings;
  options: MarkdownRuntimeState;
  registry: PluginFormatRegistry;
  state: MarkdownHostState;
}>;

export const createMarkdownRuntimeFromHost = (
  host: CompiledMarkdownHost,
  optionsOverride?: Partial<MarkdownRuntimeState>
): MarkdownRuntime => {
  const formats = compileMarkdownMappingsFromHost(host);
  const { markdownState } = host;
  const options: MarkdownRuntimeState = {
    plainMarks: optionsOverride?.plainMarks ?? markdownState.plainMarks,
    processor: optionsOverride?.processor ?? markdownState.processor,
    remarkPlugins:
      optionsOverride?.remarkPlugins ?? markdownState.remarkPlugins,
    remarkStringifyOptions:
      optionsOverride?.remarkStringifyOptions ??
      markdownState.remarkStringifyOptions,
    syntax: optionsOverride?.syntax ?? markdownState.syntax,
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
    storeGet ? storeGet() : host.markdownState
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
  mdx: runtime.options.syntax?.mdx === true,
  operation: {},
  registry: runtime.registry,
});

export const getMergedOptionsDeserialize = (
  runtime: MarkdownRuntime,
  options: MarkdownParsePolicy,
  { report }: MarkdownDiagnostics,
  source: string
): DeserializeMdContext => ({
  ...createConversionContext(runtime),
  limits: resolveTextParseLimits('Markdown', options.limits),
  lossPolicy: resolveLossPolicy(options.lossPolicy),
  mappings: runtime.formats,
  report,
  sourceLocation: (node) => createMarkdownSourceLocation(node, source),
  state: runtime.state,
});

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
    remarkStringifyOptions:
      options.remarkStringifyOptions ?? runtime.options.remarkStringifyOptions,
    report: diagnostics.report,
    spread: options.spread,
    state: runtime.state,
    value: [...document.children],
  };
};

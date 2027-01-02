import {
  type CompiledPlugins,
  createEditor,
  type DocumentJSON,
  type Editor,
  type NodeJSON,
  type Plugin,
} from 'platejs/core';

import {
  buildContractFromPlugins,
  type SchemaConfigInput,
} from './compile-schema';
import { parseJsonSchemaContract } from './diff';
import { isRecord } from './properties';
import type { CompiledPluginBinding, EditorSchemaContract } from './types';

export { diffEditorSchemaContracts } from './diff';
export { type CompiledDocumentIR, compileDocumentIR } from './ir';
export {
  computeSchemaPropertyId,
  type EditorSchemaContractIdentity,
  type SchemaPropertyKey,
  type SchemaTarget,
} from './schema-targets';
export type * from './types';

function isPluginValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isPluginValue);
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as { readonly kind?: unknown };
  return (
    rec.kind === 'plugin' || rec.kind === 'configured' || rec.kind === 'facet'
  );
}

/** Compiled editor bundle containing its plugins, schema contract, bindings, and factory. */
export interface CompiledEditorResult {
  readonly bindings: readonly CompiledPluginBinding[];
  readonly contract: EditorSchemaContract;
  readonly create: (value?: DocumentJSON | readonly NodeJSON[]) => Editor;
  readonly plugins: CompiledPlugins;
  readonly schema: EditorSchemaContract;
}

/** Checks whether a value is a nominal or configured Plate plugin descriptor. */
export function isNominalPluginDescriptor(value: unknown): boolean {
  if (isPluginValue(value)) return true;
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as {
    readonly __configured?: unknown;
    readonly configure?: unknown;
    readonly handle?: unknown;
    readonly key?: unknown;
  };
  if (typeof rec.key === 'string' && typeof rec.configure === 'function') {
    return true;
  }
  if (rec.__configured === true && isNominalPluginDescriptor(rec.handle)) {
    return true;
  }
  return false;
}

/** Extracts the compiled schema contract from a list of editor plugins. */
export function readEditorSchemaContract(
  plugins: readonly Plugin[]
): EditorSchemaContract;
/** Extracts the compiled schema contract from an editor or plugin input. */
export function readEditorSchemaContract(
  input: unknown
): EditorSchemaContract | null;
export function readEditorSchemaContract(
  input: unknown
): EditorSchemaContract | null {
  if (Array.isArray(input)) {
    return buildContractFromPlugins(input as readonly Plugin[]).contract;
  }
  return parseJsonSchemaContract(input);
}

/** Compiles a plugin list and optional initial value into a reusable editor factory. */
export function compileEditor(
  plugins: readonly Plugin[],
  initialValue?: DocumentJSON | readonly NodeJSON[]
): CompiledEditorResult;
/** Compiles an options object with plugins and optional schema into a reusable editor factory. */
export function compileEditor(options: {
  readonly initialValue?: DocumentJSON | readonly NodeJSON[];
  readonly plugins: readonly Plugin[];
  readonly schema?: unknown;
}): CompiledEditorResult;
export function compileEditor(
  pluginsOrOptions:
    | readonly Plugin[]
    | {
        readonly initialValue?: DocumentJSON | readonly NodeJSON[];
        readonly plugins: readonly Plugin[];
        readonly schema?: unknown;
      },
  initialValueArg?: DocumentJSON | readonly NodeJSON[]
): CompiledEditorResult {
  const isOptionsObj =
    !Array.isArray(pluginsOrOptions) &&
    typeof pluginsOrOptions === 'object' &&
    pluginsOrOptions !== null &&
    'plugins' in pluginsOrOptions;
  const plugins = isOptionsObj
    ? pluginsOrOptions.plugins
    : (pluginsOrOptions as readonly Plugin[]);
  const initialValue = isOptionsObj
    ? (pluginsOrOptions.initialValue ?? initialValueArg)
    : initialValueArg;
  const rawSchema = isOptionsObj ? pluginsOrOptions.schema : undefined;
  const schemaConfig = isRecord(rawSchema)
    ? (rawSchema as SchemaConfigInput)
    : undefined;
  const {
    bindings,
    contract,
    plugins: compiledPlugins,
  } = buildContractFromPlugins(plugins, schemaConfig);
  return {
    bindings,
    contract,
    create: (value) =>
      createEditor({
        initialValue: value ??
          initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
        plugins,
      }),
    plugins: compiledPlugins,
    schema: contract,
  };
}

import type {
  CreateEditorOptions,
  Editor,
  EditorValueFromPlugins,
  Value,
} from './interfaces';
import {
  type CheckedEditorOptions,
  EDITOR_OPTION_KEYS,
  readEditorOptions,
} from './internal/editor-options';
import { createKernelEditor } from './kernel/ops';

/**
 * Plugin tuple inferred from a `createEditor` options object.
 *
 * @internal
 */
export type PluginsFromOptions<TOptions> = TOptions extends {
  readonly plugins: infer TPlugins extends readonly unknown[];
}
  ? TPlugins
  : readonly [];

/**
 * Create a mutable Plite editor backed by the unified opt-in `EditorKernel`.
 */
export function createEditor(options?: CreateEditorOptions): Editor;

export function createEditor<
  const TOptions extends CreateEditorOptions<Value, readonly unknown[]>,
>(
  options: CheckedEditorOptions<
    TOptions,
    CreateEditorOptions<Value, readonly unknown[]>
  >
): Editor<
  EditorValueFromPlugins<PluginsFromOptions<TOptions>>,
  PluginsFromOptions<TOptions>
>;

export function createEditor<
  V extends Value,
  const TPlugins extends readonly unknown[],
>(
  options: CreateEditorOptions<V, TPlugins> & {
    plugins: TPlugins;
  }
): Editor<V, TPlugins>;

export function createEditor<V extends Value>(
  options?: CreateEditorOptions<V>
): Editor<V>;

export function createEditor(
  options?: CreateEditorOptions<Value, readonly unknown[]>
): Editor;

export function createEditor<
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(options: CreateEditorOptions<V, TPlugins> = {}): Editor<V, TPlugins> {
  const resolved = readEditorOptions(
    options,
    EDITOR_OPTION_KEYS
  ) as CreateEditorOptions<V, TPlugins>;

  if (
    resolved.unknownRecords !== undefined &&
    resolved.unknownRecords !== 'omit' &&
    resolved.unknownRecords !== 'reject'
  ) {
    throw new TypeError(
      `Unsupported unknownRecords "${String(resolved.unknownRecords)}".`
    );
  }

  return createKernelEditor(resolved, false);
}

/** @internal */
export {
  initializePluginEntries,
  initializePlugins,
} from './core/create-core-editor';

/** @internal */
export const createEditorFromResolved = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant: boolean
): Editor<V, TPlugins> => createKernelEditor(options, dormant);

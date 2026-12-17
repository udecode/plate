import {
  type CreateEditorOptions as CoreCreateEditorOptions,
  definePlugin,
  type EditorLifecycleErrorSink,
  type EditorUpdateContext,
  type EditorUpdatePolicy,
  type EditorUpdateTransaction,
  type EditorValueFromPlugins,
  type PluginPortal,
  type PluginReference,
  transfer,
  type TransferApi,
  type TransferPlugin,
  type Value,
} from '../..';
import {
  createEditorFromResolved,
  type PluginsFromOptions,
} from '../../create-editor';
import type { DOMEditorOptions, DOMPlugin, DOMPluginTypes } from '../../dom';
import { dom } from '../../dom';
import {
  DOMEditor,
  ensureFullDOMDefinitionRegistered,
} from '../../dom/internal';
import {
  type CheckedEditorOptions,
  EDITOR_OPTION_KEYS,
  readEditorOptions,
} from '../../internal/editor-options';
import { getMountedEditableDOMRuntime } from '../editable/mounted-dom-runtimes';
import type { AnyEditor } from '../editable/runtime-editor-api';
import {
  subscribeTypedText,
  type TypedTextListener,
} from '../editable/typed-text';
import type { ReactRuntimeEditor } from './react-editor';

/** Options for installing React over one exact DOM plugin descriptor. */
export interface ReactPluginOptions<TDOMPlugin extends DOMPlugin = DOMPlugin> {
  /** DOM plugin owned by this React bridge. */
  dom: TDOMPlugin;
}

/** React capability exposed through `editor.api.react`. */
export type ReactApi = {
  isComposing: () => boolean;
  isFocused: () => boolean;
  isReadOnly: () => boolean;
  /**
   * Commit pending native input to the model, including an active Android
   * keyboard draft. Returns false while a non-Android composition is active or
   * when the mounted Editable unmounts during the flush.
   */
  settleInput: () => boolean;
  /**
   * Call `listener` with the text each mounted Editable of this editor types:
   * an `insertText` input or composition commit whose one change is an
   * insertion ending at a collapsed caret. Paste, drop, yank, replacement and
   * data-transfer input, history replay, remote edits and typing over a
   * selection report nothing, and so does a commit whose document an earlier
   * commit listener changes before the report. Android keyboards that paste through
   * `insertText` report the pasted text. Returns the unsubscribe function.
   */
  subscribeTypedText: (listener: TypedTextListener) => () => void;
};

const createReactApi = (editor: AnyEditor): ReactApi =>
  Object.freeze({
    isComposing: () => DOMEditor.isComposing(editor),
    isFocused: () => DOMEditor.isFocused(editor),
    isReadOnly: () => DOMEditor.isReadOnly(editor),
    settleInput: () =>
      getMountedEditableDOMRuntime(
        editor as ReactRuntimeEditor
      )?.settleInput() ?? !DOMEditor.isComposing(editor),
    subscribeTypedText: (listener) =>
      subscribeTypedText(editor as ReactRuntimeEditor, listener),
  });

const createReactPlugin = <const TDOMPlugin extends DOMPlugin>(
  domPlugin: TDOMPlugin
) => {
  // plitejs declares "sideEffects": false, so bundlers can drop module-top-level
  // registration in dom-capabilities.ts unless React entrypoints invoke it directly.
  ensureFullDOMDefinitionRegistered();

  return definePlugin('react', {
    api: ({ editor }) => createReactApi(editor),
    dependencies: [domPlugin, transfer()],
  });
};

/** React plugin backed by one exact DOM dependency. */
export type ReactPlugin<TDOMPlugin extends DOMPlugin = DOMPlugin> = ReturnType<
  typeof createReactPlugin<TDOMPlugin>
>;

const REACT_PLUGINS_BY_DOM = new WeakMap<DOMPlugin, unknown>();

/**
 * Installs the DOM bridge and exposes React focus, read-only, and composition
 * APIs through the editor plugin system.
 */
export const react = <const TDOMPlugin extends DOMPlugin>({
  dom: domPlugin,
}: ReactPluginOptions<TDOMPlugin>): ReactPlugin<TDOMPlugin> => {
  const cached = REACT_PLUGINS_BY_DOM.get(domPlugin);

  if (cached) {
    return cached as ReactPlugin<TDOMPlugin>;
  }

  const created = createReactPlugin(domPlugin);

  REACT_PLUGINS_BY_DOM.set(domPlugin, created);

  return created;
};

type ReactDefaultPlugins<TPlugins extends readonly unknown[]> = readonly [
  ...TPlugins,
  DOMPlugin,
  TransferPlugin,
  ReactPlugin,
];
type EditorBase<
  V extends Value,
  TPlugins extends readonly unknown[],
> = AnyEditor<V, ReactDefaultPlugins<TPlugins>>;
/** AnyEditor type with the React and DOM plugins installed. */
export type Editor<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = Omit<EditorBase<V, TPlugins>, 'api'> & {
  readonly api: EditorBase<V, TPlugins>['api'] &
    DOMPluginTypes['api'] & { react: ReactApi; transfer: TransferApi };
};

/** React-only editor context value used by lower-level provider internals. */
export type EditorContextValue<V extends Value = Value> = Omit<
  Editor<V>,
  'plugin' | 'update'
> & {
  plugin: Editor<V>['plugin'] &
    (<const TPlugin extends PluginReference>(
      plugin: TPlugin
    ) => PluginPortal<TPlugin, V>);
  update: Editor<V>['update'] &
    ((
      policy: EditorUpdatePolicy,
      fn: (
        tx: EditorUpdateTransaction<V>,
        context: EditorUpdateContext<Editor<V>>
      ) => void
    ) => void);
};

/** Options for `createEditor`. */
export type CreateEditorOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = Omit<CoreCreateEditorOptions<V, TPlugins>, 'lifecycleErrorSink'> &
  Pick<DOMEditorOptions, 'clipboardFormatKey'> & {
    lifecycleErrorSink?: EditorLifecycleErrorSink<Editor<V, TPlugins>>;
  };

/** @internal */
export const REACT_EDITOR_OPTION_KEYS = {
  ...EDITOR_OPTION_KEYS,
  clipboardFormatKey: true,
} satisfies Record<keyof CreateEditorOptions, true>;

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

/**
 * Creates a React editor with the React bridge installed before custom
 * plugins. Install history explicitly when the editor needs undo/redo.
 */
export function createEditor<
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(options: CreateEditorOptions<V, TPlugins> = {}): Editor<V, TPlugins> {
  return createReactEditor(options, false);
}

/** @internal */
export const createReactEditorFromResolved = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant: boolean
): Editor<V, TPlugins> => {
  const {
    clipboardFormatKey,
    plugins: authoredPlugins,
    lifecycleErrorSink,
    ...editorOptions
  } = options;
  const exactDOMPlugin = dom({ clipboardFormatKey });
  const installedPlugins = [
    react({ dom: exactDOMPlugin }),
    ...((authoredPlugins ?? []) as TPlugins),
  ] as const;

  const coreOptions = {
    ...editorOptions,
    plugins: installedPlugins,
    lifecycleErrorSink: lifecycleErrorSink as EditorLifecycleErrorSink<
      AnyEditor<V, typeof installedPlugins>
    >,
  };

  return createEditorFromResolved<V, typeof installedPlugins>(
    coreOptions,
    dormant
  ) as unknown as Editor<V, TPlugins>;
};

const createReactEditor = <
  V extends Value,
  const TPlugins extends readonly unknown[],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant: boolean
): Editor<V, TPlugins> =>
  createReactEditorFromResolved(
    readEditorOptions(options, REACT_EDITOR_OPTION_KEYS) as CreateEditorOptions<
      V,
      TPlugins
    >,
    dormant
  );

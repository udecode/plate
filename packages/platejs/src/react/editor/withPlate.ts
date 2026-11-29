import type {
  EditorLifecycleErrorSink,
  InitialValue,
  RuntimePluginReference,
  Value,
} from '../../facade';
import type { EditorApplicationSchema } from '../../lib';
import {
  buildEditor,
  EDITOR_OPTION_KEYS,
  type EditorOptions as HeadlessEditorOptions,
  type GuaranteedPlugins,
  type PlatePluginsFromTuple,
  readEditorOptions,
  type RuntimePluginsFromTuple,
} from '../../lib/editor/withPlite';
import type { Editor } from './Editor';
import {
  getPlateCorePlugins,
  ReactDOMPlugin,
} from './getPlateCorePlugins.internal';

/** @internal */
export type PlateReactEditorResult<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined,
> = Editor<
  Value,
  RuntimePluginsFromTuple<GuaranteedPlugins<TPlugins>>,
  PlatePluginsFromTuple<GuaranteedPlugins<TPlugins>>,
  TSchema
>;

type PlateReactEditorCallbacks<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined,
> = {
  /**
   * Complete editor document, persisted document envelope, or primary-root
   * array shorthand. Persisted envelopes must match the compiled current
   * schema identity.
   *
   * Omit this option to start from the schema's default primary-root child.
   */
  initialValue?:
    | ((context: {
        editor: PlateReactEditorResult<TPlugins, TSchema>;
      }) => InitialValue)
    | InitialValue;
  /**
   * Receives errors the editor catches so they cannot stop it: throws from
   * plugin lifecycle observers, history replays and their handlers,
   * data-transfer formats, external text adapters and pagination, and reports
   * from the `renderElement` check. With no sink, each one goes to
   * `reportError` as one `Error` that names its source, or to `console.error`
   * where `reportError` does not exist.
   */
  lifecycleErrorSink?: EditorLifecycleErrorSink<
    PlateReactEditorResult<TPlugins, TSchema>
  >;
};

export type CreateEditorOptions<
  TPlugins extends readonly RuntimePluginReference[] =
    readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined =
    | EditorApplicationSchema
    | undefined,
> = Partial<
  Omit<HeadlessEditorOptions<TPlugins>, 'id' | 'plugins' | 'schema'>
> & {
  /**
   * Bare `DataTransfer` subtype for Plate's internal fragment payload.
   *
   * Plate writes and reads `application/${clipboardFormatKey}`.
   */
  clipboardFormatKey?: string;
  /** Stable logical identity for the created editor. */
  id?: string;
  plugins?: TPlugins;
  schema?: TSchema;
} & PlateReactEditorCallbacks<readonly [], EditorApplicationSchema | undefined>;

/** @internal */
export type RequiredSchemaCreateEditorOptions<
  TSchema extends EditorApplicationSchema | undefined,
> = Omit<
  CreateEditorOptions<readonly [], TSchema>,
  'initialValue' | 'lifecycleErrorSink' | 'plugins' | 'schema'
> & {
  plugins?: undefined;
  schema: TSchema;
} & PlateReactEditorCallbacks<readonly [], TSchema>;

/** @internal */
export type RequiredPluginCreateEditorOptions<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined,
> = Omit<
  CreateEditorOptions<TPlugins, TSchema>,
  'initialValue' | 'lifecycleErrorSink' | 'plugins'
> & {
  plugins: TPlugins;
} & PlateReactEditorCallbacks<TPlugins, TSchema>;

/** @internal */
export const REACT_EDITOR_OPTION_KEYS = {
  ...EDITOR_OPTION_KEYS,
  clipboardFormatKey: true,
} satisfies Record<keyof CreateEditorOptions, true>;

/**
 * Creates a Plate editor (React version).
 *
 * This function creates a fully configured Plate editor instance with
 * React-specific enhancements including component rendering, event handlers,
 * and hooks integration. It applies all specified plugins and configurations to
 * create a functional editor.
 *
 * Examples:
 *
 * ```ts
 * const editor = createEditor({
 *   plugins: [ParagraphPlugin, HeadingPlugin],
 *   initialValue: [{ type: 'paragraph', children: [{ text: 'Hello world!' }] }],
 * });
 *
 * // Editor with custom components
 * const editor = createEditor({
 *   plugins: [
 *     ParagraphPlugin.configure({ component: ParagraphElement }),
 *     CodePlugin.configure({ component: CodeLeaf }),
 *   ],
 * });
 *
 * // Editor-wide React behavior, such as a key handler, goes in an app plugin
 * const AppPlugin = definePlugin('app', {
 *   on: { keyDown: customKeyHandler },
 * });
 * const editor = createEditor({
 *   plugins: [AppPlugin, ParagraphPlugin],
 * });
 *
 * // Name the schema only when persisted or collaborative state needs lineage.
 * const persistedEditor = createEditor({
 *   schema: { id: 'acme-document', version: 1 },
 * });
 * ```
 *
 * @see {@link useCreateEditor} for a memoized version in React components.
 * @see `createEditor` from `platejs` for an editor without React.
 */
export function createEditor(
  options?: CreateEditorOptions<readonly [], undefined>
): PlateReactEditorResult<readonly [], undefined>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
  const TSchema extends EditorApplicationSchema | undefined,
>(
  options: RequiredPluginCreateEditorOptions<TPlugins, TSchema> & {
    schema: TSchema;
  }
): PlateReactEditorResult<TPlugins, TSchema>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: RequiredPluginCreateEditorOptions<TPlugins, undefined> & {
    schema?: undefined;
  }
): PlateReactEditorResult<TPlugins, undefined>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: RequiredPluginCreateEditorOptions<
    TPlugins,
    EditorApplicationSchema | undefined
  >
): PlateReactEditorResult<TPlugins, EditorApplicationSchema | undefined>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: CreateEditorOptions<TPlugins> & { plugins: TPlugins }
): PlateReactEditorResult<TPlugins, EditorApplicationSchema | undefined>;
export function createEditor<
  const TSchema extends EditorApplicationSchema | undefined,
>(
  options: RequiredSchemaCreateEditorOptions<TSchema>
): PlateReactEditorResult<readonly [], TSchema>;
export function createEditor(
  options: CreateEditorOptions | undefined
): PlateReactEditorResult<readonly [], undefined>;

export function createEditor(options: unknown = {}): unknown {
  return createPlateEditor(options, false);
}

/** @internal */
export const createDormantPlateEditor = (options: unknown, validated = false) =>
  createPlateEditor(options, true, validated);

const createPlateEditor = (
  options: unknown,
  dormant: boolean,
  validated = false
) => {
  const {
    clipboardFormatKey,
    plugins = [],
    ...rest
  } = validated
    ? (options as CreateEditorOptions)
    : readEditorOptions(
        options as CreateEditorOptions,
        REACT_EDITOR_OPTION_KEYS
      );
  const corePlugins = getPlateCorePlugins();
  const basePlugins =
    clipboardFormatKey === undefined
      ? corePlugins
      : [
          ...corePlugins,
          ReactDOMPlugin.configure({
            initialState: { clipboardFormatKey },
          }),
        ];

  return buildEditor(
    { ...rest, plugins: [...basePlugins, ...plugins] },
    dormant
  );
};

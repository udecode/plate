import type { InitialValue, RuntimePluginReference, Value } from '../../facade';
import type { EditorApplicationSchema } from '../../lib';
import {
  buildEditor,
  EDITOR_OPTION_KEYS,
  type EditorOptions as HeadlessEditorOptions,
  type PlatePluginsFromTuple,
  readEditorOptions,
  type RuntimePluginsFromTuple,
} from '../../lib/editor/withPlite';
import type { Editor } from './Editor';
import {
  getPlateCorePlugins,
  ReactDOMPlugin,
} from './getPlateCorePlugins.internal';

type PluginInput = RuntimePluginReference;

export type { InferEditorPlugins } from './Editor';

export type CreateEditorOptions<
  TPlugins extends readonly RuntimePluginReference[] = readonly PluginInput[],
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
  initialValue?:
    | ((context: {
        editor: Editor<
          Value,
          TPlugins,
          PlatePluginsFromTuple<TPlugins>,
          TSchema
        >;
      }) => InitialValue)
    | InitialValue;
  plugins?: TPlugins;
  schema?: TSchema;
};

const REACT_EDITOR_OPTION_KEYS = {
  ...EDITOR_OPTION_KEYS,
  clipboardFormatKey: true,
} satisfies Record<keyof CreateEditorOptions, true>;

/** @internal */
export const USE_CREATE_EDITOR_OPTION_KEYS = {
  ...REACT_EDITOR_OPTION_KEYS,
  enabled: true,
} satisfies Record<keyof CreateEditorOptions | 'enabled', true>;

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
export function createEditor<
  const TSchema extends EditorApplicationSchema | undefined = undefined,
>(
  options?: CreateEditorOptions<readonly [], TSchema>
): Editor<Value, readonly [], readonly [], TSchema>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[] = readonly [],
  const TSchema extends EditorApplicationSchema | undefined = undefined,
>(
  options: CreateEditorOptions<TPlugins, TSchema> & { plugins: TPlugins }
): Editor<
  Value,
  RuntimePluginsFromTuple<TPlugins>,
  PlatePluginsFromTuple<TPlugins>,
  TSchema
>;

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

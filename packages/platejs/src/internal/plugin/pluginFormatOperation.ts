import {
  ElementApi,
  readDocumentRootChildren,
  TextApi,
  type Descendant,
  type Editor as RuntimeEditor,
  type EditorDocumentValue,
  type EditorCoreStateView,
  type Element,
  type Path,
  type RootKey,
  type Value,
} from '../../facade';
import type { Editor } from '../../lib/editor';
import type {
  AnyBasePlugin,
  PluginFormatContext,
  PluginFormatModelView,
  PluginFormatRegistry,
  PluginFormatSchemaView,
  PluginReference,
} from '../../lib/plugin';
import {
  freezePluginDescriptorValue,
  isPluginDescriptorOf,
} from '../utils/mergePlugins';
import type { CompiledPlateModel } from './compilePlateModel';
import { peekPluginState } from './pluginStore';
import { registerPlateStateViewEditor } from './stateViewEditor.internal';

const nodeAt = (
  nodes: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  let current: Descendant | undefined;
  let children = nodes;

  for (const index of path) {
    current = children[index];
    if (!current) return undefined;
    children = ElementApi.isElement(current) ? current.children : [];
  }

  return current;
};

/** Whether a non-void, non-object block element holds only inline descendants. */
export const isTextBlockElement = (
  block: Element,
  schema: Readonly<{
    element: (type: string) => Readonly<{
      behavior?: Readonly<{
        inline?: boolean;
        object?: boolean;
        void?: boolean;
      }>;
    }> | null;
  }>
): boolean => {
  const behavior = schema.element(block.type)?.behavior;

  return (
    behavior !== undefined &&
    !behavior.object &&
    !behavior.void &&
    block.children.every(
      (child) =>
        TextApi.isText(child) ||
        (ElementApi.isElement(child) &&
          schema.element(child.type)?.behavior?.inline === true)
    )
  );
};

/**
 * The content being encoded as a whole document, so format mappings number and
 * nest a slice from its own first block.
 */
export const createContentFormatDocument = (
  input: Readonly<{
    content: readonly Descendant[];
    meta?: EditorDocumentValue['meta'];
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>
) =>
  ({
    children: input.content,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.roots ? { roots: input.roots } : {}),
  }) as EditorDocumentValue;

/** Build structural context from the same immutable document operation view. */
export const createPluginFormatModelView = <V extends Value>(
  document: EditorDocumentValue<V>,
  node: Descendant,
  path: Path,
  root: RootKey
): PluginFormatModelView<V> => {
  const rootNodes = readDocumentRootChildren(document, root) ?? [];
  const parentNode =
    path.length > 1 ? nodeAt(rootNodes, path.slice(0, -1)) : undefined;
  const index = path.at(-1) ?? 0;
  const previousSibling =
    index > 0
      ? nodeAt(rootNodes, [...path.slice(0, -1), index - 1])
      : undefined;

  return Object.freeze({
    document,
    node,
    parent: ElementApi.isElement(parentNode) ? parentNode : null,
    path,
    previousSibling: previousSibling ?? null,
    root,
  }) as PluginFormatModelView<V>;
};

export const createPluginFormatRegistry = (
  pluginNamed: (name: string) => AnyBasePlugin | undefined,
  elementTypeOf: (name: string) => string | undefined
): PluginFormatRegistry => {
  const answers = new WeakMap<PluginReference, AnyBasePlugin | null>();
  const resolve = (plugin: PluginReference | string) => {
    if (typeof plugin === 'string') return pluginNamed(plugin);

    let answer = answers.get(plugin);

    if (answer === undefined) {
      const installed = pluginNamed(plugin.name);

      answer =
        installed && isPluginDescriptorOf(plugin, installed) ? installed : null;
      answers.set(plugin, answer);
    }

    return answer ?? undefined;
  };

  return Object.freeze({
    has: (plugin) => resolve(plugin) !== undefined,
    type: (plugin) => {
      const installed = resolve(plugin);

      return installed ? elementTypeOf(installed.name) : undefined;
    },
  });
};

type CapturedPluginFormatContext = PluginFormatContext &
  Readonly<{
    pluginState: Readonly<Record<string, unknown>>;
  }>;

const capturedPluginStatesByEditor = new WeakMap<
  object,
  WeakMap<object, Map<string, unknown>>
>();

/** Capture one immutable plugin/registry/schema view for each format operation. */
export const createPluginFormatOperationContext = (
  editor: RuntimeEditor,
  model: CompiledPlateModel,
  plugins: readonly AnyBasePlugin[]
) => {
  const pluginsByName = new Map(plugins.map((plugin) => [plugin.name, plugin]));
  const registry = createPluginFormatRegistry(
    (name) => pluginsByName.get(name),
    (name) => model.byName[name]?.elementType ?? undefined
  );
  const operationContexts = new WeakMap<
    object,
    {
      contexts: Map<string, CapturedPluginFormatContext>;
      pluginStates: Map<string, unknown>;
      schema: PluginFormatSchemaView;
    }
  >();

  return (
    plugin: AnyBasePlugin | string,
    state: EditorCoreStateView,
    operationKey: object
  ): CapturedPluginFormatContext => {
    const pluginName = typeof plugin === 'string' ? plugin : plugin.name;
    let operation = operationContexts.get(operationKey);

    if (!operation) {
      let editorOperations = capturedPluginStatesByEditor.get(editor);

      if (!editorOperations) {
        editorOperations = new WeakMap();
        capturedPluginStatesByEditor.set(editor, editorOperations);
      }
      let pluginStates = editorOperations.get(operationKey);

      if (!pluginStates) {
        pluginStates = new Map();
        for (const candidate of plugins) {
          pluginStates.set(
            candidate.name,
            peekPluginState(editor, candidate.name, candidate.initialState)
          );
        }
        editorOperations.set(operationKey, pluginStates);
      }
      const schema = Object.freeze({
        allowsElementType: state.schema.allowsElementType,
        element: state.schema.element,
        getElementBehavior: state.schema.getElementBehavior,
        getProperty: state.schema.getProperty,
        getVocabulary: state.schema.getVocabulary,
        property: state.schema.property,
      }) satisfies PluginFormatSchemaView;

      registerPlateStateViewEditor(schema, editor as unknown as Editor);

      operation = {
        contexts: new Map(),
        pluginStates,
        schema,
      };
      operationContexts.set(operationKey, operation);
    }

    let context = operation.contexts.get(pluginName);

    if (!context) {
      const candidate = pluginsByName.get(pluginName);

      if (!candidate) {
        throw new Error(`Plate format owner "${pluginName}" is not installed.`);
      }

      let rawState: unknown;

      if (operation.pluginStates.has(candidate.name)) {
        rawState = operation.pluginStates.get(candidate.name);
      } else {
        rawState = peekPluginState(
          editor,
          candidate.name,
          candidate.initialState
        );
        operation.pluginStates.set(candidate.name, rawState);
      }

      context = Object.freeze({
        name: candidate.name,
        pluginState: freezePluginDescriptorValue({
          ...(rawState as Record<string, unknown>),
        }),
        registry,
        schema: operation.schema,
      });
      operation.contexts.set(candidate.name, context);
    }

    return context;
  };
};

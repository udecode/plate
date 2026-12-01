import React from 'react';

import {
  createEditorView,
  type Element,
  NodeApi,
  type NodeKey,
  type Path,
} from '../../facade';
import { getCompiledPlatePlugin } from '../../internal/plugin/compilePlateModel';
import type { DefinitionOf } from '../../lib/plugin/PluginDefinition';
import { PLUGINS } from '../../utils';
import type { Editor } from '../editor/Editor';
import { PlateEditorPlaceholderContext } from '../internal/plate-context';
import type { PliteReactEditor } from '../internal/plite-types';
import { useEditorFocused } from '../plite-react';
import { definePlugin } from '../plugin/definePlugin';
import { usePluginStore } from '../stores';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

export type BlockPlaceholderQueryContext = {
  editor: Editor;
  node: Element;
  path: Path;
  type: string;
};

export type BlockPlaceholderPluginState = {
  className: string | null;
  placeholders: Record<string, string>;
  query: (context: BlockPlaceholderQueryContext) => boolean;
};

type BlockPlaceholderTarget = Readonly<{
  className?: string;
  nodeKey: NodeKey;
  placeholder: string;
}>;

const isElementStateEmpty = (editor: Editor, element: Element) =>
  !NodeApi.hasProps(element, {
    ignore: (key) => {
      if (key === 'type') return true;
      if (typeof element.type !== 'string') return false;

      return (
        editor.read.schema.property({
          key,
          placement: 'element',
          type: element.type,
        })?.role === 'metadata'
      );
    },
  });

const getBlockPlaceholderTarget = (
  editor: Editor,
  queryEditor: Editor,
  viewEditor: PliteReactEditor,
  state: Readonly<BlockPlaceholderPluginState>,
  view: Readonly<{
    composing: boolean;
    focused: boolean;
    hasEditorPlaceholder: boolean;
  }>
): BlockPlaceholderTarget | null => {
  if (
    view.composing ||
    !view.focused ||
    !viewEditor.read.selection() ||
    viewEditor.read.selection.isExpanded()
  ) {
    return null;
  }

  const placeholderNames = Object.keys(state.placeholders);

  if (placeholderNames.length === 0) return null;

  const entry = viewEditor.read.nodes.block();

  if (!entry) return null;

  const [node, path] = entry;

  if (!viewEditor.read.nodes.isEmpty(node)) return null;

  const children = viewEditor.read.children();
  const firstNode = children[0];

  if (!firstNode) return null;

  const isEditorPlaceholderState =
    children.length === 1 &&
    viewEditor.read.nodes.isEmpty(firstNode) &&
    (view.hasEditorPlaceholder || isElementStateEmpty(editor, firstNode));

  if (isEditorPlaceholderState) return null;

  const placeholderPlugin = placeholderNames.find((name) => {
    const descriptor = getCompiledPlatePlugin(editor, name);
    const pluginSchema = descriptor
      ? editor.plugin(descriptor).schema
      : undefined;

    return pluginSchema && 'type' in pluginSchema
      ? pluginSchema.type === node.type
      : false;
  });

  if (
    !placeholderPlugin ||
    !state.query({ editor: queryEditor, node, path, type: node.type })
  ) {
    return null;
  }

  const nodeKey = viewEditor.key(path);

  return nodeKey
    ? {
        className: state.className ?? undefined,
        nodeKey,
        placeholder: state.placeholders[placeholderPlugin],
      }
    : null;
};

export const BlockPlaceholderPlugin = definePlugin(PLUGINS.blockPlaceholder, {
  initialState: (): BlockPlaceholderPluginState => ({
    className: null,
    placeholders: {},
    query: ({ path }) => path.length === 1,
  }),
  editOnly: true,
  render: {
    useViewElementAttributes({ editor, plugin, view: viewEditor }) {
      const pluginState = usePluginStore(editor, plugin, (state) => state);
      const viewRoot = viewEditor.read.view.root();
      const queryEditor = React.useMemo(
        () =>
          viewRoot === editor.read.view.root()
            ? editor
            : createEditorView(editor, { root: viewRoot }),
        [editor, viewRoot]
      );
      const view = {
        composing: useEditorSelector(
          viewEditor,
          () => viewEditor.api.dom.isComposing(),
          { dependsOn: 'composing' }
        ),
        focused: useEditorFocused(),
        hasEditorPlaceholder: React.use(PlateEditorPlaceholderContext),
      };
      const target = useEditorSelector(
        viewEditor,
        () =>
          getBlockPlaceholderTarget(
            editor,
            queryEditor,
            viewEditor,
            pluginState,
            view
          ),
        { dependsOn: ['document', 'selection', 'state'] }
      );

      return React.useMemo(
        () =>
          target
            ? [
                {
                  attributes: {
                    className: target.className,
                    placeholder: target.placeholder,
                  },
                  key: target.nodeKey,
                },
              ]
            : [],
        [target]
      );
    },
  },
});

export type BlockPlaceholderDefinition = DefinitionOf<
  typeof BlockPlaceholderPlugin
>;

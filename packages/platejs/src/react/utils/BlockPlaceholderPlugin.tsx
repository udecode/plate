import React from 'react';

import {
  createEditorView,
  type Descendant,
  type Element,
  ElementApi,
  hasNonWritableAt,
  NodeApi,
  type NodeKey,
  type Path,
} from '../../facade';
import type { DefinitionOf } from '../../lib/plugin/PluginDefinition';
import { PLUGINS } from '../../utils';
import type { Editor } from '../editor/Editor';
import { PlateEditorPlaceholderContext } from '../internal/plate-context';
import type { PliteReactEditor } from '../internal/plite-types';
import { useEditorFocused } from '../plite-react';
import { definePlugin } from '../plugin/definePlugin';
import { usePluginStore } from '../stores';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

/** Context passed to {@link BlockPlaceholderResolver} for the active empty block. */
export type BlockPlaceholderContext = {
  /** Root-scoped editor view for the mounted editable holding the active block. */
  editor: Editor;
  /** Empty block element at the collapsed selection. */
  node: Element;
  /** Path of the active empty block within its content root. */
  path: Path;
  /** Element `type` string of the active empty block. */
  type: string;
};

/** Resolves placeholder text for the active empty block, or returns nullish or empty string to hide it. */
export type BlockPlaceholderResolver = (
  context: BlockPlaceholderContext
) => string | null | undefined;

/** Configurable state for {@link BlockPlaceholderPlugin}. */
export type BlockPlaceholderPluginState = {
  /** CSS class applied to the active empty block only while its placeholder shows. */
  className: string | null;
  /** Static placeholder string for any active empty block, or a per-block resolver callback. */
  placeholder: string | BlockPlaceholderResolver | null;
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

const hasSingleEmptyTextLeaf = (node: Descendant): boolean => {
  let current: Descendant | undefined = node;

  while (current && ElementApi.isElement(current)) {
    if (current.children.length !== 1) return false;
    current = current.children[0];
  }

  return (
    current !== undefined && NodeApi.isText(current) && current.text === ''
  );
};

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
    !state.placeholder ||
    !viewEditor.read.selection() ||
    viewEditor.read.selection.isExpanded()
  ) {
    return null;
  }

  const entry = viewEditor.read.nodes.block();

  if (!entry) return null;

  const [node, path] = entry;

  if (
    !viewEditor.read.nodes.isEmpty(node) ||
    hasNonWritableAt(viewEditor, path, { root: viewEditor.read.view.root() })
  ) {
    return null;
  }

  const children = viewEditor.read.children();
  const firstNode = children[0];

  if (!firstNode) return null;

  if (children.length === 1) {
    if (view.hasEditorPlaceholder) {
      if (hasSingleEmptyTextLeaf(firstNode)) return null;
    } else if (
      viewEditor.read.nodes.isEmpty(firstNode) &&
      isElementStateEmpty(editor, firstNode)
    ) {
      return null;
    }
  }

  const resolved =
    typeof state.placeholder === 'function'
      ? state.placeholder({ editor: queryEditor, node, path, type: node.type })
      : state.placeholder;

  if (typeof resolved !== 'string' || resolved.length === 0) return null;

  const nodeKey = viewEditor.key(path);

  return nodeKey
    ? {
        className: state.className ?? undefined,
        nodeKey,
        placeholder: resolved,
      }
    : null;
};

/** Publishes transient `placeholder` and `className` attributes on the active empty block. */
export const BlockPlaceholderPlugin = definePlugin(PLUGINS.blockPlaceholder, {
  initialState: (): BlockPlaceholderPluginState => ({
    className: null,
    placeholder: null,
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

/** Resolved plugin definition for {@link BlockPlaceholderPlugin}. */
export type BlockPlaceholderDefinition = DefinitionOf<
  typeof BlockPlaceholderPlugin
>;

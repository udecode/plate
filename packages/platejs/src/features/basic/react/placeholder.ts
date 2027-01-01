import {
  blockOf,
  decorationFacet,
  definePlugin,
  type Editor,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  isCollapsed,
  isTextNode,
  type NodeKey,
  pluginStoreFacet,
  provide,
  rangeOf,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import { getEditableElement, isEditorFocused } from '../../../dom';

/** Plugin state configuring CSS classes and dynamic text for empty block placeholders. */
export interface BlockPlaceholderState {
  readonly className?: string;
  readonly placeholder?:
    | string
    | null
    | ((ctx: {
        readonly editor: Editor;
        readonly key: NodeKey;
        readonly node: ElementNode;
        readonly type: string;
      }) => string | null | undefined);
}

/** React plugin rendering placeholder prompts on empty document blocks via native decorations. */
export const BlockPlaceholderPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(pluginStoreFacet, {
        initialState: (): BlockPlaceholderState => ({}),
        key: 'block_placeholder',
      }),
      provide(decorationFacet, {
        pluginKey: 'block_placeholder',
        *nodes(state, { editor, readOnly }) {
          if (readOnly || !hasPlugin(editor, 'block_placeholder')) return;
          if (!isEditorFocused(editor)) return;
          const range = rangeOf(state.selection);
          const block =
            range && isCollapsed(range) && blockOf(state, range.focus);
          if (!block) return;
          const { key, node } = block;
          const [first, ...others] = node.children;
          if (others.length || (first && (!isTextNode(first) || first.text))) {
            return;
          }
          if (
            (node.type === 'paragraph' || node.type === 'p') &&
            !node.listType &&
            state.doc.size(selectionRoot(range)) === 2 &&
            getEditableElement(editor)?.ariaPlaceholder
          ) {
            return;
          }
          const { className, placeholder } = getPluginStore(
            editor,
            BlockPlaceholderPlugin
          ).get();
          const text =
            typeof placeholder === 'function'
              ? placeholder({ editor, key, node, type: node.type })
              : placeholder;
          if (typeof text !== 'string' || !text) return;
          yield [
            key,
            {
              kind: 'node',
              attrs: { 'data-placeholder': text },
              ...(className && { class: className }),
            },
          ];
        },
        observe: ({ editor, refresh }) =>
          getPluginStore(editor, BlockPlaceholderPlugin).subscribe(() =>
            refresh([])
          ),
      }),
    ],
    key: 'block_placeholder',
  });

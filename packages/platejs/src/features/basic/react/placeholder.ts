import {
  blockOf,
  decorationFacet,
  type DecorationEntry,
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
import { isEditorFocused } from '../../../dom';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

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
        decorate: ({ editor, readOnly, state }): readonly Decoration[] => {
          if (readOnly || !hasPlugin(editor, 'block_placeholder')) return [];
          if (!isEditorFocused(editor)) return [];
          const range = rangeOf(state.selection);
          if (!range || !isCollapsed(range)) return [];
          const block = blockOf(state, range.focus);
          if (!block) return [];
          const element = block.node;
          if (
            element.children.length > 1 ||
            (element.children.length === 1 &&
              (!isTextNode(element.children[0]) ||
                element.children[0].text.length !== 0))
          ) {
            return [];
          }
          const storeState = getPluginStore(
            editor,
            BlockPlaceholderPlugin
          ).get();
          const { className, placeholder } = storeState;
          if (!placeholder) return [];
          const text =
            typeof placeholder === 'function'
              ? placeholder({
                  editor,
                  key: block.key,
                  node: element,
                  type: element.type,
                })
              : placeholder;
          if (typeof text !== 'string' || !text) return [];
          return [
            {
              attrs: {
                'data-placeholder': text,
                ...(className ? { class: className } : {}),
              },
              kind: 'node',
              node: block.key,
            },
          ];
        },
        observe: ({ editor, refresh }) =>
          getPluginStore(editor, BlockPlaceholderPlugin).subscribe(refresh),
        pluginKey: 'block_placeholder',
      }),
    ],
    key: 'block_placeholder',
  });

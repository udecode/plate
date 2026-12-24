import {
  type ElementNode,
  type Path,
  definePlugin as defineCorePlugin,
  pathEquals,
  isTextNode,
  getEditableElement,
  isEditorComposing,
  isEditorFocused,
  isEditorViewing,
  selectionGet,
} from '../../../core';
import { getEditorViewAuthored } from '../../../core/view-authored-state';
import { EDITOR_DOM_RUNTIME } from '../../react/dom-state';
import { toReactPlugin } from '../../react/plugin';
import type { Editor } from '../../react/types';

/** Plugin state configuring CSS classes and dynamic text for empty block placeholders. */
export interface BlockPlaceholderState {
  readonly className?: string;
  readonly placeholder?:
    | string
    | null
    | ((ctx: {
        readonly editor: Editor;
        readonly node: ElementNode;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => string | null | undefined);
  readonly [key: string]: unknown;
}

/** React plugin rendering placeholder prompts on empty document blocks. */
export const BlockPlaceholderPlugin =
  /*#__PURE__*/
  toReactPlugin(
    /*#__PURE__*/
    defineCorePlugin<
      'block_placeholder',
      Record<string, never>,
      ElementNode,
      Record<string, never>,
      Record<string, never>,
      BlockPlaceholderState
    >({
      inject: {
        nodeProps: {
          transformProps: (ctx: Record<string, unknown>) => {
            const editor = ctx.editor as Editor | undefined;
            const element = ctx.element as ElementNode | undefined;
            const path = ctx.path as Path | undefined;
            if (!editor || !element || !path) return undefined;
            const isFocused = Boolean(
              isEditorFocused(editor) || EDITOR_DOM_RUNTIME.get(editor)?.focused
            );
            if (
              !isFocused ||
              isEditorComposing(editor) ||
              editor.state.readOnly ||
              isEditorViewing(editor) ||
              getEditorViewAuthored(editor)?.preview ||
              editor.kit.schema.getElementBehavior(element).readOnly ||
              getEditableElement(editor)?.querySelector(
                '[data-editor-placeholder]'
              )
            ) {
              return undefined;
            }
            const sel = selectionGet(editor);
            if (!sel || sel.kind !== 'text') return undefined;
            const anchorBlockPath = sel.anchor.path.slice(0, -1);
            const focusBlockPath = sel.focus.path.slice(0, -1);
            if (
              !pathEquals(anchorBlockPath, path) ||
              !pathEquals(focusBlockPath, path) ||
              sel.anchor.offset !== sel.focus.offset
            ) {
              return undefined;
            }
            const isEmpty =
              element.children.length === 1 &&
              isTextNode(element.children[0]) &&
              element.children[0].text.length === 0;
            if (!isEmpty) return undefined;
            const entry = editor.kit.pluginsByKey.get('block_placeholder');
            if (!entry) return undefined;
            const st = editor.use(entry.handle).state.snapshot() as
              | BlockPlaceholderState
              | undefined;
            if (!st?.placeholder) return undefined;
            const text =
              typeof st.placeholder === 'function'
                ? st.placeholder({
                    editor,
                    element,
                    node: element,
                    path,
                    type: element.type,
                  })
                : st.placeholder;
            if (typeof text !== 'string' || !text) return undefined;
            return {
              ...(st.className ? { className: st.className } : {}),
              placeholder: text,
            };
          },
        },
      },
      key: 'block_placeholder',
      stateFields: () => ({}),
    })
  );

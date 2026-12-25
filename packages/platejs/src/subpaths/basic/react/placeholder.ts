import {
  definePlugin as defineCorePlugin,
  type ElementNode,
  getEditableElement,
  getPluginStore,
  hasPlugin,
  injectFacet,
  isEditorComposing,
  isEditorFocused,
  isEditorViewing,
  isTextNode,
  type Path,
  pathEquals,
  pluginOptions,
  pluginStoreFacet,
  provide,
  selectionGet,
} from '../../../core';
import { getEditorViewAuthored } from '../../../core/view-authored-state';
import { notifyRootFocusListeners } from '../../../dom/roots/state';
import { EDITOR_DOM_RUNTIME } from '../../../react/dom-state';
import type { Editor } from '../../../react/types';
import { provideViewFeature } from '../../../react/view-features';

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
  defineCorePlugin({
    build: () => [
      provideViewFeature({
        mount: ({ editable, editor }) => {
          const ac = new AbortController();
          const onComp = () => notifyRootFocusListeners(editor);
          editable.addEventListener('compositionstart', onComp, {
            capture: true,
            signal: ac.signal,
          });
          editable.addEventListener('compositionend', onComp, {
            capture: true,
            signal: ac.signal,
          });
          return () => ac.abort();
        },
        name: 'blockPlaceholderComposition',
        optionsKey: 'default',
      }),
      provide(pluginStoreFacet, {
        initialState: (): BlockPlaceholderState => ({}),
        key: 'block_placeholder',
      }),
      provide(injectFacet, {
        inject: {
          nodeProps: {
            transformProps: (ctx: Record<string, unknown>) => {
              const editor = ctx.editor as Editor | undefined;
              const element = ctx.element as ElementNode | undefined;
              const path = ctx.path as Path | undefined;
              if (!editor || !element || !path) return undefined;
              const isFocused = Boolean(
                isEditorFocused(editor) ||
                EDITOR_DOM_RUNTIME.get(editor)?.focused
              );
              if (
                !isFocused ||
                isEditorComposing(editor) ||
                editor.state.readOnly ||
                isEditorViewing(editor) ||
                getEditorViewAuthored(editor)?.preview ||
                editor.state.schema.getElementBehavior(element).readOnly ||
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
              if (!hasPlugin(editor, 'block_placeholder')) return undefined;
              const st = getPluginStore<BlockPlaceholderState>(
                editor,
                'block_placeholder'
              ).snapshot();
              const opts = pluginOptions<BlockPlaceholderState>(
                editor,
                'block_placeholder'
              );
              const placeholder = st?.placeholder ?? opts?.placeholder;
              const className = st?.className ?? opts?.className;
              if (!placeholder) return undefined;
              const text =
                typeof placeholder === 'function'
                  ? placeholder({
                      editor,
                      element,
                      node: element,
                      path,
                      type: element.type,
                    })
                  : placeholder;
              if (typeof text !== 'string' || !text) return undefined;
              return {
                ...(className ? { className } : {}),
                placeholder: text,
              };
            },
          },
        },
        pluginKey: 'block_placeholder',
      }),
    ],
    key: 'block_placeholder',
  });

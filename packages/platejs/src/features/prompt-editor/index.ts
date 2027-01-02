import {
  dataTransferFormatFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  getPluginStore,
  InsertSlice,
  keymap,
  lifecycleFacet,
  nodeSchema,
  override,
  pluginStoreFacet,
  provide,
  sliceOf,
  split,
  type StateStore,
  type Transaction,
  valueOf,
} from '../../core';
import {
  collectDocMentions,
  defaultParseValue,
  defaultSerializeValue,
  getMentionType,
  nextPromptCiteKey,
  PROMPT_CITE_TYPE,
  type PromptCiteElement,
} from './codec';
import {
  type PromptCiteInsertResult,
  promptEditorInsertCite,
  promptEditorInsertMention,
  promptEditorInsertText,
  promptEditorRemoveCite,
  promptEditorUpdateCiteComment,
  splitPromptMessageAtPoint,
} from './commands';
import {
  defaultIsMenuOpen,
  getPromptEditorRuntime,
  initialPromptEditorState,
  PROMPT_EDITOR_RECEIVE_TAG,
  type PromptEditorPluginOptions,
  type PromptEditorPluginState,
  type PromptEditorSubmitOptions,
} from './runtime';
import {
  maxEdgeDepth,
  sanitizePastedNodesToPromptLines,
  toPlainTextSlice,
} from './sanitize';
import { createPromptSlotDecoration, promptEditorJumpSlot } from './slots';

export {
  defaultParseValue,
  defaultSerializeValue,
  nextPromptCiteKey,
  PROMPT_CITE_TYPE,
  type PromptCiteElement,
  type PromptCiteInsertResult,
  PROMPT_EDITOR_RECEIVE_TAG,
  promptEditorInsertCite,
  promptEditorInsertMention,
  promptEditorInsertText,
  promptEditorJumpSlot,
  type PromptEditorPluginOptions,
  type PromptEditorPluginState,
  promptEditorRemoveCite,
  type PromptEditorSubmitOptions,
  promptEditorUpdateCiteComment,
  splitPromptMessageAtPoint,
};

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

/** Headless plugin managing chat prompt messages, typed mention/cite chips, and submit behavior. */
export const PromptEditorPlugin = definePlugin<PromptEditorPluginOptions>({
  build: ({ options }) => [
    nodeSchema({
      group: 'inline',
      inline: true,
      type: PROMPT_CITE_TYPE,
      void: true,
    }),
    provide(domElementSpecFacet, {
      renderer: (el) =>
        draw({
          attrs: {
            'data-prompt-cite':
              typeof el.citeKey === 'string' ? el.citeKey : '',
          },
          children: [],
          tag: 'span',
        }),
      type: PROMPT_CITE_TYPE,
    }),
    provide(pluginStoreFacet, {
      initialState: (editor): PromptEditorPluginState => ({
        ...initialPromptEditorState(),
        ...(typeof options.initialState === 'function'
          ? options.initialState(editor)
          : options.initialState),
      }),
      key: 'prompt_editor',
    }),
    provide(lifecycleFacet, {
      key: 'prompt_editor',
      mount: ({ editor }) => {
        getPromptEditorRuntime(editor);
      },
      onCommit: ({ editor, receipt }) => {
        getPromptEditorRuntime(editor).onCommit(receipt);
      },
    }),
    override(InsertSlice, ({ input, next, tx }) => {
      const rawContent = input.value.children;
      if (rawContent.length === 0) return next(input);

      const editor = editorOf(tx);
      const store = getPluginStore(
        editor,
        'prompt_editor'
      ) as unknown as StateStore<PromptEditorPluginState>;
      const isKnownChip =
        store.get('isKnownChip') ??
        options.initialState?.isKnownChip ??
        (() => false);
      const mentionType = getMentionType(editor);
      const existingChips = collectDocMentions(
        valueOf(tx).children,
        mentionType
      );

      const content = sanitizePastedNodesToPromptLines(
        rawContent,
        editor,
        mentionType,
        existingChips,
        isKnownChip
      );

      const openStart = Math.min(
        input.openStart,
        maxEdgeDepth(content, 'start')
      );
      const openEnd = Math.min(input.openEnd, maxEdgeDepth(content, 'end'));

      return next(sliceOf(content, openStart, openEnd));
    }),
    provide(
      dataTransferFormatFacet,
      {
        decode: (data) => toPlainTextSlice(data),
        type: 'text/plain',
      },
      { precedence: 'high' }
    ),
    provide(
      dataTransferFormatFacet,
      {
        decode: (data) => toPlainTextSlice(data),
        type: 'text/markdown',
      },
      { precedence: 'high' }
    ),
    createPromptSlotDecoration(),
    keymap('prompt_editor', {
      newline: {
        handler: ({ editor }) => {
          if (editor.readOnly) return false;
          editor.update((tx) => {
            split(tx);
          });
          return true;
        },
        keys: 'shift+enter',
      },
      send: {
        handler: ({ editor }) => {
          if (editor.readOnly) return false;
          const store = getPluginStore(
            editor,
            'prompt_editor'
          ) as unknown as StateStore<PromptEditorPluginState>;
          const isMenuOpen =
            store.get('isMenuOpen') ??
            options.initialState?.isMenuOpen ??
            defaultIsMenuOpen;
          if (isMenuOpen(editor)) return false;
          getPromptEditorRuntime(editor).submit(editor);
          return true;
        },
        keys: 'enter',
      },
    }),
  ],
  key: 'prompt_editor',
  options: {},
});

/** Serializes the current prompt editor document into its wire string. */
export const promptEditorMessage = (editor: Editor): string =>
  getPromptEditorRuntime(editor).message(editor);

/** Returns whether an autocomplete trigger query is active at the caret. */
export const promptEditorIsTriggerActive = (editor: Editor): boolean =>
  getPromptEditorRuntime(editor).isTriggerActive(editor);

/** Triggers prompt submission through `onSubmit`. */
export const promptEditorSubmit = (
  editor: Editor,
  options?: PromptEditorSubmitOptions
): boolean => getPromptEditorRuntime(editor).submit(editor, options);

/** Synchronizes a controlled string value into the prompt editor without echo. */
export const promptEditorSyncValue = (editor: Editor, value: string): boolean =>
  getPromptEditorRuntime(editor).syncValue(editor, value);

/** Replaces the prompt editor document with `message` inside `target`. */
export const promptEditorSetMessage = (
  target: Editor | Transaction,
  message: string
): void => {
  if (isTx(target)) {
    const editor = editorOf(target);
    getPromptEditorRuntime(editor).setMessage(target, editor, message);
    return;
  }
  target.update((tx) => {
    getPromptEditorRuntime(target).setMessage(tx, target, message);
  });
};

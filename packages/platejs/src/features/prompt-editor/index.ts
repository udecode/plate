import { isPromptCite } from '../../ai/prompt';
import {
  childrenGet,
  commitListener,
  contentSliceFromJSON,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  type Editor,
  getPluginStore,
  isEditorComposing,
  keymap,
  lifecycleFacet,
  nodesSplit,
  override,
  pluginStoreFacet,
  provide,
  ReplaceSlice,
  schemaContribution,
  type Transaction,
} from '../../core';
import { htmlParseSlice } from '../../core/api-html';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
} from '../../core/tx-internal';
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

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** Headless plugin managing chat prompt messages, typed mention/cite chips, and submit behavior. */
export const PromptEditorPlugin = definePlugin<PromptEditorPluginOptions>({
  build: ({ options }) => [
    schemaContribution(
      {
        element: {
          inline: true,
          properties: {
            cite: {
              kind: 'json',
              required: true,
              validate: isPromptCite,
              validationVersion: 1,
            },
            citeKey: {
              kind: 'string',
              required: true,
              validate: isNonEmptyString,
              validationVersion: 1,
            },
          },
          type: PROMPT_CITE_TYPE,
          void: 'markable-inline',
        },
      },
      'prompt_editor'
    ),
    provide(pluginStoreFacet, {
      initialState: (): PromptEditorPluginState => ({
        ...initialPromptEditorState(),
        ...options.initialState,
      }),
      key: 'prompt_editor',
    }),
    provide(lifecycleFacet, {
      key: 'prompt_editor',
      mount: ({ editor }) => {
        getPromptEditorRuntime(editor);
      },
    }),
    provide(commitListener, ({ commit, editor }) => {
      getPromptEditorRuntime(editor).onCommit(commit);
    }),
    override(ReplaceSlice, ({ input, next, tx }) => {
      const rawSlice = input?.slice as
        | {
            readonly content?: readonly Descendant[];
            readonly openEnd?: number;
            readonly openStart?: number;
            readonly roots?: Record<string, readonly Descendant[]>;
          }
        | undefined;
      const rawContent = rawSlice?.content;
      if (!Array.isArray(rawContent) || rawContent.length === 0) return next();

      const editor = resolveEditorFromTarget(tx);
      const store = getPluginStore<PromptEditorPluginState>(
        editor,
        'prompt_editor'
      );
      const isKnownChip =
        store.get('isKnownChip') ??
        options.initialState?.isKnownChip ??
        (() => false);
      const mentionType = getMentionType(editor);
      const existingChips = collectDocMentions(
        childrenGet(editor),
        mentionType
      );
      for (const chip of collectDocMentions(tx.children(), mentionType)) {
        existingChips.add(chip);
      }

      const content = sanitizePastedNodesToPromptLines(
        rawContent,
        editor,
        mentionType,
        existingChips,
        isKnownChip
      );

      let roots: Record<string, readonly Descendant[]> | undefined;
      if (rawSlice?.roots) {
        roots = {};
        for (const [rootKey, rootNodes] of Object.entries(rawSlice.roots)) {
          roots[rootKey] = sanitizePastedNodesToPromptLines(
            rootNodes,
            editor,
            mentionType,
            existingChips,
            isKnownChip
          );
        }
      }

      const openStart = Math.min(
        typeof rawSlice?.openStart === 'number' ? rawSlice.openStart : 1,
        maxEdgeDepth(content, 'start')
      );
      const openEnd = Math.min(
        typeof rawSlice?.openEnd === 'number' ? rawSlice.openEnd : 1,
        maxEdgeDepth(content, 'end')
      );

      return next({
        ...input,
        slice: contentSliceFromJSON({
          content,
          openEnd,
          openStart,
          ...(roots ? { roots } : {}),
        }),
      });
    }),
    provide(dataTransferFormatFacet, {
      decode: ({ data, editor }) => {
        const parsed = htmlParseSlice(editor, data, {
          lossPolicy: 'allow',
        });

        return parsed.ok ? parsed.slice : null;
      },
      mimeType: 'text/html',
      scope: 'document',
    }),
    provide(dataTransferFormatFacet, {
      accept: (ctx) => {
        const { snapshot } = ctx as {
          readonly snapshot?: { readonly getData: (type: string) => string };
        };
        return !snapshot?.getData('text/html');
      },
      decode: ({ data }) => toPlainTextSlice(data),
      mimeType: 'text/plain',
      priority: 10,
      scope: 'document',
    }),
    provide(dataTransferFormatFacet, {
      decode: ({ data }) => toPlainTextSlice(data),
      mimeType: 'text/markdown',
      priority: 10,
      scope: 'document',
    }),
    createPromptSlotDecoration(),
    keymap('prompt_editor', {
      newline: {
        handler: ({ editor }) => {
          if (editor?.state.readOnly) return false;
          editor.update((tx) => {
            const sel = tx.selection();
            const blockIdx =
              sel?.kind === 'text'
                ? Math.min(sel.anchor.path[0] ?? 0, sel.focus.path[0] ?? 0)
                : null;
            const root = sel?.kind === 'text' ? sel.root : undefined;
            nodesSplit(tx);
            if (blockIdx !== null) {
              const nextIdx = blockIdx + 1;
              if (tx.children()[nextIdx]) {
                tx.setSelection({
                  anchor: { offset: 0, path: [nextIdx, 0] },
                  focus: { offset: 0, path: [nextIdx, 0] },
                  kind: 'text',
                  ...(root ? { root } : {}),
                });
              }
            }
          });
          return true;
        },
        keys: 'shift+enter',
      },
      send: {
        handler: ({ editor }) => {
          if (isEditorComposing(editor) || editor.state.readOnly) return false;
          const store = getPluginStore<PromptEditorPluginState>(
            editor,
            'prompt_editor'
          );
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

/** Triggers prompt submission through `onSubmit` or the closest HTML form. */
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
  if (isTransactionTarget(target)) {
    const editor = resolveEditorFromTarget(target);
    getPromptEditorRuntime(editor).setMessage(target, editor, message);
    return;
  }
  target.update((tx) => {
    getPromptEditorRuntime(target).setMessage(tx, target, message);
  });
};

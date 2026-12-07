import {
  BaseParagraphPlugin,
  ContentSlice,
  type DefinitionOf,
  type Descendant,
  type Editor,
  ElementApi,
  NodeApi,
  PLUGINS,
  RangeApi,
  TextApi,
  definePlugin,
  editorCommands,
  txLocate,
} from '../../../core';
import { BaseMentionPlugin } from '../../mention';

/** Commit tag applied by `PromptEditorPlugin.api.syncValue` so change listeners skip controlled echoes. */
export const PROMPT_EDITOR_RECEIVE_TAG = 'prompt-editor-receive';

const ACTIVE_AT_QUERY_RE = /(?:^|[\s"'])@[^\s]*$/;
const MENTION_TAG_RE = /<mention ref="([^"<>\r\n]+)">([^<>\r\n]*)<\/mention>/g;

const escapeMentionText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const unescapeMentionText = (text: string) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');

const normalizeMentionField = (text: string) => text.replace(/[\r\n]+/g, ' ');

const formatDefaultMention = ({
  label,
  ref,
}: {
  label?: string;
  ref: string;
}) => {
  const safeRef = escapeMentionText(normalizeMentionField(ref)).replaceAll(
    '"',
    '&quot;'
  );
  const safeLabel = escapeMentionText(normalizeMentionField(label ?? ref));

  return `<mention ref="${safeRef}">${safeLabel}</mention>`;
};

const getParagraphType = (editor: Editor): string => {
  const paragraph = editor.plugin(BaseParagraphPlugin);

  return paragraph.installed ? paragraph.schema.type : PLUGINS.paragraph;
};

const getMentionType = (editor: Editor): string | null => {
  const mention = editor.plugin(BaseMentionPlugin);

  return mention.installed ? mention.schema.type : null;
};

const isMentionElement = (
  node: Descendant,
  mentionType: string
): node is Descendant & { label?: string; ref: string } =>
  ElementApi.isElementType(node, mentionType) && typeof node.ref === 'string';

const toPlainTextSlice = (data: string, paragraphType: string) =>
  ContentSlice.fromJSON({
    content: data
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n')
      .map((line) => ({ children: [{ text: line }], type: paragraphType })),
    openEnd: 1,
    openStart: 1,
  });

const collectDocMentions = (
  nodes: readonly Descendant[],
  mentionType: string,
  out = new Set<string>()
) => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;
    if (isMentionElement(node, mentionType)) {
      out.add(`${node.ref}\0${node.label ?? node.ref}`);
    } else {
      collectDocMentions(node.children, mentionType, out);
    }
  }

  return out;
};

const maxEdgeDepth = (
  content: readonly Descendant[],
  edge: 'end' | 'start'
): number => {
  let depth = 0;
  let children = content;

  while (true) {
    const node = edge === 'start' ? children[0] : children.at(-1);

    if (!ElementApi.isElement(node)) return depth;
    depth += 1;
    ({ children } = node);
  }
};

const defaultIsMenuOpen = (editor: Editor): boolean => {
  const root = editor.api.dom.root();

  if (!root) return false;

  const listboxId = root.getAttribute('aria-controls');

  if (!listboxId) return false;

  const listbox = root.ownerDocument.getElementById(listboxId);

  if (!listbox) return false;

  return (
    listbox.getAttribute('aria-busy') === 'true' ||
    Boolean(listbox.querySelector('[role="option"]'))
  );
};

const defaultIsTriggerActive = (editor: Editor): boolean => {
  const selection = editor.read.selection();

  if (!selection || !RangeApi.isCollapsed(selection)) return false;

  const entry = editor.read.nodes.get(selection.anchor.path);

  if (!entry || !TextApi.isText(entry[0])) return false;

  const beforeCaret = entry[0].text.slice(0, selection.anchor.offset);

  return ACTIVE_AT_QUERY_RE.test(beforeCaret);
};

const defaultSerializeValue = (
  children: readonly Descendant[],
  editor: Editor
): string => {
  const mentionType = getMentionType(editor);

  return children
    .map((block) => {
      if (!ElementApi.isElement(block)) return '';

      return block.children
        .map((node) => {
          if (mentionType && isMentionElement(node, mentionType)) {
            return formatDefaultMention(node);
          }

          return NodeApi.string(node);
        })
        .join('');
    })
    .join('\n');
};

const defaultParseValue = (message: string, editor: Editor): Descendant[] => {
  const paragraphType = getParagraphType(editor);
  const mentionType = getMentionType(editor);

  return message.split('\n').map((line) => {
    if (!mentionType) {
      return { children: [{ text: line }], type: paragraphType };
    }

    const children: Descendant[] = [];
    let textStart = 0;

    for (const match of line.matchAll(MENTION_TAG_RE)) {
      const rawRef = match[1];

      if (!rawRef?.trim()) continue;

      const before = line.slice(textStart, match.index);

      if (before) children.push({ text: before });

      const prev = children.at(-1);

      if (!prev || ElementApi.isElement(prev)) {
        children.push({ text: '' });
      }

      const label = unescapeMentionText(match[2] ?? '');

      children.push({
        children: [{ text: '' }],
        ...(label.trim().length > 0 ? { label } : {}),
        ref: unescapeMentionText(rawRef),
        type: mentionType,
      });

      textStart = match.index + match[0].length;
    }

    const tail = line.slice(textStart);

    if (tail) children.push({ text: tail });

    const last = children.at(-1);

    if (!last || ElementApi.isElement(last)) {
      children.push({ text: '' });
    }

    return { children, type: paragraphType };
  });
};

const submitClosestForm = (editor: Editor): boolean => {
  const root = editor.api.dom.root();
  const form = root?.closest('form');

  if (!form) return false;

  const view = form.ownerDocument.defaultView;
  const ButtonCtor = view?.HTMLButtonElement ?? globalThis.HTMLButtonElement;
  const InputCtor = view?.HTMLInputElement ?? globalThis.HTMLInputElement;

  const send = Array.from(form.elements).find(
    (control): control is HTMLButtonElement | HTMLInputElement =>
      ((typeof ButtonCtor === 'function' && control instanceof ButtonCtor) ||
        (typeof InputCtor === 'function' && control instanceof InputCtor)) &&
      control.type === 'submit'
  );

  if (!send || send.disabled) return false;

  send.click();

  return true;
};

/** Reactive store state and callbacks owned by `PromptEditorPlugin`. */
export type PromptEditorPluginState = {
  /**
   * Returns true when a pasted mention chip is allowed in this field. Unknown
   * chips flatten to their label text unless already present in the draft.
   */
  isKnownChip: (ref: string, label: string) => boolean;
  /**
   * Returns true while an attached combobox menu shows options or is loading,
   * preventing plain `Enter` from submitting.
   */
  isMenuOpen: (editor: Editor) => boolean;
  /** True while `api.syncValue` is applying an external controlled value. */
  isReceiving: boolean;
  /**
   * Returns true while an autocomplete trigger is active at the caret,
   * suppressing inline Copilot completions.
   */
  isTriggerActive: (editor: Editor) => boolean;
  /**
   * Runs on IME-safe plain `Enter` outside open combobox menus and on
   * `api.submit()`. When `null`, submits the closest HTML `<form>`'s first
   * submit control if enabled. Return `false` to indicate no submission ran.
   */
  onSubmit:
    | ((context: { editor: Editor; message: string }) => boolean | void)
    | null;
  /** Parses a serialized prompt string into top-level editor blocks. */
  parseValue: (message: string, editor: Editor) => Descendant[];
  /** Serializes top-level editor blocks into a prompt string. */
  serializeValue: (children: readonly Descendant[], editor: Editor) => string;
};

const initialState = (): PromptEditorPluginState => ({
  isKnownChip: () => false,
  isMenuOpen: defaultIsMenuOpen,
  isReceiving: false,
  isTriggerActive: defaultIsTriggerActive,
  onSubmit: null,
  parseValue: defaultParseValue,
  serializeValue: defaultSerializeValue,
});

/**
 * Headless prompt-editor core plugin owning literal plain/Markdown paste
 * normalization, unknown-chip stripping, active-trigger Copilot suppression,
 * IME-safe plain Enter submission, and controlled value sync.
 */
export const PromptEditorPlugin = definePlugin(PLUGINS.promptEditor, {
  initialState,
})
  .extend(({ editor, store }) => ({
    commands: ({ around }) => [
      // Pasted mention chips keep their ref only when offered by this field or
      // already present in the current draft.
      around(editorCommands.replaceSlice, ({ input, next, state }) => {
        const mentionType = getMentionType(editor);

        if (!mentionType) return next();

        const { isKnownChip } = store.get();
        const existingChips = collectDocMentions(state.children(), mentionType);
        let changed = false;

        const keepKnownChips = (nodes: readonly Descendant[]): Descendant[] =>
          nodes.map((node) => {
            if (!ElementApi.isElement(node)) return node;

            if (!isMentionElement(node, mentionType)) {
              const nextChildren = keepKnownChips(node.children);

              return nextChildren.every(
                (child, index) => child === node.children[index]
              )
                ? node
                : { ...node, children: nextChildren };
            }

            const label = node.label ?? node.ref;
            const known =
              existingChips.has(`${node.ref}\0${label}`) ||
              isKnownChip(node.ref, label);

            if (known) return node;

            changed = true;

            return { text: label };
          });

        const nextContent = keepKnownChips(input.slice.content);
        const nextRoots = input.slice.roots
          ? Object.fromEntries(
              Object.entries(input.slice.roots).map(([rootKey, children]) => [
                rootKey,
                keepKnownChips(children),
              ])
            )
          : undefined;

        if (!changed) return next();

        return next({
          ...input,
          slice: ContentSlice.fromJSON({
            content: nextContent,
            openEnd: Math.min(
              input.slice.openEnd,
              maxEdgeDepth(nextContent, 'end')
            ),
            openStart: Math.min(
              input.slice.openStart,
              maxEdgeDepth(nextContent, 'start')
            ),
            ...(nextRoots ? { roots: nextRoots } : {}),
          }),
        });
      }),
    ],
    dataTransferFormats: [
      {
        accept: ({ snapshot }) => !snapshot.getData('text/html'),
        decode: ({ data }) => toPlainTextSlice(data, getParagraphType(editor)),
        mimeType: 'text/plain',
        priority: 10,
        scope: 'document',
      },
      {
        decode: ({ data }) => toPlainTextSlice(data, getParagraphType(editor)),
        mimeType: 'text/markdown',
        priority: 10,
        scope: 'document',
      },
    ],
    read: ({ state }) => ({
      isTriggerActive: () => store.get().isTriggerActive(editor),
      message: () => store.get().serializeValue(state.children(), editor),
    }),
    update: ({ tx }) => ({
      setMessage: txLocate(false, (message: string) => {
        const hadSelection = tx.selection() !== null;
        const parsed = store.get().parseValue(message, editor);
        const children =
          parsed.length > 0
            ? parsed
            : [{ children: [{ text: '' }], type: getParagraphType(editor) }];

        tx.value.replace({ children });

        const end = tx.points.end([]);

        if (hadSelection && end) tx.selection.set(end);
      }),
    }),
  }))
  .extend(({ editor, store, update }) => {
    let commitSeq = 0;
    let receiveDepth = 0;
    let lastSynced: {
      children: readonly Descendant[];
      value: string;
    } | null = null;

    return {
      api: () => ({
        /**
         * Runs IME-safe, menu-safe prompt submission. Direct callers handling raw
         * keydown events should still guard Safari's post-`compositionend`
         * `keyCode === 229` confirmation event via `isComposingKeyEvent`.
         */
        submit: (): boolean => {
          if (editor.read.view.isComposing() || editor.read.view.isReadOnly()) {
            return false;
          }

          const { isMenuOpen, onSubmit, serializeValue } = store.get();

          if (isMenuOpen(editor)) return false;

          if (onSubmit) {
            const message = serializeValue(editor.read.children(), editor);

            return onSubmit({ editor, message }) !== false;
          }

          return submitClosestForm(editor);
        },
        /**
         * Syncs an external controlled prompt string into the editor without
         * emitting a user-edit history step or echoing controlled changes.
         */
        syncValue: (value: string): boolean => {
          const currentChildren = editor.read.children();

          if (
            lastSynced &&
            lastSynced.value === value &&
            lastSynced.children === currentChildren
          ) {
            return false;
          }

          const currentMessage = store
            .get()
            .serializeValue(currentChildren, editor);

          if (currentMessage === value) {
            lastSynced = { children: currentChildren, value };

            return false;
          }

          const seqBefore = commitSeq;

          receiveDepth += 1;
          if (receiveDepth === 1) store.set({ isReceiving: true });

          try {
            update({
              history: 'skip',
              tags: PROMPT_EDITOR_RECEIVE_TAG,
            }).setMessage(value);
          } finally {
            receiveDepth -= 1;
            if (receiveDepth === 0) store.set({ isReceiving: false });
          }

          lastSynced =
            commitSeq === seqBefore + 1
              ? { children: editor.read.children(), value }
              : null;

          return true;
        },
      }),
      on: {
        commit: ({ commit }) => {
          if (!commit.changes.empty) {
            commitSeq += 1;
            if (!commit.tags.includes(PROMPT_EDITOR_RECEIVE_TAG)) {
              lastSynced = null;
            }
          }
        },
      },
    };
  })
  .extend(({ api }) => ({
    shortcuts: {
      send: {
        keys: 'enter',
        handler: () => {
          api.submit();
        },
      },
    },
  }));

/** Type definition of `PromptEditorPlugin`. */
export type PromptEditorDefinition = DefinitionOf<typeof PromptEditorPlugin>;

import {
  definePlugin,
  type Descendant,
  type Editor,
  getPlainText,
} from '../../core';

export const PROMPT_EDITOR_RECEIVE_TAG = 'prompt-editor-receive';

export type PromptEditorPluginState = {
  isKnownChip: (ref: string, label: string) => boolean;
  isMenuOpen: (editor: Editor) => boolean;
  isReceiving: boolean;
  isTriggerActive: (editor: Editor) => boolean;
  onSubmit:
    | ((context: { editor: Editor; message: string }) => boolean | void)
    | null;
  parseValue: (message: string, editor: Editor) => Descendant[];
  serializeValue: (children: readonly Descendant[], editor: Editor) => string;
};

export interface PromptEditorPluginOptions {
  readonly initialState?: Partial<PromptEditorPluginState>;
  readonly [key: string]: unknown;
}

const defaultParseValue = (message: string): Descendant[] =>
  message.split('\n').map((line) => ({
    children: [{ text: line }],
    type: 'paragraph',
  }));

const defaultSerializeValue = (children: readonly Descendant[]): string =>
  children.map((block) => getPlainText([block])).join('\n');

const defaultPromptEditorOptions: PromptEditorPluginOptions = {};

export const PromptEditorPlugin = definePlugin({
  api: ({ editor, options, state }) => {
    const initial = options.initialState;
    const getSerialize = () =>
      initial?.serializeValue ??
      state.get('serializeValue') ??
      defaultSerializeValue;
    const getParse = () =>
      initial?.parseValue ?? state.get('parseValue') ?? defaultParseValue;
    const replaceMessage = (value: string, origin: string): boolean => {
      const current = getSerialize()(editor.read.children(), editor);
      if (current === value) return false;
      const parsed = getParse()(value, editor);
      editor.tx(
        (tx) => {
          const count = editor.read.children().length;
          if (count > 0) tx.removeNodes([], 0, count);
          tx.insertNodes(
            [],
            0,
            parsed.length > 0
              ? parsed
              : [{ children: [{ text: '' }], type: 'paragraph' }]
          );
        },
        { merge: false, origin }
      );
      return true;
    };
    return {
      getMessage: (): string => getSerialize()(editor.read.children(), editor),
      isTriggerActive: (): boolean => {
        const check = initial?.isTriggerActive ?? state.get('isTriggerActive');
        return check ? check(editor) : false;
      },
      message: (): string => getSerialize()(editor.read.children(), editor),
      submit: (): boolean => {
        const isMenuOpen = initial?.isMenuOpen ?? state.get('isMenuOpen');
        if (isMenuOpen?.(editor)) return false;
        const onSubmit = state.get('onSubmit') ?? initial?.onSubmit ?? null;
        if (onSubmit) {
          const message = getSerialize()(editor.read.children(), editor);
          return onSubmit({ editor, message }) !== false;
        }
        return false;
      },
      syncValue: (value: string): boolean =>
        replaceMessage(value, PROMPT_EDITOR_RECEIVE_TAG),
    };
  },
  commands: ({ editor, options, state }) => {
    const initial = options.initialState;
    const getSerialize = () =>
      initial?.serializeValue ??
      state.get('serializeValue') ??
      defaultSerializeValue;
    const getParse = () =>
      initial?.parseValue ?? state.get('parseValue') ?? defaultParseValue;
    return {
      setMessage: (value: string): boolean => {
        const current = getSerialize()(editor.read.children(), editor);
        if (current === value) return false;
        const parsed = getParse()(value, editor);
        const committed = editor.tx((tx) => {
          const count = editor.read.children().length;
          if (count > 0) tx.removeNodes([], 0, count);
          tx.insertNodes(
            [],
            0,
            parsed.length > 0
              ? parsed
              : [{ children: [{ text: '' }], type: 'paragraph' }]
          );
        });
        return committed !== null;
      },
    };
  },
  key: 'prompt_editor',
  node: { inline: true, type: 'prompt_chip', void: true },
  options: defaultPromptEditorOptions,
  stateFields: () => ({
    isKnownChip: (() => false) as PromptEditorPluginState['isKnownChip'],
    isMenuOpen: (() => false) as PromptEditorPluginState['isMenuOpen'],
    isReceiving: false,
    isTriggerActive: (() =>
      false) as PromptEditorPluginState['isTriggerActive'],
    onSubmit: null as PromptEditorPluginState['onSubmit'],
    parseValue: defaultParseValue as PromptEditorPluginState['parseValue'],
    serializeValue:
      defaultSerializeValue as PromptEditorPluginState['serializeValue'],
  }),
});

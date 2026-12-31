import type { PromptSlotSpec } from '../../agent/prompt';
import {
  allBlocks,
  blockOf,
  type Editor,
  getPluginStore,
  hasEdits,
  hasPlugin,
  isCollapsed,
  type NodeJSON,
  pluginOptions,
  point,
  type Point,
  rangeOf,
  type Receipt,
  replace,
  select,
  selectionOf,
  type StateStore,
  textOf,
  type Transaction,
  valueOf,
} from '../../core';
import { defaultParseValue, defaultSerializeValue } from './codec';

/** Commit tag attached to controlled `promptEditorSyncValue` updates. */
export const PROMPT_EDITOR_RECEIVE_TAG = 'prompt-editor-receive';

const EMPTY_SLOTS: readonly PromptSlotSpec[] = [];

export const defaultIsMenuOpen = (_editor: Editor): boolean => false;

const defaultIsCodeContext = (_editor: Editor, _at?: Point): boolean => false;

const defaultIsTriggerActive = (editor: Editor): boolean => {
  const range = rangeOf(selectionOf(editor));
  if (!range || !isCollapsed(range)) return false;
  const blk = blockOf(editor, range.anchor);
  if (!blk) return false;
  const text = textOf(editor, blk.key);
  const offset = Math.max(0, range.anchor.pos - blk.start);
  const before = text.slice(0, offset);
  return /(?:^|\s)[@#$]\S*$/.test(before) || /^\/\S*$/.test(before);
};

/** Plugin state governing prompt serialization, slots, chip allowlisting, and submission. */
export type PromptEditorPluginState = {
  isCodeContext: (editor: Editor, point?: Point) => boolean;
  isKnownChip: (ref: string, label: string) => boolean;
  isMenuOpen: (editor: Editor) => boolean;
  isReceiving: boolean;
  isTriggerActive: (editor: Editor) => boolean;
  onBeforeSubmit: ((editor: Editor) => void) | null;
  onSubmit:
    | ((ctx: {
        readonly editor: Editor;
        readonly message: string;
      }) => boolean | void)
    | null;
  parseValue: (message: string, editor: Editor) => NodeJSON[];
  serializeValue: (children: readonly NodeJSON[], editor: Editor) => string;
  slots: readonly PromptSlotSpec[];
};

/** Options for `promptEditorSubmit`. */
export type PromptEditorSubmitOptions = Readonly<{
  /** Skip `onBeforeSubmit` when the caller has already flushed state to its form. */
  skipBeforeSubmit?: boolean;
}>;

/** Configuration options for `PromptEditorPlugin`. */
export interface PromptEditorPluginOptions {
  readonly initialState?: Partial<PromptEditorPluginState>;
  readonly [key: string]: unknown;
}

export type PromptEditorRuntime = {
  isReceiving: () => boolean;
  isTriggerActive: (editor: Editor) => boolean;
  message: (editor: Editor) => string;
  onCommit: (receipt: Receipt) => void;
  setMessage: (tx: Transaction, editor: Editor, message: string) => void;
  submit: (editor: Editor, options?: PromptEditorSubmitOptions) => boolean;
  syncValue: (editor: Editor, value: string) => boolean;
};

const PROMPT_EDITOR_RUNTIMES = new WeakMap<Editor, PromptEditorRuntime>();

export const initialPromptEditorState = (): PromptEditorPluginState => ({
  isCodeContext: defaultIsCodeContext,
  isKnownChip: () => false,
  isMenuOpen: defaultIsMenuOpen,
  isReceiving: false,
  isTriggerActive: defaultIsTriggerActive,
  onBeforeSubmit: null,
  onSubmit: null,
  parseValue: defaultParseValue,
  serializeValue: defaultSerializeValue,
  slots: EMPTY_SLOTS,
});

const applySetMessageInTx = (
  tx: Transaction,
  editor: Editor,
  parseValue: (message: string, editor: Editor) => NodeJSON[],
  message: string
): void => {
  const hadSelection = selectionOf(tx) !== null;
  const parsed = parseValue(message, editor);
  const nextChildren: NodeJSON[] =
    Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : [{ children: [], type: 'paragraph' }];

  const size = tx.state.doc.size();
  replace(tx, 0, size, undefined, nextChildren);

  if (hadSelection) {
    const last = allBlocks(tx).at(-1);
    if (last) select(tx, point(last.end, last.root));
  }
};

const createPromptEditorRuntime = (editor: Editor): PromptEditorRuntime => {
  const store = getPluginStore(
    editor,
    'prompt_editor'
  ) as unknown as StateStore<PromptEditorPluginState>;
  const initial = pluginOptions<PromptEditorPluginOptions>(
    editor,
    'prompt_editor'
  )?.initialState;

  let commitSeq = 0;
  let receiveDepth = 0;
  let cachedDoc: object | null = null;
  let cachedSerialize: PromptEditorPluginState['serializeValue'] | null = null;
  let cachedValue = '';
  let lastSyncedDoc: object | null = null;
  let lastSyncedValue = '';

  const getSerialize = () =>
    store.get('serializeValue') ??
    initial?.serializeValue ??
    defaultSerializeValue;
  const getParse = () =>
    store.get('parseValue') ?? initial?.parseValue ?? defaultParseValue;
  const getIsMenuOpen = () =>
    store.get('isMenuOpen') ?? initial?.isMenuOpen ?? defaultIsMenuOpen;
  const getIsTriggerActive = () =>
    store.get('isTriggerActive') ??
    initial?.isTriggerActive ??
    defaultIsTriggerActive;
  const getOnBeforeSubmit = () =>
    store.get('onBeforeSubmit') ?? initial?.onBeforeSubmit ?? null;
  const getOnSubmit = () => store.get('onSubmit') ?? initial?.onSubmit ?? null;

  const isReceivingFor = (): boolean =>
    receiveDepth > 0 || Boolean(store.get('isReceiving'));

  const isTriggerActiveFor = (target: Editor): boolean =>
    getIsTriggerActive()(target);

  const messageFor = (target: Editor): string => {
    const serializeValue = getSerialize();
    if (cachedDoc === target.doc && cachedSerialize === serializeValue) {
      return cachedValue;
    }
    const serialized = serializeValue(valueOf(target).children, target);
    cachedDoc = target.doc;
    cachedSerialize = serializeValue;
    cachedValue = serialized;
    return serialized;
  };

  const submitFor = (
    target: Editor,
    options?: PromptEditorSubmitOptions
  ): boolean => {
    if (target.readOnly) return false;
    if (getIsMenuOpen()(target)) return false;

    const onBeforeSubmit = options?.skipBeforeSubmit
      ? null
      : getOnBeforeSubmit();
    const onSubmit = getOnSubmit();
    if (!onSubmit) return false;
    onBeforeSubmit?.(target);
    const message = messageFor(target);
    return onSubmit({ editor: target, message }) !== false;
  };

  const syncValueFor = (target: Editor, value: string): boolean => {
    if (target.readOnly) return false;
    if (lastSyncedDoc === target.doc && lastSyncedValue === value) return false;
    if (messageFor(target) === value) return false;

    const seqBefore = commitSeq;
    receiveDepth += 1;
    store.set({ isReceiving: true });
    try {
      target.update(
        (tx) => {
          applySetMessageInTx(tx, target, getParse(), value);
        },
        { save: false, tags: [PROMPT_EDITOR_RECEIVE_TAG] }
      );
    } finally {
      receiveDepth -= 1;
      if (receiveDepth === 0) store.set({ isReceiving: false });
    }

    cachedDoc = null;
    if (commitSeq === seqBefore + 1) {
      lastSyncedDoc = target.doc;
      lastSyncedValue = value;
    } else {
      lastSyncedDoc = null;
    }
    return true;
  };

  const rt: PromptEditorRuntime = {
    isReceiving: isReceivingFor,
    isTriggerActive: isTriggerActiveFor,
    message: messageFor,
    onCommit: (receipt) => {
      if (hasEdits(receipt)) {
        commitSeq += 1;
        if (!receipt.change.tags.includes(PROMPT_EDITOR_RECEIVE_TAG)) {
          cachedDoc = null;
          lastSyncedDoc = null;
        }
      }
    },
    setMessage: (tx, target, message) =>
      applySetMessageInTx(tx, target, getParse(), message),
    submit: submitFor,
    syncValue: syncValueFor,
  };

  PROMPT_EDITOR_RUNTIMES.set(editor, rt);
  return rt;
};

export const getPromptEditorRuntime = (editor: Editor): PromptEditorRuntime => {
  let rt = PROMPT_EDITOR_RUNTIMES.get(editor);
  if (!rt && hasPlugin(editor, 'prompt_editor')) {
    rt = createPromptEditorRuntime(editor);
  }
  if (!rt) {
    throw new Error('PromptEditorPlugin is not installed on this editor.');
  }
  return rt;
};

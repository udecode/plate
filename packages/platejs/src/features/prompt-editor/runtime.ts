import type { PromptSlotSpec } from '../../ai/prompt';
import {
  childrenGet,
  type Commit,
  type Descendant,
  type Editor,
  getEditableElement,
  getEditorRootElement,
  getPluginStore,
  hasPlugin,
  type InternalSession,
  isEditorComposing,
  isElementNode,
  isTextNode,
  nodeGet,
  nodesInsert,
  nodesReplaceChildren,
  type Path,
  type Point,
  pluginOptions,
  PromptEditorPolicyPort,
  rangeIsCollapsed,
  selectionGet,
  type Transaction,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import { defaultParseValue, defaultSerializeValue } from './codec';

/** Commit tag attached to controlled `promptEditorSyncValue` updates. */
export const PROMPT_EDITOR_RECEIVE_TAG = 'prompt-editor-receive';

const EMPTY_SLOTS: readonly PromptSlotSpec[] = [];

type DomElementLike = {
  closest?: (selector: string) => DomFormLike | null;
};

type DomControlLike = {
  click?: () => void;
  disabled?: boolean;
  tagName?: string;
  type?: string;
};

type DomFormLike = {
  elements?: ArrayLike<DomControlLike>;
};

export const defaultIsMenuOpen = (_editor: Editor): boolean => false;

const defaultIsCodeContext = (_editor: Editor, _point?: Point): boolean =>
  false;

const defaultIsTriggerActive = (editor: Editor): boolean => {
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text' || !rangeIsCollapsed(sel)) return false;
  const node = nodeGet(editor, sel.anchor.path, sel.root);
  if (!node || !isTextNode(node)) return false;
  const before = node.text.slice(0, sel.anchor.offset);
  return /(?:^|\s)[@#$]\S*$/.test(before) || /^\/\S*$/.test(before);
};

const submitClosestForm = (
  editor: Editor,
  onBeforeSubmit?: ((editor: Editor) => void) | null
): boolean => {
  const root: DomElementLike | null | undefined =
    getEditorRootElement(editor) ?? getEditableElement(editor);
  const form = root?.closest?.('form');
  if (!form?.elements) return false;

  onBeforeSubmit?.(editor);

  const send = Array.from(form.elements).find(
    (control): control is DomControlLike => {
      const tag = control?.tagName?.toUpperCase();
      return (tag === 'BUTTON' || tag === 'INPUT') && control.type === 'submit';
    }
  );

  if (!send || send.disabled || typeof send.click !== 'function') return false;
  send.click();
  return true;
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
  parseValue: (message: string, editor: Editor) => Descendant[];
  serializeValue: (children: readonly Descendant[], editor: Editor) => string;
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
  onCommit: (commit: Commit) => void;
  setMessage: (tx: Transaction, editor: Editor, message: string) => void;
  submit: (editor: Editor, options?: PromptEditorSubmitOptions) => boolean;
  syncValue: (editor: Editor, value: string) => boolean;
};

const PROMPT_EDITOR_RUNTIMES = new WeakMap<object, PromptEditorRuntime>();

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
  parseValue: (message: string, editor: Editor) => Descendant[],
  message: string
): void => {
  const hadSelection = tx.selection() !== null;
  const parsed = parseValue(message, editor);
  const nextChildren: Descendant[] =
    Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : [{ children: [{ text: '' }], type: 'paragraph' }];

  const currentCount = tx.children().length;
  if (currentCount > 0) {
    nodesReplaceChildren(tx, [], { at: [], count: currentCount, index: 0 });
  }
  nodesInsert(tx, nextChildren, { at: [0] });

  if (hadSelection) {
    const lastBlockIdx = nextChildren.length - 1;
    const lastBlock = nextChildren[lastBlockIdx];
    const lastLeafIdx =
      isElementNode(lastBlock) && lastBlock.children.length > 0
        ? lastBlock.children.length - 1
        : 0;
    const lastLeaf = isElementNode(lastBlock)
      ? lastBlock.children[lastLeafIdx]
      : undefined;
    const offset = isTextNode(lastLeaf) ? lastLeaf.text.length : 0;
    const endPath: Path = [lastBlockIdx, lastLeafIdx];
    const { root } = editor.state;
    tx.setSelection({
      anchor: { offset, path: endPath },
      focus: { offset, path: endPath },
      kind: 'text',
      ...(root ? { root } : {}),
    });
  }
};

const createPromptEditorRuntime = (editor: Editor): PromptEditorRuntime => {
  const store = getPluginStore<PromptEditorPluginState>(
    editor,
    'prompt_editor'
  );
  const initial = pluginOptions<PromptEditorPluginOptions>(
    editor,
    'prompt_editor'
  )?.initialState;

  let commitSeq = 0;
  let receiveDepth = 0;
  type CachedValue = {
    children: readonly Descendant[];
    serializeValue: PromptEditorPluginState['serializeValue'];
    value: string;
  };
  const lastSerializedByRoot = new Map<string, CachedValue>();
  const lastSyncedRawByRoot = new Map<string, CachedValue>();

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
    const rootKey = target.state.root ?? 'main';
    const currentChildren = childrenGet(target);
    const serializeValue = getSerialize();
    const cached = lastSerializedByRoot.get(rootKey);

    if (
      cached &&
      cached.children === currentChildren &&
      cached.serializeValue === serializeValue
    ) {
      return cached.value;
    }

    const serialized = serializeValue(currentChildren, target);

    lastSerializedByRoot.set(rootKey, {
      children: currentChildren,
      serializeValue,
      value: serialized,
    });

    return serialized;
  };

  const submitFor = (
    target: Editor,
    options?: PromptEditorSubmitOptions
  ): boolean => {
    if (isEditorComposing(target) || target.state.readOnly) return false;
    if (getIsMenuOpen()(target)) return false;

    const onBeforeSubmit = options?.skipBeforeSubmit
      ? null
      : getOnBeforeSubmit();
    const onSubmit = getOnSubmit();
    if (onSubmit) {
      onBeforeSubmit?.(target);
      const message = messageFor(target);
      return onSubmit({ editor: target, message }) !== false;
    }
    return submitClosestForm(target, onBeforeSubmit);
  };

  const syncValueFor = (target: Editor, value: string): boolean => {
    if (target.state.readOnly) return false;
    const rootKey = target.state.root ?? 'main';
    const currentChildren = childrenGet(target);
    const serializeValue = getSerialize();
    const lastSyncedRaw = lastSyncedRawByRoot.get(rootKey);
    if (
      lastSyncedRaw &&
      lastSyncedRaw.value === value &&
      lastSyncedRaw.children === currentChildren &&
      lastSyncedRaw.serializeValue === serializeValue
    ) {
      return false;
    }
    if (messageFor(target) === value) {
      return false;
    }

    const seqBefore = commitSeq;
    receiveDepth += 1;
    store.set({ isReceiving: true });
    try {
      target.update(
        { history: 'skip', tags: [PROMPT_EDITOR_RECEIVE_TAG] },
        (tx) => {
          applySetMessageInTx(tx, target, getParse(), value);
        }
      );
    } finally {
      receiveDepth -= 1;
      if (receiveDepth === 0) store.set({ isReceiving: false });
    }

    lastSerializedByRoot.delete(rootKey);
    if (commitSeq === seqBefore + 1) {
      lastSyncedRawByRoot.set(rootKey, {
        children: childrenGet(target),
        serializeValue,
        value,
      });
    } else {
      lastSyncedRawByRoot.delete(rootKey);
    }
    return true;
  };

  const rt: PromptEditorRuntime = {
    isReceiving: isReceivingFor,
    isTriggerActive: isTriggerActiveFor,
    message: messageFor,
    onCommit: (commit) => {
      if (commit?.docChanged) {
        commitSeq += 1;
        if (!commit.tags?.includes(PROMPT_EDITOR_RECEIVE_TAG)) {
          lastSerializedByRoot.clear();
          lastSyncedRawByRoot.clear();
        }
      }
    },
    setMessage: (tx, target, message) =>
      applySetMessageInTx(tx, target, getParse(), message),
    submit: submitFor,
    syncValue: syncValueFor,
  };

  const rawSession = getRawSession(editor);
  PROMPT_EDITOR_RUNTIMES.set(rawSession, rt);
  (rawSession as InternalSession).replacePort(PromptEditorPolicyPort, {
    isReceiving: (ed: Editor) => getPromptEditorRuntime(ed).isReceiving(),
    isTriggerActive: (ed: Editor) =>
      getPromptEditorRuntime(ed).isTriggerActive(ed),
    receiveTag: PROMPT_EDITOR_RECEIVE_TAG,
  });
  return rt;
};

export const getPromptEditorRuntime = (editor: Editor): PromptEditorRuntime => {
  const session = getRawSession(editor);
  let rt = PROMPT_EDITOR_RUNTIMES.get(session);
  if (!rt && hasPlugin(editor, 'prompt_editor')) {
    rt = createPromptEditorRuntime(editor);
  }
  if (!rt) {
    throw new Error('PromptEditorPlugin is not installed on this editor.');
  }
  return rt;
};

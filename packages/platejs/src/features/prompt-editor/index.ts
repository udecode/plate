import {
  ContentSlice,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Transaction,
} from '../../core';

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
  readonly label?: string;
  readonly ref: string;
}) => {
  const safeRef = escapeMentionText(normalizeMentionField(ref)).replaceAll(
    '"',
    '&quot;'
  );
  const safeLabel = escapeMentionText(normalizeMentionField(label ?? ref));

  return `<mention ref="${safeRef}">${safeLabel}</mention>`;
};

const getMentionType = (editor: Editor): string | null => {
  const mention = editor.plugin({ key: 'mention' }) as unknown as
    | {
        readonly installed?: boolean;
        readonly schema?: { readonly type?: string };
      }
    | undefined;
  if (mention?.installed) return mention.schema?.type ?? 'mention';
  return editor.kit.pluginsByKey.has('mention') ? 'mention' : null;
};

const isMentionElement = (
  node: Descendant,
  mentionType: string
): node is ElementNode & { readonly label?: string; readonly ref: string } =>
  isElementNode(node) &&
  node.type === mentionType &&
  typeof (node as { readonly ref?: unknown }).ref === 'string';

const collectDocMentions = (
  nodes: readonly Descendant[],
  mentionType: string,
  out = new Set<string>()
): Set<string> => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isMentionElement(node, mentionType)) {
      const label =
        typeof node.label === 'string' && node.label.length > 0
          ? node.label
          : node.ref;
      out.add(`${node.ref}\0${label}`);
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
    if (!node || !isElementNode(node)) return depth;
    depth += 1;
    ({ children } = node);
  }
};

interface DomElementLike {
  readonly closest?: (selector: string) => DomFormLike | null;
  readonly getAttribute: (name: string) => string | null;
  readonly ownerDocument?: {
    readonly getElementById: (id: string) => DomListboxLike | null;
  } | null;
}

interface DomListboxLike {
  readonly getAttribute: (name: string) => string | null;
  readonly querySelector: (selector: string) => unknown;
}

interface DomControlLike {
  readonly click?: () => void;
  readonly disabled?: boolean;
  readonly tagName?: string;
  readonly type?: string;
}

interface DomFormLike {
  readonly elements?: ArrayLike<DomControlLike>;
}

const defaultIsMenuOpen = (editor: Editor): boolean => {
  const root: DomElementLike | null | undefined =
    editor.api?.dom?.root?.() ?? editor.api?.dom?.editable?.();
  if (!root) return false;
  const listboxId = root.getAttribute('aria-controls');
  if (!listboxId) return false;
  const listbox = root.ownerDocument?.getElementById(listboxId);
  if (!listbox) return false;
  return (
    listbox.getAttribute('aria-busy') === 'true' ||
    Boolean(listbox.querySelector('[role="option"]'))
  );
};

const defaultIsTriggerActive = (editor: Editor): boolean => {
  const selection = editor.read.selection();
  if (
    !selection ||
    selection.kind !== 'text' ||
    !pathEquals(selection.anchor.path, selection.focus.path) ||
    selection.anchor.offset !== selection.focus.offset
  ) {
    return false;
  }
  const node = editor.read.node(selection.anchor.path, selection.root);
  if (!node || !isTextNode(node)) return false;
  const beforeCaret = node.text.slice(0, selection.anchor.offset);
  return ACTIVE_AT_QUERY_RE.test(beforeCaret);
};

const defaultSerializeValue = (
  children: readonly Descendant[],
  editor: Editor
): string => {
  const mentionType = getMentionType(editor);

  return children
    .map((block) => {
      if (!isElementNode(block)) return isTextNode(block) ? block.text : '';
      return block.children
        .map((node) => {
          if (mentionType && isMentionElement(node, mentionType)) {
            return formatDefaultMention(node);
          }
          return getPlainText([node]);
        })
        .join('');
    })
    .join('\n');
};

const defaultParseValue = (message: string, editor: Editor): Descendant[] => {
  const mentionType = getMentionType(editor);

  return message.split('\n').map((line) => {
    if (!mentionType) {
      return { children: [{ text: line }], type: 'paragraph' };
    }

    const children: Descendant[] = [];
    let textStart = 0;

    for (const match of line.matchAll(MENTION_TAG_RE)) {
      const rawRef = match[1];
      if (!rawRef?.trim()) continue;

      const before = line.slice(textStart, match.index);
      if (before) children.push({ text: before });

      const prev = children.at(-1);
      if (!prev || isElementNode(prev)) {
        children.push({ text: '' });
      }

      const label = unescapeMentionText(match[2] ?? '');
      const ref = unescapeMentionText(rawRef);
      children.push({
        children: [{ text: '' }],
        ...(label.trim().length > 0 ? { label } : {}),
        ref,
        type: mentionType,
        value: label.trim().length > 0 ? label : ref,
      });

      textStart = match.index + match[0].length;
    }

    const tail = line.slice(textStart);
    if (tail) children.push({ text: tail });

    const last = children.at(-1);
    if (!last || isElementNode(last)) {
      children.push({ text: '' });
    }

    return { children, type: 'paragraph' };
  });
};

const submitClosestForm = (editor: Editor): boolean => {
  const root: DomElementLike | null | undefined =
    editor.api?.dom?.root?.() ?? editor.api?.dom?.editable?.();
  const form = root?.closest?.('form');
  if (!form?.elements) return false;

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

const toPlainTextSlice = (data: string) =>
  ContentSlice.fromJSON({
    content: data
      .replaceAll('\r\n', '\n')
      .replaceAll('\r', '\n')
      .split('\n')
      .map((line) => ({ children: [{ text: line }], type: 'paragraph' })),
    openEnd: 1,
    openStart: 1,
  });

const hasStrippedMarks = (node: Descendant): boolean => {
  if (!isTextNode(node)) return false;
  for (const key of Object.keys(node)) {
    if (
      key !== 'text' &&
      (node as Readonly<Record<string, unknown>>)[key] !== undefined
    ) {
      return true;
    }
  }
  return false;
};

function flattenInlineToPromptNodes(
  nodes: readonly Descendant[],
  mentionType: string | null,
  existingChips: ReadonlySet<string>,
  isKnownChip: (ref: string, label: string) => boolean
): Descendant[] {
  const out: Descendant[] = [];
  let prevHadStrippedMarks = false;
  const appendText = (text: string, strippedMarks = false) => {
    const prev = out.at(-1);
    if (prev && isTextNode(prev)) {
      const normalized =
        (prevHadStrippedMarks || strippedMarks) &&
        prev.text.endsWith(' ') &&
        text.startsWith(' ')
          ? text.slice(1)
          : text;
      out[out.length - 1] = { text: prev.text + normalized };
    } else {
      out.push({ text });
    }
    prevHadStrippedMarks = strippedMarks;
  };

  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (isTextNode(node)) {
        appendText(node.text, hasStrippedMarks(node));
        continue;
      }
      if (!isElementNode(node)) continue;
      if (mentionType && isMentionElement(node, mentionType)) {
        const label =
          typeof node.label === 'string' && node.label.length > 0
            ? node.label
            : node.ref;
        const known =
          existingChips.has(`${node.ref}\0${label}`) ||
          isKnownChip(node.ref, label);
        if (known) {
          const prev = out.at(-1);
          if (!prev || isElementNode(prev)) out.push({ text: '' });
          out.push({
            children: [{ text: '' }],
            ...(typeof node.label === 'string' && node.label.length > 0
              ? { label: node.label }
              : {}),
            ref: node.ref,
            type: mentionType,
            value: label,
          });
          prevHadStrippedMarks = false;
        } else {
          appendText(label);
        }
        continue;
      }
      if (node.type === mentionType || node.type === 'mention') {
        const rec = node as Readonly<Record<string, unknown>>;
        const rawLabel =
          typeof rec.label === 'string' && rec.label.length > 0
            ? rec.label
            : typeof rec.value === 'string'
              ? rec.value
              : '';
        if (rawLabel) appendText(rawLabel);
        else walk(node.children);
        continue;
      }
      walk(node.children);
    }
  };

  walk(nodes);
  if (out.length === 0 || isElementNode(out.at(-1))) {
    out.push({ text: '' });
  }
  return out;
}

const KNOWN_INLINE_ELEMENT_TYPES = new Set([
  'a',
  'badge',
  'date',
  'emoji',
  'footnote',
  'footnoteReference',
  'inlineEquation',
  'inline_equation',
  'kbd',
  'link',
  'mention',
  'mentionInput',
  'mention_input',
  'placeholder',
  'tag',
]);

function sanitizePastedNodesToPromptLines(
  nodes: readonly Descendant[],
  editor: Editor,
  mentionType: string | null,
  existingChips: ReadonlySet<string>,
  isKnownChip: (ref: string, label: string) => boolean
): Descendant[] {
  const lines: ElementNode[] = [];
  let inlineBuf: Descendant[] = [];

  const flushInline = () => {
    if (inlineBuf.length === 0) return;
    const flat = flattenInlineToPromptNodes(
      inlineBuf,
      mentionType,
      existingChips,
      isKnownChip
    );
    lines.push({ children: flat, type: 'paragraph' });
    inlineBuf = [];
  };

  const isBlockElement = (
    node: ElementNode,
    hasTextSibling = false
  ): boolean => {
    if (mentionType && isMentionElement(node, mentionType)) return false;
    if (editor.kit.schema.isInline(node.type)) return false;
    if (KNOWN_INLINE_ELEMENT_TYPES.has(node.type)) return false;
    if (hasTextSibling && !editor.kit.schema.element(node.type)) return false;
    return true;
  };

  const visit = (list: readonly Descendant[]) => {
    const hasTextSibling = list.some(isTextNode);
    for (const node of list) {
      if (isTextNode(node)) {
        inlineBuf.push(node);
        continue;
      }
      if (!isElementNode(node)) continue;
      if (node.type === 'image' || node.type === 'img') {
        continue;
      }
      if (!isBlockElement(node, hasTextSibling)) {
        inlineBuf.push(node);
        continue;
      }

      flushInline();

      if (
        node.type === 'codeBlock' ||
        node.type === 'code_block' ||
        node.type === 'code-block'
      ) {
        const raw = getPlainText([node]);
        for (const line of raw.split('\n')) {
          lines.push({ children: [{ text: line }], type: 'paragraph' });
        }
        continue;
      }

      const childHasTextSibling = node.children.some(isTextNode);
      const hasBlockChild = node.children.some(
        (child) =>
          isElementNode(child) && isBlockElement(child, childHasTextSibling)
      );
      if (hasBlockChild) {
        visit(node.children);
        flushInline();
      } else {
        const flat = flattenInlineToPromptNodes(
          node.children,
          mentionType,
          existingChips,
          isKnownChip
        );
        lines.push({ children: flat, type: 'paragraph' });
      }
    }
  };

  visit(nodes);
  flushInline();
  return lines;
}

/** Runtime state holding prompt editor serialization, chip, and submit hooks. */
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

/** Configuration options for the prompt editor plugin. */
export interface PromptEditorPluginOptions {
  readonly initialState?: Partial<PromptEditorPluginState>;
  readonly [key: string]: unknown;
}

const initialPromptEditorState = (): PromptEditorPluginState => ({
  isKnownChip: () => false,
  isMenuOpen: defaultIsMenuOpen,
  isReceiving: false,
  isTriggerActive: defaultIsTriggerActive,
  onSubmit: null,
  parseValue: defaultParseValue,
  serializeValue: defaultSerializeValue,
});

const defaultPromptEditorOptions: PromptEditorPluginOptions = {};

function applySetMessageInTx(
  tx: Transaction,
  editor: Editor,
  parseValue: (message: string, editor: Editor) => Descendant[],
  message: string
): boolean {
  const hadSelection = tx.selection() !== null;
  const parsed = parseValue(message, editor);
  const children =
    parsed.length > 0
      ? parsed
      : [{ children: [{ text: '' }], type: 'paragraph' }];
  const currentCount = tx.children().length;
  if (currentCount > 0) tx.removeNodes([], 0, currentCount);
  tx.insertNodes([], 0, children);
  if (hadSelection) {
    const lastBlockIdx = children.length - 1;
    const lastBlock = children[lastBlockIdx];
    const lastLeafIdx =
      isElementNode(lastBlock) && lastBlock.children.length > 0
        ? lastBlock.children.length - 1
        : 0;
    const lastLeaf = isElementNode(lastBlock)
      ? lastBlock.children[lastLeafIdx]
      : undefined;
    const offset = isTextNode(lastLeaf) ? lastLeaf.text.length : 0;
    const endPath: Path = [lastBlockIdx, lastLeafIdx];
    tx.setSelection({
      anchor: { offset, path: endPath },
      focus: { offset, path: endPath },
      kind: 'text',
    });
  }
  return true;
}

/** Headless plugin managing chat prompt messages, chips, and submit behavior. */
export const PromptEditorPlugin = definePlugin({
  commands: ({ editor, options, state }) => {
    const initial = options.initialState;
    const getSerialize = () =>
      state.get('serializeValue') ??
      initial?.serializeValue ??
      defaultSerializeValue;
    const getParse = () =>
      state.get('parseValue') ?? initial?.parseValue ?? defaultParseValue;
    return {
      setMessage: (value: string): boolean => {
        const current = getSerialize()(editor.read.children(), editor);
        if (current === value) return false;
        const committed = editor.tx((tx) => {
          applySetMessageInTx(tx, editor, getParse(), value);
        });
        return committed !== null;
      },
    };
  },
  initialState: initialPromptEditorState,
  key: 'prompt_editor',
  node: { inline: true, type: 'prompt_chip', void: true },
  options: defaultPromptEditorOptions,
  stateFields: initialPromptEditorState,
}).extend((extCtx) => {
  const { editor } = extCtx;
  const { store } = extCtx;
  const initial = (extCtx.options as PromptEditorPluginOptions | undefined)
    ?.initialState;

  let commitSeq = 0;
  let receiveDepth = 0;
  let lastSynced: {
    children: readonly Descendant[];
    value: string;
  } | null = null;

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
  const getIsKnownChip = () =>
    store.get('isKnownChip') ?? initial?.isKnownChip ?? (() => false);
  const getOnSubmit = () => store.get('onSubmit') ?? initial?.onSubmit ?? null;

  const submit = (): boolean => {
    const view = editor.read.view as
      | {
          readonly isComposing?: boolean | (() => boolean);
          readonly isReadOnly?: () => boolean;
        }
      | undefined;
    const composing =
      typeof view?.isComposing === 'function'
        ? view.isComposing()
        : Boolean(view?.isComposing);
    if (composing || view?.isReadOnly?.()) {
      return false;
    }
    if (getIsMenuOpen()(editor)) return false;

    const onSubmit = getOnSubmit();
    if (onSubmit) {
      const message = getSerialize()(editor.read.children(), editor);
      return onSubmit({ editor, message }) !== false;
    }
    return submitClosestForm(editor);
  };

  return {
    api: () => ({
      getMessage: (): string => getSerialize()(editor.read.children(), editor),
      isTriggerActive: (): boolean => getIsTriggerActive()(editor),
      message: (): string => getSerialize()(editor.read.children(), editor),
      submit,
      syncValue: (value: string): boolean => {
        const currentChildren = editor.read.children();
        if (
          lastSynced &&
          lastSynced.value === value &&
          lastSynced.children === currentChildren
        ) {
          return false;
        }
        const currentMessage = getSerialize()(currentChildren, editor);
        if (currentMessage === value) {
          lastSynced = { children: currentChildren, value };
          return false;
        }

        const seqBefore = commitSeq;
        receiveDepth += 1;
        if (receiveDepth === 1) store.set('isReceiving', true);
        try {
          editor.tx(
            (tx) => {
              applySetMessageInTx(tx, editor, getParse(), value);
            },
            {
              merge: false,
              origin: PROMPT_EDITOR_RECEIVE_TAG,
              save: false,
              tags: [PROMPT_EDITOR_RECEIVE_TAG],
            }
          );
        } finally {
          receiveDepth -= 1;
          if (receiveDepth === 0) store.set('isReceiving', false);
        }

        lastSynced =
          commitSeq === seqBefore + 1
            ? { children: editor.read.children(), value }
            : null;
        return true;
      },
    }),
    commands: ({ around }) => [
      around('replaceSlice', ({ input, next }: any) => {
        const rawSlice = input?.slice;
        const content: readonly Descendant[] | undefined = rawSlice?.content;
        if (!Array.isArray(content) || content.length === 0) return next();

        const mentionType = getMentionType(editor);
        const existingChips = mentionType
          ? collectDocMentions(editor.read.children(), mentionType)
          : new Set<string>();
        const isKnownChip = getIsKnownChip();

        const nextContent = sanitizePastedNodesToPromptLines(
          content,
          editor,
          mentionType,
          existingChips,
          isKnownChip
        );
        const nextRoots = rawSlice?.roots
          ? Object.fromEntries(
              Object.entries(
                rawSlice.roots as Record<string, readonly Descendant[]>
              ).map(([rootKey, children]) => [
                rootKey,
                sanitizePastedNodesToPromptLines(
                  children,
                  editor,
                  mentionType,
                  existingChips,
                  isKnownChip
                ),
              ])
            )
          : undefined;

        const openStart = Math.min(
          typeof rawSlice.openStart === 'number' ? rawSlice.openStart : 1,
          maxEdgeDepth(nextContent, 'start')
        );
        const openEnd = Math.min(
          typeof rawSlice.openEnd === 'number' ? rawSlice.openEnd : 1,
          maxEdgeDepth(nextContent, 'end')
        );

        return next({
          ...input,
          slice: ContentSlice.fromJSON({
            content: nextContent,
            openEnd,
            openStart,
            ...(nextRoots ? { roots: nextRoots } : {}),
          }),
        });
      }),
    ],
    dataTransferFormats: [
      {
        accept: ({
          snapshot,
        }: {
          readonly snapshot: { readonly getData: (type: string) => string };
        }) => !snapshot.getData('text/html'),
        decode: ({ data }: { readonly data: string }) => toPlainTextSlice(data),
        mimeType: 'text/plain',
        priority: 10,
        scope: 'document',
      },
      {
        decode: ({ data }: { readonly data: string }) => toPlainTextSlice(data),
        mimeType: 'text/markdown',
        priority: 10,
        scope: 'document',
      },
    ],
    on: {
      commit: (payload?: unknown) => {
        const commit =
          payload && typeof payload === 'object' && 'commit' in payload
            ? (
                payload as {
                  readonly commit?: {
                    readonly docChanged?: boolean;
                    readonly meta?: { readonly tags?: readonly string[] };
                  };
                }
              ).commit
            : (payload as
                | {
                    readonly docChanged?: boolean;
                    readonly meta?: { readonly tags?: readonly string[] };
                  }
                | undefined);
        if (commit?.docChanged) {
          commitSeq += 1;
          if (!commit.meta?.tags?.includes(PROMPT_EDITOR_RECEIVE_TAG)) {
            lastSynced = null;
          }
        }
      },
    },
    read: () => ({
      isTriggerActive: (): boolean => getIsTriggerActive()(editor),
      message: (): string => getSerialize()(editor.read.children(), editor),
    }),
    shortcuts: {
      newline: {
        handler: () => {
          if (editor.read.view?.isReadOnly?.()) return false;
          editor.update((tx) => {
            const sel = tx.selection();
            const blockIdx =
              sel?.kind === 'text' ? (sel.anchor.path[0] ?? 0) : null;
            tx.nodes.split();
            if (blockIdx !== null) {
              const nextIdx = blockIdx + 1;
              if (tx.children()[nextIdx]) {
                tx.setSelection({
                  anchor: { offset: 0, path: [nextIdx, 0] },
                  focus: { offset: 0, path: [nextIdx, 0] },
                  kind: 'text',
                });
              }
            }
          });
          return true;
        },
        keys: 'shift+enter',
      },
      send: {
        handler: () => {
          if (getIsMenuOpen()(editor)) return false;
          submit();
          return true;
        },
        keys: 'enter',
      },
    },
    update: ({ tx }: { readonly tx: Transaction }) => ({
      setMessage: (message: string): boolean =>
        applySetMessageInTx(tx, editor, getParse(), message),
    }),
  };
});

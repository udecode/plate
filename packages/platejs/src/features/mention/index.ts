import {
  type CodecEntry,
  definePlugin,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  pluginNodeType,
} from '../../core';

/** Inline void element node referencing a mentioned entity. */
export interface MentionElement extends ElementNode {
  readonly key?: string;
  readonly label?: string;
  readonly ref: string;
  readonly type: 'mention';
  readonly value?: string;
}

/** Options controlling spacing when inserting a mention node. */
export interface MentionInsertOptions {
  readonly trailingSpace?: boolean;
  readonly [key: string]: unknown;
}

/** Configuration options for the inline mention plugin. */
export interface BaseMentionPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const defaultMentionOptions: BaseMentionPluginOptions = {};

function applyMentionInsert(
  tx: import('../../core').Transaction,
  editor: import('../../core').Editor,
  input?: Readonly<{ label?: string; ref: string; value?: string }>,
  options?: MentionInsertOptions
): boolean {
  if (!input) return false;
  const sel = tx.selection() ?? editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const pt = sel.focus;
  if (pt.path.length < 2) return false;
  const parentPath = pt.path.slice(0, -1);
  const leafIdx = pt.path.at(-1) ?? 0;
  const leaf =
    getNodeAtDoc(tx.getValue(), pt.path, sel.root) ??
    editor.read.node(pt.path, sel.root);
  if (!leaf || !isTextNode(leaf)) return false;

  const mentionNode: MentionElement = {
    children: [{ text: '' }],
    ...(input.label !== undefined ? { label: input.label } : {}),
    ref: input.ref,
    type: 'mention',
    value: input.value ?? input.label ?? input.ref,
  };
  const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
  const tailText = leaf.text.slice(safeOffset);
  const parentNode = getNodeAtDoc(tx.getValue(), parentPath, sel.root);
  const hasContentAfter =
    tailText.length > 0 ||
    (isElementNode(parentNode) &&
      parentNode.children
        .slice(leafIdx + 1)
        .some((sibling) =>
          isTextNode(sibling) ? sibling.text.length > 0 : true
        ));
  const trailing = options?.trailingSpace && !hasContentAfter ? ' ' : '';
  const afterLeaf = { text: trailing + tailText };

  if (tailText.length > 0) {
    tx.deleteText(pt.path, safeOffset, tailText.length, sel.root);
  }
  tx.insertNodes(parentPath, leafIdx + 1, [mentionNode, afterLeaf], sel.root);
  const afterPath = [...parentPath, leafIdx + 2];
  tx.setSelection({
    anchor: { offset: trailing.length, path: afterPath },
    focus: { offset: trailing.length, path: afterPath },
    kind: 'text',
    ...(sel.root ? { root: sel.root } : {}),
  });
  return true;
}

/** Headless plugin providing inline mention elements and insertion commands. */
export const BaseMentionPlugin = definePlugin({
  __nodeType: pluginNodeType<MentionElement>(),
  commands: ({ editor }) => ({
    insert: (
      input?: Readonly<{ label?: string; ref: string; value?: string }>,
      options?: MentionInsertOptions
    ): boolean => {
      let ok = false;
      editor.tx(
        (tx) => {
          ok = applyMentionInsert(tx, editor, input, options);
        },
        { merge: false, origin: 'mention:insert' }
      );
      return ok;
    },
  }),
  update: ({ editor, tx }) => ({
    insert: (
      input?: Readonly<{ label?: string; ref: string; value?: string }>,
      options?: MentionInsertOptions
    ): boolean =>
      applyMentionInsert(
        tx as import('../../core').Transaction,
        editor as import('../../core').Editor,
        input,
        options
      ),
  }),
  dom: {
    element: (el) => {
      const mention = el as MentionElement;
      const val =
        typeof mention.label === 'string'
          ? mention.label
          : typeof mention.ref === 'string'
            ? mention.ref
            : typeof mention.value === 'string'
              ? mention.value
              : '';
      return {
        attrs: {
          'data-editor-value': val,
          'data-mention': val,
        },
        tag: 'span',
        void: true,
      };
    },
  },
  formats: {
    html: {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve?: (...attrs: string[]) => void;
      }>) => {
        const ref = element.getAttribute('data-editor-html-mention-ref');
        if (typeof ref !== 'string' || ref.trim().length === 0) {
          return undefined;
        }
        const label = element.getAttribute('data-editor-html-mention-label');
        preserve?.(
          'data-editor-html-mention',
          'data-editor-html-mention-label',
          'data-editor-html-mention-ref'
        );
        return {
          children: [{ text: '' }],
          ...(typeof label === 'string' && label.trim().length > 0
            ? { label }
            : {}),
          ref,
          type: 'mention',
          value:
            typeof label === 'string' && label.trim().length > 0 ? label : ref,
        };
      },
      encode: ({
        content,
        node,
        preserve,
      }: Readonly<{
        content?: unknown;
        node: MentionElement;
        preserve?: (...keys: string[]) => void;
      }>) => {
        preserve?.('label', 'ref');
        const label =
          typeof node.label === 'string' && node.label.length > 0
            ? node.label
            : typeof node.value === 'string' && node.value.length > 0
              ? node.value
              : node.ref;
        return {
          attributes: {
            'data-editor-html-mention': 'true',
            ...(typeof node.label === 'string'
              ? { 'data-editor-html-mention-label': node.label }
              : {}),
            'data-editor-html-mention-ref': node.ref,
          },
          children:
            content !== undefined
              ? [content, { text: `@${label}` }]
              : [{ text: `@${label}` }],
          tag: 'span',
        };
      },
      match: [
        { attributes: { 'data-editor-html-mention': true }, tag: 'span' },
      ],
      priority: 10,
      serialize: (node: unknown) => {
        const mention = node as MentionElement;
        const ref = typeof mention.ref === 'string' ? mention.ref : '';
        const labelAttr =
          typeof mention.label === 'string' ? mention.label : undefined;
        const display =
          labelAttr ??
          (typeof mention.value === 'string' && mention.value
            ? mention.value
            : ref);
        const labelPart =
          labelAttr !== undefined
            ? ` data-editor-html-mention-label="${escapeHtmlAttr(labelAttr)}"`
            : '';
        return `<span data-editor-html-mention="true"${labelPart} data-editor-html-mention-ref="${escapeHtmlAttr(ref)}">@${escapeHtmlText(display)}</span>`;
      },
    } as unknown as CodecEntry,
    plainText: {
      encode: ({ node }: { readonly node: MentionElement }) => {
        const label =
          typeof node.label === 'string' && node.label
            ? node.label
            : typeof node.value === 'string' && node.value
              ? node.value
              : typeof node.ref === 'string'
                ? node.ref
                : '';
        return label ? `@${label}` : '';
      },
    } as unknown as CodecEntry,
  },
  key: 'mention',
  node: {
    inline: true,
    properties: {
      ref: { kind: 'string', required: true },
    },
    type: 'mention',
    void: true,
  },
  options: defaultMentionOptions,
  renderStatic: (node) => {
    const mention = node as MentionElement;
    const ref = typeof mention.ref === 'string' ? mention.ref : '';
    const labelAttr =
      typeof mention.label === 'string' ? mention.label : undefined;
    const val =
      labelAttr ??
      (typeof mention.value === 'string' && mention.value
        ? mention.value
        : ref);
    const labelPart =
      labelAttr !== undefined
        ? ` data-editor-html-mention-label="${escapeHtmlAttr(labelAttr)}"`
        : '';
    return `<span data-editor-html-mention="true"${labelPart} data-editor-html-mention-ref="${escapeHtmlAttr(ref)}" data-mention="${escapeHtmlAttr(val)}">@${escapeHtmlText(val)}</span>`;
  },
});

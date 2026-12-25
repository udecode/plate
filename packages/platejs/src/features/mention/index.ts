import {
  type CodecEntry,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  getNodeAtDoc,
  htmlRule,
  isElementNode,
  isTextNode,
  nodesInsert,
  plainTextRule,
  provide,
  renderStaticFacet,
  schemaContribution,
  selectionGet,
  textInsert,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
} from '../../core/tx-internal';

/** Input payload required to insert an inline mention element. */
export type MentionInsertInput = Readonly<{
  kind?: string;
  label?: string;
  ref: string;
  value?: string;
}>;

/** Inline void element node referencing a mentioned entity. */
export interface MentionElement extends ElementNode {
  readonly key?: string;
  readonly kind?: string;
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

const isNonBlank = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0;

const defaultMentionOptions: BaseMentionPluginOptions = {};

function applyMentionInsert(
  tx: import('../../core').Transaction,
  editor: import('../../core').Editor,
  input?: MentionInsertInput,
  options?: MentionInsertOptions
): boolean {
  if (!input) return false;
  const sel = tx.selection() ?? selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  if (!isNonBlank(input.ref)) {
    throw new TypeError('Mention ref must be a non-empty string');
  }
  const mentionNode: MentionElement = {
    children: [{ text: '' }],
    ...(isNonBlank(input.kind) ? { kind: input.kind } : {}),
    ...(isNonBlank(input.label) ? { label: input.label } : {}),
    ref: input.ref,
    type: 'mention',
    ...(input.value !== undefined ? { value: input.value } : {}),
  };
  nodesInsert(tx, mentionNode);
  if (options?.trailingSpace && options.select !== false) {
    const caret = tx.selection();
    if (caret?.kind !== 'text') return false;
    const { path, offset } = caret.focus;
    const parent = getNodeAtDoc(tx.getValue(), path.slice(0, -1), caret.root);
    if (isElementNode(parent) && path.at(-1) === parent.children.length - 1) {
      const tail = parent.children.at(-1);
      if (isTextNode(tail) && tail.text.length === offset) textInsert(tx, ' ');
    }
  }
  return true;
}

/** Inserts an inline mention element at the active text selection on `target`. */
export function mentionInsert(
  target: Editor | Transaction,
  input?: MentionInsertInput,
  options?: MentionInsertOptions
): boolean {
  if (isTransactionTarget(target)) {
    return applyMentionInsert(
      target,
      resolveEditorFromTarget(target),
      input,
      options
    );
  }
  let ok = false;
  target.tx(
    (tx) => {
      ok = applyMentionInsert(tx, target, input, options);
    },
    { merge: false, origin: 'mention:insert' }
  );
  return ok;
}

/** Headless plugin providing inline mention elements and insertion commands. */
export const BaseMentionPlugin = defineBuiltinPlugin<BaseMentionPluginOptions>({
  build: ({ options }) => [
    schemaContribution(
      {
        element: {
          inline: true,
          properties: {
            kind: { kind: 'string', validate: isNonBlank },
            label: { kind: 'string', validate: isNonBlank },
            ref: { kind: 'string', required: true, validate: isNonBlank },
            value: { kind: 'string' },
          },
          type: 'mention',
          void: 'markable-inline',
        },
      },
      'mention'
    ),
    provide(domElementSpecFacet, {
      renderer: (el: ElementNode) => {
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
      type: 'mention',
    }),
    htmlRule('mention', {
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
        const kind = element.getAttribute('data-editor-html-mention-kind');
        const label = element.getAttribute('data-editor-html-mention-label');
        const value = element.getAttribute('data-editor-html-mention-value');
        preserve?.(
          'data-editor-html-mention',
          'data-editor-html-mention-kind',
          'data-editor-html-mention-label',
          'data-editor-html-mention-ref',
          'data-editor-html-mention-value'
        );
        return {
          children: [{ text: '' }],
          ...(typeof kind === 'string' && kind.trim().length > 0
            ? { kind }
            : {}),
          ...(typeof label === 'string' && label.trim().length > 0
            ? { label }
            : {}),
          ref,
          ...(value === null ? {} : { value }),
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
        preserve?.('kind', 'label', 'ref', 'value');
        const label =
          typeof node.label === 'string' && node.label.length > 0
            ? node.label
            : typeof node.value === 'string' && node.value.length > 0
              ? node.value
              : node.ref;
        return {
          attributes: {
            'data-editor-html-mention': true,
            ...(typeof node.kind === 'string'
              ? { 'data-editor-html-mention-kind': node.kind }
              : {}),
            ...(typeof node.label === 'string'
              ? { 'data-editor-html-mention-label': node.label }
              : {}),
            'data-editor-html-mention-ref': node.ref,
            'data-editor-html-mention-value': node.value,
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
    } as unknown as CodecEntry),
    plainTextRule('mention', {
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
    } as unknown as CodecEntry),
    provide(renderStaticFacet, {
      options,
      render: (node) => {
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
      type: 'mention',
    }),
  ],
  key: 'mention',
  options: defaultMentionOptions,
});

export { BaseMentionPlugin as MentionPlugin };

import {
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  ends,
  htmlRule,
  plainTextRule,
  point,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  schemaContribution,
  select,
  type Transaction,
} from '../../core';
import { escapeHtmlAttr, escapeHtmlText } from '../../core/render-values';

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
  readonly select?: boolean;
  readonly trailingSpace?: boolean;
  readonly [key: string]: unknown;
}

/** Configuration options for the inline mention plugin. */
export interface MentionPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const isNonBlank = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0;

function applyMentionInsert(
  tx: Transaction,
  input?: MentionInsertInput,
  options?: MentionInsertOptions
): boolean {
  if (!input) return false;
  const range = rangeOf(tx.state.selection);
  if (!range) return false;
  if (!isNonBlank(input.ref)) {
    throw new TypeError('Mention ref must be a non-empty string');
  }
  const { from, to, root } = ends(range);
  const mentionNode: MentionElement = {
    children: [],
    ...(isNonBlank(input.kind) ? { kind: input.kind } : {}),
    ...(isNonBlank(input.label) ? { label: input.label } : {}),
    ref: input.ref,
    type: 'mention',
    ...(input.value !== undefined ? { value: input.value } : {}),
  };
  const nodes = options?.trailingSpace
    ? [mentionNode, { text: ' ' }]
    : [mentionNode];
  replace(tx, from, to, root, nodes);
  if (options?.select !== false) {
    select(tx, point(from + (options?.trailingSpace ? 2 : 1), root));
  }
  return true;
}

/** Inserts an inline mention element at the active text selection on `target`. */
export function mentionInsert(
  target: Editor | Transaction,
  input?: MentionInsertInput,
  options?: MentionInsertOptions
): boolean {
  if ('step' in target && 'start' in target) {
    return applyMentionInsert(target, input, options);
  }
  let ok = false;
  return (
    target.update(
      (tx) => {
        ok = applyMentionInsert(tx, input, options);
      },
      { merge: false, tags: ['mention:insert'] }
    ) !== null && ok
  );
}

/** Headless plugin providing inline mention elements and insertion commands. */
export const MentionPlugin =
  /*#__PURE__*/
  definePlugin<MentionPluginOptions>({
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
            void: true,
          },
        },
        'mention'
      ),
      provide(domElementSpecFacet, {
        renderer: (el) => {
          const val =
            typeof el.label === 'string'
              ? el.label
              : typeof el.ref === 'string'
                ? el.ref
                : typeof el.value === 'string'
                  ? el.value
                  : '';
          return draw({
            attrs: {
              'data-editor-value': val,
              'data-mention': val,
            },
            children: [],
            tag: 'span',
          });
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
            children: [],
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
      }),
      plainTextRule('mention', {
        encode: ({ node }) => {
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
      }),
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
    options: {},
  });

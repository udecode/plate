import {
  type CodecEntry,
  definePlugin,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  getNodeAtDoc,
  isTextNode,
  pluginNodeType,
  type Transaction,
} from '../../core';

const CANONICAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Inline void element node storing a canonical YYYY-MM-DD date value. */
export interface DateElement extends ElementNode {
  readonly type: 'date';
  readonly value: string;
}

/** Configuration options for the inline date plugin. */
export interface BaseDatePluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

/** Formats a Date instance into a canonical YYYY-MM-DD string. */
export function formatDateValue(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Parses a strict YYYY-MM-DD date string into a UTC Date or null. */
export function parseCanonicalDateValue(value: string): Date | null {
  const match = CANONICAL_DATE_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return parsed;
}

const defaultDateOptions: BaseDatePluginOptions = {};

/** Headless plugin providing inline date elements and HTML codecs. */
export const BaseDatePlugin = definePlugin({
  __nodeType: pluginNodeType<DateElement>(),
  dom: {
    element: (el) => ({
      attrs: {
        'data-editor-html-date': 'true',
        'data-editor-html-date-value':
          typeof el.value === 'string' ? el.value : undefined,
        dateTime:
          typeof el.value === 'string' &&
          parseCanonicalDateValue(el.value) !== null
            ? el.value
            : undefined,
      },
      tag: 'time',
      void: true,
    }),
  },
  formats: {
    html: {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{
          getAttribute: (name: string) => string | null;
          hasAttribute?: (name: string) => boolean;
        }>;
        preserve?: (...attrs: string[]) => void;
      }>) => {
        const val =
          element.getAttribute('data-editor-html-date-value') ??
          element.getAttribute('datetime');
        if (typeof val !== 'string' || val.trim().length === 0) {
          return undefined;
        }
        preserve?.(
          'data-editor-html-date',
          'data-editor-html-date-value',
          'datetime'
        );
        return {
          children: [{ text: '' }],
          type: 'date',
          value: val,
        };
      },
      encode: ({
        content,
        node,
        preserve,
      }: Readonly<{
        content?: unknown;
        node: DateElement;
        preserve?: (...keys: string[]) => void;
      }>) => {
        if (typeof node.value !== 'string') return null;
        preserve?.('value');
        const isCanonical = parseCanonicalDateValue(node.value) !== null;
        return {
          attributes: {
            'data-editor-html-date': 'true',
            'data-editor-html-date-value': node.value,
            ...(isCanonical ? { datetime: node.value } : {}),
          },
          children:
            content !== undefined
              ? [content, { text: node.value }]
              : [{ text: node.value }],
          tag: 'time',
        };
      },
      match: [{ attributes: { 'data-editor-html-date': true }, tag: 'time' }],
      priority: 8,
      serialize: (node: unknown) => {
        const val =
          typeof (node as DateElement).value === 'string'
            ? (node as DateElement).value
            : '';
        const dtPart =
          parseCanonicalDateValue(val) !== null
            ? ` datetime="${escapeHtmlAttr(val)}"`
            : '';
        return `<time data-editor-html-date="true" data-editor-html-date-value="${escapeHtmlAttr(val)}"${dtPart}>${escapeHtmlText(val)}</time>`;
      },
    } as unknown as CodecEntry,
    plainText: {
      encode: ({ node }: { readonly node: DateElement }) =>
        typeof node.value === 'string' ? node.value : '',
    } as unknown as CodecEntry,
  },
  key: 'date',
  node: { inline: true, selectable: false, type: 'date', void: true },
  options: defaultDateOptions,
  renderStatic: (node) => {
    const val =
      typeof (node as DateElement).value === 'string'
        ? (node as DateElement).value
        : '';
    const dtPart =
      parseCanonicalDateValue(val) !== null
        ? ` datetime="${escapeHtmlAttr(val)}"`
        : '';
    return `<time data-editor-html-date="true" data-editor-html-date-value="${escapeHtmlAttr(val)}"${dtPart}>${escapeHtmlText(val)}</time>`;
  },
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    return {
      insert: ({
        value = new Date(),
      }: Readonly<{ value?: Date | string }> = {}): boolean => {
        const stored =
          value instanceof Date
            ? Number.isNaN(value.getTime())
              ? undefined
              : formatDateValue(value)
            : value.trim();
        if (!stored) return false;
        const sel = tx.selection();
        if (!sel || sel.kind !== 'text' || sel.focus.path.length < 2) {
          return false;
        }
        const pt = sel.focus;
        const parentPath = pt.path.slice(0, -1);
        const leafIdx = pt.path.at(-1) ?? 0;
        const leaf = getNodeAtDoc(tx.getValue(), pt.path, sel.root);
        if (!leaf || !isTextNode(leaf)) return false;

        const dateNode: DateElement = {
          children: [{ text: '' }],
          type: 'date',
          value: stored,
        };
        const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
        const tailText = leaf.text.slice(safeOffset);
        if (tailText.length > 0) {
          tx.deleteText(pt.path, safeOffset, tailText.length, sel.root);
        }
        tx.insertNodes(
          parentPath,
          leafIdx + 1,
          [dateNode, { text: ` ${tailText}` }],
          sel.root
        );
        const afterPath = [...parentPath, leafIdx + 2];
        tx.setSelection({
          anchor: { offset: 1, path: afterPath },
          focus: { offset: 1, path: afterPath },
          kind: 'text',
          ...(sel.root ? { root: sel.root } : {}),
        });
        return true;
      },
    };
  },
});

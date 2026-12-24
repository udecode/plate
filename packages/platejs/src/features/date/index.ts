import {
  type CodecEntry,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  htmlRule,
  nodeSchema,
  nodesInsert,
  type Path,
  plainTextRule,
  type Point,
  provide,
  renderStaticFacet,
  textInsert,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { runBlockUpdate } from '../../core/tx-internal';

/** Target location options when inserting an inline date node. */
export interface DateInsertOptions {
  readonly at?: Path | Point;
  readonly root?: string;
  readonly select?: boolean;
}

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

/** Parses a strict YYYY-MM-DD date string at local noon or null. */
export function parseCanonicalDateValue(value: string): Date | null {
  const match = CANONICAL_DATE_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(0);
  parsed.setFullYear(year, month - 1, day);
  parsed.setHours(12, 0, 0, 0);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

const defaultDateOptions: BaseDatePluginOptions = {};

function googleDocsDate(raw: string): string | undefined {
  let chip: {
    type?: string;
    dat_df?: { dfie_ts?: { tv?: { tv_s?: number } }; dfie_dt?: string };
  };
  try {
    chip = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (chip?.type !== 'date') return undefined;
  const seconds = chip.dat_df?.dfie_ts?.tv?.tv_s;
  if (typeof seconds === 'number') {
    const date = new Date(seconds * 1000);
    if (Number.isFinite(date.getTime())) return date.toISOString().slice(0, 10);
  }
  const label = chip.dat_df?.dfie_dt;
  if (typeof label !== 'string') return undefined;
  if (CANONICAL_DATE_RE.test(label)) {
    return parseCanonicalDateValue(label) ? label : undefined;
  }
  const date = new Date(label);
  return Number.isFinite(date.getTime()) ? formatDateValue(date) : undefined;
}

/** Inserts an inline date element followed by a trailing space on `target`. */
export function dateInsert(
  target: Editor | Transaction,
  { value = new Date() }: Readonly<{ value?: Date | string }> = {},
  opts?: DateInsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const stored =
      value instanceof Date
        ? Number.isNaN(value.getTime())
          ? undefined
          : formatDateValue(value)
        : value.trim();
    if (!stored) return false;
    const sel = tx.selection();
    const root =
      opts?.root ??
      (sel && typeof sel.root === 'string' ? sel.root : undefined);
    const dateNode: DateElement = {
      children: [{ text: '' }],
      type: 'date',
      value: stored,
    };

    if (Array.isArray(opts?.at)) {
      if (opts.at.length < 2) return false;
      const parentPath = opts.at.slice(0, -1);
      const idx = opts.at.at(-1) ?? 0;
      nodesInsert(tx, [dateNode, { text: ' ' }], {
        at: [...parentPath, idx],
        root,
      });
      const afterPath = [...parentPath, idx + 1];
      tx.setSelection({
        anchor: { offset: 1, path: afterPath },
        focus: { offset: 1, path: afterPath },
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      });
      return true;
    }

    const isPointAt =
      opts?.at !== undefined &&
      typeof opts.at === 'object' &&
      'path' in opts.at &&
      'offset' in opts.at;
    if (isPointAt) {
      if (opts.at.path.length < 2) return false;
    } else if (!sel || sel.kind !== 'text' || sel.anchor.path.length < 2) {
      return false;
    }

    if (isPointAt) {
      const before = tx.getValue();
      nodesInsert(tx, [dateNode, { text: ' ' }], {
        at: opts.at,
        ...(root !== undefined ? { root } : {}),
        select: opts?.select ?? true,
      });
      if (tx.getValue() === before) return false;
      if (opts?.select === false && sel) {
        tx.setSelection(sel);
      }
      return true;
    }

    const before = tx.getValue();
    nodesInsert(tx, dateNode, {
      ...(root !== undefined ? { root } : {}),
      select: false,
    });
    if (tx.getValue() === before) return false;
    textInsert(tx, ' ', root !== undefined ? { root } : undefined);
    return true;
  });
}

/** Headless plugin providing inline date elements and HTML codecs. */
export const BaseDatePlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseDatePluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          inline: true,
          properties: {
            value: {
              placement: 'element',
              value: {
                kind: 'string',
                required: true,
                validate: (value: string) => value.trim().length > 0,
              },
            },
          },
          selectable: false,
          type: 'date',
          void: true,
        },
        'date'
      ),
      provide(domElementSpecFacet, {
        renderer: (el) => ({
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
        type: 'date',
      }),
      htmlRule('date', {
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
          const chip = element.getAttribute('data-rich-links');
          const val =
            chip === null
              ? (element.getAttribute('data-editor-html-date-value') ??
                element.getAttribute('datetime'))
              : googleDocsDate(chip);
          if (typeof val !== 'string' || val.trim().length === 0) {
            return undefined;
          }
          preserve?.(
            'data-rich-links',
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
        match: [
          { attributes: { 'data-editor-html-date': true }, tag: 'time' },
          { attributes: { 'data-rich-links': true }, tag: 'span' },
        ],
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
      } as unknown as CodecEntry),
      plainTextRule('date', {
        encode: ({ node }: { readonly node: DateElement }) =>
          typeof node.value === 'string' ? node.value : '',
      } as unknown as CodecEntry),
      provide(renderStaticFacet, {
        options,
        render: (node) => {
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
        type: 'date',
      }),
    ],
    key: 'date',
    options: defaultDateOptions,
  });

export { BaseDatePlugin as DatePlugin };

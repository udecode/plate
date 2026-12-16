import {
  definePlugin,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  pluginNodeType,
} from '../../core';

const CANONICAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface DateElement extends ElementNode {
  readonly type: 'date';
  readonly value: string;
}

export interface BaseDatePluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

export function formatDateValue(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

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

export const BaseDatePlugin = definePlugin({
  __nodeType: pluginNodeType<DateElement>(),
  dom: {
    element: (el) => ({
      attrs: {
        'data-editor-html-date': 'true',
        datetime: typeof el.value === 'string' ? el.value : undefined,
      },
      tag: 'time',
      void: true,
    }),
  },
  key: 'date',
  node: { inline: true, type: 'date', void: true },
  options: defaultDateOptions,
  renderStatic: (node) => {
    const val =
      typeof (node as DateElement).value === 'string'
        ? (node as DateElement).value
        : '';
    return `<time data-editor-html-date="true" datetime="${escapeHtmlAttr(val)}">${escapeHtmlText(val)}</time>`;
  },
});

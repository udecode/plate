import type { EditorDocumentValue, MarkdownFrontmatter } from './types';

export const MARKDOWN_FRONTMATTER_KEY = 'markdown.frontmatter';
export const BYTE_ORDER_MARK = '\uFEFF';
const FENCES = { toml: '+++', yaml: '---' } as const;
const TKEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;
const TDOT = String.raw`${TKEY}(?:[ \t]*\.[ \t]*${TKEY})*`;
const GRAMMAR = {
  toml: {
    close: /^\+\+\+[ \t]*$/,
    open: /^\+\+\+[ \t]*$/,
    setting: new RegExp(
      `^[ \\t]*(?:\\[\\[[ \\t]*${TDOT}[ \\t]*\\]\\]|\\[[ \\t]*${TDOT}[ \\t]*\\])[ \\t]*(?:#.*)?$|^[ \\t]*${TDOT}[ \\t]*=`
    ),
  },
  yaml: {
    close: /^(?:---|\.\.\.)[ \t]*$/,
    open: /^---[ \t]*$/,
    setting: new RegExp(
      [
        String.raw`^[ \t]*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:(?:[ \t]|$)`,
        String.raw`^[ \t]*\{`,
        String.raw`^[ \t]*<<[ \t]*:(?:[ \t]|$)`,
        String.raw`^[ \t]*(?!\d+[.)](?:[ \t]|$))[^\s#\-?:,\[\]{}&*!|>'"%@\x60<+=~][^\r\n]*?:(?:[ \t]|$)`,
      ].join('|')
    ),
  },
} as const;

const detectFormat = (s: string, at: number): 'toml' | 'yaml' | undefined =>
  s.startsWith('---', at)
    ? 'yaml'
    : s.startsWith('+++', at)
      ? 'toml'
      : undefined;

export const readMarkdownFrontmatter = (source: string) => {
  const start = Number(source.startsWith(BYTE_ORDER_MARK));
  const format = detectFormat(source, start);
  if (!format) return null;
  const g = GRAMMAR[format];
  const nl = /\r\n|\r|\n/g;
  const lineAt = (from: number) => {
    if (from >= source.length) return null;
    nl.lastIndex = from;
    const m = nl.exec(source);
    return {
      end: m ? m.index + m[0].length : source.length,
      ended: Boolean(m),
      start: from,
      text: source.slice(from, m?.index),
    };
  };
  const opener = lineAt(start);
  if (!opener?.ended || !g.open.test(opener.text)) return null;
  let line = lineAt(opener.end);
  if (line && g.open.test(line.text)) {
    return { end: line.end, format, value: '' };
  }
  while (line && /^[ \t]*(?:#|$)/.test(line.text)) line = lineAt(line.end);
  if (!line || !g.setting.test(line.text)) return null;
  do line = lineAt(line.end);
  while (line && !g.close.test(line.text));
  if (!line) return null;
  const value = source
    .slice(opener.end, line.start)
    .replaceAll(/\r\n?/g, '\n')
    .replace(/\n$/u, '');
  return value.isWellFormed() ? { end: line.end, format, value } : null;
};

export const blankMarkdownFrontmatter = (source: string, end: number) =>
  source
    .slice(0, end)
    .replaceAll('\r\n', ' \n')
    .replaceAll('\r', '\n')
    .replaceAll(/[^\n]/g, ' ') + source.slice(end);

export const opensMarkdownFrontmatterFence = (text: string) => {
  const start = Number(text.startsWith(BYTE_ORDER_MARK));
  const format = detectFormat(text, start);
  if (!format) return false;
  const [opener = '', ...lines] = text.slice(start).split(/\r\n|\r|\n/);
  return (
    GRAMMAR[format].open.test(opener) &&
    lines.some((l) => GRAMMAR[format].close.test(l))
  );
};

export const writeMarkdownFrontmatter = ({
  format,
  value,
}: MarkdownFrontmatter) => {
  const f = FENCES[format];
  const block = `${f}\n${value && `${value}\n`}${f}\n`;
  return readMarkdownFrontmatter(block)?.value === value ? block : null;
};

export const hasMarkdownFrontmatterShape = (
  stored: unknown
): stored is Readonly<{ format: string; value: string }> => {
  if (typeof stored !== 'object' || !stored) return false;
  const keys = Object.keys(stored);
  const r = stored as Record<string, unknown>;
  return (
    keys.length === 2 &&
    typeof r.format === 'string' &&
    typeof r.value === 'string'
  );
};

export const isMarkdownFrontmatter = (
  stored: unknown
): stored is MarkdownFrontmatter =>
  hasMarkdownFrontmatterShape(stored) &&
  (stored.format === 'yaml' || stored.format === 'toml');

/** Returns the front matter stored on a parsed Markdown document, if valid. */
export const getMarkdownFrontmatter = (
  document: EditorDocumentValue
): MarkdownFrontmatter | undefined => {
  const stored = document.meta?.[MARKDOWN_FRONTMATTER_KEY];
  return isMarkdownFrontmatter(stored) ? stored : undefined;
};

import { VOID_TAGS } from '../../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../../core/render-values';

type HtmlAttributes = Readonly<Record<string, string | true | undefined>>;
export type HtmlCss = Readonly<Record<string, string>>;

/** What the first tag of a block says beside its name. */
export interface HtmlLook {
  readonly attributes: HtmlAttributes;
  readonly css: HtmlCss;
}

/** The tag that stands for an element, and all that it says beside its content. */
export interface HtmlShape {
  readonly attributes?: HtmlAttributes;
  readonly css?: HtmlCss;
  /** Puts more tags around the content, inside the first one. */
  readonly inner?: (content: string) => string;
  /** The properties that the tag, the attributes and the styles say. */
  readonly says?: readonly string[];
  readonly tag: string;
}

/** Spaces that a browser drops or joins, also the one in front of a line break. */
const FRAGILE = /^[ \t]|[ \t](?:[ \t\r\n]|$)|[\r\n][ \t]|[\t\f]/;
const ATTRIBUTE = /\s*([^\s"'/<=>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
const TAG = /<[a-z][^\s/<>]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const FIRST_TAG = /^\s*<[a-z][\w-]*/i;
const TAG_REST = /(?:[^>"']|"[^"]*"|'[^']*')*?(?=\/?>)/y;

/** Whether a line of text needs `white-space: pre-wrap` to keep its spaces. */
export const isFragile = (line: string): boolean => FRAGILE.test(line);

/** Writes text. Raw text keeps its line endings, as code does. */
export const writeText = (text: string, isRaw = false): string => {
  const html = escapeHtmlText(text);
  return isRaw ? html : html.replace(/\r\n?|\n/g, '<br>');
};

export const writeCss = (css: HtmlCss): string =>
  Object.entries(css)
    .map(([name, value]) => `${name}: ${value}`)
    .join('; ');

const writeAttributes = (attributes: HtmlAttributes, css: HtmlCss): string => {
  const style = writeCss(css);
  let html = '';
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined) continue;
    html += value === true ? ` ${name}` : ` ${name}="${escapeHtmlAttr(value)}"`;
  }
  return style ? `${html} style="${escapeHtmlAttr(style)}"` : html;
};

/** Writes an element around content that is HTML already. */
export const writeElement = (
  tag: string,
  attributes: HtmlAttributes,
  css: HtmlCss,
  content: string
): string => {
  const open = `<${tag}${writeAttributes(attributes, css)}>`;
  return VOID_TAGS.has(tag) ? open : `${open}${content}</${tag}>`;
};

/** Adds to the first tag of HTML that a plugin wrote. What the plugin wrote wins. */
export const addToFirstTag = (
  html: string,
  { attributes, css }: HtmlLook
): string => {
  const name = FIRST_TAG.exec(html)?.[0];
  if (!name) return html;
  TAG_REST.lastIndex = name.length;
  const own = TAG_REST.exec(html)?.[0] ?? '';
  const style = writeCss(css);
  const names = new Set<string>();
  const merged = own.replace(ATTRIBUTE, (all, key: string, value = '') => {
    names.add(key.toLowerCase());
    if (!style || key.toLowerCase() !== 'style') return all;
    const given = value.replace(/^["']|["']$/g, '').replaceAll('"', '&quot;');
    return ` style="${escapeHtmlAttr(style)}; ${given}"`;
  });
  const added = Object.entries(attributes).filter(([key]) => !names.has(key));
  const rest = html.slice(name.length + own.length);
  return `${name}${merged.trimEnd()}${writeAttributes(
    Object.fromEntries(added),
    names.has('style') ? {} : css
  )}${rest}`;
};

/** Takes attributes out of the tags of HTML that a plugin wrote. */
export const dropAttributes = (
  html: string,
  isDropped: (name: string) => boolean
): string =>
  html.replace(TAG, (tag) =>
    tag.replace(ATTRIBUTE, (all, name: string) => (isDropped(name) ? '' : all))
  );

import { type ElementNode, nodeText } from '../core';
import { isString } from '../core/plugin-utils';
import { defaultElementSpec, isUnsafeCssValue } from '../core/render-spec';
import { type HtmlLook, type HtmlShape, writeElement } from './engine/write';
import { encodeParagraphStyle } from './paragraph-style';
import { OWN } from './properties';
import { tableShapeOf } from './tables';

/** The marks that a style says when no plugin has a tag for them. */
export const STYLE_MARKS = [
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
] as const;

const SPACES = [
  ['spaceBefore', 'margin-top', 'space-before'],
  ['spaceAfter', 'margin-bottom', 'space-after'],
] as const;

export const isCode = ({ type }: ElementNode): boolean =>
  /^code[-_]?block$/i.test(type);
export const isImage = ({ type }: ElementNode): boolean =>
  type === 'image' || type === 'img';
export const isLink = ({ type }: ElementNode): boolean =>
  type === 'link' || type === 'a';

const levelOf = (value: unknown): number =>
  typeof value === 'number' && value >= 1 && value <= 6 ? Math.floor(value) : 0;
const textOf = (value: unknown): string | undefined =>
  isString(value) && value ? value : undefined;

const codeShape = (node: ElementNode): HtmlShape => {
  const breaks = /\n*$/.exec(nodeText(node))?.[0].length;
  return {
    attributes: {
      [`${OWN}code-meta`]: textOf(node.meta),
      [`${OWN}code-trailing-newlines`]: breaks ? String(breaks) : undefined,
      [`${OWN}language`]: textOf(node.language) ?? textOf(node.lang),
    },
    inner: (content) => `<code>${content}</code>`,
    says: ['lang', 'language', 'meta'],
    tag: 'pre',
  };
};
const summaryShape = ({ level }: ElementNode): HtmlShape => {
  const heading = levelOf(level);
  return {
    inner: (content) =>
      heading ? writeElement(`h${heading}`, {}, {}, content) : content,
    says: ['level'],
    tag: 'summary',
  };
};
const columnShape = ({ type, width }: ElementNode): HtmlShape => {
  if (type === 'columnGroup') {
    return { attributes: { [`${OWN}column-group`]: '' }, tag: 'div' };
  }
  const hasWidth =
    typeof width === 'number' &&
    Number.isFinite(width) &&
    width > 0 &&
    width !== 1;
  return {
    attributes: {
      [`${OWN}column`]: '',
      [`${OWN}column-width`]: hasWidth ? String(width) : undefined,
    },
    says: ['width'],
    tag: 'div',
  };
};

/** How a block of Plate stands in HTML, or nothing for a type of a plugin. */
export const shapeOf = (node: ElementNode): HtmlShape | null => {
  const { type } = node;
  if (isCode(node)) return codeShape(node);
  if (type === 'block-quote') return { tag: 'blockquote' };
  if (type === 'column' || type === 'columnGroup') return columnShape(node);
  if (type === 'details') return { tag: 'details' };
  if (type === 'summary') return summaryShape(node);
  if (type === 'heading') {
    return { says: ['level'], tag: `h${levelOf(node.level) || 1}` };
  }
  const table = tableShapeOf(node);
  if (table) return table;
  const { tag } = defaultElementSpec(node);
  return tag === 'div' ? null : { tag };
};

/** Writes the properties that a block of any type may have. */
export const readLook = (
  node: ElementNode,
  known: ReadonlySet<string> | undefined
): HtmlLook & Readonly<{ says: Set<string> }> => {
  const attributes: Record<string, string> = {};
  const css: Record<string, string> = {};
  const says = new Set<string>();
  const knows = (key: string) => !known || known.has(key);
  if (knows('lineHeight')) {
    if (typeof node.lineHeight === 'number') {
      css['line-height'] = String(node.lineHeight);
      says.add('lineHeight');
    }
    for (const [key, name, attribute] of SPACES) {
      const space = node[key];
      if (typeof space !== 'number') continue;
      css[name] = `${space}px`;
      attributes[`${OWN}${attribute}`] = String(space);
      says.add(key);
    }
  }
  const { bookmark, keepWithNext, textAlign } = node;
  if (
    (knows('textAlign') || knows('align')) &&
    isString(textAlign) &&
    !isUnsafeCssValue(textAlign)
  ) {
    css['text-align'] = textAlign;
    says.add('textAlign');
  }
  if (knows('pageFlow') && typeof keepWithNext === 'boolean') {
    attributes['data-editor-keep-with-next'] = String(keepWithNext);
    if (keepWithNext) css['break-after'] = 'avoid';
    says.add('keepWithNext');
  }
  if (knows('bookmark') && isString(bookmark)) {
    attributes['data-bookmark'] = bookmark;
    attributes.id = bookmark;
    says.add('bookmark');
  }
  const {
    between,
    css: look,
    stroke,
  } = encodeParagraphStyle(node, {
    has: knows,
  });
  if (look['background-color']) says.add('paragraphShading');
  if (Object.keys(look).some((name) => name.startsWith('border-'))) {
    says.add('paragraphBorder');
  }
  if (between && stroke) {
    attributes[`${OWN}paragraph-border-between`] = 'true';
    attributes[`${OWN}paragraph-border-stroke`] = stroke;
    says.add('paragraphBorder');
  }
  return { attributes, css: { ...css, ...look }, says };
};

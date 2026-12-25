import type { Descendant } from 'platejs';
import { jsx } from 'platejs/hyperscript';

import type {
  CustomElement,
  CustomElementType,
  CustomText,
} from '../custom-types.d';

type ElementAttributes = {
  type: CustomElementType;
  align?: string;
  language?: string;
  url?: string;
};

// Google Docs often emits `<b>` for styling that should not become a bold mark.
type TextAttributes = {
  backgroundColor?: string;
  code?: boolean;
  color?: string;
  fontSize?: string;
  script?: 'sub' | 'sup';
  strikethrough?: boolean;
  italic?: boolean;
  bold?: boolean;
  underline?: boolean;
};

export type DeserializedChild = string | Descendant;
export type DeserializedResult = DeserializedChild | DeserializedChild[] | null;

export const INLINE_ELEMENT_TYPES = new Set<CustomElementType>(['link']);
export const LIST_STRUCTURE_TAGS = new Set(['LI', 'OL', 'UL']);
export const IGNORED_TAGS = new Set([
  'COL',
  'COLGROUP',
  'META',
  'SCRIPT',
  'STYLE',
]);
export const LIST_TEXT_BOUNDARY_TAGS = new Set(['DIV']);

const ELEMENT_ALIGN_VALUES = new Set(['center', 'justify', 'left', 'right']);
const CSS_FONT_SIZE_PATTERN = /^\d+(\.\d+)?(px|pt|em|rem|%)$/i;

const getElementAlign = (el: HTMLElement) => {
  const value = (el.style.textAlign || el.getAttribute('align') || '')
    .trim()
    .toLowerCase();

  return ELEMENT_ALIGN_VALUES.has(value) ? value : undefined;
};

const elementAttributes = (
  attrs: ElementAttributes,
  el: HTMLElement
): ElementAttributes => {
  const align = getElementAlign(el);

  return align ? { ...attrs, align } : attrs;
};

export const ELEMENT_TAGS: Record<
  string,
  (el: HTMLElement) => ElementAttributes | null
> = {
  // Browsers strip unsafe href and src values on copy, and Word bookmarks and
  // lazy images omit them; without one, the tag contributes only its children.
  A: (el) => {
    const url = el.getAttribute('href');

    return url ? { type: 'link', url } : null;
  },
  BLOCKQUOTE: () => ({ type: 'block-quote' }),
  H1: () => ({ type: 'heading-one' }),
  H2: () => ({ type: 'heading-two' }),
  H3: () => ({ type: 'heading-three' }),
  H4: () => ({ type: 'heading-four' }),
  H5: () => ({ type: 'heading-five' }),
  H6: () => ({ type: 'heading-six' }),
  IMG: (el) => {
    const url = el.getAttribute('src');

    return url ? { type: 'image', url } : null;
  },
  LI: () => ({ type: 'list-item' }),
  OL: () => ({ type: 'numbered-list' }),
  P: (el) => elementAttributes({ type: 'paragraph' }, el),
  PRE: () => ({ type: 'code-block' }),
  TABLE: () => ({ type: 'table' }),
  TD: () => ({ type: 'table-cell' }),
  TH: () => ({ type: 'table-cell' }),
  TR: () => ({ type: 'table-row' }),
  UL: () => ({ type: 'bulleted-list' }),
};

const TEXT_TAGS: Record<string, () => TextAttributes> = {
  CODE: () => ({ code: true }),
  DEL: () => ({ strikethrough: true }),
  EM: () => ({ italic: true }),
  I: () => ({ italic: true }),
  S: () => ({ strikethrough: true }),
  STRONG: () => ({ bold: true }),
  SUB: () => ({ script: 'sub' }),
  SUP: () => ({ script: 'sup' }),
  U: () => ({ underline: true }),
};

const hasTextAttributes = (attrs: TextAttributes) =>
  Object.keys(attrs).length > 0;

const normalizeFontSize = (fontSize: string) => {
  const value = fontSize.trim();

  return CSS_FONT_SIZE_PATTERN.test(value) ? value : undefined;
};

const normalizeCssColor = (color: string) => {
  const value = color.trim();

  return value ? value : undefined;
};

const isExplicitNonBoldFontWeight = (fontWeight: string) => {
  const value = fontWeight.trim().toLowerCase();

  if (!value) {
    return false;
  }

  if (value === 'normal' || value === 'lighter') {
    return true;
  }

  const parsedFontWeight = Number.parseInt(value, 10);

  return Number.isFinite(parsedFontWeight) && parsedFontWeight < 600;
};

export const getTextTagAttributes = (
  nodeName: string,
  el: HTMLElement
): TextAttributes => {
  if (nodeName === 'B') {
    return isExplicitNonBoldFontWeight(el.style.fontWeight)
      ? {}
      : { bold: true };
  }

  return TEXT_TAGS[nodeName]?.() ?? {};
};

export const getStyledTextAttributes = (el: HTMLElement): TextAttributes => {
  const attrs: TextAttributes = {};
  const {
    backgroundColor,
    color,
    fontSize,
    fontStyle,
    fontWeight,
    textDecorationLine,
    verticalAlign,
  } = el.style;
  const parsedFontWeight = Number.parseInt(fontWeight, 10);
  const normalizedBackgroundColor = normalizeCssColor(backgroundColor);
  const normalizedColor = normalizeCssColor(color);
  const normalizedFontSize = normalizeFontSize(fontSize);

  if (isExplicitNonBoldFontWeight(fontWeight)) {
    attrs.bold = false;
  } else if (
    fontWeight === 'bold' ||
    fontWeight === 'bolder' ||
    parsedFontWeight >= 600
  ) {
    attrs.bold = true;
  }

  if (fontStyle === 'normal') {
    attrs.italic = false;
  } else if (fontStyle === 'italic' || fontStyle === 'oblique') {
    attrs.italic = true;
  }

  if (textDecorationLine.includes('underline')) {
    attrs.underline = true;
  }

  if (textDecorationLine.includes('line-through')) {
    attrs.strikethrough = true;
  }

  if (verticalAlign === 'super') {
    attrs.script = 'sup';
  } else if (verticalAlign === 'sub') {
    attrs.script = 'sub';
  }

  if (normalizedBackgroundColor) {
    attrs.backgroundColor = normalizedBackgroundColor;
  }

  if (normalizedColor) {
    attrs.color = normalizedColor;
  }

  if (normalizedFontSize) {
    attrs.fontSize = normalizedFontSize;
  }

  return attrs;
};

const isTextDescendant = (child: DeserializedChild): child is CustomText =>
  typeof child === 'object' &&
  child != null &&
  'text' in child &&
  !('children' in child);

const isElementDescendant = (
  child: DeserializedChild
): child is CustomElement =>
  typeof child === 'object' && child != null && 'children' in child;

export const isDescendant = (child: DeserializedChild): child is Descendant =>
  typeof child === 'object' &&
  child != null &&
  ('text' in child || 'children' in child);

export const applyTextAttributes = (
  children: DeserializedChild[],
  attrs: TextAttributes
): DeserializedChild[] => {
  if (!hasTextAttributes(attrs)) {
    return children;
  }

  return children.map((child) => {
    if (typeof child === 'string') {
      return jsx('text', attrs, child);
    }

    if (isTextDescendant(child)) {
      return { ...attrs, ...child };
    }

    if (isElementDescendant(child)) {
      return {
        ...child,
        children: applyTextAttributes(child.children, attrs).filter(
          isDescendant
        ),
      };
    }

    return child;
  });
};

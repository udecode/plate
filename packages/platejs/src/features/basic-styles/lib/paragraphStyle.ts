import type { PhrasingContent, RootContent } from 'mdast';
import type { MdxJsxAttribute } from 'mdast-util-mdx';

import {
  BaseParagraphPlugin,
  ElementApi,
  getInjectMatch,
  PLUGINS,
  type Descendant,
  type Editor,
  type Element,
  type MarkdownTagNode,
  type NodeKey,
  type Path,
  type PluginFormatRegistry,
} from '../../../core';
import type { AnyBasePlugin } from '../../../lib/plugin/BasePlugin';
import {
  findTopLevelCssColon,
  normalizeCssPropertyName,
  splitCssDeclarations,
} from '../../../lib/plugins/html/cssLexer.internal';
import { isSafeStyleValue } from '../../../lib/plugins/html/cssSafety.internal';

/** Supported CSS line styles for paragraph borders. */
export const PARAGRAPH_BORDER_STYLES = ['solid', 'dashed', 'dotted'] as const;

/** Line style for a paragraph border. */
export type ParagraphBorderStyle = (typeof PARAGRAPH_BORDER_STYLES)[number];

/** Block-level paragraph border configuration stored on targeted elements. */
export type ParagraphBorder = Readonly<{
  /** Render a divider between adjacent paragraphs sharing this border. */
  between?: boolean;
  /** Render a bottom border on the paragraph (or outer bottom of a grouped run). */
  bottom?: boolean;
  /** Safe CSS color value for the border stroke (defaults to `currentColor`). */
  color?: string;
  /** Render a left border on the paragraph. */
  left?: boolean;
  /** Inner paragraph padding in pixels (0-96). */
  padding?: number;
  /** Render a right border on the paragraph. */
  right?: boolean;
  /** Line dash style (defaults to `'solid'`). */
  style?: ParagraphBorderStyle;
  /** Render a top border on the paragraph (or outer top of a grouped run). */
  top?: boolean;
  /** Border stroke width in pixels (defaults to `1`, range `> 0` to `24`). */
  width?: number;
}>;

type BorderSide = 'bottom' | 'left' | 'right' | 'top';

type ParsedBorderSpec = Readonly<{
  color?: string;
  style?: ParagraphBorderStyle;
  width?: number;
}>;

const BORDER_SIDES = [
  'top',
  'bottom',
  'left',
  'right',
] as const satisfies readonly BorderSide[];

const PARAGRAPH_BORDER_KEYS = new Set([
  'between',
  'bottom',
  'color',
  'left',
  'padding',
  'right',
  'style',
  'top',
  'width',
]);

const DEFAULT_BORDER_WIDTH = 1;
const DEFAULT_BORDER_STYLE: ParagraphBorderStyle = 'solid';
const DEFAULT_BORDER_COLOR = 'currentColor';
const MAX_BORDER_WIDTH = 24;
const MAX_BORDER_PADDING = 96;

export const DATA_HTML_BETWEEN = 'data-editor-html-paragraph-border-between';
export const DATA_HTML_BORDER = 'data-editor-html-paragraph-border';
const MD_ATTR_BETWEEN = 'data-border-between';
const MD_ATTR_BORDER = 'data-paragraph-border';

const IGNORED_SHADING_KEYWORDS = new Set([
  'inherit',
  'initial',
  'none',
  'revert',
  'revert-layer',
  'transparent',
  'unset',
]);

const ZERO_ALPHA_RGBA_RE =
  /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0(?:\.0+)?\s*\)$/i;
const CSS_LENGTH_RE = /^(\d+(?:\.\d+)?|\.\d+)\s*(px|pt)?$/i;

export const roundCssNumber = (value: number) => Math.round(value * 100) / 100;

const isBorderStyle = (value: unknown): value is ParagraphBorderStyle =>
  typeof value === 'string' &&
  PARAGRAPH_BORDER_STYLES.some((style) => style === value);

const isValidBorderWidth = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= MAX_BORDER_WIDTH;

const isValidBorderPadding = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_BORDER_PADDING;

const isIgnoredShadingColor = (value: string) => {
  const normalized = value.trim().toLowerCase();

  return (
    normalized.length === 0 ||
    IGNORED_SHADING_KEYWORDS.has(normalized) ||
    ZERO_ALPHA_RGBA_RE.test(normalized)
  );
};

/** Return whether a value is a safe, non-transparent CSS shading color string. */
export const isParagraphShading = (value: unknown): value is string =>
  typeof value === 'string' &&
  isSafeStyleValue(value) &&
  !isIgnoredShadingColor(value);

/** Normalize a paragraph shading color string, or return `undefined` when empty/transparent/unsafe. */
export const normalizeParagraphShading = (
  value: string | null | undefined
): string | undefined => {
  if (typeof value !== 'string') return undefined;

  const trimmed = value.trim();

  return isParagraphShading(trimmed) ? trimmed : undefined;
};

/** Return whether a value satisfies the persisted `ParagraphBorder` schema contract. */
export const isParagraphBorder = (value: unknown): value is ParagraphBorder => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!PARAGRAPH_BORDER_KEYS.has(key)) return false;
  }

  let hasActiveSide = false;

  for (const side of [...BORDER_SIDES, 'between'] as const) {
    const entry = record[side];

    if (entry !== undefined && typeof entry !== 'boolean') return false;
    if (entry === true) hasActiveSide = true;
  }

  if (!hasActiveSide) return false;
  if (record.width !== undefined && !isValidBorderWidth(record.width)) {
    return false;
  }
  if (record.style !== undefined && !isBorderStyle(record.style)) return false;
  if (
    record.color !== undefined &&
    (typeof record.color !== 'string' || !isSafeStyleValue(record.color))
  ) {
    return false;
  }
  if (record.padding !== undefined && !isValidBorderPadding(record.padding)) {
    return false;
  }

  return true;
};

/**
 * Normalize a `ParagraphBorder` into canonical minimal form, dropping falsy side
 * flags and invalid option values. Returns `undefined` when no side is enabled.
 */
export const normalizeParagraphBorder = (
  border: ParagraphBorder | null | undefined
): ParagraphBorder | undefined => {
  if (!border || typeof border !== 'object' || Array.isArray(border)) {
    return undefined;
  }

  const next: {
    between?: boolean;
    bottom?: boolean;
    color?: string;
    left?: boolean;
    padding?: number;
    right?: boolean;
    style?: ParagraphBorderStyle;
    top?: boolean;
    width?: number;
  } = {};

  if (border.top) next.top = true;
  if (border.bottom) next.bottom = true;
  if (border.left) next.left = true;
  if (border.right) next.right = true;
  if (border.between) next.between = true;

  if (!next.top && !next.bottom && !next.left && !next.right && !next.between) {
    return undefined;
  }

  if (isValidBorderWidth(border.width)) {
    next.width = roundCssNumber(border.width);
  }
  if (isBorderStyle(border.style)) {
    next.style = border.style;
  }
  if (typeof border.color === 'string') {
    const trimmed = border.color.trim();

    if (trimmed.length > 0 && isSafeStyleValue(trimmed)) {
      next.color = trimmed;
    }
  }
  if (isValidBorderPadding(border.padding)) {
    next.padding = roundCssNumber(border.padding);
  }

  return next;
};

const normalizeColorForComparison = (color: string | undefined) =>
  (color ?? DEFAULT_BORDER_COLOR).trim().toLowerCase().replaceAll(/\s+/g, ' ');

/** Compare two paragraph border values by their effective visual configuration. */
export const areParagraphBordersEqual = (
  left: unknown,
  right: unknown
): boolean => {
  const a = isParagraphBorder(left) ? left : undefined;
  const b = isParagraphBorder(right) ? right : undefined;

  if (!a && !b) return true;
  if (!a || !b) return false;

  return (
    Boolean(a.top) === Boolean(b.top) &&
    Boolean(a.bottom) === Boolean(b.bottom) &&
    Boolean(a.left) === Boolean(b.left) &&
    Boolean(a.right) === Boolean(b.right) &&
    Boolean(a.between) === Boolean(b.between) &&
    roundCssNumber(a.width ?? DEFAULT_BORDER_WIDTH) ===
      roundCssNumber(b.width ?? DEFAULT_BORDER_WIDTH) &&
    (a.style ?? DEFAULT_BORDER_STYLE) === (b.style ?? DEFAULT_BORDER_STYLE) &&
    normalizeColorForComparison(a.color) ===
      normalizeColorForComparison(b.color) &&
    roundCssNumber(a.padding ?? 0) === roundCssNumber(b.padding ?? 0)
  );
};

const areParagraphShadingsEqual = (left: unknown, right: unknown): boolean => {
  const a = isParagraphShading(left)
    ? left.trim().toLowerCase().replaceAll(/\s+/g, ' ')
    : undefined;
  const b = isParagraphShading(right)
    ? right.trim().toLowerCase().replaceAll(/\s+/g, ' ')
    : undefined;

  return a === b;
};

export const formatBorderStroke = (border: ParagraphBorder) => {
  const width = roundCssNumber(border.width ?? DEFAULT_BORDER_WIDTH);
  const style = border.style ?? DEFAULT_BORDER_STYLE;
  const color = border.color?.trim() || DEFAULT_BORDER_COLOR;

  return `${width}px ${style} ${color}`;
};

export const hasOuterBorderSide = (border: ParagraphBorder) =>
  Boolean(border.top || border.bottom || border.left || border.right);

const parseCssLengthPx = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;

  const trimmed = raw.trim();

  if (trimmed === '0') return 0;

  const match = CSS_LENGTH_RE.exec(trimmed);

  if (!match) return undefined;

  const amount = Number.parseFloat(match[1]);

  if (!Number.isFinite(amount)) return undefined;

  const unit = (match[2] ?? 'px').toLowerCase();

  return roundCssNumber(unit === 'pt' ? (amount * 4) / 3 : amount);
};

const parseCssWidthToken = (token: string): number | undefined => {
  const lower = token.toLowerCase();

  if (lower === 'thin') return 1;
  if (lower === 'medium') return 2;
  if (lower === 'thick') return 3;

  const px = parseCssLengthPx(token);

  return px !== undefined && isValidBorderWidth(px) ? px : undefined;
};

const splitCssValueTokens = (value: string): string[] => {
  const tokens: string[] = [];
  let current = '';
  let depth = 0;

  for (const ch of value.trim()) {
    if (ch === '(') {
      depth += 1;
      current += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (depth === 0 && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (current.length > 0) tokens.push(current);

  return tokens;
};

const parseBorderValue = (
  raw: string | undefined
): ParsedBorderSpec | null | 'unsafe' => {
  if (!raw) return null;

  const trimmed = raw.trim();

  if (!trimmed) return null;
  if (!isSafeStyleValue(trimmed)) return 'unsafe';

  const tokens = splitCssValueTokens(trimmed);

  if (tokens.length === 0) return null;

  let width: number | undefined;
  let style: ParagraphBorderStyle | undefined;
  const colorTokens: string[] = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();

    if (
      lower === 'none' ||
      lower === 'hidden' ||
      lower === '0' ||
      lower === '0px' ||
      lower === '0pt'
    ) {
      return null;
    }
    if (style === undefined && isBorderStyle(lower)) {
      style = lower;
      continue;
    }
    if (width === undefined) {
      const parsedWidth = parseCssWidthToken(token);

      if (parsedWidth !== undefined) {
        width = parsedWidth;
        continue;
      }
    }
    colorTokens.push(token);
  }

  if (width === undefined && style === undefined && colorTokens.length === 0) {
    return null;
  }

  const colorCandidate = colorTokens.join(' ').trim();
  const color =
    colorCandidate.length > 0 &&
    !IGNORED_SHADING_KEYWORDS.has(colorCandidate.toLowerCase()) &&
    isSafeStyleValue(colorCandidate)
      ? colorCandidate
      : undefined;

  return {
    ...(color !== undefined ? { color } : {}),
    ...(style !== undefined ? { style } : {}),
    ...(width !== undefined ? { width } : {}),
  };
};

const parseCssPaddingPx = (raw: string | undefined): number | undefined => {
  if (!raw || !isSafeStyleValue(raw)) return undefined;

  const tokens = splitCssValueTokens(raw);

  for (const token of tokens) {
    const px = parseCssLengthPx(token);

    if (px !== undefined && isValidBorderPadding(px)) return px;
  }

  return undefined;
};

const parseBorderSideFromStyleMap = (
  styles: ReadonlyMap<string, string>,
  side: BorderSide
): ParsedBorderSpec | null | 'unsafe' => {
  const sideShorthand = styles.get(`border-${side}`);

  if (sideShorthand !== undefined) {
    return parseBorderValue(sideShorthand);
  }

  const widthRaw = styles.get(`border-${side}-width`);
  const styleRaw = styles.get(`border-${side}-style`);
  const colorRaw = styles.get(`border-${side}-color`);

  if (
    widthRaw !== undefined ||
    styleRaw !== undefined ||
    colorRaw !== undefined
  ) {
    for (const candidate of [widthRaw, styleRaw, colorRaw]) {
      if (candidate !== undefined && !isSafeStyleValue(candidate)) {
        return 'unsafe';
      }
    }

    const styleLower = styleRaw?.trim().toLowerCase();

    if (styleLower === 'none' || styleLower === 'hidden') return null;

    const widthPx =
      widthRaw !== undefined ? parseCssLengthPx(widthRaw) : undefined;

    if (widthPx === 0) return null;

    const width =
      widthRaw !== undefined ? parseCssWidthToken(widthRaw.trim()) : undefined;
    const style =
      styleLower && isBorderStyle(styleLower) ? styleLower : undefined;
    const colorTrimmed = colorRaw?.trim();
    const color =
      colorTrimmed &&
      !IGNORED_SHADING_KEYWORDS.has(colorTrimmed.toLowerCase()) &&
      isSafeStyleValue(colorTrimmed)
        ? colorTrimmed
        : undefined;

    if (width === undefined && style === undefined) return null;

    return {
      ...(color !== undefined ? { color } : {}),
      ...(style !== undefined ? { style } : {}),
      ...(width !== undefined ? { width } : {}),
    };
  }

  const allShorthand = styles.get('border');

  if (allShorthand !== undefined) {
    return parseBorderValue(allShorthand);
  }

  return null;
};

export const extractBorderFromStyleMap = (
  styles: ReadonlyMap<string, string>,
  extra: Readonly<{
    betweenAttr?: string | true;
    borderAttr?: string | true;
  }>,
  onUnsafe?: (propertyName: string) => void
): ParagraphBorder | undefined => {
  const activeSides: Partial<Record<BorderSide, true>> = {};
  let firstSpec: ParsedBorderSpec | undefined;

  for (const side of BORDER_SIDES) {
    const parsed = parseBorderSideFromStyleMap(styles, side);

    if (parsed === 'unsafe') {
      onUnsafe?.(`border-${side}`);
      continue;
    }
    if (parsed) {
      activeSides[side] = true;
      firstSpec ??= parsed;
    }
  }

  const betweenEnabled =
    extra.betweenAttr === true ||
    extra.betweenAttr === 'true' ||
    extra.betweenAttr === '1';

  if (!firstSpec && typeof extra.borderAttr === 'string') {
    const parsedAttr = parseBorderValue(extra.borderAttr);

    if (parsedAttr === 'unsafe') {
      onUnsafe?.('border');
    } else if (parsedAttr) {
      firstSpec = parsedAttr;
    }
  }

  if (Object.keys(activeSides).length === 0 && !betweenEnabled) {
    return undefined;
  }

  const paddingRaw =
    styles.get('padding') ??
    styles.get('padding-left') ??
    styles.get('padding-top');
  let padding: number | undefined;

  if (paddingRaw !== undefined) {
    if (!isSafeStyleValue(paddingRaw)) {
      onUnsafe?.('padding');
    } else {
      padding = parseCssPaddingPx(paddingRaw);
    }
  }

  return normalizeParagraphBorder({
    ...activeSides,
    ...(betweenEnabled ? { between: true } : {}),
    ...(firstSpec?.width !== undefined ? { width: firstSpec.width } : {}),
    ...(firstSpec?.style !== undefined ? { style: firstSpec.style } : {}),
    ...(firstSpec?.color !== undefined ? { color: firstSpec.color } : {}),
    ...(padding !== undefined ? { padding } : {}),
  });
};

export const readHtmlElementBorderStyles = (
  element: Readonly<HTMLElement>
): Map<string, string> => {
  const styles = new Map<string, string>();
  const styleAttr = element.getAttribute('style');

  if (styleAttr) {
    for (const declaration of splitCssDeclarations(styleAttr)) {
      const colon = findTopLevelCssColon(declaration);

      if (colon <= 0) continue;

      const name = normalizeCssPropertyName(declaration.slice(0, colon));
      const value = declaration.slice(colon + 1).trim();

      if (name && value) styles.set(name, value);
    }
  }

  const copyDomProp = (cssName: string, domValue: string | undefined) => {
    if (!styles.has(cssName) && domValue) {
      styles.set(cssName, domValue);
    }
  };

  copyDomProp('border', element.style.border);
  copyDomProp('border-top', element.style.borderTop);
  copyDomProp('border-bottom', element.style.borderBottom);
  copyDomProp('border-left', element.style.borderLeft);
  copyDomProp('border-right', element.style.borderRight);
  copyDomProp('border-top-width', element.style.borderTopWidth);
  copyDomProp('border-top-style', element.style.borderTopStyle);
  copyDomProp('border-top-color', element.style.borderTopColor);
  copyDomProp('border-bottom-width', element.style.borderBottomWidth);
  copyDomProp('border-bottom-style', element.style.borderBottomStyle);
  copyDomProp('border-bottom-color', element.style.borderBottomColor);
  copyDomProp('border-left-width', element.style.borderLeftWidth);
  copyDomProp('border-left-style', element.style.borderLeftStyle);
  copyDomProp('border-left-color', element.style.borderLeftColor);
  copyDomProp('border-right-width', element.style.borderRightWidth);
  copyDomProp('border-right-style', element.style.borderRightStyle);
  copyDomProp('border-right-color', element.style.borderRightColor);
  copyDomProp('padding', element.style.padding);
  copyDomProp('padding-top', element.style.paddingTop);
  copyDomProp('padding-left', element.style.paddingLeft);

  return styles;
};

const resolveElementPath = (
  editor: Editor,
  element: Element,
  path?: Path,
  attributes?: Record<string, unknown>
): Path | undefined => {
  if (path && path.length > 0) return path;

  const nodeKey = attributes?.['data-editor-node-key'];

  if (typeof nodeKey === 'string' && nodeKey.length > 0) {
    const resolved = editor.read.nodes.path(nodeKey as NodeKey);

    if (resolved) return resolved;
  }

  const rawPath = attributes?.['data-editor-path'];

  if (typeof rawPath === 'string' && rawPath.length > 0) {
    const parsed = rawPath.split(',').map(Number);

    if (parsed.length > 0 && parsed.every(Number.isSafeInteger)) {
      return parsed;
    }
  }

  return editor.read.nodes.path(element);
};

export const readAdjacentSiblings = (
  editor: Editor,
  element: Element,
  path?: Path,
  attributes?: Record<string, unknown>
): Readonly<{ next: Element | undefined; prev: Element | undefined }> => {
  const resolvedPath = resolveElementPath(editor, element, path, attributes);

  if (!resolvedPath || resolvedPath.length === 0) {
    return { next: undefined, prev: undefined };
  }

  const rootAttr = attributes?.['data-editor-root'];
  const root =
    typeof rootAttr === 'string' && rootAttr.length > 0
      ? rootAttr
      : editor.read.view.root();
  let siblings: readonly Descendant[] | undefined =
    root && root !== 'main' ? editor.read.root(root) : editor.read.children();

  for (let depth = 0; depth < resolvedPath.length - 1; depth += 1) {
    const parent: Descendant | undefined = siblings?.[resolvedPath[depth]];

    if (!parent || !ElementApi.isElement(parent)) {
      return { next: undefined, prev: undefined };
    }
    siblings = parent.children;
  }

  if (!siblings) return { next: undefined, prev: undefined };

  const index = resolvedPath.at(-1) ?? -1;
  const prevNode = index > 0 ? siblings[index - 1] : undefined;
  const nextNode =
    index >= 0 && index + 1 < siblings.length ? siblings[index + 1] : undefined;

  return {
    next: nextNode && ElementApi.isElement(nextNode) ? nextNode : undefined,
    prev: prevNode && ElementApi.isElement(prevNode) ? prevNode : undefined,
  };
};

export const isSameVisualGroup = (
  current: Element,
  sibling: Element | undefined,
  plugin: Pick<AnyBasePlugin, 'inject' | 'name' | 'targetPlugins'>,
  editor: Editor
): boolean => {
  if (!sibling || !getInjectMatch(editor, plugin)(sibling)) return false;

  const currentHasStyle =
    isParagraphBorder(current.paragraphBorder) ||
    isParagraphShading(current.paragraphShading);

  if (!currentHasStyle) return false;

  return (
    areParagraphBordersEqual(
      current.paragraphBorder,
      sibling.paragraphBorder
    ) &&
    areParagraphShadingsEqual(
      current.paragraphShading,
      sibling.paragraphShading
    )
  );
};

export const buildBorderRenderStyle = (
  border: ParagraphBorder,
  sameAsPrev: boolean,
  sameAsNext: boolean
): Record<string, number | string> => {
  const stroke = formatBorderStroke(border);
  const style: Record<string, number | string> = {};

  if (border.left) style.borderLeft = stroke;
  if (border.right) style.borderRight = stroke;

  if (sameAsPrev) {
    style.marginTop = 0;
    if (border.between) style.borderTop = stroke;
  } else if (border.top) {
    style.borderTop = stroke;
  }

  if (sameAsNext) {
    style.marginBottom = 0;
  } else if (border.bottom) {
    style.borderBottom = stroke;
  }

  if (border.padding !== undefined) {
    const pad = `${roundCssNumber(border.padding)}px`;

    if (!sameAsPrev && !sameAsNext) {
      style.padding = pad;
    } else {
      style.paddingLeft = pad;
      style.paddingRight = pad;
      if (!sameAsPrev || border.between) style.paddingTop = pad;
      if (!sameAsNext || border.between) style.paddingBottom = pad;
    }
  }

  return style;
};

const buildParagraphStyleCssDeclarations = (
  border: ParagraphBorder | undefined,
  shading: string | undefined
): string[] => {
  const declarations: string[] = [];

  if (border) {
    const stroke = formatBorderStroke(border);

    if (border.top) declarations.push(`border-top: ${stroke}`);
    if (border.bottom) declarations.push(`border-bottom: ${stroke}`);
    if (border.left) declarations.push(`border-left: ${stroke}`);
    if (border.right) declarations.push(`border-right: ${stroke}`);
    if (border.padding !== undefined) {
      declarations.push(`padding: ${roundCssNumber(border.padding)}px`);
    }
  }

  if (shading) {
    declarations.push(`background-color: ${shading}`);
  }

  return declarations;
};

const parseStyleStringToMap = (raw: string): Map<string, string> => {
  const styles = new Map<string, string>();

  for (const declaration of splitCssDeclarations(raw)) {
    const colon = findTopLevelCssColon(declaration);

    if (colon <= 0) continue;

    const name = normalizeCssPropertyName(declaration.slice(0, colon));
    const value = declaration.slice(colon + 1).trim();

    if (name && value) styles.set(name, value);
  }

  return styles;
};

export const decodeStyledParagraphMarkdown = ({
  caption,
  decode,
  node,
  readTagAttributes,
  registry,
  report,
}: {
  caption: (children: readonly Descendant[]) => readonly Descendant[] | null;
  decode: (nodes: readonly RootContent[]) => Descendant[];
  node: MarkdownTagNode;
  readTagAttributes: () => {
    attributes: Readonly<Record<string, string | true>>;
    properties: Readonly<Record<string, unknown>>;
  };
  registry: PluginFormatRegistry;
  report: (diagnostic: { key: string; message: string }) => void;
}) => {
  const { attributes, properties } = readTagAttributes();
  const rawStyle =
    typeof attributes.style === 'string' ? attributes.style : undefined;
  const betweenAttr = attributes[MD_ATTR_BETWEEN];
  const borderAttr = attributes[MD_ATTR_BORDER];

  if (
    rawStyle === undefined &&
    betweenAttr === undefined &&
    borderAttr === undefined
  ) {
    return undefined;
  }

  const styles = rawStyle ? parseStyleStringToMap(rawStyle) : new Map();
  const hasBorderPlugin = registry.has(PLUGINS.paragraphBorder);
  const hasShadingPlugin = registry.has(PLUGINS.paragraphShading);

  let paragraphBorder: ParagraphBorder | undefined;

  if (hasBorderPlugin) {
    paragraphBorder = extractBorderFromStyleMap(
      styles,
      { betweenAttr, borderAttr },
      (propertyName) => {
        report({
          key: 'paragraphBorder',
          message: `Markdown style "${propertyName}" on <p> has an unsafe value and was omitted.`,
        });
      }
    );
  }

  let paragraphShading: string | undefined;

  if (hasShadingPlugin) {
    const rawBg = styles.get('background-color') ?? styles.get('background');

    if (rawBg !== undefined) {
      if (!isSafeStyleValue(rawBg)) {
        report({
          key: 'paragraphShading',
          message:
            'Markdown style "background-color" on <p> has an unsafe value and was omitted.',
        });
      } else {
        paragraphShading = normalizeParagraphShading(rawBg);
      }
    }
  }

  const paragraphType = registry.type(BaseParagraphPlugin) ?? PLUGINS.paragraph;
  const decoded = decode(node.children);
  const inlineChildren = caption(decoded);
  const children =
    inlineChildren && inlineChildren.length > 0
      ? [...inlineChildren]
      : [{ text: '' }];

  return {
    ...properties,
    ...(paragraphBorder ? { paragraphBorder } : {}),
    ...(paragraphShading ? { paragraphShading } : {}),
    children,
    type: paragraphType,
  };
};

export const encodeStyledParagraphMarkdown = ({
  encodePhrasing,
  node,
  preserve,
  readPlainInline,
  registry,
}: {
  encodePhrasing: (nodes: readonly Descendant[]) => PhrasingContent[];
  node: Element;
  preserve: (...keys: readonly string[]) => void;
  readPlainInline: (children: readonly Descendant[]) => string | null;
  registry: PluginFormatRegistry;
}): RootContent | undefined => {
  const border =
    registry.has(PLUGINS.paragraphBorder) &&
    isParagraphBorder(node.paragraphBorder)
      ? node.paragraphBorder
      : undefined;
  const shading =
    registry.has(PLUGINS.paragraphShading) &&
    isParagraphShading(node.paragraphShading)
      ? normalizeParagraphShading(node.paragraphShading)
      : undefined;

  if (!border && !shading) return undefined;

  const declarations = buildParagraphStyleCssDeclarations(border, shading);
  const attributes: MdxJsxAttribute[] = [];

  if (declarations.length > 0) {
    attributes.push({
      name: 'style',
      type: 'mdxJsxAttribute',
      value: declarations.join('; '),
    });
  }
  if (border?.between) {
    attributes.push({
      name: MD_ATTR_BETWEEN,
      type: 'mdxJsxAttribute',
      value: 'true',
    });
    if (!hasOuterBorderSide(border)) {
      attributes.push({
        name: MD_ATTR_BORDER,
        type: 'mdxJsxAttribute',
        value: formatBorderStroke(border),
      });
    }
  }

  if (border) preserve('paragraphBorder');
  if (shading) preserve('paragraphShading');

  const phrasing =
    readPlainInline(node.children) === '' ? [] : encodePhrasing(node.children);

  return {
    attributes,
    children:
      phrasing.length > 0 ? [{ children: phrasing, type: 'paragraph' }] : [],
    name: 'p',
    type: 'mdxJsxFlowElement',
  };
};

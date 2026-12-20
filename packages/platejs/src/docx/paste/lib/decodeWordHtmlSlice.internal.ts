import {
  type Descendant,
  type Editor,
  ElementApi,
  type ElementNode,
  TextApi,
  type TextNode,
} from '../../../core';
import {
  parseCssDeclaration,
  splitCssDeclarations,
} from '../../html/cssLexer.internal';
import { isSafeStyleValue } from '../../html/cssSafety.internal';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../../html/htmlLimits.internal';
import { parseDocxHtml } from '../../index';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';

export type WordHtmlDecodeReport = (
  diagnostic: Readonly<{ impact: 'lossy'; message: string }>
) => void;

export type WordHtmlSlice = Readonly<{
  content: readonly Descendant[];
  openEnd: number;
  openStart: number;
}>;

const HEAVY_WEIGHT = 600;
const BOLD_WEIGHT = 700;
const BOLD_TAGS = new Set(['B', 'STRONG']);
const BOLD_BLOCK_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TH']);
const ITALIC_TAGS = new Set(['EM', 'I']);
const STRIKETHROUGH_TAGS = new Set(['DEL', 'S', 'STRIKE']);
const UNDERLINE_TAGS = new Set(['U']);
const ALIGNMENTS = new Set([
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
]);
const CSS_NUMBER_RE = /^\+?(\d+|\d*\.\d+)(e[+-]?\d+)?$/;
const LINE_HEIGHT_RE = /^(\d+(?:\.\d+)?|\.\d+)(?:e([+-]?\d+))?(%|em)?$/i;
const CSS_PIXEL_RE = /^(-?\d+(?:\.\d+)?|\.\d+)\s*px$/i;
const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const;

const IGNORE_TAGS = new Set([
  'COL',
  'COLGROUP',
  'HEAD',
  'LINK',
  'META',
  'NOSCRIPT',
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'TITLE',
]);

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BODY',
  'CAPTION',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);

let pastedListIdSeq = 0;

const bolderWeight = (parent: number): number =>
  parent < 350 ? 400 : parent < 550 ? 700 : Math.max(parent, 900);

const lighterWeight = (parent: number): number =>
  parent < 100 ? parent : parent < 550 ? 100 : parent < 750 ? 400 : 700;

const absoluteWeight = (value: string): number | undefined => {
  if (value === 'normal' || value === 'initial') return 400;
  if (value === 'bold') return BOLD_WEIGHT;
  if (!CSS_NUMBER_RE.test(value)) return undefined;
  const weight = Number(value);
  return weight >= 1 && weight <= 1000 ? weight : undefined;
};

const statedOrRelativeWeight = (
  value: string,
  parent: () => number
): number | undefined => {
  if (value === 'inherit' || value === 'unset') return parent();
  if (value === 'bolder') return bolderWeight(parent());
  if (value === 'lighter') return lighterWeight(parent());
  return absoluteWeight(value);
};

const isItalicStyle = (value: string): boolean =>
  value === 'italic' || value === 'oblique' || value.startsWith('oblique ');

const isResetStyle = (value: string): boolean =>
  value === 'normal' || value === 'initial';

const parseCssPx = (value: string | null | undefined): number | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  const pxMatch = CSS_PIXEL_RE.exec(trimmed);
  if (pxMatch) {
    const num = Number(pxMatch[1]);
    return Number.isFinite(num) ? num : undefined;
  }
  const unitMatch = /^(-?\d+(?:\.\d+)?|\.\d+)\s*(pt|in|cm|mm|pc)?$/i.exec(
    trimmed
  );
  if (!unitMatch) return undefined;
  const amount = Number(unitMatch[1]);
  if (!Number.isFinite(amount)) return undefined;
  const unit = (unitMatch[2] ?? 'px').toLowerCase();
  const px =
    unit === 'pt'
      ? (amount * 4) / 3
      : unit === 'in'
        ? amount * 96
        : unit === 'cm'
          ? (amount * 96) / 2.54
          : unit === 'mm'
            ? (amount * 96) / 25.4
            : unit === 'pc'
              ? amount * 16
              : amount;
  return Math.round(px * 100) / 100;
};

const parsePositivePx = (
  value: string | null | undefined
): number | undefined => {
  const px = parseCssPx(value);
  return px !== undefined && px > 0 ? px : undefined;
};

const parseSafeInt = (value: string | null | undefined): number | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

const parseLineHeight = (text: string): number | undefined => {
  const match = LINE_HEIGHT_RE.exec(text.trim());
  if (!match) return undefined;
  const [, digits, exponent = '0', unit] = match;
  const value = Number(
    `${digits}e${Number(exponent) - (unit === '%' ? 2 : 0)}`
  );
  return Number.isFinite(value) && value > 0 && value <= 10 ? value : undefined;
};

const normalizeFontFamily = (raw: string): string => {
  const parts = raw
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      const singleQuoted = /^'([^']*)'$/.exec(trimmed);
      if (singleQuoted) {
        const inner = singleQuoted[1];
        return /\s/.test(inner) ? `"${inner}"` : inner;
      }
      const doubleQuoted = /^"([^"]*)"$/.exec(trimmed);
      if (doubleQuoted) {
        const inner = doubleQuoted[1];
        return /\s/.test(inner) ? `"${inner}"` : inner;
      }
      return trimmed;
    })
    .filter(Boolean);
  return parts.join(', ');
};

const isConsolasFont = (fontFamily: string | undefined): boolean => {
  if (!fontFamily) return false;
  const normalized = fontFamily.replaceAll(/["']/g, '').trim().toLowerCase();
  return normalized === 'consolas' || normalized.startsWith('consolas,');
};

const isDefaultBackgroundColor = (value: string): boolean => {
  const lower = value.replaceAll(/\s+/g, '').toLowerCase();
  return (
    !lower ||
    lower === 'transparent' ||
    lower === 'none' ||
    lower === 'initial' ||
    lower === 'inherit' ||
    lower === 'rgba(0,0,0,0)'
  );
};

const isDefaultTextColor = (value: string): boolean => {
  const lower = value.replaceAll(/\s+/g, '').toLowerCase();
  return (
    !lower ||
    lower === 'inherit' ||
    lower === 'initial' ||
    lower === 'windowtext'
  );
};

const parseBackgroundColorFromStyle = (
  element: HTMLElement
): string | undefined => {
  const decls = splitCssDeclarations(element.getAttribute('style') ?? '');
  let chosen: string | undefined;
  let chosenImportant = false;
  for (const rawDecl of decls) {
    const d = parseCssDeclaration(rawDecl);
    if (!d) continue;
    const prop = d.property.toLowerCase();
    if (prop !== 'background-color' && prop !== 'background') {
      continue;
    }
    if (chosenImportant && !d.important) continue;
    const val = d.value.trim();
    if (!val || !isSafeStyleValue(val)) continue;
    if (prop === 'background') {
      const colorToken = extractColorFromBackgroundShorthand(val);
      if (colorToken) {
        chosen = colorToken;
        chosenImportant = d.important;
      }
    } else {
      chosen = val;
      chosenImportant = d.important;
    }
  }
  if (!chosen) {
    const fromDom = element.style.backgroundColor || element.style.background;
    if (fromDom && isSafeStyleValue(fromDom)) {
      chosen = extractColorFromBackgroundShorthand(fromDom) ?? fromDom;
    }
  }
  if (!chosen || isDefaultBackgroundColor(chosen)) return undefined;
  return chosen;
};

const extractColorFromBackgroundShorthand = (
  value: string
): string | undefined => {
  const trimmed = value.trim();
  if (!trimmed || isDefaultBackgroundColor(trimmed)) return undefined;
  if (/^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?)\([^)]*\)|[a-z]+)$/i.test(trimmed)) {
    return trimmed;
  }
  const tokens =
    trimmed.match(/(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]{3,8}|\S+/gi) ?? [];
  const skip = new Set([
    'none',
    'repeat',
    'no-repeat',
    'repeat-x',
    'repeat-y',
    'scroll',
    'fixed',
    'local',
    'top',
    'bottom',
    'left',
    'right',
    'center',
    'border-box',
    'padding-box',
    'content-box',
    'auto',
    'cover',
    'contain',
  ]);
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (
      skip.has(lower) ||
      lower.startsWith('url(') ||
      /^[\d./%-]+/.test(lower)
    ) {
      continue;
    }
    if (!isDefaultBackgroundColor(tok)) return tok;
  }
  return undefined;
};

const parseBorderSideFromStyle = (
  style: CSSStyleDeclaration,
  side: (typeof BORDER_SIDES)[number]
): Readonly<{ color?: string; style: string; width: number }> | undefined => {
  const rawStyle =
    side === 'top'
      ? style.borderTopStyle
      : side === 'right'
        ? style.borderRightStyle
        : side === 'bottom'
          ? style.borderBottomStyle
          : style.borderLeftStyle;
  const rawWidth =
    side === 'top'
      ? style.borderTopWidth
      : side === 'right'
        ? style.borderRightWidth
        : side === 'bottom'
          ? style.borderBottomWidth
          : style.borderLeftWidth;
  const rawColor =
    side === 'top'
      ? style.borderTopColor
      : side === 'right'
        ? style.borderRightColor
        : side === 'bottom'
          ? style.borderBottomColor
          : style.borderLeftColor;

  if (!rawStyle || rawStyle === 'none' || rawStyle === 'hidden') {
    return undefined;
  }
  const width = parseCssPx(rawWidth);
  if (width === undefined || width <= 0) return undefined;

  return {
    ...(rawColor ? { color: rawColor } : {}),
    style: rawStyle,
    width,
  };
};

const parseTableCellBorders = (
  element: HTMLElement
):
  | Record<string, Readonly<{ color?: string; style: string; width: number }>>
  | undefined => {
  const out: Record<
    string,
    Readonly<{ color?: string; style: string; width: number }>
  > = {};
  for (const side of BORDER_SIDES) {
    const parsed = parseBorderSideFromStyle(element.style, side);
    if (parsed) out[side] = parsed;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const parseHtmlVerticalAlign = (
  value: string | null | undefined
): 'bottom' | 'middle' | 'top' | undefined => {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'top') return 'top';
  if (normalized === 'middle' || normalized === 'center') return 'middle';
  if (normalized === 'bottom') return 'bottom';
  return undefined;
};

const resolvePluginTargetTypes = (
  editor: Editor,
  pluginKey: string
): ReadonlySet<string> | null => {
  const entry = editor.kit.pluginsByKey.get(pluginKey);
  if (!entry) return null;
  const rawTargets =
    (entry.options as { readonly targetPlugins?: readonly unknown[] })
      ?.targetPlugins ??
    (
      entry.handle.spec as {
        readonly targetPlugins?: readonly unknown[];
      }
    )?.targetPlugins;
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
    return null;
  }
  const types = new Set<string>();
  for (const target of rawTargets) {
    if (typeof target === 'string') {
      const targetEntry = editor.kit.pluginsByKey.get(target);
      const t = targetEntry?.handle.spec.node?.type ?? target;
      types.add(t);
    } else if (target && typeof target === 'object') {
      const rec = target as {
        readonly handle?: {
          readonly key?: string;
          readonly spec?: { readonly node?: { readonly type?: string } };
        };
        readonly key?: string;
        readonly spec?: { readonly node?: { readonly type?: string } };
      };
      const key = rec.handle?.key ?? rec.key;
      const specType = rec.handle?.spec?.node?.type ?? rec.spec?.node?.type;
      if (specType) {
        types.add(specType);
      } else if (key) {
        const targetEntry = editor.kit.pluginsByKey.get(key);
        types.add(targetEntry?.handle.spec.node?.type ?? key);
      }
    }
  }
  return types;
};

const mergeAdjacentTextNodes = (nodes: readonly Descendant[]): Descendant[] => {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const prev = out.at(-1);
    if (prev && TextApi.isText(prev) && TextApi.isText(node)) {
      const prevKeys = Object.keys(prev).filter((k) => k !== 'text');
      const nextKeys = Object.keys(node).filter((k) => k !== 'text');
      if (
        prevKeys.length === nextKeys.length &&
        prevKeys.every(
          (k) =>
            (prev as Record<string, unknown>)[k] ===
            (node as Record<string, unknown>)[k]
        )
      ) {
        out[out.length - 1] = {
          ...prev,
          text: prev.text + node.text,
        };
        continue;
      }
    }
    out.push(node);
  }
  return out;
};

const areEqualTextMarks = (a: TextNode, b: TextNode): boolean => {
  const aKeys = Object.keys(a).filter((k) => k !== 'text');
  const bKeys = Object.keys(b).filter((k) => k !== 'text');
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (k) =>
        (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]
    )
  );
};

const findAncestorTag = (
  element: Element | null,
  tagName: string
): HTMLElement | null => {
  let cur = element?.parentElement ?? null;
  while (cur) {
    if (cur.tagName === tagName) return cur;
    cur = cur.parentElement;
  }
  return null;
};

const computeColWidths = (table: HTMLTableElement): number[] | undefined => {
  const cols = Array.from(table.querySelectorAll(':scope > colgroup > col'));
  const widths: Array<number | undefined> = [];
  for (const col of cols) {
    const span = Math.max(1, parseSafeInt(col.getAttribute('span')) ?? 1);
    const w = parsePositivePx(
      (col as HTMLElement).style.width || col.getAttribute('width')
    );
    for (let i = 0; i < span; i += 1) {
      widths.push(w);
    }
  }
  if (widths.some((w) => w !== undefined && w > 0)) {
    return widths.map((w) => (w !== undefined && w > 0 ? w : 0));
  }

  const rows = Array.from(
    table.querySelectorAll(
      ':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr, :scope > tr'
    )
  );
  const inferred: Array<number | undefined> = [];
  const occupied: number[] = [];
  for (const row of rows) {
    for (let i = 0; i < occupied.length; i += 1) {
      occupied[i] = Math.max(0, occupied[i] - 1);
    }
    let col = 0;
    const cells = Array.from(row.children).filter(
      (c): c is HTMLElement => c.tagName === 'TD' || c.tagName === 'TH'
    );
    for (const cell of cells) {
      while ((occupied[col] ?? 0) > 0) col += 1;
      const cs = Math.max(1, parseSafeInt(cell.getAttribute('colspan')) ?? 1);
      const rs = Math.max(1, parseSafeInt(cell.getAttribute('rowspan')) ?? 1);
      if (cs === 1) {
        const w = parsePositivePx(
          cell.style.width || cell.getAttribute('width')
        );
        if (w !== undefined && inferred[col] === undefined) {
          inferred[col] = w;
        }
      }
      if (rs > 1) {
        for (let k = 0; k < cs; k += 1) {
          occupied[col + k] = Math.max(occupied[col + k] ?? 0, rs);
        }
      }
      col += cs;
    }
  }
  if (inferred.some((w) => w !== undefined && w > 0)) {
    return inferred.map((w) => (w !== undefined && w > 0 ? w : 0));
  }
  return undefined;
};

export const decodeWordHtmlSlice = (
  editor: Editor,
  cleanedHtml: string,
  report?: WordHtmlDecodeReport
): WordHtmlSlice | null => {
  const doc = parseDocxHtml(
    `<div data-editor-word-paste="true">${cleanedHtml}</div>`
  );
  const { body } = doc;
  if (!body) return { content: [], openEnd: 0, openStart: 0 };

  let elementCount = 0;
  let exceededLimits = false;
  const checkLimits = (node: Node, depth: number): void => {
    if (exceededLimits) return;
    if (depth > DEFAULT_TEXT_PARSE_LIMITS.maxDepth) {
      exceededLimits = true;
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) {
        elementCount += 1;
        if (elementCount > DEFAULT_TEXT_PARSE_LIMITS.maxNodes) {
          exceededLimits = true;
          return;
        }
        checkLimits(child, depth + 1);
      }
    }
  };
  checkLimits(body, 0);
  if (exceededLimits) return null;

  const plugins = editor.kit.pluginsByKey;
  const schemaNodes = editor.kit.schema.nodes;

  const hasBold = plugins.has('bold');
  const hasItalic = plugins.has('italic');
  const hasUnderline = plugins.has('underline');
  const hasStrikethrough = plugins.has('strikethrough');
  const hasCode = plugins.has('code');
  const hasScript = plugins.has('script');
  const hasSubscript = plugins.has('subscript');
  const hasSuperscript = plugins.has('superscript');
  const hasColor = plugins.has('color') || plugins.has('fontColor');
  const hasBackgroundColor =
    plugins.has('backgroundColor') || plugins.has('fontBackgroundColor');
  const hasFontFamily = plugins.has('fontFamily');
  const hasFontSize = plugins.has('fontSize');

  const hasIndent = plugins.has('indent');
  const hasList = plugins.has('list');
  const hasTextAlign = plugins.has('textAlign') || plugins.has('align');
  const hasLineHeight = plugins.has('lineHeight');

  const headingType = schemaNodes.has('heading')
    ? 'heading'
    : schemaNodes.has('h1')
      ? 'h'
      : null;
  const hasBlockquote =
    schemaNodes.has('blockquote') || plugins.has('blockquote');
  const hasCodeBlock =
    schemaNodes.has('codeBlock') ||
    schemaNodes.has('code_block') ||
    plugins.has('codeBlock');
  const codeBlockType = schemaNodes.has('codeBlock')
    ? 'codeBlock'
    : schemaNodes.has('code_block')
      ? 'code_block'
      : 'codeBlock';
  const hasHr =
    schemaNodes.has('horizontalRule') ||
    schemaNodes.has('hr') ||
    plugins.has('horizontalRule');
  const hrType = schemaNodes.has('horizontalRule') ? 'horizontalRule' : 'hr';
  const hasLink =
    schemaNodes.has('link') || schemaNodes.has('a') || plugins.has('link');
  const linkType = schemaNodes.has('link') ? 'link' : 'a';
  const hasImage =
    schemaNodes.has('image') ||
    schemaNodes.has('img') ||
    plugins.has('image') ||
    plugins.has('img');
  const imageType = schemaNodes.has('image') ? 'image' : 'img';
  const hasTable = schemaNodes.has('table') || plugins.has('table');
  const tableRowType =
    schemaNodes.has('tr') && !schemaNodes.has('tableRow') ? 'tr' : 'tableRow';
  const tableCellType =
    schemaNodes.has('td') && !schemaNodes.has('tableCell') ? 'td' : 'tableCell';

  const alignTargets = resolvePluginTargetTypes(editor, 'textAlign');
  const lineHeightTargets = resolvePluginTargetTypes(editor, 'lineHeight');
  const indentTargets = resolvePluginTargetTypes(editor, 'indent');
  const listTargets = resolvePluginTargetTypes(editor, 'list');

  const allowsTarget = (
    targets: ReadonlySet<string> | null,
    blockType: string
  ): boolean => targets === null || targets.has(blockType);

  const remappedListIds = new Map<string, string>();
  const resolveListId = (rawId: string | null | undefined): string => {
    const key =
      rawId && rawId.length > 0 ? rawId : `__anon_${pastedListIdSeq + 1}`;
    let mapped = remappedListIds.get(key);
    if (!mapped) {
      pastedListIdSeq += 1;
      mapped = `list_${pastedListIdSeq}`;
      remappedListIds.set(key, mapped);
    }
    return mapped;
  };

  const drawnWeights = new WeakMap<Element, number>();
  const statedWeight = (el: Element): string =>
    (el as HTMLElement).style?.fontWeight?.trim().toLowerCase() ?? '';
  const drawnWeight = (el: Element | null): number => {
    if (!el) return 400;
    const cached = drawnWeights.get(el);
    if (cached !== undefined) return cached;
    const parent = () => drawnWeight(el.parentElement);
    const weight = statedOrRelativeWeight(statedWeight(el), parent);
    let resolved: number;
    if (weight !== undefined) {
      resolved = weight;
    } else if (BOLD_TAGS.has(el.tagName)) {
      resolved = Math.max(BOLD_WEIGHT, bolderWeight(parent()));
    } else if (BOLD_BLOCK_TAGS.has(el.tagName)) {
      resolved = BOLD_WEIGHT;
    } else {
      resolved = parent();
    }
    drawnWeights.set(el, resolved);
    return resolved;
  };

  const decodeBold = (el: HTMLElement): boolean | undefined => {
    const parent = () => drawnWeight(el.parentElement);
    const weight = statedOrRelativeWeight(statedWeight(el), parent);
    if (weight === undefined) return BOLD_TAGS.has(el.tagName) || undefined;
    if (weight >= HEAVY_WEIGHT) return true;
    return parent() >= HEAVY_WEIGHT ? false : undefined;
  };

  const statedFontStyle = (el: Element): string =>
    (el as HTMLElement).style?.fontStyle?.trim().toLowerCase() ?? '';
  const drawnItalic = (el: Element | null): boolean => {
    if (!el) return false;
    const style = statedFontStyle(el);
    if (isItalicStyle(style)) return true;
    if (isResetStyle(style)) return false;
    if (style === 'inherit' || style === 'unset') {
      return drawnItalic(el.parentElement);
    }
    return ITALIC_TAGS.has(el.tagName) || drawnItalic(el.parentElement);
  };

  const decodeItalic = (el: HTMLElement): boolean | undefined => {
    const style = statedFontStyle(el);
    if (isItalicStyle(style)) return true;
    if (isResetStyle(style)) {
      return drawnItalic(el.parentElement) ? false : undefined;
    }
    if (style === 'inherit' || style === 'unset') return undefined;
    return ITALIC_TAGS.has(el.tagName) || undefined;
  };

  const textDecorationTokens = (el: HTMLElement): string[] => {
    const raw = [el.style?.textDecorationLine, el.style?.textDecoration]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return raw.split(/\s+/).filter(Boolean);
  };

  const applyElementMarks = (
    el: HTMLElement,
    inherited: Readonly<Record<string, unknown>>,
    inCodeBlock: boolean
  ): Record<string, unknown> => {
    const next: Record<string, unknown> = { ...inherited };

    if (hasBold) {
      const b = decodeBold(el);
      if (b === true) next.bold = true;
      else if (b === false) delete next.bold;
    }
    if (hasItalic) {
      const it = decodeItalic(el);
      if (it === true) next.italic = true;
      else if (it === false) delete next.italic;
    }
    const deco = textDecorationTokens(el);
    if (hasUnderline) {
      if (UNDERLINE_TAGS.has(el.tagName) || deco.includes('underline')) {
        next.underline = true;
      } else if (deco.includes('none')) {
        delete next.underline;
      }
    }
    if (hasStrikethrough) {
      if (STRIKETHROUGH_TAGS.has(el.tagName) || deco.includes('line-through')) {
        next.strikethrough = true;
      } else if (deco.includes('none')) {
        delete next.strikethrough;
      }
    }
    if (hasCode && !inCodeBlock) {
      const blockP = findAncestorTag(el, 'P');
      const blockIsConsolas =
        (blockP && isConsolasFont(blockP.style?.fontFamily)) ||
        findAncestorTag(el, 'PRE') !== null;
      if (
        !blockIsConsolas &&
        (el.tagName === 'CODE' || isConsolasFont(el.style?.fontFamily))
      ) {
        next.code = true;
      }
    }
    if (el.tagName === 'SUP') {
      if (hasScript) next.script = 'sup';
      else if (hasSuperscript) next.superscript = true;
    } else if (el.tagName === 'SUB') {
      if (hasScript) next.script = 'sub';
      else if (hasSubscript) next.subscript = true;
    }

    if (hasColor && el.style?.color) {
      const c = el.style.color.trim();
      if (c && !isDefaultTextColor(c) && isSafeStyleValue(c)) {
        next.color = c;
      }
    }
    if (hasBackgroundColor && !BLOCK_TAGS.has(el.tagName)) {
      const bg = parseBackgroundColorFromStyle(el);
      if (bg) next.backgroundColor = bg;
    }
    if (hasFontFamily && el.style?.fontFamily && !inCodeBlock) {
      const ff = normalizeFontFamily(el.style.fontFamily);
      if (ff && isSafeStyleValue(ff)) {
        next.fontFamily = ff;
      }
    }
    if (hasFontSize && el.style?.fontSize && !inCodeBlock) {
      const fs = el.style.fontSize.trim();
      if (fs && isSafeStyleValue(fs)) {
        next.fontSize = fs;
      }
    }
    return next;
  };

  const extractBlockProps = (
    el: HTMLElement,
    blockType: string,
    extraListContext?: Readonly<{
      indent: number;
      listId: string;
      listType: 'bulleted' | 'numbered';
    }>
  ): Record<string, unknown> => {
    const props: Record<string, unknown> = {};

    if (hasTextAlign && allowsTarget(alignTargets, blockType)) {
      const align = el.style?.textAlign?.trim().toLowerCase();
      if (
        align &&
        ALIGNMENTS.has(align) &&
        align !== 'left' &&
        align !== 'start'
      ) {
        props.textAlign = align;
      }
    }

    if (hasLineHeight && allowsTarget(lineHeightTargets, blockType)) {
      const lh = el.style?.lineHeight;
      if (lh) {
        const parsed = parseLineHeight(lh);
        if (parsed !== undefined) props.lineHeight = parsed;
      }
    }

    const rawListType = el.getAttribute('data-editor-html-list-type');
    const rawListId = el.getAttribute('data-editor-html-list-id');
    const rawListStyle = el.getAttribute('data-editor-html-list-style');
    const rawListRestart = parseSafeInt(
      el.getAttribute('data-editor-html-list-restart')
    );
    const rawListStart = parseSafeInt(
      el.getAttribute('data-editor-html-list-start')
    );
    const rawIndent = parseSafeInt(el.getAttribute('data-editor-html-indent'));
    const rawChecked = el.getAttribute('data-editor-html-checked');

    if (hasList && allowsTarget(listTargets, blockType)) {
      const listType =
        rawListType === 'bulleted' ||
        rawListType === 'numbered' ||
        rawListType === 'task'
          ? rawListType
          : extraListContext?.listType;
      if (listType) {
        props.listType = listType;
        props.listId = rawListId
          ? resolveListId(rawListId)
          : (extraListContext?.listId ?? resolveListId(undefined));
        const indentVal =
          rawIndent !== undefined && rawIndent > 0
            ? rawIndent
            : (extraListContext?.indent ?? 1);
        props.indent = indentVal;
        if (rawListStyle && listType !== 'task') {
          props.listStyle = rawListStyle;
        }
        if (rawListRestart !== undefined && rawListRestart > 0) {
          props.listRestart = rawListRestart;
        }
        if (rawListStart !== undefined && rawListStart > 0) {
          props.listStart = rawListStart;
        }
        if (rawChecked === 'true') props.checked = true;
        else if (rawChecked === 'false') props.checked = false;
      }
    }

    if (
      props.indent === undefined &&
      hasIndent &&
      allowsTarget(indentTargets, blockType)
    ) {
      if (rawIndent !== undefined && rawIndent > 0) {
        props.indent = rawIndent;
      } else {
        const ariaLevel = parseSafeInt(el.getAttribute('aria-level'));
        if (ariaLevel !== undefined && ariaLevel > 0) {
          props.indent = ariaLevel;
        }
      }
    }

    return props;
  };

  type InlineItem =
    | { readonly kind: 'block'; readonly node: ElementNode }
    | { readonly kind: 'inline'; readonly node: Descendant };

  const decodeInlineNodes = (
    nodes: NodeListOf<ChildNode> | readonly ChildNode[],
    marks: Readonly<Record<string, unknown>>,
    inCodeBlock: boolean
  ): InlineItem[] => {
    const items: InlineItem[] = [];

    for (const child of Array.from(nodes)) {
      if (child.nodeType === 3) {
        const text = child.nodeValue ?? '';
        if (text.length > 0) {
          items.push({
            kind: 'inline',
            node: { ...marks, text } as TextNode,
          });
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as HTMLElement;
      const tag = el.tagName;
      if (IGNORE_TAGS.has(tag)) continue;

      if (tag === 'BR') {
        items.push({
          kind: 'inline',
          node: { ...marks, text: '\n' } as TextNode,
        });
        continue;
      }

      if (tag === 'IMG') {
        const rawSrc = el.getAttribute('src')?.trim() ?? '';
        const alt = el.getAttribute('alt') ?? '';
        if (rawSrc) {
          const decision =
            plugins.has('upload') && /^blob:https?:\/\/[^\s]+$/i.test(rawSrc)
              ? { ok: true, url: rawSrc }
              : decideUrl('image', rawSrc);
          if (!decision.ok) {
            report?.({
              impact: 'lossy',
              message: 'Removed unsafe HTML attribute "src" from <img>.',
            });
            if (alt) {
              items.push({
                kind: 'inline',
                node: { ...marks, text: alt } as TextNode,
              });
            }
            continue;
          }
          if (hasImage) {
            const width = parsePositivePx(
              el.style?.width || el.getAttribute('width')
            );
            const height = parsePositivePx(
              el.style?.height || el.getAttribute('height')
            );
            const imgNode: ElementNode = {
              ...(alt ? { alt } : {}),
              children: [{ text: '' }],
              ...(height !== undefined ? { height } : {}),
              type: imageType,
              url: decision.url,
              ...(width !== undefined ? { width } : {}),
            };
            items.push({ kind: 'block', node: imgNode });
            continue;
          }
        }
        if (alt) {
          items.push({
            kind: 'inline',
            node: { ...marks, text: alt } as TextNode,
          });
        }
        continue;
      }

      if (tag === 'A') {
        const rawHref = el.getAttribute('href')?.trim() ?? '';
        const childMarks = applyElementMarks(el, marks, inCodeBlock);
        const childItems = decodeInlineNodes(
          el.childNodes,
          childMarks,
          inCodeBlock
        );
        if (hasLink && rawHref) {
          const decision = decideUrl('navigation', rawHref);
          if (decision.ok) {
            const linkInlines: Descendant[] = [];
            for (const ci of childItems) {
              if (ci.kind === 'inline') linkInlines.push(ci.node);
              else items.push(ci);
            }
            const merged = mergeAdjacentTextNodes(linkInlines);
            if (merged.length > 0) {
              items.push({
                kind: 'inline',
                node: {
                  children: merged,
                  type: linkType,
                  url: decision.url,
                } as ElementNode,
              });
            }
            continue;
          }
        }
        items.push(...childItems);
        continue;
      }

      if (BLOCK_TAGS.has(tag)) {
        const blocks = decodeBlockElement(el, marks);
        for (const blk of blocks) {
          if (ElementApi.isElement(blk)) {
            items.push({ kind: 'block', node: blk });
          }
        }
        continue;
      }

      const childMarks = applyElementMarks(el, marks, inCodeBlock);
      items.push(...decodeInlineNodes(el.childNodes, childMarks, inCodeBlock));
    }

    return items;
  };

  const materializeInlineParagraphs = (
    items: readonly InlineItem[],
    blockType: string,
    blockProps: Readonly<Record<string, unknown>>,
    keepEmpty: boolean
  ): ElementNode[] => {
    const blocks: ElementNode[] = [];
    let currentInlines: Descendant[] = [];
    let emittedPrimary = false;

    const flush = (force: boolean) => {
      const merged = mergeAdjacentTextNodes(currentInlines);
      currentInlines = [];
      if (merged.length === 0 && !force) return;
      const children =
        merged.length > 0 ? flankInlineElements(merged) : [{ text: '' }];
      blocks.push({
        ...(emittedPrimary ? {} : blockProps),
        children,
        type: emittedPrimary ? 'paragraph' : blockType,
      });
      emittedPrimary = true;
    };

    for (const item of items) {
      if (item.kind === 'block') {
        flush(false);
        blocks.push(item.node);
      } else {
        currentInlines.push(item.node);
      }
    }
    flush(keepEmpty && blocks.length === 0);
    return blocks;
  };

  const flankInlineElements = (nodes: readonly Descendant[]): Descendant[] => {
    const hasInlineEl = nodes.some((n) => ElementApi.isElement(n));
    if (!hasInlineEl) return [...nodes];
    const out: Descendant[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (ElementApi.isElement(n)) {
        const prev = out.at(-1);
        if (!prev || !TextApi.isText(prev)) out.push({ text: '' });
        out.push(n);
        const next = nodes[i + 1];
        if (!next || !TextApi.isText(next)) out.push({ text: '' });
      } else {
        out.push(n);
      }
    }
    return out;
  };

  const isOnlyWhitespaceItems = (items: readonly InlineItem[]): boolean =>
    items.every(
      (item) =>
        item.kind === 'inline' &&
        TextApi.isText(item.node) &&
        /^[\s\u00A0]*$/.test(item.node.text)
    );

  const decodeListElement = (
    listEl: HTMLElement,
    depth: number,
    inheritedMarks: Readonly<Record<string, unknown>>
  ): ElementNode[] => {
    const out: ElementNode[] = [];
    const listType: 'bulleted' | 'numbered' =
      listEl.tagName === 'OL' ? 'numbered' : 'bulleted';
    const listId = resolveListId(
      listEl.getAttribute('data-editor-html-list-id')
    );

    for (const child of Array.from(listEl.children)) {
      const el = child as HTMLElement;
      if (el.tagName === 'UL' || el.tagName === 'OL') {
        out.push(...decodeListElement(el, depth + 1, inheritedMarks));
        continue;
      }
      if (el.tagName !== 'LI') {
        out.push(
          ...decodeBlockElement(el, inheritedMarks).filter(
            (n): n is ElementNode => ElementApi.isElement(n)
          )
        );
        continue;
      }
      const liMarks = applyElementMarks(el, inheritedMarks, false);
      const liProps = extractBlockProps(el, 'paragraph', {
        indent: depth,
        listId,
        listType,
      });
      const liIndent =
        typeof liProps.indent === 'number' && liProps.indent > 0
          ? liProps.indent
          : depth;

      let inlineBuffer: ChildNode[] = [];
      let emittedFirst = false;
      const flushBuffer = () => {
        if (inlineBuffer.length === 0) return;
        const items = decodeInlineNodes(inlineBuffer, liMarks, false);
        inlineBuffer = [];
        if (items.length === 0 || isOnlyWhitespaceItems(items)) return;
        const blocks = materializeInlineParagraphs(
          items,
          'paragraph',
          emittedFirst ? { indent: liIndent + 1 } : liProps,
          false
        );
        if (blocks.length > 0) {
          out.push(...blocks);
          emittedFirst = true;
        }
      };

      for (const liChild of Array.from(el.childNodes)) {
        if (
          liChild.nodeType === 1 &&
          ((liChild as HTMLElement).tagName === 'UL' ||
            (liChild as HTMLElement).tagName === 'OL')
        ) {
          flushBuffer();
          out.push(
            ...decodeListElement(liChild as HTMLElement, liIndent + 1, liMarks)
          );
          continue;
        }
        if (
          liChild.nodeType === 1 &&
          BLOCK_TAGS.has((liChild as HTMLElement).tagName)
        ) {
          flushBuffer();
          const subBlocks = decodeBlockElement(liChild as HTMLElement, liMarks);
          for (const sb of subBlocks) {
            if (!ElementApi.isElement(sb)) continue;
            if (!emittedFirst) {
              out.push({ ...sb, ...liProps });
              emittedFirst = true;
            } else {
              out.push({ ...sb, indent: liIndent + 1 });
            }
          }
          continue;
        }
        inlineBuffer.push(liChild);
      }
      flushBuffer();
      if (!emittedFirst) {
        out.push({
          ...liProps,
          children: [{ text: '' }],
          type: 'paragraph',
        });
      }
    }
    return out;
  };

  const decodeTableElement = (
    tableEl: HTMLTableElement,
    inheritedMarks: Readonly<Record<string, unknown>>
  ): ElementNode[] => {
    if (!hasTable) {
      return decodeContainerChildren(tableEl, inheritedMarks);
    }

    const colWidths = computeColWidths(tableEl);
    const decls = splitCssDeclarations(tableEl.getAttribute('style') ?? '');
    let rawMarginLeft: string | undefined;
    let marginImportant = false;
    for (const rawDecl of decls) {
      const d = parseCssDeclaration(rawDecl);
      if (!d || d.property.toLowerCase() !== 'margin-left') continue;
      if (marginImportant && !d.important) continue;
      rawMarginLeft = d.value.trim();
      marginImportant = d.important;
    }
    const marginLeft = parsePositivePx(
      rawMarginLeft ?? tableEl.style?.marginLeft
    );

    const trEls = Array.from(
      tableEl.querySelectorAll(
        ':scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr, :scope > tr'
      )
    );
    const rows: ElementNode[] = [];
    for (const tr of trEls) {
      const trEl = tr as HTMLElement;
      const height = parsePositivePx(
        trEl.style?.height || trEl.getAttribute('height')
      );
      const cellEls = Array.from(trEl.children).filter(
        (c): c is HTMLElement => c.tagName === 'TD' || c.tagName === 'TH'
      );
      const cells: ElementNode[] = [];
      for (const cellEl of cellEls) {
        const cellMarks = applyElementMarks(cellEl, inheritedMarks, false);
        const bg = parseBackgroundColorFromStyle(cellEl);
        const borders = parseTableCellBorders(cellEl);
        const colSpan = parseSafeInt(cellEl.getAttribute('colspan'));
        const rowSpan = parseSafeInt(cellEl.getAttribute('rowspan'));
        const verticalAlign = parseHtmlVerticalAlign(
          cellEl.style?.verticalAlign || cellEl.getAttribute('valign')
        );
        const isHeader = cellEl.tagName === 'TH';
        const innerBlocks = decodeContainerChildren(cellEl, cellMarks);
        const cellChildren =
          innerBlocks.length > 0
            ? innerBlocks
            : [{ children: [{ text: '' }], type: 'paragraph' }];

        cells.push({
          ...(bg ? { backgroundColor: bg } : {}),
          ...(borders ? { borders } : {}),
          ...(colSpan !== undefined && colSpan > 1 ? { colSpan } : {}),
          ...(rowSpan !== undefined && rowSpan > 1 ? { rowSpan } : {}),
          ...(isHeader ? { header: true } : {}),
          ...(verticalAlign && verticalAlign !== 'top'
            ? { verticalAlign }
            : {}),
          children: cellChildren,
          type: tableCellType,
        });
      }
      if (cells.length > 0) {
        rows.push({
          ...(height !== undefined ? { height } : {}),
          children: cells,
          type: tableRowType,
        });
      }
    }

    if (rows.length === 0) return [];
    return [
      {
        ...(colWidths ? { columnWidths: colWidths } : {}),
        ...(marginLeft !== undefined ? { marginLeft } : {}),
        children: rows,
        type: 'table',
      },
    ];
  };

  const decodeContainerChildren = (
    container: Element,
    inheritedMarks: Readonly<Record<string, unknown>>
  ): ElementNode[] => {
    const out: ElementNode[] = [];
    let inlineRun: ChildNode[] = [];

    const flushInlineRun = () => {
      if (inlineRun.length === 0) return;
      const items = decodeInlineNodes(inlineRun, inheritedMarks, false);
      inlineRun = [];
      if (items.length === 0) return;
      if (isOnlyWhitespaceItems(items)) return;
      out.push(...materializeInlineParagraphs(items, 'paragraph', {}, false));
    };

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 1) {
        const el = child as HTMLElement;
        if (IGNORE_TAGS.has(el.tagName)) continue;
        if (BLOCK_TAGS.has(el.tagName)) {
          flushInlineRun();
          out.push(...decodeBlockElement(el, inheritedMarks));
          continue;
        }
      }
      inlineRun.push(child);
    }
    flushInlineRun();
    return out;
  };

  const decodeBlockElement = (
    el: HTMLElement,
    inheritedMarks: Readonly<Record<string, unknown>>
  ): ElementNode[] => {
    const tag = el.tagName;
    if (IGNORE_TAGS.has(tag)) return [];

    if (tag === 'TABLE') {
      return decodeTableElement(el as HTMLTableElement, inheritedMarks);
    }
    if (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') {
      return decodeContainerChildren(el, inheritedMarks);
    }
    if (tag === 'UL' || tag === 'OL') {
      return decodeListElement(el, 1, inheritedMarks);
    }
    if (tag === 'HR') {
      if (!hasHr) return [];
      return [{ children: [{ text: '' }], type: hrType }];
    }
    if (tag === 'BLOCKQUOTE') {
      const inner = decodeContainerChildren(el, inheritedMarks);
      if (!hasBlockquote) return inner;
      const props = extractBlockProps(el, 'blockquote');
      return [
        {
          ...props,
          children:
            inner.length > 0
              ? inner
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        },
      ];
    }
    if (tag === 'PRE') {
      const preMarks = applyElementMarks(el, inheritedMarks, true);
      const items = decodeInlineNodes(el.childNodes, preMarks, true);
      if (!hasCodeBlock) {
        return materializeInlineParagraphs(items, 'paragraph', {}, true);
      }
      const props = extractBlockProps(el, codeBlockType);
      const text = items
        .map((it) =>
          it.kind === 'inline' && TextApi.isText(it.node) ? it.node.text : ''
        )
        .join('');
      return [
        {
          ...props,
          children: [{ text }],
          type: codeBlockType,
        },
      ];
    }
    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const blockType =
        headingType === 'heading'
          ? 'heading'
          : headingType === 'h'
            ? tag.toLowerCase()
            : 'paragraph';
      const elMarks = applyElementMarks(el, inheritedMarks, false);
      const blockProps = {
        ...(headingType === 'heading' ? { level } : {}),
        ...extractBlockProps(el, blockType),
      };
      const items = decodeInlineNodes(el.childNodes, elMarks, false);
      return materializeInlineParagraphs(items, blockType, blockProps, true);
    }
    if (tag === 'LI') {
      const elMarks = applyElementMarks(el, inheritedMarks, false);
      const blockProps = extractBlockProps(el, 'paragraph');
      const items = decodeInlineNodes(el.childNodes, elMarks, false);
      return materializeInlineParagraphs(items, 'paragraph', blockProps, true);
    }
    if (tag === 'P') {
      if (hasCodeBlock && isConsolasFont(el.style?.fontFamily)) {
        const items = decodeInlineNodes(el.childNodes, {}, true);
        const text = items
          .map((it) =>
            it.kind === 'inline' && TextApi.isText(it.node) ? it.node.text : ''
          )
          .join('');
        const props = extractBlockProps(el, codeBlockType);
        return [
          {
            ...props,
            children: [{ text }],
            type: codeBlockType,
          },
        ];
      }
      const elMarks = applyElementMarks(el, inheritedMarks, false);
      const blockProps = extractBlockProps(el, 'paragraph');
      const items = decodeInlineNodes(el.childNodes, elMarks, false);
      return materializeInlineParagraphs(items, 'paragraph', blockProps, true);
    }

    // Generic container (DIV, SECTION, ARTICLE, BODY, etc.)
    const hasBlockChild = Array.from(el.children).some((c) =>
      BLOCK_TAGS.has(c.tagName)
    );
    const elMarks = applyElementMarks(el, inheritedMarks, false);
    if (hasBlockChild) {
      return decodeContainerChildren(el, elMarks);
    }
    const items = decodeInlineNodes(el.childNodes, elMarks, false);
    if (items.length === 0 || isOnlyWhitespaceItems(items)) return [];
    const blockProps = extractBlockProps(el, 'paragraph');
    return materializeInlineParagraphs(items, 'paragraph', blockProps, false);
  };

  // Unwrap the root `<div data-editor-word-paste="true">` and `cleanWordHtmlDocument`'s wrapper.
  const blocks = decodeContainerChildren(body, {});
  const cleanedBlocks = blocks.map((block) => {
    if (!ElementApi.isElement(block) || block.children.length <= 1) {
      return block;
    }
    const allText = block.children.every((c) => TextApi.isText(c));
    if (!allText) return block;
    const merged: TextNode[] = [];
    for (const child of block.children) {
      const prev = merged.at(-1);
      if (prev && areEqualTextMarks(prev, child)) {
        merged[merged.length - 1] = { ...prev, text: prev.text + child.text };
      } else {
        merged.push(child);
      }
    }
    return { ...block, children: merged };
  });

  return {
    content: cleanedBlocks,
    openEnd: 0,
    openStart: 0,
  };
};

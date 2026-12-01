import { decideUrl } from '../../internal/utils/urlPolicy';
import {
  getHtmlComments,
  isHtmlComment,
  isHtmlElement,
  isHtmlText,
  postCleanHtml,
  removeHtmlNodesBetweenComments,
  traverseHtmlElements,
  traverseHtmlNode,
} from '../../lib/plugins/html/htmlDom';
import { parseDocxHtml } from './domParser.internal';

type RtfImage = {
  hex: string;
  mimeType: string;
  spid: string;
};

const V_SHAPE_ID = /\bid="([^"]+)"/i;
const WEB_URL_PATTERN = /^https?:\/\/[^\s/]/i;
const V_SHAPE_OPEN_TAG = /<v:shape\b[^>]*>/gi;
const V_SHAPE_SPID = /\bo:spid="([^"]+)"/i;
const INLINE_TAG_NAMES = new Set([
  'A',
  'ABBR',
  'B',
  'BR',
  'CODE',
  'DEL',
  'EM',
  'FONT',
  'I',
  'IMG',
  'INS',
  'MARK',
  'O:P',
  'OBJECT',
  'Q',
  'S',
  'SMALL',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'U',
]);

const isHtmlBlockElement = (node: Node): boolean => {
  if (!isHtmlElement(node)) return false;
  const element = node as HTMLElement;
  const display = element.style.display.split(' ')[0];

  if (display.startsWith('inline')) return false;
  if (display === 'inherit' && element.parentElement) {
    return isHtmlBlockElement(element.parentElement);
  }
  if (
    display &&
    ![
      'contents',
      'initial',
      'none',
      'revert',
      'revert-layer',
      'unset',
    ].includes(display)
  ) {
    return true;
  }

  return !INLINE_TAG_NAMES.has(element.tagName);
};

const replaceTagName = (element: Element, tagName: string): Element => {
  const replacement = element.ownerDocument.createElement(tagName);

  replacement.innerHTML = element.innerHTML;
  for (const { name, value } of element.attributes) {
    replacement.setAttribute(name, value);
  }
  element.replaceWith(replacement);

  return replacement;
};

const getRtfImageHex = (imageData: string): string | null => {
  const [, bliptagData = ''] = imageData.split('bliptag');
  const bracketSplit = bliptagData.split('}');

  if (bracketSplit.length < 2) return null;

  const [beforeBracket, afterBracket] = bracketSplit;

  if (bracketSplit.length > 2 && beforeBracket.includes('blipuid')) {
    return afterBracket.replaceAll(/\s+/g, '');
  }

  const whitespaceMatch = /\s/.exec(beforeBracket);

  if (!whitespaceMatch) return null;

  return beforeBracket.slice(whitespaceMatch.index + 1).replaceAll(/\s+/g, '');
};

const getRtfImagesByType = (
  rtf: string,
  spidPrefix: string,
  type: string
): RtfImage[] => {
  const escapedType = type.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const [, ...images] = rtf.split(new RegExp(`${escapedType}(?![a-zA-Z])`));

  return images.reduce<RtfImage[]>((rtfImages, image) => {
    const [, imageData = ''] = image.split('shplid');
    const indexes = ['\\', '{', '\r', '\n', ' ']
      .map((character) => imageData.indexOf(character))
      .filter((index) => index !== -1);
    const idLength = Math.min(imageData.length, ...indexes);
    const id = imageData.slice(0, Math.max(0, idLength));
    const spid = id ? `${spidPrefix}${id}` : null;
    const [bliptagMeta] = imageData.split('bliptag');
    const mimeType = bliptagMeta.includes('pngblip')
      ? 'image/png'
      : bliptagMeta.includes('jpegblip')
        ? 'image/jpeg'
        : null;
    const hex = getRtfImageHex(imageData);

    if (spid && mimeType && hex) rtfImages.push({ hex, mimeType, spid });

    return rtfImages;
  }, []);
};

const getRtfImagesMap = (rtf: string): Map<string, RtfImage> => {
  const images = new Map<string, RtfImage>();

  for (const image of getRtfImagesByType(rtf, 'i', String.raw`\shppict`)) {
    images.set(image.spid, image);
  }
  for (const image of getRtfImagesByType(rtf, 's', String.raw`\shp`)) {
    images.set(image.spid, image);
  }

  return images;
};

const getVShapes = (document: Document): Map<string, string> => {
  const shapes = new Map<string, string>();

  for (const comment of getHtmlComments(document)) {
    for (const shapeTag of comment.match(V_SHAPE_OPEN_TAG) ?? []) {
      const id = V_SHAPE_ID.exec(shapeTag)?.[1];
      const spid = V_SHAPE_SPID.exec(shapeTag)?.[1];

      if (id && spid) shapes.set(id, spid);
    }
  }

  return shapes;
};

const getVShapeSpid = (
  getCachedVShapes: () => Map<string, string>,
  element: Element
): string | null => {
  const normalize = (spid: string) => spid.split('_')[2] ?? null;

  if (element.tagName === 'IMG') {
    const vShapeId = element.getAttribute('v:shapes');

    if (!vShapeId) return null;

    const vShapeSpid = getCachedVShapes().get(vShapeId);

    if (vShapeSpid) return normalize(vShapeSpid);
    if (
      element.parentElement?.parentElement?.innerHTML.includes('msEquation')
    ) {
      return null;
    }

    return normalize(vShapeId);
  }
  if (!element.parentElement) return null;

  const spid = element.parentElement.getAttribute('o:spid');

  return spid ? normalize(spid) : null;
};

const hexNibble = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;

  return -1;
};

const decodeHexPairsToBytes = (compactHex: string): Uint8Array => {
  const bytes = new Uint8Array(Math.floor(compactHex.length / 2));
  let out = 0;

  for (let i = 0; i + 1 < compactHex.length;) {
    const hi = hexNibble(compactHex.charCodeAt(i));

    if (hi === -1) {
      i += 1;
      continue;
    }
    const lo = hexNibble(compactHex.charCodeAt(i + 1));

    if (lo === -1) {
      i += 2;
      continue;
    }
    bytes[out] = (hi << 4) | lo;
    out += 1;
    i += 2;
  }

  return out === bytes.length ? bytes : bytes.subarray(0, out);
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  const chunkSize = 0x80_00;
  let binary = '';

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);

    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
};

const MAX_RTF_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_RTF_IMAGE_BYTES = 20 * 1024 * 1024;

const cleanWordHtmlImageElements = (
  document: Document,
  rtf: string,
  rootNode: Node,
  onOversizedImage?: () => void
): void => {
  const rtfImagesMap = rtf ? getRtfImagesMap(rtf) : new Map<string, RtfImage>();
  let cachedVShapes: Map<string, string> | undefined;
  const getCachedVShapes = () => {
    cachedVShapes ??= getVShapes(document);

    return cachedVShapes;
  };
  let totalRtfBytes = 0;

  traverseHtmlElements(rootNode, (element) => {
    if (!['IMG', 'V:IMAGEDATA'].includes(element.tagName)) return true;

    const replaceShapeWithImage = (src: string) => {
      const shape = element.parentElement;

      if (!shape) return;
      const imageElement = document.createElement('img');
      const alt = shape.getAttribute('alt') || element.getAttribute('o:title');

      imageElement.setAttribute('src', src);
      if (alt) imageElement.setAttribute('alt', alt);
      shape.replaceWith(imageElement);
    };

    const removeOversizedTarget = () => {
      const target =
        element.tagName === 'IMG' ? element : element.parentElement;

      if (!target) return;
      const alt =
        (element.tagName === 'IMG'
          ? element.getAttribute('alt')
          : target.getAttribute('alt') || element.getAttribute('o:title')) ??
        '';

      if (alt.trim()) {
        target.replaceWith(document.createTextNode(alt));
      } else {
        target.remove();
      }
    };

    if (element.tagName === 'IMG') {
      const src = element.getAttribute('src');

      if (!rtf || !src?.startsWith('file://')) return true;
    }

    const vShapeSpid = getVShapeSpid(getCachedVShapes, element);
    const rtfImage = vShapeSpid ? rtfImagesMap.get(vShapeSpid) : undefined;

    if (!rtfImage) {
      const alt = element.getAttribute('alt');

      if (element.tagName !== 'IMG') {
        replaceShapeWithImage(element.getAttribute('src') ?? '');
      } else if (
        alt &&
        WEB_URL_PATTERN.test(alt) &&
        decideUrl('image', alt).ok
      ) {
        element.setAttribute('src', alt);
      }

      return true;
    }

    // Check decoded byte size from raw hex length before allocating byte buffers.
    const compactHex = rtfImage.hex.replaceAll(/\s+/g, '');
    const decodedBytes = Math.floor(compactHex.length / 2);

    if (
      decodedBytes > MAX_RTF_IMAGE_BYTES ||
      totalRtfBytes + decodedBytes > MAX_TOTAL_RTF_IMAGE_BYTES
    ) {
      onOversizedImage?.();
      removeOversizedTarget();

      return true;
    }

    const bytes = decodeHexPairsToBytes(compactHex);

    totalRtfBytes += bytes.byteLength;

    const dataUri = `data:${rtfImage.mimeType};base64,${bytesToBase64(bytes)}`;

    if (element.tagName === 'IMG') {
      element.setAttribute('src', dataUri);
    } else {
      replaceShapeWithImage(dataUri);
    }

    return true;
  });
};

export const isWordHtml = (body: HTMLElement): boolean => {
  let result = false;

  traverseHtmlElements(body, (element) => {
    const style = element.getAttribute('style') ?? '';

    result ||=
      style.includes('mso-') ||
      Array.from(element.classList).some((className) =>
        className.startsWith('Mso')
      );

    return !result;
  });

  return result;
};

const cleanWordHtmlFootnotes = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    if (
      element.tagName === 'SPAN' &&
      element.classList.contains('MsoFootnoteReference')
    ) {
      const replacement = element.ownerDocument.createElement('sup');

      replacement.textContent = (element.textContent ?? '')
        .trim()
        .replaceAll(/[[\]]/g, '');
      element.replaceWith(replacement);
    }

    return true;
  });
};

const cleanWordHtmlEmptyParagraphs = (rootNode: Node): void => {
  const isEmpty = (element: Element): boolean =>
    element.children.length === 1 &&
    element.firstElementChild !== null &&
    ((element.firstElementChild.nodeName === 'O:P' &&
      element.firstElementChild.textContent === '\u00A0') ||
      isEmpty(element.firstElementChild));

  traverseHtmlElements(rootNode, (element) => {
    if (element.tagName === 'P' && isEmpty(element)) element.innerHTML = '';

    return true;
  });
};

const cleanWordHtmlQuotes = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    if (
      element.parentNode &&
      element.tagName === 'P' &&
      element.classList.contains('MsoQuote')
    ) {
      replaceTagName(element, 'blockquote');
    }

    return true;
  });
};

const cleanWordHtmlSpans = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    if (element.nodeName !== 'SPAN') return true;

    const style = element.getAttribute('style') ?? '';

    if (['mso-spacerun: yes', 'mso-spacerun:yes'].includes(style)) {
      element.replaceWith(
        element.ownerDocument.createTextNode(
          ' '.repeat((element.textContent ?? '').length)
        )
      );

      return true;
    }
    if (style.startsWith('mso-tab-count:')) {
      const [, count = '0'] = style.split(':');

      element.replaceWith(
        element.ownerDocument.createTextNode(
          '\t'.repeat(Number.parseInt(count, 10))
        )
      );
    }

    return true;
  });
};

const cleanWordHtmlBrComments = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    if (
      element.tagName === 'BR' &&
      element.nextSibling &&
      isHtmlComment(element.nextSibling) &&
      element.nextSibling.data === '[if !supportLineBreakNewLine]'
    ) {
      removeHtmlNodesBetweenComments(
        element.nextSibling,
        '[if !supportLineBreakNewLine]',
        '[endif]'
      );
    }

    return element.tagName !== 'BR';
  });
};

// cleanWordHtml wraps its output in pre-wrap, which keeps every space, so the
// whitespace Word writes between tags goes first: a line-wrapped run beside
// any element, and any run beside a block.
const isMarkupWhitespace = (node: Text): boolean => {
  const {
    data,
    nextElementSibling: next,
    previousElementSibling: previous,
  } = node;

  if (data.trim().length > 0) return false;
  if (data.startsWith('\n')) {
    return Boolean(
      previous ||
      next ||
      (node.parentElement?.tagName === 'BODY' && !node.previousSibling)
    );
  }

  return (
    !data.includes('\u00A0') &&
    [previous, next].some((sibling) => sibling && isHtmlBlockElement(sibling))
  );
};

const cleanWordHtmlListElements = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    const style = element.getAttribute('style');

    if (style) {
      element.setAttribute(
        'style',
        style.replaceAll(/mso-list:\s*ignore/gi, 'mso-list:Ignore')
      );
    }

    return true;
  });
};

const TABLE_STYLE_TAG_NAMES = new Set(['COL', 'TABLE', 'TD', 'TH', 'TR']);
const CSS_LENGTH_TO_PX: Record<string, number> = {
  cm: 96 / 2.54,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
};
const CSS_LENGTH_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(cm|in|mm|pt|px)$/i;
const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const;
type BorderSide = (typeof BORDER_SIDES)[number];
const CSS_BORDER_STYLES = new Set([
  'dashed',
  'dotted',
  'double',
  'groove',
  'hidden',
  'inset',
  'none',
  'outset',
  'ridge',
  'solid',
]);
const CSS_BORDER_WIDTH_KEYWORDS = new Set(['medium', 'thick', 'thin']);
const CSS_BORDER_SIDE_PATTERN =
  /^border-(top|right|bottom|left)(?:-(color|style|width))?$/;

const roundCssPx = (value: number): number => Math.round(value * 100) / 100;

const convertCssLengthToPx = (raw: string): number | undefined => {
  const trimmed = raw.trim();

  if (trimmed === '0') return 0;

  const match = CSS_LENGTH_PATTERN.exec(trimmed);

  if (!match) return undefined;

  const amount = Number.parseFloat(match[1]);
  const scale = CSS_LENGTH_TO_PX[match[2].toLowerCase()];

  if (!Number.isFinite(amount) || scale === undefined) return undefined;

  return roundCssPx(amount * scale);
};

const splitCssDeclarations = (styleText: string): string[] => {
  const declarations: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let parenDepth = 0;

  for (let index = 0; index < styleText.length; index++) {
    const ch = styleText[index];

    if (quote) {
      if (ch === '\\') {
        index += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === ';' && parenDepth === 0) {
      const part = styleText.slice(start, index).trim();

      if (part) declarations.push(part);
      start = index + 1;
    }
  }

  const tail = styleText.slice(start).trim();

  if (tail) declarations.push(tail);

  return declarations;
};

const splitCssValueTokens = (value: string): string[] => {
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  let parenDepth = 0;

  for (let index = 0; index < value.length; index++) {
    const ch = value[index];

    if (quote) {
      current += ch;
      if (ch === '\\' && index + 1 < value.length) {
        index += 1;
        current += value[index];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      current += ch;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
    } else if (/\s/.test(ch) && parenDepth === 0) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (current) tokens.push(current);

  return tokens;
};

const expandBoxTokens = (
  tokens: readonly string[]
): readonly [string, string, string, string] | null => {
  if (tokens.length === 1) {
    return [tokens[0], tokens[0], tokens[0], tokens[0]];
  }
  if (tokens.length === 2) {
    return [tokens[0], tokens[1], tokens[0], tokens[1]];
  }
  if (tokens.length === 3) {
    return [tokens[0], tokens[1], tokens[2], tokens[1]];
  }
  if (tokens.length === 4) {
    return [tokens[0], tokens[1], tokens[2], tokens[3]];
  }

  return null;
};

const parseBorderShorthandValue = (
  rawValue: string
): { color?: string; style?: string; width?: string } => {
  const tokens = splitCssValueTokens(rawValue);
  let color: string | undefined;
  let style: string | undefined;
  let width: string | undefined;

  for (const token of tokens) {
    const lower = token.toLowerCase();

    if (CSS_BORDER_STYLES.has(lower)) {
      style = lower;
    } else if (
      CSS_BORDER_WIDTH_KEYWORDS.has(lower) ||
      convertCssLengthToPx(token) !== undefined
    ) {
      width = token;
    } else {
      color = token;
    }
  }

  return { color, style, width };
};

const normalizeWordBorderColor = (
  rawColor: string | undefined
): string | undefined => {
  if (!rawColor) return undefined;
  const trimmed = rawColor.trim();
  const lower = trimmed.toLowerCase();

  if (!trimmed || lower === '-moz-use-text-color' || lower === 'auto') {
    return undefined;
  }
  if (lower === 'windowtext') return '#000000';

  return trimmed;
};

const normalizeWordBorderWidthPx = (
  rawWidth: string | undefined,
  rawColor: string | undefined
): number | undefined => {
  if (rawWidth === undefined) return 1;
  const lower = rawWidth.trim().toLowerCase();

  if (lower === 'thin') return 1;
  if (lower === 'thick') return 3;
  if (lower === 'medium') {
    if (rawColor?.trim().toLowerCase() === '-moz-use-text-color') {
      return undefined;
    }

    return 2;
  }

  const px = convertCssLengthToPx(rawWidth);

  return px !== undefined && px > 0 ? px : undefined;
};

const normalizeWordTableStyles = (body: HTMLElement): void => {
  traverseHtmlElements(body, (element) => {
    if (!TABLE_STYLE_TAG_NAMES.has(element.tagName)) return true;

    const rawStyle = element.getAttribute('style');

    if (!rawStyle) return true;

    const isCell = element.tagName === 'TD' || element.tagName === 'TH';
    const isTable = element.tagName === 'TABLE';
    const kept: string[] = [];
    const tracked: Record<
      'height' | 'margin-left' | 'width',
      { important: boolean; value?: string }
    > = {
      height: { important: false },
      'margin-left': { important: false },
      width: { important: false },
    };
    const borders: Record<
      BorderSide,
      {
        color?: string;
        colorImportant: boolean;
        style?: string;
        styleImportant: boolean;
        touched: boolean;
        width?: string;
        widthImportant: boolean;
      }
    > = {
      bottom: {
        colorImportant: false,
        styleImportant: false,
        touched: false,
        widthImportant: false,
      },
      left: {
        colorImportant: false,
        styleImportant: false,
        touched: false,
        widthImportant: false,
      },
      right: {
        colorImportant: false,
        styleImportant: false,
        touched: false,
        widthImportant: false,
      },
      top: {
        colorImportant: false,
        styleImportant: false,
        touched: false,
        widthImportant: false,
      },
    };

    const setTrackedLength = (
      prop: 'height' | 'margin-left' | 'width',
      value: string,
      important: boolean
    ) => {
      if (tracked[prop].important && !important) return;
      const px = convertCssLengthToPx(value);

      tracked[prop] = {
        important,
        value: px !== undefined ? (px > 0 ? `${px}px` : undefined) : value,
      };
    };

    const applyBorderField = (
      side: BorderSide,
      field: 'color' | 'style' | 'width',
      value: string | undefined,
      important: boolean
    ) => {
      const importantKey = `${field}Important` as const;

      if (borders[side][importantKey] && !important) return;
      borders[side].touched = true;
      borders[side][importantKey] = important;
      borders[side][field] = value;
    };

    for (const declaration of splitCssDeclarations(rawStyle)) {
      const colonIndex = declaration.indexOf(':');

      if (colonIndex === -1) continue;

      const prop = declaration.slice(0, colonIndex).trim().toLowerCase();
      const rawValue = declaration.slice(colonIndex + 1);
      const important = /\s*!\s*important\s*$/i.test(rawValue);
      const value = rawValue.replace(/\s*!\s*important\s*$/i, '').trim();

      if (!prop || !value) continue;

      if (prop === 'width' || prop === 'height') {
        setTrackedLength(prop, value, important);
        continue;
      }

      if (prop === 'margin-left' && isTable) {
        setTrackedLength('margin-left', value, important);
        continue;
      }

      if (isCell && (prop === 'background' || prop === 'background-color')) {
        const lower = value.toLowerCase();

        if (lower === 'auto' || lower === 'none' || lower === 'transparent') {
          continue;
        }
        if (lower === 'windowtext') {
          kept.push(`${prop}: #000000`);
          continue;
        }
        kept.push(`${prop}: ${value}`);
        continue;
      }

      if (isCell) {
        if (prop === 'border') {
          const parsed = parseBorderShorthandValue(value);

          for (const side of BORDER_SIDES) {
            applyBorderField(side, 'style', parsed.style, important);
            applyBorderField(side, 'width', parsed.width, important);
            applyBorderField(side, 'color', parsed.color, important);
          }
          continue;
        }

        if (
          prop === 'border-style' ||
          prop === 'border-width' ||
          prop === 'border-color'
        ) {
          const expanded = expandBoxTokens(splitCssValueTokens(value));

          if (expanded) {
            const field =
              prop === 'border-style'
                ? 'style'
                : prop === 'border-width'
                  ? 'width'
                  : 'color';

            BORDER_SIDES.forEach((side, index) => {
              applyBorderField(
                side,
                field,
                field === 'style'
                  ? expanded[index].toLowerCase()
                  : expanded[index],
                important
              );
            });
            continue;
          }
        }

        const sideMatch = CSS_BORDER_SIDE_PATTERN.exec(prop);

        if (sideMatch) {
          const side = sideMatch[1] as BorderSide;
          const field = sideMatch[2] as 'color' | 'style' | 'width' | undefined;

          if (!field) {
            const parsed = parseBorderShorthandValue(value);

            applyBorderField(side, 'style', parsed.style, important);
            applyBorderField(side, 'width', parsed.width, important);
            applyBorderField(side, 'color', parsed.color, important);
          } else {
            applyBorderField(
              side,
              field,
              field === 'style' ? value.toLowerCase() : value,
              important
            );
          }
          continue;
        }
      }

      kept.push(`${prop}: ${value}`);
    }

    for (const prop of ['width', 'height', 'margin-left'] as const) {
      if (tracked[prop].value !== undefined) {
        kept.push(`${prop}: ${tracked[prop].value}`);
      }
    }

    if (isCell) {
      for (const side of BORDER_SIDES) {
        const edge = borders[side];

        if (!edge.touched) continue;

        const style = edge.style?.toLowerCase();

        if (!style || style === 'none' || style === 'hidden') continue;

        const widthPx = normalizeWordBorderWidthPx(edge.width, edge.color);

        if (widthPx === undefined || widthPx <= 0) continue;

        const color = normalizeWordBorderColor(edge.color);

        kept.push(`border-${side}-width: ${widthPx}px`);
        kept.push(`border-${side}-style: ${style}`);
        if (color) kept.push(`border-${side}-color: ${color}`);
      }
    }

    if (kept.length > 0) {
      element.setAttribute('style', kept.join('; '));
    } else {
      element.removeAttribute('style');
    }

    return true;
  });
};

export const normalizeWordClipboardHtml = (html: string): string => {
  const endIndex = html.lastIndexOf('</html>');
  const withoutTrailing =
    endIndex === -1 ? html : html.slice(0, endIndex + '</html>'.length);
  const startIndex = withoutTrailing.indexOf('<html');

  return (
    startIndex === -1 ? withoutTrailing : withoutTrailing.slice(startIndex)
  ).replaceAll(/\r\n|\r/g, '\n');
};

export const cleanWordHtmlDocument = (
  document: Document,
  rtf: string,
  options?: Readonly<{
    forceOffice?: boolean;
    onOversizedImage?: () => void;
    originalHtml?: string;
  }>
): string => {
  const { body } = document;

  if (!options?.forceOffice && !rtf && !isWordHtml(body)) {
    return options?.originalHtml ?? body.innerHTML;
  }

  cleanWordHtmlFootnotes(body);
  cleanWordHtmlImageElements(document, rtf, body, options?.onOversizedImage);

  {
    const allowedEmptyElements = new Set([
      'BR',
      'COL',
      'COLGROUP',
      'IMG',
      'TD',
      'TH',
    ]);
    const removeIfEmpty = (element: Element): void => {
      if (
        allowedEmptyElements.has(element.nodeName) ||
        element.innerHTML.trim()
      ) {
        return;
      }

      const { parentElement } = element;

      element.remove();
      if (parentElement) removeIfEmpty(parentElement);
    };

    traverseHtmlElements(body, (element) => {
      removeIfEmpty(element);

      return true;
    });
  }

  cleanWordHtmlEmptyParagraphs(body);
  cleanWordHtmlQuotes(body);
  cleanWordHtmlSpans(body);

  traverseHtmlNode(body, (node) => {
    if (!isHtmlText(node)) return true;
    if (isMarkupWhitespace(node)) {
      node.remove();

      return true;
    }

    node.data = node.data.replaceAll(/\n\s*/g, '\n');

    if (
      node.data.includes('\r') ||
      node.data.includes('\n') ||
      node.data.includes('\u00A0')
    ) {
      const hasSpace = node.data.includes(' ');
      const hasNonWhitespace = node.data.trim().length > 0;
      const hasLineFeed = node.data.includes('\n');

      if (!(hasSpace || hasNonWhitespace) && !hasLineFeed) {
        if (node.data === '\u00A0') {
          node.data = ' ';

          return true;
        }

        node.remove();

        return true;
      }
      if (node.previousSibling?.nodeName === 'BR' && node.parentElement) {
        node.previousSibling.remove();

        let offset = 0;

        while (node.data[offset] === '\n' || node.data[offset] === '\r') {
          offset += 1;
        }

        node.data = node.data
          .slice(Math.max(0, offset))
          .replaceAll('\n', ' ')
          .replaceAll('\r', ' ');
        node.data = `\n${node.data}`;
      } else {
        node.data = node.data.replaceAll('\n', ' ').replaceAll('\r', ' ');
      }
    }

    return true;
  });

  cleanWordHtmlBrComments(body);

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'BR') return true;

    element.parentElement?.replaceChild(document.createTextNode('\n'), element);

    return false;
  });

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'A') return true;

    const href = element.getAttribute('href');

    if (!href || href.startsWith('#')) {
      element.outerHTML = element.innerHTML;
    }
    if (href && element.querySelector('img')) {
      for (const span of element.querySelectorAll('span')) {
        if (!span.textContent) span.outerHTML = span.innerHTML;
      }
    }

    return true;
  });

  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'FONT') return true;

    if (element.textContent) {
      replaceTagName(element, 'span');
    } else {
      element.remove();
    }

    return true;
  });

  cleanWordHtmlListElements(body);
  normalizeWordTableStyles(body);

  const hasBlockDescendant = (root: HTMLElement): boolean => {
    let found = false;

    traverseHtmlElements(root, (child) => {
      if (child !== root && isHtmlBlockElement(child)) {
        found = true;

        return false;
      }

      return true;
    });

    return found;
  };

  traverseHtmlElements(body, (element) => {
    const htmlElement = element as HTMLElement;

    if (
      !element.hasAttribute('style') ||
      !isHtmlBlockElement(htmlElement) ||
      htmlElement.nodeName === 'TABLE' ||
      hasBlockDescendant(htmlElement)
    ) {
      return true;
    }

    const {
      style: { color, fontFamily, fontSize, fontStyle, textDecoration },
    } = htmlElement;

    if (!color && !fontFamily && !fontSize && !fontStyle && !textDecoration) {
      return true;
    }

    const span = document.createElement('span');

    if (!['inherit', 'initial'].includes(color)) span.style.color = color;

    span.style.fontFamily = fontFamily;
    span.style.fontSize = fontSize;

    if (!['inherit', 'initial', 'normal'].includes(fontStyle)) {
      span.style.fontStyle = fontStyle;
    }

    span.style.textDecoration = textDecoration;
    span.innerHTML = htmlElement.innerHTML;
    element.innerHTML = span.outerHTML;

    return true;
  });

  // Preserve whitespace during HTML decoding. Excel's nowrap and normal cell
  // styles would collapse the line feeds that replaced its line breaks.
  traverseHtmlElements(body, (element) => {
    const { style } = element as HTMLElement;

    if (style.whiteSpace) style.removeProperty('white-space');

    return true;
  });

  const preformattedWrapper = document.createElement('div');
  preformattedWrapper.style.whiteSpace = 'pre-wrap';
  preformattedWrapper.innerHTML = body.innerHTML;

  return postCleanHtml(preformattedWrapper.outerHTML);
};

export const cleanWordHtml = (
  html: string,
  rtf: string,
  parseHtml: (source: string) => Document = parseDocxHtml
): string => {
  const normalizedHtml = normalizeWordClipboardHtml(html);
  const document = parseHtml(normalizedHtml);

  return cleanWordHtmlDocument(document, rtf, { originalHtml: html });
};

import {
  getHtmlComments,
  isHtmlBlockElement,
  isHtmlComment,
  isHtmlText,
  postCleanHtml,
  removeHtmlNodesBetweenComments,
  traverseHtmlElements,
  traverseHtmlNode,
} from '../../html/engine/dom';
import {
  decideUrl as decideInterchangeUrl,
  hasAsciiControl,
  isScriptCapableUrl,
} from '../internal/docxCodec';
import { bytesToBase64 } from '../internal/units';

const UNSAFE_CSS_RE =
  /(?:expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import|\burl\s*\()/i;
const isSafeStyleValue = (v: string): boolean => !UNSAFE_CSS_RE.test(v);

const splitCssTopLevel = (input: string, sep: string): string[] => {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < input.length) {
        i += 1;
        cur += input[i];
      } else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      depth += 1;
      cur += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (depth === 0 && ch === sep) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
};

const splitCssDeclarations = (
  raw: string,
  options?: Readonly<{ stripComments?: boolean }>
): string[] =>
  splitCssTopLevel(
    options?.stripComments ? raw.replace(/\/\*[\s\S]*?\*\//g, '') : raw,
    ';'
  )
    .map((s) => s.trim())
    .filter(Boolean);

const parseCssDeclaration = (
  decl: string
): Readonly<{ important: boolean; property: string; value: string }> | null => {
  const colon = decl.indexOf(':');
  if (colon <= 0) return null;
  const property = decl.slice(0, colon).trim().toLowerCase();
  let value = decl.slice(colon + 1).trim();
  let important = false;
  if (/!important$/i.test(value)) {
    important = true;
    value = value.replace(/!important$/i, '').trim();
  }
  return property && value ? { important, property, value } : null;
};

type RtfImage = { hex: string; mimeType: string; spid: string };
type BorderField = 'color' | 'style' | 'width';
type BorderSide = (typeof BORDER_SIDES)[number];
type TrackedCssValue = { important: boolean; value?: string };

const MAX_MSO_TAB_COUNT = 32;
const MAX_RTF_INPUT_CHARS = 48 * 1024 * 1024;
const MAX_RTF_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_RTF_IMAGE_BYTES = 20 * 1024 * 1024;

const ALLOWED_EMPTY_ELEMENTS = new Set([
  'BR',
  'COL',
  'COLGROUP',
  'IMG',
  'TD',
  'TH',
]);
const TABLE_STYLE_TAG_NAMES = new Set(['COL', 'TABLE', 'TD', 'TH', 'TR']);
const CSS_LENGTH_TO_PX: Readonly<Record<string, number>> = {
  cm: 96 / 2.54,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
};
const CSS_LENGTH_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(cm|in|mm|pt|px)$/i;
const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const;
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
const BORDER_WIDTH_KEYWORDS: Readonly<Record<string, number>> = {
  medium: 2,
  thick: 3,
  thin: 1,
};
const CSS_BORDER_PROP_PATTERN =
  /^border(?:-(top|right|bottom|left))?(?:-(color|style|width))?$/;
const MSO_LIST_IGNORE_PATTERN = /mso-list:\s*ignore/gi;
const V_SHAPE_ID = /\bid="([^"]+)"/i;
const WEB_URL_PATTERN = /^https?:\/\/[^\s/]/i;
const V_SHAPE_OPEN_TAG = /<v:shape\b[^>]*>/gi;
const V_SHAPE_SPID = /\bo:spid="([^"]+)"/i;

const replaceTagName = (element: Element, tagName: string): Element => {
  const replacement = element.ownerDocument.createElement(tagName);
  replacement.replaceChildren(...element.childNodes);
  for (const { name, value } of element.attributes) {
    replacement.setAttribute(name, value);
  }
  element.replaceWith(replacement);
  return replacement;
};

export const isWordHtml = (body: HTMLElement): boolean => {
  let result = false;
  traverseHtmlElements(body, (element) => {
    result ||=
      (element.getAttribute('style') ?? '').includes('mso-') ||
      Array.from(element.classList).some((name) => name.startsWith('Mso'));
    return !result;
  });
  return result;
};

const parseRtfImages = (rtf: string): Map<string, RtfImage> => {
  const images = new Map<string, RtfImage>();
  if (!rtf || rtf.length > MAX_RTF_INPUT_CHARS) return images;

  for (const [prefix, marker] of [
    ['i', String.raw`\shppict`],
    ['s', String.raw`\shp`],
  ] as const) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    const [, ...chunks] = rtf.split(new RegExp(`${escaped}(?![a-zA-Z])`));
    for (const chunk of chunks) {
      const [, data = ''] = chunk.split('shplid');
      let end = data.length;
      for (const ch of ['\\', '{', '\r', '\n', ' ']) {
        const idx = data.indexOf(ch);
        if (idx !== -1 && idx < end) end = idx;
      }
      const id = data.slice(0, end);
      if (!id) continue;
      const [meta, bliptag = ''] = data.split('bliptag');
      const mimeType = meta.includes('pngblip')
        ? 'image/png'
        : meta.includes('jpegblip')
          ? 'image/jpeg'
          : null;
      if (!mimeType) continue;
      const parts = bliptag.split('}');
      if (parts.length < 2) continue;
      const hex =
        parts.length > 2 && parts[0].includes('blipuid')
          ? parts[1].replaceAll(/\s+/g, '')
          : (() => {
              const ws = /\s/.exec(parts[0]);
              return ws
                ? parts[0].slice(ws.index + 1).replaceAll(/\s+/g, '')
                : null;
            })();
      if (hex) {
        images.set(`${prefix}${id}`, { hex, mimeType, spid: `${prefix}${id}` });
      }
    }
  }
  return images;
};

const decodeHexBytes = (compactHex: string): Uint8Array => {
  const nibble = (c: number) =>
    c >= 48 && c <= 57
      ? c - 48
      : c >= 65 && c <= 70
        ? c - 55
        : c >= 97 && c <= 102
          ? c - 87
          : -1;
  const bytes = new Uint8Array(Math.floor(compactHex.length / 2));
  let out = 0;
  for (let i = 0; i + 1 < compactHex.length;) {
    const hi = nibble(compactHex.charCodeAt(i));
    if (hi === -1) {
      i += 1;
      continue;
    }
    const lo = nibble(compactHex.charCodeAt(i + 1));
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

const cleanWordHtmlImageElements = (
  document: Document,
  rtf: string,
  rootNode: Node,
  onOversizedImage?: () => void
): void => {
  const rtfImagesMap = parseRtfImages(rtf);
  let vShapes: Map<string, string> | undefined;
  const getVShapes = () => {
    if (!vShapes) {
      vShapes = new Map();
      for (const comment of getHtmlComments(document)) {
        for (const tag of comment.match(V_SHAPE_OPEN_TAG) ?? []) {
          const id = V_SHAPE_ID.exec(tag)?.[1];
          const spid = V_SHAPE_SPID.exec(tag)?.[1];
          if (id && spid) vShapes.set(id, spid);
        }
      }
    }
    return vShapes;
  };
  let totalRtfBytes = 0;

  traverseHtmlElements(rootNode, (element) => {
    const isImg = element.tagName === 'IMG';
    if (!isImg && element.tagName !== 'V:IMAGEDATA') return true;
    if (
      isImg &&
      (!rtf || !element.getAttribute('src')?.startsWith('file://'))
    ) {
      return true;
    }

    const replaceShapeWithImage = (src: string) => {
      const shape = element.parentElement;
      if (!shape) return;
      const img = document.createElement('img');
      const alt = shape.getAttribute('alt') || element.getAttribute('o:title');
      img.setAttribute('src', src);
      if (alt) img.setAttribute('alt', alt);
      shape.replaceWith(img);
    };

    let spid: string | null = null;
    if (isImg) {
      const shapeId = element.getAttribute('v:shapes');
      if (shapeId) {
        const mapped = getVShapes().get(shapeId);
        if (mapped) spid = mapped.split('_')[2] ?? null;
        else if (
          !element.parentElement?.parentElement?.innerHTML.includes(
            'msEquation'
          )
        ) {
          spid = shapeId.split('_')[2] ?? null;
        }
      }
    } else {
      spid =
        element.parentElement?.getAttribute('o:spid')?.split('_')[2] ?? null;
    }

    const rtfImage = spid ? rtfImagesMap.get(spid) : undefined;
    if (!rtfImage) {
      const alt = element.getAttribute('alt');
      if (!isImg) {
        const fallbackSrc = element.getAttribute('src') ?? '';
        replaceShapeWithImage(
          isScriptCapableUrl(fallbackSrc) ? '' : fallbackSrc
        );
      } else if (
        alt &&
        WEB_URL_PATTERN.test(alt) &&
        decideInterchangeUrl('image', alt).ok
      ) {
        element.setAttribute('src', alt);
      }
      return true;
    }

    const compactHex = rtfImage.hex.replaceAll(/\s+/g, '');
    const decodedBytes = Math.floor(compactHex.length / 2);
    if (
      decodedBytes > MAX_RTF_IMAGE_BYTES ||
      totalRtfBytes + decodedBytes > MAX_TOTAL_RTF_IMAGE_BYTES
    ) {
      onOversizedImage?.();
      const target = isImg ? element : element.parentElement;
      if (target) {
        const alt =
          (isImg
            ? element.getAttribute('alt')
            : target.getAttribute('alt') || element.getAttribute('o:title')) ??
          '';
        if (alt.trim()) target.replaceWith(document.createTextNode(alt));
        else target.remove();
      }
      return true;
    }

    const bytes = decodeHexBytes(compactHex);
    totalRtfBytes += bytes.byteLength;
    const dataUri = `data:${rtfImage.mimeType};base64,${bytesToBase64(bytes)}`;
    if (isImg) element.setAttribute('src', dataUri);
    else replaceShapeWithImage(dataUri);
    return true;
  });
};

const isAllowedUploadBlobUrl = (rawSrc: string): boolean => {
  const trimmed = rawSrc.trim();
  if (
    !/^blob:/i.test(trimmed) ||
    hasAsciiControl(trimmed) ||
    /\s/.test(trimmed)
  ) {
    return false;
  }
  const pageOrigin =
    typeof globalThis.location?.origin === 'string'
      ? globalThis.location.origin
      : undefined;
  try {
    const parsed = new URL(trimmed.slice('blob:'.length));
    if (pageOrigin && /^https?:\/\//i.test(pageOrigin)) {
      return parsed.origin === pageOrigin;
    }
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.host.length > 0
    );
  } catch {
    return false;
  }
};

export const stashUploadBlobImages = (
  body: HTMLElement,
  allowUploadBlobs: boolean
): Readonly<{ blobMap: Map<string, string>; rejectedBlobCount: number }> => {
  const blobMap = new Map<string, string>();
  let rejectedBlobCount = 0;
  traverseHtmlElements(body, (element) => {
    if (element.tagName !== 'IMG') return true;
    const rawSrc = element.getAttribute('src');
    if (!rawSrc || !/^blob:/i.test(rawSrc.trim())) return true;
    if (!allowUploadBlobs || !isAllowedUploadBlobUrl(rawSrc)) {
      element.removeAttribute('src');
      rejectedBlobCount += 1;
      return true;
    }
    const token = `https://editor-blob-image.invalid/${blobMap.size}`;
    blobMap.set(token, rawSrc.trim());
    element.setAttribute('src', token);
    return true;
  });
  return { blobMap, rejectedBlobCount };
};

const convertCssLengthToPx = (raw: string): number | undefined => {
  const trimmed = raw.trim();
  if (trimmed === '0') return 0;
  const match = CSS_LENGTH_PATTERN.exec(trimmed);
  if (!match) return undefined;
  const amount = Number.parseFloat(match[1]);
  const scale = CSS_LENGTH_TO_PX[match[2].toLowerCase()];
  return Number.isFinite(amount) && scale !== undefined
    ? Math.round(amount * scale * 100) / 100
    : undefined;
};

const normalizeWordTableElementStyle = (element: Element): void => {
  const rawStyle = element.getAttribute('style');
  if (!rawStyle) return;
  const isCell = element.tagName === 'TD' || element.tagName === 'TH';
  const isTable = element.tagName === 'TABLE';
  const kept: string[] = [];
  const tracked: Record<'height' | 'margin-left' | 'width', TrackedCssValue> = {
    height: { important: false },
    'margin-left': { important: false },
    width: { important: false },
  };
  const makeEdge = (): Record<BorderField, TrackedCssValue> => ({
    color: { important: false },
    style: { important: false },
    width: { important: false },
  });
  const borders: Record<BorderSide, Record<BorderField, TrackedCssValue>> = {
    bottom: makeEdge(),
    left: makeEdge(),
    right: makeEdge(),
    top: makeEdge(),
  };

  const setBorder = (
    side: BorderSide,
    field: BorderField,
    value: string | undefined,
    important: boolean
  ) => {
    if (!borders[side][field].important || important) {
      borders[side][field] = { important, value };
    }
  };

  for (const decl of splitCssDeclarations(rawStyle, { stripComments: true })) {
    const parsed = parseCssDeclaration(decl);
    if (!parsed) continue;
    const { important, property: prop, value } = parsed;

    if (
      prop === 'width' ||
      prop === 'height' ||
      (prop === 'margin-left' && isTable)
    ) {
      if (!tracked[prop].important || important) {
        const px = convertCssLengthToPx(value);
        tracked[prop] = {
          important,
          value: px !== undefined ? (px > 0 ? `${px}px` : undefined) : value,
        };
      }
      continue;
    }

    if (isCell && (prop === 'background' || prop === 'background-color')) {
      const lower = value.toLowerCase();
      if (lower === 'auto' || lower === 'none' || lower === 'transparent') {
        continue;
      }
      if (lower === 'windowtext') kept.push(`${prop}: #000000`);
      else if (isSafeStyleValue(value)) kept.push(`${prop}: ${value}`);
      continue;
    }

    const borderMatch = isCell ? CSS_BORDER_PROP_PATTERN.exec(prop) : null;
    if (borderMatch) {
      const side = borderMatch[1] as BorderSide | undefined;
      const field = borderMatch[2] as BorderField | undefined;
      const tokens = splitCssTopLevel(
        value.replaceAll(/\s+/g, ' '),
        ' '
      ).filter(Boolean);
      if (!field) {
        let color: string | undefined;
        let style: string | undefined;
        let width: string | undefined;
        for (const tok of tokens) {
          const lower = tok.toLowerCase();
          if (CSS_BORDER_STYLES.has(lower)) style = lower;
          else if (
            Object.hasOwn(BORDER_WIDTH_KEYWORDS, lower) ||
            convertCssLengthToPx(tok) !== undefined
          ) {
            width = tok;
          } else color = tok;
        }
        for (const target of side ? [side] : BORDER_SIDES) {
          setBorder(target, 'style', style, important);
          setBorder(target, 'width', width, important);
          setBorder(target, 'color', color, important);
        }
        continue;
      }
      if (side) {
        setBorder(side, field, value, important);
        continue;
      }
      if (tokens.length >= 1 && tokens.length <= 4) {
        const expanded = [
          tokens[0],
          tokens[1] ?? tokens[0],
          tokens[2] ?? tokens[0],
          tokens[3] ?? tokens[1] ?? tokens[0],
        ] as const;
        BORDER_SIDES.forEach((target, idx) =>
          setBorder(target, field, expanded[idx], important)
        );
        continue;
      }
    }

    if (isSafeStyleValue(value)) kept.push(`${prop}: ${value}`);
  }

  for (const prop of ['width', 'height', 'margin-left'] as const) {
    if (tracked[prop].value !== undefined) {
      kept.push(`${prop}: ${tracked[prop].value}`);
    }
  }

  if (isCell) {
    for (const side of BORDER_SIDES) {
      const edge = borders[side];
      const style = edge.style.value?.toLowerCase();
      if (!style || style === 'none' || style === 'hidden') continue;
      const rawW = edge.width.value;
      const rawC = edge.color.value;
      let widthPx: number | undefined = 1;
      if (rawW !== undefined) {
        const lowerW = rawW.trim().toLowerCase();
        if (
          lowerW === 'medium' &&
          rawC?.trim().toLowerCase() === '-moz-use-text-color'
        ) {
          widthPx = undefined;
        } else if (Object.hasOwn(BORDER_WIDTH_KEYWORDS, lowerW)) {
          widthPx = BORDER_WIDTH_KEYWORDS[lowerW];
        } else {
          const px = convertCssLengthToPx(rawW);
          widthPx = px !== undefined && px > 0 ? px : undefined;
        }
      }
      if (widthPx === undefined || widthPx <= 0) continue;
      const trimmedC = rawC?.trim() ?? '';
      const lowerC = trimmedC.toLowerCase();
      const color =
        !trimmedC || lowerC === '-moz-use-text-color' || lowerC === 'auto'
          ? undefined
          : lowerC === 'windowtext'
            ? '#000000'
            : isSafeStyleValue(trimmedC)
              ? trimmedC
              : undefined;
      kept.push(
        `border-${side}-width: ${widthPx}px`,
        `border-${side}-style: ${style}`
      );
      if (color) kept.push(`border-${side}-color: ${color}`);
    }
  }

  if (kept.length > 0) element.setAttribute('style', kept.join('; '));
  else element.removeAttribute('style');
};

const isEmptyWordParagraph = (element: Element): boolean =>
  element.children.length === 1 &&
  element.firstElementChild !== null &&
  ((element.firstElementChild.nodeName === 'O:P' &&
    element.firstElementChild.textContent === '\u00A0') ||
    isEmptyWordParagraph(element.firstElementChild));

const normalizeWordElements = (rootNode: Node): void => {
  traverseHtmlElements(rootNode, (element) => {
    if (element.tagName === 'P') {
      if (isEmptyWordParagraph(element)) element.innerHTML = '';
      if (element.parentNode && element.classList.contains('MsoQuote')) {
        const replacement = replaceTagName(element, 'blockquote');
        if (!replacement.nextSibling) normalizeWordElements(replacement);
        return false;
      }
    }
    const style = element.getAttribute('style');
    if (element.tagName === 'SPAN' && style) {
      for (const decl of splitCssDeclarations(style, { stripComments: true })) {
        const parsed = parseCssDeclaration(decl);
        if (!parsed) continue;
        if (
          parsed.property === 'mso-spacerun' &&
          parsed.value.toLowerCase() === 'yes'
        ) {
          element.replaceWith(
            element.ownerDocument.createTextNode(
              ' '.repeat((element.textContent ?? '').length)
            )
          );
          return false;
        }
        if (parsed.property === 'mso-tab-count') {
          const count = Number.parseInt(parsed.value, 10);
          const safe =
            Number.isFinite(count) && count > 0
              ? Math.min(count, MAX_MSO_TAB_COUNT)
              : 0;
          element.replaceWith(
            element.ownerDocument.createTextNode('\t'.repeat(safe))
          );
          return false;
        }
      }
    }
    if (style) {
      const normalized = style.replaceAll(
        MSO_LIST_IGNORE_PATTERN,
        'mso-list:Ignore'
      );
      if (normalized !== style) element.setAttribute('style', normalized);
    }
    return true;
  });
};

// cleanWordHtml wraps output in pre-wrap, so markup whitespace between tags must go first.
const isMarkupWhitespace = (node: Text): boolean => {
  const { data, nextElementSibling: next, previousElementSibling: prev } = node;
  if (data.trim().length > 0) return false;
  if (data.startsWith('\n')) {
    return Boolean(
      prev ||
      next ||
      (node.parentElement?.tagName === 'BODY' && !node.previousSibling)
    );
  }
  return (
    !data.includes('\u00A0') &&
    [prev, next].some((sibling) => sibling && isHtmlBlockElement(sibling))
  );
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

  traverseHtmlElements(body, (element) => {
    if (
      element.tagName === 'SPAN' &&
      element.classList.contains('MsoFootnoteReference')
    ) {
      const sup = document.createElement('sup');
      sup.textContent = (element.textContent ?? '')
        .trim()
        .replaceAll(/[[\]]/g, '');
      element.replaceWith(sup);
      return false;
    }
    return true;
  });

  cleanWordHtmlImageElements(document, rtf, body, options?.onOversizedImage);

  const removeIfEmpty = (element: Element): void => {
    if (
      ALLOWED_EMPTY_ELEMENTS.has(element.nodeName) ||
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

  normalizeWordElements(body);

  traverseHtmlNode(body, (node) => {
    if (!isHtmlText(node)) return true;
    if (isMarkupWhitespace(node)) {
      node.remove();
      return true;
    }
    node.data = node.data.replaceAll(/\n\s*/g, '\n');
    if (!/[\r\n\u00A0]/.test(node.data)) return true;
    if (
      !node.data.includes(' ') &&
      !node.data.trim() &&
      !node.data.includes('\n')
    ) {
      if (node.data === '\u00A0') node.data = ' ';
      else node.remove();
      return true;
    }
    if (node.previousSibling?.nodeName === 'BR' && node.parentElement) {
      node.previousSibling.remove();
      node.data = `\n${node.data.replace(/^[\n\r]+/, '').replaceAll(/[\n\r]/g, ' ')}`;
    } else {
      node.data = node.data.replaceAll(/[\n\r]/g, ' ');
    }
    return true;
  });

  traverseHtmlElements(body, (element) => {
    if (element.tagName === 'BR') {
      if (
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
      element.parentElement?.replaceChild(
        document.createTextNode('\n'),
        element
      );
      return false;
    }
    if (element.tagName === 'A') {
      const href = element.getAttribute('href');
      if (!href || href.startsWith('#')) {
        element.replaceWith(...element.childNodes);
      } else if (element.querySelector('img')) {
        for (const span of element.querySelectorAll('span')) {
          if (!span.textContent) span.replaceWith(...span.childNodes);
        }
      }
      return true;
    }
    if (element.tagName === 'FONT') {
      if (element.textContent) replaceTagName(element, 'span');
      else element.remove();
      return true;
    }
    return true;
  });

  traverseHtmlElements(body, (element) => {
    if (TABLE_STYLE_TAG_NAMES.has(element.tagName)) {
      normalizeWordTableElementStyle(element);
    }
    const htmlElement = element as HTMLElement;
    if (htmlElement.style.whiteSpace) {
      htmlElement.style.removeProperty('white-space');
    }
    if (
      !element.hasAttribute('style') ||
      !isHtmlBlockElement(htmlElement) ||
      htmlElement.nodeName === 'TABLE' ||
      Array.from(htmlElement.querySelectorAll('*')).some(isHtmlBlockElement)
    ) {
      return true;
    }
    const { color, fontFamily, fontSize, fontStyle, textDecoration } =
      htmlElement.style;
    if (!color && !fontFamily && !fontSize && !fontStyle && !textDecoration) {
      return true;
    }
    const span = document.createElement('span');
    if (
      !['inherit', 'initial', 'transparent', 'windowtext'].includes(
        color.toLowerCase()
      )
    ) {
      span.style.color = color;
    }
    span.style.fontFamily = fontFamily;
    span.style.fontSize = fontSize;
    if (!['inherit', 'initial', 'normal'].includes(fontStyle.toLowerCase())) {
      span.style.fontStyle = fontStyle;
    }
    span.style.textDecoration = textDecoration;
    span.replaceChildren(...htmlElement.childNodes);
    htmlElement.replaceChildren(span);
    return true;
  });

  const wrapper = document.createElement('div');
  wrapper.style.whiteSpace = 'pre-wrap';
  wrapper.replaceChildren(...body.childNodes);
  return postCleanHtml(wrapper.outerHTML);
};

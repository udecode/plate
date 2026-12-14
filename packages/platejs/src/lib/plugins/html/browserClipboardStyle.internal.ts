type RgbColor = Readonly<{ a: number; b: number; g: number; r: number }>;

const RGB_FUNC_RE = /^rgba?\(([^)]+)\)$/i;
const HEX_COLOR_RE = /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i;
const BROWSER_DEFAULT_FONT_FAMILIES = new Set(['times', 'timesnewroman']);
const CLIPBOARD_HTML_DOCUMENTS = new WeakSet<Document>();

export const markClipboardHtmlDocument = (document: Document | null) => {
  if (document) CLIPBOARD_HTML_DOCUMENTS.add(document);
};

export const isClipboardHtmlDocument = (document: Document | null) =>
  Boolean(document && CLIPBOARD_HTML_DOCUMENTS.has(document));

const parseRgbChannel = (token: string): number | null => {
  const trimmed = token.trim();

  if (!trimmed) return null;
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));

    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;

    return Math.round((pct / 100) * 255);
  }

  const num = Number(trimmed);

  if (!Number.isFinite(num) || num < 0 || num > 255) return null;

  return Math.round(num);
};

const parseAlphaChannel = (token: string): number | null => {
  const trimmed = token.trim();

  if (!trimmed) return null;
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));

    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;

    return pct / 100;
  }

  const num = Number(trimmed);

  if (!Number.isFinite(num) || num < 0 || num > 1) return null;

  return num;
};

const parseCssRgb = (value: string): RgbColor | null => {
  const normalized = value.trim().toLowerCase();

  if (!normalized) return null;
  if (normalized === 'transparent') return { a: 0, b: 0, g: 0, r: 0 };
  if (normalized === 'black') return { a: 1, b: 0, g: 0, r: 0 };
  if (normalized === 'white') return { a: 1, b: 255, g: 255, r: 255 };

  const hex = HEX_COLOR_RE.exec(normalized);

  if (hex) {
    const digits = hex[1];

    if (digits.length === 3 || digits.length === 4) {
      const r = Number.parseInt(digits[0] + digits[0], 16);
      const g = Number.parseInt(digits[1] + digits[1], 16);
      const b = Number.parseInt(digits[2] + digits[2], 16);
      const a =
        digits.length === 4
          ? Number.parseInt(digits[3] + digits[3], 16) / 255
          : 1;

      return { a, b, g, r };
    }

    const r = Number.parseInt(digits.slice(0, 2), 16);
    const g = Number.parseInt(digits.slice(2, 4), 16);
    const b = Number.parseInt(digits.slice(4, 6), 16);
    const a =
      digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1;

    return { a, b, g, r };
  }

  const func = RGB_FUNC_RE.exec(normalized);

  if (!func) return null;

  const body = func[1].trim();
  const slashParts = body.split('/');

  if (slashParts.length > 2) return null;

  const channelTokens =
    slashParts.length === 2
      ? slashParts[0].trim().split(/\s+/)
      : body.includes(',')
        ? body.split(',')
        : body.split(/\s+/);

  if (slashParts.length === 2) {
    if (channelTokens.length !== 3) return null;
    const r = parseRgbChannel(channelTokens[0]);
    const g = parseRgbChannel(channelTokens[1]);
    const b = parseRgbChannel(channelTokens[2]);
    const a = parseAlphaChannel(slashParts[1]);

    return r !== null && g !== null && b !== null && a !== null
      ? { a, b, g, r }
      : null;
  }

  if (channelTokens.length !== 3 && channelTokens.length !== 4) return null;

  const r = parseRgbChannel(channelTokens[0]);
  const g = parseRgbChannel(channelTokens[1]);
  const b = parseRgbChannel(channelTokens[2]);
  const a =
    channelTokens.length === 4 ? parseAlphaChannel(channelTokens[3]) : 1;

  return r !== null && g !== null && b !== null && a !== null
    ? { a, b, g, r }
    : null;
};

// Blink and WebKit serialize inherited computed styles onto top-level copied
// blocks and wrapper spans alongside pagination and text-stroke defaults that
// authored markup does not pair together.
export const isBrowserComputedStyleElement = (
  element: Readonly<HTMLElement>
) => {
  const { style } = element;

  return (
    Boolean(style.getPropertyValue('-webkit-text-stroke-width')) &&
    ((Boolean(style.getPropertyValue('orphans')) &&
      Boolean(style.getPropertyValue('widows'))) ||
      Boolean(style.getPropertyValue('caret-color')))
  );
};

export const isBrowserDefaultBackgroundColor = (value: string) => {
  const rgb = parseCssRgb(value);

  if (!rgb) return false;

  return (
    rgb.a === 0 ||
    (rgb.a === 1 && rgb.r === 255 && rgb.g === 255 && rgb.b === 255)
  );
};

export const isBrowserDefaultTextColor = (value: string) => {
  const rgb = parseCssRgb(value);

  if (!rgb || rgb.a < 0.8) return false;

  const max = Math.max(rgb.r, rgb.g, rgb.b);
  const min = Math.min(rgb.r, rgb.g, rgb.b);

  if (max - min > 16) return false;

  return max <= 60 || min >= 240;
};

export const isBrowserDefaultFontSize = (value: string) =>
  value.trim().toLowerCase() === 'medium';

export const isBrowserDefaultFontFamily = (
  element: Readonly<HTMLElement>,
  value: string
) =>
  isBrowserDefaultFontSize(element.style.fontSize) &&
  BROWSER_DEFAULT_FONT_FAMILIES.has(
    value.replaceAll(/["'\s]/g, '').toLowerCase()
  );

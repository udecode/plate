/** Standard CSS Color Level 4 named colors mapped to 6-digit uppercase hex. */
export const CSS_NAMED_COLORS: Readonly<Record<string, string>> = {
  aliceblue: 'F0F8FF',
  antiquewhite: 'FAEBD7',
  aqua: '00FFFF',
  aquamarine: '7FFFD4',
  azure: 'F0FFFF',
  beige: 'F5F5DC',
  bisque: 'FFE4C4',
  black: '000000',
  blanchedalmond: 'FFEBCD',
  blue: '0000FF',
  blueviolet: '8A2BE2',
  brown: 'A52A2A',
  burlywood: 'DEB887',
  cadetblue: '5F9EA0',
  chartreuse: '7FFF00',
  chocolate: 'D2691E',
  coral: 'FF7F50',
  cornflowerblue: '6495ED',
  cornsilk: 'FFF8DC',
  crimson: 'DC143C',
  cyan: '00FFFF',
  darkblue: '00008B',
  darkcyan: '008B8B',
  darkgoldenrod: 'B8860B',
  darkgray: 'A9A9A9',
  darkgreen: '006400',
  darkgrey: 'A9A9A9',
  darkkhaki: 'BDB76B',
  darkmagenta: '8B008B',
  darkolivegreen: '556B2F',
  darkorange: 'FF8C00',
  darkorchid: '9932CC',
  darkred: '8B0000',
  darksalmon: 'E9967A',
  darkseagreen: '8FBC8F',
  darkslateblue: '483D8B',
  darkslategray: '2F4F4F',
  darkslategrey: '2F4F4F',
  darkturquoise: '00CED1',
  darkviolet: '9400D3',
  deeppink: 'FF1493',
  deepskyblue: '00BFFF',
  dimgray: '696969',
  dimgrey: '696969',
  dodgerblue: '1E90FF',
  firebrick: 'B22222',
  floralwhite: 'FFFAF0',
  forestgreen: '228B22',
  fuchsia: 'FF00FF',
  gainsboro: 'DCDCDC',
  ghostwhite: 'F8F8FF',
  gold: 'FFD700',
  goldenrod: 'DAA520',
  gray: '808080',
  green: '008000',
  greenyellow: 'ADFF2F',
  grey: '808080',
  honeydew: 'F0FFF0',
  hotpink: 'FF69B4',
  indianred: 'CD5C5C',
  indigo: '4B0082',
  ivory: 'FFFFF0',
  khaki: 'F0E68C',
  lavender: 'E6E6FA',
  lavenderblush: 'FFF0F5',
  lawngreen: '7CFC00',
  lemonchiffon: 'FFFACD',
  lightblue: 'ADD8E6',
  lightcoral: 'F08080',
  lightcyan: 'E0FFFF',
  lightgoldenrodyellow: 'FAFAD2',
  lightgray: 'D3D3D3',
  lightgreen: '90EE90',
  lightgrey: 'D3D3D3',
  lightpink: 'FFB6C1',
  lightsalmon: 'FFA07A',
  lightseagreen: '20B2AA',
  lightskyblue: '87CEFA',
  lightslategray: '778899',
  lightslategrey: '778899',
  lightsteelblue: 'B0C4DE',
  lightyellow: 'FFFFE0',
  lime: '00FF00',
  limegreen: '32CD32',
  linen: 'FAF0E6',
  magenta: 'FF00FF',
  maroon: '800000',
  mediumaquamarine: '66CDAA',
  mediumblue: '0000CD',
  mediumorchid: 'BA55D3',
  mediumpurple: '9370DB',
  mediumseagreen: '3CB371',
  mediumslateblue: '7B68EE',
  mediumspringgreen: '00FA9A',
  mediumturquoise: '48D1CC',
  mediumvioletred: 'C71585',
  midnightblue: '191970',
  mintcream: 'F5FFFA',
  mistyrose: 'FFE4E1',
  moccasin: 'FFE4B5',
  navajowhite: 'FFDEAD',
  navy: '000080',
  oldlace: 'FDF5E6',
  olive: '808000',
  olivedrab: '6B8E23',
  orange: 'FFA500',
  orangered: 'FF4500',
  orchid: 'DA70D6',
  palegoldenrod: 'EEE8AA',
  palegreen: '98FB98',
  paleturquoise: 'AFEEEE',
  palevioletred: 'DB7093',
  papayawhip: 'FFEFD5',
  peachpuff: 'FFDAB9',
  peru: 'CD853F',
  pink: 'FFC0CB',
  plum: 'DDA0DD',
  powderblue: 'B0E0E6',
  purple: '800080',
  rebeccapurple: '663399',
  red: 'FF0000',
  rosybrown: 'BC8F8F',
  royalblue: '4169E1',
  saddlebrown: '8B4513',
  salmon: 'FA8072',
  sandybrown: 'F4A460',
  seagreen: '2E8B57',
  seashell: 'FFF5EE',
  sienna: 'A0522D',
  silver: 'C0C0C0',
  skyblue: '87CEEB',
  slateblue: '6A5ACD',
  slategray: '708090',
  slategrey: '708090',
  snow: 'FFFAFA',
  springgreen: '00FF7F',
  steelblue: '4682B4',
  tan: 'D2B48C',
  teal: '008080',
  thistle: 'D8BFD8',
  tomato: 'FF6347',
  turquoise: '40E0D0',
  violet: 'EE82EE',
  wheat: 'F5DEB3',
  white: 'FFFFFF',
  whitesmoke: 'F5F5F5',
  yellow: 'FFFF00',
  yellowgreen: '9ACD32',
};

const clampByte = (value: number): number => Math.max(0, Math.min(255, value));

const clampAlpha = (value: number): number => Math.max(0, Math.min(1, value));

const toHexByte = (value: number): string =>
  Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();

const rgbToHex = (r: number, g: number, b: number): string =>
  `${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;

const compositeOverWhite = (
  r: number,
  g: number,
  b: number,
  alpha: number
): [number, number, number] => {
  const a = clampAlpha(alpha);
  const cr = clampByte(r);
  const cg = clampByte(g);
  const cb = clampByte(b);

  if (a >= 1) return [cr, cg, cb];

  return [
    cr * a + 255 * (1 - a),
    cg * a + 255 * (1 - a),
    cb * a + 255 * (1 - a),
  ];
};

const parseHueDegrees = (raw: number, unit: string | undefined): number => {
  switch (unit?.toLowerCase()) {
    case 'grad': {
      return raw * 0.9;
    }
    case 'rad': {
      return (raw * 180) / Math.PI;
    }
    case 'turn': {
      return raw * 360;
    }
    default: {
      return raw;
    }
  }
};

const parseRgbChannel = (token: string): number | undefined => {
  const trimmed = token.trim();

  if (trimmed.endsWith('%')) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));

    return Number.isFinite(pct) ? (pct / 100) * 255 : undefined;
  }
  const value = Number.parseFloat(trimmed);

  return Number.isFinite(value) ? value : undefined;
};

const parseAlpha = (token: string | undefined): number => {
  if (token === undefined) return 1;
  const trimmed = token.trim();

  if (trimmed.endsWith('%')) {
    const pct = Number.parseFloat(trimmed.slice(0, -1));

    return Number.isFinite(pct) ? pct / 100 : 1;
  }
  const value = Number.parseFloat(trimmed);

  return Number.isFinite(value) ? value : 1;
};

const hslToRgb = (
  h: number,
  s: number,
  l: number
): [number, number, number] => {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const light = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (hue < 60) {
    [r, g, b] = [c, x, 0];
  } else if (hue < 120) {
    [r, g, b] = [x, c, 0];
  } else if (hue < 180) {
    [r, g, b] = [0, c, x];
  } else if (hue < 240) {
    [r, g, b] = [0, x, c];
  } else if (hue < 300) {
    [r, g, b] = [x, 0, c];
  } else {
    [r, g, b] = [c, 0, x];
  }

  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
};

const RGB_PATTERN =
  /^rgba?\(\s*([^\s,/]+)\s*(?:,\s*|\s+)([^\s,/]+)\s*(?:,\s*|\s+)([^\s,/]+)(?:\s*[,/]\s*([^\s)]+))?\s*\)$/i;
const HSL_PATTERN =
  /^hsla?\(\s*([-+]?\d*\.?\d+)(deg|grad|rad|turn)?\s*(?:,\s*|\s+)([-+]?\d*\.?\d+)%\s*(?:,\s*|\s+)([-+]?\d*\.?\d+)%(?:\s*[,/]\s*([^\s)]+))?\s*\)$/i;

/**
 * Parse a CSS color string into an uppercase 6-digit OOXML hex color (without `#`).
 * Semi-transparent colors composite over white (`#FFFFFF`).
 * Returns `undefined` for fully transparent, CSS keywords, or unrecognized color values.
 */
export const parseCssColorToHex = (
  input: string | undefined
): string | undefined => {
  if (!input) return undefined;
  const trimmed = input.trim();

  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();

  if (
    lower === 'transparent' ||
    lower === 'inherit' ||
    lower === 'initial' ||
    lower === 'unset' ||
    lower === 'currentcolor' ||
    lower === 'none' ||
    lower === 'auto'
  ) {
    return undefined;
  }

  const named = CSS_NAMED_COLORS[lower];

  if (named) return named;

  if (lower.startsWith('#')) {
    const hex = lower.slice(1);

    if (/^[0-9a-f]{3}$/.test(hex)) {
      return `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`.toUpperCase();
    }
    if (/^[0-9a-f]{4}$/.test(hex)) {
      if (hex[3] === '0') return undefined;
      const r = Number.parseInt(`${hex[0]}${hex[0]}`, 16);
      const g = Number.parseInt(`${hex[1]}${hex[1]}`, 16);
      const b = Number.parseInt(`${hex[2]}${hex[2]}`, 16);
      const a = Number.parseInt(`${hex[3]}${hex[3]}`, 16) / 255;

      return rgbToHex(...compositeOverWhite(r, g, b, a));
    }
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return hex.toUpperCase();
    }
    if (/^[0-9a-f]{8}$/.test(hex)) {
      if (hex.slice(6) === '00') return undefined;
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = Number.parseInt(hex.slice(6, 8), 16) / 255;

      return rgbToHex(...compositeOverWhite(r, g, b, a));
    }

    return undefined;
  }

  const rgbMatch = RGB_PATTERN.exec(trimmed);

  if (rgbMatch) {
    const alpha = parseAlpha(rgbMatch[4]);

    if (alpha <= 0) return undefined;
    const r = parseRgbChannel(rgbMatch[1]);
    const g = parseRgbChannel(rgbMatch[2]);
    const b = parseRgbChannel(rgbMatch[3]);

    if (r === undefined || g === undefined || b === undefined) return undefined;

    return rgbToHex(...compositeOverWhite(r, g, b, alpha));
  }

  const hslMatch = HSL_PATTERN.exec(trimmed);

  if (hslMatch) {
    const alpha = parseAlpha(hslMatch[5]);

    if (alpha <= 0) return undefined;
    const rawHue = Number.parseFloat(hslMatch[1]);
    const s = Number.parseFloat(hslMatch[3]) / 100;
    const l = Number.parseFloat(hslMatch[4]) / 100;

    if (
      !(Number.isFinite(rawHue) && Number.isFinite(s) && Number.isFinite(l))
    ) {
      return undefined;
    }

    const h = parseHueDegrees(rawHue, hslMatch[2]);
    const [r, g, b] = hslToRgb(h, s, l);

    return rgbToHex(...compositeOverWhite(r, g, b, alpha));
  }

  return undefined;
};

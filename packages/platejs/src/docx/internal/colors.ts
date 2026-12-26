/** Standard CSS Color Level 4 named colors mapped to 6-digit uppercase hex. */
const CSS_NAMED_COLOR_DATA =
  'aliceblue:F0F8FF antiquewhite:FAEBD7 aqua:00FFFF aquamarine:7FFFD4 azure:F0FFFF beige:F5F5DC ' +
  'bisque:FFE4C4 black:000000 blanchedalmond:FFEBCD blue:0000FF blueviolet:8A2BE2 brown:A52A2A ' +
  'burlywood:DEB887 cadetblue:5F9EA0 chartreuse:7FFF00 chocolate:D2691E coral:FF7F50 ' +
  'cornflowerblue:6495ED cornsilk:FFF8DC crimson:DC143C cyan:00FFFF darkblue:00008B ' +
  'darkcyan:008B8B darkgoldenrod:B8860B darkgray:A9A9A9 darkgreen:006400 darkgrey:A9A9A9 ' +
  'darkkhaki:BDB76B darkmagenta:8B008B darkolivegreen:556B2F darkorange:FF8C00 darkorchid:9932CC ' +
  'darkred:8B0000 darksalmon:E9967A darkseagreen:8FBC8F darkslateblue:483D8B darkslategray:2F4F4F ' +
  'darkslategrey:2F4F4F darkturquoise:00CED1 darkviolet:9400D3 deeppink:FF1493 deepskyblue:00BFFF ' +
  'dimgray:696969 dimgrey:696969 dodgerblue:1E90FF firebrick:B22222 floralwhite:FFFAF0 ' +
  'forestgreen:228B22 fuchsia:FF00FF gainsboro:DCDCDC ghostwhite:F8F8FF gold:FFD700 ' +
  'goldenrod:DAA520 gray:808080 green:008000 greenyellow:ADFF2F grey:808080 honeydew:F0FFF0 ' +
  'hotpink:FF69B4 indianred:CD5C5C indigo:4B0082 ivory:FFFFF0 khaki:F0E68C lavender:E6E6FA ' +
  'lavenderblush:FFF0F5 lawngreen:7CFC00 lemonchiffon:FFFACD lightblue:ADD8E6 lightcoral:F08080 ' +
  'lightcyan:E0FFFF lightgoldenrodyellow:FAFAD2 lightgray:D3D3D3 lightgreen:90EE90 ' +
  'lightgrey:D3D3D3 lightpink:FFB6C1 lightsalmon:FFA07A lightseagreen:20B2AA lightskyblue:87CEFA ' +
  'lightslategray:778899 lightslategrey:778899 lightsteelblue:B0C4DE lightyellow:FFFFE0 ' +
  'lime:00FF00 limegreen:32CD32 linen:FAF0E6 magenta:FF00FF maroon:800000 ' +
  'mediumaquamarine:66CDAA mediumblue:0000CD mediumorchid:BA55D3 mediumpurple:9370DB ' +
  'mediumseagreen:3CB371 mediumslateblue:7B68EE mediumspringgreen:00FA9A mediumturquoise:48D1CC ' +
  'mediumvioletred:C71585 midnightblue:191970 mintcream:F5FFFA mistyrose:FFE4E1 moccasin:FFE4B5 ' +
  'navajowhite:FFDEAD navy:000080 oldlace:FDF5E6 olive:808000 olivedrab:6B8E23 orange:FFA500 ' +
  'orangered:FF4500 orchid:DA70D6 palegoldenrod:EEE8AA palegreen:98FB98 paleturquoise:AFEEEE ' +
  'palevioletred:DB7093 papayawhip:FFEFD5 peachpuff:FFDAB9 peru:CD853F pink:FFC0CB plum:DDA0DD ' +
  'powderblue:B0E0E6 purple:800080 rebeccapurple:663399 red:FF0000 rosybrown:BC8F8F ' +
  'royalblue:4169E1 saddlebrown:8B4513 salmon:FA8072 sandybrown:F4A460 seagreen:2E8B57 ' +
  'seashell:FFF5EE sienna:A0522D silver:C0C0C0 skyblue:87CEEB slateblue:6A5ACD slategray:708090 ' +
  'slategrey:708090 snow:FFFAFA springgreen:00FF7F steelblue:4682B4 tan:D2B48C teal:008080 ' +
  'thistle:D8BFD8 tomato:FF6347 turquoise:40E0D0 violet:EE82EE wheat:F5DEB3 white:FFFFFF ' +
  'whitesmoke:F5F5F5 yellow:FFFF00 yellowgreen:9ACD32';

let cachedCssNamedColors: Readonly<Record<string, string>> | undefined;
const getCssNamedColors = (): Readonly<Record<string, string>> => {
  cachedCssNamedColors ??= Object.fromEntries(
    CSS_NAMED_COLOR_DATA.split(' ').map(
      (entry) => entry.split(':') as [string, string]
    )
  );
  return cachedCssNamedColors;
};

const IGNORED_KEYWORDS = new Set([
  'auto',
  'currentcolor',
  'inherit',
  'initial',
  'none',
  'transparent',
  'unset',
]);

const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));

const compositeHex = (
  r: number,
  g: number,
  b: number,
  alpha: number
): string => {
  const a = clamp(alpha, 1);
  return [r, g, b]
    .map((c) => {
      const composited =
        a >= 1 ? clamp(c, 255) : clamp(c, 255) * a + 255 * (1 - a);
      return Math.round(composited).toString(16).padStart(2, '0').toUpperCase();
    })
    .join('');
};

const HUE_SCALE: Readonly<Record<string, number>> = {
  grad: 0.9,
  rad: 180 / Math.PI,
  turn: 360,
};

const parseChannel = (token: string, pctScale: number): number | undefined => {
  const trimmed = token.trim();
  const isPct = trimmed.endsWith('%');
  const value = Number.parseFloat(isPct ? trimmed.slice(0, -1) : trimmed);
  return Number.isFinite(value)
    ? isPct
      ? (value / 100) * pctScale
      : value
    : undefined;
};

const hslToRgb = (
  h: number,
  s: number,
  l: number
): [number, number, number] => {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 1);
  const light = clamp(l, 1);
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return (light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };
  return [channel(0), channel(8), channel(4)];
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
  const trimmed = input?.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (IGNORED_KEYWORDS.has(lower)) return undefined;
  const namedColor = getCssNamedColors()[lower];
  if (namedColor) return namedColor;

  if (lower.startsWith('#')) {
    const hex = lower.slice(1);
    if (!/^[\da-f]{3,4}$|^[\da-f]{6}$|^[\da-f]{8}$/.test(hex)) return undefined;
    const expanded =
      hex.length <= 4 ? Array.from(hex, (c) => c + c).join('') : hex;
    if (expanded.length === 6) return expanded.toUpperCase();
    const alpha = Number.parseInt(expanded.slice(6, 8), 16) / 255;
    if (alpha <= 0) return undefined;
    return compositeHex(
      Number.parseInt(expanded.slice(0, 2), 16),
      Number.parseInt(expanded.slice(2, 4), 16),
      Number.parseInt(expanded.slice(4, 6), 16),
      alpha
    );
  }

  const rgbMatch = RGB_PATTERN.exec(trimmed);
  if (rgbMatch) {
    const alpha =
      rgbMatch[4] === undefined ? 1 : (parseChannel(rgbMatch[4], 1) ?? 1);
    if (alpha <= 0) return undefined;
    const r = parseChannel(rgbMatch[1], 255);
    const g = parseChannel(rgbMatch[2], 255);
    const b = parseChannel(rgbMatch[3], 255);
    return r !== undefined && g !== undefined && b !== undefined
      ? compositeHex(r, g, b, alpha)
      : undefined;
  }

  const hslMatch = HSL_PATTERN.exec(trimmed);
  if (hslMatch) {
    const alpha =
      hslMatch[5] === undefined ? 1 : (parseChannel(hslMatch[5], 1) ?? 1);
    if (alpha <= 0) return undefined;
    const rawHue = Number.parseFloat(hslMatch[1]);
    const s = Number.parseFloat(hslMatch[3]) / 100;
    const l = Number.parseFloat(hslMatch[4]) / 100;
    if (
      !(Number.isFinite(rawHue) && Number.isFinite(s) && Number.isFinite(l))
    ) {
      return undefined;
    }
    const unit = hslMatch[2]?.toLowerCase();
    const hue = unit && unit in HUE_SCALE ? rawHue * HUE_SCALE[unit] : rawHue;
    return compositeHex(...hslToRgb(hue, s, l), alpha);
  }

  return undefined;
};

/** WordprocessingML `ST_HighlightColor` enum values mapped to lowercase 6-digit hex. */
export const WORD_HIGHLIGHT_COLORS: ReadonlyMap<string, string> = new Map([
  ['black', '000000'],
  ['blue', '0000ff'],
  ['cyan', '00ffff'],
  ['darkBlue', '000080'],
  ['darkCyan', '008080'],
  ['darkGray', '808080'],
  ['darkGreen', '008000'],
  ['darkMagenta', '800080'],
  ['darkRed', '800000'],
  ['darkYellow', '808000'],
  ['green', '00ff00'],
  ['lightGray', 'c0c0c0'],
  ['magenta', 'ff00ff'],
  ['red', 'ff0000'],
  ['white', 'ffffff'],
]);

/** WCAG relative luminance of a 6-digit hex color string (without `#`). */
export const relativeLuminance = (hex: string): number => {
  const [red, green, blue] = [0, 2, 4].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

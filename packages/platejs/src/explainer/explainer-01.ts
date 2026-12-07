/** Upper safety cap on explainer svg bytes (256 * 1024) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SVG_BYTES = 256 * 1024;

/** Upper safety cap on explainer svg nodes (2000) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SVG_NODES = 2000;

/** Upper safety cap on explainer svg depth (32) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SVG_DEPTH = 32;

/** Upper safety cap on explainer diagram bytes (64 * 1024) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_DIAGRAM_BYTES = 64 * 1024;

/** Upper safety cap on explainer diagram lines (500) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_DIAGRAM_LINES = 500;

/** Upper safety cap on explainer bindings (32) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_BINDINGS = 32;

/** Upper safety cap on explainer sensitivity axis (10) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SENSITIVITY_AXIS = 10;

/** Upper safety cap on explainer sensitivity cells (100) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SENSITIVITY_CELLS = 100;

/** Upper safety cap on explainer latex length (2048) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_LATEX_LENGTH = 2048;

export const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const DIAGRAM_CODE_LANGUAGES = new Set([
  'd2',
  'dot',
  'graphviz',
  'mermaid',
  'plantuml',
  'svg',
]);

/** Canonical is diagram code block language constant defined for the live explainer diagram, SVG, and binding engine. */
export const isDiagramCodeBlockLanguage = (language: unknown): boolean =>
  typeof language === 'string' &&
  DIAGRAM_CODE_LANGUAGES.has(language.trim().toLowerCase());

export const hasControlChar = (
  value: string,
  allowWhitespace = false
): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
};

export const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const escapeXmlText = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

export const escapeXmlAttr = (value: string): string =>
  escapeXmlText(value).replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const NAMED_XML_ENTITIES: Readonly<Record<string, string>> = Object.assign(
  Object.create(null),
  {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  }
);

export const decodeXmlEntities = (input: string): string =>
  input.replace(
    /&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|([a-zA-Z][a-zA-Z0-9]+));/g,
    (full, hex, dec, named) => {
      if (typeof hex === 'string') {
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code) && code >= 0x20 && code <= 0x10_ff_ff) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return full;
          }
        }
        return '';
      }
      if (typeof dec === 'string') {
        const code = Number.parseInt(dec, 10);
        if (Number.isFinite(code) && code >= 0x20 && code <= 0x10_ff_ff) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return full;
          }
        }
        return '';
      }
      if (
        typeof named === 'string' &&
        Object.hasOwn(NAMED_XML_ENTITIES, named)
      ) {
        return NAMED_XML_ENTITIES[named];
      }
      return full;
    }
  );

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const encodeUtf8Base64 = (input: string): string => {
  const bytes = new TextEncoder().encode(input);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += has1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    out += has2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
};

// Strict-allowlist XML tokenizer + AST re-serializer SVG sanitizer

export const ALLOWED_SVG_TAGS: Readonly<Record<string, string>> = Object.assign(
  Object.create(null),
  {
    circle: 'circle',
    clippath: 'clipPath',
    defs: 'defs',
    desc: 'desc',
    ellipse: 'ellipse',
    g: 'g',
    line: 'line',
    lineargradient: 'linearGradient',
    marker: 'marker',
    path: 'path',
    polygon: 'polygon',
    polyline: 'polyline',
    radialgradient: 'radialGradient',
    rect: 'rect',
    stop: 'stop',
    svg: 'svg',
    text: 'text',
    title: 'title',
    tspan: 'tspan',
  }
);

export const CANONICAL_SVG_ATTRS: Readonly<Record<string, string>> =
  Object.assign(Object.create(null), {
    'aria-hidden': 'aria-hidden',
    'aria-label': 'aria-label',
    'aria-roledescription': 'aria-roledescription',
    class: 'class',
    'clip-path': 'clip-path',
    'clip-rule': 'clip-rule',
    clippathunits: 'clipPathUnits',
    cx: 'cx',
    cy: 'cy',
    d: 'd',
    'data-id': 'data-id',
    'data-node-id': 'data-node-id',
    'data-step': 'data-step',
    'dominant-baseline': 'dominant-baseline',
    dx: 'dx',
    dy: 'dy',
    fill: 'fill',
    'fill-opacity': 'fill-opacity',
    'fill-rule': 'fill-rule',
    'font-family': 'font-family',
    'font-size': 'font-size',
    'font-style': 'font-style',
    'font-weight': 'font-weight',
    fx: 'fx',
    fy: 'fy',
    gradienttransform: 'gradientTransform',
    gradientunits: 'gradientUnits',
    height: 'height',
    id: 'id',
    'letter-spacing': 'letter-spacing',
    'marker-end': 'marker-end',
    'marker-mid': 'marker-mid',
    'marker-start': 'marker-start',
    markerheight: 'markerHeight',
    markerunits: 'markerUnits',
    markerwidth: 'markerWidth',
    offset: 'offset',
    opacity: 'opacity',
    orient: 'orient',
    'paint-order': 'paint-order',
    points: 'points',
    preserveaspectratio: 'preserveAspectRatio',
    r: 'r',
    refx: 'refX',
    refy: 'refY',
    role: 'role',
    rx: 'rx',
    ry: 'ry',
    spreadmethod: 'spreadMethod',
    'stop-color': 'stop-color',
    'stop-opacity': 'stop-opacity',
    stroke: 'stroke',
    'stroke-dasharray': 'stroke-dasharray',
    'stroke-dashoffset': 'stroke-dashoffset',
    'stroke-linecap': 'stroke-linecap',
    'stroke-linejoin': 'stroke-linejoin',
    'stroke-miterlimit': 'stroke-miterlimit',
    'stroke-opacity': 'stroke-opacity',
    'stroke-width': 'stroke-width',
    'text-anchor': 'text-anchor',
    'text-decoration': 'text-decoration',
    transform: 'transform',
    viewbox: 'viewBox',
    width: 'width',
    x: 'x',
    x1: 'x1',
    x2: 'x2',
    'xml:space': 'xml:space',
    xmlns: 'xmlns',
    y: 'y',
    y1: 'y1',
    y2: 'y2',
  });

export const SAFE_STYLE_LIFT_PROPS: Readonly<Record<string, string>> =
  Object.assign(Object.create(null), {
    'dominant-baseline': 'dominant-baseline',
    fill: 'fill',
    'fill-opacity': 'fill-opacity',
    'fill-rule': 'fill-rule',
    'font-family': 'font-family',
    'font-size': 'font-size',
    'font-style': 'font-style',
    'font-weight': 'font-weight',
    opacity: 'opacity',
    'stop-color': 'stop-color',
    'stop-opacity': 'stop-opacity',
    stroke: 'stroke',
    'stroke-dasharray': 'stroke-dasharray',
    'stroke-linecap': 'stroke-linecap',
    'stroke-linejoin': 'stroke-linejoin',
    'stroke-opacity': 'stroke-opacity',
    'stroke-width': 'stroke-width',
    'text-anchor': 'text-anchor',
  });

export const SAFE_CSS_STYLE_PROPS = new Set([
  'color',
  'direction',
  'font',
  'font-family',
  'height',
  'letter-spacing',
  'max-width',
  'rx',
  'ry',
  'text-transform',
  'width',
  'word-spacing',
]);

export const SAFE_CSS_CUSTOM_PROP_RE = /^--[A-Za-z0-9_-]{1,64}$/;

export const SAFE_CSS_VAR_RE =
  /^var\(\s*--[A-Za-z0-9_-]{1,64}(?:\s*,\s*[A-Za-z0-9#.,%\s'"/-]{1,120})?\s*\)$/;

export const SAFE_CSS_PLAIN_VALUE_RE = /^[A-Za-z0-9#.,%\s'"/+-]{1,160}$/;

const SAFE_LOCAL_URL_RE = /^url\(\s*#([A-Za-z_][A-Za-z0-9_.:-]*)\s*\)$/;

const SAFE_COLOR_VALUE_RE =
  /^(?:none|transparent|currentcolor|[a-z]{3,20}|#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/+-]+\s*\))$/i;

const SAFE_ID_RE = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

const SAFE_TRANSFORM_RE =
  /^(?:\s*(?:translate|scale|rotate|skewX|skewY|matrix)\(\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:\s*[,\s]\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?){0,5}\s*\))+$/i;

const SAFE_PATH_DATA_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-eE]+$/;

const SAFE_NUMERIC_OR_LEN_RE =
  /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:%|px|pt|em|rem|ex|cm|mm|in)?$/i;

const SAFE_VIEWBOX_RE =
  /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:\s*[,\s]\s*[-+]?(?:\d+\.?\d*|\.\d+)){3}\s*$/;

const SAFE_POINTS_RE =
  /^\s*(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:[\s,]+[-+]?(?:\d+\.?\d*|\.\d+))+\s*)+$/;

const SAFE_FONT_FAMILY_RE = /^[A-Za-z0-9\s,'"-]{1,120}$/;

export const UNSAFE_CSS_OR_URI_RE =
  /(?:javascript|vbscript|data\s*:|expression\s*\(|@import|behavior\s*:|-moz-binding|\\)/i;

const PAINT_ATTRS = new Set([
  'clip-path',
  'fill',
  'marker-end',
  'marker-mid',
  'marker-start',
  'stop-color',
  'stroke',
]);

export const validateSafeSvgAttrValue = (
  canonicalName: string,
  rawDecodedValue: string
): string | null => {
  const value = rawDecodedValue.trim();
  if (
    value.length > 32_768 ||
    hasControlChar(value, true) ||
    LONE_SURROGATE_RE.test(value)
  ) {
    return null;
  }
  if (UNSAFE_CSS_OR_URI_RE.test(value)) return null;

  if (canonicalName === 'xmlns') {
    return value === 'http://www.w3.org/2000/svg' ? value : null;
  }
  if (canonicalName === 'xml:space') {
    return value === 'preserve' || value === 'default' ? value : null;
  }
  if (canonicalName === 'id') {
    return SAFE_ID_RE.test(value) ? value : null;
  }
  if (PAINT_ATTRS.has(canonicalName)) {
    if (canonicalName === 'clip-path' || canonicalName.startsWith('marker-')) {
      if (value === 'none') return value;
      return SAFE_LOCAL_URL_RE.test(value) ? value : null;
    }
    if (SAFE_LOCAL_URL_RE.test(value) || SAFE_CSS_VAR_RE.test(value)) {
      return value;
    }
    const localUrlFallbackMatch =
      /^url\(\s*#[A-Za-z_][A-Za-z0-9_.:-]*\s*\)\s+(.+)$/.exec(value);
    if (localUrlFallbackMatch) {
      const fallback = localUrlFallbackMatch[1].trim();
      if (
        SAFE_COLOR_VALUE_RE.test(fallback) ||
        SAFE_CSS_VAR_RE.test(fallback)
      ) {
        return value;
      }
    }
    return SAFE_COLOR_VALUE_RE.test(value) ? value : null;
  }
  if (canonicalName === 'transform' || canonicalName === 'gradientTransform') {
    return SAFE_TRANSFORM_RE.test(value) ? value : null;
  }
  if (canonicalName === 'd') {
    return value.length === 0 || SAFE_PATH_DATA_RE.test(value) ? value : null;
  }
  if (canonicalName === 'points') {
    return value.length === 0 || SAFE_POINTS_RE.test(value) ? value : null;
  }
  if (canonicalName === 'viewBox') {
    return SAFE_VIEWBOX_RE.test(value) ? value : null;
  }
  if (canonicalName === 'font-family') {
    return SAFE_FONT_FAMILY_RE.test(value) || SAFE_CSS_VAR_RE.test(value)
      ? value
      : null;
  }
  if (
    canonicalName === 'width' ||
    canonicalName === 'height' ||
    canonicalName === 'x' ||
    canonicalName === 'y' ||
    canonicalName === 'x1' ||
    canonicalName === 'y1' ||
    canonicalName === 'x2' ||
    canonicalName === 'y2' ||
    canonicalName === 'cx' ||
    canonicalName === 'cy' ||
    canonicalName === 'fx' ||
    canonicalName === 'fy' ||
    canonicalName === 'r' ||
    canonicalName === 'rx' ||
    canonicalName === 'ry' ||
    canonicalName === 'dx' ||
    canonicalName === 'dy' ||
    canonicalName === 'refX' ||
    canonicalName === 'refY' ||
    canonicalName === 'markerWidth' ||
    canonicalName === 'markerHeight' ||
    canonicalName === 'opacity' ||
    canonicalName === 'fill-opacity' ||
    canonicalName === 'stroke-opacity' ||
    canonicalName === 'stop-opacity' ||
    canonicalName === 'stroke-width' ||
    canonicalName === 'stroke-miterlimit' ||
    canonicalName === 'offset' ||
    canonicalName === 'font-size'
  ) {
    return SAFE_NUMERIC_OR_LEN_RE.test(value) ? value : null;
  }
  if (/url\s*\(/i.test(value)) {
    return null;
  }
  return value;
};

export type SvgAstNode = {
  attrs: Map<string, string>;
  children: Array<SvgAstNode | string>;
  tag: string;
};

/** Discriminated union of 2 sanitize explainer svg result shapes in the live explainer diagram, SVG, and binding engine. */
export type SanitizeExplainerSvgResult =
  | Readonly<{ ok: true; svg: string }>
  | Readonly<{ ok: false; reason: string }>;

/** Structured payload carrying `maxBytes`, `maxDepth`, `maxNodes` for the live explainer diagram, SVG, and binding engine. */
export type SanitizeExplainerSvgOptions = Readonly<{
  /**
   * When true, drop disallowed non-script presentation elements like `<a href>`
   * (by keeping safe inner children) or reject outright. Defaults to fail-closed
   * rejection on any unsafe tag or attribute.
   */
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
}>;

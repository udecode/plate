// Zero external imports: byte-identical across MIT (apps/www), Pro (api/pro/registry/*),
// and Business (business/src/registry/security-kernel). Strict ES2023+DOM compatible.

export const MAX_EXPLAINER_SVG_BYTES = 256 * 1024;
export const MAX_EXPLAINER_SVG_NODES = 2000;
export const MAX_EXPLAINER_SVG_DEPTH = 32;
export const MAX_EXPLAINER_DIAGRAM_BYTES = 64 * 1024;
export const MAX_EXPLAINER_DIAGRAM_LINES = 500;
export const MAX_EXPLAINER_BINDINGS = 32;
export const MAX_EXPLAINER_SENSITIVITY_AXIS = 10;
export const MAX_EXPLAINER_SENSITIVITY_CELLS = 100;
export const MAX_EXPLAINER_LATEX_LENGTH = 2048;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const DIAGRAM_CODE_LANGUAGES = new Set([
  'd2',
  'dot',
  'graphviz',
  'mermaid',
  'plantuml',
  'svg',
]);

export const isDiagramCodeBlockLanguage = (language: unknown): boolean =>
  typeof language === 'string' &&
  DIAGRAM_CODE_LANGUAGES.has(language.trim().toLowerCase());

const hasControlChar = (value: string, allowWhitespace = false): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) {
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
};

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const escapeXmlText = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const escapeXmlAttr = (value: string): string =>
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

const decodeXmlEntities = (input: string): string =>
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

const encodeUtf8Base64 = (input: string): string => {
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

const ALLOWED_SVG_TAGS: Readonly<Record<string, string>> = Object.assign(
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

const CANONICAL_SVG_ATTRS: Readonly<Record<string, string>> = Object.assign(
  Object.create(null),
  {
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
  }
);

const SAFE_STYLE_LIFT_PROPS: Readonly<Record<string, string>> = Object.assign(
  Object.create(null),
  {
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
  }
);

const SAFE_CSS_STYLE_PROPS = new Set([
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

const SAFE_CSS_CUSTOM_PROP_RE = /^--[A-Za-z0-9_-]{1,64}$/;
const SAFE_CSS_VAR_RE =
  /^var\(\s*--[A-Za-z0-9_-]{1,64}(?:\s*,\s*[A-Za-z0-9#.,%\s'"/-]{1,120})?\s*\)$/;
const SAFE_CSS_PLAIN_VALUE_RE = /^[A-Za-z0-9#.,%\s'"/+-]{1,160}$/;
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
const UNSAFE_CSS_OR_URI_RE =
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

const validateSafeSvgAttrValue = (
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

type SvgAstNode = {
  attrs: Map<string, string>;
  children: Array<SvgAstNode | string>;
  tag: string;
};

export type SanitizeExplainerSvgResult =
  | Readonly<{ ok: true; svg: string }>
  | Readonly<{ ok: false; reason: string }>;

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

/**
 * Pure, DOMParser-free, strict-allowlist XML tokenizer and AST re-serializer
 * for SVG markup. Normalizes harmless Graphviz XML prolog/DOCTYPE and Pele
 * local `#id` gradient/marker refs while rejecting `<!ENTITY>`, internal
 * DOCTYPE subsets, `<![CDATA[`, `<script>`, `<foreignObject>`, `<use>`,
 * `on*` handlers, unsafe `style`, and external/script URIs.
 */
export const sanitizeExplainerSvg = (
  rawSvg: unknown,
  options?: SanitizeExplainerSvgOptions
): SanitizeExplainerSvgResult => {
  if (typeof rawSvg !== 'string') {
    return { ok: false, reason: 'SVG must be a string.' };
  }
  const maxBytes = options?.maxBytes ?? MAX_EXPLAINER_SVG_BYTES;
  const maxNodes = options?.maxNodes ?? MAX_EXPLAINER_SVG_NODES;
  const maxDepth = options?.maxDepth ?? MAX_EXPLAINER_SVG_DEPTH;

  if (rawSvg.trim().length === 0) {
    return { ok: false, reason: 'SVG is empty.' };
  }
  if (hasControlChar(rawSvg, true) || LONE_SURROGATE_RE.test(rawSvg)) {
    return { ok: false, reason: 'SVG contains disallowed control characters.' };
  }
  if (new TextEncoder().encode(rawSvg).byteLength > maxBytes) {
    return {
      ok: false,
      reason: `SVG exceeds maximum size (${maxBytes} bytes).`,
    };
  }

  let input = rawSvg.trim();

  // Strip harmless leading <?xml ...?> prolog emitted by Graphviz/SVG tools.
  while (input.startsWith('<?')) {
    const end = input.indexOf('?>');
    if (end === -1) {
      return { ok: false, reason: 'Unterminated XML processing instruction.' };
    }
    const pi = input.slice(0, end + 2);
    if (!/^<\?xml\s+[^<>?]*\?>$/i.test(pi) || /stylesheet/i.test(pi)) {
      return {
        ok: false,
        reason: 'Disallowed XML processing instruction in SVG.',
      };
    }
    input = input.slice(end + 2).trimStart();
  }

  // Reject comments before or inside only? Strip XML comments cleanly after checking for malformed endings.
  // First reject <!ENTITY>, <![CDATA[, and internal DOCTYPE subsets anywhere.
  if (/<!\s*ENTITY\b/i.test(input)) {
    return { ok: false, reason: 'SVG <!ENTITY> declarations are forbidden.' };
  }
  if (/<!\[CDATA\[/i.test(input)) {
    return { ok: false, reason: 'SVG CDATA sections are forbidden.' };
  }

  // Strip harmless leading Graphviz <!DOCTYPE svg ...> without internal subset `[...]`.
  if (/^<!DOCTYPE\b/i.test(input)) {
    const gt = input.indexOf('>');
    if (gt === -1) {
      return { ok: false, reason: 'Unterminated DOCTYPE in SVG.' };
    }
    const doctype = input.slice(0, gt + 1);
    if (
      doctype.includes('[') ||
      !/^<!DOCTYPE\s+svg(?:\s+(?:PUBLIC|SYSTEM)\s+"[^"]*"(?:\s+"[^"]*")?)?\s*>$/i.test(
        doctype
      )
    ) {
      return { ok: false, reason: 'Disallowed DOCTYPE declaration in SVG.' };
    }
    input = input.slice(gt + 1).trimStart();
  }

  // Reject any remaining processing instructions or declarations (except <!-- comments -->).
  let idx = 0;
  const len = input.length;
  const stack: SvgAstNode[] = [];
  let root: SvgAstNode | null = null;
  let nodeCount = 0;

  while (idx < len) {
    const lt = input.indexOf('<', idx);
    if (lt === -1) {
      const trailing = input.slice(idx);
      if (trailing.trim().length > 0) {
        const parent = stack.at(-1);
        if (!parent) {
          return {
            ok: false,
            reason: 'Unexpected trailing text outside <svg>.',
          };
        }
        parent.children.push(decodeXmlEntities(trailing));
      }
      break;
    }

    if (lt > idx) {
      const textChunk = input.slice(idx, lt);
      const parent = stack.at(-1);
      if (!parent) {
        if (textChunk.trim().length > 0) {
          return { ok: false, reason: 'Unexpected text before <svg> root.' };
        }
      } else {
        parent.children.push(decodeXmlEntities(textChunk));
      }
    }

    if (input.startsWith('<!--', lt)) {
      const endComment = input.indexOf('-->', lt + 4);
      if (endComment === -1) {
        return { ok: false, reason: 'Unterminated XML comment in SVG.' };
      }
      idx = endComment + 3;
      continue;
    }

    if (input.startsWith('<?', lt) || input.startsWith('<!', lt)) {
      return {
        ok: false,
        reason: 'Disallowed XML declaration or processing instruction in SVG.',
      };
    }

    // Closing tag: </tag>
    if (input[lt + 1] === '/') {
      const gt = input.indexOf('>', lt + 2);
      if (gt === -1) {
        return { ok: false, reason: 'Unterminated closing tag in SVG.' };
      }
      const rawCloseName = input.slice(lt + 2, gt).trim();
      const closeLower = (
        rawCloseName.includes(':')
          ? (rawCloseName.split(':').pop() ?? rawCloseName)
          : rawCloseName
      ).toLowerCase();
      const expected = stack.pop();
      if (!expected || expected.tag.toLowerCase() !== closeLower) {
        return {
          ok: false,
          reason: `Mismatched closing tag </${rawCloseName}> in SVG.`,
        };
      }
      idx = gt + 1;
      continue;
    }

    // Opening or self-closing tag
    let cursor = lt + 1;
    while (cursor < len && /[A-Za-z0-9:_-]/.test(input[cursor])) {
      cursor += 1;
    }
    const rawTag = input.slice(lt + 1, cursor);
    if (!rawTag) {
      return { ok: false, reason: 'Malformed XML tag in SVG.' };
    }

    // Check namespace prefix: reject non-svg prefixes like <xhtml:script>
    let tagLocal = rawTag;
    if (rawTag.includes(':')) {
      const parts = rawTag.split(':');
      if (parts.length !== 2 || parts[0].toLowerCase() !== 'svg') {
        return {
          ok: false,
          reason: `Disallowed XML namespace tag <${rawTag}> in SVG.`,
        };
      }
      tagLocal = parts[1];
    }

    const canonicalTag = ALLOWED_SVG_TAGS[tagLocal.toLowerCase()];
    if (!canonicalTag) {
      return {
        ok: false,
        reason: `Disallowed SVG element <${rawTag}>.`,
      };
    }

    nodeCount += 1;
    if (nodeCount > maxNodes) {
      return {
        ok: false,
        reason: `SVG exceeds maximum element count (${maxNodes}).`,
      };
    }
    if (stack.length >= maxDepth) {
      return {
        ok: false,
        reason: `SVG exceeds maximum nesting depth (${maxDepth}).`,
      };
    }
    if (stack.length === 0) {
      if (root !== null) {
        return { ok: false, reason: 'SVG must have a single <svg> root.' };
      }
      if (canonicalTag !== 'svg') {
        return { ok: false, reason: 'Root element must be <svg>.' };
      }
    }

    const attrs = new Map<string, string>();
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      if (cursor >= len) {
        return { ok: false, reason: `Unterminated <${rawTag}> tag in SVG.` };
      }
      if (input[cursor] === '>') {
        cursor += 1;
        break;
      }
      if (input[cursor] === '/' && input[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        break;
      }

      const attrStart = cursor;
      while (cursor < len && /[A-Za-z0-9:_-]/.test(input[cursor])) {
        cursor += 1;
      }
      const rawAttrName = input.slice(attrStart, cursor);
      if (!rawAttrName) {
        return { ok: false, reason: `Malformed attribute in <${rawTag}>.` };
      }
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      if (input[cursor] !== '=') {
        return {
          ok: false,
          reason: `Attribute "${rawAttrName}" in <${rawTag}> requires a quoted value.`,
        };
      }
      cursor += 1;
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      const quote = input[cursor];
      if (quote !== '"' && quote !== "'") {
        return {
          ok: false,
          reason: `Attribute "${rawAttrName}" in <${rawTag}> must be quoted.`,
        };
      }
      cursor += 1;
      const valStart = cursor;
      while (cursor < len && input[cursor] !== quote) {
        cursor += 1;
      }
      if (cursor >= len) {
        return {
          ok: false,
          reason: `Unterminated attribute value for "${rawAttrName}".`,
        };
      }
      const rawAttrValue = input.slice(valStart, cursor);
      cursor += 1;

      const attrLower = rawAttrName.toLowerCase();
      if (attrLower.startsWith('on')) {
        return {
          ok: false,
          reason: `Event handler attribute "${rawAttrName}" is forbidden in SVG.`,
        };
      }
      if (attrLower === 'href' || attrLower === 'xlink:href') {
        return {
          ok: false,
          reason: `Link/reference attribute "${rawAttrName}" is forbidden in SVG.`,
        };
      }
      if (attrLower.startsWith('xmlns:')) {
        // Allow harmless xmlns:xlink declaration on <svg> (dropped on emit), reject others.
        if (
          canonicalTag === 'svg' &&
          attrLower === 'xmlns:xlink' &&
          decodeXmlEntities(rawAttrValue).trim() ===
            'http://www.w3.org/1999/xlink'
        ) {
          continue;
        }
        return {
          ok: false,
          reason: `Disallowed namespace attribute "${rawAttrName}" in SVG.`,
        };
      }

      const decoded = decodeXmlEntities(rawAttrValue);

      // Lift harmless inline style declarations (e.g. Graphviz/Pele) into strict attributes
      // or safe re-serialized style declarations (CSS vars / layout props); reject unsafe CSS.
      if (attrLower === 'style') {
        if (UNSAFE_CSS_OR_URI_RE.test(decoded) || /url\s*\(/i.test(decoded)) {
          return {
            ok: false,
            reason: 'Unsafe CSS expression or url() in SVG style attribute.',
          };
        }
        const retainedStyle: string[] = [];
        const decls = decoded.split(';');
        for (const decl of decls) {
          const trimmed = decl.trim();
          if (!trimmed) continue;
          const colon = trimmed.indexOf(':');
          if (colon === -1) {
            return { ok: false, reason: 'Malformed SVG style declaration.' };
          }
          const rawPropKey = trimmed.slice(0, colon).trim();
          const propKey = rawPropKey.toLowerCase();
          const propVal = trimmed.slice(colon + 1).trim();
          if (
            !propVal ||
            propVal.length > 200 ||
            hasControlChar(propVal, true) ||
            UNSAFE_CSS_OR_URI_RE.test(propVal) ||
            /url\s*\(/i.test(propVal)
          ) {
            return {
              ok: false,
              reason: `Invalid SVG style value for "${rawPropKey}".`,
            };
          }
          if (SAFE_CSS_CUSTOM_PROP_RE.test(rawPropKey)) {
            if (
              !SAFE_CSS_VAR_RE.test(propVal) &&
              !SAFE_CSS_PLAIN_VALUE_RE.test(propVal)
            ) {
              return {
                ok: false,
                reason: `Invalid SVG style value for "${rawPropKey}".`,
              };
            }
            retainedStyle.push(`${rawPropKey}:${propVal}`);
            continue;
          }
          const liftedAttr = SAFE_STYLE_LIFT_PROPS[propKey];
          if (liftedAttr && !SAFE_CSS_VAR_RE.test(propVal)) {
            const validated = validateSafeSvgAttrValue(liftedAttr, propVal);
            if (validated === null) {
              return {
                ok: false,
                reason: `Invalid SVG style value for "${propKey}".`,
              };
            }
            attrs.set(liftedAttr, validated);
            continue;
          }
          if (SAFE_CSS_STYLE_PROPS.has(propKey)) {
            if (
              !SAFE_CSS_VAR_RE.test(propVal) &&
              !SAFE_CSS_PLAIN_VALUE_RE.test(propVal)
            ) {
              return {
                ok: false,
                reason: `Invalid SVG style value for "${propKey}".`,
              };
            }
            retainedStyle.push(`${propKey}:${propVal}`);
            continue;
          }
          return {
            ok: false,
            reason: `Disallowed SVG style property "${propKey}".`,
          };
        }
        if (retainedStyle.length > 0) {
          attrs.set('style', retainedStyle.join(';'));
        }
        continue;
      }

      const canonicalAttr = CANONICAL_SVG_ATTRS[attrLower];
      if (!canonicalAttr) {
        return {
          ok: false,
          reason: `Disallowed SVG attribute "${rawAttrName}" on <${canonicalTag}>.`,
        };
      }
      if (attrs.has(canonicalAttr)) {
        return {
          ok: false,
          reason: `Duplicate SVG attribute "${canonicalAttr}" on <${canonicalTag}>.`,
        };
      }
      const validated = validateSafeSvgAttrValue(canonicalAttr, decoded);
      if (validated === null) {
        return {
          ok: false,
          reason: `Invalid value for SVG attribute "${canonicalAttr}".`,
        };
      }
      attrs.set(canonicalAttr, validated);
    }

    if (canonicalTag === 'svg' && !attrs.has('xmlns')) {
      attrs.set('xmlns', 'http://www.w3.org/2000/svg');
    }

    const node: SvgAstNode = { attrs, children: [], tag: canonicalTag };
    const parent = stack.at(-1);
    if (!parent) {
      root = node;
    } else {
      parent.children.push(node);
    }
    if (!selfClosing) {
      stack.push(node);
    }
    idx = cursor;
  }

  const unclosed = stack.at(-1);
  if (unclosed) {
    return {
      ok: false,
      reason: `Unclosed SVG element <${unclosed.tag}>.`,
    };
  }
  if (!root) {
    return { ok: false, reason: 'No <svg> root element found.' };
  }

  const serialize = (node: SvgAstNode): string => {
    let attrsStr = '';
    for (const [k, v] of node.attrs.entries()) {
      attrsStr += ` ${k}="${escapeXmlAttr(v)}"`;
    }
    if (node.children.length === 0) {
      return `<${node.tag}${attrsStr}/>`;
    }
    let body = '';
    for (const child of node.children) {
      body +=
        typeof child === 'string' ? escapeXmlText(child) : serialize(child);
    }
    return `<${node.tag}${attrsStr}>${body}</${node.tag}>`;
  };

  return { ok: true, svg: serialize(root) };
};

/**
 * Sanitize an SVG string with `sanitizeExplainerSvg` and encode it into a
 * base64 `data:image/svg+xml;base64,...` URL suitable exclusively for `<img src>`.
 */
export const svgToSafeDataUrl = (
  rawSvg: unknown,
  options?: SanitizeExplainerSvgOptions
):
  | Readonly<{ ok: true; svg: string; url: string }>
  | Readonly<{ ok: false; reason: string }> => {
  const sanitized = sanitizeExplainerSvg(rawSvg, options);
  if (!sanitized.ok) return sanitized;
  return {
    ok: true,
    svg: sanitized.svg,
    url: `data:image/svg+xml;base64,${encodeUtf8Base64(sanitized.svg)}`,
  };
};

// Multi-grammar Mermaid safety validator

export type ValidateDiagramSourceResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: string }>;

const MERMAID_DIRECTIVE_RE = /%%\{[\s\S]*?\}%%/;
const MERMAID_CLICK_STMT_RE = /^click\s+[A-Za-z0-9_.:-]+\b/i;
const MERMAID_DANGEROUS_HTML_RE =
  /<\s*(?:script|iframe|foreignobject|object|embed|svg|img|link|meta|style|form|input|button)\b/i;
const MERMAID_EVENT_ATTR_RE = /\bon[a-z]{2,20}\s*=/i;
const MERMAID_UNSAFE_URI_RE =
  /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|image\/svg\+xml)/i;
const MERMAID_UNSAFE_STYLE_RE =
  /^(?:style|classDef|linkStyle)\b.*(?:url\s*\(|@import|expression\s*\(|\\)/i;

/**
 * Validate diagram source (Mermaid of any grammar, or raw SVG) against script
 * sinks, Mermaid directives (`%%{init:...}%%`), statement-level `click`
 * directives, unsafe URIs, and embedded HTML tags without breaking legitimate
 * node labels such as `A[Click here]` or non-flowchart grammars (`sequenceDiagram`).
 */
export const validateExplainerDiagramSource = (
  source: unknown,
  kind: 'auto' | 'mermaid' | 'svg' = 'auto'
): ValidateDiagramSourceResult => {
  if (typeof source !== 'string') {
    return { ok: false, reason: 'Diagram source must be a string.' };
  }
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    return { ok: true };
  }
  if (hasControlChar(source, true) || LONE_SURROGATE_RE.test(source)) {
    return {
      ok: false,
      reason: 'Diagram source contains disallowed control characters.',
    };
  }
  if (
    new TextEncoder().encode(source).byteLength > MAX_EXPLAINER_DIAGRAM_BYTES
  ) {
    return {
      ok: false,
      reason: `Diagram source exceeds ${MAX_EXPLAINER_DIAGRAM_BYTES} bytes.`,
    };
  }

  const looksLikeSvg =
    kind === 'svg' ||
    (kind === 'auto' &&
      (trimmed.startsWith('<svg') ||
        trimmed.startsWith('<?xml') ||
        trimmed.startsWith('<!DOCTYPE')));

  if (looksLikeSvg) {
    const res = sanitizeExplainerSvg(source);
    return res.ok ? { ok: true } : res;
  }

  const lines = source.split(/\r?\n/);
  if (lines.length > MAX_EXPLAINER_DIAGRAM_LINES) {
    return {
      ok: false,
      reason: `Diagram source exceeds ${MAX_EXPLAINER_DIAGRAM_LINES} lines.`,
    };
  }
  if (MERMAID_DIRECTIVE_RE.test(source)) {
    return {
      ok: false,
      reason: 'Mermaid %%{...}%% init directives are disallowed.',
    };
  }
  if (MERMAID_DANGEROUS_HTML_RE.test(source)) {
    return {
      ok: false,
      reason: 'Embedded HTML/script tags are disallowed in diagram source.',
    };
  }
  if (MERMAID_EVENT_ATTR_RE.test(source)) {
    return {
      ok: false,
      reason:
        'Inline event handler attributes are disallowed in diagram source.',
    };
  }
  if (MERMAID_UNSAFE_URI_RE.test(source)) {
    return {
      ok: false,
      reason: 'Unsafe URI scheme is disallowed in diagram source.',
    };
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    const statements = splitMermaidStatements(line);
    for (const stmt of statements) {
      const s = stmt.trim();
      if (!s) continue;
      if (MERMAID_CLICK_STMT_RE.test(s)) {
        return {
          ok: false,
          reason: 'Mermaid click directives are disallowed.',
        };
      }
      if (MERMAID_UNSAFE_STYLE_RE.test(s)) {
        return {
          ok: false,
          reason: 'Unsafe CSS expression or url() in Mermaid style directive.',
        };
      }
    }
  }

  return { ok: true };
};

const splitMermaidStatements = (line: string): string[] => {
  const out: string[] = [];
  let current = '';
  let inDouble = false;
  let bracketDepth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inDouble) {
      if (ch === '[' || ch === '(' || ch === '{') bracketDepth += 1;
      else if (ch === ']' || ch === ')' || ch === '}') {
        bracketDepth = Math.max(0, bracketDepth - 1);
      } else if (ch === ';' && bracketDepth === 0) {
        out.push(current);
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.length > 0) out.push(current);
  return out;
};

// Deterministic Mermaid Flowchart AST, Status Tinting, Sync SVG Renderer & Board Sync

export type MermaidFlowDirection = 'BT' | 'LR' | 'RL' | 'TB' | 'TD';
export type MermaidNodeShape = 'diamond' | 'pill' | 'rect' | 'round';
export type MermaidEdgeStyle = 'dashed' | 'solid' | 'thick';

export type MermaidFlowNode = Readonly<{
  className?: string;
  id: string;
  label: string;
  shape: MermaidNodeShape;
}>;

export type MermaidFlowEdge = Readonly<{
  from: string;
  label?: string;
  style: MermaidEdgeStyle;
  to: string;
}>;

export type MermaidWalkthroughStep = Readonly<{
  caption: string;
  index: number;
  nodeIds: readonly string[];
  title: string;
}>;

export type MermaidFlowchartAst = Readonly<{
  classDefs: Readonly<Record<string, string>>;
  direction: MermaidFlowDirection;
  edges: readonly MermaidFlowEdge[];
  nodes: readonly MermaidFlowNode[];
  steps: readonly MermaidWalkthroughStep[];
}>;

const HEADER_RE = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i;
const STEP_COMMENT_RE = /^%%\s*step(?:\s*\d+)?\s*:\s*(.+)$/i;
const CLASS_DEF_RE = /^classDef\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/;
const CLASS_ASSIGN_RE =
  /^class\s+([A-Za-z0-9_,-]+)\s+([A-Za-z_][A-Za-z0-9_-]*)$/;
const EDGE_OP_RE =
  /^(.+?)\s*(?:-->\|([^|]+)\||-\.->\|([^|]+)\||==>\|([^|]+)\||--\s+([^->]+?)\s+-->|-->|-\.->|==>)\s*(.+)$/;

const parseNodeToken = (
  rawToken: string
): Readonly<{
  className?: string;
  id: string;
  label?: string;
  shape?: MermaidNodeShape;
}> | null => {
  let token = rawToken.trim();
  if (!token) return null;

  let className: string | undefined;
  const classMatch = token.match(/:::([A-Za-z_][A-Za-z0-9_-]*)$/);
  if (classMatch) {
    className = classMatch[1];
    token = token.slice(0, classMatch.index).trim();
  }

  const idMatch = token.match(/^([A-Za-z_][A-Za-z0-9_-]*)(.*)$/);
  if (!idMatch) return null;
  const id = idMatch[1];
  const rest = idMatch[2].trim();

  if (!rest) {
    return { ...(className ? { className } : {}), id };
  }

  const unquote = (s: string) => {
    const t = s.trim();
    if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
      return t.slice(1, -1);
    }
    return t;
  };

  if (rest.startsWith('([') && rest.endsWith('])')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(2, -2)),
      shape: 'pill',
    };
  }
  if (rest.startsWith('((') && rest.endsWith('))')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(2, -2)),
      shape: 'pill',
    };
  }
  if (rest.startsWith('[') && rest.endsWith(']')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'rect',
    };
  }
  if (rest.startsWith('(') && rest.endsWith(')')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'round',
    };
  }
  if (rest.startsWith('{') && rest.endsWith('}')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'diamond',
    };
  }
  return { ...(className ? { className } : {}), id };
};

export const parseMermaidFlowchart = (
  source: string
): MermaidFlowchartAst | null => {
  const check = validateExplainerDiagramSource(source, 'mermaid');
  if (!check.ok) return null;

  const lines = source.split(/\r?\n/);
  let direction: MermaidFlowDirection | null = null;
  const nodeOrder: string[] = [];
  const nodeMap = new Map<
    string,
    { className?: string; id: string; label: string; shape: MermaidNodeShape }
  >();
  const edges: MermaidFlowEdge[] = [];
  const classDefs: Record<string, string> = Object.create(null);
  const steps: MermaidWalkthroughStep[] = [];

  const ensureNode = (
    parsed: Readonly<{
      className?: string;
      id: string;
      label?: string;
      shape?: MermaidNodeShape;
    }>
  ) => {
    const existing = nodeMap.get(parsed.id);
    if (existing) {
      if (parsed.label !== undefined) existing.label = parsed.label;
      if (parsed.shape !== undefined) existing.shape = parsed.shape;
      if (parsed.className !== undefined) existing.className = parsed.className;
      return;
    }
    nodeOrder.push(parsed.id);
    nodeMap.set(parsed.id, {
      ...(parsed.className ? { className: parsed.className } : {}),
      id: parsed.id,
      label: parsed.label ?? parsed.id,
      shape: parsed.shape ?? 'rect',
    });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const stepMatch = trimmed.match(STEP_COMMENT_RE);
    if (stepMatch) {
      const payload = stepMatch[1].trim();
      const segments = payload.split('|').map((s) => s.trim());
      if (segments.length >= 3 && /^nodes\s*:/i.test(segments[1])) {
        const nodeIds = segments[1]
          .replace(/^nodes\s*:/i, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        steps.push({
          caption: segments.slice(2).join(' | '),
          index: steps.length,
          nodeIds,
          title: segments[0],
        });
      } else if (segments.length === 2 && /^nodes\s*:/i.test(segments[0])) {
        const nodeIds = segments[0]
          .replace(/^nodes\s*:/i, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        steps.push({
          caption: segments[1],
          index: steps.length,
          nodeIds,
          title: `Step ${steps.length + 1}`,
        });
      } else {
        steps.push({
          caption: payload,
          index: steps.length,
          nodeIds: [],
          title: `Step ${steps.length + 1}`,
        });
      }
      continue;
    }

    if (trimmed.startsWith('%%')) continue;

    if (!direction) {
      const headerMatch = trimmed.match(HEADER_RE);
      if (headerMatch) {
        direction = headerMatch[1].toUpperCase() as MermaidFlowDirection;
        continue;
      }
      return null;
    }

    for (const stmt of splitMermaidStatements(trimmed)) {
      const s = stmt.trim();
      if (!s || s === 'end' || s.startsWith('subgraph ')) continue;

      const classDefMatch = s.match(CLASS_DEF_RE);
      if (classDefMatch) {
        const cls = classDefMatch[1];
        if (!FORBIDDEN_KEYS.has(cls)) {
          classDefs[cls] = classDefMatch[2].trim();
        }
        continue;
      }

      const classAssignMatch = s.match(CLASS_ASSIGN_RE);
      if (classAssignMatch) {
        const targetIds = classAssignMatch[1]
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        const cls = classAssignMatch[2];
        for (const id of targetIds) {
          const existing = nodeMap.get(id);
          if (existing) {
            existing.className = cls;
          } else {
            ensureNode({ className: cls, id });
          }
        }
        continue;
      }

      const edgeMatch = s.match(EDGE_OP_RE);
      if (edgeMatch) {
        const fromParsed = parseNodeToken(edgeMatch[1]);
        const toParsed = parseNodeToken(edgeMatch[6]);
        if (fromParsed && toParsed) {
          ensureNode(fromParsed);
          ensureNode(toParsed);
          const edgeLabel = (
            edgeMatch[2] ??
            edgeMatch[3] ??
            edgeMatch[4] ??
            edgeMatch[5]
          )?.trim();
          const style: MermaidEdgeStyle = s.includes('-.->')
            ? 'dashed'
            : s.includes('==>')
              ? 'thick'
              : 'solid';
          edges.push({
            from: fromParsed.id,
            ...(edgeLabel ? { label: edgeLabel } : {}),
            style,
            to: toParsed.id,
          });
          continue;
        }
      }

      const singleNode = parseNodeToken(s);
      if (singleNode) {
        ensureNode(singleNode);
      }
    }
  }

  if (!direction) return null;

  return {
    classDefs,
    direction,
    edges,
    nodes: nodeOrder.flatMap((id) => {
      const node = nodeMap.get(id);
      return node ? [node] : [];
    }),
    steps,
  };
};

const formatMermaidNode = (node: MermaidFlowNode): string => {
  const safeLabel = node.label.replaceAll('"', "'").replaceAll('\n', ' ');
  switch (node.shape) {
    case 'diamond': {
      return `${node.id}{"${safeLabel}"}`;
    }
    case 'pill': {
      return `${node.id}(["${safeLabel}"])`;
    }
    case 'round': {
      return `${node.id}("${safeLabel}")`;
    }
    default: {
      return `${node.id}["${safeLabel}"]`;
    }
  }
};

export const serializeMermaidFlowchart = (ast: MermaidFlowchartAst): string => {
  const lines: string[] = [`flowchart ${ast.direction}`];
  for (const step of ast.steps) {
    lines.push(
      `  %% step: ${step.title} | nodes: ${step.nodeIds.join(',')} | ${step.caption}`
    );
  }
  for (const node of ast.nodes) {
    lines.push(`  ${formatMermaidNode(node)}`);
  }
  for (const edge of ast.edges) {
    const arrow =
      edge.style === 'dashed' ? '-.->' : edge.style === 'thick' ? '==>' : '-->';
    if (edge.label) {
      const safeEdgeLabel = edge.label
        .replaceAll('|', '/')
        .replaceAll('\n', ' ');
      lines.push(`  ${edge.from} ${arrow}|${safeEdgeLabel}| ${edge.to}`);
    } else {
      lines.push(`  ${edge.from} ${arrow} ${edge.to}`);
    }
  }
  for (const [cls, spec] of Object.entries(ast.classDefs)) {
    lines.push(`  classDef ${cls} ${spec}`);
  }
  const byClass = new Map<string, string[]>();
  for (const node of ast.nodes) {
    if (!node.className) continue;
    const list = byClass.get(node.className) ?? [];
    list.push(node.id);
    byClass.set(node.className, list);
  }
  for (const [cls, ids] of byClass.entries()) {
    lines.push(`  class ${ids.join(',')} ${cls}`);
  }
  return lines.join('\n');
};

export type ExplainerStatusTone = 'default' | 'error' | 'info' | 'ok' | 'warn';

export const normalizeExplainerStatusTone = (
  rawStatus: unknown
): ExplainerStatusTone => {
  if (typeof rawStatus !== 'string') return 'default';
  const s = rawStatus.trim().toLowerCase();
  if (
    s === 'ok' ||
    s === 'healthy' ||
    s === 'done' ||
    s === 'pass' ||
    s === 'passed' ||
    s === 'live' ||
    s === 'green' ||
    s === 'ready'
  ) {
    return 'ok';
  }
  if (
    s === 'warn' ||
    s === 'warning' ||
    s === 'degraded' ||
    s === 'in_progress' ||
    s === 'in progress' ||
    s === 'amber' ||
    s === 'pending'
  ) {
    return 'warn';
  }
  if (
    s === 'error' ||
    s === 'critical' ||
    s === 'blocked' ||
    s === 'failed' ||
    s === 'down' ||
    s === 'red'
  ) {
    return 'error';
  }
  if (s === 'info' || s === 'active' || s === 'blue' || s === 'running') {
    return 'info';
  }
  return 'default';
};

const STATUS_CLASS_DEFS: Readonly<
  Record<Exclude<ExplainerStatusTone, 'default'>, string>
> = {
  error: 'fill:#fef2f2,stroke:#dc2626,color:#991b1b',
  info: 'fill:#eff6ff,stroke:#2563eb,color:#1e40af',
  ok: 'fill:#ecfdf5,stroke:#059669,color:#065f46',
  warn: 'fill:#fffbeb,stroke:#d97706,color:#92400e',
};

/**
 * Apply status tones from a Plate `Records` table (`{ [nodeId]: statusString }`)
 * onto a Mermaid flowchart source by setting `classDef` and `class` assignments.
 */
export const applyRecordsStatusToMermaid = (
  source: string,
  nodeStatuses: Readonly<Record<string, unknown>>
): string => {
  const ast = parseMermaidFlowchart(source);
  if (!ast) return source;

  const nextClassDefs: Record<string, string> = { ...ast.classDefs };
  const nextNodes = ast.nodes.map((node) => {
    const raw = Object.hasOwn(nodeStatuses, node.id)
      ? nodeStatuses[node.id]
      : Object.hasOwn(nodeStatuses, node.label)
        ? nodeStatuses[node.label]
        : undefined;
    if (raw === undefined) return node;
    const tone = normalizeExplainerStatusTone(raw);
    if (tone === 'default') return node;
    const cls = `status_${tone}`;
    nextClassDefs[cls] = STATUS_CLASS_DEFS[tone];
    return { ...node, className: cls };
  });

  return serializeMermaidFlowchart({
    ...ast,
    classDefs: nextClassDefs,
    nodes: nextNodes,
  });
};

const TONE_PALETTE_LIGHT: Readonly<
  Record<
    ExplainerStatusTone,
    Readonly<{ fill: string; stroke: string; text: string }>
  >
> = {
  default: { fill: '#f8fafc', stroke: '#cbd5e1', text: '#0f172a' },
  error: { fill: '#fef2f2', stroke: '#dc2626', text: '#991b1b' },
  info: { fill: '#eff6ff', stroke: '#2563eb', text: '#1e40af' },
  ok: { fill: '#ecfdf5', stroke: '#059669', text: '#065f46' },
  warn: { fill: '#fffbeb', stroke: '#d97706', text: '#92400e' },
};

const TONE_PALETTE_DARK: Readonly<
  Record<
    ExplainerStatusTone,
    Readonly<{ fill: string; stroke: string; text: string }>
  >
> = {
  default: { fill: '#1e293b', stroke: '#475569', text: '#f8fafc' },
  error: { fill: '#450a0a', stroke: '#ef4444', text: '#fecaca' },
  info: { fill: '#172554', stroke: '#3b82f6', text: '#bfdbfe' },
  ok: { fill: '#064e3b', stroke: '#10b981', text: '#a7f3d0' },
  warn: { fill: '#451a03', stroke: '#f59e0b', text: '#fde68a' },
};

const resolveNodeTone = (
  node: MermaidFlowNode,
  nodeStatuses?: Readonly<Record<string, unknown>>
): ExplainerStatusTone => {
  if (nodeStatuses) {
    const raw = Object.hasOwn(nodeStatuses, node.id)
      ? nodeStatuses[node.id]
      : Object.hasOwn(nodeStatuses, node.label)
        ? nodeStatuses[node.label]
        : undefined;
    if (raw !== undefined) {
      const tone = normalizeExplainerStatusTone(raw);
      if (tone !== 'default') return tone;
    }
  }
  if (node.className) {
    const stripped = node.className.replace(/^status_/, '');
    const tone = normalizeExplainerStatusTone(stripped);
    if (tone !== 'default') return tone;
  }
  return 'default';
};

export type RenderMermaidFlowchartSvgOptions = Readonly<{
  activeStep?: number | null;
  nodeStatuses?: Readonly<Record<string, unknown>>;
  theme?: 'dark' | 'light';
}>;

/**
 * Pure, synchronous, zero-dependency Mermaid flowchart renderer emitting
 * canonical allowlisted SVG with layered DAG layout, status tinting, and
 * active walkthrough step highlighting. Safe for live React, zero-JS RSC,
 * `CodeBlockDiagramStatic`, and `@plate-pro/deck`.
 */
export const renderMermaidFlowchartSvg = (
  source: string,
  options?: RenderMermaidFlowchartSvgOptions
):
  | Readonly<{
      activeStepInfo: MermaidWalkthroughStep | null;
      ast: MermaidFlowchartAst;
      ok: true;
      svg: string;
      url: string;
    }>
  | Readonly<{ ok: false; reason: string }> => {
  const check = validateExplainerDiagramSource(source, 'mermaid');
  if (!check.ok) return check;
  const ast = parseMermaidFlowchart(source);
  if (!ast || ast.nodes.length === 0) {
    return {
      ok: false,
      reason: 'Diagram source is not a supported Mermaid flowchart.',
    };
  }

  const horizontal = ast.direction === 'LR' || ast.direction === 'RL';
  const reversed = ast.direction === 'RL' || ast.direction === 'BT';
  const dark = options?.theme === 'dark';
  const palette = dark ? TONE_PALETTE_DARK : TONE_PALETTE_LIGHT;

  // Compute topological layers (BFS longest path with cycle guard)
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of ast.nodes) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of ast.edges) {
    outgoing.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const layerByNode = new Map<string, number>();
  const queue: string[] = [];
  for (const node of ast.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      layerByNode.set(node.id, 0);
      queue.push(node.id);
    }
  }
  if (queue.length === 0) {
    layerByNode.set(ast.nodes[0].id, 0);
    queue.push(ast.nodes[0].id);
  }

  let visitedOps = 0;
  const maxOps = ast.nodes.length * (ast.edges.length + 2) + 32;
  while (queue.length > 0 && visitedOps < maxOps) {
    visitedOps += 1;
    const current = queue.shift();
    if (current === undefined) break;
    const currentLayer = layerByNode.get(current) ?? 0;
    for (const next of outgoing.get(current) ?? []) {
      const nextLayer = Math.min(ast.nodes.length, currentLayer + 1);
      if ((layerByNode.get(next) ?? -1) < nextLayer) {
        layerByNode.set(next, nextLayer);
        queue.push(next);
      }
    }
  }

  let maxLayer = 0;
  for (const node of ast.nodes) {
    const l = layerByNode.get(node.id) ?? 0;
    if (!layerByNode.has(node.id)) layerByNode.set(node.id, 0);
    if (l > maxLayer) maxLayer = l;
  }

  const layers: MermaidFlowNode[][] = Array.from(
    { length: maxLayer + 1 },
    () => []
  );
  for (const node of ast.nodes) {
    const rawLayer = layerByNode.get(node.id) ?? 0;
    const targetLayer = reversed ? maxLayer - rawLayer : rawLayer;
    layers[targetLayer].push(node);
  }

  const nodeW = 156;
  const nodeH = 52;
  const gapX = horizontal ? 76 : 44;
  const gapY = horizontal ? 36 : 64;
  const pad = 28;

  const maxPerLayer = Math.max(1, ...layers.map((l) => l.length));
  const totalWidth = horizontal
    ? pad * 2 + layers.length * nodeW + Math.max(0, layers.length - 1) * gapX
    : pad * 2 + maxPerLayer * nodeW + Math.max(0, maxPerLayer - 1) * gapX;
  const totalHeight = horizontal
    ? pad * 2 + maxPerLayer * nodeH + Math.max(0, maxPerLayer - 1) * gapY
    : pad * 2 + layers.length * nodeH + Math.max(0, layers.length - 1) * gapY;

  const boxById = new Map<
    string,
    Readonly<{
      cx: number;
      cy: number;
      h: number;
      w: number;
      x: number;
      y: number;
    }>
  >();

  for (let l = 0; l < layers.length; l += 1) {
    const group = layers[l];
    if (horizontal) {
      const groupHeight =
        group.length * nodeH + Math.max(0, group.length - 1) * gapY;
      const startY = (totalHeight - groupHeight) / 2;
      const x = pad + l * (nodeW + gapX);
      for (let i = 0; i < group.length; i += 1) {
        const y = startY + i * (nodeH + gapY);
        boxById.set(group[i].id, {
          cx: x + nodeW / 2,
          cy: y + nodeH / 2,
          h: nodeH,
          w: nodeW,
          x,
          y,
        });
      }
    } else {
      const groupWidth =
        group.length * nodeW + Math.max(0, group.length - 1) * gapX;
      const startX = (totalWidth - groupWidth) / 2;
      const y = pad + l * (nodeH + gapY);
      for (let i = 0; i < group.length; i += 1) {
        const x = startX + i * (nodeW + gapX);
        boxById.set(group[i].id, {
          cx: x + nodeW / 2,
          cy: y + nodeH / 2,
          h: nodeH,
          w: nodeW,
          x,
          y,
        });
      }
    }
  }

  const activeStepIdx =
    typeof options?.activeStep === 'number' &&
    Number.isInteger(options.activeStep) &&
    options.activeStep >= 0 &&
    options.activeStep < ast.steps.length
      ? options.activeStep
      : null;
  const activeStepInfo =
    activeStepIdx !== null ? ast.steps[activeStepIdx] : null;
  const highlightedIds =
    activeStepInfo && activeStepInfo.nodeIds.length > 0
      ? new Set(activeStepInfo.nodeIds)
      : null;

  const edgeColor = dark ? '#64748b' : '#94a3b8';
  const activeEdgeColor = dark ? '#38bdf8' : '#2563eb';
  const bgColor = dark ? '#0f172a' : '#ffffff';
  const labelBg = dark ? '#1e293b' : '#ffffff';
  const labelFg = dark ? '#cbd5e1' : '#475569';

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="${totalWidth}" height="${totalHeight}" role="img" aria-label="Interactive flowchart diagram">`,
    `<defs>`,
    `<marker id="exp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${edgeColor}"/></marker>`,
    `<marker id="exp-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="${activeEdgeColor}"/></marker>`,
    `</defs>`,
    `<rect x="0" y="0" width="${totalWidth}" height="${totalHeight}" rx="10" fill="${bgColor}"/>`,
  ];

  // Edges
  for (const edge of ast.edges) {
    const fromBox = boxById.get(edge.from);
    const toBox = boxById.get(edge.to);
    if (!fromBox || !toBox) continue;

    const isHighlighted =
      highlightedIds !== null &&
      (highlightedIds.has(edge.from) || highlightedIds.has(edge.to));
    const opacity = highlightedIds === null || isHighlighted ? '1' : '0.32';
    const stroke = isHighlighted ? activeEdgeColor : edgeColor;
    const marker = isHighlighted ? 'url(#exp-arrow-active)' : 'url(#exp-arrow)';
    const strokeWidth =
      edge.style === 'thick' ? '2.5' : isHighlighted ? '2' : '1.5';
    const dashAttr = edge.style === 'dashed' ? ' stroke-dasharray="5 4"' : '';

    let x1 = fromBox.cx;
    let y1 = fromBox.cy;
    let x2 = toBox.cx;
    let y2 = toBox.cy;

    if (horizontal) {
      if (toBox.cx >= fromBox.cx) {
        x1 = fromBox.x + fromBox.w;
        x2 = toBox.x;
      } else {
        x1 = fromBox.x;
        x2 = toBox.x + toBox.w;
      }
    } else if (toBox.cy >= fromBox.cy) {
      y1 = fromBox.y + fromBox.h;
      y2 = toBox.y;
    } else {
      y1 = fromBox.y;
      y2 = toBox.y + toBox.h;
    }

    const midX = Math.round((x1 + x2) / 2);
    const midY = Math.round((y1 + y2) / 2);
    const pathD = horizontal
      ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;

    parts.push(
      `<g opacity="${opacity}"><path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashAttr} marker-end="${marker}"/>`
    );
    if (edge.label) {
      const clipped =
        edge.label.length > 22 ? `${edge.label.slice(0, 21)}…` : edge.label;
      const badgeW = Math.max(36, clipped.length * 6.5 + 12);
      parts.push(
        `<rect x="${Math.round(midX - badgeW / 2)}" y="${Math.round(midY - 10)}" width="${Math.round(badgeW)}" height="20" rx="6" fill="${labelBg}" stroke="${stroke}" stroke-width="0.75"/>`,
        `<text x="${midX}" y="${midY + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" font-weight="500" fill="${labelFg}">${escapeXmlText(clipped)}</text>`
      );
    }
    parts.push(`</g>`);
  }

  // Nodes
  for (const node of ast.nodes) {
    const box = boxById.get(node.id);
    if (!box) continue;
    const tone = resolveNodeTone(node, options?.nodeStatuses);
    const colors = palette[tone];
    const isHighlighted =
      highlightedIds !== null && highlightedIds.has(node.id);
    const opacity = highlightedIds === null || isHighlighted ? '1' : '0.38';
    const stroke = isHighlighted ? activeEdgeColor : colors.stroke;
    const strokeWidth = isHighlighted ? '2.5' : '1.5';
    const rx =
      node.shape === 'pill' ? '26' : node.shape === 'round' ? '14' : '8';
    const clippedLabel =
      node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label;

    parts.push(
      `<g data-node-id="${escapeXmlAttr(node.id)}" opacity="${opacity}">`
    );
    if (node.shape === 'diamond') {
      const pts = `${box.cx},${box.y} ${box.x + box.w},${box.cy} ${box.cx},${box.y + box.h} ${box.x},${box.cy}`;
      parts.push(
        `<polygon points="${pts}" fill="${colors.fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
      );
    } else {
      parts.push(
        `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${rx}" fill="${colors.fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`
      );
    }
    parts.push(
      `<text x="${box.cx}" y="${box.cy + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="${colors.text}">${escapeXmlText(clippedLabel)}</text>`,
      `</g>`
    );
  }

  parts.push(`</svg>`);
  const svg = parts.join('');
  const safe = svgToSafeDataUrl(svg);
  if (!safe.ok) return safe;

  return {
    activeStepInfo,
    ast,
    ok: true,
    svg: safe.svg,
    url: safe.url,
  };
};

// Deterministic FNV-1a 32-bit hash for idempotent Board shape IDs
const fnv1aHex = (input: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

export const deriveBoardExplainerShapeId = (
  boardId: string,
  kind: 'arrow' | 'node',
  key: string
): string => `exp_${kind}_${fnv1aHex(`${boardId}:${kind}:${key}`)}`;

export type ExplainerBoardShapeLike = Readonly<{
  endShapeId?: string;
  height?: number;
  kind: 'arrow' | 'geo';
  label: string;
  shapeId: string;
  startShapeId?: string;
  tone?: ExplainerStatusTone;
  width?: number;
  x: number;
  y: number;
}>;

export type ExplainerBoardSyncPlan = Readonly<{
  arrows: ReadonlyArray<
    Readonly<{
      endShapeId: string;
      fromNodeId: string;
      label?: string;
      shapeId: string;
      startShapeId: string;
      toNodeId: string;
    }>
  >;
  mapping: Readonly<Record<string, string>>;
  nodes: ReadonlyArray<
    Readonly<{
      height: number;
      label: string;
      mermaidId: string;
      preservedPosition: boolean;
      shapeId: string;
      tone: ExplainerStatusTone;
      width: number;
      x: number;
      y: number;
    }>
  >;
}>;

/**
 * Compute an idempotent Mermaid flowchart -> Plate Board sync plan.
 * Derives deterministic shape IDs from `(boardId, mermaidId)` and preserves
 * existing user-moved positions/sizes while updating labels and status tones.
 */
export const syncMermaidToBoardGraph = (
  source: string,
  existingShapes: readonly ExplainerBoardShapeLike[],
  options: Readonly<{
    boardId: string;
    existingMapping?: Readonly<Record<string, string>>;
    nodeStatuses?: Readonly<Record<string, unknown>>;
  }>
): ExplainerBoardSyncPlan | null => {
  const ast = parseMermaidFlowchart(source);
  if (!ast) return null;

  const existingById = new Map<string, ExplainerBoardShapeLike>();
  for (const shape of existingShapes) {
    existingById.set(shape.shapeId, shape);
  }

  const mapping: Record<string, string> = Object.create(null);
  const horizontal = ast.direction === 'LR' || ast.direction === 'RL';

  const nodes = ast.nodes.map((node, index) => {
    const mappedId =
      options.existingMapping && Object.hasOwn(options.existingMapping, node.id)
        ? options.existingMapping[node.id]
        : undefined;
    const shapeId =
      mappedId && existingById.has(mappedId)
        ? mappedId
        : deriveBoardExplainerShapeId(options.boardId, 'node', node.id);
    mapping[node.id] = shapeId;

    const existing = existingById.get(shapeId);
    const defaultX = horizontal ? 80 + index * 220 : 120 + (index % 3) * 220;
    const defaultY = horizontal
      ? 120 + (index % 2) * 120
      : 80 + Math.floor(index / 3) * 130;

    return {
      height: existing?.height ?? 68,
      label: node.label,
      mermaidId: node.id,
      preservedPosition: existing !== undefined,
      shapeId,
      tone: resolveNodeTone(node, options.nodeStatuses),
      width: existing?.width ?? 168,
      x: existing?.x ?? defaultX,
      y: existing?.y ?? defaultY,
    };
  });

  const arrows = ast.edges
    .filter(
      (edge) =>
        Object.hasOwn(mapping, edge.from) && Object.hasOwn(mapping, edge.to)
    )
    .map((edge, idx) => ({
      endShapeId: mapping[edge.to],
      fromNodeId: edge.from,
      ...(edge.label ? { label: edge.label } : {}),
      shapeId: deriveBoardExplainerShapeId(
        options.boardId,
        'arrow',
        `${edge.from}->${edge.to}:${idx}`
      ),
      startShapeId: mapping[edge.from],
      toNodeId: edge.to,
    }));

  return { arrows, mapping, nodes };
};

/**
 * Project Plate Board geo shapes and bound arrows back into deterministic
 * Mermaid flowchart source, preserving existing `%% step:` walkthrough captions
 * and Mermaid node IDs when a mapping or base source is provided.
 */
export const syncBoardGraphToMermaid = (
  shapes: readonly ExplainerBoardShapeLike[],
  options?: Readonly<{
    baseSource?: string;
    direction?: MermaidFlowDirection;
    mapping?: Readonly<Record<string, string>>;
  }>
): string => {
  const baseAst = options?.baseSource
    ? parseMermaidFlowchart(options.baseSource)
    : null;
  const direction = options?.direction ?? baseAst?.direction ?? 'LR';

  const reverseMap = new Map<string, string>();
  if (options?.mapping) {
    for (const [mermaidId, shapeId] of Object.entries(options.mapping)) {
      reverseMap.set(shapeId, mermaidId);
    }
  }

  const geoShapes = shapes.filter((s) => s.kind === 'geo');
  const arrowShapes = shapes.filter((s) => s.kind === 'arrow');

  const idByShapeId = new Map<string, string>();
  const usedIds = new Set<string>();
  const nodes: MermaidFlowNode[] = [];
  const classDefs: Record<string, string> = baseAst
    ? { ...baseAst.classDefs }
    : Object.create(null);

  for (let i = 0; i < geoShapes.length; i += 1) {
    const shape = geoShapes[i];
    const mapped = reverseMap.get(shape.shapeId);
    let candidate =
      mapped && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(mapped) ? mapped : `N${i + 1}`;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${mapped ?? `N${i + 1}`}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    idByShapeId.set(shape.shapeId, candidate);

    const tone = shape.tone ?? 'default';
    let className: string | undefined;
    if (tone !== 'default') {
      className = `status_${tone}`;
      classDefs[className] = STATUS_CLASS_DEFS[tone];
    }

    nodes.push({
      ...(className ? { className } : {}),
      id: candidate,
      label: shape.label.trim() || candidate,
      shape: 'rect',
    });
  }

  const edges: MermaidFlowEdge[] = [];
  for (const arrow of arrowShapes) {
    if (!arrow.startShapeId || !arrow.endShapeId) continue;
    const from = idByShapeId.get(arrow.startShapeId);
    const to = idByShapeId.get(arrow.endShapeId);
    if (!from || !to) continue;
    edges.push({
      from,
      ...(arrow.label.trim() ? { label: arrow.label.trim() } : {}),
      style: 'solid',
      to,
    });
  }

  return serializeMermaidFlowchart({
    classDefs,
    direction,
    edges,
    nodes,
    steps: baseAst?.steps ?? [],
  });
};

// Unified ID-first $record Binding Contract, Resolver & Sensitivity Matrix

export type ExplainerChartType = 'area' | 'bar' | 'line' | 'pie';
export type ExplainerSummaryOp = 'avg' | 'count' | 'max' | 'min' | 'sum';

export type LiveBlockExplainerBinding =
  | Readonly<{
      column?: string;
      columnId?: string;
      kind: 'cell';
      precision?: number;
      row?: number;
      rowId?: string;
      sheet?: string;
      statePath: string;
      tableId?: string;
      writable?: boolean;
    }>
  | Readonly<{
      column?: string;
      columnId?: string;
      kind: 'summary';
      op: ExplainerSummaryOp;
      sheet?: string;
      statePath: string;
      tableId?: string;
    }>
  | Readonly<{
      chartType?: ExplainerChartType;
      kind: 'chart';
      labelColumn: string;
      sheet?: string;
      statePath: string;
      tableId?: string;
      title?: string;
      valueColumn: string;
    }>
  | Readonly<{
      idColumn: string;
      kind: 'diagramStatus';
      sheet?: string;
      statePath: string;
      statusColumn: string;
      tableId?: string;
    }>;

const SAFE_STATE_PATH_RE = /^\/[A-Za-z0-9_~-]+(?:\/[A-Za-z0-9_~-]+){0,11}$/;

const isSafeBindingPath = (raw: unknown): raw is string => {
  if (typeof raw !== 'string' || !SAFE_STATE_PATH_RE.test(raw)) return false;
  for (const seg of raw.slice(1).split('/')) {
    if (!seg || FORBIDDEN_KEYS.has(seg) || seg.startsWith('$')) return false;
  }
  return true;
};

const cleanOptString = (value: unknown, maxLen = 128): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen || hasControlChar(trimmed)) {
    return undefined;
  }
  return trimmed;
};

export const sanitizeExplainerBindings = (
  raw: unknown
): readonly LiveBlockExplainerBinding[] => {
  if (!Array.isArray(raw)) return [];
  const out: LiveBlockExplainerBinding[] = [];

  for (const item of raw) {
    if (out.length >= MAX_EXPLAINER_BINDINGS) break;
    if (!isPlainRecord(item)) continue;
    if (!isSafeBindingPath(item.statePath)) continue;

    const tableId = cleanOptString(item.tableId);
    const sheet = cleanOptString(item.sheet);
    if (!tableId && !sheet) continue;

    if (item.kind === 'cell') {
      const column = cleanOptString(item.column);
      const columnId = cleanOptString(item.columnId);
      const rowId = cleanOptString(item.rowId);
      const row =
        typeof item.row === 'number' &&
        Number.isInteger(item.row) &&
        item.row >= 0 &&
        item.row <= 500
          ? item.row
          : undefined;
      if ((!column && !columnId) || (!rowId && row === undefined)) continue;
      const precision =
        typeof item.precision === 'number' &&
        Number.isInteger(item.precision) &&
        item.precision >= 0 &&
        item.precision <= 6
          ? item.precision
          : undefined;

      out.push({
        ...(column ? { column } : {}),
        ...(columnId ? { columnId } : {}),
        kind: 'cell',
        ...(precision !== undefined ? { precision } : {}),
        ...(row !== undefined ? { row } : {}),
        ...(rowId ? { rowId } : {}),
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        ...(tableId ? { tableId } : {}),
        ...(item.writable === true ? { writable: true } : {}),
      });
    } else if (item.kind === 'summary') {
      const column = cleanOptString(item.column);
      const columnId = cleanOptString(item.columnId);
      const { op } = item;
      if (
        (!column && !columnId) ||
        (op !== 'avg' &&
          op !== 'count' &&
          op !== 'max' &&
          op !== 'min' &&
          op !== 'sum')
      ) {
        continue;
      }
      out.push({
        ...(column ? { column } : {}),
        ...(columnId ? { columnId } : {}),
        kind: 'summary',
        op,
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        ...(tableId ? { tableId } : {}),
      });
    } else if (item.kind === 'chart') {
      const labelColumn = cleanOptString(item.labelColumn);
      const valueColumn = cleanOptString(item.valueColumn);
      if (!labelColumn || !valueColumn) continue;
      const chartType =
        item.chartType === 'area' ||
        item.chartType === 'bar' ||
        item.chartType === 'line' ||
        item.chartType === 'pie'
          ? item.chartType
          : undefined;
      const title = cleanOptString(item.title);
      out.push({
        ...(chartType ? { chartType } : {}),
        kind: 'chart',
        labelColumn,
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        ...(tableId ? { tableId } : {}),
        ...(title ? { title } : {}),
        valueColumn,
      });
    } else if (item.kind === 'diagramStatus') {
      const idColumn = cleanOptString(item.idColumn);
      const statusColumn = cleanOptString(item.statusColumn);
      if (!idColumn || !statusColumn) continue;
      out.push({
        idColumn,
        kind: 'diagramStatus',
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        statusColumn,
        ...(tableId ? { tableId } : {}),
      });
    }
  }

  return out;
};

/**
 * Format a numeric slider value to the exact decimal precision implied by
 * `step` (or explicit `precision`) so binary float artifacts like
 * `0.30000000000000004` never enter exact-decimal `Records` cells.
 */
export const formatStepValue = (
  value: number,
  step?: number,
  explicitPrecision?: number
): string => {
  if (!Number.isFinite(value)) return '0';
  let decimals = explicitPrecision;
  if (
    decimals === undefined &&
    typeof step === 'number' &&
    Number.isFinite(step) &&
    step > 0
  ) {
    const stepStr = String(step).toLowerCase();
    if (stepStr.includes('e-')) {
      decimals = Number.parseInt(stepStr.split('e-')[1], 10);
    } else {
      const dot = stepStr.indexOf('.');
      decimals = dot === -1 ? 0 : stepStr.length - dot - 1;
    }
  }
  const clamped = Math.max(0, Math.min(6, decimals ?? 0));
  const normalized = Number(value.toFixed(clamped));
  const safeZero = Object.is(normalized, -0) ? 0 : normalized;
  return clamped > 0
    ? safeZero.toFixed(clamped).replace(/\.?0+$/, '')
    : String(safeZero);
};

export type ExplainerWorkbookCellSnapshot = Readonly<{
  display: string;
  isFormula: boolean;
  numericValue: number | null;
  rawText: string;
}>;

export type ExplainerWorkbookRowSnapshot = Readonly<{
  cells: Readonly<Record<string, ExplainerWorkbookCellSnapshot>>;
  rowId?: string;
  rowIndex: number;
}>;

export type ExplainerWorkbookSheetSnapshot = Readonly<{
  aliases?: readonly string[];
  columns: ReadonlyArray<Readonly<{ id: string; label: string }>>;
  name: string;
  rows: readonly ExplainerWorkbookRowSnapshot[];
  summaries?: Readonly<
    Record<
      string,
      Readonly<{
        avg?: string | null;
        count?: number;
        max?: string | null;
        min?: string | null;
        sum?: string | null;
      }>
    >
  >;
  tableId?: string;
}>;

export type ExplainerWorkbookSnapshot = Readonly<{
  sheets: readonly ExplainerWorkbookSheetSnapshot[];
}>;

export type ResolvedExplainerChartPoint = Readonly<{
  display: string;
  label: string;
  value: number;
}>;

export type ResolvedExplainerWritableTarget = Readonly<{
  columnId: string;
  columnLabel: string;
  isFormula: boolean;
  precision?: number;
  rowId?: string;
  rowIndex: number;
  sheetName: string;
  statePath: string;
  tableId?: string;
}>;

export type ResolveExplainerBindingsResult = Readonly<{
  diagnostics: readonly string[];
  overlay: Readonly<Record<string, unknown>>;
  writableTargets: Readonly<Record<string, ResolvedExplainerWritableTarget>>;
}>;

const matchSheet = (
  sheets: readonly ExplainerWorkbookSheetSnapshot[],
  tableId?: string,
  sheetName?: string
): ExplainerWorkbookSheetSnapshot | null => {
  if (tableId) {
    const byId = sheets.find((s) => s.tableId === tableId);
    if (byId) return byId;
    return null;
  }
  if (!sheetName) return null;
  const lower = sheetName.trim().toLowerCase();
  return (
    sheets.find(
      (s) =>
        s.name.toLowerCase() === lower ||
        (s.aliases?.some((alias) => alias.toLowerCase() === lower) ?? false)
    ) ?? null
  );
};

const matchColumn = (
  sheet: ExplainerWorkbookSheetSnapshot,
  columnId?: string,
  columnLabel?: string
): Readonly<{ id: string; label: string }> | null => {
  if (columnId) {
    const byId = sheet.columns.find((c) => c.id === columnId);
    if (byId) return byId;
  }
  if (columnLabel) {
    const lower = columnLabel.trim().toLowerCase();
    return (
      sheet.columns.find(
        (c) => c.label.toLowerCase() === lower || c.id.toLowerCase() === lower
      ) ?? null
    );
  }
  return null;
};

const matchRow = (
  sheet: ExplainerWorkbookSheetSnapshot,
  rowId?: string,
  rowIndex?: number
): ExplainerWorkbookRowSnapshot | null => {
  if (rowId) {
    return sheet.rows.find((r) => r.rowId === rowId) ?? null;
  }
  if (typeof rowIndex === 'number') {
    return sheet.rows[rowIndex] ?? null;
  }
  return null;
};

/**
 * Resolve `$record` explainer bindings against an evaluated workbook snapshot
 * into a flat JSON-Pointer state overlay (never persisted to CRDT records) plus
 * resolved writable target descriptors.
 */
export const resolveExplainerRecordBindings = (
  bindings: readonly LiveBlockExplainerBinding[],
  workbook: ExplainerWorkbookSnapshot | null
): ResolveExplainerBindingsResult => {
  const overlay: Record<string, unknown> = Object.create(null);
  const writableTargets: Record<string, ResolvedExplainerWritableTarget> =
    Object.create(null);
  const diagnostics: string[] = [];

  if (!workbook || bindings.length === 0) {
    return { diagnostics, overlay, writableTargets };
  }

  for (const binding of bindings) {
    const sheet = matchSheet(workbook.sheets, binding.tableId, binding.sheet);
    if (!sheet) {
      diagnostics.push(
        `Binding ${binding.statePath}: sheet "${binding.tableId ?? binding.sheet ?? ''}" not found.`
      );
      continue;
    }

    if (binding.kind === 'cell') {
      const col = matchColumn(sheet, binding.columnId, binding.column);
      const row = matchRow(sheet, binding.rowId, binding.row);
      if (!col || !row) {
        diagnostics.push(
          `Binding ${binding.statePath}: target cell not found in "${sheet.name}".`
        );
        continue;
      }
      const cell = row.cells[col.id] ?? row.cells[col.label];
      if (!cell) continue;

      if (binding.writable) {
        writableTargets[binding.statePath] = {
          columnId: col.id,
          columnLabel: col.label,
          isFormula: cell.isFormula,
          ...(binding.precision !== undefined
            ? { precision: binding.precision }
            : {}),
          ...(row.rowId ? { rowId: row.rowId } : {}),
          rowIndex: row.rowIndex,
          sheetName: sheet.name,
          statePath: binding.statePath,
          ...(sheet.tableId ? { tableId: sheet.tableId } : {}),
        };
      }

      overlay[binding.statePath] =
        cell.numericValue !== null ? cell.numericValue : cell.display;
    } else if (binding.kind === 'summary') {
      const col = matchColumn(sheet, binding.columnId, binding.column);
      if (!col) continue;
      const summary = sheet.summaries?.[col.id] ?? sheet.summaries?.[col.label];
      if (summary) {
        const val = summary[binding.op];
        if (val !== undefined && val !== null) {
          overlay[binding.statePath] = val;
          continue;
        }
      }
      if (binding.op === 'count') {
        overlay[binding.statePath] = sheet.rows.length;
      }
    } else if (binding.kind === 'chart') {
      const labelCol = matchColumn(
        sheet,
        binding.labelColumn,
        binding.labelColumn
      );
      const valueCol = matchColumn(
        sheet,
        binding.valueColumn,
        binding.valueColumn
      );
      if (!labelCol || !valueCol) continue;

      const points: ResolvedExplainerChartPoint[] = [];
      for (const row of sheet.rows) {
        const labelCell = row.cells[labelCol.id] ?? row.cells[labelCol.label];
        const valueCell = row.cells[valueCol.id] ?? row.cells[valueCol.label];
        if (!labelCell || !valueCell || valueCell.numericValue === null) {
          continue;
        }
        points.push({
          display: valueCell.display,
          label: labelCell.display || `Row ${row.rowIndex + 1}`,
          value: valueCell.numericValue,
        });
      }
      overlay[binding.statePath] = points;
    } else if (binding.kind === 'diagramStatus') {
      const idCol = matchColumn(sheet, binding.idColumn, binding.idColumn);
      const statusCol = matchColumn(
        sheet,
        binding.statusColumn,
        binding.statusColumn
      );
      if (!idCol || !statusCol) continue;

      const statuses: Record<string, string> = Object.create(null);
      for (const row of sheet.rows) {
        const idCell = row.cells[idCol.id] ?? row.cells[idCol.label];
        const statusCell =
          row.cells[statusCol.id] ?? row.cells[statusCol.label];
        if (!idCell || !statusCell) continue;
        const key = idCell.display.trim();
        if (!key || FORBIDDEN_KEYS.has(key)) continue;
        statuses[key] = statusCell.display.trim();
      }
      overlay[binding.statePath] = statuses;
    }
  }

  return { diagnostics, overlay, writableTargets };
};

export type ExplainerRecordMutation = Readonly<{
  column?: string;
  columnId?: string;
  nextRawText: string;
  row?: number;
  rowId?: string;
  sheet?: string;
  statePath: string;
  tableId?: string;
}>;

/**
 * Compute cell mutations for writable bindings whose state value changed.
 */
export const diffExplainerRecordMutations = (
  bindings: readonly LiveBlockExplainerBinding[],
  previousValues: Readonly<Record<string, unknown>>,
  nextValues: Readonly<Record<string, unknown>>
): readonly ExplainerRecordMutation[] => {
  const mutations: ExplainerRecordMutation[] = [];

  for (const binding of bindings) {
    if (binding.kind !== 'cell' || !binding.writable) continue;
    if (!Object.hasOwn(nextValues, binding.statePath)) continue;
    const nextVal = nextValues[binding.statePath];
    const prevVal = previousValues[binding.statePath];
    if (nextVal === prevVal) continue;

    let nextRawText: string;
    if (typeof nextVal === 'number') {
      if (!Number.isFinite(nextVal)) continue;
      nextRawText = formatStepValue(nextVal, undefined, binding.precision);
    } else if (typeof nextVal === 'string') {
      if (nextVal.trim().startsWith('=')) continue;
      nextRawText = nextVal;
    } else if (typeof nextVal === 'boolean') {
      nextRawText = nextVal ? 'true' : 'false';
    } else {
      continue;
    }

    mutations.push({
      ...(binding.column ? { column: binding.column } : {}),
      ...(binding.columnId ? { columnId: binding.columnId } : {}),
      nextRawText,
      ...(binding.row !== undefined ? { row: binding.row } : {}),
      ...(binding.rowId ? { rowId: binding.rowId } : {}),
      ...(binding.sheet ? { sheet: binding.sheet } : {}),
      statePath: binding.statePath,
      ...(binding.tableId ? { tableId: binding.tableId } : {}),
    });
  }

  return mutations;
};

export type SensitivityAxisSpec = Readonly<{
  label: string;
  paramKey: string;
  values: ReadonlyArray<number | string>;
}>;

export type SensitivityMatrixCell = Readonly<{
  colValue: number | string;
  display: string;
  rowValue: number | string;
  value: number | string | null;
}>;

export type SensitivityMatrixResult = Readonly<{
  colAxis: SensitivityAxisSpec;
  outputLabel: string;
  rowAxis: SensitivityAxisSpec;
  rows: ReadonlyArray<readonly SensitivityMatrixCell[]>;
  truncated: boolean;
}>;

/**
 * Compute a bounded 2D sensitivity matrix using an injected exact-decimal
 * workbook evaluator (`<= 100` total cells, max 10x10).
 */
export const computeSensitivityMatrix = (
  options: Readonly<{
    colAxis: SensitivityAxisSpec;
    evaluate: (
      params: Readonly<Record<string, number | string>>
    ) => Readonly<{ display: string; value: number | string | null }>;
    outputLabel: string;
    rowAxis: SensitivityAxisSpec;
  }>
): SensitivityMatrixResult => {
  const rowVals = options.rowAxis.values.slice(
    0,
    MAX_EXPLAINER_SENSITIVITY_AXIS
  );
  const colVals = options.colAxis.values.slice(
    0,
    MAX_EXPLAINER_SENSITIVITY_AXIS
  );
  const truncated =
    rowVals.length < options.rowAxis.values.length ||
    colVals.length < options.colAxis.values.length;

  const rows: SensitivityMatrixCell[][] = [];
  let evaluated = 0;

  for (const rowValue of rowVals) {
    const rowCells: SensitivityMatrixCell[] = [];
    for (const colValue of colVals) {
      if (evaluated >= MAX_EXPLAINER_SENSITIVITY_CELLS) break;
      evaluated += 1;
      const result = options.evaluate({
        [options.colAxis.paramKey]: colValue,
        [options.rowAxis.paramKey]: rowValue,
      });
      rowCells.push({
        colValue,
        display: result.display,
        rowValue,
        value: result.value,
      });
    }
    rows.push(rowCells);
  }

  return {
    colAxis: { ...options.colAxis, values: colVals },
    outputLabel: options.outputLabel,
    rowAxis: { ...options.rowAxis, values: rowVals },
    rows,
    truncated,
  };
};

// Safe bounded KaTeX parameter interpolation

const FORBIDDEN_LATEX_COMMAND_RE =
  /\\(?:href|url|htmlData|htmlClass|htmlId|htmlStyle|includegraphics|def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|input|include|write|openout|catcode)\b/i;

const SAFE_LATEX_PARAM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
const SAFE_LATEX_PARAM_VALUE_RE = /^[A-Za-z0-9.,+\-*/()%$\s:/]{0,64}$/;

export type ValidateExplainerLatexResult =
  | Readonly<{ latex: string; ok: true }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Validate a LaTeX template and safely interpolate `{{param}}` placeholders
 * with plain numeric/text values (blocking raw LaTeX command injection, macro
 * definitions, and unsafe KaTeX extensions). Always render with `trust: false,
 * maxExpand: 100, maxSize: 10`.
 */
export const interpolateExplainerLatex = (
  rawTemplate: unknown,
  params?: Readonly<Record<string, unknown>>
): ValidateExplainerLatexResult => {
  if (typeof rawTemplate !== 'string') {
    return { ok: false, reason: 'Formula latex must be a string.' };
  }
  if (rawTemplate.length > MAX_EXPLAINER_LATEX_LENGTH) {
    return {
      ok: false,
      reason: `Formula latex exceeds ${MAX_EXPLAINER_LATEX_LENGTH} characters.`,
    };
  }
  if (
    hasControlChar(rawTemplate, true) ||
    LONE_SURROGATE_RE.test(rawTemplate)
  ) {
    return {
      ok: false,
      reason: 'Formula latex contains disallowed control characters.',
    };
  }
  if (FORBIDDEN_LATEX_COMMAND_RE.test(rawTemplate)) {
    return {
      ok: false,
      reason: 'Formula latex contains a disallowed KaTeX command.',
    };
  }

  let rejectedReason: string | null = null;
  const interpolated = rawTemplate.replace(
    /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g,
    (_match, rawKey: string) => {
      if (!SAFE_LATEX_PARAM_KEY_RE.test(rawKey) || FORBIDDEN_KEYS.has(rawKey)) {
        rejectedReason = `Invalid formula parameter "${rawKey}".`;
        return '';
      }
      const rawVal =
        params && Object.hasOwn(params, rawKey) ? params[rawKey] : undefined;
      if (rawVal === undefined || rawVal === null) return '0';
      let formatted: string;
      if (typeof rawVal === 'number') {
        formatted = Number.isFinite(rawVal)
          ? String(Object.is(rawVal, -0) ? 0 : rawVal)
          : '0';
      } else if (typeof rawVal === 'string') {
        formatted = rawVal.trim();
      } else if (typeof rawVal === 'boolean') {
        formatted = rawVal ? '1' : '0';
      } else {
        rejectedReason = `Formula parameter "${rawKey}" must be a scalar value.`;
        return '';
      }
      if (!SAFE_LATEX_PARAM_VALUE_RE.test(formatted)) {
        rejectedReason = `Formula parameter "${rawKey}" contains disallowed LaTeX characters.`;
        return '';
      }
      return formatted.replaceAll('%', '\\%').replaceAll('$', '\\$');
    }
  );

  if (rejectedReason) {
    return { ok: false, reason: rejectedReason };
  }
  if (interpolated.length > MAX_EXPLAINER_LATEX_LENGTH) {
    return {
      ok: false,
      reason: `Interpolated formula exceeds ${MAX_EXPLAINER_LATEX_LENGTH} characters.`,
    };
  }
  if (FORBIDDEN_LATEX_COMMAND_RE.test(interpolated)) {
    return {
      ok: false,
      reason: 'Interpolated formula contains a disallowed command.',
    };
  }

  return { latex: interpolated, ok: true };
};

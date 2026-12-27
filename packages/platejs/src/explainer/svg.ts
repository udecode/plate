/** Upper safety cap on explainer svg bytes (256 * 1024) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SVG_BYTES = 256 * 1024;

/** Upper safety cap on explainer svg nodes (2000) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SVG_NODES = 2000;

/** Upper safety cap on explainer svg depth (32) in the live explainer diagram, SVG, and binding engine. */
export const MAX_EXPLAINER_SVG_DEPTH = 32;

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

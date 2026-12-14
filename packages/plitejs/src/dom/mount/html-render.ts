import type { Descendant, Element, Path, Text } from '../../interfaces';
import type {
  DOMElementSpec,
  DOMLeafSpec,
  DOMSpec,
  DOMStyleRecord,
  EditorDomElement,
} from './types';

const HTML_TEXT_ESCAPE_RE = /[&<>]/;
const HTML_ATTR_ESCAPE_RE = /[&<>"']/;
const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const SAFE_CSS_PROP_RE = /^(?:--[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*)$/;
const UNSAFE_URL_SCHEME_RE =
  /^(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml)(?:[;,]|$))/i;
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|@import)/i;

const stripAsciiRange = (raw: string, maxCode: number): string => {
  let out = '';
  let last = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);

    if (code <= maxCode || code === 127) {
      if (i > last) out += raw.slice(last, i);
      last = i + 1;
    }
  }

  return last === 0 ? raw : out + raw.slice(last);
};

const SAFE_HTML_TAGS = new Set([
  'a',
  'abbr',
  'address',
  'article',
  'aside',
  'b',
  'bdi',
  'bdo',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'col',
  'colgroup',
  'data',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'main',
  'mark',
  'nav',
  'ol',
  'p',
  'pre',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'var',
  'wbr',
]);

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const URL_ATTRS = new Set([
  'action',
  'data',
  'formaction',
  'href',
  'poster',
  'src',
  'srcset',
  'xlink:href',
]);

const isUnsafeUrl = (raw: string): boolean => {
  const normalized = stripAsciiRange(raw, 32);

  return UNSAFE_URL_SCHEME_RE.test(normalized);
};

const isUnsafeSrcset = (raw: string): boolean => {
  if (isUnsafeUrl(raw)) return true;
  // Split candidates on whitespace-delimited commas or bare commas before a scheme.
  const parts = raw.split(',');

  for (const part of parts) {
    const candidate = part.trim();

    if (!candidate) continue;
    const urlPart = candidate.split(/\s+/)[0] ?? '';

    if (isUnsafeUrl(urlPart) || isUnsafeUrl(candidate)) return true;
  }

  return false;
};

const isUnsafeCssValue = (raw: string): boolean => {
  const stripped = stripAsciiRange(raw, 31);

  return UNSAFE_CSS_VALUE_RE.test(stripped);
};

const DEFAULT_ELEMENT_SPEC: DOMElementSpec = Object.freeze({ tag: 'p' });
const DEFAULT_LEAF_SPEC: DOMLeafSpec = Object.freeze({});

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

export const escapeHtmlText = (value: string): string => {
  if (!HTML_TEXT_ESCAPE_RE.test(value)) return value;
  let out = '';
  let last = 0;

  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    let rep: string | null = null;

    if (ch === 38) rep = '&amp;';
    else if (ch === 60) rep = '&lt;';
    else if (ch === 62) rep = '&gt;';

    if (rep !== null) {
      if (i > last) out += value.slice(last, i);
      out += rep;
      last = i + 1;
    }
  }

  return last === 0 ? value : out + value.slice(last);
};

const escapeHtmlAttr = (value: string): string => {
  if (!HTML_ATTR_ESCAPE_RE.test(value)) return value;
  let out = '';
  let last = 0;

  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    let rep: string | null = null;

    if (ch === 38) rep = '&amp;';
    else if (ch === 34) rep = '&quot;';
    else if (ch === 39) rep = '&#39;';
    else if (ch === 60) rep = '&lt;';
    else if (ch === 62) rep = '&gt;';

    if (rep !== null) {
      if (i > last) out += value.slice(last, i);
      out += rep;
      last = i + 1;
    }
  }

  return last === 0 ? value : out + value.slice(last);
};

export const sanitizeTag = (
  tag: string,
  fallback = 'div',
  allowVoid = true
): string => {
  if (!tag || !SAFE_TAG_RE.test(tag)) return fallback;
  const lower = tag.toLowerCase();

  if (!SAFE_HTML_TAGS.has(lower)) return fallback;
  if (!allowVoid && VOID_TAGS.has(lower)) return fallback;

  return lower;
};

const toKebabCase = (prop: string): string =>
  prop.startsWith('--')
    ? prop
    : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

const serializeStyle = (style: DOMStyleRecord | undefined): string => {
  if (!style) return '';
  let out = '';

  for (const [key, raw] of Object.entries(style)) {
    if (raw === undefined || raw === null || raw === '') continue;
    const cssProp = toKebabCase(key);

    if (!SAFE_CSS_PROP_RE.test(cssProp)) continue;
    const strVal = String(raw).trim();

    if (!strVal || isUnsafeCssValue(strVal)) continue;
    if (out.length > 0) out += ';';
    out += `${cssProp}:${strVal}`;
  }

  return out;
};

const sanitizeStyleString = (rawStyle: string): string => {
  const decls = rawStyle.split(';');
  let out = '';

  for (const rawDecl of decls) {
    const decl = rawDecl.trim();

    if (!decl) continue;
    const colon = decl.indexOf(':');

    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();

    if (!SAFE_CSS_PROP_RE.test(prop) || !val || isUnsafeCssValue(val)) {
      continue;
    }
    if (out.length > 0) out += ';';
    out += `${prop}:${val}`;
  }

  return out;
};

const appendAttrsHtml = (
  buf: string[],
  attrs?: Readonly<Record<string, string | undefined>>,
  className?: string,
  style?: DOMStyleRecord
): void => {
  let mergedClass = className ?? '';
  let mergedStyle = serializeStyle(style);

  if (attrs) {
    for (const [rawName, val] of Object.entries(attrs)) {
      if (val === undefined) continue;
      if (!SAFE_ATTR_NAME_RE.test(rawName)) continue;
      const lower = rawName.toLowerCase();

      if (
        lower.startsWith('on') ||
        lower === 'srcdoc' ||
        lower === 'innerhtml' ||
        lower === 'outerhtml'
      ) {
        continue;
      }
      if (lower === 'class') {
        mergedClass = mergedClass ? `${mergedClass} ${val}` : val;
        continue;
      }
      if (lower === 'style') {
        const cleanStyle = sanitizeStyleString(val);

        if (cleanStyle) {
          mergedStyle = mergedStyle
            ? `${mergedStyle};${cleanStyle}`
            : cleanStyle;
        }
        continue;
      }
      if (
        URL_ATTRS.has(lower) &&
        (lower === 'srcset' ? isUnsafeSrcset(val) : isUnsafeUrl(val))
      ) {
        continue;
      }
      buf.push(` ${rawName}="${escapeHtmlAttr(val)}"`);
    }
  }

  if (mergedClass) {
    buf.push(` class="${escapeHtmlAttr(mergedClass)}"`);
  }
  if (mergedStyle) {
    buf.push(` style="${escapeHtmlAttr(mergedStyle)}"`);
  }
};

const hasMarks = (leaf: Text): boolean => {
  for (const k in leaf) {
    if (k !== 'text' && (leaf as Record<string, unknown>)[k] !== undefined) {
      return true;
    }
  }

  return false;
};

const isBareTextLeafSpec = (spec: DOMLeafSpec): boolean =>
  (!spec.tags || spec.tags.length === 0) &&
  !spec.attrs &&
  !spec.className &&
  !spec.style;

const defaultElementSpec = (el: Element): DOMElementSpec => {
  const t = (el as Record<string, unknown>).type;

  if (t === 'paragraph' || t === 'p' || t === undefined) {
    return DEFAULT_ELEMENT_SPEC;
  }
  if (t === 'heading') {
    const level = Number((el as Record<string, unknown>).level) || 1;
    const clamped = Math.min(6, Math.max(1, level));

    return { tag: `h${clamped}` };
  }
  if (
    t === 'h1' ||
    t === 'h2' ||
    t === 'h3' ||
    t === 'h4' ||
    t === 'h5' ||
    t === 'h6'
  ) {
    return { tag: t };
  }
  if (t === 'blockquote') return { tag: 'blockquote' };
  if (t === 'codeBlock' || t === 'code_block') {
    return { tag: 'pre', wrappers: [{ tag: 'code' }] };
  }
  if (t === 'table') return { tag: 'table', wrappers: [{ tag: 'tbody' }] };
  if (t === 'tableRow' || t === 'tr') return { tag: 'tr' };
  if (t === 'tableCell' || t === 'td') return { tag: 'td' };
  if (t === 'tableHeader' || t === 'th') return { tag: 'th' };

  return DEFAULT_ELEMENT_SPEC;
};

const defaultLeafSpec = (leaf: Text): DOMLeafSpec => {
  const rec = leaf as Record<string, unknown>;
  const tags: string[] = [];

  if (rec.code) tags.push('code');
  if (rec.bold) tags.push('strong');
  if (rec.italic) tags.push('em');
  if (rec.underline) tags.push('u');
  if (rec.strikethrough) tags.push('s');

  return tags.length > 0 ? { tags } : DEFAULT_LEAF_SPEC;
};

const resolveLeafSpec = (
  leaf: Text,
  path: Path,
  domSpec?: DOMSpec
): DOMLeafSpec => {
  if (!hasMarks(leaf) && !domSpec?.leaf) return DEFAULT_LEAF_SPEC;
  if (domSpec?.leaf) {
    return domSpec.leaf(leaf, leaf, path);
  }

  return defaultLeafSpec(leaf);
};

const appendLeafHtml = (
  buf: string[],
  leaf: Text,
  path: Path,
  domSpec: DOMSpec | undefined,
  forceWrapBare: boolean,
  isSoleEmptyLeaf: boolean
): void => {
  const spec = resolveLeafSpec(leaf, path, domSpec);
  const bare = isBareTextLeafSpec(spec);

  if (isSoleEmptyLeaf && bare) {
    buf.push('<br data-editor-break="true">');

    return;
  }

  const content = leaf.text.length > 0 ? escapeHtmlText(leaf.text) : '\uFEFF';

  if (bare) {
    if (forceWrapBare) {
      buf.push('<span>', content, '</span>');
    } else {
      buf.push(content);
    }

    return;
  }

  const needsOuterSpan = Boolean(spec.attrs || spec.className || spec.style);

  if (needsOuterSpan) {
    buf.push('<span');
    appendAttrsHtml(buf, spec.attrs, spec.className, spec.style);
    buf.push('>');
  }

  const { tags } = spec;
  const openTags: string[] = [];

  if (tags && tags.length > 0) {
    for (const ts of tags) {
      if (typeof ts === 'string') {
        const safe = sanitizeTag(ts, 'span', false);

        openTags.push(safe);
        buf.push('<', safe, '>');
      } else {
        const safe = sanitizeTag(ts.tag, 'span', false);

        openTags.push(safe);
        buf.push('<', safe);
        appendAttrsHtml(buf, ts.attrs, ts.className, ts.style);
        buf.push('>');
      }
    }
  }

  buf.push(content);

  for (let i = openTags.length - 1; i >= 0; i -= 1) {
    buf.push('</', openTags[i], '>');
  }

  if (needsOuterSpan) {
    buf.push('</span>');
  }
};

const appendNodeHtml = (
  buf: string[],
  node: Descendant,
  path: Path,
  domSpec: DOMSpec | undefined
): void => {
  if (isTx(node)) {
    appendLeafHtml(buf, node, path, domSpec, false, false);

    return;
  }
  if (!isEl(node)) return;

  const spec = domSpec?.element
    ? domSpec.element(node, path)
    : defaultElementSpec(node);
  const tag = sanitizeTag(spec.tag, 'p');

  buf.push('<', tag, ' data-editor-node="element"');
  appendAttrsHtml(buf, spec.attrs, spec.className, spec.style);
  buf.push('>');

  if (VOID_TAGS.has(tag)) return;

  const { wrappers } = spec;
  const openedWrappers: string[] = [];

  if (wrappers && wrappers.length > 0) {
    for (const w of wrappers) {
      const wTag = sanitizeTag(w.tag, 'div', false);

      openedWrappers.push(wTag);
      buf.push('<', wTag, ' data-editor-wrapper="true"');
      appendAttrsHtml(buf, w.attrs, w.className, w.style);
      buf.push('>');
    }
  }

  const kids = node.children;
  const kidCount = kids.length;

  if (kidCount === 1 && isTx(kids[0])) {
    const leaf = kids[0];

    appendLeafHtml(buf, leaf, path, domSpec, false, leaf.text.length === 0);
  } else if (kidCount > 0) {
    // Prevent Blink HTML parser from merging two adjacent bare text nodes into one DOM Text node.
    let prevWasBareText = false;

    for (let i = 0; i < kidCount; i += 1) {
      const child = kids[i];

      if (isTx(child)) {
        const nextChild: Descendant | null =
          i + 1 < kidCount ? kids[i + 1] : null;
        const specHere = resolveLeafSpec(child, path, domSpec);
        const isBareHere = isBareTextLeafSpec(specHere);
        const nextIsBare: boolean =
          nextChild !== null &&
          isTx(nextChild) &&
          isBareTextLeafSpec(resolveLeafSpec(nextChild, path, domSpec));
        const forceWrap: boolean =
          isBareHere && (prevWasBareText || nextIsBare);

        appendLeafHtml(buf, child, path, domSpec, forceWrap, false);
        prevWasBareText = isBareHere && !forceWrap;
      } else {
        prevWasBareText = false;
        const childPath = path.length === 1 ? [path[0], i] : [...path, i];

        appendNodeHtml(buf, child, childPath, domSpec);
      }
    }
  } else if (!spec.void) {
    buf.push('<br data-editor-break="true">');
  }

  for (let i = openedWrappers.length - 1; i >= 0; i -= 1) {
    buf.push('</', openedWrappers[i], '>');
  }
  buf.push('</', tag, '>');
};

/**
 * Single-pass StringBuilder HTML render for initial document mount.
 * Zero per-node JS wrappers, zero DOM crossings during build.
 */
export const renderDocumentHtml = (
  children: readonly Descendant[],
  domSpec?: DOMSpec
): string => {
  const buf: string[] = [];
  const pathScratch: number[] = [0];

  for (let i = 0; i < children.length; i += 1) {
    pathScratch[0] = i;
    appendNodeHtml(buf, children[i], pathScratch, domSpec);
  }

  return buf.join('');
};

export const renderBlockHtml = (
  node: Descendant,
  index: number,
  domSpec?: DOMSpec
): string => {
  const buf: string[] = [];

  appendNodeHtml(buf, node, [index], domSpec);

  return buf.join('');
};

let scratchTemplateDoc: Document | null = null;
let scratchContainer: HTMLDivElement | null = null;

const getScratchContainer = (doc: Document): HTMLDivElement => {
  if (scratchContainer && scratchTemplateDoc === doc) {
    return scratchContainer;
  }
  scratchTemplateDoc = doc;
  scratchContainer = doc.createElement('div');

  return scratchContainer;
};

export const createBlockElementFromHtml = (
  doc: Document,
  node: Descendant,
  index: number,
  domSpec?: DOMSpec
): EditorDomElement => {
  const container = getScratchContainer(doc);

  container.innerHTML = renderBlockHtml(node, index, domSpec);
  const el = container.firstElementChild as EditorDomElement | null;

  if (!el) {
    const fallback = doc.createElement('p') as EditorDomElement;

    fallback.setAttribute('data-editor-node', 'element');

    return fallback;
  }
  el.remove();

  return el;
};

export const createBlocksFragmentFromHtml = (
  doc: Document,
  nodes: readonly Descendant[],
  startIndex: number,
  domSpec?: DOMSpec
): DocumentFragment => {
  const container = getScratchContainer(doc);
  const buf: string[] = [];
  const pathScratch: number[] = [0];

  for (let i = 0; i < nodes.length; i += 1) {
    pathScratch[0] = startIndex + i;
    appendNodeHtml(buf, nodes[i], pathScratch, domSpec);
  }
  container.innerHTML = buf.join('');
  const frag = doc.createDocumentFragment();

  while (container.firstChild) {
    frag.appendChild(container.firstChild);
  }

  return frag;
};

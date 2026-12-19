import { projectAuthoredDocument } from '../authored/projection';
import {
  cloneValue,
  compileHtmlToNodes,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isUnsafeStyleAttr,
  renderNodeToHtml,
  sanitizeSrcset,
  sanitizeUrl,
  URL_ATTRS,
} from '../core';
import {
  forEachHtmlAttr,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from '../core/html-scan';
import type {
  HtmlApi,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlErrorDiagnostic,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';

export { compileHtmlToNodes };

const UNSAFE_HTML_TAGS: ReadonlySet<string> = new Set([
  ...RAW_SKIP_HTML_TAGS,
  'applet',
  'base',
  'embed',
  'form',
  'frame',
  'frameset',
  'link',
  'meta',
  'param',
]);

const UNSAFE_EXACT_ATTRS: ReadonlySet<string> = new Set([
  'background',
  'dynsrc',
  'formaction',
  'lowsrc',
  'ping',
  'srcdoc',
  'xlink:href',
  'xml:base',
]);

function utf8ByteLengthBounded(source: string, limit: number): number {
  if (source.length > limit) return source.length;
  let bytes = 0;
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7_ff) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff && i + 1 < source.length) {
      const next = source.charCodeAt(i + 1);
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > limit) return bytes;
  }
  return bytes;
}

function isEditorMetadataNodeProp(key: string): boolean {
  return (
    key === 'comment' ||
    key.startsWith('comment_') ||
    key === 'suggestion' ||
    key.startsWith('suggestion_') ||
    key === 'authored' ||
    key.startsWith('authored_')
  );
}

function stripEditorMetadataFromNodes(
  nodes: readonly Descendant[]
): Descendant[] {
  return nodes.map((node) => {
    const cleaned: Record<string, unknown> = {};
    for (const key of Object.keys(node)) {
      if (!isSafeObjectKey(key) || isEditorMetadataNodeProp(key)) continue;
      if (key === 'children') continue;
      cleaned[key] = cloneValue((node as Record<string, unknown>)[key]);
    }
    if (isElementNode(node)) {
      cleaned.children = stripEditorMetadataFromNodes(node.children);
    }
    return cleaned as unknown as Descendant;
  });
}

function isStrippedHtmlAttrName(lowerName: string): boolean {
  return (
    lowerName === 'data-comment' ||
    lowerName.startsWith('data-comment-') ||
    lowerName === 'data-suggestion' ||
    lowerName.startsWith('data-suggestion-') ||
    lowerName === 'data-node-key' ||
    lowerName === 'data-node-type' ||
    (lowerName.startsWith('data-editor-') &&
      !lowerName.startsWith('data-editor-html-')) ||
    lowerName.startsWith('data-widget-')
  );
}

function stripEditorAttrsFromTag(tagBody: string): string {
  const n = tagBody.length;
  let i = 0;
  while (i < n && tagBody.charCodeAt(i) > 32 && tagBody[i] !== '/') i += 1;
  let out = tagBody.slice(0, i);

  while (i < n) {
    const wsStart = i;
    while (i < n && tagBody.charCodeAt(i) <= 32) i += 1;
    if (i >= n) break;
    if (tagBody[i] === '/') {
      out += tagBody.slice(wsStart);
      break;
    }
    const nameStart = i;
    while (
      i < n &&
      tagBody.charCodeAt(i) > 32 &&
      tagBody[i] !== '=' &&
      tagBody[i] !== '/'
    ) {
      i += 1;
    }
    const attrName = tagBody.slice(nameStart, i);
    while (i < n && tagBody.charCodeAt(i) <= 32) i += 1;
    if (i < n && tagBody[i] === '=') {
      i += 1;
      while (i < n && tagBody.charCodeAt(i) <= 32) i += 1;
      if (i < n && (tagBody[i] === '"' || tagBody[i] === "'")) {
        const quote = tagBody[i];
        i += 1;
        const closeQuote = tagBody.indexOf(quote, i);
        i = closeQuote === -1 ? n : closeQuote + 1;
      } else {
        while (i < n && tagBody.charCodeAt(i) > 32 && tagBody[i] !== '/') {
          i += 1;
        }
      }
    }
    if (!isStrippedHtmlAttrName(attrName.toLowerCase())) {
      out += tagBody.slice(wsStart, i);
    }
  }
  return out;
}

function stripEditorAttrsFromHtml(html: string): string {
  if (!html.includes('data-') && !html.includes('class="editor-')) return html;
  const n = html.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    if (lt > i) out += html.slice(i, lt);
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) {
      out += html.slice(lt);
      break;
    }
    const nextChar = html[lt + 1];
    if (nextChar === '/' || nextChar === '!' || nextChar === '?') {
      out += html.slice(lt, gt + 1);
    } else {
      let inner = html.slice(lt + 1, gt);
      if (inner.includes('data-')) {
        inner = stripEditorAttrsFromTag(inner);
      }
      if (inner.includes('class="editor-')) {
        inner = inner.replace(
          /\s+class="(?:editor-heading|editor-paragraph)"/g,
          ''
        );
      }
      out += `<${inner}>`;
    }
    i = gt + 1;
  }
  return out;
}

const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z\d+/]*={0,2}$/iu;

function escapeHtmlAttrValue(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function getSafeRasterDataImageUrl(node: Descendant): string | null {
  if (!isElementNode(node)) return null;
  if (node.type !== 'img' && node.type !== 'image') return null;
  const raw =
    typeof node.url === 'string'
      ? node.url.trim()
      : typeof node.src === 'string'
        ? node.src.trim()
        : '';
  return SAFE_RASTER_DATA_IMAGE_RE.test(raw) ? raw : null;
}

function renderHtmlNodeWithDataImages(
  node: Descendant,
  path: readonly number[],
  includeEditorAttrs: boolean
): string {
  const dataImageUrl = getSafeRasterDataImageUrl(node);
  if (dataImageUrl && isElementNode(node)) {
    const alt = typeof node.alt === 'string' ? node.alt : undefined;
    const altAttr =
      alt !== undefined ? ` alt="${escapeHtmlAttrValue(alt)}"` : '';
    const editorAttrs = includeEditorAttrs
      ? ` data-editor-node="element" data-node-type="${escapeHtmlAttrValue(node.type)}"`
      : '';
    return `<img src="${escapeHtmlAttrValue(dataImageUrl)}"${altAttr}${editorAttrs}>`;
  }
  if (isElementNode(node) && hasRasterDataImage(node.children)) {
    const markerMap = new Map<string, string>();
    const substitute = (desc: Descendant): Descendant => {
      const dataUrl = getSafeRasterDataImageUrl(desc);
      if (dataUrl && isElementNode(desc)) {
        const token = `https://editor-data-image.invalid/${markerMap.size}`;
        markerMap.set(token, dataUrl);
        return {
          ...desc,
          ...(typeof desc.url === 'string' ? { url: token } : { src: token }),
        };
      }
      if (isElementNode(desc)) {
        return {
          ...desc,
          children: desc.children.map(substitute),
        };
      }
      return desc;
    };
    let rendered = renderNodeToHtml(substitute(node), path, {
      includeEditorAttrs,
    });
    for (const [token, dataUrl] of markerMap) {
      rendered = rendered.replaceAll(token, escapeHtmlAttrValue(dataUrl));
    }
    return rendered;
  }
  return renderNodeToHtml(node, path, { includeEditorAttrs });
}

function hasRasterDataImage(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    if (getSafeRasterDataImageUrl(node)) return true;
    if (isElementNode(node) && hasRasterDataImage(node.children)) return true;
  }
  return false;
}

function readDocumentRootChildren(
  doc: DocumentValue,
  root: string | undefined
): readonly Descendant[] {
  if (
    root &&
    root !== 'main' &&
    doc.roots &&
    Object.hasOwn(doc.roots, root) &&
    doc.roots[root]
  ) {
    return doc.roots[root];
  }
  return doc.children;
}

function resolveHtmlNodes(
  source: DocumentValue | readonly Descendant[],
  options?: {
    readonly includeEditorAttrs?: boolean;
    readonly projection?: 'accepted' | 'proposed';
    readonly root?: string;
  }
): readonly Descendant[] {
  let doc: DocumentValue | null = Array.isArray(source)
    ? null
    : (source as DocumentValue);
  let nodes: readonly Descendant[];
  if (
    options?.projection === 'accepted' ||
    options?.projection === 'proposed'
  ) {
    const projected = projectAuthoredDocument(
      doc ?? { children: source as readonly Descendant[] },
      { projection: options.projection }
    ).document;
    doc = projected;
    nodes = readDocumentRootChildren(projected, options.root);
  } else if (doc) {
    nodes = readDocumentRootChildren(doc, options?.root);
  } else {
    nodes = source as readonly Descendant[];
  }

  return options?.includeEditorAttrs === true
    ? nodes
    : stripEditorMetadataFromNodes(nodes);
}

interface PluginHtmlFormatEntry {
  readonly decode?: (ctx: {
    readonly element: Readonly<{
      getAttribute: (name: string) => string | null;
    }>;
    readonly preserve: (...attrs: string[]) => void;
  }) => unknown;
  readonly encode?: (ctx: {
    readonly content?: unknown;
    readonly node: ElementNode;
    readonly preserve: (...keys: string[]) => void;
  }) => {
    readonly attributes?: Readonly<
      Record<string, boolean | string | undefined>
    >;
    readonly children?: readonly unknown[];
    readonly tag?: string;
  } | null;
  readonly match?: ReadonlyArray<
    Readonly<{
      readonly attributes?: Readonly<Record<string, boolean | string>>;
      readonly tag?: string;
    }>
  >;
  readonly nodeType: string;
  readonly priority: number;
  readonly serialize?: (node: unknown) => string;
}

function collectPluginHtmlFormats(
  plugins: readonly unknown[] | undefined
): readonly PluginHtmlFormatEntry[] {
  if (!Array.isArray(plugins) || plugins.length === 0) return [];
  const entries: PluginHtmlFormatEntry[] = [];
  const visited = new Set<unknown>();
  const walk = (item: unknown) => {
    if (!item || visited.has(item)) return;
    if (Array.isArray(item)) {
      for (const sub of item) walk(sub);
      return;
    }
    if (typeof item !== 'object') return;
    visited.add(item);
    const rec = item as {
      readonly handle?: { readonly key?: string; readonly spec?: unknown };
      readonly key?: string;
      readonly spec?: {
        readonly formats?: { readonly html?: unknown };
        readonly node?: { readonly type?: string };
        readonly plugins?: readonly unknown[];
      };
    };
    const spec = (rec.spec ?? rec.handle?.spec) as
      | {
          readonly formats?: { readonly html?: unknown };
          readonly node?: { readonly type?: string };
          readonly plugins?: readonly unknown[];
        }
      | undefined;
    if (!spec) return;
    const nodeType = spec.node?.type ?? rec.key ?? rec.handle?.key ?? '';
    const htmlFmt = spec.formats?.html;
    if (
      htmlFmt &&
      typeof htmlFmt === 'object' &&
      nodeType &&
      nodeType !== 'html'
    ) {
      const fmt = htmlFmt as Record<string, unknown>;
      entries.push({
        ...(typeof fmt.decode === 'function'
          ? { decode: fmt.decode as PluginHtmlFormatEntry['decode'] }
          : {}),
        ...(typeof fmt.encode === 'function'
          ? { encode: fmt.encode as PluginHtmlFormatEntry['encode'] }
          : {}),
        ...(Array.isArray(fmt.match)
          ? { match: fmt.match as PluginHtmlFormatEntry['match'] }
          : {}),
        nodeType,
        priority: typeof fmt.priority === 'number' ? fmt.priority : 0,
        ...(typeof fmt.serialize === 'function'
          ? { serialize: fmt.serialize as PluginHtmlFormatEntry['serialize'] }
          : {}),
      });
    }
    if (Array.isArray(spec.plugins)) {
      for (const child of spec.plugins) walk(child);
    }
  };
  for (const p of plugins) walk(p);
  entries.sort((a, b) => b.priority - a.priority);
  return entries;
}

function escapeHtmlTextContent(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function renderPluginEncodedHtml(
  fmt: PluginHtmlFormatEntry,
  node: ElementNode
): string | null {
  if (fmt.serialize) {
    const html = fmt.serialize(node);
    if (typeof html === 'string') return html;
  }
  if (fmt.encode) {
    const encoded = fmt.encode({
      node,
      preserve: () => {},
    });
    if (encoded && typeof encoded.tag === 'string' && encoded.tag.length > 0) {
      let attrStr = '';
      if (encoded.attributes) {
        for (const [k, v] of Object.entries(encoded.attributes)) {
          if (v === undefined || v === false) continue;
          attrStr += v === true ? ` ${k}` : ` ${k}="${escapeHtmlAttrValue(v)}"`;
        }
      }
      let inner = '';
      if (Array.isArray(encoded.children)) {
        for (const child of encoded.children) {
          if (
            child &&
            typeof child === 'object' &&
            typeof (child as { readonly text?: unknown }).text === 'string'
          ) {
            inner += escapeHtmlTextContent(
              (child as { readonly text: string }).text
            );
          }
        }
      }
      return `<${encoded.tag}${attrStr}>${inner}</${encoded.tag}>`;
    }
  }
  return null;
}

const decodeHtmlEntities = (raw: string): string =>
  raw.replaceAll(
    /&(?:#(\d+)|#x([\da-fA-F]+)|([a-zA-Z]+));/g,
    (
      match,
      dec: string | undefined,
      hex: string | undefined,
      named: string | undefined
    ) => {
      if (dec !== undefined) {
        const cp = Number.parseInt(dec, 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10_ff_ff
          ? String.fromCodePoint(cp)
          : match;
      }
      if (hex !== undefined) {
        const cp = Number.parseInt(hex, 16);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10_ff_ff
          ? String.fromCodePoint(cp)
          : match;
      }
      switch (named) {
        case 'amp': {
          return '&';
        }
        case 'apos': {
          return "'";
        }
        case 'gt': {
          return '>';
        }
        case 'lt': {
          return '<';
        }
        case 'nbsp': {
          return '\u00A0';
        }
        case 'quot': {
          return '"';
        }
        default: {
          return match;
        }
      }
    }
  );

function parseTagAttributesMap(rawAttrs: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const n = rawAttrs.length;
  let i = 0;
  while (i < n) {
    while (i < n && rawAttrs.charCodeAt(i) <= 32) i += 1;
    if (i >= n || rawAttrs[i] === '/') break;
    const nameStart = i;
    while (
      i < n &&
      rawAttrs.charCodeAt(i) > 32 &&
      rawAttrs[i] !== '=' &&
      rawAttrs[i] !== '/'
    ) {
      i += 1;
    }
    const name = rawAttrs.slice(nameStart, i).toLowerCase();
    while (i < n && rawAttrs.charCodeAt(i) <= 32) i += 1;
    let value = '';
    if (i < n && rawAttrs[i] === '=') {
      i += 1;
      while (i < n && rawAttrs.charCodeAt(i) <= 32) i += 1;
      if (i < n && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i];
        i += 1;
        const valStart = i;
        const closeQuote = rawAttrs.indexOf(quote, i);
        if (closeQuote === -1) {
          value = rawAttrs.slice(valStart);
          i = n;
        } else {
          value = rawAttrs.slice(valStart, closeQuote);
          i = closeQuote + 1;
        }
      } else {
        const valStart = i;
        while (i < n && rawAttrs.charCodeAt(i) > 32 && rawAttrs[i] !== '/') {
          i += 1;
        }
        value = rawAttrs.slice(valStart, i);
      }
    }
    if (name) {
      attrs.set(name, decodeHtmlEntities(value));
    }
  }
  return attrs;
}

function matchesHtmlRule(
  tagName: string,
  attrs: ReadonlyMap<string, string>,
  fmt: PluginHtmlFormatEntry
): boolean {
  if (!fmt.match || fmt.match.length === 0) return false;
  for (const rule of fmt.match) {
    if (rule.tag && rule.tag.toLowerCase() !== tagName) continue;
    let attrsMatch = true;
    if (rule.attributes) {
      for (const [k, expected] of Object.entries(rule.attributes)) {
        const lowerKey = k.toLowerCase();
        if (expected === true) {
          if (!attrs.has(lowerKey)) {
            attrsMatch = false;
            break;
          }
        } else if (attrs.get(lowerKey) !== expected) {
          attrsMatch = false;
          break;
        }
      }
    }
    if (attrsMatch) return true;
  }
  return false;
}

function extractPluginDecodedHtmlElements(
  source: string,
  decoders: readonly PluginHtmlFormatEntry[]
): {
  readonly html: string;
  readonly replacements: ReadonlyMap<string, ElementNode>;
} {
  if (decoders.length === 0 || !source.includes('<')) {
    return { html: source, replacements: new Map() };
  }
  const replacements = new Map<string, ElementNode>();
  let out = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      out += source.slice(i);
      break;
    }
    if (lt > i) out += source.slice(i, lt);

    const nextCh = source[lt + 1];
    if (nextCh === '/' || nextCh === '!' || nextCh === '?' || !nextCh) {
      const gt = source.indexOf('>', lt + 1);
      if (gt === -1) {
        out += source.slice(lt);
        break;
      }
      out += source.slice(lt, gt + 1);
      i = gt + 1;
      continue;
    }

    // Find tag end respecting quoted attribute values
    let pos = lt + 1;
    let quote: string | null = null;
    while (pos < n) {
      const ch = source[pos];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      pos += 1;
    }
    if (pos >= n) {
      out += source.slice(lt);
      break;
    }

    const tagContent = source.slice(lt + 1, pos);
    const selfClosing = tagContent.trimEnd().endsWith('/');
    let tagEnd = 0;
    while (
      tagEnd < tagContent.length &&
      tagContent.charCodeAt(tagEnd) > 32 &&
      tagContent[tagEnd] !== '/'
    ) {
      tagEnd += 1;
    }
    const tagName = tagContent.slice(0, tagEnd).toLowerCase();
    const rawAttrs = tagContent.slice(tagEnd);
    const attrs = parseTagAttributesMap(rawAttrs);

    let decodedNode: ElementNode | null = null;
    for (const fmt of decoders) {
      if (!fmt.decode || !matchesHtmlRule(tagName, attrs, fmt)) continue;
      const result = fmt.decode({
        element: {
          getAttribute: (name: string) => attrs.get(name.toLowerCase()) ?? null,
        },
        preserve: () => {},
      });
      if (result && typeof result === 'object') {
        const rec = result as Record<string, unknown>;
        decodedNode = {
          ...(rec as unknown as ElementNode),
          children: Array.isArray(rec.children)
            ? (rec.children as Descendant[])
            : [{ text: '' }],
          type: typeof rec.type === 'string' ? rec.type : fmt.nodeType,
        };
        break;
      }
    }

    if (!decodedNode) {
      out += source.slice(lt, pos + 1);
      i = pos + 1;
      continue;
    }

    let afterClose = pos + 1;
    if (!selfClosing && !VOID_HTML_TAGS.has(tagName)) {
      let depth = 1;
      let scan = pos + 1;
      while (scan < n && depth > 0) {
        const nextLt = source.indexOf('<', scan);
        if (nextLt === -1) {
          scan = n;
          break;
        }
        let nextPos = nextLt + 1;
        let q: string | null = null;
        while (nextPos < n) {
          const c = source[nextPos];
          if (q) {
            if (c === q) q = null;
          } else if (c === '"' || c === "'") {
            q = c;
          } else if (c === '>') {
            break;
          }
          nextPos += 1;
        }
        if (nextPos >= n) {
          scan = n;
          break;
        }
        const innerTag = source.slice(nextLt + 1, nextPos).trim();
        if (innerTag.startsWith('/')) {
          const closeName = innerTag.slice(1).trim().toLowerCase();
          if (closeName === tagName) depth -= 1;
        } else if (
          !innerTag.startsWith('!') &&
          !innerTag.startsWith('?') &&
          !innerTag.endsWith('/')
        ) {
          let tEnd = 0;
          while (
            tEnd < innerTag.length &&
            innerTag.charCodeAt(tEnd) > 32 &&
            innerTag[tEnd] !== '/'
          ) {
            tEnd += 1;
          }
          if (innerTag.slice(0, tEnd).toLowerCase() === tagName) {
            depth += 1;
          }
        }
        scan = nextPos + 1;
      }
      afterClose = scan;
    }

    const token = `\uE000PHDEC_${replacements.size}\uE001`;
    replacements.set(token, decodedNode);
    out += token;
    i = afterClose;
  }

  return { html: out, replacements };
}

const DECODED_TOKEN_RE = /\uE000PHDEC_\d+\uE001/g;

function restorePluginDecodedNodes(
  nodes: readonly Descendant[],
  replacements: ReadonlyMap<string, ElementNode>
): Descendant[] {
  if (replacements.size === 0) return [...nodes];
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (isElementNode(node)) {
      const nextChildren = restorePluginDecodedNodes(
        node.children,
        replacements
      );
      out.push({
        ...node,
        children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
      });
      continue;
    }
    const { text } = node;
    if (!text.includes('\uE000PHDEC_')) {
      out.push(node);
      continue;
    }
    DECODED_TOKEN_RE.lastIndex = 0;
    let lastIdx = 0;
    let match: RegExpExecArray | null = DECODED_TOKEN_RE.exec(text);
    while (match !== null) {
      const before = text.slice(lastIdx, match.index);
      if (before.length > 0 || out.length === 0) {
        out.push({ ...node, text: before });
      }
      const replacement = replacements.get(match[0]);
      if (replacement) {
        out.push(replacement);
      }
      lastIdx = match.index + match[0].length;
      match = DECODED_TOKEN_RE.exec(text);
    }
    const after = text.slice(lastIdx);
    out.push({ ...node, text: after });
  }
  return out;
}

function collectReferencedHeadingFragments(
  nodes: readonly Descendant[]
): ReadonlySet<string> {
  const fragments = new Set<string>();
  const walk = (list: readonly Descendant[]) => {
    for (const desc of list) {
      if (!isElementNode(desc)) continue;
      const rawUrl =
        typeof desc.url === 'string'
          ? desc.url
          : typeof desc.href === 'string'
            ? desc.href
            : undefined;
      if (rawUrl?.startsWith('#')) {
        const rawFrag = rawUrl.slice(1);
        fragments.add(rawFrag);
        try {
          fragments.add(decodeURIComponent(rawFrag));
        } catch {
          // Keep raw fragment when percent-encoding is malformed.
        }
      }
      if (desc.children.length > 0) walk(desc.children);
    }
  };
  walk(nodes);
  return fragments;
}

function getHeadingTagName(node: ElementNode): string | null {
  if (/^h[1-6]$/.test(node.type)) return node.type;
  if (node.type === 'heading') {
    const rawLevel = (node as Readonly<Record<string, unknown>>).level;
    const lvl =
      typeof rawLevel === 'number' && rawLevel >= 1 && rawLevel <= 6
        ? Math.floor(rawLevel)
        : 1;
    return `h${lvl}`;
  }
  return null;
}

/** Serializes a document value or node list into an HTML string. */
export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[],
  options?: {
    readonly includeEditorAttrs?: boolean;
    readonly plugins?: readonly unknown[];
    readonly projection?: 'accepted' | 'proposed';
    readonly root?: string;
  }
): string {
  const includeEditorAttrs = options?.includeEditorAttrs === true;
  const nodes = resolveHtmlNodes(source, options);
  const referencedFragments = collectReferencedHeadingFragments(nodes);
  const formats = collectPluginHtmlFormats(options?.plugins);
  const encodersByType = new Map<string, PluginHtmlFormatEntry>();
  for (const fmt of formats) {
    if ((fmt.serialize || fmt.encode) && !encodersByType.has(fmt.nodeType)) {
      encodersByType.set(fmt.nodeType, fmt);
    }
  }

  const encodedTokens = new Map<string, string>();
  const substitutePluginNodes = (list: readonly Descendant[]): Descendant[] =>
    list.map((desc) => {
      if (!isElementNode(desc)) return desc;
      const fmt = encodersByType.get(desc.type);
      if (fmt) {
        const rendered = renderPluginEncodedHtml(fmt, desc);
        if (rendered !== null) {
          const token = `\uE000PHENC_${encodedTokens.size}\uE001`;
          encodedTokens.set(token, rendered);
          return { text: token };
        }
      }
      if (desc.children.length === 0) return desc;
      const nextChildren = substitutePluginNodes(desc.children);
      return { ...desc, children: nextChildren };
    });

  const preparedNodes =
    encodersByType.size > 0 ? substitutePluginNodes(nodes) : nodes;

  let out = '';
  for (let i = 0; i < preparedNodes.length; i += 1) {
    const rawNode = nodes[i];
    let rendered = renderHtmlNodeWithDataImages(
      preparedNodes[i],
      [i],
      includeEditorAttrs
    );
    if (isElementNode(rawNode)) {
      const headingTag = getHeadingTagName(rawNode);
      if (headingTag) {
        const rec = rawNode as Readonly<Record<string, unknown>>;
        const bookmark =
          typeof rec.bookmark === 'string' && rec.bookmark.trim().length > 0
            ? rec.bookmark.trim()
            : null;
        const nodeId =
          typeof rec.id === 'string' &&
          rec.id.trim().length > 0 &&
          !rec.id.startsWith('fill.')
            ? rec.id
            : null;
        let extraAttrs = '';
        if (bookmark) {
          extraAttrs = ` id="${escapeHtmlAttrValue(bookmark)}" data-bookmark="${escapeHtmlAttrValue(bookmark)}"`;
        } else if (nodeId && referencedFragments.has(`heading-${nodeId}`)) {
          extraAttrs = ` id="${escapeHtmlAttrValue(`heading-${nodeId}`)}"`;
        }
        if (extraAttrs) {
          const openPrefix = `<${headingTag}`;
          if (rendered.startsWith(openPrefix)) {
            rendered = `${openPrefix}${extraAttrs}${rendered.slice(openPrefix.length)}`;
          }
        }
      }
    }
    out += rendered;
  }
  let html = includeEditorAttrs ? out : stripEditorAttrsFromHtml(out);
  for (const [token, rendered] of encodedTokens) {
    html = html.replaceAll(token, rendered);
  }
  return html;
}

function resolveHtmlLimit(
  options: HtmlParseOptions | undefined,
  key: keyof HtmlParseLimits
):
  | { readonly invalid: true }
  | { readonly invalid: false; readonly value?: number } {
  const nested = options?.limits?.[key];
  const direct = (options as Partial<HtmlParseLimits> | undefined)?.[key];
  const raw = nested !== undefined ? nested : direct;
  if (raw === undefined) return { invalid: false, value: undefined };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return { invalid: true };
  }
  return { invalid: false, value: Math.floor(raw) };
}

function measureHtmlTreeStats(
  nodes: readonly Descendant[],
  depth = 1
): { readonly maxDepth: number; readonly nodeCount: number } {
  let maxDepth = 0;
  let nodeCount = 0;
  for (const node of nodes) {
    nodeCount += 1;
    if (depth > maxDepth) maxDepth = depth;
    if (isElementNode(node) && node.children.length > 0) {
      const { maxDepth: childDepth, nodeCount: childCount } =
        measureHtmlTreeStats(node.children, depth + 1);
      nodeCount += childCount;
      if (childDepth > maxDepth) maxDepth = childDepth;
    }
  }
  return { maxDepth, nodeCount };
}

const P_AUTO_CLOSE_TAGS: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
]);

function popOpenTag(openStack: string[], tagCounts: Map<string, number>): void {
  const popped = openStack.pop();
  if (popped === undefined) return;
  const next = (tagCounts.get(popped) ?? 1) - 1;
  if (next <= 0) tagCounts.delete(popped);
  else tagCounts.set(popped, next);
}

function popImpliedOpenTag(
  openStack: string[],
  tagCounts: Map<string, number>,
  match: (t: string) => boolean,
  stop: (t: string) => boolean
): void {
  for (let k = openStack.length - 1; k >= 0; k -= 1) {
    const cur = openStack[k];
    if (match(cur)) {
      while (openStack.length > k) popOpenTag(openStack, tagCounts);
      return;
    }
    if (stop(cur)) return;
  }
}

function autoCloseImpliedTag(
  openStack: string[],
  tagCounts: Map<string, number>,
  tag: string
): void {
  if (P_AUTO_CLOSE_TAGS.has(tag)) {
    if ((tagCounts.get('p') ?? 0) === 0) return;
    popImpliedOpenTag(
      openStack,
      tagCounts,
      (t) => t === 'p',
      (t) => t === 'table' || t === 'td' || t === 'th' || t === 'caption'
    );
  } else if (tag === 'li') {
    if ((tagCounts.get('li') ?? 0) === 0) return;
    popImpliedOpenTag(
      openStack,
      tagCounts,
      (t) => t === 'li',
      (t) => t === 'ul' || t === 'ol' || t === 'menu'
    );
  } else if (tag === 'td' || tag === 'th') {
    if ((tagCounts.get('td') ?? 0) === 0 && (tagCounts.get('th') ?? 0) === 0) {
      return;
    }
    popImpliedOpenTag(
      openStack,
      tagCounts,
      (t) => t === 'td' || t === 'th',
      (t) => t === 'tr' || t === 'table'
    );
  } else if (tag === 'tr') {
    if ((tagCounts.get('tr') ?? 0) === 0) return;
    popImpliedOpenTag(
      openStack,
      tagCounts,
      (t) => t === 'tr',
      (t) => t === 'table' || t === 'tbody' || t === 'thead' || t === 'tfoot'
    );
  }
}

function inspectHtmlSecurityAndDepth(source: string): {
  readonly hasUnsafeAttr: boolean;
  readonly hasUnsafeTag: boolean;
  readonly maxTagDepth: number;
  readonly unsafeTags: readonly string[];
} {
  let hasUnsafeTag = false;
  let hasUnsafeAttr = false;
  let maxTagDepth = 0;
  const openStack: string[] = [];
  const tagCounts = new Map<string, number>();
  const unsafeTagSet = new Set<string>();

  scanHtmlTokens(source, {
    onSkipRawTag: (tag, _rawAttrs, isClose) => {
      if (!isClose) {
        hasUnsafeTag = true;
        unsafeTagSet.add(tag);
      }
    },
    onTag: (tag, rawAttrs, isClose) => {
      if (isClose) {
        if ((tagCounts.get(tag) ?? 0) === 0) return;
        const idx = openStack.lastIndexOf(tag);
        if (idx !== -1) {
          while (openStack.length > idx) popOpenTag(openStack, tagCounts);
        }
        return;
      }

      if (UNSAFE_HTML_TAGS.has(tag)) {
        hasUnsafeTag = true;
        unsafeTagSet.add(tag);
      }

      if (rawAttrs.length > 0 && !hasUnsafeAttr) {
        forEachHtmlAttr(rawAttrs, (attrName, attrVal) => {
          if (attrName.startsWith('on') || UNSAFE_EXACT_ATTRS.has(attrName)) {
            hasUnsafeAttr = true;
            return false;
          }
          if (attrName === 'srcset') {
            if (attrVal.trim().length > 0 && sanitizeSrcset(attrVal) === null) {
              hasUnsafeAttr = true;
              return false;
            }
          } else if (URL_ATTRS.has(attrName)) {
            if (attrVal.trim().length > 0 && sanitizeUrl(attrVal) === null) {
              hasUnsafeAttr = true;
              return false;
            }
          } else if (attrName === 'style' && isUnsafeStyleAttr(attrVal)) {
            hasUnsafeAttr = true;
            return false;
          }
          return true;
        });
      }

      autoCloseImpliedTag(openStack, tagCounts, tag);
      if (!VOID_HTML_TAGS.has(tag)) {
        openStack.push(tag);
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        if (openStack.length > maxTagDepth) maxTagDepth = openStack.length;
      } else {
        const leafDepth = openStack.length + 1;
        if (leafDepth > maxTagDepth) maxTagDepth = leafDepth;
      }
    },
    onText: () => {},
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return {
    hasUnsafeAttr,
    hasUnsafeTag,
    maxTagDepth,
    unsafeTags: [...unsafeTagSet],
  };
}

const failLimit = (
  limit: keyof HtmlParseLimits,
  actual: number,
  maximum: number,
  message: string,
  warnings: readonly HtmlWarningDiagnostic[] = []
) => ({
  diagnostics: Object.freeze([
    {
      actual,
      code: 'html-limit-exceeded',
      limit,
      maximum,
      message,
      severity: 'error',
    } as const,
    ...warnings,
  ] as const),
  ok: false as const,
});

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

function unwrapInvalidLinks(nodes: readonly Descendant[]): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!isElementNode(node)) {
      out.push(node);
      continue;
    }
    const nextChildren = unwrapInvalidLinks(node.children);
    if (node.type === 'link') {
      const safe =
        typeof node.url === 'string' &&
        !node.url.includes('\\') &&
        !hasLoneSurrogate(node.url)
          ? sanitizeUrl(node.url)
          : null;
      if (!safe) {
        out.push(...nextChildren);
        continue;
      }
      if (safe !== node.url || nextChildren !== node.children) {
        out.push({
          ...node,
          children: nextChildren,
          url: safe,
        });
        continue;
      }
    }
    out.push(
      nextChildren === node.children
        ? node
        : { ...node, children: nextChildren }
    );
  }
  return out;
}

function parseHtmlNodesBounded(
  source: string,
  options?: HtmlParseOptions
):
  | {
      readonly diagnostics: readonly HtmlWarningDiagnostic[];
      readonly nodes: Descendant[];
      readonly ok: true;
    }
  | {
      readonly diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      readonly ok: false;
    } {
  const maxBytesLim = resolveHtmlLimit(options, 'maxBytes');
  if (maxBytesLim.invalid) {
    return failLimit('maxBytes', source.length, 0, 'Invalid maxBytes limit.');
  }
  const maxDepthLim = resolveHtmlLimit(options, 'maxDepth');
  if (maxDepthLim.invalid) {
    return failLimit('maxDepth', 0, 0, 'Invalid maxDepth limit.');
  }
  const maxNodesLim = resolveHtmlLimit(options, 'maxNodes');
  if (maxNodesLim.invalid) {
    return failLimit('maxNodes', 0, 0, 'Invalid maxNodes limit.');
  }

  const maxBytes = maxBytesLim.value;
  if (maxBytes !== undefined) {
    const actualBytes = utf8ByteLengthBounded(source, maxBytes);
    if (actualBytes > maxBytes) {
      return failLimit(
        'maxBytes',
        actualBytes,
        maxBytes,
        `HTML input size (${actualBytes} bytes) exceeds maxBytes (${maxBytes}).`
      );
    }
  }

  const lossPolicy = options?.lossPolicy ?? 'allow';
  const warnings: HtmlWarningDiagnostic[] = [];
  const errors: HtmlErrorDiagnostic[] = [];
  const pushUnsafe = (
    kind: 'attribute' | 'element',
    message: string,
    tag?: string
  ) => {
    const base = {
      action: 'removed' as const,
      code: 'html-unsafe-content' as const,
      impact: 'lossy' as const,
      kind,
      message,
      ...(tag !== undefined
        ? {
            source: {
              kind: 'tree' as const,
              path: [] as readonly number[],
              tag,
            },
          }
        : {}),
    };
    if (lossPolicy === 'reject') errors.push({ ...base, severity: 'error' });
    else warnings.push({ ...base, severity: 'warning' });
  };

  const scan = inspectHtmlSecurityAndDepth(source);
  if (scan.unsafeTags.length > 0) {
    for (const tag of scan.unsafeTags) {
      pushUnsafe(
        'element',
        `Removed unsafe HTML element <${tag}> during parsing.`,
        tag
      );
    }
  } else if (scan.hasUnsafeTag) {
    pushUnsafe('element', 'Unsafe HTML element removed during parsing.');
  }
  if (scan.hasUnsafeAttr) {
    pushUnsafe(
      'attribute',
      'Unsafe HTML attribute or URL removed during parsing.'
    );
  }
  if (errors.length > 0) {
    return {
      diagnostics: Object.freeze([
        errors[0],
        ...errors.slice(1),
        ...warnings,
      ] as const),
      ok: false,
    };
  }

  const maxDepth = maxDepthLim.value;
  if (maxDepth !== undefined && scan.maxTagDepth > maxDepth) {
    return failLimit(
      'maxDepth',
      scan.maxTagDepth,
      maxDepth,
      `HTML nesting depth (${scan.maxTagDepth}) exceeds maxDepth (${maxDepth}).`,
      warnings
    );
  }

  const pluginDecoders = collectPluginHtmlFormats(options?.plugins).filter(
    (fmt) => Boolean(fmt.decode && fmt.match && fmt.match.length > 0)
  );
  const extracted =
    pluginDecoders.length > 0
      ? extractPluginDecodedHtmlElements(source, pluginDecoders)
      : { html: source, replacements: new Map<string, ElementNode>() };
  const rawNodes = unwrapInvalidLinks(compileHtmlToNodes(extracted.html));
  const nodes = restorePluginDecodedNodes(rawNodes, extracted.replacements);
  const maxNodes = maxNodesLim.value;
  if (maxDepth !== undefined || maxNodes !== undefined) {
    const stats = measureHtmlTreeStats(nodes);
    if (maxDepth !== undefined && stats.maxDepth > maxDepth) {
      return failLimit(
        'maxDepth',
        stats.maxDepth,
        maxDepth,
        `HTML tree depth (${stats.maxDepth}) exceeds maxDepth (${maxDepth}).`,
        warnings
      );
    }
    if (maxNodes !== undefined && stats.nodeCount > maxNodes) {
      return failLimit(
        'maxNodes',
        stats.nodeCount,
        maxNodes,
        `HTML node count (${stats.nodeCount}) exceeds maxNodes (${maxNodes}).`,
        warnings
      );
    }
  }

  return {
    diagnostics: Object.freeze(warnings),
    nodes,
    ok: true,
  };
}

/** Parse semantic HTML into a Plate document result. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  const parsed = parseHtmlNodesBounded(source, options);
  if (!parsed.ok) {
    return Object.freeze({
      diagnostics: parsed.diagnostics,
      ok: false as const,
    });
  }
  return Object.freeze({
    diagnostics: parsed.diagnostics,
    document: { children: parsed.nodes },
    ok: true as const,
  });
}

/** Serialize a Plate document or node list into semantic HTML. */
export function serializeHtml(
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): HtmlSerializeResult {
  return Object.freeze({
    data: serializeNodesToHtml(source, {
      includeEditorAttrs: options?.includeEditorAttrs === true,
      plugins: options?.plugins,
      projection: options?.projection,
    }),
    diagnostics: Object.freeze([]),
    ok: true,
  });
}

/** Editor plugin providing HTML parsing, deserialization, and serialization APIs. */
export const HtmlPlugin = definePlugin({
  api: ({ editor }): HtmlApi => {
    const getEditorPlugins = () =>
      editor.kit?.pluginsOrdered?.map((entry) => entry.handle);
    return {
      deserialize: (html: string) => {
        const res = parseHtmlNodesBounded(html, {
          plugins: getEditorPlugins(),
        });
        return res.ok ? res.nodes : compileHtmlToNodes(html);
      },
      parse: (
        source: string,
        options?: HtmlEditorParseOptions
      ): HtmlDocumentParseResult =>
        parseHtml(source, {
          ...options,
          plugins: getEditorPlugins(),
        }),
      parseSlice: (
        source: string,
        options?: HtmlEditorParseOptions
      ): HtmlSliceParseResult => {
        const parsed = parseHtmlNodesBounded(source, {
          ...options,
          plugins: getEditorPlugins(),
        });
        if (!parsed.ok) {
          return Object.freeze({
            diagnostics: parsed.diagnostics,
            ok: false as const,
          });
        }
        return Object.freeze({
          diagnostics: parsed.diagnostics,
          ok: true as const,
          slice: {
            content: parsed.nodes,
            openEnd: 0,
            openStart: 0,
          },
        });
      },
      serialize: (
        sourceOrOptions?:
          | DocumentValue
          | (HtmlEditorSerializeOptions & {
              readonly includeEditorAttrs?: boolean;
            })
          | readonly Descendant[]
      ): HtmlSerializeResult => {
        const isDirectSource =
          sourceOrOptions !== undefined &&
          (Array.isArray(sourceOrOptions) ||
            (typeof sourceOrOptions === 'object' &&
              'children' in sourceOrOptions));
        const opts = isDirectSource
          ? undefined
          : (sourceOrOptions as
              | (HtmlEditorSerializeOptions & {
                  readonly includeEditorAttrs?: boolean;
                })
              | undefined);
        const target = isDirectSource
          ? (sourceOrOptions as DocumentValue | readonly Descendant[])
          : (opts?.document ?? editor.read.value());
        return serializeHtml(target, {
          ...opts,
          plugins: getEditorPlugins(),
        });
      },
    };
  },
  formats: {
    html: {
      deserialize: (input) =>
        typeof input === 'string' ? compileHtmlToNodes(input) : [],
      serialize: (node) =>
        serializeNodesToHtml(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'html',
});

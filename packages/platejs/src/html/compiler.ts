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
  decodeHtmlEntities,
  forEachHtmlAttr,
  parseHtmlAttrs,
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
  if (lowerName.startsWith('data-editor-html-')) return false;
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

interface HtmlMatchRule {
  readonly attributes?: Readonly<Record<string, boolean | string>>;
  readonly tag?: string | readonly string[];
}

interface HtmlElementLike {
  readonly attributes: Readonly<Record<string, string>>;
  readonly getAttribute: (name: string) => string | null;
  readonly hasAttribute: (name: string) => boolean;
  readonly tagName: string;
  readonly textContent: string;
}

interface HtmlEncodedDescriptor {
  readonly attributes?: Readonly<Record<string, boolean | string | undefined>>;
  readonly children?: unknown;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag?: string;
}

interface HtmlPrepareNodeLike {
  readonly nodeType: 1 | 3;
  readonly previousSibling: HtmlPrepareNodeLike | null;
  readonly nextSibling: HtmlPrepareNodeLike | null;
  textContent: string;
  readonly remove: () => void;
}

interface HtmlPrepareElementLike extends HtmlPrepareNodeLike {
  readonly nodeType: 1;
  readonly tagName: string;
  id: string;
  readonly before: (...nodes: Array<HtmlAstNode | HtmlPrepareNodeLike>) => void;
  readonly append: (...nodes: Array<HtmlAstNode | HtmlPrepareNodeLike>) => void;
  readonly replaceWith: (
    ...nodes: Array<HtmlAstNode | HtmlPrepareNodeLike>
  ) => void;
  readonly children: readonly HtmlPrepareElementLike[];
  readonly childNodes: readonly HtmlPrepareNodeLike[];
  readonly firstChild: HtmlPrepareNodeLike | null;
  readonly getAttribute: (name: string) => string | null;
  readonly setAttribute: (name: string, value: string) => void;
  readonly removeAttribute: (name: string) => void;
  readonly hasAttribute: (name: string) => boolean;
  readonly matches: (selector: string) => boolean;
  readonly querySelector: (selector: string) => HtmlPrepareElementLike | null;
  readonly querySelectorAll: (selector: string) => HtmlPrepareElementLike[];
}

interface HtmlPrepareDocumentLike {
  readonly createElement: (tag: string) => HtmlPrepareElementLike;
  readonly getElementById: (id: string) => HtmlPrepareElementLike | null;
  readonly querySelector: (selector: string) => HtmlPrepareElementLike | null;
  readonly querySelectorAll: (selector: string) => HtmlPrepareElementLike[];
}

interface ResolvedHtmlElementCodec {
  readonly decode?: (ctx: {
    readonly element: HtmlElementLike;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
  }) => unknown;
  readonly encode?: (ctx: {
    readonly content: unknown;
    readonly node: Record<string, unknown>;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
  }) => HtmlEncodedDescriptor | null | undefined;
  readonly isInline: boolean;
  readonly isVoid: boolean;
  readonly match: readonly HtmlMatchRule[];
  readonly order: number;
  readonly pluginState?: unknown;
  readonly prepareDocument?: (ctx: {
    readonly document: HtmlPrepareDocumentLike;
  }) => void;
  readonly priority: number;
  readonly serialize?: (node: unknown) => string;
  readonly type: string;
}

interface ResolvedHtmlPropertyCodec {
  readonly decode?: (ctx: {
    readonly element: HtmlElementLike;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
  }) => unknown;
  readonly encode?: (ctx: {
    readonly node: Record<string, unknown>;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
    readonly value: unknown;
  }) => HtmlEncodedDescriptor | null | undefined;
  readonly match: readonly HtmlMatchRule[];
  readonly order: number;
  readonly pluginState?: unknown;
  readonly priority: number;
  readonly propKey: string;
}

interface ResolvedHtmlCodecs {
  readonly elementByType: ReadonlyMap<string, ResolvedHtmlElementCodec>;
  readonly elementList: readonly ResolvedHtmlElementCodec[];
  readonly knownKeys: ReadonlySet<string>;
  readonly markByKey: ReadonlyMap<string, ResolvedHtmlPropertyCodec>;
  readonly markList: readonly ResolvedHtmlPropertyCodec[];
  readonly propertyByKey: ReadonlyMap<string, ResolvedHtmlPropertyCodec>;
  readonly propertyList: readonly ResolvedHtmlPropertyCodec[];
  readonly useHeadingLevel: boolean;
}

const LIST_AWARE_HTML_KEY = Symbol.for('platejs.vnext.listAwareHtml');

const HTML_CONTENT_SENTINEL = Symbol('editor.html.content');
const HTML_SLOT_MARKER = '__EDITOR_HTML_SLOT__';
const NOOP_PRESERVE = (..._keys: string[]): void => {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function escapeHtmlText(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function resolvePluginHtmlCodecs(
  plugins: readonly unknown[] | undefined
): ResolvedHtmlCodecs | null {
  if (!Array.isArray(plugins) || plugins.length === 0) return null;

  const elementByType = new Map<string, ResolvedHtmlElementCodec>();
  const markByKey = new Map<string, ResolvedHtmlPropertyCodec>();
  const propertyByKey = new Map<string, ResolvedHtmlPropertyCodec>();
  const seen = new Set<unknown>();
  const seenKeys = new Set<string>();
  let order = 0;

  const tryEvalSchema = (
    rawSchema: unknown
  ): Record<string, unknown> | null => {
    if (isRecord(rawSchema)) return rawSchema;
    if (typeof rawSchema !== 'function') return null;
    try {
      const evaluated = (
        rawSchema as (ctx: Record<string, unknown>) => unknown
      )({
        plugins: {
          blockContent: () => ({}),
          inlineContent: () => ({}),
        },
        targetElementTypes: [],
      });
      return isRecord(evaluated) ? evaluated : null;
    } catch {
      return null;
    }
  };

  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (!isRecord(item) || seen.has(item)) return;
    seen.add(item);

    const handle = isRecord(item.handle) ? item.handle : item;
    const spec = isRecord(handle.spec) ? handle.spec : handle;
    const opts = isRecord(item.options) ? item.options : {};
    const deps = spec.dependencies;
    if (Array.isArray(deps)) {
      for (const dep of deps) visit(dep);
    }
    const subPlugins = spec.plugins;
    if (Array.isArray(subPlugins)) {
      for (const child of subPlugins) visit(child);
    }

    const pluginKey =
      typeof spec.key === 'string' && spec.key.length > 0
        ? spec.key
        : typeof handle.key === 'string' && handle.key.length > 0
          ? handle.key
          : typeof spec.name === 'string' && spec.name.length > 0
            ? spec.name
            : '';
    if (!pluginKey) return;
    seenKeys.add(pluginKey);

    const schemaObj = tryEvalSchema(opts.schema ?? spec.schema);
    const schemaElement =
      schemaObj && isRecord(schemaObj.element) ? schemaObj.element : null;
    const schemaMark =
      schemaObj && isRecord(schemaObj.mark) ? schemaObj.mark : null;
    const schemaProps =
      schemaObj && isRecord(schemaObj.properties) ? schemaObj.properties : null;

    const nodeSpec = isRecord(spec.node) ? spec.node : null;
    const nodeType =
      typeof nodeSpec?.type === 'string' && nodeSpec.type.length > 0
        ? nodeSpec.type
        : typeof schemaElement?.type === 'string' &&
            schemaElement.type.length > 0
          ? schemaElement.type
          : pluginKey;
    seenKeys.add(nodeType);

    const resolveStateValue = (raw: unknown): unknown => {
      if (typeof raw === 'function') {
        try {
          return (raw as (ctx: Record<string, unknown>) => unknown)({
            options: opts,
          });
        } catch {
          return undefined;
        }
      }
      return raw;
    };
    const baseState = resolveStateValue(spec.initialState ?? spec.state);
    const optState = resolveStateValue(opts.initialState ?? opts.state);
    const pluginState =
      item.pluginState !== undefined
        ? item.pluginState
        : isRecord(baseState) && isRecord(optState)
          ? { ...baseState, ...optState }
          : (optState ?? baseState);

    const rawFormats =
      opts.formats ?? spec.formats ?? opts.codecs ?? spec.codecs;
    let resolvedFormats: Record<string, unknown> | null = null;
    if (typeof rawFormats === 'function') {
      try {
        const evaluated = (
          rawFormats as (ctx: Record<string, unknown>) => unknown
        )({
          defineFormats: (f: unknown) => f,
          options: opts,
          schema: { key: pluginKey, type: nodeType },
        });
        if (isRecord(evaluated)) resolvedFormats = evaluated;
      } catch {
        resolvedFormats = null;
      }
    } else if (isRecord(rawFormats)) {
      resolvedFormats = rawFormats;
    }

    const htmlCodec =
      resolvedFormats && isRecord(resolvedFormats.html)
        ? resolvedFormats.html
        : null;
    if (!htmlCodec || pluginKey === 'html' || nodeType === 'html') return;

    const rawMatch = Array.isArray(htmlCodec.match)
      ? (htmlCodec.match.filter(isRecord) as HtmlMatchRule[])
      : [];
    const priority =
      typeof htmlCodec.priority === 'number' &&
      Number.isFinite(htmlCodec.priority)
        ? htmlCodec.priority
        : 0;
    const decodeFn =
      typeof htmlCodec.decode === 'function'
        ? (htmlCodec.decode as ResolvedHtmlElementCodec['decode'])
        : undefined;
    const encodeFn =
      typeof htmlCodec.encode === 'function'
        ? (htmlCodec.encode as ResolvedHtmlElementCodec['encode'])
        : undefined;
    const prepareDocumentFn =
      typeof htmlCodec.prepareDocument === 'function'
        ? (htmlCodec.prepareDocument as ResolvedHtmlElementCodec['prepareDocument'])
        : undefined;
    const serializeFn =
      typeof htmlCodec.serialize === 'function'
        ? (htmlCodec.serialize as ResolvedHtmlElementCodec['serialize'])
        : undefined;

    if (schemaMark && !schemaElement && !nodeSpec?.type) {
      const markKey =
        typeof schemaMark.key === 'string' && schemaMark.key.length > 0
          ? schemaMark.key
          : pluginKey;
      order += 1;
      markByKey.set(markKey, {
        ...(decodeFn ? { decode: decodeFn } : {}),
        ...(encodeFn
          ? {
              encode:
                encodeFn as unknown as ResolvedHtmlPropertyCodec['encode'],
            }
          : {}),
        match: rawMatch,
        order,
        ...(pluginState !== undefined ? { pluginState } : {}),
        priority,
        propKey: markKey,
      });
      return;
    }

    const isPropertyOnly =
      Boolean(schemaProps) &&
      !schemaElement &&
      !nodeSpec?.type &&
      rawMatch.every((rule) => rule.tag === undefined);

    if (isPropertyOnly && schemaProps) {
      const propKeys = Object.keys(schemaProps);
      const propKey = propKeys.length === 1 ? propKeys[0] : pluginKey;
      order += 1;
      propertyByKey.set(propKey, {
        ...(decodeFn ? { decode: decodeFn } : {}),
        ...(encodeFn
          ? {
              encode:
                encodeFn as unknown as ResolvedHtmlPropertyCodec['encode'],
            }
          : {}),
        match: rawMatch,
        order,
        ...(pluginState !== undefined ? { pluginState } : {}),
        priority,
        propKey,
      });
      return;
    }

    const voidKind = schemaElement?.void;
    const isVoid =
      Boolean(nodeSpec?.void) ||
      voidKind === true ||
      voidKind === 'block' ||
      voidKind === 'inline' ||
      voidKind === 'markable-inline';
    const isInline =
      Boolean(nodeSpec?.inline) ||
      voidKind === 'inline' ||
      voidKind === 'markable-inline';

    order += 1;
    elementByType.set(nodeType, {
      ...(decodeFn ? { decode: decodeFn } : {}),
      ...(encodeFn ? { encode: encodeFn } : {}),
      isInline,
      isVoid,
      match: rawMatch,
      order,
      ...(pluginState !== undefined ? { pluginState } : {}),
      ...(prepareDocumentFn ? { prepareDocument: prepareDocumentFn } : {}),
      priority,
      ...(serializeFn ? { serialize: serializeFn } : {}),
      type: nodeType,
    });
  };

  for (const plugin of plugins) visit(plugin);

  if (seenKeys.has('equation') && !elementByType.has('equation')) {
    order += 1;
    elementByType.set('equation', {
      decode: ({ element, preserve }) => {
        preserve(
          'data-editor-html-equation',
          'data-editor-html-equation-latex'
        );
        const latex =
          element.getAttribute('data-editor-html-equation-latex') ??
          element.getAttribute('data-tex') ??
          '';
        return {
          children: [{ text: '' }],
          latex,
          type: 'equation',
        };
      },
      encode: ({ node, preserve }) => {
        preserve('latex');
        const latex =
          typeof node.latex === 'string'
            ? node.latex
            : typeof node.tex === 'string'
              ? node.tex
              : '';
        return {
          attributes: {
            'data-editor-html-equation': 'block',
            'data-editor-html-equation-latex': latex,
          },
          tag: 'div',
        };
      },
      isInline: false,
      isVoid: true,
      match: [{ attributes: { 'data-editor-html-equation': 'block' } }],
      order,
      priority: 12,
      type: 'equation',
    });
  }

  if (seenKeys.has('inlineEquation') && !elementByType.has('inlineEquation')) {
    order += 1;
    elementByType.set('inlineEquation', {
      decode: ({ element, preserve }) => {
        preserve(
          'data-editor-html-equation',
          'data-editor-html-equation-latex'
        );
        const latex =
          element.getAttribute('data-editor-html-equation-latex') ??
          element.getAttribute('data-tex') ??
          '';
        return {
          children: [{ text: '' }],
          latex,
          type: 'inlineEquation',
        };
      },
      encode: ({ node, preserve }) => {
        preserve('latex');
        const latex =
          typeof node.latex === 'string'
            ? node.latex
            : typeof node.tex === 'string'
              ? node.tex
              : '';
        return {
          attributes: {
            'data-editor-html-equation': '',
            'data-editor-html-equation-latex': latex,
          },
          tag: 'span',
        };
      },
      isInline: true,
      isVoid: true,
      match: [{ attributes: { 'data-editor-html-equation': '' } }],
      order,
      priority: 11,
      type: 'inlineEquation',
    });
  }

  if (
    elementByType.size === 0 &&
    markByKey.size === 0 &&
    propertyByKey.size === 0
  ) {
    return null;
  }

  const elementList = [...elementByType.values()].sort(
    (a, b) => b.priority - a.priority || a.order - b.order
  );
  const markList = [...markByKey.values()].sort(
    (a, b) => b.priority - a.priority || a.order - b.order
  );
  const propertyList = [...propertyByKey.values()].sort(
    (a, b) => b.priority - a.priority || a.order - b.order
  );
  const useHeadingLevel = seenKeys.has('heading') && !seenKeys.has('h1');

  return {
    elementByType,
    elementList,
    knownKeys: seenKeys,
    markByKey,
    markList,
    propertyByKey,
    propertyList,
    useHeadingLevel,
  };
}

function matchesHtmlRules(
  rules: readonly HtmlMatchRule[],
  tag: string,
  attrs: Readonly<Record<string, string>>
): boolean {
  if (rules.length === 0) return false;
  const lowerTag = tag.toLowerCase();
  for (const rule of rules) {
    if (rule.tag !== undefined) {
      if (Array.isArray(rule.tag)) {
        if (!rule.tag.some((t) => t.toLowerCase() === lowerTag)) continue;
      } else if (
        typeof rule.tag === 'string' &&
        rule.tag.toLowerCase() !== lowerTag
      ) {
        continue;
      }
    }
    let attrsMatch = true;
    if (rule.attributes) {
      for (const [k, expected] of Object.entries(rule.attributes)) {
        const lowerKey = k.toLowerCase();
        const has = Object.hasOwn(attrs, lowerKey);
        if (expected === true) {
          if (!has) {
            attrsMatch = false;
            break;
          }
        } else if (expected === false) {
          if (has) {
            attrsMatch = false;
            break;
          }
        } else if (!has || attrs[lowerKey] !== expected) {
          attrsMatch = false;
          break;
        }
      }
    }
    if (attrsMatch) return true;
  }
  return false;
}

function formatEncodedStyle(
  style: Readonly<Record<string, string | number | undefined>> | undefined
): string {
  if (!style) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined || v === null || v === '') continue;
    const cssProp = k.startsWith('--')
      ? k
      : k.replace(/[A-Z]/gu, (ch) => `-${ch.toLowerCase()}`);
    parts.push(`${cssProp}:${String(v)}`);
  }
  return parts.join(';');
}

function formatEncodedAttrs(
  attrs: Readonly<Record<string, boolean | string | undefined>> | undefined,
  style?: Readonly<Record<string, string | number | undefined>>
): string {
  let out = '';
  const extraStyle = formatEncodedStyle(style);
  let emittedStyle = false;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (v === true) {
        out += ` ${k}`;
      } else if (k.toLowerCase() === 'style' && extraStyle) {
        emittedStyle = true;
        const merged = v ? `${v};${extraStyle}` : extraStyle;
        out += ` style="${escapeHtmlAttrValue(merged)}"`;
      } else {
        out += ` ${k}="${escapeHtmlAttrValue(String(v))}"`;
      }
    }
  }
  if (extraStyle && !emittedStyle) {
    out += ` style="${escapeHtmlAttrValue(extraStyle)}"`;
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

function applyHeadingAnchorAttrs(
  node: Descendant,
  rendered: string,
  referencedFragments: ReadonlySet<string>
): string {
  if (!isElementNode(node)) return rendered;
  const headingTag = getHeadingTagName(node);
  if (!headingTag) return rendered;
  const rec = node as Readonly<Record<string, unknown>>;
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
  if (!extraAttrs) return rendered;
  const openPrefix = `<${headingTag}`;
  if (rendered.startsWith(openPrefix)) {
    const gt = rendered.indexOf('>', openPrefix.length);
    const openTag = gt !== -1 ? rendered.slice(0, gt) : rendered;
    if (openTag.includes(' id=')) return rendered;
    return `${openPrefix}${extraAttrs}${rendered.slice(openPrefix.length)}`;
  }
  return rendered;
}

function renderEncodedDescriptor(
  desc: unknown,
  childrenHtml: string,
  extraAttrs?: Readonly<Record<string, boolean | string | undefined>>
): string {
  if (desc === null || desc === undefined || desc === false) return '';
  if (desc === HTML_CONTENT_SENTINEL) return childrenHtml;
  if (typeof desc === 'string') return escapeHtmlText(desc);
  if (Array.isArray(desc)) {
    return desc
      .map((item) => renderEncodedDescriptor(item, childrenHtml))
      .join('');
  }
  if (!isRecord(desc)) return '';
  if (typeof desc.text === 'string' && typeof desc.tag !== 'string') {
    return escapeHtmlText(desc.text);
  }
  if (typeof desc.tag !== 'string' || desc.tag.length === 0) return '';
  const tag = desc.tag.toLowerCase();
  const mergedAttrs: Record<string, boolean | string | undefined> = {
    ...extraAttrs,
    ...(isRecord(desc.attributes)
      ? (desc.attributes as Record<string, boolean | string | undefined>)
      : {}),
  };
  const styleObj = isRecord(desc.style)
    ? (desc.style as Record<string, string | number | undefined>)
    : undefined;
  const attrsStr = formatEncodedAttrs(mergedAttrs, styleObj);
  if (VOID_HTML_TAGS.has(tag)) {
    return `<${tag}${attrsStr}>`;
  }
  const inner =
    desc.children !== undefined
      ? renderEncodedDescriptor(desc.children, childrenHtml)
      : '';
  return `<${tag}${attrsStr}>${inner}</${tag}>`;
}

function injectAttrsIntoOpeningTag(
  html: string,
  extraAttrs: Readonly<Record<string, boolean | string | undefined>>
): string {
  const formatted = formatEncodedAttrs(extraAttrs);
  if (!formatted) return html;
  const lt = html.indexOf('<');
  if (lt === -1) return html;
  const gt = html.indexOf('>', lt + 1);
  if (gt === -1) return html;
  const isSelfClose = html[gt - 1] === '/';
  const insertAt = isSelfClose ? gt - 1 : gt;
  return `${html.slice(0, insertAt)}${formatted}${html.slice(insertAt)}`;
}

function serializeNodeWithCodecs(
  node: Descendant,
  path: readonly number[],
  includeEditorAttrs: boolean,
  codecs: ResolvedHtmlCodecs,
  referencedFragments: ReadonlySet<string>
): string {
  if (!isElementNode(node)) {
    let leafHtml = renderHtmlNodeWithDataImages(node, path, includeEditorAttrs);
    if (codecs.markList.length > 0) {
      const leafRec = node as Record<string, unknown>;
      for (const markCodec of codecs.markList) {
        const val = leafRec[markCodec.propKey];
        if (val === undefined || val === false || !markCodec.encode) continue;
        try {
          const encoded = markCodec.encode({
            node: leafRec,
            pluginState: markCodec.pluginState,
            preserve: NOOP_PRESERVE,
            value: val,
          });
          if (encoded) {
            leafHtml = renderEncodedDescriptor(encoded, leafHtml);
          }
        } catch {
          // Ignore failing mark encoder
        }
      }
    }
    return leafHtml;
  }
  const nodeRec = node as Record<string, unknown>;
  const extraAttrs: Record<string, boolean | string | undefined> = {};
  for (const propCodec of codecs.propertyList) {
    const val = nodeRec[propCodec.propKey];
    if (val === undefined || !propCodec.encode) continue;
    try {
      const encoded = propCodec.encode({
        node: nodeRec,
        pluginState: propCodec.pluginState,
        preserve: NOOP_PRESERVE,
        value: val,
      });
      if (encoded?.attributes) {
        for (const [k, v] of Object.entries(encoded.attributes)) {
          if (v !== undefined) extraAttrs[k] = v;
        }
      }
    } catch {
      // Ignore failing property encoder
    }
  }

  const childrenHtml = node.children
    .map((child, idx) =>
      serializeNodeWithCodecs(
        child,
        [...path, idx],
        includeEditorAttrs,
        codecs,
        referencedFragments
      )
    )
    .join('');

  const elCodec = codecs.elementByType.get(node.type);
  if (elCodec?.encode) {
    const encoded = elCodec.encode({
      content: HTML_CONTENT_SENTINEL,
      node: nodeRec,
      pluginState: elCodec.pluginState,
      preserve: NOOP_PRESERVE,
    });
    if (encoded) {
      return applyHeadingAnchorAttrs(
        node,
        renderEncodedDescriptor(encoded, childrenHtml, extraAttrs),
        referencedFragments
      );
    }
  }
  if (elCodec?.serialize) {
    const serialized = elCodec.serialize(node);
    if (typeof serialized === 'string') {
      const withExtra =
        Object.keys(extraAttrs).length > 0
          ? injectAttrsIntoOpeningTag(serialized, extraAttrs)
          : serialized;
      return applyHeadingAnchorAttrs(node, withExtra, referencedFragments);
    }
  }

  const shell = renderHtmlNodeWithDataImages(
    { ...node, children: [{ text: HTML_SLOT_MARKER }] },
    path,
    includeEditorAttrs
  );
  const slotIdx = shell.indexOf(HTML_SLOT_MARKER);
  const combined =
    slotIdx !== -1
      ? `${shell.slice(0, slotIdx)}${childrenHtml}${shell.slice(slotIdx + HTML_SLOT_MARKER.length)}`
      : renderHtmlNodeWithDataImages(node, path, includeEditorAttrs);
  const withExtra =
    Object.keys(extraAttrs).length > 0
      ? injectAttrsIntoOpeningTag(combined, extraAttrs)
      : combined;
  return applyHeadingAnchorAttrs(node, withExtra, referencedFragments);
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
  const codecs = resolvePluginHtmlCodecs(options?.plugins);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    out += codecs
      ? serializeNodeWithCodecs(
          nodes[i],
          [i],
          includeEditorAttrs,
          codecs,
          referencedFragments
        )
      : applyHeadingAnchorAttrs(
          nodes[i],
          renderHtmlNodeWithDataImages(nodes[i], [i], includeEditorAttrs),
          referencedFragments
        );
  }
  return includeEditorAttrs ? out : stripEditorAttrsFromHtml(out);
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

function inspectHtmlSecurityAndDepth(
  source: string,
  codecs: ResolvedHtmlCodecs | null = null
): {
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
  const voidCodecs = codecs?.elementList.filter((c) => c.isVoid) ?? [];
  let skipVoidTag: string | null = null;
  let skipVoidDepth = 0;

  scanHtmlTokens(source, {
    onSkipRawTag: (tag, _rawAttrs, isClose) => {
      if (skipVoidDepth > 0) return;
      if (!isClose) {
        hasUnsafeTag = true;
        unsafeTagSet.add(tag);
      }
    },
    onTag: (tag, rawAttrs, isClose) => {
      if (skipVoidDepth > 0) {
        if (tag === skipVoidTag) {
          if (isClose) {
            skipVoidDepth -= 1;
            if (skipVoidDepth === 0) skipVoidTag = null;
          } else if (!VOID_HTML_TAGS.has(tag)) {
            skipVoidDepth += 1;
          }
        }
        return;
      }
      if (isClose) {
        if ((tagCounts.get(tag) ?? 0) === 0) return;
        const idx = openStack.lastIndexOf(tag);
        if (idx !== -1) {
          while (openStack.length > idx) popOpenTag(openStack, tagCounts);
        }
        return;
      }

      if (voidCodecs.length > 0 && rawAttrs.length > 0) {
        const parsedAttrs = parseHtmlAttrs(rawAttrs);
        if (
          voidCodecs.some((c) => matchesHtmlRules(c.match, tag, parsedAttrs))
        ) {
          if (!VOID_HTML_TAGS.has(tag)) {
            skipVoidTag = tag;
            skipVoidDepth = 1;
          }
          const leafDepth = openStack.length + 1;
          if (leafDepth > maxTagDepth) maxTagDepth = leafDepth;
          return;
        }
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

type HtmlAstNode =
  | {
      readonly attrs: Record<string, string>;
      readonly children: HtmlAstNode[];
      readonly kind: 'element';
      readonly tag: string;
    }
  | { readonly kind: 'text'; readonly text: string };

const HTML_MARK_TAG_MAP: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  kbd: 'kbd',
  mark: 'highlight',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

function parseHtmlToAstWithCodecs(source: string): HtmlAstNode[] {
  const rootChildren: HtmlAstNode[] = [];
  const stack: Array<{
    readonly children: HtmlAstNode[];
    readonly tag: string;
  }> = [{ children: rootChildren, tag: '__root__' }];

  scanHtmlTokens(source, {
    onTag: (tag, rawAttrs, isClose) => {
      if (isClose) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tag === tag) {
            stack.length = i;
            break;
          }
        }
        return;
      }
      const attrs = rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {};
      const elNode: HtmlAstNode & { kind: 'element' } = {
        attrs,
        children: [],
        kind: 'element',
        tag,
      };
      const top = stack.at(-1);
      if (top) {
        top.children.push(elNode);
      }
      if (!VOID_HTML_TAGS.has(tag)) {
        stack.push({ children: elNode.children, tag });
      }
    },
    onText: (rawText) => {
      const decoded = decodeHtmlEntities(rawText);
      const top = stack.at(-1);
      if (decoded.length > 0 && top) {
        top.children.push({ kind: 'text', text: decoded });
      }
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return rootChildren;
}

function matchesSimpleAttrSelector(
  el: HtmlAstNode & { kind: 'element' },
  part: string
): boolean {
  const trimmed = part.trim();
  if (trimmed.startsWith('#')) {
    return el.attrs.id === trimmed.slice(1);
  }
  const match = /^([a-z0-9_-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(
    trimmed
  );
  if (!match) return el.tag.toLowerCase() === trimmed.toLowerCase();
  const [, tagPart, attrName, attrVal] = match;
  if (tagPart && el.tag.toLowerCase() !== tagPart.toLowerCase()) return false;
  const lowerAttr = attrName.toLowerCase();
  if (!Object.hasOwn(el.attrs, lowerAttr)) return false;
  return attrVal === undefined || el.attrs[lowerAttr] === attrVal;
}

function runAstPrepareDocument(
  rootChildren: HtmlAstNode[],
  prepareFns: ReadonlyArray<
    (ctx: { readonly document: HtmlPrepareDocumentLike }) => void
  >
): void {
  if (prepareFns.length === 0) return;

  const astByWrapper = new WeakMap<object, HtmlAstNode>();
  const wrapperByAst = new WeakMap<HtmlAstNode, HtmlPrepareNodeLike>();

  const unwrapAstNode = (
    input: HtmlAstNode | HtmlPrepareNodeLike
  ): HtmlAstNode | null => {
    if (!input || typeof input !== 'object') return null;
    const mapped = astByWrapper.get(input);
    if (mapped) return mapped;
    if (
      'kind' in input &&
      (input.kind === 'element' || input.kind === 'text')
    ) {
      return input;
    }
    return null;
  };

  const findParentList = (
    target: HtmlAstNode,
    list: HtmlAstNode[]
  ): HtmlAstNode[] | null => {
    if (list.includes(target)) return list;
    for (const item of list) {
      if (item.kind === 'element') {
        const found = findParentList(target, item.children);
        if (found) return found;
      }
    }
    return null;
  };

  const detachFromTree = (node: HtmlAstNode): void => {
    const prevList = findParentList(node, rootChildren);
    if (!prevList) return;
    const prevIdx = prevList.indexOf(node);
    if (prevIdx !== -1) prevList.splice(prevIdx, 1);
  };

  const matchesSelectorChain = (
    el: HtmlAstNode & { kind: 'element' },
    ancestors: ReadonlyArray<HtmlAstNode & { kind: 'element' }>,
    selector: string
  ): boolean => {
    for (const rawBranch of selector.split(',')) {
      const parts = rawBranch.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) continue;
      const lastPart = parts.at(-1);
      if (!lastPart || !matchesSimpleAttrSelector(el, lastPart)) continue;
      let partIdx = parts.length - 2;
      for (
        let ancIdx = ancestors.length - 1;
        ancIdx >= 0 && partIdx >= 0;
        ancIdx -= 1
      ) {
        if (matchesSimpleAttrSelector(ancestors[ancIdx], parts[partIdx])) {
          partIdx -= 1;
        }
      }
      if (partIdx < 0) return true;
    }
    return false;
  };

  const queryNodes = (
    scope: readonly HtmlAstNode[],
    selector: string,
    firstOnly: boolean
  ): HtmlPrepareElementLike[] => {
    const matches: HtmlPrepareElementLike[] = [];
    const visit = (
      nodes: readonly HtmlAstNode[],
      ancestors: ReadonlyArray<HtmlAstNode & { kind: 'element' }>
    ): void => {
      for (const node of nodes) {
        if (firstOnly && matches.length > 0) return;
        if (node.kind !== 'element') continue;
        if (matchesSelectorChain(node, ancestors, selector)) {
          matches.push(wrapElement(node));
          if (firstOnly) return;
        }
        visit(node.children, [...ancestors, node]);
      }
    };
    visit(scope, []);
    return matches;
  };

  const wrapNode = (node: HtmlAstNode): HtmlPrepareNodeLike => {
    if (node.kind === 'element') return wrapElement(node);
    const existing = wrapperByAst.get(node);
    if (existing) return existing;
    const textWrapper: HtmlPrepareNodeLike = {
      get nextSibling() {
        const parentList = findParentList(node, rootChildren);
        if (!parentList) return null;
        const idx = parentList.indexOf(node);
        return idx !== -1 && idx + 1 < parentList.length
          ? wrapNode(parentList[idx + 1])
          : null;
      },
      nodeType: 3,
      get previousSibling() {
        const parentList = findParentList(node, rootChildren);
        if (!parentList) return null;
        const idx = parentList.indexOf(node);
        return idx > 0 ? wrapNode(parentList[idx - 1]) : null;
      },
      remove: () => detachFromTree(node),
      get textContent() {
        return node.text;
      },
      set textContent(val: string) {
        (node as { text: string }).text = String(val);
      },
    };
    astByWrapper.set(textWrapper, node);
    wrapperByAst.set(node, textWrapper);
    return textWrapper;
  };

  const wrapElement = (
    el: HtmlAstNode & { kind: 'element' }
  ): HtmlPrepareElementLike => {
    const existing = wrapperByAst.get(el);
    if (existing) return existing as HtmlPrepareElementLike;
    const mutableAttrs = el.attrs;
    const elWrapper: HtmlPrepareElementLike = {
      append: (...nodes) => {
        for (const raw of nodes) {
          const inserted = unwrapAstNode(raw);
          if (!inserted) continue;
          detachFromTree(inserted);
          el.children.push(inserted);
        }
      },
      before: (...nodes) => {
        const parentList = findParentList(el, rootChildren);
        if (!parentList) return;
        for (const raw of nodes) {
          const inserted = unwrapAstNode(raw);
          if (!inserted) continue;
          detachFromTree(inserted);
          const idx = parentList.indexOf(el);
          if (idx !== -1) parentList.splice(idx, 0, inserted);
        }
      },
      get childNodes() {
        return el.children.map(wrapNode);
      },
      get children() {
        return el.children
          .filter(
            (c): c is HtmlAstNode & { kind: 'element' } => c.kind === 'element'
          )
          .map(wrapElement);
      },
      get firstChild() {
        return el.children[0] ? wrapNode(el.children[0]) : null;
      },
      getAttribute: (name: string) => {
        const lower = name.toLowerCase();
        return Object.hasOwn(mutableAttrs, lower) ? mutableAttrs[lower] : null;
      },
      hasAttribute: (name: string) =>
        Object.hasOwn(mutableAttrs, name.toLowerCase()),
      get id() {
        return mutableAttrs.id ?? '';
      },
      set id(val: string) {
        mutableAttrs.id = String(val);
      },
      matches: (selector: string) => matchesSelectorChain(el, [], selector),
      get nextSibling() {
        const parentList = findParentList(el, rootChildren);
        if (!parentList) return null;
        const idx = parentList.indexOf(el);
        return idx !== -1 && idx + 1 < parentList.length
          ? wrapNode(parentList[idx + 1])
          : null;
      },
      nodeType: 1,
      get previousSibling() {
        const parentList = findParentList(el, rootChildren);
        if (!parentList) return null;
        const idx = parentList.indexOf(el);
        return idx > 0 ? wrapNode(parentList[idx - 1]) : null;
      },
      querySelector: (selector: string) =>
        queryNodes(el.children, selector, true)[0] ?? null,
      querySelectorAll: (selector: string) =>
        queryNodes(el.children, selector, false),
      remove: () => detachFromTree(el),
      removeAttribute: (name: string) => {
        delete mutableAttrs[name.toLowerCase()];
      },
      replaceWith: (...nodes) => {
        const parentList = findParentList(el, rootChildren);
        if (!parentList) return;
        const unwrapped: HtmlAstNode[] = [];
        for (const raw of nodes) {
          const inserted = unwrapAstNode(raw);
          if (inserted && inserted !== el) {
            detachFromTree(inserted);
            unwrapped.push(inserted);
          }
        }
        const idx = parentList.indexOf(el);
        if (idx !== -1) parentList.splice(idx, 1, ...unwrapped);
      },
      setAttribute: (name: string, value: string) => {
        mutableAttrs[name.toLowerCase()] = String(value);
      },
      get tagName() {
        return el.tag.toUpperCase();
      },
      get textContent() {
        return astTextContent(el.children);
      },
      set textContent(val: string) {
        el.children.length = 0;
        if (val.length > 0) {
          el.children.push({ kind: 'text', text: String(val) });
        }
      },
    };
    astByWrapper.set(elWrapper, el);
    wrapperByAst.set(el, elWrapper);
    return elWrapper;
  };

  const documentLike: HtmlPrepareDocumentLike = {
    createElement: (tag: string) =>
      wrapElement({
        attrs: {},
        children: [],
        kind: 'element',
        tag: tag.toLowerCase(),
      }),
    getElementById: (id: string) =>
      queryNodes(rootChildren, `#${id}`, true)[0] ?? null,
    querySelector: (selector: string) =>
      queryNodes(rootChildren, selector, true)[0] ?? null,
    querySelectorAll: (selector: string) =>
      queryNodes(rootChildren, selector, false),
  };

  const seenPrepareSources = new Set<string>();
  const seenPrepareFns = new Set<unknown>();
  for (const fn of prepareFns) {
    if (seenPrepareFns.has(fn)) continue;
    seenPrepareFns.add(fn);
    const sourceKey = String(fn);
    if (seenPrepareSources.has(sourceKey)) continue;
    seenPrepareSources.add(sourceKey);
    try {
      fn({ document: documentLike });
    } catch {
      // Ignore prepareDocument errors on unsupported DOM methods
    }
  }
}

function astTextContent(nodes: readonly HtmlAstNode[]): string {
  let out = '';
  for (const n of nodes) {
    if (n.kind === 'text') out += n.text;
    else out += astTextContent(n.children);
  }
  return out;
}

function makeHtmlElementLike(
  el: HtmlAstNode & { kind: 'element' }
): HtmlElementLike {
  return {
    attributes: el.attrs,
    getAttribute: (name: string) => {
      const key = name.toLowerCase();
      return Object.hasOwn(el.attrs, key) ? el.attrs[key] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(el.attrs, name.toLowerCase()),
    tagName: el.tag.toUpperCase(),
    textContent: astTextContent(el.children),
  };
}

function normalizeInlineVoidSpacers(children: Descendant[]): Descendant[] {
  if (children.length === 0) return [{ text: '' }];
  const out: Descendant[] = [];
  for (const child of children) {
    const prev = out.at(-1);
    if (isElementNode(child)) {
      if (!prev || isElementNode(prev)) {
        out.push({ text: '' });
      }
      out.push(child);
    } else if (
      prev &&
      !isElementNode(prev) &&
      Object.keys(prev).length === Object.keys(child).length &&
      Object.keys(prev).every(
        (k) =>
          k === 'text' ||
          (prev as Record<string, unknown>)[k] ===
            (child as Record<string, unknown>)[k]
      )
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + child.text };
    } else {
      out.push(child);
    }
  }
  const last = out.at(-1);
  if (last && isElementNode(last)) {
    out.push({ text: '' });
  }
  return out;
}

function decodeHtmlWithCodecs(
  source: string,
  codecs: ResolvedHtmlCodecs
): Descendant[] {
  const ast = parseHtmlToAstWithCodecs(source);
  const prepareFns = codecs.elementList
    .map((c) => c.prepareDocument)
    .filter(
      (
        fn
      ): fn is (ctx: { readonly document: HtmlPrepareDocumentLike }) => void =>
        typeof fn === 'function'
    );
  runAstPrepareDocument(ast, prepareFns);

  const decodeMatchedProps = (
    el: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> => {
    const props: Record<string, unknown> = {};
    let elemLike: HtmlElementLike | null = null;
    for (const propCodec of codecs.propertyList) {
      if (!propCodec.decode) continue;
      if (!matchesHtmlRules(propCodec.match, el.tag, el.attrs)) continue;
      elemLike ??= makeHtmlElementLike(el);
      try {
        const val = propCodec.decode({
          element: elemLike,
          pluginState: propCodec.pluginState,
          preserve: NOOP_PRESERVE,
        });
        if (val !== undefined) {
          props[propCodec.propKey] = val;
        }
      } catch {
        // Ignore failing property decoder
      }
    }
    return props;
  };

  const matchElementCodec = (
    el: HtmlAstNode & { kind: 'element' }
  ): ResolvedHtmlElementCodec | null => {
    for (const codec of codecs.elementList) {
      if (matchesHtmlRules(codec.match, el.tag, el.attrs)) return codec;
    }
    return null;
  };

  const parseInlineStyleDecls = (
    raw: string | undefined
  ): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!raw) return out;
    for (const part of raw.split(';')) {
      const idx = part.indexOf(':');
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx + 1).trim();
      if (key && val) out[key] = val;
    }
    return out;
  };

  const applyInlineStyleMarks = (
    base: Readonly<Record<string, unknown>>,
    style: string | undefined
  ): Record<string, unknown> => {
    if (!style) return { ...base };
    const extra: Record<string, unknown> = { ...base };
    if (/font-weight\s*:\s*(?:bold|[6-9]\d\d)/i.test(style)) extra.bold = true;
    else if (/font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(style)) {
      delete extra.bold;
    }
    if (/font-style\s*:\s*italic/i.test(style)) extra.italic = true;
    if (/text-decoration[^;]*underline/i.test(style)) extra.underline = true;
    if (/text-decoration[^;]*line-through/i.test(style)) {
      extra.strikethrough = true;
    }
    const styleMap = parseInlineStyleDecls(style);
    if (codecs.knownKeys.has('fontSize') && styleMap['font-size']) {
      extra.fontSize = styleMap['font-size'];
    }
    if (codecs.knownKeys.has('color') && styleMap.color) {
      extra.color = styleMap.color;
    }
    if (
      codecs.knownKeys.has('backgroundColor') &&
      styleMap['background-color']
    ) {
      extra.backgroundColor = styleMap['background-color'];
    }
    if (codecs.knownKeys.has('fontFamily') && styleMap['font-family']) {
      extra.fontFamily = styleMap['font-family'];
    }
    return extra;
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Readonly<Record<string, unknown>>
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (node.kind === 'text') {
        if (node.text.length > 0) {
          out.push({ ...marks, text: node.text });
        }
        continue;
      }
      const matchedCodec = matchElementCodec(node);
      if (matchedCodec && matchedCodec.decode) {
        const decoded = matchedCodec.decode({
          element: makeHtmlElementLike(node),
          pluginState: matchedCodec.pluginState,
          preserve: NOOP_PRESERVE,
        });
        if (isRecord(decoded)) {
          const children = Array.isArray(decoded.children)
            ? (decoded.children as Descendant[])
            : matchedCodec.isVoid
              ? [{ text: '' }]
              : normalizeInlineVoidSpacers(decodeInline(node.children, {}));
          out.push({
            ...decoded,
            children: children.length > 0 ? children : [{ text: '' }],
            type:
              typeof decoded.type === 'string' && decoded.type.length > 0
                ? decoded.type
                : matchedCodec.type,
          });
          continue;
        }
      }
      if (node.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      const styledMarks = applyInlineStyleMarks(marks, node.attrs.style);
      if (codecs.markList.length > 0) {
        let matchedMarkCodec: ResolvedHtmlPropertyCodec | null = null;
        for (const mc of codecs.markList) {
          if (
            mc.match.length > 0 &&
            matchesHtmlRules(mc.match, node.tag, node.attrs)
          ) {
            matchedMarkCodec = mc;
            break;
          }
        }
        if (matchedMarkCodec?.decode) {
          let decodedMark: unknown;
          try {
            decodedMark = matchedMarkCodec.decode({
              element: makeHtmlElementLike(node),
              pluginState: matchedMarkCodec.pluginState,
              preserve: NOOP_PRESERVE,
            });
          } catch {
            decodedMark = undefined;
          }
          if (decodedMark !== undefined) {
            out.push(
              ...decodeInline(node.children, {
                ...styledMarks,
                [matchedMarkCodec.propKey]: decodedMark,
              })
            );
            continue;
          }
        }
      }
      const markKey = HTML_MARK_TAG_MAP[node.tag];
      if (markKey) {
        const isNormalWeightB =
          node.tag === 'b' &&
          typeof node.attrs.style === 'string' &&
          /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(node.attrs.style);
        const nextMarks = isNormalWeightB
          ? styledMarks
          : { ...styledMarks, [markKey]: true };
        out.push(...decodeInline(node.children, nextMarks));
        continue;
      }
      if (node.tag === 'a') {
        const href = node.attrs.href ? sanitizeUrl(node.attrs.href) : null;
        const inner = decodeInline(node.children, styledMarks);
        if (href) {
          out.push({
            children: inner.length > 0 ? inner : [{ text: '' }],
            ...(node.attrs.target ? { target: node.attrs.target } : {}),
            type: 'link',
            url: href,
          });
        } else {
          out.push(...inner);
        }
        continue;
      }
      out.push(...decodeInline(node.children, styledMarks));
    }
    return out;
  };

  const isInlineNode = (n: HtmlAstNode): boolean => {
    if (n.kind === 'text') return true;
    const codec = matchElementCodec(n);
    if (codec) return codec.isInline;
    return (
      n.tag === 'span' ||
      n.tag === 'a' ||
      n.tag === 'br' ||
      Object.hasOwn(HTML_MARK_TAG_MAP, n.tag)
    );
  };

  const decodeBlocks = (nodes: readonly HtmlAstNode[]): Descendant[] => {
    const out: Descendant[] = [];
    let pendingInline: HtmlAstNode[] = [];

    const flushInline = () => {
      if (pendingInline.length === 0) return;
      const hasNonWs = pendingInline.some(
        (n) => n.kind !== 'text' || n.text.trim().length > 0
      );
      if (hasNonWs) {
        out.push({
          children: normalizeInlineVoidSpacers(decodeInline(pendingInline, {})),
          type: 'paragraph',
        });
      }
      pendingInline = [];
    };

    for (const node of nodes) {
      if (node.kind === 'text') {
        if (node.text.trim().length > 0 || pendingInline.length > 0) {
          pendingInline.push(node);
        }
        continue;
      }

      const matchedCodec = matchElementCodec(node);
      if (matchedCodec && matchedCodec.isInline) {
        pendingInline.push(node);
        continue;
      }
      if (matchedCodec && matchedCodec.decode) {
        flushInline();
        const extraProps = decodeMatchedProps(node);
        const decoded = matchedCodec.decode({
          element: makeHtmlElementLike(node),
          pluginState: matchedCodec.pluginState,
          preserve: NOOP_PRESERVE,
        });
        if (isRecord(decoded)) {
          const children = Array.isArray(decoded.children)
            ? (decoded.children as Descendant[])
            : matchedCodec.isVoid
              ? [{ text: '' }]
              : decodeBlocks(node.children);
          out.push({
            ...extraProps,
            ...decoded,
            children: children.length > 0 ? children : [{ text: '' }],
            type:
              typeof decoded.type === 'string' && decoded.type.length > 0
                ? decoded.type
                : matchedCodec.type,
          });
          continue;
        }
      }

      if (isInlineNode(node)) {
        pendingInline.push(node);
        continue;
      }

      flushInline();
      const extraProps = decodeMatchedProps(node);
      const { tag } = node;

      if (tag === 'hr') {
        const hrType =
          codecs.knownKeys.has('horizontalRule') && !codecs.knownKeys.has('hr')
            ? 'horizontalRule'
            : 'hr';
        out.push({ ...extraProps, children: [{ text: '' }], type: hrType });
        continue;
      }
      if (tag === 'video' || tag === 'audio') {
        const rawSrc =
          node.attrs.src ??
          node.children.find(
            (
              child
            ): child is Extract<HtmlAstNode, { readonly kind: 'element' }> =>
              child.kind === 'element' &&
              child.tag === 'source' &&
              typeof child.attrs.src === 'string'
          )?.attrs.src;
        const safeSrc = rawSrc ? sanitizeUrl(rawSrc) : null;
        if (safeSrc) {
          out.push({
            ...extraProps,
            children: [{ text: '' }],
            type: tag,
            url: safeSrc,
          });
        }
        continue;
      }
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag.slice(1));
        out.push({
          ...extraProps,
          children: normalizeInlineVoidSpacers(decodeInline(node.children, {})),
          ...(codecs.useHeadingLevel
            ? { level, type: 'heading' }
            : { type: tag }),
        });
        continue;
      }
      if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        out.push({
          ...extraProps,
          children:
            inner.length > 0
              ? inner
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
        continue;
      }
      if (tag === 'p') {
        out.push({
          ...extraProps,
          children: normalizeInlineVoidSpacers(decodeInline(node.children, {})),
          type: 'paragraph',
        });
        continue;
      }
      if (
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'body' ||
        tag === 'html'
      ) {
        const isEditorRootWrapper =
          node.attrs['data-editor'] === 'true' ||
          node.attrs['data-editor-node'] === 'value';
        const hasBlockChild =
          isEditorRootWrapper || node.children.some((c) => !isInlineNode(c));
        if (hasBlockChild) {
          const inner = decodeBlocks(node.children);
          if (
            Object.keys(extraProps).length > 0 &&
            inner.length === 1 &&
            isElementNode(inner[0])
          ) {
            out.push({ ...extraProps, ...inner[0] });
          } else {
            out.push(...inner);
          }
        } else {
          out.push({
            ...extraProps,
            children: normalizeInlineVoidSpacers(
              decodeInline(node.children, {})
            ),
            type: 'paragraph',
          });
        }
        continue;
      }
      const fallback = decodeBlocks(node.children);
      out.push(...fallback);
    }

    flushInline();
    return out;
  };

  const decoded = decodeBlocks(ast);
  return decoded.length > 0
    ? decoded
    : [{ children: [{ text: '' }], type: 'paragraph' }];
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

  const codecs = resolvePluginHtmlCodecs(options?.plugins);
  const scan = inspectHtmlSecurityAndDepth(source, codecs);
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

  const rawNodes = codecs
    ? decodeHtmlWithCodecs(source, codecs)
    : compileHtmlToNodes(source);
  const nodes = unwrapInvalidLinks(rawNodes);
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
  activate: ({ editor }) => {
    const htmlApi = (
      editor as {
        readonly api?: { readonly html?: Record<string, unknown> };
      }
    ).api?.html;
    const pluginApi = (
      editor as {
        readonly plugin?: (handle: unknown) => {
          readonly api?: Record<string, unknown>;
        };
      }
    ).plugin?.(HtmlPlugin)?.api;
    if (htmlApi && pluginApi) {
      const hasListAwareHtml = Boolean(
        (htmlApi as Record<symbol, unknown>)[LIST_AWARE_HTML_KEY]
      );
      if (!hasListAwareHtml) {
        if (typeof pluginApi.deserialize === 'function') {
          htmlApi.deserialize = pluginApi.deserialize;
        }
        if (typeof pluginApi.parse === 'function') {
          htmlApi.parse = pluginApi.parse;
          htmlApi.parseDocument = pluginApi.parse;
        }
        if (typeof pluginApi.parseSlice === 'function') {
          htmlApi.parseSlice = pluginApi.parseSlice;
        }
      }
      if (typeof pluginApi.serialize === 'function') {
        htmlApi.serialize = pluginApi.serialize;
      }
    }
  },
  api: ({ editor }): HtmlApi => {
    const getEditorPlugins = () =>
      editor.kit?.pluginsOrdered?.map((entry) => {
        let pluginState: unknown;
        try {
          const pluginLookup = (
            editor as {
              readonly plugin?: (handle: unknown) => {
                readonly store?: { readonly get?: () => unknown };
              };
            }
          ).plugin;
          const portal = pluginLookup?.(entry.handle);
          pluginState = portal?.store?.get?.();
        } catch {
          pluginState = undefined;
        }
        return {
          handle: entry.handle,
          options: entry.options,
          ...(pluginState !== undefined ? { pluginState } : {}),
        };
      });
    return {
      deserialize: (html: string) => {
        const parsed = parseHtml(html, { plugins: getEditorPlugins() });
        return parsed.ok
          ? [...parsed.document.children]
          : compileHtmlToNodes(html);
      },
      parse: (
        source: string,
        options?: HtmlEditorParseOptions
      ): HtmlDocumentParseResult =>
        parseHtml(source, { ...options, plugins: getEditorPlugins() }),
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
        return serializeHtml(target, { ...opts, plugins: getEditorPlugins() });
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

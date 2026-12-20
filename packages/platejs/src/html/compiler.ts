import { parseHtmlToRoot } from '#html-backend-source';
import { getHtmlDocument, htmlInputSlots } from '#html-platform-source';

import { projectAuthoredDocument } from '../authored/projection';
import {
  cloneValue,
  compileHtmlToNodes,
  defaultElementSpec,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  HtmlCodecPort,
  isSafeObjectKey,
  isUnsafeStyleAttr,
  isUnsafeCssValue,
  renderNodeToHtml,
  SAFE_HTML_TAGS,
  sanitizeSrcset,
  sanitizeUrl,
  serializeAttrs,
  URL_ATTRS,
} from '../core';
import { withParsedIds } from '../core/element-ids';
import { flattenNestedGroups } from '../core/flatten-nested-groups';
import {
  encodeParagraphStyle,
  decodeParagraphStyle,
  parseInlineStyleDecls,
} from '../core/paragraph-style';
import { formatSchema } from '../core/schema-targets';
import { editorHtmlTransfers } from '../core/transfer-formats';
import { clipboardCodec } from './clipboard-codec';
import { sanitizeStyleString } from './core-html';
import { htmlInlineMarks } from './html-inline-style';
import {
  decodeHtmlEntities,
  forEachHtmlAttr,
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from './html-scan';
import { createBrowserHtmlDocument } from './htmlLimits.internal';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';
import { decodeHtmlTable, encodeHtmlTableNode } from './table.internal';
import {
  parseMapped,
  serializeMapped,
  checkPolicy,
  writeMapped,
  decodeHtmlDataTransfer,
  canMap,
} from './transfer';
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
  if (
    lowerName.startsWith('data-editor-html-') ||
    lowerName === 'data-editor-keep-with-next'
  ) {
    return false;
  }
  return (
    lowerName === 'data-authored' ||
    lowerName.startsWith('data-authored-') ||
    lowerName === 'data-comment' ||
    lowerName.startsWith('data-comment-') ||
    lowerName === 'data-suggestion' ||
    lowerName.startsWith('data-suggestion-') ||
    lowerName === 'data-node-key' ||
    lowerName === 'data-node-type' ||
    lowerName === 'data-editor' ||
    lowerName.startsWith('data-editor-') ||
    lowerName.startsWith('data-slate-') ||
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
        while (i < n && tagBody.charCodeAt(i) > 32) {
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

function findOpeningTagEnd(html: string, start: number): number {
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (ch === '>') return i;
    if (ch === '"' || ch === "'") {
      i = html.indexOf(ch, i + 1);
      if (i === -1) return -1;
    }
  }
  return -1;
}

function stripEditorAttrsFromHtml(html: string): string {
  if (!/data-/i.test(html) && !html.includes('class="editor-')) return html;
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
    const gt = findOpeningTagEnd(html, lt + 1);
    if (gt === -1) {
      out += html.slice(lt);
      break;
    }
    const nextChar = html[lt + 1];
    if (nextChar === '/' || nextChar === '!' || nextChar === '?') {
      out += html.slice(lt, gt + 1);
    } else {
      let inner = html.slice(lt + 1, gt);
      if (/data-/i.test(inner)) {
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

interface HtmlMatchRule {
  readonly style?: Readonly<Record<string, string>>;
  readonly attributes?: Readonly<Record<string, boolean | string>>;
  readonly tag?: string | readonly string[];
}

interface HtmlElementLike {
  readonly children: readonly HtmlElementLike[];
  readonly style: Readonly<Record<string, string>>;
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
  readonly createsElement?: boolean;
  readonly decode?: (ctx: {
    readonly decodeInline?: (child: HtmlElementLike) => Descendant[];
    readonly element: HtmlElementLike;
    readonly report?: (diagnostic: {
      action: 'dropped' | 'replaced' | 'unwrapped';
      kind: 'attribute' | 'element' | 'style';
      message: string;
    }) => void;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
  }) => unknown;
  readonly encode?: (ctx: {
    readonly content: unknown;
    readonly contentRoot: (slot: string) => unknown;
    readonly node: Record<string, unknown>;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
  }) => HtmlEncodedDescriptor | null | undefined;
  readonly hasContentRoots?: boolean;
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
  readonly useTableSchema: boolean;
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
  options: Pick<HtmlParseOptions, 'plugins' | 'schema'> | undefined
): ResolvedHtmlCodecs | null {
  const plugins = options?.plugins;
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
          schema: formatSchema(
            schemaElement || nodeSpec ? nodeType : undefined,
            schemaProps ?? schemaElement?.properties,
            Boolean(schemaElement)
          ),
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
      htmlCodec.createsElement !== true;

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
      createsElement:
        htmlCodec.createsElement === true &&
        Boolean(schemaProps) &&
        !schemaElement,
      hasContentRoots: Boolean(
        nodeSpec?.contentRoots || schemaElement?.contentRoots
      ),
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
    propertyByKey.size === 0 &&
    ![
      'details',
      'table',
      'columnGroup',
      'lineHeight',
      'textAlign',
      'fontSize',
      'fontFamily',
      'backgroundColor',
      'color',
      'bold',
      'italic',
      'underline',
      'strikethrough',
      'script',
      'kbd',
      'code',
      'heading',
      'pageFlow',
      'codeBlock',
      'bookmark',
      'paragraphBorder',
      'paragraphShading',
    ].some((key) => seenKeys.has(key))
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
    // Schema-free HTML keeps the built-in tr/td/th structure.
    useTableSchema: options?.schema != null && seenKeys.has('tableCell'),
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
    if (!attrsMatch) continue;
    if (rule.style) {
      const style = htmlStyleProperties(attrs.style);
      if (
        !Object.entries(rule.style).every(
          ([key, value]) =>
            Object.hasOwn(style, key) && (value === '*' || style[key] === value)
        )
      ) {
        continue;
      }
    }
    return true;
  }
  return false;
}

function formatEncodedAttrs(
  attrs: Readonly<Record<string, boolean | string | undefined>>,
  style?: Readonly<Record<string, string | number | undefined>>
): string {
  const ordinary: Record<string, string> = {};
  const codecFields: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false || !isSafeObjectKey(key)) continue;
    const target =
      key.toLowerCase().startsWith('data-editor-html-') ||
      key === 'data-editor-keep-with-next'
        ? codecFields
        : ordinary;
    target[key] = value === true ? '' : String(value);
  }
  return serializeAttrs(ordinary, undefined, style, codecFields);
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

class HtmlRootContent {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }
}

function renderEncodedDescriptor(
  desc: unknown,
  childrenHtml: string,
  extraAttrs?: Readonly<Record<string, boolean | string | undefined>>
): string {
  if (desc === null || desc === undefined || desc === false) return '';
  if (desc === HTML_CONTENT_SENTINEL) return childrenHtml;
  if (desc instanceof HtmlRootContent) return desc.html;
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
  if (!SAFE_HTML_TAGS.has(tag)) {
    return desc.children === HTML_CONTENT_SENTINEL ? childrenHtml : '';
  }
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
  const { style, ...attrs } = extraAttrs;
  const formatted =
    formatEncodedAttrs(attrs) +
    (typeof style === 'string'
      ? ' style="' + escapeHtmlAttrValue(style) + '"'
      : '');
  if (!formatted) return html;
  const lt = html.indexOf('<');
  if (lt === -1) return html;
  const gt = findOpeningTagEnd(html, lt + 1);
  if (gt === -1) return html;
  const isSelfClose = html[gt - 1] === '/';
  const insertAt = isSelfClose ? gt - 1 : gt;
  return `${html.slice(0, insertAt)}${formatted}${html.slice(insertAt)}`;
}

function serializeNodeWithCodecs(
  node: Descendant,
  path: readonly number[],
  includeEditorAttrs: boolean,
  codecs: ResolvedHtmlCodecs | null,
  referencedFragments: ReadonlySet<string>,
  warnings: HtmlWarningDiagnostic[],
  renderRoot: (root: string) => string,
  preformatted = false,
  listPosition = 1
): string {
  if (!isElementNode(node)) {
    const html = renderHtmlNodeWithDataImages(node, path, includeEditorAttrs);
    let leafHtml = preformatted ? html : html.replaceAll(/\r\n?|\n/g, '<br>');
    if (codecs && codecs.markList.length > 0) {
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
    const styles: string[] = [];
    for (const [key, css] of [
      ['fontSize', 'font-size'],
      ['fontFamily', 'font-family'],
      ['color', 'color'],
      ['backgroundColor', 'background-color'],
    ]) {
      const value = node[key];
      if (
        !leafHtml.includes(`${css}:`) &&
        codecs?.knownKeys.has(key) &&
        typeof value === 'string' &&
        !isUnsafeCssValue(value)
      ) {
        styles.push(`${css}: ${value}`);
      }
    }
    if (styles.length) {
      const open = `<span style="${escapeHtmlAttrValue(styles.join('; '))}">`;
      leafHtml =
        leafHtml.startsWith('<code>') && leafHtml.endsWith('</code>')
          ? `<code>${open}${leafHtml.slice(6, -7)}</span></code>`
          : `${open + leafHtml}</span>`;
    }
    return leafHtml;
  }
  const nodeRec = node as Record<string, unknown>;
  const extraAttrs: Record<string, boolean | string | undefined> = {};
  const blockStyle: string[] = [];
  if (codecs?.knownKeys.has('lineHeight')) {
    if (typeof node.lineHeight === 'number') {
      blockStyle.push(`line-height: ${node.lineHeight}`);
    }
    for (const [key, side, suffix] of [
      ['spaceBefore', 'top', 'before'],
      ['spaceAfter', 'bottom', 'after'],
    ]) {
      if (typeof node[key] !== 'number') continue;
      blockStyle.push(`margin-${side}: ${node[key]}px`);
      extraAttrs[`data-editor-html-space-${suffix}`] = String(node[key]);
    }
  }
  if (
    codecs?.knownKeys.has('textAlign') &&
    typeof node.textAlign === 'string' &&
    !isUnsafeCssValue(node.textAlign)
  ) {
    blockStyle.push(`text-align: ${node.textAlign}`);
  }
  if (
    codecs?.knownKeys.has('pageFlow') &&
    typeof node.keepWithNext === 'boolean'
  ) {
    extraAttrs['data-editor-keep-with-next'] = String(node.keepWithNext);
    if (node.keepWithNext) blockStyle.push('break-after: avoid');
  }
  if (codecs?.knownKeys.has('bookmark') && typeof node.bookmark === 'string') {
    extraAttrs['data-bookmark'] = node.bookmark;
  }
  if (codecs) {
    const { declarations, between, stroke } = encodeParagraphStyle(
      node,
      codecs.knownKeys
    );
    blockStyle.push(...declarations);
    if (between) {
      extraAttrs['data-editor-html-paragraph-border-between'] = 'true';
      extraAttrs['data-editor-html-paragraph-border-stroke'] = stroke;
    }
  }
  if (blockStyle.length) extraAttrs.style = blockStyle.join('; ');
  for (const propCodec of codecs?.propertyList ?? []) {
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
          if (k.toLowerCase() === 'style') {
            const safe = typeof v === 'string' && sanitizeStyleString(v);
            if (safe) {
              extraAttrs.style = extraAttrs.style
                ? `${extraAttrs.style}; ${safe}`
                : safe;
            }
          } else if (v !== undefined) extraAttrs[k] = v;
        }
      }
    } catch {
      // Ignore failing property encoder
    }
  }

  const { tag } = defaultElementSpec(node);
  let listIndex = 0;
  let previousList: unknown;
  const childrenHtml = node.children
    .map((child, idx) => {
      const currentList = isElementNode(child) ? child.listId : undefined;
      listIndex =
        currentList && currentList === previousList ? listIndex + 1 : 1;
      previousList = currentList;
      const display =
        node.type === 'reference'
          ? (node.alias ?? node.label ?? node.ref)
          : undefined;
      return serializeNodeWithCodecs(
        typeof display === 'string' && isTextNode(child)
          ? { ...child, text: display }
          : child,
        [...path, idx],
        includeEditorAttrs,
        codecs,
        referencedFragments,
        warnings,
        renderRoot,
        preformatted || tag === 'pre',
        listIndex
      );
    })
    .join('');

  if (
    codecs?.knownKeys.has('list') &&
    node.type === 'paragraph' &&
    (node.listType === 'bulleted' || node.listType === 'numbered') &&
    typeof node.listId === 'string'
  ) {
    const indent =
      typeof node.indent === 'number' && Number.isFinite(node.indent)
        ? node.indent
        : 1;
    const attrs = formatEncodedAttrs({
      'data-editor-html-indent': String(indent),
      'data-editor-html-list-id': node.listId,
      'data-editor-html-list-type': node.listType,
    });
    const li = `<li${attrs} style="margin-left: ${indent * 24}px">${childrenHtml}</li>`;
    return node.listType === 'numbered'
      ? `<ol start="${listPosition}">${li}</ol>`
      : `<ul>${li}</ul>`;
  }
  if (
    codecs?.knownKeys.has('tableCell') &&
    !includeEditorAttrs &&
    (codecs.useTableSchema ||
      node.type !== 'table' ||
      Object.keys(node).some((key) => key !== 'type' && key !== 'children'))
  ) {
    const tableHtml = encodeHtmlTableNode(node, childrenHtml);
    if (tableHtml !== undefined) return tableHtml;
  }
  if (codecs?.knownKeys.has('details')) {
    if (node.type === 'details') return `<details>${childrenHtml}</details>`;
    if (node.type === 'summary') {
      const { level } = node;
      return typeof level === 'number' &&
        Number.isInteger(level) &&
        level >= 1 &&
        level <= 6
        ? `<summary><h${level}>${childrenHtml}</h${level}></summary>`
        : `<summary>${childrenHtml}</summary>`;
    }
  }
  if (codecs?.knownKeys.has('columnGroup')) {
    if (node.type === 'columnGroup') {
      return `<div data-editor-html-column-group=""${formatEncodedAttrs(extraAttrs)}>${childrenHtml}</div>`;
    }
    if (node.type === 'column') {
      const { width } = node;
      const attr =
        typeof width === 'number' &&
        Number.isFinite(width) &&
        width > 0 &&
        width !== 1
          ? ` data-editor-html-column-width="${width}"`
          : '';
      return `<div data-editor-html-column=""${attr}${formatEncodedAttrs(extraAttrs)}>${childrenHtml}</div>`;
    }
  }
  const elCodec = codecs?.elementByType.get(node.type);
  if (elCodec?.encode) {
    const encoded = elCodec.encode({
      content: HTML_CONTENT_SENTINEL,
      contentRoot: (slot) => {
        const slots = nodeRec.childRoots;
        const root =
          isRecord(slots) && Object.hasOwn(slots, slot)
            ? slots[slot]
            : undefined;
        return typeof root === 'string'
          ? new HtmlRootContent(renderRoot(root))
          : null;
      },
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

  if (tag === 'div') {
    warnings.push({
      action: 'replaced',
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind: 'element',
      message: `No HTML encoder for "${node.type}". Exported its children in a div.`,
      model: { path },
      owner: node.type,
      phase: 'serialize',
      severity: 'warning',
    });
  }
  const fallback =
    node.type === 'tableCell' && node.header === true
      ? { ...node, type: 'tableHeader' }
      : node;
  const shell = renderHtmlNodeWithDataImages(
    { ...fallback, children: [{ text: HTML_SLOT_MARKER }] },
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
  if (
    node.type === 'image' &&
    codecs?.knownKeys.has('image') &&
    withExtra.startsWith('<img ')
  ) {
    return `<figure class="editor-image">${withExtra}<figcaption></figcaption></figure>`;
  }
  return applyHeadingAnchorAttrs(node, withExtra, referencedFragments);
}

type SerializeNodesOptions = Pick<
  HtmlSerializeOptions,
  'plugins' | 'projection' | 'schema'
> & {
  readonly includeEditorAttrs?: boolean;
  readonly root?: string;
};

/** Serializes a document value or node list into an HTML string. */
export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[],
  options?: SerializeNodesOptions
): string {
  return serializeHtmlContent(source, options, []);
}

function serializeHtmlContent(
  source: DocumentValue | readonly Descendant[],
  options: SerializeNodesOptions | undefined,
  warnings: HtmlWarningDiagnostic[]
): string {
  const includeEditorAttrs = options?.includeEditorAttrs === true;
  const codecs = resolvePluginHtmlCodecs(options);
  const doc = Array.isArray(source)
    ? { children: source as readonly Descendant[] }
    : (source as DocumentValue);
  const projected = options?.projection
    ? projectAuthoredDocument(doc, { projection: options.projection }).document
    : doc;
  const { roots } = projected;
  const active = new Set<string>();
  const visited = new Set<string>();
  const renderRoot = (root: string): string => {
    if (
      active.has(root) ||
      (root !== 'main' && (!roots || !Object.hasOwn(roots, root)))
    ) {
      return '';
    }
    active.add(root);
    visited.add(root);
    const children = readDocumentRootChildren(projected, root);
    const nodes = includeEditorAttrs
      ? children
      : stripEditorMetadataFromNodes(children);
    const referencedFragments = collectReferencedHeadingFragments(nodes);
    const html = nodes
      .map((node, i) =>
        serializeNodeWithCodecs(
          node,
          [i],
          includeEditorAttrs,
          codecs,
          referencedFragments,
          warnings,
          renderRoot
        )
      )
      .join('');
    active.delete(root);
    return html;
  };
  const out = renderRoot(options?.root ?? 'main');
  if (roots && !options?.root) {
    for (const root of Object.keys(roots)) {
      if (!visited.has(root)) {
        warnings.push({
          code: 'html-unsupported-root',
          impact: 'lossy',
          message: `HTML omitted content root "${root}".`,
          root,
          severity: 'warning',
        });
      }
    }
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
): { maxDepth: number; nodeCount: number } {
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

type HtmlImportIssue = {
  tag: string;
  kind: 'attribute' | 'style' | 'url' | 'element' | 'unsupported';
};

function inspectHtmlSecurityAndDepth(
  source: string,
  codecs: ResolvedHtmlCodecs | null = null
): {
  readonly useBuiltinStructure: boolean;
  readonly issues: ReadonlyMap<string, HtmlImportIssue>;
  readonly maxTagDepth: number;
} {
  let hasStructure = false;
  let needsCodec =
    codecs?.elementList.some((codec) => codec.prepareDocument) ?? false;
  const issues = new Map<string, HtmlImportIssue>();
  const report = (tag: string, kind: HtmlImportIssue['kind']) => {
    issues.set(`${tag}:${kind}`, { tag, kind });
  };
  let maxTagDepth = 0;
  const openStack: string[] = [];
  const tagCounts = new Map<string, number>();
  const voidCodecs =
    codecs?.elementList.filter((c) => c.isVoid && !c.hasContentRoots) ?? [];
  let skipVoidTag: string | null = null;
  let skipVoidDepth = 0;

  scanHtmlTokens(source, {
    onSkipRawTag: (tag, _rawAttrs, isClose) => {
      if (skipVoidDepth > 0) return;
      if (!isClose) {
        report(tag, 'element');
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

      let parsedAttrs: Readonly<Record<string, string>> | undefined;
      if (codecs && !needsCodec) {
        if (tag === 'details' && codecs.knownKeys.has('details')) {
          needsCodec = true;
        }
        if (/^(?:ol|ul|li|table|thead|tbody|tfoot|tr|th|td|pre)$/.test(tag)) {
          hasStructure = true;
        }
        const attrs = rawAttrs.length ? parseHtmlAttrs(rawAttrs) : {};
        parsedAttrs = attrs;
        needsCodec ||=
          (tag === 'table' && codecs.useTableSchema) ||
          (tag === 'pre' && codecs.knownKeys.has('codeBlock')) ||
          codecs.elementList.some((codec) =>
            matchesHtmlRules(codec.match, tag, attrs)
          ) ||
          codecs.propertyList.some((codec) =>
            matchesHtmlRules(codec.match, tag, attrs)
          );
      }
      if (voidCodecs.length > 0 && rawAttrs.length > 0) {
        const attrs = parsedAttrs ?? parseHtmlAttrs(rawAttrs);
        if (voidCodecs.some((c) => matchesHtmlRules(c.match, tag, attrs))) {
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
        report(tag, 'element');
      }

      if (
        tag === 'canvas' &&
        !codecs?.elementList.some((codec) =>
          matchesHtmlRules(
            codec.match,
            tag,
            parsedAttrs ?? parseHtmlAttrs(rawAttrs)
          )
        )
      ) {
        report(tag, 'unsupported');
      }
      if (rawAttrs.length > 0 && !UNSAFE_HTML_TAGS.has(tag)) {
        forEachHtmlAttr(rawAttrs, (attrName, attrVal) => {
          if (attrName.startsWith('on') || UNSAFE_EXACT_ATTRS.has(attrName)) {
            report(tag, 'attribute');
          } else if (
            attrName === 'srcset' &&
            attrVal.trim() &&
            sanitizeSrcset(attrVal) === null
          ) {
            report(tag, 'url');
          } else if (
            URL_ATTRS.has(attrName) &&
            attrVal.trim() &&
            sanitizeUrl(attrVal) === null
          ) {
            report(tag, 'url');
          } else if (attrName === 'style' && isUnsafeStyleAttr(attrVal)) {
            report(tag, 'style');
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
    useBuiltinStructure: hasStructure && !needsCodec,
    issues,
    maxTagDepth,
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

function parseHtmlToAstWithCodecs(
  source: string,
  allowEmbed: boolean
): HtmlAstNode[] {
  const rootChildren: HtmlAstNode[] = [];
  const stack: Array<{
    readonly children: HtmlAstNode[];
    readonly tag: string;
  }> = [{ children: rootChildren, tag: '__root__' }];

  scanHtmlTokens(source, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
      // Only expose the source to the embed codec. The scanner discards all raw contents.
      if (!allowEmbed || tag !== 'iframe' || isClose) return;
      const raw = parseHtmlAttrs(rawAttrs).src;
      const src = raw && sanitizeUrl(raw);
      stack.at(-1)?.children.push({
        attrs: src ? { src } : {},
        children: [],
        kind: 'element',
        tag,
      });
    },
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

function htmlStyleProperties(raw?: string): Record<string, string> {
  const style: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(parseInlineStyleDecls(raw))) {
    style[
      key.startsWith('--')
        ? key
        : key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
    ] = value;
  }
  return style;
}

function makeHtmlElementLike(
  el: HtmlAstNode & { kind: 'element' }
): HtmlElementLike {
  return {
    get children() {
      return el.children.flatMap((child) =>
        child.kind === 'element' ? [makeHtmlElementLike(child)] : []
      );
    },
    attributes: el.attrs,
    style: htmlStyleProperties(el.attrs.style),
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
  codecs: ResolvedHtmlCodecs,
  roots: Record<string, readonly Descendant[]>,
  warnings: HtmlWarningDiagnostic[]
): Descendant[] {
  const ast = parseHtmlToAstWithCodecs(
    source,
    codecs.knownKeys.has('mediaEmbed')
  );
  let droppedElement = false;
  const docs = /id=["']docs-internal-guid/i.test(source);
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
    const warnStyle = (owner: string, message?: string) =>
      warnings.push({
        code: 'html-unsupported-content',
        kind: 'style',
        owner,
        phase: 'parse',
        severity: 'warning',
        impact: 'lossy',
        action: 'dropped',
        source: { kind: 'tree', path: [], tag: el.tag },
        message: message ?? `Dropped unsupported ${owner} style.`,
      });
    const css = parseInlineStyleDecls(el.attrs.style);
    if (codecs.knownKeys.has('bookmark') && el.attrs['data-bookmark']) {
      props.bookmark = el.attrs['data-bookmark'];
    }
    if (el.tag === 'p') {
      Object.assign(
        props,
        decodeParagraphStyle(
          css,
          codecs.knownKeys,
          el.attrs['data-editor-html-paragraph-border-between'] === 'true',
          el.attrs['data-editor-html-paragraph-border-stroke']
        )
      );
    }
    if (codecs.knownKeys.has('lineHeight')) {
      const lh = css['line-height'];
      if (lh) {
        const match = /^([+]?(?:\d*\.\d+|\d+))(?:e([+-]?\d+))?(%|em)?$/i.exec(
          lh
        );
        const value = match
          ? Number(
              `${match[1]}e${
                Number(match[2] ?? 0) - (match[3] === '%' ? 2 : 0)
              }`
            )
          : 0;
        if (Number.isFinite(value) && value > 0) props.lineHeight = value;
        else {
          warnStyle(
            'lineHeight',
            `HTML line height "${lh}" is not a positive number, percent or em value; it was omitted.`
          );
        }
      }
      if (!docs) {
        for (const [key, side] of [
          ['spaceBefore', 'top'],
          ['spaceAfter', 'bottom'],
        ] as const) {
          const value = css[`margin-${side}`]?.match(
            /^(\d+(?:\.\d+)?)(px|pt)$/i
          );
          if (value) {
            props[key] = Math.min(
              1000,
              Number(value[1]) * (value[2] === 'pt' ? 4 / 3 : 1)
            );
          }
        }
      }
    }
    if (codecs.knownKeys.has('textAlign') && css['text-align']) {
      const align = css['text-align']
        .toLowerCase()
        .replace(/^-(webkit|moz)-/, '');
      if (
        ['left', 'right', 'center', 'justify', 'start', 'end'].includes(align)
      ) {
        props.textAlign = align;
      } else if (
        !['initial', 'inherit', 'unset', 'revert', 'revert-layer'].includes(
          align
        )
      ) {
        warnStyle('textAlign', `HTML text alignment "${align}" was omitted.`);
      }
    }
    if (codecs.knownKeys.has('pageFlow')) {
      const keep = el.attrs['data-editor-keep-with-next'];
      if (keep === 'true' || keep === 'false') {
        props.keepWithNext = keep === 'true';
      } else if (css['break-after'] === 'avoid') props.keepWithNext = true;
    }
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
          if (
            propCodec.match.some((rule) => rule.style) &&
            el.children.some((c) => c.kind === 'element' && !isInlineNode(c))
          ) {
            warnStyle(propCodec.propKey);
          } else props[propCodec.propKey] = val;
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

  const decodeElement = (
    node: HtmlAstNode & { kind: 'element' },
    codec: ResolvedHtmlElementCodec
  ) => {
    const element = makeHtmlElementLike(node);
    const claimed = new Set<string>();
    const decoded = codec.decode?.({
      decodeInline: (child) => {
        const childNode = node.children.find(
          (n) => n.kind === 'element' && n.attrs === child.attributes
        );
        return childNode?.kind === 'element'
          ? decodeInline(childNode.children, {})
          : [];
      },
      element,
      pluginState: codec.pluginState,
      preserve: (...keys) => {
        for (const key of keys) claimed.add(key);
      },
      report: (diagnostic) =>
        warnings.push({
          ...diagnostic,
          code: 'html-unsupported-content',
          impact: 'lossy',
          phase: 'parse',
          owner: codec.type,
          severity: 'warning',
        }),
    });
    if (decoded === null) droppedElement = true;
    if (!isRecord(decoded)) return decoded === null ? null : undefined;
    for (const attribute of Object.keys(node.attrs)) {
      if (
        !attribute.startsWith('data-editor-html-') ||
        claimed.has(attribute)
      ) {
        continue;
      }
      warnings.push({
        code: 'html-unsupported-content',
        kind: 'attribute',
        impact: 'lossy',
        action: 'dropped',
        owner: codec.type,
        phase: 'parse',
        severity: 'warning',
        source: { kind: 'tree', path: [], tag: node.tag, attribute },
        message: `HTML dropped unsupported attribute "${attribute}" on "${codec.type}".`,
      });
    }
    const { contentRoots, ...props } = decoded;
    if (!isRecord(contentRoots)) return props;
    const childRoots: Record<string, string> = {};
    for (const [slot, container] of Object.entries(contentRoots)) {
      if (container !== element || !isSafeObjectKey(slot)) continue;
      const root = crypto.randomUUID();
      childRoots[slot] = root;
      roots[root] = unwrapInvalidLinks(decodeBlocks(node.children));
    }
    return { ...props, childRoots };
  };

  const inlineStyle = (
    base: Readonly<Record<string, unknown>>,
    node: Extract<HtmlAstNode, { kind: 'element' }>,
    inherited: number,
    heading: number,
    semantic = true
  ) => {
    const css = parseInlineStyleDecls(node.attrs.style);
    const result = htmlInlineMarks(
      base,
      node.tag,
      semantic ? HTML_MARK_TAG_MAP[node.tag] : undefined,
      css,
      codecs.knownKeys,
      { docs, inherited, heading }
    );
    if (node.tag === 'p' && codecs.knownKeys.has('paragraphShading')) {
      delete result.marks.backgroundColor;
    }
    return result;
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Readonly<Record<string, unknown>>,
    weight = 400,
    heading = 0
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
        const decoded = decodeElement(node, matchedCodec);
        if (decoded === null) continue;
        if (isRecord(decoded)) {
          const label =
            matchedCodec.type === 'reference'
              ? decodeInline(node.children, marks)[0]
              : undefined;
          const children = isTextNode(label)
            ? [{ ...label, text: '' }]
            : Array.isArray(decoded.children)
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
      const codec = codecs.markList.find(
        (mc) =>
          mc.match.length > 0 &&
          matchesHtmlRules(mc.match, node.tag, node.attrs)
      );
      let decodedMark: unknown;
      if (codec?.decode) {
        try {
          decodedMark = codec.decode({
            element: makeHtmlElementLike(node),
            pluginState: codec.pluginState,
            preserve: NOOP_PRESERVE,
          });
        } catch {
          decodedMark = undefined;
        }
      }
      const { marks: styledMarks, computed } = inlineStyle(
        marks,
        node,
        weight,
        heading,
        decodedMark === undefined
      );
      if (codec && decodedMark !== undefined) {
        styledMarks[codec.propKey] = decodedMark;
        out.push(
          ...decodeInline(node.children, styledMarks, computed, heading)
        );
        continue;
      }
      if (node.tag === 'a') {
        const href = node.attrs.href ? sanitizeUrl(node.attrs.href) : null;
        const inner = decodeInline(
          node.children,
          styledMarks,
          computed,
          heading
        );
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
      out.push(...decodeInline(node.children, styledMarks, computed, heading));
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

  const decodeBlocks = (
    nodes: readonly HtmlAstNode[],
    listDepth = 1,
    parentListId?: string
  ): Descendant[] => {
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

      if (
        docs &&
        node.tag === 'b' &&
        node.attrs.id?.startsWith('docs-internal-guid')
      ) {
        flushInline();
        out.push(...decodeBlocks(node.children));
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
        const decoded = decodeElement(node, matchedCodec);
        if (decoded === null) continue;
        if (isRecord(decoded)) {
          if (matchedCodec.createsElement) {
            const blocks = decodeBlocks(node.children);
            if (blocks.length === 0) {
              blocks.push({ children: [{ text: '' }], type: 'paragraph' });
            }
            for (const [index, block] of blocks.entries()) {
              out.push(
                index === 0 &&
                  isElementNode(block) &&
                  block.type === 'paragraph'
                  ? { ...extraProps, ...decoded, ...block }
                  : block
              );
            }
            continue;
          }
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

      if (tag === 'details' && codecs.knownKeys.has('details')) {
        const title = node.children.find(
          (c) => c.kind === 'element' && c.tag === 'summary'
        );
        const parts =
          title?.kind === 'element'
            ? title.children.filter((c) => c.kind !== 'text' || c.text.trim())
            : [];
        const heading =
          parts.length === 1 &&
          parts[0].kind === 'element' &&
          /^h[1-6]$/.test(parts[0].tag) &&
          codecs.knownKeys.has('heading')
            ? parts[0]
            : null;
        const text = decodeInline(heading?.children ?? parts, {});
        const body = decodeBlocks(node.children.filter((c) => c !== title));
        out.push({
          type: 'details',
          children: [
            {
              type: 'summary',
              ...(heading ? { level: Number(heading.tag[1]) } : {}),
              children: text.length ? text : [{ text: '' }],
            },
            ...body,
          ],
        });
        continue;
      }
      if (tag === 'summary' && codecs.knownKeys.has('details')) {
        if (node.children.some((c) => !isInlineNode(c))) {
          out.push(...decodeBlocks(node.children));
        } else {
          out.push({
            type: 'paragraph',
            children: decodeInline(
              node.children,
              codecs.knownKeys.has('code') &&
                /consolas|monospace/i.test(node.attrs.style ?? '')
                ? { code: true }
                : {}
            ),
          });
        }
        continue;
      }
      if (tag === 'div' && codecs.knownKeys.has('columnGroup')) {
        if (Object.hasOwn(node.attrs, 'data-editor-html-column-group')) {
          out.push({
            ...extraProps,
            type: 'columnGroup',
            children: decodeBlocks(node.children),
          });
          continue;
        }
        if (Object.hasOwn(node.attrs, 'data-editor-html-column')) {
          const raw = node.attrs['data-editor-html-column-width'];
          const width = Number(raw);
          const valid = Number.isFinite(width) && width > 0;
          if (raw !== undefined && !valid) {
            warnings.push({
              action: 'dropped',
              code: 'html-unsupported-content',
              impact: 'lossy',
              kind: 'attribute',
              message: 'Column width is not a positive finite number.',
              owner: 'column',
              phase: 'parse',
              severity: 'warning',
            });
          }
          const children = flattenNestedGroups(
            decodeBlocks(node.children),
            'columnGroup',
            'column',
            true
          );
          out.push({
            ...extraProps,
            type: 'column',
            ...(valid && width !== 1 ? { width } : {}),
            children,
          });
          continue;
        }
      }
      if (tag === 'img' && codecs.knownKeys.has('image')) {
        const url = node.attrs.src ? sanitizeUrl(node.attrs.src) : null;
        if (url) {
          out.push({
            ...extraProps,
            children: [{ text: '' }],
            type: 'image',
            url,
            ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
          });
        }
        continue;
      }
      if ((tag === 'ul' || tag === 'ol') && codecs.knownKeys.has('list')) {
        const listId = parentListId ?? crypto.randomUUID();
        for (const child of node.children) {
          if (child.kind !== 'element' || child.tag !== 'li') continue;
          const indent = Number(child.attrs['data-editor-html-indent']);
          const depth =
            Number.isSafeInteger(indent) && indent > 0 ? indent : listDepth;
          const blocks = decodeBlocks(child.children, depth + 1, listId);
          const [head, ...rest] = blocks;
          if (
            !head ||
            !isElementNode(head) ||
            head.type === 'details' ||
            head.listId
          ) {
            out.push(...blocks);
            continue;
          }
          const [first, ...tail] = head.children;
          const task =
            first && !isElementNode(first)
              ? /^\s*\[([ xX])\]\s+/.exec(first.text)
              : null;
          const children =
            task && first && !isElementNode(first)
              ? [{ ...first, text: first.text.slice(task[0].length) }, ...tail]
              : [...head.children];
          const last = children.at(-1);
          if (last && !isElementNode(last)) {
            children[children.length - 1] = {
              ...last,
              text: last.text.trimEnd(),
            };
          }
          out.push(
            {
              ...head,
              ...decodeMatchedProps(child),
              children,
              ...(task ? { checked: task[1] !== ' ' } : {}),
              listType: task ? 'task' : tag === 'ol' ? 'numbered' : 'bulleted',
              listId,
              indent: depth,
            },
            ...rest
          );
        }
        continue;
      }
      if (tag === 'table' && codecs.useTableSchema) {
        out.push({ ...extraProps, ...decodeHtmlTable(node, decodeBlocks) });
        continue;
      }
      if (tag === 'table' || tag === 'tr' || tag === 'ul' || tag === 'ol') {
        const type =
          tag === 'ul'
            ? 'bulleted-list'
            : tag === 'ol'
              ? 'numbered-list'
              : tag === 'tr' && codecs.useTableSchema
                ? 'tableRow'
                : tag;
        const children = decodeBlocks(node.children);
        out.push({
          ...extraProps,
          children: children.length ? children : [{ text: '' }],
          type,
        });
        continue;
      }
      if (tag === 'pre' && codecs.knownKeys.has('codeBlock')) {
        const code = node.children.find(
          (child): child is Extract<HtmlAstNode, { kind: 'element' }> =>
            child.kind === 'element' && child.tag === 'code'
        );
        const languageOf = (attrs: Readonly<Record<string, string>>) =>
          attrs['data-editor-html-language'] ||
          attrs['data-lang'] ||
          attrs.class?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
        const language =
          languageOf(node.attrs) || (code && languageOf(code.attrs));
        const meta = node.attrs['data-editor-html-code-meta'];
        const collect = (child: HtmlAstNode): string =>
          child.kind === 'text'
            ? child.text
            : child.tag === 'select'
              ? ''
              : child.tag === 'br'
                ? '\n'
                : child.children.map(collect).join('');
        out.push({
          type: 'codeBlock',
          children: [{ text: node.children.map(collect).join('') }],
          ...(language ? { language } : {}),
          ...(meta ? { meta } : {}),
        });
        continue;
      }
      if (tag === 'li' || tag === 'th' || tag === 'td' || tag === 'pre') {
        const isCell = tag === 'th' || tag === 'td';
        const useTableCell = isCell && codecs.useTableSchema;
        const children =
          !useTableCell && node.children.every(isInlineNode)
            ? normalizeInlineVoidSpacers(decodeInline(node.children, {}))
            : decodeBlocks(node.children);
        if (isCell) {
          for (const key of ['colSpan', 'rowSpan']) {
            const span = Number(node.attrs[key.toLowerCase()]);
            if (Number.isInteger(span) && span > 1) {
              extraProps[key] = Math.min(1000, span);
            }
          }
        }
        out.push({
          ...extraProps,
          children: children.length ? children : [{ text: '' }],
          type: useTableCell ? 'tableCell' : tag,
          ...(useTableCell && tag === 'th' ? { header: true } : {}),
        });
        continue;
      }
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
          children: normalizeInlineVoidSpacers(
            decodeInline(node.children, {}, 700, level)
          ),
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
        for (const attribute of Object.keys(node.attrs)) {
          if (
            !attribute.startsWith('data-editor-html-') ||
            (codecs.knownKeys.has('paragraphBorder') &&
              /^data-editor-html-paragraph-border-(between|stroke)$/.test(
                attribute
              )) ||
            (codecs.knownKeys.has('lineHeight') &&
              /^data-editor-html-space-(before|after)$/.test(attribute))
          ) {
            continue;
          }
          warnings.push({
            code: 'html-unsupported-content',
            kind: 'attribute',
            impact: 'lossy',
            action: 'dropped',
            owner: 'core:html',
            phase: 'parse',
            severity: 'warning',
            source: { kind: 'tree', path: [], tag, attribute },
            message: `Dropped unsupported HTML attribute "${attribute}".`,
          });
        }
        out.push({
          ...extraProps,
          children: normalizeInlineVoidSpacers(
            decodeInline(
              node.children,
              inlineStyle({}, node, 400, 0).marks
            ).map((leaf) => {
              if (
                !isElementNode(leaf) &&
                leaf.code &&
                /consolas|monospace/i.test(node.attrs.style ?? '')
              ) {
                const { code, ...rest } = leaf;
                return rest;
              }
              return leaf;
            })
          ),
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
  return decoded.length > 0 || droppedElement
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
      readonly roots?: DocumentValue['roots'];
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
    kind: 'attribute' | 'element' | 'style' | 'url',
    message: string,
    tag?: string
  ) => {
    const base = {
      action:
        kind === 'url' && tag === 'a'
          ? ('unwrapped' as const)
          : ('removed' as const),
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

  const codecs = resolvePluginHtmlCodecs(options);
  const scan = inspectHtmlSecurityAndDepth(source, codecs);
  for (const { tag, kind } of scan.issues.values()) {
    if (kind !== 'unsupported') {
      pushUnsafe(
        kind,
        `Removed unsafe HTML ${kind} on <${tag}> during parsing.`,
        tag
      );
      continue;
    }
    warnings.push({
      action: 'unwrapped',
      code: 'html-unsupported-content',
      kind: 'element',
      severity: 'warning',
      owner: 'core:html',
      phase: 'parse',
      impact: 'lossy',
      source: { kind: 'tree', path: [], tag },
      message: `Unwrapped unsupported HTML element <${tag}>.`,
    });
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

  const roots: Record<string, readonly Descendant[]> = {};
  const rawNodes =
    codecs && !scan.useBuiltinStructure
      ? decodeHtmlWithCodecs(source, codecs, roots, warnings)
      : compileHtmlToNodes(source);
  if (lossPolicy === 'reject') {
    for (const warning of warnings) {
      if (warning.code === 'html-unsupported-content') {
        errors.push({ ...warning, severity: 'error' });
      }
    }
    const [first, ...rest] = errors;
    if (first) return { ok: false, diagnostics: [first, ...rest] };
  }
  const nodes = unwrapInvalidLinks(rawNodes);
  const maxNodes = maxNodesLim.value;
  if (maxDepth !== undefined || maxNodes !== undefined) {
    const stats = measureHtmlTreeStats(nodes);
    for (const children of Object.values(roots)) {
      const rootStats = measureHtmlTreeStats(children);
      stats.nodeCount += rootStats.nodeCount;
      stats.maxDepth = Math.max(rootStats.maxDepth, stats.maxDepth);
    }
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
    ...(Object.keys(roots).length ? { roots } : {}),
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
    document: {
      children: parsed.nodes,
      ...(parsed.roots ? { roots: parsed.roots } : {}),
    },
    ok: true as const,
  });
}

/** Serialize a Plate document or node list into semantic HTML. */
export function serializeHtml(
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): HtmlSerializeResult {
  const warnings: HtmlWarningDiagnostic[] = [];
  const data = serializeHtmlContent(source, options, warnings);
  if (options?.lossPolicy === 'reject') {
    const errors: HtmlErrorDiagnostic[] = [];
    for (const warning of warnings) {
      if (warning.code === 'html-unsupported-content') {
        errors.push({ ...warning, severity: 'error' });
      }
    }
    const [first, ...rest] = errors;
    if (first) return { diagnostics: [first, ...rest], ok: false };
  }
  return Object.freeze({
    data,
    diagnostics: Object.freeze(warnings),
    ok: true,
  });
}

/** Editor plugin providing HTML parsing, deserialization, and serialization APIs. */
export const HtmlPlugin = definePlugin({
  activate: ({ editor: host, onCleanup }) => {
    const editor = host as Editor;
    const htmlApi = Object.getOwnPropertyDescriptor(editor.api, 'html')?.value;
    const pluginApi = (
      editor as {
        readonly plugin?: (handle: unknown) => {
          readonly api?: Record<string, unknown>;
        };
      }
    ).plugin?.(HtmlPlugin)?.api;
    if (pluginApi) {
      if (typeof onCleanup === 'function') {
        onCleanup(() => editorHtmlTransfers.delete(editor));
      }
      editorHtmlTransfers.set(editor, {
        ...clipboardCodec(editor),
        decode: (data, snapshot) => {
          if (
            getHtmlDocument() &&
            snapshot.getData('text/_notion-blocks-v3-production')
          ) {
            const parsed = parseHtmlToRoot(
              data,
              'slice',
              createBrowserHtmlDocument
            );
            if (!parsed.ok || parsed.skippedPlainTextMatch) return null;
            prepareNotionClipboardHtml(parsed.root, snapshot);
            const result = parseHtml(parsed.root.innerHTML, {
              plugins: editor.kit.pluginsOrdered,
              schema: editor.kit.schema,
              lossPolicy: 'allow',
            });
            return result.ok
              ? {
                  content: result.document.children,
                  openStart: 0,
                  openEnd: 0,
                  roots: result.document.roots,
                }
              : null;
          }
          return canMap(editor, data)
            ? decodeHtmlDataTransfer({
                data,
                editor,
                mimeType: 'text/html',
                report: () => {},
                snapshot,
              })
            : undefined;
        },
        encode: (nodes) =>
          nodes.some(
            (n) =>
              isElementNode(n) &&
              (n.type === 'details' ||
                n.type === 'columnGroup' ||
                n.type === 'table' ||
                n.textAlign !== undefined ||
                n.lineHeight !== undefined ||
                editor.read.schema.getElementSlicePolicy?.(n.type)?.endMatter)
          )
            ? serializeNodesToHtml(nodes, {
                plugins: editor.kit.pluginsOrdered,
                schema: editor.kit.schema,
              })
            : writeMapped(editor, nodes),
      });
      if (!htmlApi?.[LIST_AWARE_HTML_KEY]) {
        Object.defineProperty(editor.api, 'html', {
          configurable: true,
          enumerable: true,
          writable: true,
          value: Object.freeze(pluginApi),
        });
      } else if (typeof pluginApi.serialize === 'function') {
        htmlApi.serialize = pluginApi.serialize;
      }
    }
  },
  api: ({ editor }): HtmlApi => {
    const getEditorFormats = () => ({
      plugins: editor.kit.pluginsOrdered.map((entry) => {
        let pluginState: unknown;
        let { options } = entry;
        try {
          const pluginLookup = (
            editor as {
              readonly plugin?: (handle: unknown) => {
                readonly options?: Record<string, unknown>;
                readonly store?: { readonly get?: () => unknown };
              };
            }
          ).plugin;
          const portal = pluginLookup?.(entry.handle);
          pluginState = portal?.store?.get?.();
          options = portal?.options ?? entry.options;
        } catch {
          pluginState = undefined;
        }
        return {
          handle: entry.handle,
          options,
          ...(pluginState !== undefined ? { pluginState } : {}),
        };
      }),
      schema: editor.kit.schema,
    });
    const parse = (
      source: string,
      options?: HtmlEditorParseOptions
    ): HtmlDocumentParseResult => {
      checkPolicy(options?.lossPolicy);
      const mapped = canMap(editor, source)
        ? parseMapped(editor, source, 'document', options)
        : null;
      if (mapped) {
        return mapped.ok
          ? {
              ok: true,
              diagnostics: mapped.diagnostics,
              document: {
                children: mapped.slice.content,
                ...(mapped.slice.roots ? { roots: mapped.slice.roots } : {}),
              },
            }
          : mapped;
      }
      const parsed = parseHtml(source, {
        ...options,
        ...getEditorFormats(),
      });
      return parsed.ok ? withParsedIds(editor, parsed) : parsed;
    };
    return {
      deserialize: (html: string) => {
        const parsed = parseHtml(html, getEditorFormats());
        return parsed.ok
          ? [...parsed.document.children]
          : compileHtmlToNodes(html);
      },
      parse,
      parseDocument: parse,
      parseSlice: (
        source: string,
        options?: HtmlEditorParseOptions
      ): HtmlSliceParseResult => {
        checkPolicy(options?.lossPolicy);
        const mapped = canMap(editor, source)
          ? parseMapped(editor, source, 'slice', options)
          : null;
        if (mapped) return mapped;
        const parsed = parseHtmlNodesBounded(source, {
          ...options,
          ...getEditorFormats(),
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
            content:
              parsed.nodes.length === 1 &&
              isElementNode(parsed.nodes[0]) &&
              parsed.nodes[0].type === 'paragraph' &&
              parseHtmlToAstWithCodecs(
                source,
                editor.kit.pluginsByKey.has('mediaEmbed')
              ).every(
                (n) =>
                  n.kind === 'text' ||
                  n.tag === 'span' ||
                  Object.hasOwn(HTML_MARK_TAG_MAP, n.tag)
              )
                ? parsed.nodes[0].children
                : parsed.nodes,
            ...(parsed.roots ? { roots: parsed.roots } : {}),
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
        const nodes = 'children' in target ? target.children : target;
        if (
          nodes.some(
            (node) =>
              isElementNode(node) &&
              (node.indent !== undefined ||
                node.indentStart !== undefined ||
                node.indentEnd !== undefined ||
                node.firstLineIndent !== undefined ||
                node.listType !== undefined)
          )
        ) {
          const codec = editor.getPort(HtmlCodecPort);
          if (codec) {
            return { ok: true, data: codec.serialize(nodes), diagnostics: [] };
          }
        }
        const policy = checkPolicy(opts?.lossPolicy);
        const document = 'children' in target ? target : { children: target };
        const mapped = serializeMapped(editor, document, policy);
        if (mapped) return mapped;
        const result = serializeHtml(target, {
          ...opts,
          ...getEditorFormats(),
        });
        if (!result.ok || !document.meta) return result;
        return {
          ...result,
          diagnostics: [
            ...result.diagnostics,
            ...Object.keys(document.meta).map((key) => ({
              code: 'html-unsupported-metadata' as const,
              key,
              impact: 'lossy' as const,
              severity: 'warning' as const,
              message: 'HTML omits document metadata.',
            })),
          ],
        };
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
  slots: htmlInputSlots,
});

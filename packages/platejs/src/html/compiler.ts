import {
  parseHtmlToCodecAst,
  parseHtmlToRoot,
  prepareCodecHtmlAst,
} from '#html-backend-source';
import { getHtmlDocument, htmlInputSlots } from '#html-platform-source';

import {
  type CompiledPlugins,
  compilePlugins,
  compileSchema,
  contributionFacet,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  type ElementNode,
  facet,
  formatFacet,
  getPluginStore,
  HtmlCodecPort,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  lifecycleFacet,
  type Path,
  type Plugin,
  pluginStoreFacet,
  provide,
  schemaFacet,
  slotFacet,
  type TextNode,
  valueGet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { withParsedIds } from '../core/element-ids';
import { flattenNestedGroups } from '../core/flatten-nested-groups';
import { isFunction, isObj, isString } from '../core/plugin-utils';
import {
  defaultElementSpec,
  isUnsafeCssValue,
  sanitizeUrl,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import { editorHtmlTransfers } from '../core/transfer-formats';
import { collectSchemaContributions } from '../core/validate';
import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../interchange/authored-projection.internal';
import {
  assertOptionsObject,
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  partitionErrorFirstDiagnostics,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { decideInterchangeUrl } from '../interchange/url-policy';
import {
  renderBasicNodeToHtml,
  SAFE_HTML_TAGS,
  sanitizeStyleString,
  sanitizeTag,
  serializeAttrs,
  serializeStyle,
  VOID_TAGS,
} from './core-html';
import { htmlInlineMarks } from './html-inline-style';
import {
  compileHtmlToNodes,
  type HtmlCodecDescriptor,
  matchesSingleHtmlRule,
  parseStyleDeclarations as parseCss,
} from './html-parse';
import {
  forEachHtmlAttr,
  LEAF_MARK_TAGS,
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
  words,
} from './html-scan';
import {
  createBrowserHtmlDocument,
  getHtmlByteLength,
} from './htmlLimits.internal';
import type {
  CodecHtmlAstElement as HtmlAstElement,
  CodecHtmlAstNode as HtmlAstNode,
  HtmlPrepareDocumentLike,
} from './htmlParserBackend.types.internal';
import {
  isRecord,
  isRejectedRemoval,
  sameTextMarks,
} from './htmlRules.internal';
import { decideHtmlAttribute } from './htmlSafety';
import { activateListHtml } from './list-html';
import {
  deleteBaseEditorHtmlApi,
  type ListMarkerReader,
  num,
  setBaseEditorHtmlApi,
} from './list-shared';
import { collectSchemaMarkKeys, evaluateRawSchema } from './mapping';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';
import { decodeParagraphStyle, encodeParagraphStyle } from './paragraph-style';
import { decodeHtmlTable, encodeHtmlTableNode } from './table.internal';
import {
  canMap,
  decodeHtmlDataTransfer,
  parseMapped,
  serializeMapped,
  writeMapped,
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

export { compileHtmlToNodes } from './html-parse';

export type ListHtmlDiagnostic = {
  action: 'dropped' | 'replaced' | 'unwrapped';
  code: 'html-unsupported-content';
  kind: 'attribute' | 'element';
  message: string;
  severity: 'error' | 'warning';
  source?: { attribute?: string; kind: 'tree'; tag?: string };
};

export type ListHtmlMode = {
  readonly continuationTargets: ReadonlySet<string>;
  readonly extractBlockStyleProps: (
    el: HtmlAstElement,
    includeIndent?: boolean
  ) => Record<string, unknown>;
  readonly extractListAttrs: (
    el: HtmlAstElement,
    listCtx?: {
      depth: number;
      fallbackId: string;
      isFirst: boolean;
      listEl: HtmlAstElement;
    }
  ) => Record<string, unknown> | null;
  readonly listTargets: ReadonlySet<string>;
  readonly loss: (
    action: ListHtmlDiagnostic['action'],
    tag: string,
    message: string,
    attribute?: string
  ) => void;
  readonly nextListId: () => string;
  readonly numberedOnlyStyles: ReadonlySet<string>;
  readonly parseOptions?: Record<string, unknown>;
  readonly resolveMarker?: ListMarkerReader;
  readonly stripLiCheckbox: (listTag: string, liEl: HtmlAstElement) => void;
};

const UNSAFE_HTML_TAGS = words(
  'base embed iframe link meta object script style title'
);
const KNOWN_BUILTIN_KEYS = words(
  'backgroundColor bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading horizontalRule hr image indent italic kbd lineHeight list mediaEmbed pageFlow paragraphBorder paragraphShading script strikethrough table tableCell textAlign underline'
);
const P_AUTO_CLOSE_TAGS = words(
  'address article aside blockquote details div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul'
);
const CONTAINER_TAGS = words('div section article body html');
const LIST_CONTAINER_TAGS = words('article body div html p section');
const CODE_BLOCK_SEPARATORS = words('div h1 h2 h3 h4 h5 h6 li p');
const SAFE_LINK_TARGETS = words('_blank _parent _self _top');
const INLINE_EXTRA_TAGS = words('datalist noscript rp rt ruby slot');
const LOSSLESS_HTML_TAGS = words(
  'base link meta noscript param script style template title'
);
const LIST_AST_SKIP_RAW_TAGS = words('iframe script style svg template title');
const STRIPPED_NODE_PROP_RE = /^(?:comment|suggestion|authored)(?:_|$)/;
const STRIPPED_HTML_ATTR_RE =
  /^data-(?:authored|comment|editor|slate|suggestion)(?:$|-)/i;
const OPEN_TAG_RE = /<([a-z][^>\s/]*(?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTR_TOKEN_RE = /\s+([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?/g;
const ALIGN_VALID_RE = /^(?:left|right|center|justify|start|end)$/;
const ALIGN_INHERIT_RE = /^(?:initial|inherit|unset|revert(?:-layer)?)$/;
const LIST_AWARE_HTML_KEY = Symbol.for('platejs.vnext.listAwareHtml');
const HTML_SLOT_MARKER = '__EDITOR_HTML_SLOT__';
const NOOP_PRESERVE = (..._keys: string[]): void => {};

const HTML_MARK_TAG_MAP: Record<string, string> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  kbd: 'kbd',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  u: 'underline',
};
const CLIPBOARD_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ...LEAF_MARK_TAGS.filter(([k]) => k !== 'code'),
  ['code', 'code'],
  ['kbd', 'kbd'],
];
const STYLE_MARK_CSS: ReadonlyArray<readonly [string, string]> = [
  ['fontSize', 'font-size'],
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontFamily', 'font-family'],
];
const INDENT_KEYS = [
  'indent',
  'indentStart',
  'indentEnd',
  'firstLineIndent',
  'listType',
] as const;

const hasIndentProp = (node: Descendant) =>
  isElementNode(node) && INDENT_KEYS.some((k) => node[k] !== undefined);

export const listKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  if (
    el.listType === 'bulleted' ||
    el.listType === 'numbered' ||
    el.listType === 'task'
  ) {
    return el.listType;
  }
  if (typeof el.listStyleType === 'string' && el.listStyleType) {
    const t = el.listStyleType.toLowerCase();
    return t === 'todo' || t === 'task'
      ? 'task'
      : /^(?:disc|circle|square|bulleted)$/.test(t)
        ? 'bulleted'
        : 'numbered';
  }
  return null;
};

const isModernList = (node: Descendant): node is ElementNode =>
  isElementNode(node) && listKind(node) !== null;

const leaf = (text = ''): TextNode => ({ text });
const nonEmpty = (c: Descendant[]): Descendant[] => (c.length ? c : [leaf()]);
const asRec = (v: unknown): Record<string, unknown> | null =>
  isRecord(v) ? v : null;
const asFn = <T>(v: unknown): T | undefined =>
  typeof v === 'function' ? (v as T) : undefined;
const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined;
const parsePosNum = (raw?: string) => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const plainTextOf = (node: Descendant): string =>
  isTextNode(node)
    ? node.text.replaceAll('\uFEFF', '')
    : node.children.map(plainTextOf).join('');
const sortCodecs = <
  T extends { readonly order: number; readonly priority: number },
>(
  map: ReadonlyMap<string, T>
): T[] =>
  [...map.values()].sort(
    (a, b) => b.priority - a.priority || a.order - b.order
  );

const HTML_CONTENT_SENTINEL = Symbol('editor.html.content');
class HtmlRootContent {
  readonly html: string;
  constructor(html: string) {
    this.html = html;
  }
}

const formatCodecAttrs = (
  rawAttrs: Readonly<Record<string, unknown>> | undefined,
  options?: {
    readonly className?: string;
    readonly keepCodecAttrs?: boolean;
    readonly style?: unknown;
  }
): string => {
  const ordinary: Record<string, string | undefined> = {};
  const codecFields: Record<string, string> = {};
  if (isObj(rawAttrs) && !Array.isArray(rawAttrs)) {
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (v == null || v === false || !isSafeObjectKey(k)) continue;
      const lower = k.toLowerCase();
      const isCodec =
        lower.startsWith('data-editor-html-') ||
        lower === 'data-editor-keep-with-next';
      if (
        !options?.keepCodecAttrs &&
        /^(?:data-authored|data-editor|data-slate-.*)$/i.test(k)
      ) {
        continue;
      }
      const str =
        typeof v === 'string' ||
        typeof v === 'number' ||
        typeof v === 'bigint' ||
        typeof v === 'symbol'
          ? String(v)
          : '';
      (options?.keepCodecAttrs && isCodec ? codecFields : ordinary)[k] = str;
    }
  }
  let styleObj: Record<string, string | number | undefined> | undefined;
  if (isString(options?.style) && options.style) {
    const safe = sanitizeStyleString(options.style);
    if (safe) {
      ordinary.style = ordinary.style ? `${ordinary.style};${safe}` : safe;
    }
  } else if (isObj(options?.style) && !Array.isArray(options?.style)) {
    styleObj = options.style as Record<string, string | number | undefined>;
  }
  return serializeAttrs(
    ordinary,
    options?.className || undefined,
    styleObj,
    options?.keepCodecAttrs ? codecFields : undefined
  );
};

const renderEncodedDescriptor = (
  desc: unknown,
  childrenHtml: string,
  options?: {
    readonly defaultTag?: string;
    readonly extraAttrs?: Readonly<
      Record<string, boolean | string | undefined>
    >;
    readonly keepCodecAttrs?: boolean;
    readonly rawStrings?: boolean;
  }
): string | null => {
  if (desc == null || desc === false) return options?.rawStrings ? null : '';
  if (desc === HTML_CONTENT_SENTINEL) return childrenHtml;
  if (desc instanceof HtmlRootContent) return desc.html;
  if (typeof desc === 'string') {
    return options?.rawStrings ? desc : escapeHtmlText(desc);
  }
  const childOpts = options?.extraAttrs
    ? { ...options, extraAttrs: undefined }
    : options;
  if (Array.isArray(desc)) {
    return desc
      .map(
        (item) => renderEncodedDescriptor(item, childrenHtml, childOpts) ?? ''
      )
      .join('');
  }
  if (!isObj(desc)) return options?.rawStrings ? null : '';
  if (options?.rawStrings && isString(desc.html)) return desc.html;
  if (typeof desc.text === 'string' && typeof desc.tag !== 'string') {
    return escapeHtmlText(desc.text);
  }
  const rawTag =
    isString(desc.tag) && desc.tag ? desc.tag : options?.defaultTag;
  if (!rawTag) return options?.rawStrings ? null : '';
  const tag = options?.rawStrings
    ? sanitizeTag(rawTag, options.defaultTag ?? 'div')
    : rawTag.toLowerCase();
  if (!SAFE_HTML_TAGS.has(tag)) {
    return desc.children === HTML_CONTENT_SENTINEL ? childrenHtml : '';
  }
  const attrsStr = formatCodecAttrs(
    {
      ...options?.extraAttrs,
      ...(isObj(desc.attributes ?? desc.attrs)
        ? ((desc.attributes ?? desc.attrs) as Record<string, unknown>)
        : {}),
    },
    {
      className: isString(desc.className) ? desc.className : undefined,
      keepCodecAttrs: options?.keepCodecAttrs,
      style: desc.style,
    }
  );
  if (VOID_TAGS.has(tag)) return `<${tag}${attrsStr}>`;
  const inner =
    desc.children === undefined
      ? options?.rawStrings
        ? childrenHtml
        : ''
      : options?.rawStrings && isString(desc.children)
        ? desc.children
        : (renderEncodedDescriptor(desc.children, childrenHtml, childOpts) ??
          '');
  return `<${tag}${attrsStr}>${inner}</${tag}>`;
};

const stripEditorMetadataFromNodes = (
  nodes: readonly Descendant[]
): Descendant[] =>
  nodes.map((node) => {
    const clean = Object.fromEntries(
      Object.entries(node).filter(([k]) => !STRIPPED_NODE_PROP_RE.test(k))
    );
    return isElementNode(node)
      ? {
          ...clean,
          children: stripEditorMetadataFromNodes(node.children),
          type: node.type,
        }
      : { ...clean, text: node.text };
  });

const stripEditorAttrsFromHtml = (html: string): string => {
  if (!/data-/i.test(html) && !html.includes('class="editor-')) return html;
  return html.replace(OPEN_TAG_RE, (full, body: string) => {
    let inner = body;
    if (/data-/i.test(inner)) {
      inner = inner.replace(
        /^([^\s/]+)([\s\S]*)$/,
        (_, tag: string, rest: string) =>
          tag +
          rest.replace(ATTR_TOKEN_RE, (attr, name: string) => {
            const lower = name.toLowerCase();
            return !lower.startsWith('data-editor-html-') &&
              lower !== 'data-editor-keep-with-next' &&
              STRIPPED_HTML_ATTR_RE.test(lower)
              ? ''
              : attr;
          })
      );
    }
    if (inner.includes('class="editor-')) {
      inner = inner.replace(
        /\s+class="(?:editor-heading|editor-paragraph)"/g,
        ''
      );
    }
    return inner === body ? full : `<${inner}>`;
  });
};

interface HtmlMatchRule {
  readonly attributes?: Readonly<Record<string, boolean | string>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string>>;
  readonly tag?: string | readonly string[];
}
interface HtmlElementLike {
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly HtmlElementLike[];
  readonly dataset: Readonly<Record<string, string>>;
  readonly getAttribute: (name: string) => string | null;
  readonly hasAttribute: (name: string) => boolean;
  readonly style: Readonly<Record<string, string>>;
  readonly tagName: string;
  readonly textContent: string;
}
interface HtmlEncodedDescriptor {
  readonly attributes?: Readonly<Record<string, boolean | string | undefined>>;
  readonly children?: unknown;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag?: string;
}
interface ResolvedHtmlElementCodec {
  readonly continuation?: (ctx: {
    readonly block: ElementNode;
    readonly preserve: (...keys: string[]) => void;
  }) => Record<string, unknown> | undefined;
  readonly createsElement?: boolean;
  readonly decode?: (ctx: {
    readonly decodeInline?: (child: HtmlElementLike) => Descendant[];
    readonly element: HtmlElementLike;
    readonly html?: string;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
    readonly report?: (d: {
      action: 'dropped' | 'replaced' | 'unwrapped';
      kind: 'attribute' | 'element' | 'style';
      message: string;
    }) => void;
    readonly tag?: string;
  }) => unknown;
  readonly deserialize?: (
    el: HtmlElementLike,
    ctx: { readonly html: string; readonly tag: string }
  ) => unknown;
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
  readonly pluginKey: string;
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
    readonly html?: string;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
    readonly tag?: string;
  }) => unknown;
  readonly deserialize?: (
    el: HtmlElementLike,
    ctx: { readonly html: string; readonly tag: string }
  ) => unknown;
  readonly encode?: (ctx: {
    readonly node: Record<string, unknown>;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
    readonly value: unknown;
  }) => HtmlEncodedDescriptor | null | undefined;
  readonly match: readonly HtmlMatchRule[];
  readonly order: number;
  readonly pluginKey: string;
  readonly pluginState?: unknown;
  readonly priority: number;
  readonly propKey: string;
}
interface ResolvedHtmlCodecs {
  readonly elementByType: ReadonlyMap<string, ResolvedHtmlElementCodec>;
  readonly elementList: readonly ResolvedHtmlElementCodec[];
  readonly hasStoreSpecs: boolean;
  readonly imageType: 'image' | 'img' | undefined;
  readonly knownKeys: ReadonlySet<string>;
  readonly markByKey: ReadonlyMap<string, ResolvedHtmlPropertyCodec>;
  readonly markList: readonly ResolvedHtmlPropertyCodec[];
  readonly propertyByKey: ReadonlyMap<string, ResolvedHtmlPropertyCodec>;
  readonly propertyList: readonly ResolvedHtmlPropertyCodec[];
  readonly ruleTags: ReadonlySet<string> | null;
  readonly useHeadingLevel: boolean;
  readonly useTableRow: boolean;
  readonly useTableSchema: boolean;
}

const RAW_PLUGINS_CACHE = new WeakMap<readonly Plugin[], CompiledPlugins>();
const CODECS_CACHE = new WeakMap<
  CompiledPlugins,
  Map<object | null, ResolvedHtmlCodecs | null>
>();

const computeRuleTags = (
  elements: readonly ResolvedHtmlElementCodec[],
  props: readonly ResolvedHtmlPropertyCodec[]
): ReadonlySet<string> | null => {
  const tags = new Set<string>();
  for (const list of [elements, props] as const) {
    for (const c of list) {
      for (const r of c.match) {
        if (!r.tag) return null;
        if (typeof r.tag === 'string') tags.add(r.tag.toLowerCase());
        else for (const t of r.tag) tags.add(t.toLowerCase());
      }
    }
  }
  return tags;
};

function resolvePluginHtmlCodecs(
  options:
    | (Pick<HtmlParseOptions, 'plugins' | 'schema'> & {
        readonly compiledPlugins?: CompiledPlugins;
        readonly editor?: Editor;
      })
    | undefined
): ResolvedHtmlCodecs | null {
  const rawPlugins = options?.plugins;
  let compiled: CompiledPlugins | null = options?.compiledPlugins ?? null;
  if (!compiled) {
    if (
      isRecord(rawPlugins) &&
      typeof rawPlugins.getFacet === 'function' &&
      rawPlugins.pluginKeys instanceof Set
    ) {
      compiled = rawPlugins as unknown as CompiledPlugins;
    } else if (Array.isArray(rawPlugins) && rawPlugins.length > 0) {
      compiled = RAW_PLUGINS_CACHE.get(rawPlugins as readonly Plugin[]) ?? null;
      if (!compiled) {
        compiled = compilePlugins(rawPlugins as readonly Plugin[]);
        RAW_PLUGINS_CACHE.set(rawPlugins as readonly Plugin[], compiled);
      }
    }
  }
  if (!compiled) return null;

  const schemaKey =
    options?.schema && typeof options.schema === 'object'
      ? options.schema
      : null;
  let bySchema = CODECS_CACHE.get(compiled);
  let base: ResolvedHtmlCodecs | null | undefined = bySchema?.get(schemaKey);

  if (base === undefined) {
    const elementByType = new Map<string, ResolvedHtmlElementCodec>();
    const markByKey = new Map<string, ResolvedHtmlPropertyCodec>();
    const propertyByKey = new Map<string, ResolvedHtmlPropertyCodec>();
    const seenKeys = new Set<string>(compiled.pluginKeys);
    const schemaInputs = collectSchemaContributions(
      compiled.getFacet(schemaFacet),
      undefined,
      compiled.pluginKeys,
      compiled.pluginOptions
    );
    const compiledSchema =
      schemaKey &&
      'nodes' in schemaKey &&
      (schemaKey as { nodes?: unknown }).nodes instanceof Map
        ? (schemaKey as import('../core').CompiledSchema)
        : compileSchema(schemaInputs.defs, schemaInputs.schemaConfig);
    for (const nodeType of compiledSchema.nodes.keys()) seenKeys.add(nodeType);
    for (const [, alias] of schemaInputs.aliases) seenKeys.add(alias);

    const storeSpecs = compiled.getFacet(pluginStoreFacet);
    const propKeysByPlugin = new Map<string, string[]>();
    const markKeys = collectSchemaMarkKeys(compiled, schemaInputs.aliases);
    for (const contrib of compiled.getFacet(schemaFacet)) {
      if (contrib.kind === 'property') {
        const k = contrib.pluginKey ?? contrib.key;
        const list = propKeysByPlugin.get(k) ?? [];
        list.push(contrib.key);
        propKeysByPlugin.set(k, list);
      } else if (contrib.kind === 'raw') {
        const k = contrib.pluginKey ?? '';
        const declared = evaluateRawSchema(
          contrib.schema,
          k,
          compiled,
          schemaInputs.aliases
        );
        const props = declared ? asRec(declared.properties) : null;
        if (k && props) propKeysByPlugin.set(k, Object.keys(props));
      }
    }

    let order = 0;
    for (const [key, rawEntry] of compiled.getFacet(formatFacet).get('html') ??
      []) {
      if (key === 'html') continue;
      const rawCodec = Array.isArray(rawEntry) ? rawEntry[0] : rawEntry;
      if (!isRecord(rawCodec)) continue;
      const nodeType = schemaInputs.aliases.get(key) ?? key;
      const nodeSchema = compiledSchema.nodes.get(nodeType);
      const init = storeSpecs.get(key)?.initialState;
      const pluginState = typeof init === 'function' ? init() : init;
      const match = Array.isArray(rawCodec.match)
        ? (rawCodec.match.filter(isRecord) as HtmlMatchRule[])
        : [];
      const priority =
        typeof rawCodec.priority === 'number' &&
        Number.isFinite(rawCodec.priority)
          ? rawCodec.priority
          : 0;
      const decode = asFn<ResolvedHtmlElementCodec['decode']>(rawCodec.decode);
      const deserialize = asFn<ResolvedHtmlElementCodec['deserialize']>(
        rawCodec.deserialize
      );
      const encode = asFn<ResolvedHtmlElementCodec['encode']>(rawCodec.encode);
      order += 1;

      if (!nodeSchema) {
        if (
          (rawCodec.__isMark || markKeys.has(key)) &&
          rawCodec.createsElement !== true
        ) {
          markByKey.set(key, {
            decode,
            deserialize,
            encode: encode as unknown as ResolvedHtmlPropertyCodec['encode'],
            match,
            order,
            pluginKey: key,
            pluginState,
            priority,
            propKey:
              (typeof rawCodec.__key === 'string' && rawCodec.__key) || key,
          });
          continue;
        }
        const propKeys = propKeysByPlugin.get(key);
        if (propKeys && rawCodec.createsElement !== true) {
          const propKey = propKeys.length === 1 ? propKeys[0] : key;
          propertyByKey.set(propKey, {
            decode,
            deserialize,
            encode: encode as unknown as ResolvedHtmlPropertyCodec['encode'],
            match,
            order,
            pluginKey: key,
            pluginState,
            priority,
            propKey,
          });
          continue;
        }
      }

      elementByType.set(nodeType, {
        continuation: asFn<ResolvedHtmlElementCodec['continuation']>(
          rawCodec.continuation
        ),
        createsElement:
          rawCodec.createsElement === true &&
          (Boolean(propKeysByPlugin.get(key)) || !nodeSchema),
        decode,
        deserialize,
        encode,
        hasContentRoots: Boolean(
          nodeSchema?.contentRoots &&
          Object.keys(nodeSchema.contentRoots).length > 0
        ),
        isInline: Boolean(nodeSchema?.inline),
        isVoid: Boolean(nodeSchema?.void),
        match,
        order,
        pluginKey: key,
        pluginState,
        prepareDocument: asFn<ResolvedHtmlElementCodec['prepareDocument']>(
          rawCodec.prepareDocument
        ),
        priority,
        serialize: asFn<ResolvedHtmlElementCodec['serialize']>(
          rawCodec.serialize
        ),
        type: nodeType,
      });
    }

    if (
      !elementByType.size &&
      !markByKey.size &&
      !propertyByKey.size &&
      ![...seenKeys].some((k) => KNOWN_BUILTIN_KEYS.has(k))
    ) {
      base = null;
    } else {
      const elementList = sortCodecs(elementByType);
      const propertyList = sortCodecs(propertyByKey);
      const { nodes } = compiledSchema;
      base = {
        elementByType,
        elementList,
        hasStoreSpecs: storeSpecs.size > 0,
        imageType: nodes.has('img')
          ? 'img'
          : nodes.has('image')
            ? 'image'
            : undefined,
        knownKeys: seenKeys,
        markByKey,
        markList: sortCodecs(markByKey),
        propertyByKey,
        propertyList,
        ruleTags: computeRuleTags(elementList, propertyList),
        useHeadingLevel: seenKeys.has('heading') && !seenKeys.has('h1'),
        useTableRow:
          (nodes.has('tableRow') || nodes.has('table')) && !nodes.has('tr'),
        useTableSchema: schemaKey != null && seenKeys.has('tableCell'),
      };
    }

    if (!bySchema) CODECS_CACHE.set(compiled, (bySchema = new Map()));
    bySchema.set(schemaKey, base);
  }

  if (!base || !options?.editor || !base.hasStoreSpecs) return base;
  const ed = options.editor;
  const hydrate = <T extends { pluginKey: string; pluginState?: unknown }>(
    list: readonly T[]
  ) =>
    list.map((c) => {
      try {
        const next = getPluginStore(ed, c.pluginKey).get();
        return next === c.pluginState ? c : { ...c, pluginState: next };
      } catch {
        return c;
      }
    });
  const elementList = hydrate(base.elementList);
  const markList = hydrate(base.markList);
  const propertyList = hydrate(base.propertyList);
  return {
    ...base,
    elementByType: new Map(elementList.map((c) => [c.type, c])),
    elementList,
    markByKey: new Map(markList.map((c) => [c.propKey, c])),
    markList,
    propertyByKey: new Map(propertyList.map((c) => [c.propKey, c])),
    propertyList,
  };
}

const matchesHtmlRules = (
  rules: readonly HtmlMatchRule[],
  tag: string,
  attrs: Readonly<Record<string, string>>
): boolean => {
  if (!rules.length) return false;
  const lowerTag = tag.toLowerCase();
  let styleMap: Readonly<Record<string, string>> | undefined;
  return rules.some(
    (rule) =>
      (!rule.className ||
        (attrs.class ?? '').split(/\s+/).includes(rule.className)) &&
      matchesSingleHtmlRule(
        rule as unknown as Record<string, unknown>,
        lowerTag,
        attrs,
        rule.style ? (styleMap ??= parseCss(attrs.style)) : {}
      )
  );
};

const formatEncodedAttrs = (
  attrs: Readonly<Record<string, boolean | string | undefined>>
): string => formatCodecAttrs(attrs, { keepCodecAttrs: true });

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
          // ignore codec error
        }
      }
      if (desc.children.length) walk(desc.children);
    }
  };
  walk(nodes);
  return fragments;
}

function applyHeadingAnchorAttrs(
  node: Descendant,
  rendered: string,
  refs: ReadonlySet<string>
): string {
  if (!isElementNode(node)) return rendered;
  const headingTag = /^h[1-6]$/.test(node.type)
    ? node.type
    : node.type === 'heading'
      ? `h${typeof node.level === 'number' && node.level >= 1 && node.level <= 6 ? Math.floor(node.level) : 1}`
      : null;
  if (!headingTag) return rendered;
  const rec = node as Readonly<Record<string, unknown>>;
  const bookmark = nonEmptyStr(
    typeof rec.bookmark === 'string' ? rec.bookmark.trim() : ''
  );
  const nodeId =
    typeof rec.id === 'string' && rec.id.trim() && !rec.id.startsWith('fill.')
      ? rec.id
      : null;
  const extraAttrs = bookmark
    ? ` id="${escapeHtmlAttr(bookmark)}" data-bookmark="${escapeHtmlAttr(bookmark)}"`
    : nodeId && refs.has(`heading-${nodeId}`)
      ? ` id="${escapeHtmlAttr(`heading-${nodeId}`)}"`
      : '';
  const openPrefix = `<${headingTag}`;
  if (!extraAttrs || !rendered.startsWith(openPrefix)) return rendered;
  const gt = rendered.indexOf('>', openPrefix.length);
  return (gt !== -1 ? rendered.slice(0, gt) : rendered).includes(' id=')
    ? rendered
    : `${openPrefix}${extraAttrs}${rendered.slice(openPrefix.length)}`;
}

const injectAttrsIntoOpeningTag = (
  html: string,
  extraAttrs: Readonly<Record<string, boolean | string | undefined>>
) => {
  const { style, ...attrs } = extraAttrs;
  const formatted =
    formatEncodedAttrs(attrs) +
    (typeof style === 'string' ? ` style="${escapeHtmlAttr(style)}"` : '');
  return formatted
    ? html.replace(
        /<([a-z][^>\s/]*(?:[^>"']|"[^"]*"|'[^']*')*)>/i,
        (_, body: string) =>
          body.endsWith('/')
            ? `<${body.slice(0, -1)}${formatted}/>`
            : `<${body}${formatted}>`
      )
    : html;
};

type SerializeNodesOptions = Pick<
  HtmlSerializeOptions,
  'plugins' | 'projection' | 'schema'
> & {
  readonly includeEditorAttrs?: boolean;
  readonly root?: string;
};

/** Serializes a document value or node list into an HTML string. */
export const serializeNodesToHtml = (
  source: DocumentValue | readonly Descendant[],
  options?: SerializeNodesOptions
) => serializeHtmlContent(source, options, []);

function serializeHtmlContent(
  source: DocumentValue | readonly Descendant[],
  options: SerializeNodesOptions | undefined,
  warnings: HtmlWarningDiagnostic[]
): string {
  const includeEditorAttrs = options?.includeEditorAttrs === true;
  const codecs = resolvePluginHtmlCodecs(options);
  const known = codecs?.knownKeys;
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
    const rawChildren =
      root !== 'main' && roots && Object.hasOwn(roots, root) && roots[root]
        ? roots[root]
        : projected.children;
    const nodes = includeEditorAttrs
      ? rawChildren
      : stripEditorMetadataFromNodes(rawChildren);
    const refs = collectReferencedHeadingFragments(nodes);

    const serializeNode = (
      node: Descendant,
      path: readonly number[],
      pre = false,
      listPos = 1
    ): string => {
      if (!isElementNode(node)) {
        const html = renderBasicNodeToHtml(node, path, includeEditorAttrs);
        let leafHtml = pre ? html : html.replaceAll(/\r\n?|\n/g, '<br>');
        const leafRec = node as Record<string, unknown>;
        for (const mc of codecs?.markList ?? []) {
          const value = leafRec[mc.propKey];
          if (value === undefined || value === false || !mc.encode) continue;
          try {
            const encoded = mc.encode({
              node: leafRec,
              pluginState: mc.pluginState,
              preserve: NOOP_PRESERVE,
              value,
            });
            if (encoded) {
              leafHtml =
                renderEncodedDescriptor(encoded, leafHtml, {
                  keepCodecAttrs: true,
                }) ?? '';
            }
          } catch {
            // ignore codec error
          }
        }
        const styles: string[] = [];
        for (const [key, css] of STYLE_MARK_CSS) {
          const val = node[key];
          if (
            !leafHtml.includes(`${css}:`) &&
            known?.has(key) &&
            typeof val === 'string' &&
            !isUnsafeCssValue(val)
          ) {
            styles.push(`${css}: ${val}`);
          }
        }
        if (styles.length) {
          const open = `<span style="${escapeHtmlAttr(styles.join('; '))}">`;
          leafHtml =
            leafHtml.startsWith('<code>') && leafHtml.endsWith('</code>')
              ? `<code>${open}${leafHtml.slice(6, -7)}</span></code>`
              : `${open}${leafHtml}</span>`;
        }
        return leafHtml;
      }

      const nodeRec = node as Record<string, unknown>;
      const extraAttrs: Record<string, boolean | string | undefined> = {};
      const blockStyle: string[] = [];
      if (known?.has('lineHeight')) {
        if (typeof node.lineHeight === 'number') {
          blockStyle.push(`line-height: ${node.lineHeight}`);
        }
        for (const [key, side, suffix] of [
          ['spaceBefore', 'top', 'before'],
          ['spaceAfter', 'bottom', 'after'],
        ] as const) {
          if (typeof node[key] !== 'number') continue;
          blockStyle.push(`margin-${side}: ${node[key]}px`);
          extraAttrs[`data-editor-html-space-${suffix}`] = String(node[key]);
        }
      }
      if (
        known?.has('textAlign') &&
        typeof node.textAlign === 'string' &&
        !isUnsafeCssValue(node.textAlign)
      ) {
        blockStyle.push(`text-align: ${node.textAlign}`);
      }
      if (known?.has('pageFlow') && typeof node.keepWithNext === 'boolean') {
        extraAttrs['data-editor-keep-with-next'] = String(node.keepWithNext);
        if (node.keepWithNext) blockStyle.push('break-after: avoid');
      }
      if (known?.has('bookmark') && typeof node.bookmark === 'string') {
        extraAttrs['data-bookmark'] = node.bookmark;
      }
      if (known) {
        const { between, declarations, stroke } = encodeParagraphStyle(
          node,
          known
        );
        blockStyle.push(...declarations);
        if (between) {
          extraAttrs['data-editor-html-paragraph-border-between'] = 'true';
          extraAttrs['data-editor-html-paragraph-border-stroke'] = stroke;
        }
      }
      if (blockStyle.length) extraAttrs.style = blockStyle.join('; ');

      for (const pc of codecs?.propertyList ?? []) {
        const value = nodeRec[pc.propKey];
        if (value === undefined || !pc.encode) continue;
        try {
          const encoded = pc.encode({
            node: nodeRec,
            pluginState: pc.pluginState,
            preserve: NOOP_PRESERVE,
            value,
          });
          for (const [k, v] of Object.entries(encoded?.attributes ?? {})) {
            if (k.toLowerCase() === 'style') {
              const safe = typeof v === 'string' && sanitizeStyleString(v);
              if (safe) {
                extraAttrs.style = extraAttrs.style
                  ? `${extraAttrs.style}; ${safe}`
                  : safe;
              }
            } else if (v !== undefined) extraAttrs[k] = v;
          }
        } catch {
          // ignore codec error
        }
      }

      const { tag } = defaultElementSpec(node);
      let listIndex = 0;
      let prevList: unknown;
      const childrenHtml = node.children
        .map((child, idx) => {
          const curList = isElementNode(child) ? child.listId : undefined;
          listIndex = curList && curList === prevList ? listIndex + 1 : 1;
          prevList = curList;
          const display =
            node.type === 'reference'
              ? (node.alias ?? node.label ?? node.ref)
              : undefined;
          return serializeNode(
            typeof display === 'string' && isTextNode(child)
              ? { ...child, text: display }
              : child,
            [...path, idx],
            pre || tag === 'pre',
            listIndex
          );
        })
        .join('');

      if (
        known?.has('list') &&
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
          ? `<ol start="${listPos}">${li}</ol>`
          : `<ul>${li}</ul>`;
      }
      if (
        known?.has('tableCell') &&
        !includeEditorAttrs &&
        (codecs?.useTableSchema ||
          node.type !== 'table' ||
          Object.keys(node).some((k) => k !== 'type' && k !== 'children'))
      ) {
        const tableHtml = encodeHtmlTableNode(node, childrenHtml);
        if (tableHtml !== undefined) return tableHtml;
      }
      if (known?.has('details')) {
        if (node.type === 'details') {
          return `<details>${childrenHtml}</details>`;
        }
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
      if (
        known?.has('columnGroup') &&
        (node.type === 'columnGroup' || node.type === 'column')
      ) {
        const { width } = node;
        const colAttr =
          node.type === 'columnGroup'
            ? ' data-editor-html-column-group=""'
            : ` data-editor-html-column=""${typeof width === 'number' && Number.isFinite(width) && width > 0 && width !== 1 ? ` data-editor-html-column-width="${width}"` : ''}`;
        return `<div${colAttr}${formatEncodedAttrs(extraAttrs)}>${childrenHtml}</div>`;
      }

      const finish = (html: string) =>
        applyHeadingAnchorAttrs(node, html, refs);
      const withExtra = (html: string) =>
        Object.keys(extraAttrs).length
          ? injectAttrsIntoOpeningTag(html, extraAttrs)
          : html;
      const elCodec = codecs?.elementByType.get(node.type);
      if (elCodec?.encode) {
        const encoded = elCodec.encode({
          content: HTML_CONTENT_SENTINEL,
          contentRoot: (slot) => {
            const slots = asRec(nodeRec.childRoots);
            const target =
              slots && Object.hasOwn(slots, slot) ? slots[slot] : undefined;
            return typeof target === 'string'
              ? new HtmlRootContent(renderRoot(target))
              : null;
          },
          node: nodeRec,
          pluginState: elCodec.pluginState,
          preserve: NOOP_PRESERVE,
        });
        if (encoded) {
          return finish(
            renderEncodedDescriptor(encoded, childrenHtml, {
              extraAttrs,
              keepCodecAttrs: true,
            }) ?? ''
          );
        }
      }
      if (elCodec?.serialize) {
        const serialized = elCodec.serialize(node);
        if (typeof serialized === 'string') {
          return finish(withExtra(serialized));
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
      const shell = renderBasicNodeToHtml(
        { ...fallback, children: [leaf(HTML_SLOT_MARKER)] },
        path,
        includeEditorAttrs
      );
      const slotIdx = shell.indexOf(HTML_SLOT_MARKER);
      const combined = withExtra(
        slotIdx !== -1
          ? `${shell.slice(0, slotIdx)}${childrenHtml}${shell.slice(slotIdx + HTML_SLOT_MARKER.length)}`
          : renderBasicNodeToHtml(node, path, includeEditorAttrs)
      );
      return node.type === 'image' &&
        known?.has('image') &&
        combined.startsWith('<img ')
        ? `<figure class="editor-image">${combined}<figcaption></figcaption></figure>`
        : finish(combined);
    };

    const html = nodes.map((node, i) => serializeNode(node, [i])).join('');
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

export function serializeEditorNodesToHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path = [],
  richOptions?: Readonly<{
    readonly renderFallback: (el: ElementNode, path: Path) => string;
    readonly serializeTable?: (
      el: ElementNode,
      path: Path,
      renderChildren: (
        children: readonly Descendant[],
        basePath: Path
      ) => string
    ) => string | null | undefined;
  }>
): string {
  const rich = Boolean(richOptions);
  const port = !basePath.length ? editor.getPort(HtmlCodecPort) : null;
  if (!rich && port) return port.serialize(nodes);
  const htmlCodecs = facet(editor, formatFacet).get('html');
  const markKeys = collectSchemaMarkKeys(editor.state.plugins);
  const encoders = new Map<string, HtmlCodecDescriptor>();
  for (const [k, raw] of htmlCodecs ?? []) {
    const v = Array.isArray(raw) ? raw[0] : raw;
    if (isObj(v)) {
      if (rich && !isFunction(v.encode) && !isFunction(v.serialize)) continue;
      encoders.set(k, v);
    }
  }
  const encodeProps = (
    node: Descendant,
    apply: (key: string, encoded: unknown) => void
  ) => {
    if (rich && isTextNode(node)) {
      for (const [k, v] of Object.entries(node)) {
        if (k === 'text' || v == null || v === false) continue;
        const enc = encoders.get(k);
        if (!enc || !isFunction(enc.encode)) continue;
        try {
          apply(k, enc.encode({ leaf: node, mark: k, node, value: v }));
        } catch {
          // ignore codec error
        }
      }
      return;
    }
    if (!htmlCodecs) return;
    const source = isTextNode(node)
      ? { leaf: node, marks: node }
      : { element: node, node };
    for (const [key, raw] of htmlCodecs) {
      const codec = (Array.isArray(raw) ? raw[0] : raw) as HtmlCodecDescriptor;
      if (
        (!codec?.__isMark && !markKeys.has(key)) ||
        !isFunction(codec.encode)
      ) {
        continue;
      }
      const prop = codec.__key ?? key;
      const value = node[prop];
      if (value == null || value === false) continue;
      try {
        apply(
          prop,
          codec.encode({ ...source, preserve: NOOP_PRESERVE, value })
        );
      } catch {
        // ignore codec error
      }
    }
  };
  const applyElProps = (n: ElementNode, html: string): string => {
    if (rich || !htmlCodecs || !html) return html;
    let extra = '';
    encodeProps(n, (_k, enc) => {
      if (isObj(enc)) {
        extra += formatCodecAttrs(
          (enc.attributes ?? enc.attrs) as Record<string, unknown> | undefined,
          {
            className: isString(enc.className) ? enc.className : undefined,
            style: enc.style,
          }
        );
      }
    });
    const idx = extra ? html.indexOf('>') : -1;
    return idx > 0 ? `${html.slice(0, idx)}${extra}${html.slice(idx)}` : html;
  };
  const renderEl = (n: ElementNode, path: Path): string => {
    const kids = (c: readonly Descendant[] = n.children, p: Path = path) =>
      renderList(c, p);
    const elCodec = encoders.get(n.type);
    if (elCodec && (rich || (!elCodec.__isMark && !markKeys.has(n.type)))) {
      const childrenHtml = kids();
      if (!rich && isFunction(elCodec.serialize)) {
        try {
          const res = elCodec.serialize(n, { childrenHtml });
          if (isString(res)) return applyElProps(n, res);
        } catch {
          // ignore codec error
        }
      }
      if (isFunction(elCodec.encode)) {
        try {
          const rendered = renderEncodedDescriptor(
            elCodec.encode({
              childrenHtml,
              content: childrenHtml,
              element: n,
              node: n,
              preserve: NOOP_PRESERVE,
              renderChildren: () => childrenHtml,
            }),
            childrenHtml,
            { defaultTag: rich ? undefined : 'div', rawStrings: true }
          );
          if (rendered !== null) return applyElProps(n, rendered);
        } catch {
          // ignore codec error
        }
      }
    }
    const tableHtml = richOptions?.serializeTable?.(n, path, kids);
    if (tableHtml != null) return tableHtml;
    const { type } = n;
    if (type === 'link' || type === 'a') {
      const dest = isString(n.url)
        ? decideInterchangeUrl('navigation', n.url)
        : null;
      return applyElProps(
        n,
        `<a${dest?.ok ? ` href="${escapeHtmlAttr(dest.url)}"` : ''}${serializeAttrs(
          {
            rel: rich && isString(n.rel) ? n.rel : undefined,
            target: isString(n.target) && n.target ? n.target : undefined,
            title: rich && isString(n.title) ? n.title : undefined,
          }
        )}>${kids()}</a>`
      );
    }
    if (
      type === 'codeBlock' ||
      (rich && (type === 'code_block' || type === 'code-block'))
    ) {
      const text = plainTextOf(n);
      const trailing = text.match(/\n+$/)?.[0].length ?? 0;
      const lang =
        (isString(n.language) && n.language) ||
        (rich && isString(n.lang) && n.lang) ||
        undefined;
      return `<pre${serializeAttrs(undefined, undefined, undefined, {
        'data-editor-html-code-meta':
          !rich && isString(n.meta) ? n.meta : undefined,
        'data-editor-html-code-trailing-newlines':
          !rich || trailing > 0 ? String(trailing) : undefined,
        'data-editor-html-language': lang,
      })}><code>${rich ? kids() : escapeHtmlText(text)}</code></pre>`;
    }
    if (rich && /^(?:image|img|mediaEmbed|media_embed)$/.test(type)) {
      const isEmbed = type.startsWith('media');
      const src = sanitizeUrl(isString(n.url) ? n.url : '') || undefined;
      const w =
        typeof n.width === 'number' && Number.isFinite(n.width)
          ? `${n.width}px`
          : isString(n.width) && !isUnsafeCssValue(n.width)
            ? n.width
            : undefined;
      const body = isEmbed
        ? `<iframe${serializeAttrs({ src })}></iframe>`
        : `<img${serializeAttrs({ alt: isString(n.alt) ? n.alt : '', height: typeof n.naturalHeight === 'number' ? String(n.naturalHeight) : undefined, src, width: typeof n.naturalWidth === 'number' ? String(n.naturalWidth) : undefined })} />`;
      return `<figure${serializeAttrs(
        {
          class: isEmbed ? 'editor-media-embed' : 'editor-image',
          style: w ? serializeStyle({ width: w }) || undefined : undefined,
        },
        undefined,
        undefined,
        isEmbed
          ? {
              'data-editor-html-media-provider':
                isString(n.provider) && n.provider ? n.provider : undefined,
              'data-editor-html-media-source-url':
                isString(n.sourceUrl) && n.sourceUrl ? n.sourceUrl : undefined,
              'data-editor-html-media-url': src,
              'data-editor-html-media-width': w,
            }
          : undefined
      )}>${body}${plainTextOf(n) ? `<figcaption>${kids()}</figcaption>` : ''}</figure>`;
    }
    if (type === 'paragraph' || type === 'p') {
      return applyElProps(n, `<p>${kids()}</p>`);
    }
    if (richOptions) {
      if (type === 'heading' || /^h[1-6]$/.test(type)) {
        const level =
          type === 'heading'
            ? typeof n.level === 'number' && n.level >= 1 && n.level <= 6
              ? n.level
              : 1
            : Number(type[1]);
        return `<h${level}>${kids()}</h${level}>`;
      }
      if (type === 'blockquote' || type === 'block-quote') {
        return `<blockquote>${kids()}</blockquote>`;
      }
      return richOptions.renderFallback(n, path);
    }
    return renderBasicNodeToHtml(
      type === 'tableCell' && n.header === true
        ? { ...n, type: 'tableHeader' }
        : n,
      path,
      false,
      editor.state.plugins,
      undefined,
      false,
      editor.state.schema
    );
  };
  const renderList = (
    list: readonly Descendant[],
    parentPath: Path
  ): string => {
    const parts: string[] = [];
    for (let i = 0; i < list.length;) {
      const node = list[i];
      if (isTextNode(node)) {
        let inner = escapeHtmlText(
          rich ? node.text.replaceAll('\uFEFF', '') : node.text
        );
        const handled = new Set<string>();
        encodeProps(node, (key, encoded) => {
          const rendered = renderEncodedDescriptor(encoded, inner, {
            defaultTag: 'span',
            rawStrings: true,
          });
          if (rendered !== null) {
            inner = rendered;
            handled.add(key);
          }
        });
        const rec = node as Record<string, unknown>;
        for (const [k, tag] of CLIPBOARD_MARK_TAGS) {
          if (!handled.has(k) && rec[k]) inner = `<${tag}>${inner}</${tag}>`;
        }
        if (
          !handled.has('script') &&
          (node.script === 'sub' || node.script === 'sup')
        ) {
          inner = `<${node.script}>${inner}</${node.script}>`;
        }
        const styles = STYLE_MARK_CSS.flatMap(([k, css]) => {
          if (handled.has(k)) return [];
          const val = rec[k];
          const cssVal =
            k === 'fontSize' && typeof val === 'number'
              ? `${val}px`
              : isString(val)
                ? val
                : '';
          return cssVal && !isUnsafeCssValue(cssVal)
            ? [`${css}: ${cssVal}`]
            : [];
        });
        parts.push(
          styles.length
            ? `<span style="${escapeHtmlAttr(styles.join('; '))}">${inner}</span>`
            : inner
        );
        i += 1;
        continue;
      }
      if (rich && port && hasIndentProp(node)) {
        const start = i;
        do {
          i += 1;
        } while (i < list.length && hasIndentProp(list[i]));
        parts.push(port.serialize(list.slice(start, i)));
        continue;
      }
      if (rich && isModernList(node)) {
        const listTag = listKind(node) === 'numbered' ? 'ol' : 'ul';
        const items: string[] = [];
        while (i < list.length && isModernList(list[i])) {
          const item = list[i] as ElementNode;
          const itemType = listKind(item) ?? 'bulleted';
          if ((itemType === 'numbered' ? 'ol' : 'ul') !== listTag) break;
          const numStr = (v: unknown) =>
            typeof v === 'number' ? String(v) : undefined;
          items.push(
            `<li${serializeAttrs(undefined, undefined, undefined, {
              'data-editor-html-checked':
                typeof item.checked === 'boolean'
                  ? String(item.checked)
                  : undefined,
              'data-editor-html-indent': numStr(item.indent),
              'data-editor-html-list-id': isString(item.listId)
                ? item.listId
                : undefined,
              'data-editor-html-list-start': numStr(item.listStart),
              'data-editor-html-list-style': isString(item.listStyle)
                ? item.listStyle
                : undefined,
              'data-editor-html-list-type': itemType,
            })}>${renderList(item.children, [...parentPath, i])}</li>`
          );
          i += 1;
        }
        parts.push(`<${listTag}>${items.join('')}</${listTag}>`);
        continue;
      }
      parts.push(renderEl(node, [...parentPath, i]));
      i += 1;
    }
    return parts.join('');
  };
  return renderList(nodes, basePath);
}

const clipboardCodec = (editor: Editor) => ({
  parse: (html: string): readonly Descendant[] => {
    const codec = editor.getPort(HtmlCodecPort);
    if (codec) return codec.parse(html);
    const { plugins, schema } = editor.state;
    const htmlCodecs = plugins.getFacet(formatFacet).get('html');
    const knownMarkKeys = new Set<string>(plugins.pluginKeys);
    for (const k of htmlCodecs?.keys() ?? []) knownMarkKeys.add(k);
    return compileHtmlToNodes(html, {
      allowImages:
        schema.nodes.has('img') ||
        schema.nodes.has('image') ||
        plugins.pluginKeys.has('img') ||
        plugins.pluginKeys.has('image'),
      htmlCodecs,
      knownMarkKeys,
      schema,
    });
  },
  serialize: (nodes: readonly Descendant[]): string =>
    serializeEditorNodesToHtml(editor, nodes),
});

const AUTO_CLOSE_RULES: Readonly<
  Record<string, readonly [readonly string[], readonly string[]]>
> = {
  li: [['li'], ['ul', 'ol', 'menu']],
  td: [
    ['td', 'th'],
    ['tr', 'table'],
  ],
  th: [
    ['td', 'th'],
    ['tr', 'table'],
  ],
  tr: [['tr'], ['table', 'tbody', 'thead', 'tfoot']],
};

function autoCloseImpliedTag(openStack: string[], tag: string): void {
  const rule = P_AUTO_CLOSE_TAGS.has(tag)
    ? ([['p'], ['table', 'td', 'th', 'caption']] as const)
    : AUTO_CLOSE_RULES[tag];
  if (!rule) return;
  for (let k = openStack.length - 1; k >= 0; k -= 1) {
    const cur = openStack[k];
    if (rule[0].includes(cur)) {
      openStack.length = k;
      return;
    }
    if (rule[1].includes(cur)) return;
  }
}

type HtmlImportIssue = {
  action: 'removed' | 'unwrapped';
  impact: 'lossless' | 'lossy';
  kind: 'attribute' | 'element' | 'style' | 'unsupported' | 'url';
  message?: string;
  tag: string;
};

function inspectHtmlSecurityAndDepth(
  source: string,
  codecs: ResolvedHtmlCodecs | null = null
) {
  let hasStructure = false;
  let inlineOnly = true;
  let needsCodec = codecs?.elementList.some((c) => c.prepareDocument) ?? false;
  const issues = new Map<string, HtmlImportIssue>();
  const report = (
    tag: string,
    kind: HtmlImportIssue['kind'],
    impact: 'lossless' | 'lossy' = 'lossy',
    action: 'removed' | 'unwrapped' = 'removed',
    message?: string
  ) => {
    const key = `${tag}:${kind}`;
    const cur = issues.get(key);
    if (
      cur &&
      cur.impact === 'lossy' &&
      (impact !== 'lossy' || cur.action === 'removed' || action !== 'removed')
    ) {
      return;
    }
    issues.set(key, {
      action,
      impact,
      kind,
      ...(message ? { message } : {}),
      tag,
    });
  };
  const inspectAttrs = (tag: string, rawAttrs: string) => {
    if (!rawAttrs.length) return;
    forEachHtmlAttr(rawAttrs, (attrName, attrVal) => {
      const d = decideHtmlAttribute(tag, attrName, attrVal);
      if (d && 'removal' in d) {
        report(
          tag,
          d.removal.kind,
          d.removal.impact,
          d.removal.action,
          d.removal.message
        );
      } else if (
        (attrName === 'href' || attrName === 'xlink:href') &&
        attrVal.trim() &&
        sanitizeUrl(attrVal) === null
      ) {
        report(tag, 'url', 'lossy', tag === 'a' ? 'unwrapped' : 'removed');
      }
      return true;
    });
  };
  let maxTagDepth = 0;
  const openStack: string[] = [];
  const voidCodecs =
    codecs?.elementList.filter((c) => c.isVoid && !c.hasContentRoots) ?? [];
  const ruleTags = codecs?.ruleTags ?? null;
  let skipVoidTag: string | null = null;
  let skipVoidDepth = 0;
  const allowEmbed = Boolean(codecs?.knownKeys.has('mediaEmbed'));

  scanHtmlTokens(source, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
      inlineOnly = false;
      if (skipVoidDepth !== 0 || isClose) return;
      if (tag === 'iframe' && allowEmbed) {
        inspectAttrs(tag, rawAttrs);
        return;
      }
      if (
        tag === 'math' &&
        codecs?.elementList.some((c) =>
          matchesHtmlRules(
            c.match,
            tag,
            rawAttrs.length ? parseHtmlAttrs(rawAttrs) : {}
          )
        )
      ) {
        return;
      }
      const isDecorativeSvg =
        tag === 'svg' && /\baria-hidden\s*=\s*['"]?true\b/i.test(rawAttrs);
      report(
        tag,
        'element',
        LOSSLESS_HTML_TAGS.has(tag) || isDecorativeSvg ? 'lossless' : 'lossy',
        'removed'
      );
    },
    onTag: (tag, rawAttrs, isClose) => {
      if (
        inlineOnly &&
        tag !== 'span' &&
        !Object.hasOwn(HTML_MARK_TAG_MAP, tag)
      ) {
        inlineOnly = false;
      }
      if (skipVoidDepth > 0) {
        if (tag === skipVoidTag) {
          if (isClose) {
            skipVoidDepth -= 1;
            if (skipVoidDepth === 0) skipVoidTag = null;
          } else if (!VOID_HTML_TAGS.has(tag)) skipVoidDepth += 1;
        }
        return;
      }
      if (isClose) {
        const idx = openStack.lastIndexOf(tag);
        if (idx !== -1) openStack.length = idx;
        return;
      }
      let parsedAttrs: Readonly<Record<string, string>> | undefined;
      const getAttrs = () =>
        (parsedAttrs ??= rawAttrs.length ? parseHtmlAttrs(rawAttrs) : {});
      const tagMayMatch = ruleTags === null || ruleTags.has(tag);
      if (codecs && !needsCodec) {
        if (/^(?:ol|ul|li|table|thead|tbody|tfoot|tr|th|td|pre)$/.test(tag)) {
          hasStructure = true;
        }
        if (
          (tag === 'details' && codecs.knownKeys.has('details')) ||
          (tag === 'table' && codecs.useTableSchema) ||
          (tag === 'pre' && codecs.knownKeys.has('codeBlock'))
        ) {
          needsCodec = true;
        } else if (tagMayMatch) {
          const attrs = getAttrs();
          needsCodec =
            codecs.elementList.some((c) =>
              matchesHtmlRules(c.match, tag, attrs)
            ) ||
            codecs.propertyList.some((c) =>
              matchesHtmlRules(c.match, tag, attrs)
            );
        }
      }
      if (
        voidCodecs.length &&
        rawAttrs.length &&
        tagMayMatch &&
        voidCodecs.some((c) => matchesHtmlRules(c.match, tag, getAttrs()))
      ) {
        if (!VOID_HTML_TAGS.has(tag)) {
          skipVoidTag = tag;
          skipVoidDepth = 1;
        }
        maxTagDepth = Math.max(maxTagDepth, openStack.length + 1);
        return;
      }
      if (UNSAFE_HTML_TAGS.has(tag) && !(tag === 'iframe' && allowEmbed)) {
        report(
          tag,
          'element',
          LOSSLESS_HTML_TAGS.has(tag) ? 'lossless' : 'lossy',
          'removed'
        );
      }
      if (
        tag === 'canvas' &&
        (!tagMayMatch ||
          !codecs?.elementList.some((c) =>
            matchesHtmlRules(c.match, tag, getAttrs())
          ))
      ) {
        report(tag, 'unsupported', 'lossy', 'unwrapped');
      }
      if (!UNSAFE_HTML_TAGS.has(tag) || (tag === 'iframe' && allowEmbed)) {
        inspectAttrs(tag, rawAttrs);
      }
      autoCloseImpliedTag(openStack, tag);
      if (!VOID_HTML_TAGS.has(tag)) {
        openStack.push(tag);
        maxTagDepth = Math.max(maxTagDepth, openStack.length);
      } else maxTagDepth = Math.max(maxTagDepth, openStack.length + 1);
    },
    onText: () => {},
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return {
    inlineOnly,
    issues,
    maxTagDepth,
    useBuiltinStructure: hasStructure && !needsCodec,
  };
}

const isAstEl = (n: HtmlAstNode | undefined): n is HtmlAstElement =>
  n?.kind === 'element';
const isWsAst = (n: HtmlAstNode) => n.kind === 'text' && /^\s+$/.test(n.text);
const isWsOnlyAst = (n: HtmlAstNode): boolean =>
  isWsAst(n) ||
  (n.kind === 'element' && n.tag === 'span' && n.children.every(isWsOnlyAst));
const isTodoCheckboxAst = (n: HtmlAstNode) =>
  isAstEl(n) && n.tag === 'input' && n.attrs.type?.toLowerCase() === 'checkbox';
const astTextContent = (nodes: readonly HtmlAstNode[]): string =>
  nodes
    .map((n) => (n.kind === 'text' ? n.text : astTextContent(n.children)))
    .join('');
const camel = (k: string) =>
  k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function makeHtmlElementLike(el: HtmlAstElement): HtmlElementLike {
  const dataset: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attrs)) {
    if (k.startsWith('data-')) dataset[camel(k.slice(5))] = v;
  }
  const style: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(parseCss(el.attrs.style))) {
    style[k.startsWith('--') ? k : camel(k)] = v;
  }
  return {
    attributes: el.attrs,
    get children() {
      return el.children.filter(isAstEl).map(makeHtmlElementLike);
    },
    dataset,
    getAttribute: (name) => {
      const k = name.toLowerCase();
      return Object.hasOwn(el.attrs, k) ? el.attrs[k] : null;
    },
    hasAttribute: (name) => Object.hasOwn(el.attrs, name.toLowerCase()),
    style,
    tagName: el.tag.toUpperCase(),
    textContent: astTextContent(el.children),
  };
}

const collectCodeBlockText = (list: readonly HtmlAstNode[]): string => {
  const parts: string[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (!isAstEl(c)) parts.push(c.text);
    else if (c.tag === 'select') continue;
    else if (c.tag === 'br') parts.push('\n');
    else if (CODE_BLOCK_SEPARATORS.has(c.tag)) {
      if (parts.length > 0 && !parts.at(-1)?.endsWith('\n')) parts.push('\n');
      parts.push(collectCodeBlockText(c.children));
      if (i + 1 < list.length && !parts.at(-1)?.endsWith('\n')) {
        parts.push('\n');
      }
    } else parts.push(collectCodeBlockText(c.children));
  }
  return parts.join('');
};

const withMarks = (
  node: ElementNode,
  marks: Record<string, unknown>
): ElementNode =>
  Object.keys(marks).length
    ? {
        ...node,
        children: node.children.map((c) =>
          isTextNode(c)
            ? { ...marks, ...c }
            : isElementNode(c)
              ? withMarks(c, marks)
              : c
        ),
      }
    : node;

const findFirstTag = (
  nodes: readonly HtmlAstNode[],
  tag: string
): HtmlAstElement | null => {
  for (const c of nodes) {
    if (!isAstEl(c)) continue;
    const hit = c.tag === tag ? c : findFirstTag(c.children, tag);
    if (hit) return hit;
  }
  return null;
};

function normalizeInlineVoidSpacers(children: Descendant[]): Descendant[] {
  if (!children.length) return [leaf()];
  const out: Descendant[] = [];
  for (const child of children) {
    const prev = out.at(-1);
    if (isElementNode(child)) {
      if (!prev || isElementNode(prev)) out.push(leaf());
      out.push(child);
    } else if (prev && !isElementNode(prev) && sameTextMarks(prev, child)) {
      out[out.length - 1] = { ...prev, text: prev.text + child.text };
    } else out.push(child);
  }
  if (isElementNode(out.at(-1))) out.push(leaf());
  return out;
}

const mergeTextLeaves = (list: readonly Descendant[]): Descendant[] => {
  const merged: Descendant[] = [];
  for (const item of list) {
    const prev = merged.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(item) &&
      sameTextMarks(prev, item)
    ) {
      merged[merged.length - 1] = { ...prev, text: prev.text + item.text };
    } else merged.push(item);
  }
  return merged;
};

function decodeHtmlWithCodecs(
  source: string,
  codecs: ResolvedHtmlCodecs,
  roots: Record<string, readonly Descendant[]>,
  warnings: HtmlWarningDiagnostic[],
  listMode?: ListHtmlMode
): Descendant[] {
  const { knownKeys, ruleTags } = codecs;
  const ast = listMode
    ? parseHtmlToCodecAst(
        source,
        knownKeys.has('mediaEmbed'),
        LIST_AST_SKIP_RAW_TAGS
      )
    : prepareCodecHtmlAst(
        source,
        knownKeys.has('mediaEmbed'),
        codecs.elementList.flatMap((c) =>
          c.prepareDocument ? [c.prepareDocument] : []
        ),
        parseHtmlToCodecAst
      );

  const preformatted = new WeakSet<HtmlAstNode>();
  if (listMode) {
    const inherit = (
      nodes: readonly HtmlAstNode[],
      dir?: string,
      pre = false
    ) => {
      for (const n of nodes) {
        if (isAstEl(n)) {
          if (dir && !n.attrs.dir) n.attrs.dir = dir;
          const ws = parseCss(n.attrs.style)['white-space'];
          inherit(n.children, n.attrs.dir, ws ? ws.startsWith('pre') : pre);
        } else if (pre) preformatted.add(n);
      }
    };
    inherit(ast);
  }

  let droppedElement = false;
  const docs = /id=["']docs-internal-guid/i.test(source);
  const pushUnsupported = (
    owner: string,
    kind: 'attribute' | 'element' | 'style',
    message: string,
    extra?: {
      action?: 'dropped' | 'replaced' | 'unwrapped';
      attribute?: string;
      tag?: string;
    }
  ) => {
    if (listMode) {
      listMode.loss(
        extra?.action ?? 'dropped',
        extra?.tag ?? owner,
        message,
        extra?.attribute
      );
      return;
    }
    warnings.push({
      action: extra?.action ?? 'dropped',
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind,
      message,
      owner,
      phase: 'parse',
      severity: 'warning',
      ...(extra?.tag !== undefined
        ? {
            source: {
              kind: 'tree',
              path: [],
              tag: extra.tag,
              ...(extra.attribute ? { attribute: extra.attribute } : {}),
            },
          }
        : {}),
    });
  };

  const matchElementCodec = (el: HtmlAstElement) =>
    ruleTags === null || ruleTags.has(el.tag)
      ? (codecs.elementList.find((c) =>
          matchesHtmlRules(c.match, el.tag, el.attrs)
        ) ?? null)
      : null;

  const isInlineNode = (n: HtmlAstNode): boolean => {
    if (!isAstEl(n)) return true;
    if (listMode && n.tag === 'img') return true;
    const codec = matchElementCodec(n);
    if (codec) return codec.isInline;
    if (
      n.tag === 'span' ||
      n.tag === 'a' ||
      n.tag === 'br' ||
      Object.hasOwn(HTML_MARK_TAG_MAP, n.tag)
    ) {
      return true;
    }
    return Boolean(
      listMode &&
      (INLINE_EXTRA_TAGS.has(n.tag) ||
        codecs.markList.some((m) => matchesHtmlRules(m.match, n.tag, n.attrs)))
    );
  };

  const hasBlockDescendant = (node: HtmlAstNode): boolean =>
    isAstEl(node) &&
    node.children.some(
      (c) => isAstEl(c) && (!isInlineNode(c) || hasBlockDescendant(c))
    );

  const findSingleListWrapper = (
    nodes: readonly HtmlAstNode[]
  ): HtmlAstElement | null => {
    const nonWs = nodes.filter((c) => !isWsAst(c));
    if (nonWs.length !== 1 || !isAstEl(nonWs[0])) return null;
    const only = nonWs[0];
    return only.tag === 'ul' || only.tag === 'ol'
      ? only
      : only.tag === 'code'
        ? findSingleListWrapper(only.children)
        : null;
  };

  const isBlockElem = (c: Descendant): c is ElementNode =>
    isElementNode(c) &&
    c.type !== 'link' &&
    c.type !== 'a' &&
    !codecs.elementByType.get(c.type)?.isInline;

  const splitInlineIntoBlocks = (
    children: readonly Descendant[],
    baseType = 'paragraph',
    firstBlockProps: Record<string, unknown> | null = null,
    emitEmpty = false,
    preserveSpaces = false
  ): ElementNode[] => {
    if (!children.some(isBlockElem)) {
      return !children.length && !emitEmpty
        ? []
        : [
            {
              ...firstBlockProps,
              children: listMode
                ? children.length
                  ? [...children]
                  : [leaf()]
                : normalizeInlineVoidSpacers([...children]),
              type: baseType,
            },
          ];
    }
    const blocks: ElementNode[] = [];
    let run: Descendant[] = [];
    let applied = false;
    const attach = (el: ElementNode): ElementNode =>
      applied || !firstBlockProps
        ? el
        : ((applied = true), { ...el, ...firstBlockProps });
    const flush = () => {
      if (
        run.length &&
        (preserveSpaces ||
          run.some((n) => !(isTextNode(n) && /^\s+$/.test(n.text))))
      ) {
        blocks.push(
          attach({
            children: listMode ? run : normalizeInlineVoidSpacers(run),
            type: blocks.length ? 'paragraph' : baseType,
          })
        );
      }
      run = [];
    };
    for (const child of children) {
      if (isBlockElem(child)) {
        flush();
        blocks.push(attach(child));
      } else if (
        preserveSpaces ||
        !blocks.length ||
        run.length ||
        !isTextNode(child) ||
        child.text.trim()
      ) {
        run.push(child);
      }
    }
    flush();
    return blocks;
  };

  const decodeMatchedProps = (
    el: HtmlAstElement,
    includeIndent = true
  ): Record<string, unknown> => {
    const props: Record<string, unknown> = listMode
      ? listMode.extractBlockStyleProps(el, includeIndent)
      : {};
    let elemLike: HtmlElementLike | null = null;
    const css = parseCss(el.attrs.style);
    if (knownKeys.has('bookmark') && el.attrs['data-bookmark']) {
      props.bookmark = el.attrs['data-bookmark'];
    }
    if (el.tag === 'p') {
      Object.assign(
        props,
        decodeParagraphStyle(
          css,
          knownKeys,
          el.attrs['data-editor-html-paragraph-border-between'] === 'true',
          el.attrs['data-editor-html-paragraph-border-stroke']
        )
      );
    }
    if (!listMode && knownKeys.has('lineHeight')) {
      const lh = css['line-height'];
      if (lh) {
        const m = /^([+]?(?:\d*\.\d+|\d+))(?:e([+-]?\d+))?(%|em)?$/i.exec(lh);
        const v = m
          ? Number(`${m[1]}e${Number(m[2] ?? 0) - (m[3] === '%' ? 2 : 0)}`)
          : 0;
        if (Number.isFinite(v) && v > 0) props.lineHeight = v;
        else {
          pushUnsupported(
            'lineHeight',
            'style',
            `HTML line height "${lh}" is not a positive number, percent or em value; it was omitted.`,
            { tag: el.tag }
          );
        }
      }
      if (!docs) {
        for (const [k, side] of [
          ['spaceBefore', 'top'],
          ['spaceAfter', 'bottom'],
        ] as const) {
          const m = css[`margin-${side}`]?.match(/^(\d+(?:\.\d+)?)(px|pt)$/i);
          if (m) {
            props[k] = Math.min(
              1000,
              Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1)
            );
          }
        }
      }
    }
    if (!listMode && knownKeys.has('textAlign') && css['text-align']) {
      const align = css['text-align']
        .toLowerCase()
        .replace(/^-(webkit|moz)-/, '');
      if (ALIGN_VALID_RE.test(align)) props.textAlign = align;
      else if (!ALIGN_INHERIT_RE.test(align)) {
        pushUnsupported(
          'textAlign',
          'style',
          `HTML text alignment "${align}" was omitted.`,
          { tag: el.tag }
        );
      }
    }
    if (knownKeys.has('pageFlow')) {
      const keep = el.attrs['data-editor-keep-with-next'];
      if (keep === 'true' || keep === 'false') {
        props.keepWithNext = keep === 'true';
      } else if (css['break-after'] === 'avoid') props.keepWithNext = true;
    }
    if (ruleTags === null || ruleTags.has(el.tag)) {
      for (const pc of codecs.propertyList) {
        if (
          (!pc.decode && !pc.deserialize) ||
          !matchesHtmlRules(pc.match, el.tag, el.attrs)
        ) {
          continue;
        }
        try {
          if (!elemLike) elemLike = makeHtmlElementLike(el);
          const targetEl = elemLike;
          const val = pc.decode
            ? pc.decode({
                element: targetEl,
                html: source,
                pluginState: pc.pluginState,
                preserve: NOOP_PRESERVE,
                tag: el.tag,
              })
            : pc.deserialize?.(targetEl, { html: source, tag: el.tag });
          if (val === undefined) continue;
          if (
            pc.match.some((r) => r.style) &&
            el.children.some((c) => isAstEl(c) && !isInlineNode(c))
          ) {
            pushUnsupported(
              pc.propKey,
              'style',
              `Dropped unsupported ${pc.propKey} style.`,
              { tag: el.tag }
            );
          } else props[pc.propKey] = val;
        } catch {
          // ignore codec error
        }
      }
    }
    return props;
  };

  const decodeElement = (
    node: HtmlAstElement,
    codec: ResolvedHtmlElementCodec,
    claimedOut?: Set<string>
  ) => {
    const element = makeHtmlElementLike(node);
    const claimed = claimedOut ?? new Set<string>();
    const preserve = (...keys: string[]) => {
      for (const k of keys) claimed.add(k);
    };
    const decoded = codec.decode
      ? codec.decode({
          decodeInline: (child) => {
            const childNode = node.children.find(
              (n) => isAstEl(n) && n.attrs === child.attributes
            );
            return isAstEl(childNode)
              ? decodeInline(childNode.children, {})
              : [];
          },
          element,
          html: source,
          pluginState: codec.pluginState,
          preserve,
          report: (d) =>
            pushUnsupported(codec.type, d.kind, d.message, {
              action: d.action,
            }),
          tag: node.tag,
        })
      : codec.deserialize?.(element, { html: source, tag: node.tag });
    if (decoded === null) droppedElement = true;
    if (!isRecord(decoded)) return decoded === null ? null : undefined;
    if (!claimedOut) {
      for (const attribute of Object.keys(node.attrs)) {
        if (
          attribute.startsWith('data-editor-html-') &&
          !claimed.has(attribute)
        ) {
          pushUnsupported(
            codec.type,
            'attribute',
            `HTML dropped unsupported attribute "${attribute}" on "${codec.type}".`,
            { attribute, tag: node.tag }
          );
        }
      }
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
    node: HtmlAstElement,
    inherited: number,
    heading: number,
    semantic = true
  ) => {
    const res = htmlInlineMarks(
      base,
      node.tag,
      semantic ? HTML_MARK_TAG_MAP[node.tag] : undefined,
      parseCss(node.attrs.style),
      knownKeys,
      {
        ...(listMode ? { clipboard: true } : {}),
        docs,
        heading,
        inherited,
      }
    );
    if (node.tag === 'p' && knownKeys.has('paragraphShading')) {
      delete res.marks.backgroundColor;
    }
    return res;
  };

  const evalMarkCodec = (node: HtmlAstElement) => {
    const mc = codecs.markList.find(
      (m) => m.match.length && matchesHtmlRules(m.match, node.tag, node.attrs)
    );
    if (!mc || (!mc.decode && !mc.deserialize)) return null;
    try {
      const elLike = makeHtmlElementLike(node);
      const val = mc.decode
        ? mc.decode({
            element: elLike,
            html: source,
            pluginState: mc.pluginState,
            preserve: NOOP_PRESERVE,
            tag: node.tag,
          })
        : mc.deserialize?.(elLike, { html: source, tag: node.tag });
      return val !== undefined && val !== null && val !== false
        ? { key: mc.propKey, val }
        : null;
    } catch {
      return null;
    }
  };

  const decodeImageEl = (node: HtmlAstElement, allowWidthHeight: boolean) => {
    const rawSrc = node.attrs.src?.trim();
    const d = rawSrc ? decideInterchangeUrl('image', rawSrc) : null;
    if (!d?.ok) return null;
    const w = allowWidthHeight ? parsePosNum(node.attrs.width) : undefined;
    const h = allowWidthHeight ? parsePosNum(node.attrs.height) : undefined;
    return {
      ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
      children: [leaf()],
      ...(h !== undefined ? { height: h } : {}),
      type: codecs.imageType ?? 'image',
      url: d.url,
      ...(w !== undefined ? { width: w } : {}),
    };
  };

  const warnUnclaimedListAttrs = (
    node: HtmlAstElement,
    claimed?: Set<string>
  ) => {
    if (!listMode) return;
    for (const key of Object.keys(node.attrs)) {
      if (key.startsWith('data-editor-html-') && !claimed?.has(key)) {
        listMode.loss(
          'dropped',
          node.tag,
          `No HTML mapping represents attribute "${key}" on <${node.tag}>; it was omitted.`,
          key
        );
      }
    }
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Readonly<Record<string, unknown>>,
    weight = 400,
    heading = 0,
    inCodeBlock = false
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (!isAstEl(node)) {
        const text =
          listMode && !inCodeBlock && !preformatted.has(node)
            ? node.text.replace(/[ \t\r\n]+/g, ' ')
            : node.text;
        if (text) out.push({ ...marks, text });
        continue;
      }
      if (listMode && (isTodoCheckboxAst(node) || node.tag === 'iframe')) {
        continue;
      }
      const matched = matchElementCodec(node);
      if (matched && (matched.decode || matched.deserialize)) {
        const decoded = decodeElement(node, matched);
        if (decoded === null) {
          if (node.tag === 'img' && node.attrs.alt) {
            out.push({ ...marks, text: node.attrs.alt });
          }
          continue;
        }
        if (isRecord(decoded)) {
          const label =
            matched.type === 'reference'
              ? decodeInline(node.children, marks)[0]
              : undefined;
          const children = isTextNode(label)
            ? [{ ...label, text: '' }]
            : Array.isArray(decoded.children)
              ? (decoded.children as Descendant[])
              : matched.isVoid
                ? [leaf()]
                : normalizeInlineVoidSpacers(decodeInline(node.children, {}));
          out.push({
            ...decoded,
            children: nonEmpty(children),
            type: nonEmptyStr(decoded.type) ?? matched.type,
          });
          continue;
        }
      }
      if (node.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      if (node.tag === 'code' && inCodeBlock) {
        out.push(...decodeInline(node.children, marks, weight, heading, true));
        continue;
      }
      if (node.tag === 'img') {
        const img =
          listMode && codecs.imageType ? decodeImageEl(node, true) : null;
        if (img) out.push(img);
        else if (!decodeImageEl(node, false) && node.attrs.alt) {
          out.push({ ...marks, text: node.attrs.alt });
        }
        continue;
      }
      const mc = evalMarkCodec(node);
      const { computed, marks: styledMarks } = inlineStyle(
        marks,
        node,
        weight,
        heading,
        mc === null
      );
      if (mc) styledMarks[mc.key] = mc.val;
      else if (node.tag === 'a') {
        const href = node.attrs.href ? sanitizeUrl(node.attrs.href) : null;
        const inner = decodeInline(
          node.children,
          listMode ? marks : styledMarks,
          computed,
          heading,
          inCodeBlock
        );
        if (href) {
          const target =
            node.attrs.target &&
            (!listMode || SAFE_LINK_TARGETS.has(node.attrs.target))
              ? node.attrs.target
              : undefined;
          out.push({
            children: nonEmpty(inner),
            ...(target ? { target } : {}),
            type: 'link',
            url: href,
          });
        } else out.push(...inner);
        continue;
      }
      out.push(
        ...decodeInline(
          node.children,
          styledMarks,
          computed,
          heading,
          inCodeBlock
        )
      );
    }
    return listMode ? mergeTextLeaves(out) : out;
  };

  const decodeListContainer = (
    listEl: HtmlAstElement,
    depth: number,
    hostBase?: {
      extra?: Record<string, unknown>;
      inCodeBlock?: boolean;
      type: string;
    },
    inheritedListId?: string
  ): ElementNode[] => {
    if (!listMode) return [];
    const out: ElementNode[] = [];
    const fallbackId = inheritedListId ?? listMode.nextListId();
    let liIndex = 0;
    const listChildren: readonly HtmlAstNode[] = listEl.children.some(
      (c) => isAstEl(c) && (c.tag === 'li' || c.tag === 'ol' || c.tag === 'ul')
    )
      ? listEl.children
      : [{ ...listEl, tag: 'li' }];
    for (const child of listChildren) {
      if (!isAstEl(child)) continue;
      if (child.tag === 'ul' || child.tag === 'ol') {
        out.push(
          ...decodeListContainer(child, depth + 1, hostBase, fallbackId)
        );
        continue;
      }
      if (child.tag !== 'li') continue;
      listMode.stripLiCheckbox(listEl.tag, child);
      const listProps =
        listMode.extractListAttrs(child, {
          depth,
          fallbackId,
          isFirst: liIndex === 0,
          listEl,
        }) ?? {};
      liIndex += 1;
      const liStyleProps = listMode.extractBlockStyleProps(child, false);
      const liIndent =
        typeof listProps.indent === 'number' && listProps.indent > 0
          ? listProps.indent
          : depth;
      const nestedListId =
        typeof listProps.listId === 'string' && listProps.listId
          ? listProps.listId
          : fallbackId;
      const nestedOf = (ul: HtmlAstElement) =>
        decodeListContainer(ul, liIndent + 1, undefined, nestedListId);
      if (hostBase) {
        const inlineNodes = child.children.filter(
          (ch) => !(isAstEl(ch) && (ch.tag === 'ul' || ch.tag === 'ol'))
        );
        const children = decodeInline(
          inlineNodes,
          {},
          400,
          Number(hostBase.extra?.level) || 0,
          hostBase.inCodeBlock === true
        );
        out.push({
          ...hostBase.extra,
          ...liStyleProps,
          ...listProps,
          children: nonEmpty(children),
          type: hostBase.type,
        });
        for (const ch of child.children) {
          if (isAstEl(ch) && (ch.tag === 'ul' || ch.tag === 'ol')) {
            out.push(...nestedOf(ch));
          }
        }
        continue;
      }
      const hasBlockChildren = child.children.some(
        (ch) =>
          isAstEl(ch) &&
          ch.tag !== 'ul' &&
          ch.tag !== 'ol' &&
          (!isInlineNode(ch) || hasBlockDescendant(ch))
      );
      const entries: Array<
        | { block: ElementNode; kind: 'direct' }
        | { blocks: readonly ElementNode[]; kind: 'nested' }
      > = [];
      let inlineRun: HtmlAstNode[] = [];
      const flushLi = () => {
        if (!inlineRun.length) return;
        for (
          let last = inlineRun.at(-1);
          last && isWsAst(last) && !preformatted.has(last);
          last = inlineRun.at(-1)
        ) {
          inlineRun.pop();
        }
        if (inlineRun.length) {
          const first = inlineRun[0];
          if (first.kind === 'text' && !preformatted.has(first)) {
            first.text = first.text.trimStart();
          }
          for (const block of splitInlineIntoBlocks(
            decodeInline(inlineRun, {}),
            'paragraph'
          )) {
            entries.push({ block, kind: 'direct' });
          }
        }
        inlineRun = [];
      };
      for (const ch of child.children) {
        if (isAstEl(ch) && (ch.tag === 'ul' || ch.tag === 'ol')) {
          flushLi();
          entries.push({ blocks: nestedOf(ch), kind: 'nested' });
        } else if (
          isAstEl(ch) &&
          ch.tag === 'br' &&
          ch.attrs.class === 'Apple-interchange-newline'
        ) {
          continue;
        } else if (
          !inlineRun.length &&
          hasBlockChildren &&
          isAstEl(ch) &&
          ch.tag === 'br'
        ) {
          flushLi();
          entries.push({
            block: { children: [leaf()], type: 'paragraph' },
            kind: 'direct',
          });
        } else if (
          isAstEl(ch) &&
          (!isInlineNode(ch) || hasBlockDescendant(ch))
        ) {
          flushLi();
          const wrapped = findSingleListWrapper(ch.children);
          if (
            wrapped &&
            !knownKeys.has(ch.tag) &&
            !['blockquote', 'p', 'pre'].includes(ch.tag)
          ) {
            entries.push({ blocks: nestedOf(wrapped), kind: 'nested' });
            continue;
          }
          const mc = evalMarkCodec(ch);
          for (const d of decodeBlocks([ch])) {
            if (!isElementNode(d)) continue;
            const block = codecs.elementByType.get(d.type)?.isInline
              ? { children: [leaf(), d, leaf()], type: 'paragraph' }
              : d;
            entries.push({
              block: mc ? withMarks(block, { [mc.key]: mc.val }) : block,
              kind: 'direct',
            });
          }
        } else inlineRun.push(ch);
      }
      flushLi();
      let emittedFirst = false;
      if (!entries.some((e) => e.kind === 'direct')) {
        out.push({
          ...liStyleProps,
          ...listProps,
          children: [leaf()],
          type: 'paragraph',
        });
        emittedFirst = true;
      }
      const liMarks = child.attrs.style
        ? inlineStyle({}, child, 400, 0, false).marks
        : {};
      for (const entry of entries) {
        if (entry.kind === 'nested') {
          out.push(...entry.blocks);
          continue;
        }
        let block = withMarks(entry.block, liMarks);
        if (!emittedFirst) {
          emittedFirst = true;
          if (!listMode.listTargets.has(block.type)) {
            if (
              block.type === 'heading' &&
              listMode.listTargets.has('paragraph')
            ) {
              listMode.loss(
                'replaced',
                `h${num(block.level, 1)}`,
                'The list cannot hold a heading. Its text was preserved in a paragraph.'
              );
              block = { children: block.children, type: 'paragraph' };
            } else {
              if (block.type !== 'details' || listEl.attrs.class !== 'toggle') {
                listMode.loss(
                  'unwrapped',
                  'li',
                  `The list cannot hold "${block.type}". Its content was unwrapped.`
                );
              }
              out.push(block);
              continue;
            }
          }
          const props = { ...listProps };
          if (!listMode.continuationTargets.has(block.type)) {
            delete props.indent;
          }
          out.push({ ...liStyleProps, ...block, ...props });
        } else if (!listMode.continuationTargets.has(block.type)) {
          for (const key of Object.keys(liStyleProps)) {
            listMode.loss(
              'dropped',
              'li',
              `Omitted "${key}" on "${block.type}".`,
              key
            );
          }
          out.push(block);
        } else if (!Number.isSafeInteger(liIndent + 1)) {
          listMode.loss(
            'dropped',
            'li',
            'List continuation indent exceeds the supported range.',
            'indent'
          );
          out.push(block);
        } else {
          out.push({
            ...liStyleProps,
            ...block,
            indent: Math.max(liIndent + 1, num(block.indent)),
          });
        }
      }
    }
    return out;
  };

  const decodeBlocks = (
    nodes: readonly HtmlAstNode[],
    listDepth = 1,
    parentListId?: string,
    inheritedMarks: Readonly<Record<string, unknown>> = {},
    inheritedWeight = 400
  ): Descendant[] => {
    const out: Descendant[] = [];
    let pending: HtmlAstNode[] = [];
    const flushInline = () => {
      if (!pending.length) return;
      if (
        listMode
          ? !pending.every(isWsOnlyAst)
          : pending.some((n) => isAstEl(n) || n.text.trim())
      ) {
        const decoded = decodeInline(pending, inheritedMarks, inheritedWeight);
        const inlineChildren = listMode
          ? decoded
          : normalizeInlineVoidSpacers(decoded);
        if (
          inlineChildren.length &&
          (listMode ||
            inlineChildren.some((c) => isElementNode(c) || c.text.length > 0))
        ) {
          out.push({ children: inlineChildren, type: 'paragraph' });
        }
      }
      pending = [];
    };

    for (const node of nodes) {
      if (!isAstEl(node)) {
        if (listMode || node.text.trim() || pending.length) pending.push(node);
        continue;
      }
      const { tag } = node;
      if (
        docs &&
        tag === 'b' &&
        node.attrs.id?.startsWith('docs-internal-guid')
      ) {
        flushInline();
        out.push(...decodeBlocks(node.children));
        continue;
      }
      const matched = matchElementCodec(node);
      if (matched?.isInline && (!listMode || !hasBlockDescendant(node))) {
        pending.push(node);
        continue;
      }
      if (listMode && (tag === 'colgroup' || tag === 'col')) {
        flushInline();
        continue;
      }
      const blockListProps =
        listMode && tag !== 'ul' && tag !== 'ol' && tag !== 'li'
          ? listMode.extractListAttrs(node)
          : null;
      if (matched && (matched.decode || matched.deserialize)) {
        flushInline();
        const extraProps = decodeMatchedProps(node);
        const claimed =
          listMode && matched.createsElement ? new Set<string>() : undefined;
        const decoded = decodeElement(node, matched, claimed);
        if (decoded === null) continue;
        if (isRecord(decoded)) {
          if (matched.createsElement) {
            if (claimed && extraProps.indent) {
              claimed.add('data-editor-html-indent');
            }
            const blocks = decodeBlocks(node.children);
            if (!listMode && !blocks.length) {
              blocks.push({ children: [leaf()], type: 'paragraph' });
            }
            const first = blocks[0];
            const useFirst =
              !Array.isArray(decoded.children) &&
              isElementNode(first) &&
              first.type === 'paragraph' &&
              (!listMode ||
                !Object.keys(decoded).some((k) => Object.hasOwn(first, k)));
            if (listMode) {
              out.push({
                ...(useFirst ? first : {}),
                ...extraProps,
                ...decoded,
                children: Array.isArray(decoded.children)
                  ? (decoded.children as Descendant[])
                  : useFirst
                    ? first.children
                    : [leaf()],
                type: 'paragraph',
              });
              for (const block of blocks.slice(useFirst ? 1 : 0)) {
                if (!isElementNode(block)) {
                  out.push(block);
                  continue;
                }
                const contClaims = new Set<string>();
                const extra = matched.continuation?.({
                  block,
                  preserve: (...keys) => {
                    for (const k of keys) contClaims.add(k);
                  },
                });
                if (extra && listMode.continuationTargets.has(block.type)) {
                  for (const k of contClaims) claimed?.add(k);
                  out.push({ ...extra, ...block });
                } else out.push(block);
              }
              warnUnclaimedListAttrs(node, claimed);
            } else {
              for (const [i, block] of blocks.entries()) {
                out.push(
                  i === 0 && isElementNode(block) && block.type === 'paragraph'
                    ? { ...extraProps, ...decoded, ...block }
                    : block
                );
              }
            }
            continue;
          }
          const imgEl =
            listMode &&
            tag === 'figure' &&
            node.attrs.class?.split(/\s+/).includes('editor-image')
              ? findFirstTag(node.children, 'img')
              : null;
          const nw = imgEl ? parsePosNum(imgEl.attrs.width) : undefined;
          const nh = imgEl ? parsePosNum(imgEl.attrs.height) : undefined;
          const children = Array.isArray(decoded.children)
            ? (decoded.children as Descendant[])
            : matched.isVoid
              ? [leaf()]
              : listMode && !hasBlockDescendant(node)
                ? decodeInline(node.children, {})
                : decodeBlocks(node.children);
          const type = nonEmptyStr(decoded.type) ?? matched.type;
          out.push({
            ...extraProps,
            ...decoded,
            ...blockListProps,
            ...(type === 'image' || type === 'img'
              ? {
                  ...(nh !== undefined && decoded.naturalHeight === undefined
                    ? { naturalHeight: nh }
                    : {}),
                  ...(nw !== undefined && decoded.naturalWidth === undefined
                    ? { naturalWidth: nw }
                    : {}),
                }
              : {}),
            children: nonEmpty(children),
            type,
          });
          continue;
        }
      }
      if (
        isInlineNode(node) &&
        (!listMode || (tag !== 'img' && !hasBlockDescendant(node)))
      ) {
        pending.push(node);
        continue;
      }
      flushInline();
      const extraProps = decodeMatchedProps(
        node,
        tag !== 'table' && (!listMode || blockListProps?.indent === undefined)
      );
      const pushBlock = (
        type: string,
        children: Descendant[],
        more?: Record<string, unknown>
      ) => {
        out.push({ ...extraProps, ...blockListProps, ...more, children, type });
      };

      if (tag === 'details' && knownKeys.has('details')) {
        const title = node.children.find(
          (c) => isAstEl(c) && c.tag === 'summary'
        );
        const parts = isAstEl(title)
          ? title.children.filter((c) => isAstEl(c) || c.text.trim())
          : [];
        const heading =
          !listMode &&
          parts.length === 1 &&
          isAstEl(parts[0]) &&
          /^h[1-6]$/.test(parts[0].tag) &&
          knownKeys.has('heading')
            ? parts[0]
            : null;
        out.push({
          children: [
            {
              ...(heading ? { level: Number(heading.tag[1]) } : {}),
              children: nonEmpty(
                decodeInline(
                  heading?.children ??
                    (listMode && isAstEl(title) ? title.children : parts),
                  {}
                )
              ),
              type: 'summary',
            },
            ...decodeBlocks(node.children.filter((c) => c !== title)),
          ],
          type: 'details',
        });
      } else if (tag === 'summary' && knownKeys.has('details')) {
        if (node.children.some((c) => !isInlineNode(c))) {
          out.push(...decodeBlocks(node.children));
        } else {
          out.push({
            children: decodeInline(
              node.children,
              knownKeys.has('code') &&
                /consolas|monospace/i.test(node.attrs.style ?? '')
                ? { code: true }
                : {}
            ),
            type: 'paragraph',
          });
        }
      } else if (
        tag === 'div' &&
        knownKeys.has('columnGroup') &&
        (Object.hasOwn(node.attrs, 'data-editor-html-column-group') ||
          Object.hasOwn(node.attrs, 'data-editor-html-column'))
      ) {
        if (Object.hasOwn(node.attrs, 'data-editor-html-column-group')) {
          pushBlock('columnGroup', decodeBlocks(node.children));
        } else {
          const raw = node.attrs['data-editor-html-column-width'];
          const width = Number(raw);
          const valid = Number.isFinite(width) && width > 0;
          if (raw !== undefined && !valid) {
            pushUnsupported(
              'column',
              'attribute',
              'Column width is not a positive finite number.'
            );
          }
          pushBlock(
            'column',
            flattenNestedGroups(
              decodeBlocks(node.children),
              'columnGroup',
              'column',
              true
            ),
            valid && width !== 1 ? { width } : undefined
          );
        }
      } else if (
        tag === 'img' &&
        (knownKeys.has('image') || codecs.imageType)
      ) {
        const img = decodeImageEl(node, Boolean(listMode));
        if (img) pushBlock(img.type, img.children, img);
        else if (node.attrs.alt) {
          pending.push({ kind: 'text', text: node.attrs.alt });
        }
      } else if (listMode && tag === 'li') {
        const style = parseCss(node.attrs.style)['list-style-type'];
        out.push(
          ...decodeListContainer(
            {
              attrs: {},
              children: [node],
              kind: 'element',
              tag: listMode.numberedOnlyStyles.has(style) ? 'ol' : 'ul',
            },
            1
          )
        );
      } else if (listMode && (tag === 'ul' || tag === 'ol')) {
        const items = decodeListContainer(node, 1);
        const first = items[0];
        if (
          first?.listType === 'numbered' &&
          first.listStart &&
          node.attrs.start &&
          !node.attrs['data-editor-html-list-id']
        ) {
          const prev = out.findLast(
            (n): n is ElementNode =>
              isElementNode(n) &&
              n.listType === 'numbered' &&
              n.indent === first.indent
          );
          if (
            prev &&
            listMode.resolveMarker?.(out, prev)?.ordinal ===
              num(first.listStart) - 1
          ) {
            const id = first.listId;
            for (const [i, item] of items.entries()) {
              if (item.listId !== id) continue;
              const props: Record<string, unknown> = {
                ...item,
                listId: prev.listId,
              };
              if (i === 0) delete props.listStart;
              items[i] = { ...props, children: item.children, type: item.type };
            }
          }
        }
        out.push(...items);
      } else if ((tag === 'ul' || tag === 'ol') && knownKeys.has('list')) {
        const listId = parentListId ?? crypto.randomUUID();
        for (const child of node.children) {
          if (!isAstEl(child) || child.tag !== 'li') continue;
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
              ...(task ? { checked: task[1] !== ' ' } : {}),
              children,
              indent: depth,
              listId,
              listType: task ? 'task' : tag === 'ol' ? 'numbered' : 'bulleted',
            },
            ...rest
          );
        }
      } else if (tag === 'table' && (codecs.useTableSchema || listMode)) {
        const decodedTable = decodeHtmlTable(node, (cellChildren, cell) => {
          if (!cell) {
            return decodeBlocks(
              cellChildren,
              listDepth,
              parentListId,
              inheritedMarks,
              inheritedWeight
            );
          }
          const styled = inlineStyle(
            inheritedMarks,
            cell,
            inheritedWeight,
            0,
            false
          );
          const blocks = decodeBlocks(
            cellChildren,
            listDepth,
            parentListId,
            listMode ? {} : styled.marks,
            styled.computed
          );
          return listMode && Object.keys(styled.marks).length
            ? blocks.map((b) =>
                isElementNode(b) && b.type === 'paragraph'
                  ? withMarks(b, styled.marks)
                  : b
              )
            : blocks;
        });
        out.push({
          ...extraProps,
          ...(listMode && blockListProps && listMode.listTargets.has('table')
            ? blockListProps
            : {}),
          ...decodedTable,
          ...(listMode && !codecs.useTableRow
            ? {
                children: decodedTable.children.map((row) =>
                  isElementNode(row)
                    ? {
                        ...row,
                        children: codecs.useTableSchema
                          ? row.children
                          : row.children.map((cell) =>
                              isElementNode(cell)
                                ? { ...cell, type: cell.header ? 'th' : 'td' }
                                : cell
                            ),
                        type: 'tr',
                      }
                    : row
                ),
              }
            : {}),
        });
      } else if (
        tag === 'table' ||
        tag === 'tr' ||
        tag === 'ul' ||
        tag === 'ol'
      ) {
        pushBlock(
          tag === 'ul'
            ? 'bulleted-list'
            : tag === 'ol'
              ? 'numbered-list'
              : tag === 'tr' && codecs.useTableSchema
                ? 'tableRow'
                : tag,
          nonEmpty(decodeBlocks(node.children))
        );
      } else if (tag === 'pre' && (knownKeys.has('codeBlock') || listMode)) {
        const code = node.children.find(
          (c): c is HtmlAstElement => isAstEl(c) && c.tag === 'code'
        );
        const langOf = (a: Readonly<Record<string, string>>) =>
          a['data-editor-html-language'] ||
          a['data-lang'] ||
          a.class?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
        const language =
          langOf(node.attrs) || (code ? langOf(code.attrs) : undefined);
        const meta = node.attrs['data-editor-html-code-meta'];
        const wrappedList = listMode
          ? findSingleListWrapper(node.children)
          : null;
        if (wrappedList) {
          out.push(
            ...decodeListContainer(wrappedList, 1, {
              ...(language ? { extra: { language } } : {}),
              inCodeBlock: true,
              type: 'codeBlock',
            })
          );
        } else {
          const preListProps =
            blockListProps ??
            (listMode && code ? listMode.extractListAttrs(code) : null);
          let text = collectCodeBlockText(node.children);
          const trailing = Number(
            node.attrs['data-editor-html-code-trailing-newlines']
          );
          if (Number.isSafeInteger(trailing) && trailing > 0) {
            const cur = text.match(/\n+$/)?.[0].length ?? 0;
            if (cur < trailing) text += '\n'.repeat(trailing - cur);
          }
          out.push({
            ...preListProps,
            ...(language ? { language } : {}),
            ...(meta ? { meta } : {}),
            children: [leaf(text)],
            type: 'codeBlock',
          });
        }
      } else if (
        tag === 'li' ||
        tag === 'th' ||
        tag === 'td' ||
        tag === 'pre'
      ) {
        const isCell = tag === 'th' || tag === 'td';
        const useCell = isCell && codecs.useTableSchema;
        const children =
          !useCell && node.children.every(isInlineNode)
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
        pushBlock(
          useCell ? 'tableCell' : tag,
          nonEmpty(children),
          useCell && tag === 'th' ? { header: true } : undefined
        );
      } else if (tag === 'hr') {
        pushBlock(
          knownKeys.has('horizontalRule') && !knownKeys.has('hr')
            ? 'horizontalRule'
            : 'hr',
          [leaf()]
        );
      } else if (tag === 'video' || tag === 'audio') {
        const rawSrc =
          node.attrs.src ??
          node.children.find(
            (c): c is HtmlAstElement =>
              isAstEl(c) &&
              c.tag === 'source' &&
              typeof c.attrs.src === 'string'
          )?.attrs.src;
        const url = rawSrc ? sanitizeUrl(rawSrc) : null;
        if (url) pushBlock(tag, [leaf()], { url });
      } else if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const hostBase = codecs.useHeadingLevel
          ? { extra: { ...extraProps, level }, type: 'heading' }
          : { extra: extraProps, type: tag };
        const wrappedList = listMode
          ? findSingleListWrapper(node.children)
          : null;
        if (wrappedList) {
          out.push(...decodeListContainer(wrappedList, 1, hostBase));
        } else if (listMode) {
          out.push(
            ...splitInlineIntoBlocks(
              decodeInline(
                node.children,
                {},
                700,
                codecs.useHeadingLevel ? level : -1
              ),
              hostBase.type,
              { ...hostBase.extra, ...blockListProps },
              true
            )
          );
        } else {
          pushBlock(
            hostBase.type,
            normalizeInlineVoidSpacers(
              decodeInline(node.children, {}, 700, level)
            ),
            codecs.useHeadingLevel ? { level } : undefined
          );
        }
      } else if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        pushBlock(
          'blockquote',
          inner.length ? inner : [{ children: [leaf()], type: 'paragraph' }]
        );
      } else if (tag === 'p') {
        if (listMode) {
          const wrappedList = findSingleListWrapper(node.children);
          if (wrappedList) {
            out.push(
              ...decodeListContainer(wrappedList, 1, { type: 'paragraph' })
            );
            continue;
          }
          if (
            knownKeys.has('codeBlock') &&
            (/(?:^|\s)SourceCode(?:\s|$)/i.test(node.attrs.class ?? '') ||
              /consolas/i.test(parseCss(node.attrs.style)['font-family'] ?? ''))
          ) {
            out.push({
              ...(blockListProps && listMode.listTargets.has('codeBlock')
                ? blockListProps
                : {}),
              children: [leaf(collectCodeBlockText(node.children))],
              type: 'codeBlock',
            });
            continue;
          }
        } else {
          for (const attribute of Object.keys(node.attrs)) {
            if (
              !attribute.startsWith('data-editor-html-') ||
              (knownKeys.has('indent') &&
                attribute === 'data-editor-html-indent') ||
              (knownKeys.has('paragraphBorder') &&
                /^data-editor-html-paragraph-border-(between|stroke)$/.test(
                  attribute
                )) ||
              (knownKeys.has('lineHeight') &&
                /^data-editor-html-space-(before|after)$/.test(attribute))
            ) {
              continue;
            }
            pushUnsupported(
              'core:html',
              'attribute',
              `Dropped unsupported HTML attribute "${attribute}".`,
              { attribute, tag }
            );
          }
        }
        if (
          listMode &&
          node.children.some(
            (c) => isAstEl(c) && (!isInlineNode(c) || hasBlockDescendant(c))
          )
        ) {
          if (!blockListProps) warnUnclaimedListAttrs(node);
          out.push(...decodeBlocks(node.children));
          continue;
        }
        const indentAttr =
          !listMode && knownKeys.has('indent')
            ? Number(node.attrs['data-editor-html-indent'])
            : Number.NaN;
        const indentProps =
          Number.isSafeInteger(indentAttr) &&
          indentAttr > 0 &&
          extraProps.indent === undefined
            ? { indent: indentAttr }
            : undefined;
        const stripMonoCode =
          !listMode && /consolas|monospace/i.test(node.attrs.style ?? '');
        const pStyle = inlineStyle(inheritedMarks, node, inheritedWeight, 0);
        const decodedChildren = decodeInline(
          node.children,
          pStyle.marks,
          pStyle.computed
        ).map((n) => {
          if (!isElementNode(n) && n.code && stripMonoCode) {
            const { code: _code, ...rest } = n;
            return rest;
          }
          return n;
        });
        out.push(
          ...splitInlineIntoBlocks(
            decodedChildren,
            'paragraph',
            { ...extraProps, ...blockListProps, ...indentProps },
            true,
            listMode ? node.children.some((n) => preformatted.has(n)) : false
          )
        );
      } else if ((listMode ? LIST_CONTAINER_TAGS : CONTAINER_TAGS).has(tag)) {
        const containerStyle = inlineStyle(
          inheritedMarks,
          node,
          inheritedWeight,
          0,
          false
        );
        const hasBlockChild =
          node.attrs['data-editor'] === 'true' ||
          node.attrs['data-editor-node'] === 'value' ||
          node.children.some(
            (c) =>
              isAstEl(c) &&
              (!isInlineNode(c) || (listMode && hasBlockDescendant(c)))
          );
        if (hasBlockChild) {
          if (!blockListProps) warnUnclaimedListAttrs(node);
          const inner = decodeBlocks(
            node.children,
            listDepth,
            parentListId,
            containerStyle.marks,
            containerStyle.computed
          );
          if (
            !listMode &&
            Object.keys(extraProps).length &&
            inner.length === 1 &&
            isElementNode(inner[0])
          ) {
            out.push({ ...extraProps, ...inner[0] });
          } else out.push(...inner);
        } else {
          out.push(
            ...splitInlineIntoBlocks(
              decodeInline(
                node.children,
                containerStyle.marks,
                containerStyle.computed
              ),
              'paragraph',
              { ...extraProps, ...blockListProps },
              !listMode || blockListProps !== null,
              listMode ? node.children.some((n) => preformatted.has(n)) : false
            )
          );
        }
      } else {
        out.push(...decodeBlocks(node.children));
      }
    }
    flushInline();
    return out;
  };

  const decoded = decodeBlocks(ast);
  return decoded.length || droppedElement
    ? decoded
    : [{ children: [leaf()], type: 'paragraph' }];
}

export function decodeListAwareHtmlViaCompiler(
  source: string,
  editor: Editor,
  listMode: ListHtmlMode,
  _diagnostics: ListHtmlDiagnostic[]
): Descendant[] {
  const codecs = resolvePluginHtmlCodecs({
    compiledPlugins: editor.state.plugins,
    editor,
    schema: editor.state.schema,
  });
  return codecs
    ? decodeHtmlWithCodecs(source, codecs, {}, [], listMode)
    : compileHtmlToNodes(source);
}

const failLimit = (
  limit: keyof HtmlParseLimits,
  actual: number,
  maximum: number,
  warnings: readonly HtmlWarningDiagnostic[] = [],
  message = `HTML ${limit} (${actual}) exceeds ${maximum}.`
) => ({
  diagnostics: [
    {
      actual,
      code: 'html-limit-exceeded',
      limit,
      maximum,
      message,
      severity: 'error',
    } as const,
    ...warnings,
  ] as const,
  ok: false as const,
});

const hasLoneSurrogate = (v: string): boolean => {
  for (let i = 0; i < v.length; i += 1) {
    const c = v.charCodeAt(i);
    if (c >= 0xd8_00 && c <= 0xdb_ff) {
      const n = i + 1 < v.length ? v.charCodeAt(i + 1) : 0;
      if (n < 0xdc_00 || n > 0xdf_ff) return true;
      i += 1;
    } else if (c >= 0xdc_00 && c <= 0xdf_ff) return true;
  }
  return false;
};

function unwrapInvalidLinks(nodes: readonly Descendant[]): Descendant[] {
  let changed = false;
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
        changed = true;
        out.push(...nextChildren);
        continue;
      }
      if (safe !== node.url || nextChildren !== node.children) {
        changed = true;
        out.push({ ...node, children: nextChildren, url: safe });
        continue;
      }
    }
    if (nextChildren !== node.children) {
      changed = true;
      out.push({ ...node, children: nextChildren });
    } else out.push(node);
  }
  return changed ? out : (nodes as Descendant[]);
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
    if (isElementNode(node) && node.children.length) {
      const { maxDepth: childDepth, nodeCount: childCount } =
        measureHtmlTreeStats(node.children, depth + 1);
      nodeCount += childCount;
      if (childDepth > maxDepth) maxDepth = childDepth;
    }
  }
  return { maxDepth, nodeCount };
}

function parseHtmlNodesBounded(
  source: string,
  options?: HtmlParseOptions
):
  | {
      readonly diagnostics: readonly HtmlWarningDiagnostic[];
      readonly inlineOnly: boolean;
      readonly nodes: Descendant[];
      readonly ok: true;
      readonly roots?: DocumentValue['roots'];
    }
  | {
      readonly diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      readonly ok: false;
    } {
  assertOptionsObject('HTML parse', options, true);
  const lossPolicy = resolveLossPolicy(options?.lossPolicy);
  const { maxBytes, maxDepth, maxNodes } = resolveTextParseLimits(
    'HTML',
    options?.limits
  );
  const actualBytes = getHtmlByteLength(source);
  if (actualBytes > maxBytes) {
    return failLimit('maxBytes', actualBytes, maxBytes);
  }

  const warnings: HtmlWarningDiagnostic[] = [];
  const errors: HtmlErrorDiagnostic[] = [];
  const codecs = resolvePluginHtmlCodecs(options);
  const scan = inspectHtmlSecurityAndDepth(source, codecs);

  for (const { action, impact, kind, message, tag } of scan.issues.values()) {
    if (kind === 'unsupported') {
      warnings.push({
        action: 'unwrapped',
        code: 'html-unsupported-content',
        impact: 'lossy',
        kind: 'element',
        message: `Unwrapped unsupported HTML element <${tag}>.`,
        owner: 'core:html',
        phase: 'parse',
        severity: 'warning',
        source: { kind: 'tree', path: [], tag },
      });
      continue;
    }
    const base = {
      action,
      code: 'html-unsafe-content' as const,
      impact,
      kind,
      message: message ?? `Removed unsafe HTML ${kind} on <${tag}>.`,
      source: { kind: 'tree' as const, path: [] as readonly number[], tag },
    };
    if (isRejectedRemoval({ action, impact }, lossPolicy)) {
      errors.push({ ...base, severity: 'error' });
    } else warnings.push({ ...base, severity: 'warning' });
  }
  if (errors.length) {
    return {
      diagnostics: [errors[0], ...errors.slice(1), ...warnings] as const,
      ok: false,
    };
  }
  if (scan.maxTagDepth > maxDepth) {
    return failLimit('maxDepth', scan.maxTagDepth, maxDepth, warnings);
  }

  const roots: Record<string, readonly Descendant[]> = {};
  const rawNodes =
    codecs && !scan.useBuiltinStructure
      ? decodeHtmlWithCodecs(source, codecs, roots, warnings)
      : compileHtmlToNodes(source);
  if (lossPolicy === 'reject') {
    const promoted: HtmlDiagnostic[] = warnings.map((w) =>
      w.code === 'html-unsupported-content' && w.kind === 'element'
        ? { ...w, severity: 'error' as const }
        : w
    );
    const partitioned = partitionErrorFirstDiagnostics(promoted);
    if (partitioned) return { diagnostics: partitioned, ok: false };
  }
  const nodes = /<a[\s>/]/i.test(source)
    ? unwrapInvalidLinks(rawNodes)
    : rawNodes;
  const stats = measureHtmlTreeStats(nodes);
  for (const children of Object.values(roots)) {
    const r = measureHtmlTreeStats(children);
    stats.nodeCount += r.nodeCount;
    stats.maxDepth = Math.max(r.maxDepth, stats.maxDepth);
  }
  if (stats.maxDepth > maxDepth) {
    return failLimit('maxDepth', stats.maxDepth, maxDepth, warnings);
  }
  if (stats.nodeCount > maxNodes) {
    return failLimit('maxNodes', stats.nodeCount, maxNodes, warnings);
  }
  return {
    diagnostics: warnings,
    inlineOnly: scan.inlineOnly,
    nodes,
    ok: true,
    ...(Object.keys(roots).length ? { roots } : {}),
  };
}

/** Parse semantic HTML into a Plate document result. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  const parsed = parseHtmlNodesBounded(source, options);
  return parsed.ok
    ? {
        diagnostics: parsed.diagnostics,
        document: {
          children: parsed.nodes,
          ...(parsed.roots ? { roots: parsed.roots } : {}),
        },
        ok: true as const,
      }
    : { diagnostics: parsed.diagnostics, ok: false as const };
}

/** Serialize a Plate document or node list into semantic HTML. */
export function serializeHtml(
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): HtmlSerializeResult {
  assertOptionsObject('HTML serialize', options, true);
  resolveLossPolicy(options?.lossPolicy);
  const projection = resolveFormatProjection(options?.projection);
  const doc: DocumentValue = Array.isArray(source)
    ? { children: source as readonly Descendant[] }
    : (source as DocumentValue);
  if (!projection && hasPendingAuthoredDocument(doc)) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const warnings: HtmlWarningDiagnostic[] = [];
  const data = serializeHtmlContent(source, options, warnings);
  if (options?.lossPolicy === 'reject') {
    const promoted: HtmlDiagnostic[] = warnings.map((w) =>
      w.code === 'html-unsupported-content' && w.kind === 'element'
        ? { ...w, severity: 'error' as const }
        : w
    );
    const partitioned = partitionErrorFirstDiagnostics(promoted);
    if (partitioned) return { diagnostics: partitioned, ok: false };
  }
  return { data, diagnostics: warnings, ok: true };
}

function createEditorHtmlApi(editor: Editor): HtmlApi {
  const getEditorFormats = () => ({
    compiledPlugins: editor.state.plugins,
    editor,
    schema: editor.state.schema,
  });
  const rawParseSlice = (
    source: string,
    kind: 'document' | 'slice',
    options?: HtmlEditorParseOptions
  ) => {
    assertOptionsObject('HTML parse', options, true);
    resolveLossPolicy(options?.lossPolicy);
    return canMap(editor, source)
      ? parseMapped(editor, source, kind, options)
      : null;
  };
  const parse = (
    source: string,
    options?: HtmlEditorParseOptions
  ): HtmlDocumentParseResult => {
    const mapped = rawParseSlice(source, 'document', options);
    if (mapped) {
      return mapped.ok
        ? {
            diagnostics: mapped.diagnostics,
            document: {
              children: mapped.slice.content,
              ...(mapped.slice.roots ? { roots: mapped.slice.roots } : {}),
            },
            ok: true,
          }
        : mapped;
    }
    const parsed = parseHtml(source, { ...options, ...getEditorFormats() });
    return parsed.ok ? withParsedIds(editor, parsed) : parsed;
  };
  return {
    deserialize: (html) => {
      const parsed = parseHtml(html, {
        ...getEditorFormats(),
        lossPolicy: 'allow',
      });
      return parsed.ok
        ? [...parsed.document.children]
        : compileHtmlToNodes(html);
    },
    parse,
    parseDocument: parse,
    parseSlice: (source, options): HtmlSliceParseResult => {
      const mapped = rawParseSlice(source, 'slice', options);
      if (mapped) return mapped;
      const parsed = parseHtmlNodesBounded(source, {
        ...options,
        ...getEditorFormats(),
      });
      if (!parsed.ok) return { diagnostics: parsed.diagnostics, ok: false };
      return {
        diagnostics: parsed.diagnostics,
        ok: true,
        slice: {
          content:
            parsed.inlineOnly &&
            parsed.nodes.length === 1 &&
            isElementNode(parsed.nodes[0]) &&
            parsed.nodes[0].type === 'paragraph'
              ? parsed.nodes[0].children
              : parsed.nodes,
          openEnd: 0,
          openStart: 0,
          ...(parsed.roots ? { roots: parsed.roots } : {}),
        },
      };
    },
    serialize: (sourceOrOptions): HtmlSerializeResult => {
      const isDirect =
        sourceOrOptions !== undefined &&
        sourceOrOptions !== null &&
        (Array.isArray(sourceOrOptions) ||
          (typeof sourceOrOptions === 'object' &&
            'children' in sourceOrOptions));
      const opts = isDirect
        ? undefined
        : (sourceOrOptions as
            | (HtmlEditorSerializeOptions & {
                readonly includeEditorAttrs?: boolean;
              })
            | undefined);
      if (!isDirect) assertOptionsObject('HTML serialize', opts, true);
      const policy = resolveLossPolicy(opts?.lossPolicy);
      const projection = resolveFormatProjection(opts?.projection);
      const target = isDirect
        ? (sourceOrOptions as DocumentValue | readonly Descendant[])
        : (opts?.document ?? valueGet(editor));
      const rawDocument = 'children' in target ? target : { children: target };
      if (!projection && hasPendingAuthoredDocument(rawDocument)) {
        throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
      }
      const document = projection
        ? projectAuthoredDocument(rawDocument, { projection }).document
        : rawDocument;
      if (document.children.some(hasIndentProp)) {
        const codec = editor.getPort(HtmlCodecPort);
        if (codec) {
          return {
            data: codec.serialize(document.children),
            diagnostics: [],
            ok: true,
          };
        }
      }
      const mapped = serializeMapped(editor, document, policy);
      if (mapped) return mapped;
      const result = serializeHtml(target, { ...opts, ...getEditorFormats() });
      if (!result.ok || !document.meta) return result;
      return {
        ...result,
        diagnostics: [
          ...result.diagnostics,
          ...Object.keys(document.meta).map((key) => ({
            code: 'html-unsupported-metadata' as const,
            impact: 'lossy' as const,
            key,
            message: 'HTML omits document metadata.',
            severity: 'warning' as const,
          })),
        ],
      };
    },
  };
}

/** Editor plugin providing HTML parsing, deserialization, and serialization APIs. */
export const HtmlPlugin = definePlugin({
  build: () => [
    provide(contributionFacet, {
      id: 'html.list-activator',
      pluginKey: 'html',
      value: activateListHtml,
    }),
    provide(formatFacet, {
      codec: {
        deserialize: (input: unknown) =>
          typeof input === 'string' ? compileHtmlToNodes(input) : [],
        serialize: (node: unknown) =>
          serializeNodesToHtml(
            Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
          ),
      },
      format: 'html',
      key: 'html',
    }),
    ...('inputStages' in htmlInputSlots &&
    Array.isArray(htmlInputSlots.inputStages)
      ? [
          provide(slotFacet, {
            component: htmlInputSlots.inputStages,
            name: 'inputStages',
            pluginKey: 'html',
          }),
        ]
      : []),
    provide(lifecycleFacet, {
      key: 'html',
      mount: ({ editor }) => {
        const htmlPort = editor.getPort(EditorHtmlApiPort) as
          | (Record<string | symbol, unknown> & { serialize?: unknown })
          | undefined;
        const pluginApi = createEditorHtmlApi(editor);
        setBaseEditorHtmlApi(editor, pluginApi as unknown as EditorHtmlPortApi);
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
                compiledPlugins: editor.state.plugins,
                editor,
                lossPolicy: 'allow',
                schema: editor.state.schema,
              } as HtmlParseOptions);
              return result.ok
                ? {
                    content: result.document.children,
                    openEnd: 0,
                    openStart: 0,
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
                  editor.state.schema.getElementSlicePolicy?.(n.type)
                    ?.endMatter)
            )
              ? serializeNodesToHtml(nodes, {
                  compiledPlugins: editor.state.plugins,
                  editor,
                  schema: editor.state.schema,
                } as HtmlSerializeOptions)
              : writeMapped(editor, nodes),
        });
        const effectiveHtml = (htmlPort?.[LIST_AWARE_HTML_KEY]
          ? htmlPort
          : Object.freeze(pluginApi)) as unknown as EditorHtmlPortApi;
        if (
          htmlPort?.[LIST_AWARE_HTML_KEY] &&
          typeof pluginApi.serialize === 'function'
        ) {
          htmlPort.serialize = pluginApi.serialize;
        }
        const rawSession = getRawSession(editor) as
          | import('../core').InternalSession
          | undefined;
        if (!htmlPort?.[LIST_AWARE_HTML_KEY]) {
          rawSession?.replacePort(EditorHtmlApiPort, effectiveHtml);
        }
        return () => {
          deleteBaseEditorHtmlApi(editor);
          editorHtmlTransfers.delete(editor);
        };
      },
    }),
  ],
  key: 'html',
});

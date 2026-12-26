import { parseHtmlToRoot, prepareCodecHtmlAst } from '#html-backend-source';
import { getHtmlDocument, htmlInputSlots } from '#html-platform-source';

import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../authored/projection';
import {
  cloneValue,
  type CompiledPlugins,
  compilePlugins,
  compileSchema,
  contributionFacet,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  formatFacet,
  getPluginStore,
  HtmlCodecPort,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  lifecycleFacet,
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
import {
  defaultElementSpec,
  isUnsafeCssValue,
  sanitizeUrl,
} from '../core/render-spec';
import { escapeHtmlAttr } from '../core/render-values';
import { editorHtmlTransfers } from '../core/transfer-formats';
import { collectSchemaContributions } from '../core/validate';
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
  clipboardCodec,
  formatCodecAttrs,
  hasIndentProp,
  HTML_CONTENT_SENTINEL,
  HtmlRootContent,
  renderEncodedDescriptor,
  STYLE_MARK_CSS,
} from './clipboard-codec';
import { sanitizeStyleString, renderBasicNodeToHtml } from './core-html';
import { htmlInlineMarks } from './html-inline-style';
import {
  matchesSingleHtmlRule,
  parseStyleDeclarations as parseInlineStyleDecls,
  compileHtmlToNodes,
} from './html-parse';
import {
  decodeHtmlEntities,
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
import { isRecord } from './htmlMatcher.internal';
import type {
  CodecHtmlAstElement as HtmlAstElement,
  CodecHtmlAstNode as HtmlAstNode,
  HtmlPrepareDocumentLike,
} from './htmlParserBackend.types.internal';
import { isRejectedRemoval } from './htmlRules.internal';
import { decideHtmlAttribute } from './htmlSafety';
import { sameTextMarks } from './htmlWhitespace.internal';
import { activateListHtml } from './list-html';
import { deleteBaseEditorHtmlApi, setBaseEditorHtmlApi } from './list-shared';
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

export { compileHtmlToNodes };

const UNSAFE_HTML_TAGS: ReadonlySet<string> = new Set([
  ...RAW_SKIP_HTML_TAGS,
  ...words('applet base embed frame frameset link meta param'),
]);
const KNOWN_BUILTIN_KEYS = words(
  'details table columnGroup lineHeight textAlign fontSize fontFamily backgroundColor color bold italic underline strikethrough script kbd code heading pageFlow codeBlock bookmark paragraphBorder paragraphShading'
);
const P_AUTO_CLOSE_TAGS = words(
  'address article aside blockquote details div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul'
);
const CONTAINER_TAGS = words('div section article body html');

const STRIPPED_NODE_PROP_RE = /^(?:comment|suggestion|authored)(?:_|$)/;
const STRIPPED_HTML_ATTR_RE =
  /^(?:data-(?:authored|comment|suggestion|editor|slate|widget)(?:-|$)|data-node-(?:key|type)$)/;
const OPEN_TAG_RE = /<([a-z][^>\s/]*(?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTR_TOKEN_RE = /\s+([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?/g;
const ALIGN_VALID_RE = /^(?:left|right|center|justify|start|end)$/;
const ALIGN_INHERIT_RE = /^(?:initial|inherit|unset|revert(?:-layer)?)$/;

const LIST_AWARE_HTML_KEY = Symbol.for('platejs.vnext.listAwareHtml');
const HTML_SLOT_MARKER = '__EDITOR_HTML_SLOT__';
const NOOP_PRESERVE = (..._keys: string[]): void => {};

const HTML_MARK_TAG_MAP: Record<string, string> = {
  b: 'bold',
  del: 'strikethrough',
  i: 'italic',
  kbd: 'kbd',
  strike: 'strikethrough',
};
for (const [key, tag] of LEAF_MARK_TAGS) HTML_MARK_TAG_MAP[tag] = key;

const leaf = (text = ''): TextNode => ({ text });
const nonEmpty = (c: Descendant[]): Descendant[] => (c.length ? c : [leaf()]);
const asRec = (v: unknown): Record<string, unknown> | null =>
  isRecord(v) ? v : null;
const asFn = <T>(v: unknown): T | undefined =>
  typeof v === 'function' ? (v as T) : undefined;
const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;
const sortCodecs = <
  T extends { readonly order: number; readonly priority: number },
>(
  map: ReadonlyMap<string, T>
): T[] =>
  [...map.values()].sort(
    (a, b) => b.priority - a.priority || a.order - b.order
  );

function stripEditorMetadataFromNodes(
  nodes: readonly Descendant[]
): Descendant[] {
  return nodes.map((node) => {
    const cleaned: Record<string, unknown> = {};
    for (const key of Object.keys(node)) {
      if (
        !isSafeObjectKey(key) ||
        key === 'children' ||
        STRIPPED_NODE_PROP_RE.test(key)
      ) {
        continue;
      }
      cleaned[key] = cloneValue((node as Record<string, unknown>)[key]);
    }
    if (isElementNode(node)) {
      cleaned.children = stripEditorMetadataFromNodes(node.children);
    }
    return cleaned as unknown as Descendant;
  });
}

function stripEditorAttrsFromHtml(html: string): string {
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
}

interface HtmlMatchRule {
  readonly attributes?: Readonly<Record<string, boolean | string>>;
  readonly style?: Readonly<Record<string, string>>;
  readonly tag?: string | readonly string[];
}

interface HtmlElementLike {
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly HtmlElementLike[];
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
  readonly createsElement?: boolean;
  readonly decode?: (ctx: {
    readonly decodeInline?: (child: HtmlElementLike) => Descendant[];
    readonly element: HtmlElementLike;
    readonly pluginState?: unknown;
    readonly preserve: (...keys: string[]) => void;
    readonly report?: (diagnostic: {
      action: 'dropped' | 'replaced' | 'unwrapped';
      kind: 'attribute' | 'element' | 'style';
      message: string;
    }) => void;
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

function resolvePluginHtmlCodecs(
  options:
    | (Pick<HtmlParseOptions, 'plugins' | 'schema'> & {
        readonly compiledPlugins?: CompiledPlugins;
        readonly editor?: Editor;
      })
    | undefined
): ResolvedHtmlCodecs | null {
  const rawPlugins = options?.plugins;
  const compiled: CompiledPlugins | null =
    options?.compiledPlugins ??
    (isRecord(rawPlugins) &&
    typeof rawPlugins.getFacet === 'function' &&
    rawPlugins.pluginKeys instanceof Set
      ? (rawPlugins as unknown as CompiledPlugins)
      : Array.isArray(rawPlugins) && rawPlugins.length > 0
        ? compilePlugins(rawPlugins as readonly Plugin[])
        : null);
  if (!compiled) return null;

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
    options?.schema &&
    typeof options.schema === 'object' &&
    'nodes' in options.schema &&
    options.schema.nodes instanceof Map
      ? (options.schema as import('../core').CompiledSchema)
      : compileSchema(schemaInputs.defs, schemaInputs.schemaConfig);
  for (const nodeType of compiledSchema.nodes.keys()) seenKeys.add(nodeType);
  for (const [, alias] of schemaInputs.aliases) seenKeys.add(alias);

  const storeSpecs = compiled.getFacet(pluginStoreFacet);
  const resolvePluginState = (key: string): unknown => {
    if (options?.editor) {
      try {
        return getPluginStore(options.editor, key).get();
      } catch {
        return undefined;
      }
    }
    const spec = storeSpecs.get(key);
    const init = spec?.initialState;
    return typeof init === 'function' ? init() : init;
  };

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
      if (k && props) {
        propKeysByPlugin.set(k, Object.keys(props));
      }
    }
  }

  let order = 0;
  const htmlFormats = compiled.getFacet(formatFacet).get('html');
  for (const [key, rawEntry] of htmlFormats ?? []) {
    if (key === 'html') continue;
    const rawCodec = Array.isArray(rawEntry) ? rawEntry[0] : rawEntry;
    if (!isRecord(rawCodec)) continue;
    const nodeType = schemaInputs.aliases.get(key) ?? key;
    const nodeSchema = compiledSchema.nodes.get(nodeType);
    const pluginState = resolvePluginState(key);
    const match = Array.isArray(rawCodec.match)
      ? (rawCodec.match.filter(isRecord) as HtmlMatchRule[])
      : [];
    const priority =
      typeof rawCodec.priority === 'number' &&
      Number.isFinite(rawCodec.priority)
        ? rawCodec.priority
        : 0;
    const decode = asFn<ResolvedHtmlElementCodec['decode']>(rawCodec.decode);
    const encode = asFn<ResolvedHtmlElementCodec['encode']>(rawCodec.encode);
    order += 1;

    if (!nodeSchema) {
      if (rawCodec.__isMark || markKeys.has(key)) {
        markByKey.set(key, {
          decode,
          encode: encode as unknown as ResolvedHtmlPropertyCodec['encode'],
          match,
          order,
          pluginState,
          priority,
          propKey: key,
        });
        continue;
      }
      const propKeys = propKeysByPlugin.get(key);
      if (propKeys && rawCodec.createsElement !== true) {
        const propKey = propKeys.length === 1 ? propKeys[0] : key;
        propertyByKey.set(propKey, {
          decode,
          encode: encode as unknown as ResolvedHtmlPropertyCodec['encode'],
          match,
          order,
          pluginState,
          priority,
          propKey,
        });
        continue;
      }
    }

    elementByType.set(nodeType, {
      createsElement:
        rawCodec.createsElement === true &&
        Boolean(propKeysByPlugin.get(key)) &&
        !nodeSchema,
      decode,
      encode,
      hasContentRoots: Boolean(
        nodeSchema?.contentRoots &&
        Object.keys(nodeSchema.contentRoots).length > 0
      ),
      isInline: Boolean(nodeSchema?.inline),
      isVoid: Boolean(nodeSchema?.void),
      match,
      order,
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
    ![...seenKeys].some((key) => KNOWN_BUILTIN_KEYS.has(key))
  ) {
    return null;
  }

  return {
    elementByType,
    elementList: sortCodecs(elementByType),
    knownKeys: seenKeys,
    markByKey,
    markList: sortCodecs(markByKey),
    propertyByKey,
    propertyList: sortCodecs(propertyByKey),
    useHeadingLevel: seenKeys.has('heading') && !seenKeys.has('h1'),
    useTableSchema: options?.schema != null && seenKeys.has('tableCell'),
  };
}

function matchesHtmlRules(
  rules: readonly HtmlMatchRule[],
  tag: string,
  attrs: Readonly<Record<string, string>>
): boolean {
  if (!rules.length) return false;
  const lowerTag = tag.toLowerCase();
  let styleMap: Readonly<Record<string, string>> | undefined;
  return rules.some((rule) =>
    matchesSingleHtmlRule(
      rule as unknown as Record<string, unknown>,
      lowerTag,
      attrs,
      rule.style ? (styleMap ??= parseInlineStyleDecls(attrs.style)) : {}
    )
  );
}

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
          // Keep raw fragment when percent-encoding is malformed.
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
  referencedFragments: ReadonlySet<string>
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
    : nodeId && referencedFragments.has(`heading-${nodeId}`)
      ? ` id="${escapeHtmlAttr(`heading-${nodeId}`)}"`
      : '';
  const openPrefix = `<${headingTag}`;
  if (!extraAttrs || !rendered.startsWith(openPrefix)) return rendered;
  const gt = rendered.indexOf('>', openPrefix.length);
  const openTag = gt !== -1 ? rendered.slice(0, gt) : rendered;
  return openTag.includes(' id=')
    ? rendered
    : `${openPrefix}${extraAttrs}${rendered.slice(openPrefix.length)}`;
}

function injectAttrsIntoOpeningTag(
  html: string,
  extraAttrs: Readonly<Record<string, boolean | string | undefined>>
): string {
  const { style, ...attrs } = extraAttrs;
  const formatted =
    formatEncodedAttrs(attrs) +
    (typeof style === 'string' ? ` style="${escapeHtmlAttr(style)}"` : '');
  if (!formatted) return html;
  return html.replace(
    /<([a-z][^>\s/]*(?:[^>"']|"[^"]*"|'[^']*')*)>/i,
    (_, body: string) =>
      body.endsWith('/')
        ? `<${body.slice(0, -1)}${formatted}/>`
        : `<${body}${formatted}>`
  );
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
    const referencedFragments = collectReferencedHeadingFragments(nodes);

    const serializeNode = (
      node: Descendant,
      path: readonly number[],
      preformatted = false,
      listPosition = 1
    ): string => {
      if (!isElementNode(node)) {
        const html = renderBasicNodeToHtml(node, path, includeEditorAttrs);
        let leafHtml = preformatted
          ? html
          : html.replaceAll(/\r\n?|\n/g, '<br>');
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
            // Ignore failing mark encoder
          }
        }
        const styles: string[] = [];
        for (const [key, css] of STYLE_MARK_CSS) {
          const value = node[key];
          if (
            !leafHtml.includes(`${css}:`) &&
            known?.has(key) &&
            typeof value === 'string' &&
            !isUnsafeCssValue(value)
          ) {
            styles.push(`${css}: ${value}`);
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
            } else if (v !== undefined) {
              extraAttrs[k] = v;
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
          return serializeNode(
            typeof display === 'string' && isTextNode(child)
              ? { ...child, text: display }
              : child,
            [...path, idx],
            preformatted || tag === 'pre',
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
          ? `<ol start="${listPosition}">${li}</ol>`
          : `<ul>${li}</ul>`;
      }
      if (
        known?.has('tableCell') &&
        !includeEditorAttrs &&
        (codecs?.useTableSchema ||
          node.type !== 'table' ||
          Object.keys(node).some((key) => key !== 'type' && key !== 'children'))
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
        applyHeadingAnchorAttrs(node, html, referencedFragments);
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
      if (
        node.type === 'image' &&
        known?.has('image') &&
        combined.startsWith('<img ')
      ) {
        return `<figure class="editor-image">${combined}<figcaption></figcaption></figure>`;
      }
      return finish(combined);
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

const LOSSLESS_HTML_TAGS: ReadonlySet<string> = new Set(
  words('base link meta noscript param script style template title')
);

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
  let needsCodec =
    codecs?.elementList.some((codec) => codec.prepareDocument) ?? false;
  const issues = new Map<string, HtmlImportIssue>();
  const report = (
    tag: string,
    kind: HtmlImportIssue['kind'],
    impact: 'lossless' | 'lossy' = 'lossy',
    action: 'removed' | 'unwrapped' = 'removed',
    message?: string
  ) => {
    const key = `${tag}:${kind}`;
    const existing = issues.get(key);
    if (
      existing &&
      existing.impact === 'lossy' &&
      (impact !== 'lossy' ||
        existing.action === 'removed' ||
        action !== 'removed')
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
      const decision = decideHtmlAttribute(tag, attrName, attrVal);
      if (decision && 'removal' in decision) {
        report(
          tag,
          decision.removal.kind,
          decision.removal.impact,
          decision.removal.action,
          decision.removal.message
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
  let skipVoidTag: string | null = null;
  let skipVoidDepth = 0;

  const allowEmbed = Boolean(codecs?.knownKeys.has('mediaEmbed'));

  scanHtmlTokens(source, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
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
        const idx = openStack.lastIndexOf(tag);
        if (idx !== -1) openStack.length = idx;
        return;
      }

      let parsedAttrs: Readonly<Record<string, string>> | undefined;
      const getAttrs = () =>
        (parsedAttrs ??= rawAttrs.length ? parseHtmlAttrs(rawAttrs) : {});

      if (codecs && !needsCodec) {
        if (/^(?:ol|ul|li|table|thead|tbody|tfoot|tr|th|td|pre)$/.test(tag)) {
          hasStructure = true;
        }
        const attrs = getAttrs();
        needsCodec =
          (tag === 'details' && codecs.knownKeys.has('details')) ||
          (tag === 'table' && codecs.useTableSchema) ||
          (tag === 'pre' && codecs.knownKeys.has('codeBlock')) ||
          codecs.elementList.some((c) =>
            matchesHtmlRules(c.match, tag, attrs)
          ) ||
          codecs.propertyList.some((c) =>
            matchesHtmlRules(c.match, tag, attrs)
          );
      }
      if (
        voidCodecs.length &&
        rawAttrs.length &&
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
        !codecs?.elementList.some((c) =>
          matchesHtmlRules(c.match, tag, getAttrs())
        )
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
      } else {
        maxTagDepth = Math.max(maxTagDepth, openStack.length + 1);
      }
    },
    onText: () => {},
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return {
    issues,
    maxTagDepth,
    useBuiltinStructure: hasStructure && !needsCodec,
  };
}

const isAstEl = (node: HtmlAstNode | undefined): node is HtmlAstElement =>
  node?.kind === 'element';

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
      if (!allowEmbed || tag !== 'iframe' || isClose) return;
      const raw = parseHtmlAttrs(rawAttrs).src;
      const decision =
        typeof raw === 'string'
          ? decideInterchangeUrl('embed', raw)
          : undefined;
      const src = decision?.ok ? decision.url : null;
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
      const elNode: HtmlAstElement = {
        attrs: rawAttrs.length ? parseHtmlAttrs(rawAttrs) : {},
        children: [],
        kind: 'element',
        tag,
      };
      stack.at(-1)?.children.push(elNode);
      if (!VOID_HTML_TAGS.has(tag)) {
        stack.push({ children: elNode.children, tag });
      }
    },
    onText: (rawText) => {
      const text = decodeHtmlEntities(rawText);
      if (text) stack.at(-1)?.children.push({ kind: 'text', text });
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return rootChildren;
}

const astTextContent = (nodes: readonly HtmlAstNode[]): string =>
  nodes
    .map((n) => (n.kind === 'text' ? n.text : astTextContent(n.children)))
    .join('');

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

function makeHtmlElementLike(el: HtmlAstElement): HtmlElementLike {
  return {
    attributes: el.attrs,
    get children() {
      return el.children.filter(isAstEl).map(makeHtmlElementLike);
    },
    getAttribute: (name) => {
      const k = name.toLowerCase();
      return Object.hasOwn(el.attrs, k) ? el.attrs[k] : null;
    },
    hasAttribute: (name) => Object.hasOwn(el.attrs, name.toLowerCase()),
    style: htmlStyleProperties(el.attrs.style),
    tagName: el.tag.toUpperCase(),
    textContent: astTextContent(el.children),
  };
}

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
    } else {
      out.push(child);
    }
  }
  if (isElementNode(out.at(-1))) out.push(leaf());
  return out;
}

function decodeHtmlWithCodecs(
  source: string,
  codecs: ResolvedHtmlCodecs,
  roots: Record<string, readonly Descendant[]>,
  warnings: HtmlWarningDiagnostic[]
): Descendant[] {
  const { knownKeys } = codecs;
  const ast = prepareCodecHtmlAst(
    source,
    knownKeys.has('mediaEmbed'),
    codecs.elementList.flatMap((c) =>
      c.prepareDocument ? [c.prepareDocument] : []
    ),
    parseHtmlToAstWithCodecs
  );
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
    codecs.elementList.find((c) =>
      matchesHtmlRules(c.match, el.tag, el.attrs)
    ) ?? null;

  const isInlineNode = (n: HtmlAstNode): boolean => {
    if (!isAstEl(n)) return true;
    const codec = matchElementCodec(n);
    return codec
      ? codec.isInline
      : n.tag === 'span' ||
          n.tag === 'a' ||
          n.tag === 'br' ||
          Object.hasOwn(HTML_MARK_TAG_MAP, n.tag);
  };

  const decodeMatchedProps = (el: HtmlAstElement): Record<string, unknown> => {
    const props: Record<string, unknown> = {};
    let elemLike: HtmlElementLike | null = null;
    const css = parseInlineStyleDecls(el.attrs.style);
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
    if (knownKeys.has('lineHeight')) {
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
    if (knownKeys.has('textAlign') && css['text-align']) {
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
      } else if (css['break-after'] === 'avoid') {
        props.keepWithNext = true;
      }
    }
    for (const pc of codecs.propertyList) {
      if (!pc.decode || !matchesHtmlRules(pc.match, el.tag, el.attrs)) continue;
      try {
        const val = pc.decode({
          element: (elemLike ??= makeHtmlElementLike(el)),
          pluginState: pc.pluginState,
          preserve: NOOP_PRESERVE,
        });
        if (val === undefined) continue;
        if (
          pc.match.some((rule) => rule.style) &&
          el.children.some((c) => isAstEl(c) && !isInlineNode(c))
        ) {
          pushUnsupported(
            pc.propKey,
            'style',
            `Dropped unsupported ${pc.propKey} style.`,
            { tag: el.tag }
          );
        } else {
          props[pc.propKey] = val;
        }
      } catch {
        // Ignore failing property decoder
      }
    }
    return props;
  };

  const decodeElement = (
    node: HtmlAstElement,
    codec: ResolvedHtmlElementCodec
  ) => {
    const element = makeHtmlElementLike(node);
    const claimed = new Set<string>();
    const decoded = codec.decode?.({
      decodeInline: (child) => {
        const childNode = node.children.find(
          (n) => isAstEl(n) && n.attrs === child.attributes
        );
        return isAstEl(childNode) ? decodeInline(childNode.children, {}) : [];
      },
      element,
      pluginState: codec.pluginState,
      preserve: (...keys) => {
        for (const key of keys) claimed.add(key);
      },
      report: (d) =>
        pushUnsupported(codec.type, d.kind, d.message, { action: d.action }),
    });
    if (decoded === null) droppedElement = true;
    if (!isRecord(decoded)) return decoded === null ? null : undefined;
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
    const result = htmlInlineMarks(
      base,
      node.tag,
      semantic ? HTML_MARK_TAG_MAP[node.tag] : undefined,
      parseInlineStyleDecls(node.attrs.style),
      knownKeys,
      { docs, heading, inherited }
    );
    if (node.tag === 'p' && knownKeys.has('paragraphShading')) {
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
      if (!isAstEl(node)) {
        if (node.text) out.push({ ...marks, text: node.text });
        continue;
      }
      const matched = matchElementCodec(node);
      if (matched?.decode) {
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
      if (node.tag === 'img') {
        const rawSrc = node.attrs.src?.trim();
        const decision = rawSrc ? decideInterchangeUrl('image', rawSrc) : null;
        if (!decision?.ok && node.attrs.alt) {
          out.push({ ...marks, text: node.attrs.alt });
        }
        continue;
      }
      const mc = codecs.markList.find(
        (m) => m.match.length && matchesHtmlRules(m.match, node.tag, node.attrs)
      );
      let decodedMark: unknown;
      if (mc?.decode) {
        try {
          decodedMark = mc.decode({
            element: makeHtmlElementLike(node),
            pluginState: mc.pluginState,
            preserve: NOOP_PRESERVE,
          });
        } catch {
          decodedMark = undefined;
        }
      }
      const { computed, marks: styledMarks } = inlineStyle(
        marks,
        node,
        weight,
        heading,
        decodedMark === undefined
      );
      if (mc && decodedMark !== undefined) {
        styledMarks[mc.propKey] = decodedMark;
      } else if (node.tag === 'a') {
        const href = node.attrs.href ? sanitizeUrl(node.attrs.href) : null;
        const inner = decodeInline(
          node.children,
          styledMarks,
          computed,
          heading
        );
        if (href) {
          out.push({
            children: nonEmpty(inner),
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
      if (pending.some((n) => isAstEl(n) || n.text.trim())) {
        const inlineChildren = normalizeInlineVoidSpacers(
          decodeInline(pending, inheritedMarks, inheritedWeight)
        );
        if (inlineChildren.some((c) => isElementNode(c) || c.text.length > 0)) {
          out.push({
            children: inlineChildren,
            type: 'paragraph',
          });
        }
      }
      pending = [];
    };

    for (const node of nodes) {
      if (!isAstEl(node)) {
        if (node.text.trim() || pending.length) pending.push(node);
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
      const matched = matchElementCodec(node);
      if (matched?.isInline) {
        pending.push(node);
        continue;
      }
      if (matched?.decode) {
        flushInline();
        const extraProps = decodeMatchedProps(node);
        const decoded = decodeElement(node, matched);
        if (decoded === null) continue;
        if (isRecord(decoded)) {
          if (matched.createsElement) {
            const blocks = decodeBlocks(node.children);
            if (!blocks.length) {
              blocks.push({ children: [leaf()], type: 'paragraph' });
            }
            for (const [i, block] of blocks.entries()) {
              out.push(
                i === 0 && isElementNode(block) && block.type === 'paragraph'
                  ? { ...extraProps, ...decoded, ...block }
                  : block
              );
            }
            continue;
          }
          const children = Array.isArray(decoded.children)
            ? (decoded.children as Descendant[])
            : matched.isVoid
              ? [leaf()]
              : decodeBlocks(node.children);
          out.push({
            ...extraProps,
            ...decoded,
            children: nonEmpty(children),
            type: nonEmptyStr(decoded.type) ?? matched.type,
          });
          continue;
        }
      }
      if (isInlineNode(node)) {
        pending.push(node);
        continue;
      }

      flushInline();
      const extraProps = decodeMatchedProps(node);
      const { tag } = node;

      const pushBlock = (
        type: string,
        children: Descendant[],
        more?: Record<string, unknown>
      ) => {
        out.push({ ...extraProps, ...more, children, type });
      };

      if (tag === 'details' && knownKeys.has('details')) {
        const title = node.children.find(
          (c) => isAstEl(c) && c.tag === 'summary'
        );
        const parts = isAstEl(title)
          ? title.children.filter((c) => isAstEl(c) || c.text.trim())
          : [];
        const heading =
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
              children: nonEmpty(decodeInline(heading?.children ?? parts, {})),
              type: 'summary',
            },
            ...decodeBlocks(node.children.filter((c) => c !== title)),
          ],
          type: 'details',
        });
        continue;
      }
      if (tag === 'summary' && knownKeys.has('details')) {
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
        continue;
      }
      if (tag === 'div' && knownKeys.has('columnGroup')) {
        if (Object.hasOwn(node.attrs, 'data-editor-html-column-group')) {
          pushBlock('columnGroup', decodeBlocks(node.children));
          continue;
        }
        if (Object.hasOwn(node.attrs, 'data-editor-html-column')) {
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
          continue;
        }
      }
      if (tag === 'img' && knownKeys.has('image')) {
        const rawSrc = node.attrs.src?.trim();
        const decision = rawSrc ? decideInterchangeUrl('image', rawSrc) : null;
        if (decision?.ok) {
          pushBlock('image', [leaf()], {
            ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
            url: decision.url,
          });
        } else if (node.attrs.alt) {
          pending.push({ kind: 'text', text: node.attrs.alt });
        }
        continue;
      }
      if ((tag === 'ul' || tag === 'ol') && knownKeys.has('list')) {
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
        continue;
      }
      if (tag === 'table' && codecs.useTableSchema) {
        out.push({
          ...extraProps,
          ...decodeHtmlTable(node, (cellChildren, cell) => {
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
            return decodeBlocks(
              cellChildren,
              listDepth,
              parentListId,
              styled.marks,
              styled.computed
            );
          }),
        });
        continue;
      }
      if (tag === 'table' || tag === 'tr' || tag === 'ul' || tag === 'ol') {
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
        continue;
      }
      if (tag === 'pre' && knownKeys.has('codeBlock')) {
        const code = node.children.find((c) => isAstEl(c) && c.tag === 'code');
        const langOf = (a: Readonly<Record<string, string>>) =>
          a['data-editor-html-language'] ||
          a['data-lang'] ||
          a.class?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
        const language =
          langOf(node.attrs) ||
          (isAstEl(code) ? langOf(code.attrs) : undefined);
        const meta = node.attrs['data-editor-html-code-meta'];
        const PRE_BLOCK_TAGS = new Set([
          'div',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'li',
          'p',
        ]);
        const collectNodes = (list: readonly HtmlAstNode[]): string => {
          const parts: string[] = [];
          for (let i = 0; i < list.length; i += 1) {
            const c = list[i];
            if (!isAstEl(c)) {
              parts.push(c.text);
            } else if (c.tag === 'select') {
              continue;
            } else if (c.tag === 'br') {
              parts.push('\n');
            } else if (PRE_BLOCK_TAGS.has(c.tag)) {
              if (parts.length > 0 && !parts.at(-1)?.endsWith('\n')) {
                parts.push('\n');
              }
              parts.push(collectNodes(c.children));
              if (i + 1 < list.length && !parts.at(-1)?.endsWith('\n')) {
                parts.push('\n');
              }
            } else {
              parts.push(collectNodes(c.children));
            }
          }
          return parts.join('');
        };
        out.push({
          ...(language ? { language } : {}),
          ...(meta ? { meta } : {}),
          children: [leaf(collectNodes(node.children))],
          type: 'codeBlock',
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
        pushBlock(
          useTableCell ? 'tableCell' : tag,
          nonEmpty(children),
          useTableCell && tag === 'th' ? { header: true } : undefined
        );
        continue;
      }
      if (tag === 'hr') {
        pushBlock(
          knownKeys.has('horizontalRule') && !knownKeys.has('hr')
            ? 'horizontalRule'
            : 'hr',
          [leaf()]
        );
        continue;
      }
      if (tag === 'video' || tag === 'audio') {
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
        continue;
      }
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        pushBlock(
          codecs.useHeadingLevel ? 'heading' : tag,
          normalizeInlineVoidSpacers(
            decodeInline(node.children, {}, 700, level)
          ),
          codecs.useHeadingLevel ? { level } : undefined
        );
        continue;
      }
      if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        pushBlock(
          'blockquote',
          inner.length ? inner : [{ children: [leaf()], type: 'paragraph' }]
        );
        continue;
      }
      if (tag === 'p') {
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
        const indentAttr = knownKeys.has('indent')
          ? Number(node.attrs['data-editor-html-indent'])
          : Number.NaN;
        const indentProps =
          Number.isSafeInteger(indentAttr) &&
          indentAttr > 0 &&
          extraProps.indent === undefined
            ? { indent: indentAttr }
            : undefined;
        const stripMonoCode = /consolas|monospace/i.test(
          node.attrs.style ?? ''
        );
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
        const isBlockElem = (child: Descendant): child is ElementNode =>
          isElementNode(child) &&
          child.type !== 'link' &&
          child.type !== 'a' &&
          !codecs.elementByType.get(child.type)?.isInline;
        if (decodedChildren.some(isBlockElem)) {
          let run: Descendant[] = [];
          let appliedFirst = false;
          const flushRun = () => {
            if (!run.length) return;
            if (run.some((n) => isElementNode(n) || n.text.trim())) {
              pushBlock(
                'paragraph',
                normalizeInlineVoidSpacers(run),
                !appliedFirst ? indentProps : undefined
              );
              appliedFirst = true;
            }
            run = [];
          };
          for (const child of decodedChildren) {
            if (isBlockElem(child)) {
              flushRun();
              out.push(child);
            } else {
              run.push(child);
            }
          }
          flushRun();
        } else {
          pushBlock(
            'paragraph',
            normalizeInlineVoidSpacers(decodedChildren),
            indentProps
          );
        }
        continue;
      }
      if (CONTAINER_TAGS.has(tag)) {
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
          node.children.some((c) => !isInlineNode(c));
        if (hasBlockChild) {
          const inner = decodeBlocks(
            node.children,
            listDepth,
            parentListId,
            containerStyle.marks,
            containerStyle.computed
          );
          if (
            Object.keys(extraProps).length &&
            inner.length === 1 &&
            isElementNode(inner[0])
          ) {
            out.push({ ...extraProps, ...inner[0] });
          } else {
            out.push(...inner);
          }
        } else {
          pushBlock(
            'paragraph',
            normalizeInlineVoidSpacers(
              decodeInline(
                node.children,
                containerStyle.marks,
                containerStyle.computed
              )
            )
          );
        }
        continue;
      }
      out.push(...decodeBlocks(node.children));
    }

    flushInline();
    return out;
  };

  const decoded = decodeBlocks(ast);
  return decoded.length || droppedElement
    ? decoded
    : [{ children: [leaf()], type: 'paragraph' }];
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

const hasLoneSurrogate = (value: string): boolean => {
  try {
    encodeURIComponent(value);
    return false;
  } catch {
    return true;
  }
};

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
        out.push({ ...node, children: nextChildren, url: safe });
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
    } else {
      warnings.push({ ...base, severity: 'warning' });
    }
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
  const nodes = unwrapInvalidLinks(rawNodes);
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
      let inlineOnly = true;
      scanHtmlTokens(source, {
        onSkipRawTag: () => {
          inlineOnly = false;
        },
        onTag: (t) => {
          if (t !== 'span' && !Object.hasOwn(HTML_MARK_TAG_MAP, t)) {
            inlineOnly = false;
          }
        },
        onText: () => {},
      });
      return {
        diagnostics: parsed.diagnostics,
        ok: true,
        slice: {
          content:
            inlineOnly &&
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
      if (!isDirect) {
        assertOptionsObject('HTML serialize', opts, true);
      }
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
        ? projectAuthoredDocument(rawDocument, {
            projection,
          }).document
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

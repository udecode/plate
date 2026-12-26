import {
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  formatFacet,
  getPlainText,
  isElementNode,
  isTextNode,
  pluginOptions,
} from '../core';
import { sanitizeUrl } from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import { htmlInlineMarks } from './html-inline-style';
import { matchesSingleHtmlRule, parseStyleDeclarations } from './html-parse';
import {
  decodeHtmlEntities,
  LEAF_MARK_TAGS,
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
  words,
} from './html-scan';
import type {
  CodecHtmlAstElement as HtmlAstElement,
  CodecHtmlAstNode as HtmlAstNode,
} from './htmlParserBackend.types.internal';
import { sameTextMarks } from './htmlWhitespace.internal';
import {
  indentTargetTypes,
  isPlainListLevels,
  type ListMarkerReader,
  num,
  NUMBERED_ONLY_LIST_STYLES,
  type ResolvedListLevels,
  resolveIndentOptions,
} from './list-shared';
import { collectSchemaMarkKeys } from './mapping';
import { decodeHtmlTable } from './table.internal';

export type ListHtmlDiagnostic = {
  action: 'dropped' | 'replaced' | 'unwrapped';
  code: 'html-unsupported-content';
  kind: 'attribute' | 'element';
  message: string;
  severity: 'error' | 'warning';
  source: { attribute?: string; kind: 'tree'; tag: string };
};

export interface BaseHtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly continuation?: (ctx: {
    block: ElementNode;
    preserve: (...keys: string[]) => void;
  }) => Record<string, unknown> | undefined;
  readonly createsElement?: boolean;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly prepareDocument?: unknown;
  readonly tag?: string;
}

export type BaseHtmlRuntimeApi = {
  readonly deserialize?: (html: string) => readonly Descendant[];
  readonly parseDocument?: (
    html: string,
    options?: Record<string, unknown>
  ) => {
    readonly diagnostics?: readonly ListHtmlDiagnostic[];
    readonly document?: {
      readonly children: readonly Descendant[];
      readonly roots?: Record<string, unknown>;
    };
    readonly ok: boolean;
  };
};

let parsedHtmlListIdSeq = 0;

const HTML_MARK_TAGS: Record<string, string> = {
  b: 'bold',
  i: 'italic',
  ...Object.fromEntries(LEAF_MARK_TAGS.map(([k, t]) => [t, k])),
};
const AST_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter(
    (t) => !['iframe', 'math', 'noscript'].includes(t)
  )
);
const SAFE_LINK_TARGETS = words('_blank _parent _self _top');
const VALID_TEXT_ALIGNS = words('center end justify left right start');
const INLINE_CORE_TAGS = words('a br img span');
const INLINE_EXTRA_TAGS = words('datalist noscript rp rt ruby slot');
const CODE_BLOCK_SEPARATORS = words('div h1 h2 h3 h4 h5 h6 li p');
const CONTAINER_TAGS = words('article body div html p section');
const DELEGABLE_BLOCK_TAGS = words(
  'audio blockquote details figure hr iframe img table video'
);
const LIST_MARKER_ATTRS = [
  'data-editor-html-list-type',
  'data-editor-html-checked',
  'data-editor-html-indent',
  'data-editor-html-list-id',
  'data-editor-html-list-style',
  'data-editor-html-list-start',
  'data-editor-html-list-restart',
  'data-editor-html-list-levels',
] as const;
const LIST_MARKER_SET: ReadonlySet<string> = new Set(LIST_MARKER_ATTRS);
const LIST_AWARE_MARKERS = [
  '<ul',
  '<ol',
  '<li',
  'data-editor-html-list-',
  'data-editor-html-indent',
  'data-editor-html-checked',
  'data-editor-html-code-trailing-newlines',
  'data-indent',
  'margin-',
  'text-indent',
  'editor-image',
];
const PX_PER_UNIT: Record<string, number> = {
  cm: 96 / 2.54,
  em: 16,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
  rem: 16,
};

const parseHtmlToAst = (html: string): HtmlAstNode[] => {
  const root: HtmlAstElement = {
    attrs: {},
    children: [],
    kind: 'element',
    tag: '__root__',
  };
  const stack: HtmlAstElement[] = [root];
  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (isClose) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tag === tag) {
            stack.length = i;
            break;
          }
        }
        return;
      }
      const top = stack.at(-1)?.tag;
      if (
        (tag === top && (tag === 'p' || tag === 'li' || tag === 'tr')) ||
        ((tag === 'td' || tag === 'th') && (top === 'td' || top === 'th'))
      ) {
        stack.pop();
      }
      const el: HtmlAstElement = {
        attrs: rawAttrs ? parseHtmlAttrs(rawAttrs) : {},
        children: [],
        kind: 'element',
        tag,
      };
      stack.at(-1)?.children.push(el);
      if (!isSelfClose && !VOID_HTML_TAGS.has(tag) && stack.length < 256) {
        stack.push(el);
      }
    },
    onText: (raw) => {
      const text = decodeHtmlEntities(raw);
      if (text) stack.at(-1)?.children.push({ kind: 'text', text });
    },
    skipRawTags: AST_SKIP_RAW_TAGS,
    voidTags: VOID_HTML_TAGS,
  });
  return root.children;
};

const serializeAst = (
  nodes: readonly HtmlAstNode[],
  stripOuterListAttrs = false
): string =>
  nodes
    .map((n) => {
      if (n.kind === 'text') return escapeHtmlText(n.text);
      const attrs = Object.entries(n.attrs)
        .filter(([k]) => !stripOuterListAttrs || !LIST_MARKER_SET.has(k))
        .map(([k, v]) => ` ${k}="${escapeHtmlAttr(v)}"`)
        .join('');
      return VOID_HTML_TAGS.has(n.tag)
        ? `<${n.tag}${attrs}>`
        : `<${n.tag}${attrs}>${serializeAst(n.children)}</${n.tag}>`;
    })
    .join('');

const isWsAst = (n: HtmlAstNode) => n.kind === 'text' && /^\s+$/.test(n.text);
const isWsOnlyAst = (n: HtmlAstNode): boolean =>
  n.kind === 'text'
    ? /^\s*$/.test(n.text)
    : (n.tag === 'span' || n.tag === 'br') && n.children.every(isWsOnlyAst);
const parseSafeInt = (raw?: string) => {
  const n = raw?.trim() ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(n) ? n : undefined;
};
const parsePosNum = (raw?: string) => {
  const n = raw?.trim() ? Number(raw.trim()) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const parseListLevels = (raw?: string): ResolvedListLevels | undefined => {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return isPlainListLevels(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};
const sanitizeImageSrc = (raw?: string): string | null => {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s
    ? (sanitizeUrl(s) ??
        (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(s)
          ? s
          : null))
    : null;
};
const camel = (k: string) =>
  k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());

const createSyntheticEl = (
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): Record<string, unknown> => {
  const style: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    style[k] = v;
    style[camel(k)] = v;
  }
  const upper = tag.toUpperCase();
  return {
    attributes: attrs,
    className: attrs.class ?? '',
    dataset: Object.fromEntries(
      Object.entries(attrs)
        .filter(([k]) => k.startsWith('data-'))
        .map(([k, v]) => [camel(k.slice(5)), v])
    ),
    getAttribute: (name: string) =>
      Object.hasOwn(attrs, name.toLowerCase())
        ? attrs[name.toLowerCase()]
        : null,
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: upper,
    style,
    tagName: upper,
  };
};

const matchesCodec = (
  codec: BaseHtmlCodecDescriptor,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (codec.match && typeof codec.match === 'object') {
    const rules = Array.isArray(codec.match) ? codec.match : [codec.match];
    return rules.some(
      (r) =>
        Boolean(r) &&
        typeof r === 'object' &&
        (typeof (r as Record<string, unknown>).className !== 'string' ||
          Boolean(
            attrs.class
              ?.split(/\s+/)
              .includes((r as Record<string, string>).className)
          )) &&
        matchesSingleHtmlRule(
          r as Record<string, unknown>,
          tag,
          attrs,
          styleMap
        )
    );
  }
  return typeof codec.tag === 'string' && codec.tag.toLowerCase() === tag;
};

const findFirstTag = (
  nodes: readonly HtmlAstNode[],
  tag: string
): HtmlAstElement | null => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) return n;
    const hit = findFirstTag(n.children, tag);
    if (hit) return hit;
  }
  return null;
};

const isTodoCheckboxAst = (n: HtmlAstNode): boolean =>
  n.kind === 'element' &&
  ((n.tag === 'button' && n.attrs.role === 'checkbox') ||
    (n.tag === 'input' && n.attrs.type === 'checkbox') ||
    ((n.tag === 'div' || n.tag === 'span') &&
      (() => {
        const nonWs = n.children.filter((c) => !isWsAst(c));
        return nonWs.length === 1 && isTodoCheckboxAst(nonWs[0]);
      })()));

const collectCodeBlockText = (nodes: readonly HtmlAstNode[]): string => {
  const parts: string[] = [];
  const walk = (list: readonly HtmlAstNode[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (node.kind === 'text') parts.push(node.text);
      else if (node.tag === 'br') parts.push('\n');
      else if (node.tag === 'select') continue;
      else if (CODE_BLOCK_SEPARATORS.has(node.tag)) {
        if (parts.length && !parts.at(-1)?.endsWith('\n')) parts.push('\n');
        walk(node.children);
        if (i + 1 < list.length && !parts.at(-1)?.endsWith('\n')) {
          parts.push('\n');
        }
      } else walk(node.children);
    }
  };
  walk(nodes);
  return parts.join('');
};

const ensureTrailingCodeNewlines = (
  children: Descendant[],
  expected: number
): Descendant[] => {
  if (expected <= 0) return children;
  const full = children
    .map((c) => (isTextNode(c) ? c.text : getPlainText([c])))
    .join('');
  let actual = 0;
  for (let i = full.length - 1; i >= 0 && full[i] === '\n'; i -= 1) actual += 1;
  if (expected <= actual) return children;
  const pad = '\n'.repeat(expected - actual);
  const last = children.at(-1);
  return last && isTextNode(last)
    ? [...children.slice(0, -1), { ...last, text: last.text + pad }]
    : [...children, { text: pad }];
};

const withMarks = (
  block: ElementNode,
  marks: Record<string, unknown>
): ElementNode =>
  Object.keys(marks).length
    ? {
        ...block,
        children: block.children.map((c) =>
          isTextNode(c) ? { ...marks, ...c } : withMarks(c, marks)
        ),
      }
    : block;

const isBlockDecoded = (c: Descendant): c is ElementNode =>
  isElementNode(c) && c.type !== 'link' && c.type !== 'a';

const hasSpecialSubtree = (node: HtmlAstNode): boolean =>
  node.kind === 'element' &&
  (node.tag === 'ul' ||
    node.tag === 'ol' ||
    node.tag === 'li' ||
    LIST_MARKER_ATTRS.some((k) => Object.hasOwn(node.attrs, k)) ||
    Object.hasOwn(node.attrs, 'data-indent') ||
    Object.hasOwn(node.attrs, 'data-editor-html-indent-start') ||
    Object.hasOwn(node.attrs, 'data-editor-html-code-trailing-newlines') ||
    Boolean(
      node.attrs.style &&
      /(?:margin-|text-indent|consolas)/i.test(node.attrs.style)
    ) ||
    Boolean(node.attrs.class && /\bSourceCode\b/i.test(node.attrs.class)) ||
    node.children.some(hasSpecialSubtree));

const attachFigureImageDimensions = (
  node: HtmlAstElement,
  items: Descendant[]
): Descendant[] => {
  if (
    node.tag !== 'figure' ||
    !node.attrs.class?.split(/\s+/).includes('editor-image')
  ) {
    return items;
  }
  const img = findFirstTag(node.children, 'img');
  const naturalWidth = parsePosNum(img?.attrs.width);
  const naturalHeight = parsePosNum(img?.attrs.height);
  if (naturalWidth === undefined && naturalHeight === undefined) return items;
  return items.map((item) =>
    isElementNode(item) && (item.type === 'image' || item.type === 'img')
      ? {
          ...item,
          ...(naturalHeight !== undefined && item.naturalHeight === undefined
            ? { naturalHeight }
            : {}),
          ...(naturalWidth !== undefined && item.naturalWidth === undefined
            ? { naturalWidth }
            : {}),
        }
      : item
  );
};

const stripLiCheckbox = (listTag: string, liEl: HtmlAstElement) => {
  const lead = liEl.children.find((c) => c.kind === 'element' || c.text.trim());
  const inLabel = lead?.kind === 'element' && lead.tag === 'label';
  const control = inLabel ? lead.children[0] : lead;
  if (
    control?.kind === 'element' &&
    (control.attrs.type === 'checkbox' ||
      control.attrs.class?.split(' ').includes('checkbox'))
  ) {
    liEl.attrs['data-checked'] = String(
      Object.hasOwn(control.attrs, 'checked') ||
        Boolean(control.attrs.class?.includes('checkbox-on'))
    );
    const container = inLabel ? lead.children : liEl.children;
    const idx = container.indexOf(control);
    if (idx !== -1) container.splice(idx, 1);
    if (container[0]?.kind === 'text') {
      container[0].text = container[0].text.trimStart();
    }
  }
  const text =
    lead?.kind === 'element' && lead.tag === 'p' ? lead.children[0] : lead;
  if (
    listTag === 'ul' &&
    text?.kind === 'text' &&
    /^\s*\[[ xX]\](?:\s+|$)/.test(text.text)
  ) {
    liEl.attrs['data-checked'] = String(/^\s*\[[xX]\]/.test(text.text));
    text.text = text.text.replace(/^\s*\[[ xX]\](?:\s+|$)/, '');
  }
};

export const decodeListAwareHtml = (
  html: string,
  editor: Editor,
  parseOptions?: Record<string, unknown>,
  diagnostics: ListHtmlDiagnostic[] = [],
  baseHtmlApi?: BaseHtmlRuntimeApi,
  resolveMarker?: ListMarkerReader
): readonly Descendant[] => {
  const loss = (
    action: ListHtmlDiagnostic['action'],
    tag: string,
    message: string,
    attribute?: string
  ) => {
    diagnostics.push({
      action,
      code: 'html-unsupported-content',
      kind: attribute ? 'attribute' : 'element',
      message,
      severity:
        parseOptions?.lossPolicy === 'allow' ||
        (attribute && parseOptions?.lossPolicy !== 'reject')
          ? 'warning'
          : 'error',
      source: { kind: 'tree', tag, ...(attribute ? { attribute } : {}) },
    });
  };
  const listOptions = pluginOptions(editor, 'list') ?? {};
  const listTargets = new Set(indentTargetTypes(listOptions));
  const indentOptions = pluginOptions(editor, 'indent') ?? {};
  const continuationTargets = new Set(
    indentTargetTypes(indentOptions.targetPlugins ? indentOptions : listOptions)
  );
  if (!Array.isArray(listOptions.targetPlugins)) listTargets.add('image');

  const schemaNodes = editor.state.schema.nodes;
  const useHeadingLevel = schemaNodes.has('heading') && !schemaNodes.has('h1');
  const useTableCell =
    (schemaNodes.has('tableCell') || schemaNodes.has('table')) &&
    !schemaNodes.has('td');
  const useTableRow =
    (schemaNodes.has('tableRow') || schemaNodes.has('table')) &&
    !schemaNodes.has('tr');
  const imageType = schemaNodes.has('img')
    ? 'img'
    : schemaNodes.has('image')
      ? 'image'
      : undefined;

  const adaptFallback = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.flatMap<Descendant>((node) => {
      if (!isElementNode(node)) return node;
      if (node.type === 'img' && !imageType) return [];
      const children = adaptFallback(node.children);
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return {
          ...node,
          children,
          level: Number(node.type[1]),
          type: 'heading',
        };
      }
      if (useTableCell && (node.type === 'td' || node.type === 'th')) {
        return {
          ...node,
          children,
          ...(node.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useTableRow && node.type === 'tr') {
        return { ...node, children, type: 'tableRow' };
      }
      if (imageType === 'image' && node.type === 'img') {
        return { ...node, children, type: 'image' };
      }
      return children === node.children ? node : { ...node, children };
    });

  const markKeys = collectSchemaMarkKeys(editor.state.plugins);
  const knownMarkKeys = new Set<string>(editor.state.plugins.pluginKeys);
  const markCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  for (const [k, raw] of facet(editor, formatFacet).get('html') ?? []) {
    knownMarkKeys.add(k);
    const desc = (Array.isArray(raw) ? raw[0] : raw) as
      | BaseHtmlCodecDescriptor
      | undefined;
    if (
      !desc ||
      typeof desc !== 'object' ||
      (typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function')
    ) {
      continue;
    }
    ((desc.__isMark || markKeys.has(k)) && !desc.createsElement
      ? markCodecs
      : elementCodecs
    ).push([desc.__key ?? k, desc]);
  }

  if (!html || !LIST_AWARE_MARKERS.some((m) => html.includes(m))) {
    const parsed = baseHtmlApi?.parseDocument?.(html, parseOptions);
    if (parsed?.diagnostics?.length) diagnostics.push(...parsed.diagnostics);
    return adaptFallback(
      parsed?.ok && parsed.document
        ? parsed.document.children
        : (baseHtmlApi?.deserialize?.(html) ?? [])
    );
  }

  const hasAlign = knownMarkKeys.has('textAlign') || knownMarkKeys.has('align');
  const hasLh = knownMarkKeys.has('lineHeight');
  const hasIndent = knownMarkKeys.has('indent');
  const { indentMax, offset, unit } = resolveIndentOptions(indentOptions);
  const cssLength = (value?: string) => {
    const m = value?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    const amount = m
      ? (Number(m[1]) * (PX_PER_UNIT[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
        (PX_PER_UNIT[unit] ?? 1)
      : 0;
    return Number.isFinite(amount) ? amount : 0;
  };
  const extractBlockStyleProps = (
    el: HtmlAstElement,
    includeIndent = true
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const css = parseStyleDeclarations(el.attrs.style);
    const align = hasAlign ? css['text-align']?.trim().toLowerCase() : '';
    if (align && VALID_TEXT_ALIGNS.has(align)) out.textAlign = align;
    if (hasLh && css['line-height']) {
      const raw = css['line-height'].trim();
      const pct = /^(\d+(?:\.\d+)?)%$/.exec(raw);
      const val = pct
        ? Math.round(Number(pct[1])) / 100
        : /^\d+(?:\.\d+)?$/.test(raw)
          ? Number(raw)
          : Number.NaN;
      if (Number.isFinite(val) && val > 0) out.lineHeight = val;
    }
    if (includeIndent && hasIndent) {
      const rtl = el.attrs.dir?.toLowerCase() === 'rtl';
      const margin =
        cssLength(css['margin-inline-start']) ||
        cssLength(css[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLength(css['margin-inline-end']) ||
        cssLength(css[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLength(css['text-indent']);
      const start = Number(el.attrs['data-editor-html-indent-start']);
      const level =
        parseSafeInt(
          el.attrs['data-editor-html-indent'] ?? el.attrs['data-indent']
        ) ?? Math.round(margin / offset);
      if (Number.isFinite(start) && start > 0) out.indentStart = start;
      else if (Number.isSafeInteger(level) && level > 0 && indentMax > 0) {
        out.indent = Math.min(level, indentMax);
      }
      if (end > 0) out.indentEnd = end;
      if (line) out.firstLineIndent = line;
    }
    return out;
  };

  const ast = parseHtmlToAst(html);
  const preformatted = new WeakSet<HtmlAstNode>();
  const inheritStyles = (
    nodes: readonly HtmlAstNode[],
    dir?: string,
    pre = false
  ) => {
    for (const node of nodes) {
      if (node.kind === 'element') {
        if (dir && !node.attrs.dir) node.attrs.dir = dir;
        const space = parseStyleDeclarations(node.attrs.style)['white-space'];
        inheritStyles(
          node.children,
          node.attrs.dir,
          space ? space.startsWith('pre') : pre
        );
      } else if (pre) preformatted.add(node);
    }
  };
  inheritStyles(ast);

  const nextListId = () => `list_${(parsedHtmlListIdSeq += 1)}`;
  const remappedListIds = new Map<string, string>();
  const resolveListId = (rawId: string | undefined, fallbackId: string) => {
    if (!rawId) return fallbackId;
    let mapped = remappedListIds.get(rawId);
    if (!mapped) remappedListIds.set(rawId, (mapped = nextListId()));
    return mapped;
  };

  const docs = /id=["']docs-internal-guid/i.test(html);
  const applyInlineMarks = (
    base: Record<string, unknown>,
    style?: string,
    heading = 0,
    tag = 'span',
    semantic?: string
  ) =>
    htmlInlineMarks(
      base,
      tag,
      semantic,
      parseStyleDeclarations(style),
      knownMarkKeys,
      { clipboard: true, docs, heading }
    ).marks;

  const invokeCodec = (
    codec: BaseHtmlCodecDescriptor,
    el: Record<string, unknown>,
    tag: string,
    preserve: (...keys: string[]) => void = () => undefined
  ): unknown => {
    try {
      return codec.decode
        ? codec.decode({ element: el, html, preserve, tag })
        : codec.deserialize?.(el, { html, tag });
    } catch {
      return undefined;
    }
  };

  const decodeMatchedMarkCodecs = (
    n: HtmlAstElement
  ): Record<string, unknown> | null => {
    if (!markCodecs.length) return null;
    const styleMap = parseStyleDeclarations(n.attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    let out: Record<string, unknown> | null = null;
    for (const [k, codec] of markCodecs) {
      if (!matchesCodec(codec, n.tag, n.attrs, styleMap)) continue;
      const decoded = invokeCodec(
        codec,
        (synthEl ??= createSyntheticEl(n.tag, n.attrs, styleMap)),
        n.tag
      );
      if (decoded !== undefined && decoded !== null && decoded !== false) {
        (out ??= {})[k] = decoded;
      }
    }
    return out;
  };

  const matchesAnyMarkCodec = (n: HtmlAstElement): boolean =>
    markCodecs.length > 0 &&
    (() => {
      const styleMap = parseStyleDeclarations(n.attrs.style);
      return markCodecs.some(([, codec]) =>
        matchesCodec(codec, n.tag, n.attrs, styleMap)
      );
    })();

  const isInlineCore = (n: HtmlAstElement): boolean =>
    Object.hasOwn(HTML_MARK_TAGS, n.tag) ||
    INLINE_CORE_TAGS.has(n.tag) ||
    matchesAnyMarkCodec(n);
  const isInlineAst = (n: HtmlAstElement): boolean =>
    isInlineCore(n) || INLINE_EXTRA_TAGS.has(n.tag);
  const hasBlockDescendant = (node: HtmlAstNode): boolean =>
    node.kind === 'element' &&
    node.children.some(
      (c) => c.kind === 'element' && (!isInlineAst(c) || hasBlockDescendant(c))
    );
  const findSingleListWrapper = (
    nodes: readonly HtmlAstNode[]
  ): HtmlAstElement | null => {
    const nonWs = nodes.filter((c) => !isWsAst(c));
    if (nonWs.length !== 1 || nonWs[0].kind !== 'element') return null;
    const only = nonWs[0];
    return only.tag === 'ul' || only.tag === 'ol'
      ? only
      : only.tag === 'code'
        ? findSingleListWrapper(only.children)
        : null;
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Record<string, unknown>,
    inCodeBlock = false,
    heading = 0
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const n of nodes) {
      if (n.kind === 'text') {
        const text =
          inCodeBlock || preformatted.has(n)
            ? n.text
            : n.text.replace(/[ \t\r\n]+/g, ' ');
        if (text) out.push({ ...marks, text });
        continue;
      }
      if (isTodoCheckboxAst(n) || n.tag === 'iframe') continue;
      if (n.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      const codecMarks = decodeMatchedMarkCodecs(n);
      if (codecMarks) {
        const next =
          n.tag === 'span'
            ? applyInlineMarks({ ...marks, ...codecMarks }, n.attrs.style)
            : { ...marks, ...codecMarks };
        out.push(...decodeInline(n.children, next, inCodeBlock));
        continue;
      }
      if (n.tag === 'a') {
        const href = n.attrs.href ? sanitizeUrl(n.attrs.href) : null;
        const inner = decodeInline(n.children, marks, inCodeBlock);
        out.push(
          ...(href
            ? [
                {
                  children: inner.length ? inner : [{ text: '' }],
                  ...(SAFE_LINK_TARGETS.has(n.attrs.target)
                    ? { target: n.attrs.target }
                    : {}),
                  type: 'link',
                  url: href,
                },
              ]
            : inner)
        );
        continue;
      }
      if (n.tag === 'code' && inCodeBlock) {
        out.push(...decodeInline(n.children, marks, true));
        continue;
      }
      if (Object.hasOwn(HTML_MARK_TAGS, n.tag)) {
        const m = HTML_MARK_TAGS[n.tag];
        const next = n.attrs.style
          ? applyInlineMarks(marks, n.attrs.style, heading, n.tag, m)
          : { ...marks, [m]: true as const };
        out.push(...decodeInline(n.children, next, inCodeBlock));
        continue;
      }
      if (n.tag === 'span') {
        out.push(
          ...decodeInline(
            n.children,
            applyInlineMarks(marks, n.attrs.style, heading),
            inCodeBlock
          )
        );
        continue;
      }
      if (n.tag === 'img' && imageType) {
        const url = sanitizeImageSrc(n.attrs.src);
        if (url) {
          const width = parsePosNum(n.attrs.width);
          const height = parsePosNum(n.attrs.height);
          out.push({
            ...(n.attrs.alt ? { alt: n.attrs.alt } : {}),
            children: [{ text: '' }],
            ...(height !== undefined ? { height } : {}),
            type: imageType,
            url,
            ...(width !== undefined ? { width } : {}),
          });
        }
        continue;
      }
      out.push(...decodeInline(n.children, marks, inCodeBlock));
    }
    const merged: Descendant[] = [];
    for (const leaf of out) {
      const prev = merged.at(-1);
      if (
        prev &&
        isTextNode(prev) &&
        isTextNode(leaf) &&
        sameTextMarks(prev, leaf)
      ) {
        merged[merged.length - 1] = { ...prev, text: prev.text + leaf.text };
      } else merged.push(leaf);
    }
    return merged;
  };

  const splitInlineIntoBlocks = (
    children: readonly Descendant[],
    baseType = 'paragraph',
    firstBlockProps: Record<string, unknown> | null = null,
    emitEmpty = false,
    preserveSpaces = false
  ): ElementNode[] => {
    if (!children.some(isBlockDecoded)) {
      return !children.length && !emitEmpty
        ? []
        : [
            {
              ...firstBlockProps,
              children: children.length ? [...children] : [{ text: '' }],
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
            children: run,
            type: blocks.length ? 'paragraph' : baseType,
          })
        );
      }
      run = [];
    };
    for (const child of children) {
      if (isBlockDecoded(child)) {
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

  const extractListAttrs = (
    el: HtmlAstElement,
    listCtx?: {
      depth: number;
      fallbackId: string;
      isFirst: boolean;
      listEl: HtmlAstElement;
    }
  ): Record<string, unknown> | null => {
    if (listCtx && !knownMarkKeys.has('list')) {
      return extractBlockStyleProps(el);
    }
    if (
      !listCtx &&
      !LIST_MARKER_ATTRS.some((k) => Object.hasOwn(el.attrs, k))
    ) {
      return null;
    }
    const listEl = listCtx?.listEl;
    const rawId =
      el.attrs['data-editor-html-list-id'] ||
      listEl?.attrs['data-editor-html-list-id'] ||
      undefined;
    const hasMarkers =
      Boolean(
        listEl && Object.hasOwn(listEl.attrs, 'data-editor-html-list-id')
      ) ||
      LIST_MARKER_ATTRS.slice(0, 4).some((k) => Object.hasOwn(el.attrs, k));
    const rawChecked =
      el.attrs['data-editor-html-checked'] ??
      (listCtx ? el.attrs['data-checked'] : undefined);
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawType = el.attrs['data-editor-html-list-type'];
    const listType =
      rawType === 'bulleted' || rawType === 'numbered' || rawType === 'task'
        ? rawType
        : checked !== undefined
          ? 'task'
          : listEl?.tag === 'ol'
            ? 'numbered'
            : listEl
              ? 'bulleted'
              : undefined;
    const ariaLevel =
      listCtx && !hasMarkers ? parseSafeInt(el.attrs['aria-level']) : undefined;
    const parsedIndent =
      ariaLevel && ariaLevel > 0
        ? ariaLevel
        : (parseSafeInt(el.attrs['data-editor-html-indent']) ??
          (listCtx ? Number(extractBlockStyleProps(el).indent) : undefined));
    const indent =
      parsedIndent && parsedIndent > 0
        ? parsedIndent
        : listCtx
          ? listCtx.depth
          : listType
            ? 1
            : undefined;
    const listId = listCtx
      ? resolveListId(rawId, listCtx.fallbackId)
      : rawId
        ? resolveListId(rawId, nextListId())
        : undefined;
    const olStart =
      listCtx && !rawId && listCtx.isFirst && listEl?.tag === 'ol'
        ? parseSafeInt(listEl.attrs.start)
        : undefined;
    const listStart =
      parseSafeInt(el.attrs['data-editor-html-list-start']) ??
      (olStart !== 1 ? olStart : undefined);
    const listRestart = parseSafeInt(el.attrs['data-editor-html-list-restart']);
    const listLevels = parseListLevels(
      el.attrs['data-editor-html-list-levels'] ??
        (listEl && listEl.attrs['data-editor-html-list-id'] === rawId
          ? listEl.attrs['data-editor-html-list-levels']
          : undefined)
    );
    const rawStyle = el.attrs['data-editor-html-list-style'];
    const cssStyle =
      listCtx && !hasMarkers && !rawStyle
        ? (
            parseStyleDeclarations(el.attrs.style)['list-style-type'] ??
            parseStyleDeclarations(listEl?.attrs.style)['list-style-type']
          )
            ?.trim()
            .toLowerCase()
        : undefined;
    const css =
      cssStyle &&
      cssStyle !== 'none' &&
      !(listType === 'bulleted' && cssStyle === 'disc') &&
      !(listType === 'numbered' && cssStyle === 'decimal')
        ? cssStyle
        : undefined;
    const listStyle =
      listType !== 'task'
        ? rawStyle || css
        : rawStyle === 'no-strikethrough'
          ? rawStyle
          : undefined;
    const out: Record<string, unknown> = {
      ...(checked !== undefined ? { checked } : {}),
      ...(indent !== undefined ? { indent } : {}),
      ...(listId !== undefined ? { listId } : {}),
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      ...(listType !== undefined ? { listType } : {}),
    };
    return listCtx || Object.keys(out).length ? out : null;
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
    const out: ElementNode[] = [];
    const fallbackId = inheritedListId ?? nextListId();
    let liIndex = 0;
    const listChildren: readonly HtmlAstNode[] = listEl.children.some(
      (c) => c.kind === 'element' && ['li', 'ol', 'ul'].includes(c.tag)
    )
      ? listEl.children
      : [{ ...listEl, tag: 'li' }];

    for (const child of listChildren) {
      if (child.kind !== 'element') continue;
      if (child.tag === 'ul' || child.tag === 'ol') {
        out.push(
          ...decodeListContainer(child, depth + 1, hostBase, fallbackId)
        );
        continue;
      }
      if (child.tag !== 'li') continue;

      stripLiCheckbox(listEl.tag, child);
      const listProps =
        extractListAttrs(child, {
          depth,
          fallbackId,
          isFirst: liIndex === 0,
          listEl,
        }) ?? {};
      liIndex += 1;
      const liStyleProps = extractBlockStyleProps(child, false);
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
          (ch) =>
            !(ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol'))
        );
        const children = decodeInline(
          inlineNodes,
          {},
          hostBase.inCodeBlock === true,
          Number(hostBase.extra?.level) || 0
        );
        out.push({
          ...hostBase.extra,
          ...liStyleProps,
          ...listProps,
          children: children.length ? children : [{ text: '' }],
          type: hostBase.type,
        });
        for (const ch of child.children) {
          if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
            out.push(...nestedOf(ch));
          }
        }
        continue;
      }

      const hasBlockChildren = child.children.some(
        (ch) =>
          ch.kind === 'element' &&
          ch.tag !== 'ul' &&
          ch.tag !== 'ol' &&
          (!isInlineAst(ch) || hasBlockDescendant(ch))
      );
      const entries: Array<
        | { block: ElementNode; kind: 'direct' }
        | { blocks: readonly ElementNode[]; kind: 'nested' }
      > = [];
      let inlineRun: HtmlAstNode[] = [];
      const flushLi = () => {
        if (!inlineRun.length) return;
        for (let last = inlineRun.at(-1); last; last = inlineRun.at(-1)) {
          if (!isWsAst(last) || preformatted.has(last)) break;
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
        if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
          flushLi();
          entries.push({ blocks: nestedOf(ch), kind: 'nested' });
          continue;
        }
        if (
          ch.kind === 'element' &&
          ch.tag === 'br' &&
          ch.attrs.class === 'Apple-interchange-newline'
        ) {
          continue;
        }
        if (
          !inlineRun.length &&
          hasBlockChildren &&
          ch.kind === 'element' &&
          ch.tag === 'br'
        ) {
          flushLi();
          entries.push({
            block: { children: [{ text: '' }], type: 'paragraph' },
            kind: 'direct',
          });
          continue;
        }
        if (
          ch.kind === 'element' &&
          (!isInlineAst(ch) || hasBlockDescendant(ch))
        ) {
          flushLi();
          const wrapped = findSingleListWrapper(ch.children);
          if (
            wrapped &&
            !schemaNodes.has(ch.tag) &&
            !['blockquote', 'p', 'pre'].includes(ch.tag)
          ) {
            entries.push({ blocks: nestedOf(wrapped), kind: 'nested' });
            continue;
          }
          const marks = decodeMatchedMarkCodecs(ch);
          for (const d of decodeBlocks([ch])) {
            if (!isElementNode(d)) continue;
            const block = editor.state.schema.isInline(d.type)
              ? { children: [{ text: '' }, d, { text: '' }], type: 'paragraph' }
              : d;
            entries.push({
              block: marks ? withMarks(block, marks) : block,
              kind: 'direct',
            });
          }
          continue;
        }
        inlineRun.push(ch);
      }
      flushLi();

      let emittedFirst = false;
      if (!entries.some((e) => e.kind === 'direct')) {
        out.push({
          ...liStyleProps,
          ...listProps,
          children: [{ text: '' }],
          type: 'paragraph',
        });
        emittedFirst = true;
      }
      for (const entry of entries) {
        if (entry.kind === 'nested') {
          out.push(...entry.blocks);
          continue;
        }
        let block = withMarks(
          entry.block,
          applyInlineMarks({}, child.attrs.style)
        );
        if (!emittedFirst) {
          emittedFirst = true;
          if (!listTargets.has(block.type)) {
            if (block.type === 'heading' && listTargets.has('paragraph')) {
              loss(
                'replaced',
                `h${num(block.level, 1)}`,
                'The list cannot hold a heading. Its text was preserved in a paragraph.'
              );
              block = { children: block.children, type: 'paragraph' };
            } else {
              if (block.type !== 'details' || listEl.attrs.class !== 'toggle') {
                loss(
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
          if (!continuationTargets.has(block.type)) delete props.indent;
          out.push({ ...liStyleProps, ...block, ...props });
          continue;
        }
        if (!continuationTargets.has(block.type)) {
          for (const key of Object.keys(liStyleProps)) {
            loss('dropped', 'li', `Omitted "${key}" on "${block.type}".`, key);
          }
          out.push(block);
        } else if (!Number.isSafeInteger(liIndent + 1)) {
          loss(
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

  const decodeViaBaseHtml = (
    node: HtmlAstElement,
    extraProps?: Record<string, unknown> | null
  ): Descendant[] | null => {
    const parsed = baseHtmlApi?.parseDocument?.(
      serializeAst([node], Boolean(extraProps)),
      parseOptions
    );
    if (!parsed) return null;
    if (parsed.diagnostics?.length) diagnostics.push(...parsed.diagnostics);
    const items = attachFigureImageDimensions(
      node,
      parsed.ok && parsed.document
        ? adaptFallback(parsed.document.children)
        : []
    );
    return extraProps && Object.keys(extraProps).length
      ? items.map((c, i) =>
          i === 0 && isElementNode(c) ? { ...extraProps, ...c } : c
        )
      : items;
  };

  const decodeElementCodec = (
    node: HtmlAstElement,
    blockListProps: Record<string, unknown> | null
  ): Descendant[] | null => {
    if (!elementCodecs.length) return null;
    const styleMap = parseStyleDeclarations(node.attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    for (const [elType, codec] of elementCodecs) {
      if (!matchesCodec(codec, node.tag, node.attrs, styleMap)) continue;
      if (
        !codec.createsElement &&
        node.tag !== 'math' &&
        !node.children.some(hasSpecialSubtree)
      ) {
        const delegated = decodeViaBaseHtml(node, blockListProps);
        if (delegated) return delegated;
      }
      const claimed = new Set<string>();
      const preserve = (...keys: string[]) => {
        for (const key of keys) claimed.add(key);
      };
      const decoded = invokeCodec(
        codec,
        (synthEl ??= createSyntheticEl(node.tag, node.attrs, styleMap)),
        node.tag,
        preserve
      );
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        continue;
      }
      const rec = decoded as Record<string, unknown>;
      if (!codec.createsElement) {
        const inner = Array.isArray(rec.children)
          ? (rec.children as Descendant[])
          : hasBlockDescendant(node)
            ? decodeBlocks(node.children)
            : decodeInline(node.children, {});
        return [
          {
            ...rec,
            ...blockListProps,
            children: inner.length ? inner : [{ text: '' }],
            type: typeof rec.type === 'string' && rec.type ? rec.type : elType,
          },
        ];
      }
      const props = extractBlockStyleProps(node);
      if (props.indent) claimed.add('data-editor-html-indent');
      const blocks = decodeBlocks(node.children).filter(isElementNode);
      const first = blocks[0];
      const useFirst =
        !Array.isArray(rec.children) &&
        first?.type === 'paragraph' &&
        !Object.keys(rec).some((key) => Object.hasOwn(first, key));
      const res: Descendant[] = [
        {
          ...(useFirst ? first : {}),
          ...props,
          ...rec,
          children: Array.isArray(rec.children)
            ? rec.children
            : useFirst
              ? first.children
              : [{ text: '' }],
          type: 'paragraph',
        },
      ];
      for (const block of blocks.slice(useFirst ? 1 : 0)) {
        const contClaims = new Set<string>();
        const extra = codec.continuation?.({
          block,
          preserve: (...keys) => {
            for (const key of keys) contClaims.add(key);
          },
        });
        if (extra && continuationTargets.has(block.type)) {
          preserve(...contClaims);
          res.push({ ...extra, ...block });
        } else res.push(block);
      }
      for (const key of Object.keys(node.attrs)) {
        if (key.startsWith('data-editor-html-') && !claimed.has(key)) {
          loss(
            'dropped',
            node.tag,
            `No HTML mapping represents attribute "${key}" on <${node.tag}>; it was omitted.`,
            key
          );
        }
      }
      return res;
    }
    return null;
  };

  const decodeBlocks = (nodes: readonly HtmlAstNode[]): Descendant[] => {
    const out: Descendant[] = [];
    let inlineRun: HtmlAstNode[] = [];
    const flushInline = () => {
      if (inlineRun.length && !inlineRun.every(isWsOnlyAst)) {
        const decoded = decodeInline(inlineRun, {});
        if (decoded.length) out.push({ children: decoded, type: 'paragraph' });
      }
      inlineRun = [];
    };

    for (const node of nodes) {
      if (node.kind === 'text') {
        inlineRun.push(node);
        continue;
      }
      const { tag } = node;
      if (isInlineCore(node) && tag !== 'img' && !hasBlockDescendant(node)) {
        inlineRun.push(node);
        continue;
      }
      flushInline();
      if (tag === 'colgroup' || tag === 'col') continue;

      const blockListProps =
        tag !== 'ul' && tag !== 'ol' && tag !== 'li'
          ? extractListAttrs(node)
          : null;
      const fromCodec = decodeElementCodec(node, blockListProps);
      if (fromCodec) {
        out.push(...fromCodec);
        continue;
      }

      if (
        DELEGABLE_BLOCK_TAGS.has(tag) &&
        !node.children.some(hasSpecialSubtree)
      ) {
        const extra =
          tag === 'table'
            ? blockListProps && listTargets.has('table')
              ? blockListProps
              : null
            : blockListProps;
        const delegated = decodeViaBaseHtml(node, extra);
        if (delegated) {
          out.push(...delegated);
          continue;
        }
      }
      if (tag === 'details' && schemaNodes.has('details')) {
        const summary = node.children.find(
          (c) => c.kind === 'element' && c.tag === 'summary'
        );
        const title =
          summary?.kind === 'element' ? decodeInline(summary.children, {}) : [];
        out.push({
          children: [
            {
              children: title.length ? title : [{ text: '' }],
              type: 'summary',
            },
            ...decodeBlocks(node.children.filter((c) => c !== summary)),
          ],
          type: 'details',
        });
        continue;
      }
      if (tag === 'li') {
        const style = parseStyleDeclarations(node.attrs.style)[
          'list-style-type'
        ];
        out.push(
          ...decodeListContainer(
            {
              attrs: {},
              children: [node],
              kind: 'element',
              tag: NUMBERED_ONLY_LIST_STYLES.has(style) ? 'ol' : 'ul',
            },
            1
          )
        );
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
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
            resolveMarker?.(out, prev)?.ordinal === num(first.listStart) - 1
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
        continue;
      }
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const styleProps = extractBlockStyleProps(
          node,
          blockListProps?.indent === undefined
        );
        const hostBase = useHeadingLevel
          ? { extra: { ...styleProps, level }, type: 'heading' }
          : { extra: styleProps, type: tag };
        const wrappedList = findSingleListWrapper(node.children);
        out.push(
          ...(wrappedList
            ? decodeListContainer(wrappedList, 1, hostBase)
            : splitInlineIntoBlocks(
                decodeInline(
                  node.children,
                  {},
                  false,
                  useHeadingLevel ? level : -1
                ),
                hostBase.type,
                { ...hostBase.extra, ...blockListProps },
                true
              ))
        );
        continue;
      }
      if (tag === 'pre') {
        const firstCode = node.children.find(
          (c): c is HtmlAstElement => c.kind === 'element' && c.tag === 'code'
        );
        const preListProps =
          blockListProps ?? (firstCode ? extractListAttrs(firstCode) : null);
        const language = node.attrs['data-editor-html-language'] || undefined;
        const trailingNewlines = parseSafeInt(
          node.attrs['data-editor-html-code-trailing-newlines']
        );
        const wrappedList = findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(
            ...decodeListContainer(wrappedList, 1, {
              ...(language ? { extra: { language } } : {}),
              inCodeBlock: true,
              type: 'codeBlock',
            })
          );
        } else {
          const rawChildren: Descendant[] = [
            { text: collectCodeBlockText(node.children) },
          ];
          const children =
            trailingNewlines && trailingNewlines > 0
              ? ensureTrailingCodeNewlines(rawChildren, trailingNewlines)
              : rawChildren;
          out.push({
            ...preListProps,
            children: children.length ? children : [{ text: '' }],
            ...(language ? { language } : {}),
            type: 'codeBlock',
          });
        }
        continue;
      }
      if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children: inner.length
            ? inner
            : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
        continue;
      }
      if (tag === 'table') {
        const decodedTable = decodeHtmlTable(node, (cellChildren, cell) => {
          const cellMarks = cell?.attrs.style
            ? applyInlineMarks({}, cell.attrs.style)
            : {};
          const blocks = decodeBlocks(cellChildren);
          return Object.keys(cellMarks).length
            ? blocks.map((b) =>
                isElementNode(b) && b.type === 'paragraph'
                  ? withMarks(b, cellMarks)
                  : b
              )
            : blocks;
        });
        out.push({
          ...(blockListProps && listTargets.has('table') ? blockListProps : {}),
          ...decodedTable,
          children: useTableRow
            ? decodedTable.children
            : decodedTable.children.map((row) =>
                isElementNode(row)
                  ? {
                      ...row,
                      children: useTableCell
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
        });
        continue;
      }
      if (CONTAINER_TAGS.has(tag)) {
        if (tag === 'p') {
          const wrappedList = findSingleListWrapper(node.children);
          if (wrappedList) {
            out.push(
              ...decodeListContainer(wrappedList, 1, { type: 'paragraph' })
            );
            continue;
          }
          const pCss = parseStyleDeclarations(node.attrs.style);
          if (
            knownMarkKeys.has('codeBlock') &&
            (/(?:^|\s)SourceCode(?:\s|$)/i.test(node.attrs.class ?? '') ||
              /consolas/i.test(pCss['font-family'] ?? ''))
          ) {
            out.push({
              ...(blockListProps && listTargets.has('codeBlock')
                ? blockListProps
                : {}),
              children: [{ text: collectCodeBlockText(node.children) }],
              type: 'codeBlock',
            });
            continue;
          }
        }
        if (
          node.children.some(
            (c) =>
              c.kind === 'element' &&
              (!isInlineCore(c) || hasBlockDescendant(c))
          )
        ) {
          for (const key of Object.keys(node.attrs)) {
            if (key.startsWith('data-editor-html-') && !blockListProps) {
              loss(
                'dropped',
                tag,
                `No HTML mapping represents attribute "${key}" on <${tag}>; it was omitted.`,
                key
              );
            }
          }
          out.push(...decodeBlocks(node.children));
        } else {
          const blockStyleProps =
            tag === 'p' || tag === 'div'
              ? extractBlockStyleProps(
                  node,
                  blockListProps?.indent === undefined
                )
              : {};
          const mergedProps =
            Object.keys(blockStyleProps).length || blockListProps
              ? { ...blockStyleProps, ...blockListProps }
              : null;
          const pMarks =
            tag === 'p' && node.attrs.style
              ? applyInlineMarks({}, node.attrs.style)
              : {};
          out.push(
            ...splitInlineIntoBlocks(
              decodeInline(node.children, pMarks),
              'paragraph',
              mergedProps,
              tag === 'p' || blockListProps !== null,
              node.children.some((n) => preformatted.has(n))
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
  return decoded.length
    ? decoded
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};

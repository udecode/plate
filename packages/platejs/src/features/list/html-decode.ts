import {
  decodeHtmlEntities,
  type ElementNode,
  sanitizeUrl,
  type Descendant,
  isTextNode,
  getPlainText,
  type Editor,
  isElementNode,
  compileHtmlToNodes,
  sameValue,
} from '../../core';
import { parseHtml as _parseHtmlWithCodecs } from '../../html';
import { htmlInlineMarks } from '../../html/html-inline-style';
import {
  scanHtmlTokens,
  parseHtmlAttrs,
  VOID_HTML_TAGS,
  RAW_SKIP_HTML_TAGS,
} from '../../html/html-scan';
import { parseInlineCssDeclarations } from '../../interchange/css-safety';
import { indentTargetTypes } from './indent-commands';
import { resolveIndentOptions, num } from './indent-options';
import {
  type ResolvedListLevels,
  isPlainListLevels,
  NUMBERED_ONLY_LIST_STYLES,
} from './markers';
import { readListMarker } from './numbering';

let parsedHtmlListIdSeq = 0;

type HtmlAstNode =
  | { readonly kind: 'text'; text: string }
  | {
      readonly attrs: Record<string, string>;
      children: HtmlAstNode[];
      readonly kind: 'element';
      readonly tag: string;
    };

const HTML_MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

const parseHtmlToAst = (html: string): HtmlAstNode[] => {
  const root: HtmlAstNode & { kind: 'element' } = {
    attrs: {},
    children: [],
    kind: 'element',
    tag: '__root__',
  };
  const stack: Array<HtmlAstNode & { kind: 'element' }> = [root];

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
      if (
        (tag === 'p' && stack.at(-1)?.tag === 'p') ||
        (tag === 'li' && stack.at(-1)?.tag === 'li') ||
        ((tag === 'td' || tag === 'th') &&
          (stack.at(-1)?.tag === 'td' || stack.at(-1)?.tag === 'th')) ||
        (tag === 'tr' && stack.at(-1)?.tag === 'tr')
      ) {
        stack.pop();
      }
      const el: HtmlAstNode & { kind: 'element' } = {
        attrs: rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {},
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
      if (text.length === 0) return;
      stack.at(-1)?.children.push({ kind: 'text', text });
    },
    skipRawTags: AST_SKIP_RAW_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return root.children;
};

const AST_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter(
    (t) => !['iframe', 'math', 'noscript'].includes(t)
  )
);

const SAFE_HTML_LINK_TARGETS: ReadonlySet<string> = new Set([
  '_blank',
  '_parent',
  '_self',
  '_top',
]);

export interface BaseHtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly createsElement?: boolean;
  readonly prepareDocument?: unknown;
  readonly continuation?: (ctx: {
    block: ElementNode;
    preserve: (...keys: string[]) => void;
  }) => Record<string, unknown> | undefined;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly tag?: string;
}

const parseHtmlStyleDeclarations = (
  style: string | undefined
): Record<string, string> => {
  const map: Record<string, string> = {};
  if (!style) return map;
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) map[prop] = val;
  }
  return map;
};

const parseCssPxNumber = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/i.exec(trimmed);
  if (pxMatch) {
    const n = Number(pxMatch[1]);
    return Number.isFinite(n) ? n : undefined;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

const parseCssWidthValue = (
  raw: string | undefined
): number | string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const px = parseCssPxNumber(trimmed);
  if (px !== undefined && px > 0) return px;
  if (/^\d+(?:\.\d+)?(?:%|em|rem|vw|vh)$/i.test(trimmed)) return trimmed;
  return undefined;
};

const parseSafePositiveNumber = (
  raw: string | undefined
): number | undefined => {
  if (!raw || !raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const createSyntheticHtmlAstElement = (
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): Record<string, unknown> => {
  const styleProxy: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    styleProxy[k] = v;
    const camel = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    styleProxy[camel] = v;
  }
  return {
    attributes: attrs,
    className: attrs.class ?? '',
    dataset: Object.fromEntries(
      Object.entries(attrs)
        .filter(([key]) => key.startsWith('data-'))
        .map(([key, v]) => [
          key
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase()),
          v,
        ])
    ),
    getAttribute: (name: string) => {
      const lower = name.toLowerCase();
      return Object.hasOwn(attrs, lower) ? attrs[lower] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: tag.toUpperCase(),
    style: styleProxy,
    tagName: tag.toUpperCase(),
  };
};

const matchesHtmlCodecRule = (
  rule: Record<string, unknown>,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (
    typeof rule.className === 'string' &&
    !attrs.class?.split(/\s+/).includes(rule.className)
  ) {
    return false;
  }
  if (typeof rule.tag === 'string' && rule.tag.toLowerCase() !== tag) {
    return false;
  }
  if (
    Array.isArray(rule.tags) &&
    !rule.tags.some((t) => typeof t === 'string' && t.toLowerCase() === tag)
  ) {
    return false;
  }
  if (
    Array.isArray(rule.nodeNames) &&
    !rule.nodeNames.some(
      (n) => typeof n === 'string' && n.toLowerCase() === tag
    )
  ) {
    return false;
  }
  if (
    rule.attributes &&
    typeof rule.attributes === 'object' &&
    !Array.isArray(rule.attributes)
  ) {
    for (const [attrKey, expected] of Object.entries(
      rule.attributes as Record<string, unknown>
    )) {
      const lower = attrKey.toLowerCase();
      const has = Object.hasOwn(attrs, lower);
      if (expected === true) {
        if (!has) return false;
      } else if (expected === false) {
        if (has) return false;
      } else if (typeof expected === 'string') {
        if (!has || attrs[lower] !== expected) return false;
      } else if (expected instanceof RegExp) {
        if (!has || !expected.test(attrs[lower])) return false;
      } else if (
        Array.isArray(expected) &&
        (!has || !expected.includes(attrs[lower]))
      ) {
        return false;
      }
    }
  }
  const styleRule = rule.styles ?? rule.style;
  if (styleRule && typeof styleRule === 'object' && !Array.isArray(styleRule)) {
    for (const [propKey, expected] of Object.entries(
      styleRule as Record<string, unknown>
    )) {
      const cssProp = propKey
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      const val = styleMap[cssProp];
      if (expected === true) {
        if (!val) return false;
      } else if (expected === false) {
        if (val) return false;
      } else if (typeof expected === 'string') {
        if (val !== expected) return false;
      } else if (expected instanceof RegExp && (!val || !expected.test(val))) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length > 0) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    for (const cls of rule.classes) {
      if (typeof cls === 'string' && !classSet.has(cls)) return false;
    }
  }
  return true;
};

const matchesBaseHtmlCodec = (
  codec: BaseHtmlCodecDescriptor,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (Array.isArray(codec.match)) {
    return codec.match.some(
      (rule) =>
        Boolean(rule) &&
        typeof rule === 'object' &&
        matchesHtmlCodecRule(rule, tag, attrs, styleMap)
    );
  }
  if (codec.match && typeof codec.match === 'object') {
    return matchesHtmlCodecRule(
      codec.match as Record<string, unknown>,
      tag,
      attrs,
      styleMap
    );
  }
  if (typeof codec.tag === 'string') {
    return codec.tag.toLowerCase() === tag;
  }
  return false;
};

const sanitizeImageHtmlSrc = (raw: string | undefined): string | null => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  return (
    sanitizeUrl(trimmed) ??
    (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(trimmed)
      ? trimmed
      : null)
  );
};

const findFirstAstElementByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string
): (HtmlAstNode & { kind: 'element' }) | null => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) return n;
    const nested = findFirstAstElementByTag(n.children, tag);
    if (nested) return nested;
  }
  return null;
};

const collectAstElementsByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string,
  out: Array<HtmlAstNode & { kind: 'element' }> = []
): Array<HtmlAstNode & { kind: 'element' }> => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) out.push(n);
    collectAstElementsByTag(n.children, tag, out);
  }
  return out;
};

const ensureTrailingCodeNewlines = (
  children: Descendant[],
  expectedTrailing: number
): Descendant[] => {
  if (expectedTrailing <= 0) return children;
  const fullText = children
    .map((c) => (isTextNode(c) ? c.text : getPlainText([c])))
    .join('');
  let actual = 0;
  for (let i = fullText.length - 1; i >= 0 && fullText[i] === '\n'; i -= 1) {
    actual += 1;
  }
  const missing = expectedTrailing - actual;
  if (missing <= 0) return children;
  const pad = '\n'.repeat(missing);
  const last = children.at(-1);
  if (last && isTextNode(last)) {
    const next = children.slice();
    next[next.length - 1] = { ...last, text: last.text + pad };
    return next;
  }
  return [...children, { text: pad }];
};

const isWhitespaceAst = (n: HtmlAstNode): boolean =>
  n.kind === 'text' && /^\s+$/.test(n.text);

const isTodoCheckboxAst = (n: HtmlAstNode): boolean => {
  if (n.kind !== 'element') return false;
  if (n.tag === 'button' && n.attrs.role === 'checkbox') return true;
  if (n.tag === 'input' && n.attrs.type === 'checkbox') return true;
  if (n.tag === 'div' || n.tag === 'span') {
    const nonWs = n.children.filter((c) => !isWhitespaceAst(c));
    return nonWs.length === 1 && isTodoCheckboxAst(nonWs[0]);
  }
  return false;
};

const parseSafeIntAttr = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
};

export type ListHtmlDiagnostic = {
  action: 'dropped' | 'replaced' | 'unwrapped';
  code: 'html-unsupported-content';
  kind: 'attribute' | 'element';
  message: string;
  severity: 'warning' | 'error';
  source: { kind: 'tree'; tag: string; attribute?: string };
};
export const decodeListAwareHtml = (
  html: string,
  editor: Editor,
  parseOptions?: Record<string, unknown>,
  diagnostics: ListHtmlDiagnostic[] = []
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
  const listOptions = editor.kit.pluginsByKey.get('list')?.options ?? {};
  const listTargets = new Set(indentTargetTypes(listOptions));
  const indentOptions = editor.kit.pluginsByKey.get('indent')?.options ?? {};
  const continuationTargets = new Set(
    indentTargetTypes(indentOptions.targetPlugins ? indentOptions : listOptions)
  );
  if (!Array.isArray(listOptions.targetPlugins)) listTargets.add('image');

  const schemaNodes = editor.kit.schema.nodes;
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
          level: Number(node.type.slice(1)),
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

  const htmlCodecs = editor.kit.codecs.get('html');
  const knownMarkKeys = new Set<string>(editor.kit.pluginsByKey.keys());
  const markCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  if (htmlCodecs) {
    for (const [k, raw] of htmlCodecs) {
      knownMarkKeys.add(k);
      if (!raw || typeof raw !== 'object') continue;
      const desc = raw as BaseHtmlCodecDescriptor;
      if (
        typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function'
      ) {
        continue;
      }
      if (desc.__isMark && !desc.createsElement) {
        markCodecs.push([desc.__key ?? k, desc]);
      } else {
        elementCodecs.push([desc.__key ?? k, desc]);
      }
    }
  }

  if (
    !html ||
    (!html.includes('<ul') &&
      !html.includes('<ol') &&
      !html.includes('<li') &&
      !html.includes('<table') &&
      !html.includes('data-editor-html-list-') &&
      !html.includes('data-editor-html-indent') &&
      !html.includes('data-editor-html-checked') &&
      !html.includes('data-editor-html-media-') &&
      !html.includes('data-editor-html-language') &&
      !html.includes('data-editor-html-code-trailing-newlines') &&
      !html.includes('data-indent') &&
      !html.includes('text-align') &&
      !html.includes('line-height') &&
      !html.includes('margin-') &&
      !html.includes('text-indent') &&
      !html.includes('editor-image') &&
      !html.includes('editor-media-embed') &&
      !html.includes('<colgroup') &&
      !html.includes('<figure'))
  ) {
    const editorPlugins = editor.kit.pluginsOrdered.map((entry) => {
      let pluginState: unknown;
      try {
        const pluginLookup = (
          editor as {
            readonly plugin?: (handle: unknown) => {
              readonly store?: { readonly get?: () => unknown };
            };
          }
        ).plugin;
        pluginState = pluginLookup?.(entry.handle)?.store?.get?.();
      } catch {
        pluginState = undefined;
      }
      return {
        handle: entry.handle,
        options: entry.options,
        ...(pluginState !== undefined ? { pluginState } : {}),
      };
    });
    const parsed = _parseHtmlWithCodecs(html, {
      ...parseOptions,
      plugins: editorPlugins,
    });
    if (parsed.ok) {
      return adaptFallback(parsed.document.children);
    }
    return adaptFallback(
      compileHtmlToNodes(html, { htmlCodecs, knownMarkKeys })
    );
  }

  const hasAlignPlugin =
    knownMarkKeys.has('textAlign') || knownMarkKeys.has('align');
  const hasLineHeightPlugin = knownMarkKeys.has('lineHeight');
  const hasIndentPlugin = knownMarkKeys.has('indent');
  const {
    offset: indentOffset,
    unit: indentUnit,
    indentMax,
  } = resolveIndentOptions(editor.kit.pluginsByKey.get('indent')?.options);
  const cssLength = (value?: string) => {
    const m = value?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    if (!m) return 0;
    const px: Record<string, number> = {
      px: 1,
      em: 16,
      rem: 16,
      pt: 96 / 72,
      in: 96,
      cm: 96 / 2.54,
      mm: 96 / 25.4,
    };
    const amount =
      (Number(m[1]) * (px[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
      (px[indentUnit] ?? 1);
    return Number.isFinite(amount) ? amount : 0;
  };
  const validTextAligns = new Set([
    'center',
    'end',
    'justify',
    'left',
    'right',
    'start',
  ]);
  const extractBlockStyleProps = (
    el: HtmlAstNode & { kind: 'element' },
    includeIndent = true
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const styleMap = parseHtmlStyleDeclarations(el.attrs.style);
    if (hasAlignPlugin) {
      const rawAlign = styleMap['text-align']?.trim().toLowerCase();
      if (rawAlign && validTextAligns.has(rawAlign)) {
        out.textAlign = rawAlign;
      }
    }
    if (hasLineHeightPlugin) {
      const rawLh = styleMap['line-height']?.trim();
      if (rawLh && /^\d+(?:\.\d+)?$/.test(rawLh)) {
        const parsedLh = Number(rawLh);
        if (Number.isFinite(parsedLh) && parsedLh > 0) {
          out.lineHeight = parsedLh;
        }
      }
    }
    if (includeIndent && hasIndentPlugin) {
      const rtl = el.attrs.dir?.toLowerCase() === 'rtl';
      const margin =
        cssLength(styleMap['margin-inline-start']) ||
        cssLength(styleMap[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLength(styleMap['margin-inline-end']) ||
        cssLength(styleMap[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLength(styleMap['text-indent']);
      const start = Number(el.attrs['data-editor-html-indent-start']);
      const level =
        parseSafeIntAttr(
          el.attrs['data-editor-html-indent'] ?? el.attrs['data-indent']
        ) ?? Math.round(margin / indentOffset);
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
        const space = parseHtmlStyleDeclarations(node.attrs.style)[
          'white-space'
        ];
        inheritStyles(
          node.children,
          node.attrs.dir,
          space ? space.startsWith('pre') : pre
        );
      } else if (pre) preformatted.add(node);
    }
  };
  inheritStyles(ast);
  const remappedListIds = new Map<string, string>();
  const resolveListId = (
    rawId: string | undefined,
    fallbackId: string
  ): string => {
    if (typeof rawId === 'string' && rawId.length > 0) {
      let mapped = remappedListIds.get(rawId);
      if (!mapped) {
        parsedHtmlListIdSeq += 1;
        mapped = `list_${parsedHtmlListIdSeq}`;
        remappedListIds.set(rawId, mapped);
      }
      return mapped;
    }
    return fallbackId;
  };

  const docs = /id=["']docs-internal-guid/i.test(html);
  const applyInlineStyleMarks = (
    base: Record<string, unknown>,
    style?: string,
    heading = 0
  ) =>
    htmlInlineMarks(
      base,
      'span',
      undefined,
      parseInlineCssDeclarations(style ?? '').styles,
      knownMarkKeys,
      { docs, heading, clipboard: true }
    ).marks;

  const decodeMatchedMarkCodecs = (
    n: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> | null => {
    if (markCodecs.length === 0) return null;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    let decodedMarks: Record<string, unknown> | null = null;
    for (const [markKey, codec] of markCodecs) {
      if (!matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)) continue;
      synthEl ??= createSyntheticHtmlAstElement(n.tag, n.attrs, styleMap);
      let decoded: unknown;
      try {
        decoded = codec.decode
          ? codec.decode({
              element: synthEl,
              html,
              tag: n.tag,
              preserve: () => undefined,
            })
          : codec.deserialize?.(synthEl, { html, tag: n.tag });
      } catch {
        decoded = undefined;
      }
      if (decoded !== undefined && decoded !== null && decoded !== false) {
        decodedMarks ??= {};
        decodedMarks[markKey] = decoded;
      }
    }
    return decodedMarks;
  };

  const matchesAnyMarkCodec = (
    n: HtmlAstNode & { kind: 'element' }
  ): boolean => {
    if (markCodecs.length === 0) return false;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    return markCodecs.some(([, codec]) =>
      matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)
    );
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
        if (text.length > 0) out.push({ ...marks, text });
        continue;
      }
      if (isTodoCheckboxAst(n)) continue;
      if (n.tag === 'iframe') continue;
      if (n.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      const codecMarks = decodeMatchedMarkCodecs(n);
      if (codecMarks) {
        const nextMarks =
          n.tag === 'span'
            ? applyInlineStyleMarks({ ...marks, ...codecMarks }, n.attrs.style)
            : { ...marks, ...codecMarks };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'a') {
        const href = n.attrs.href ? sanitizeUrl(n.attrs.href) : null;
        const safeTarget =
          typeof n.attrs.target === 'string' &&
          SAFE_HTML_LINK_TARGETS.has(n.attrs.target)
            ? n.attrs.target
            : undefined;
        const inner = decodeInline(n.children, marks, inCodeBlock);
        out.push({
          children: inner.length > 0 ? inner : [{ text: '' }],
          ...(safeTarget ? { target: safeTarget } : {}),
          type: 'link',
          ...(href ? { url: href } : {}),
        });
        continue;
      }
      if (n.tag === 'code' && inCodeBlock) {
        out.push(...decodeInline(n.children, marks, true));
        continue;
      }
      if (Object.hasOwn(HTML_MARK_TAGS, n.tag)) {
        const m = HTML_MARK_TAGS[n.tag];
        const nextMarks =
          n.tag === 'b' &&
          n.attrs.style &&
          /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(n.attrs.style)
            ? marks
            : { ...marks, [m]: true as const };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'span') {
        const extra = applyInlineStyleMarks(marks, n.attrs.style, heading);
        out.push(...decodeInline(n.children, extra, inCodeBlock));
        continue;
      }
      if (n.tag === 'img') {
        if (!imageType) continue;
        const src = sanitizeImageHtmlSrc(n.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(n.attrs.width);
          const heightNum = parseSafePositiveNumber(n.attrs.height);
          out.push({
            ...(n.attrs.alt ? { alt: n.attrs.alt } : {}),
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: imageType,
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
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
        sameValue({ ...prev, text: '' }, { ...leaf, text: '' })
      ) {
        merged[merged.length - 1] = { ...prev, text: prev.text + leaf.text };
      } else merged.push(leaf);
    }
    return merged;
  };

  const extractListProps = (
    listEl: HtmlAstNode & { kind: 'element' },
    liEl: HtmlAstNode & { kind: 'element' },
    depth: number,
    isFirstInList: boolean,
    containerFallbackId: string
  ): Record<string, unknown> => {
    const rawListId =
      liEl.attrs['data-editor-html-list-id'] ||
      listEl.attrs['data-editor-html-list-id'] ||
      undefined;
    const listId = resolveListId(rawListId, containerFallbackId);
    const hasEditorMarkers =
      Object.hasOwn(listEl.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-list-type') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-checked') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-indent');

    if (!knownMarkKeys.has('list')) return extractBlockStyleProps(liEl);
    const rawChecked =
      liEl.attrs['data-editor-html-checked'] ?? liEl.attrs['data-checked'];
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawListType = liEl.attrs['data-editor-html-list-type'];
    const listType: 'bulleted' | 'numbered' | 'task' =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : checked !== undefined
          ? 'task'
          : listEl.tag === 'ol'
            ? 'numbered'
            : 'bulleted';
    const ariaLevel = !hasEditorMarkers
      ? parseSafeIntAttr(liEl.attrs['aria-level'])
      : undefined;
    const parsedIndent =
      ariaLevel !== undefined && ariaLevel > 0
        ? ariaLevel
        : (parseSafeIntAttr(liEl.attrs['data-editor-html-indent']) ??
          Number(extractBlockStyleProps(liEl).indent));
    const indent = parsedIndent > 0 ? parsedIndent : depth;
    const explicitStart = parseSafeIntAttr(
      liEl.attrs['data-editor-html-list-start']
    );
    const olStart =
      !rawListId && isFirstInList && listEl.tag === 'ol'
        ? parseSafeIntAttr(listEl.attrs.start)
        : undefined;
    const listStart = explicitStart ?? (olStart !== 1 ? olStart : undefined);
    const listRestart = parseSafeIntAttr(
      liEl.attrs['data-editor-html-list-restart']
    );
    const rawLevels =
      liEl.attrs['data-editor-html-list-levels'] ??
      (listEl.attrs['data-editor-html-list-id'] === rawListId
        ? listEl.attrs['data-editor-html-list-levels']
        : undefined);
    let listLevels: ResolvedListLevels | undefined;
    if (rawLevels) {
      try {
        const parsed = JSON.parse(rawLevels);
        if (isPlainListLevels(parsed)) listLevels = parsed;
      } catch {
        // Ignore invalid listLevels JSON
      }
    }
    const rawStyleAttr = liEl.attrs['data-editor-html-list-style'];
    const liStyleMap = parseHtmlStyleDeclarations(liEl.attrs.style);
    const cssListStyle =
      !hasEditorMarkers && !rawStyleAttr
        ? (
            liStyleMap['list-style-type'] ??
            parseHtmlStyleDeclarations(listEl.attrs.style)['list-style-type']
          )
            ?.trim()
            .toLowerCase()
        : undefined;
    const normalizedCssListStyle =
      cssListStyle &&
      cssListStyle !== 'none' &&
      !(listType === 'bulleted' && cssListStyle === 'disc') &&
      !(listType === 'numbered' && cssListStyle === 'decimal')
        ? cssListStyle
        : undefined;
    const listStyle =
      listType !== 'task'
        ? typeof rawStyleAttr === 'string' && rawStyleAttr.length > 0
          ? rawStyleAttr
          : normalizedCssListStyle
        : rawStyleAttr === 'no-strikethrough'
          ? rawStyleAttr
          : undefined;

    return {
      ...(checked !== undefined ? { checked } : {}),
      indent,
      listId,
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      listType,
    };
  };

  const extractBlockListProps = (
    el: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> | null => {
    const hasListMarkerAttr =
      Object.hasOwn(el.attrs, 'data-editor-html-list-type') ||
      Object.hasOwn(el.attrs, 'data-editor-html-checked') ||
      Object.hasOwn(el.attrs, 'data-editor-html-indent') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-style') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-start') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-restart') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-levels');
    if (!hasListMarkerAttr) return null;

    const rawChecked = el.attrs['data-editor-html-checked'];
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawListType = el.attrs['data-editor-html-list-type'];
    const listType: 'bulleted' | 'numbered' | 'task' | undefined =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : checked !== undefined
          ? 'task'
          : undefined;
    const parsedIndent = parseSafeIntAttr(el.attrs['data-editor-html-indent']);
    const indent =
      parsedIndent !== undefined && parsedIndent > 0
        ? parsedIndent
        : listType !== undefined
          ? 1
          : undefined;
    const rawListId = el.attrs['data-editor-html-list-id'];
    let listId: string | undefined;
    if (typeof rawListId === 'string' && rawListId.length > 0) {
      parsedHtmlListIdSeq += 1;
      listId = resolveListId(rawListId, `list_${parsedHtmlListIdSeq}`);
    }
    const listStart = parseSafeIntAttr(el.attrs['data-editor-html-list-start']);
    const listRestart = parseSafeIntAttr(
      el.attrs['data-editor-html-list-restart']
    );
    const rawLevels = el.attrs['data-editor-html-list-levels'];
    let listLevels: ResolvedListLevels | undefined;
    if (rawLevels) {
      try {
        const parsed = JSON.parse(rawLevels);
        if (isPlainListLevels(parsed)) listLevels = parsed;
      } catch {
        // Ignore invalid listLevels JSON
      }
    }
    const rawStyleAttr = el.attrs['data-editor-html-list-style'];
    const listStyle =
      listType !== 'task' &&
      typeof rawStyleAttr === 'string' &&
      rawStyleAttr.length > 0
        ? rawStyleAttr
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
    return Object.keys(out).length > 0 ? out : null;
  };

  const decodeFigureBlock = (
    node: HtmlAstNode & { kind: 'element' }
  ): ElementNode | null => {
    const classSet = new Set(
      (node.attrs.class ?? '').split(/\s+/).filter(Boolean)
    );
    const figStyle = parseHtmlStyleDeclarations(node.attrs.style);
    const figWidth = parseCssWidthValue(figStyle.width);
    const captionEl = findFirstAstElementByTag(node.children, 'figcaption');
    const captionChildren = captionEl
      ? decodeInline(captionEl.children, {})
      : [];
    if (imageType && classSet.has('editor-image')) {
      const imgEl = findFirstAstElementByTag(node.children, 'img');
      const src = sanitizeImageHtmlSrc(imgEl?.attrs.src);
      if (src && imgEl) {
        const naturalWidth = parseSafePositiveNumber(imgEl.attrs.width);
        const naturalHeight = parseSafePositiveNumber(imgEl.attrs.height);
        return {
          ...(imgEl.attrs.alt ? { alt: imgEl.attrs.alt } : {}),
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(naturalHeight !== undefined ? { naturalHeight } : {}),
          ...(naturalWidth !== undefined ? { naturalWidth } : {}),
          type: imageType,
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    if (classSet.has('editor-media-embed')) {
      const iframeEl = findFirstAstElementByTag(node.children, 'iframe');
      const src = iframeEl?.attrs.src ? sanitizeUrl(iframeEl.attrs.src) : null;
      if (src) {
        const provider = node.attrs['data-editor-html-media-provider'];
        const rawSourceUrl = node.attrs['data-editor-html-media-source-url'];
        const sourceUrl = rawSourceUrl ? sanitizeUrl(rawSourceUrl) : null;
        return {
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(provider ? { provider } : {}),
          ...(sourceUrl ? { sourceUrl } : {}),
          type: 'mediaEmbed',
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    return null;
  };

  const findSingleListWrapper = (
    nodes: readonly HtmlAstNode[]
  ): (HtmlAstNode & { kind: 'element' }) | null => {
    const nonWs = nodes.filter((c) => !isWhitespaceAst(c));
    if (nonWs.length !== 1) return null;
    const only = nonWs[0];
    if (only.kind !== 'element') return null;
    if (only.tag === 'ul' || only.tag === 'ol') return only;
    if (only.tag === 'code') return findSingleListWrapper(only.children);
    return null;
  };

  const isBlockDecodedChild = (child: Descendant): child is ElementNode =>
    isElementNode(child) && child.type !== 'link' && child.type !== 'a';

  const splitInlineIntoBlocks = (
    children: readonly Descendant[],
    baseType = 'paragraph',
    firstBlockProps?: Record<string, unknown> | null,
    emitEmptyParagraph = false,
    preserveSpaces = false
  ): ElementNode[] => {
    const hasBlock = children.some(isBlockDecodedChild);
    if (!hasBlock) {
      if (children.length === 0 && !emitEmptyParagraph) return [];
      return [
        {
          ...firstBlockProps,
          children: children.length > 0 ? [...children] : [{ text: '' }],
          type: baseType,
        },
      ];
    }
    const blocks: ElementNode[] = [];
    let inlineRun: Descendant[] = [];
    let appliedFirstProps = false;
    const attachFirstProps = (el: ElementNode): ElementNode => {
      if (appliedFirstProps || !firstBlockProps) return el;
      appliedFirstProps = true;
      return { ...el, ...firstBlockProps };
    };
    const flushRun = () => {
      if (inlineRun.length === 0) return;
      const nonWs = inlineRun.some(
        (n) => !(isTextNode(n) && /^\s+$/.test(n.text))
      );
      if (nonWs || preserveSpaces) {
        blocks.push(
          attachFirstProps({
            children: inlineRun,
            type: blocks.length === 0 ? baseType : 'paragraph',
          })
        );
      }
      inlineRun = [];
    };
    for (const child of children) {
      if (isBlockDecodedChild(child)) {
        flushRun();
        blocks.push(attachFirstProps(child));
      } else {
        if (
          !preserveSpaces &&
          blocks.length &&
          !inlineRun.length &&
          isTextNode(child) &&
          !child.text.trim()
        ) {
          continue;
        }
        inlineRun.push(child);
      }
    }
    flushRun();
    return blocks;
  };

  const isInlineAstElement = (n: HtmlAstNode & { kind: 'element' }): boolean =>
    Object.hasOwn(HTML_MARK_TAGS, n.tag) ||
    ['ruby', 'rt', 'rp', 'slot', 'datalist', 'noscript', 'span'].includes(
      n.tag
    ) ||
    n.tag === 'a' ||
    n.tag === 'br' ||
    n.tag === 'img' ||
    matchesAnyMarkCodec(n);

  const hasBlockDescendant = (node: HtmlAstNode): boolean => {
    if (node.kind !== 'element') return false;
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      if (!isInlineAstElement(child)) return true;
      if (hasBlockDescendant(child)) return true;
    }
    return false;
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
  const decodeListContainer = (
    listEl: HtmlAstNode & { kind: 'element' },
    depth: number,
    hostBase?: {
      readonly extra?: Record<string, unknown>;
      readonly inCodeBlock?: boolean;
      readonly type: string;
    },
    inheritedListId?: string
  ): ElementNode[] => {
    const out: ElementNode[] = [];
    let containerFallbackId = inheritedListId;
    if (!containerFallbackId) {
      parsedHtmlListIdSeq += 1;
      containerFallbackId = `list_${parsedHtmlListIdSeq}`;
    }
    let liIndex = 0;
    const listChildren: readonly HtmlAstNode[] = listEl.children.some(
      (c) => c.kind === 'element' && ['li', 'ul', 'ol'].includes(c.tag)
    )
      ? listEl.children
      : [{ ...listEl, tag: 'li' }];
    for (const child of listChildren) {
      if (child.kind !== 'element') continue;
      if (child.tag === 'ul' || child.tag === 'ol') {
        out.push(
          ...decodeListContainer(
            child,
            depth + 1,
            hostBase,
            containerFallbackId
          )
        );
        continue;
      }
      if (child.tag !== 'li') continue;
      const liEl = child;
      const lead = liEl.children.find(
        (c) => c.kind === 'element' || c.text.trim()
      );
      const control =
        lead?.kind === 'element' && lead.tag === 'label'
          ? lead.children[0]
          : lead;
      if (
        control?.kind === 'element' &&
        (control.attrs.type === 'checkbox' ||
          control.attrs.class?.split(' ').includes('checkbox'))
      ) {
        liEl.attrs['data-checked'] = String(
          Object.hasOwn(control.attrs, 'checked') ||
            Boolean(control.attrs.class?.includes('checkbox-on'))
        );
        if (lead?.kind === 'element' && lead.tag === 'label') {
          lead.children = lead.children.slice(1);
        } else liEl.children = liEl.children.filter((c) => c !== control);
        const first =
          lead?.kind === 'element' && lead.tag === 'label'
            ? lead.children[0]
            : liEl.children[0];
        if (first?.kind === 'text') first.text = first.text.trimStart();
      }
      const text =
        lead?.kind === 'element' && lead.tag === 'p' ? lead.children[0] : lead;
      if (
        listEl.tag === 'ul' &&
        text?.kind === 'text' &&
        /^\s*\[[ xX]\](?:\s+|$)/.test(text.text)
      ) {
        liEl.attrs['data-checked'] = String(/^\s*\[[xX]\]/.test(text.text));
        text.text = text.text.replace(/^\s*\[[ xX]\](?:\s+|$)/, '');
      }
      const isFirstInList = liIndex === 0;
      liIndex += 1;
      const listProps = extractListProps(
        listEl,
        liEl,
        depth,
        isFirstInList,
        containerFallbackId
      );
      const liStyleProps = extractBlockStyleProps(liEl, false);
      const liIndent =
        typeof listProps.indent === 'number' && listProps.indent > 0
          ? listProps.indent
          : depth;
      const nestedListId =
        typeof listProps.listId === 'string' && listProps.listId.length > 0
          ? listProps.listId
          : containerFallbackId;
      if (hostBase) {
        const inlineNodes: HtmlAstNode[] = [];
        const nestedLists: Array<HtmlAstNode & { kind: 'element' }> = [];
        for (const ch of liEl.children) {
          if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
            nestedLists.push(ch);
          } else {
            inlineNodes.push(ch);
          }
        }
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
          children: children.length > 0 ? children : [{ text: '' }],
          type: hostBase.type,
        });
        for (const nested of nestedLists) {
          out.push(
            ...decodeListContainer(
              nested,
              liIndent + 1,
              undefined,
              nestedListId
            )
          );
        }
        continue;
      }

      const hasBlockChildren = liEl.children.some(
        (ch) =>
          ch.kind === 'element' &&
          ch.tag !== 'ul' &&
          ch.tag !== 'ol' &&
          (!isInlineAstElement(ch) || hasBlockDescendant(ch))
      );
      const entries: Array<
        | { readonly block: ElementNode; readonly kind: 'direct' }
        | { readonly blocks: readonly ElementNode[]; readonly kind: 'nested' }
      > = [];
      let inlineRun: HtmlAstNode[] = [];
      const flushLiInline = () => {
        if (inlineRun.length === 0) return;
        const ignorable = (n: HtmlAstNode | undefined) =>
          n && isWhitespaceAst(n) && !preformatted.has(n);
        while (inlineRun.length && ignorable(inlineRun.at(-1))) {
          inlineRun.pop();
        }
        if (inlineRun.length) {
          const first = inlineRun[0];
          if (first.kind === 'text' && !preformatted.has(first)) {
            first.text = first.text.trimStart();
          }
          const decoded = decodeInline(inlineRun, {});
          for (const blk of splitInlineIntoBlocks(decoded, 'paragraph')) {
            entries.push({ block: blk, kind: 'direct' });
          }
        }
        inlineRun = [];
      };

      for (const ch of liEl.children) {
        if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
          flushLiInline();
          entries.push({
            blocks: decodeListContainer(
              ch,
              liIndent + 1,
              undefined,
              nestedListId
            ),
            kind: 'nested',
          });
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
          flushLiInline();
          entries.push({
            block: { children: [{ text: '' }], type: 'paragraph' },
            kind: 'direct',
          });
          continue;
        }
        if (
          ch.kind === 'element' &&
          (!isInlineAstElement(ch) || hasBlockDescendant(ch))
        ) {
          flushLiInline();
          const wrapped = findSingleListWrapper(ch.children);
          if (
            wrapped &&
            !schemaNodes.has(ch.tag) &&
            !['blockquote', 'pre', 'p'].includes(ch.tag)
          ) {
            entries.push({
              kind: 'nested',
              blocks: decodeListContainer(
                wrapped,
                liIndent + 1,
                undefined,
                nestedListId
              ),
            });
            continue;
          }
          const decoded = decodeBlocks([ch]);
          const marks = decodeMatchedMarkCodecs(ch);
          for (const d of decoded) {
            if (isElementNode(d)) {
              const block = editor.read.schema.isInline(d.type)
                ? {
                    type: 'paragraph',
                    children: [{ text: '' }, d, { text: '' }],
                  }
                : d;
              entries.push({
                block: marks ? withMarks(block, marks) : block,
                kind: 'direct',
              });
            }
          }
          continue;
        }
        inlineRun.push(ch);
      }
      flushLiInline();

      let emittedFirstDirect = false;
      const directCount = entries.filter((e) => e.kind === 'direct').length;
      if (directCount === 0) {
        out.push({
          ...liStyleProps,
          ...listProps,
          children: [{ text: '' }],
          type: 'paragraph',
        });
        emittedFirstDirect = true;
      }
      for (const entry of entries) {
        if (entry.kind === 'nested') {
          out.push(...entry.blocks);
          continue;
        }
        let block = withMarks(
          entry.block,
          applyInlineStyleMarks({}, liEl.attrs.style)
        );
        if (!emittedFirstDirect) {
          emittedFirstDirect = true;
          if (!listTargets.has(block.type)) {
            if (block.type === 'heading' && listTargets.has('paragraph')) {
              loss(
                'replaced',
                `h${num(block.level, 1)}`,
                'The list cannot hold a heading. Its text was preserved in a paragraph.'
              );
              block = { type: 'paragraph', children: block.children };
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
        const accepts = continuationTargets.has(block.type);
        if (!accepts) {
          for (const key of Object.keys(liStyleProps)) {
            loss('dropped', 'li', `Omitted "${key}" on "${block.type}".`, key);
          }
          out.push(block);
          continue;
        }
        if (!Number.isSafeInteger(liIndent + 1)) {
          loss(
            'dropped',
            'li',
            'List continuation indent exceeds the supported range.',
            'indent'
          );
          out.push(block);
          continue;
        }
        out.push({
          ...liStyleProps,
          ...block,
          indent: Math.max(liIndent + 1, num(block.indent)),
        });
      }
    }
    return out;
  };

  const decodeBlocks = (nodes: readonly HtmlAstNode[]): Descendant[] => {
    const out: Descendant[] = [];
    let inlineRun: HtmlAstNode[] = [];
    const flushInline = () => {
      if (inlineRun.length === 0) return;
      if (!inlineRun.every(isWhitespaceAst)) {
        const decoded = decodeInline(inlineRun, {});
        if (decoded.length > 0) {
          out.push({ children: decoded, type: 'paragraph' });
        }
      }
      inlineRun = [];
    };

    for (const node of nodes) {
      if (node.kind === 'text') {
        inlineRun.push(node);
        continue;
      }
      const { tag } = node;
      if (
        (Object.hasOwn(HTML_MARK_TAGS, tag) ||
          tag === 'span' ||
          tag === 'a' ||
          tag === 'br' ||
          matchesAnyMarkCodec(node)) &&
        !hasBlockDescendant(node)
      ) {
        inlineRun.push(node);
        continue;
      }
      flushInline();

      if (tag === 'colgroup' || tag === 'col') {
        continue;
      }

      const blockListProps =
        tag !== 'ul' && tag !== 'ol' && tag !== 'li'
          ? extractBlockListProps(node)
          : null;

      if (elementCodecs.length > 0) {
        const styleMap = parseHtmlStyleDeclarations(node.attrs.style);
        let synthEl: Record<string, unknown> | null = null;
        let handledByCodec = false;
        for (const [elType, codec] of elementCodecs) {
          if (!matchesBaseHtmlCodec(codec, tag, node.attrs, styleMap)) continue;
          synthEl ??= createSyntheticHtmlAstElement(tag, node.attrs, styleMap);
          let decoded: unknown;
          const claimed = new Set<string>();
          const preserve = (...keys: string[]) => {
            for (const key of keys) claimed.add(key);
          };
          try {
            decoded = codec.decode
              ? codec.decode({ element: synthEl, html, tag, preserve })
              : codec.deserialize?.(synthEl, { html, tag });
          } catch {
            decoded = undefined;
          }
          if (
            decoded &&
            typeof decoded === 'object' &&
            !Array.isArray(decoded)
          ) {
            const decodedRec = decoded as Record<string, unknown>;
            if (codec.createsElement) {
              const props = extractBlockStyleProps(node);
              if (props.indent) claimed.add('data-editor-html-indent');
              const blocks = decodeBlocks(node.children).filter(isElementNode);
              const first = blocks[0];
              const useFirst =
                !Array.isArray(decodedRec.children) &&
                first?.type === 'paragraph' &&
                !Object.keys(decodedRec).some((key) =>
                  Object.hasOwn(first, key)
                );
              const children = Array.isArray(decodedRec.children)
                ? decodedRec.children
                : useFirst
                  ? first.children
                  : [{ text: '' }];
              out.push({
                ...(useFirst ? first : {}),
                ...props,
                ...decodedRec,
                type: 'paragraph',
                children,
              });
              for (const block of blocks.slice(useFirst ? 1 : 0)) {
                const continuationClaims = new Set<string>();
                const extra = codec.continuation?.({
                  block,
                  preserve: (...keys) => {
                    for (const key of keys) continuationClaims.add(key);
                  },
                });
                if (extra && continuationTargets.has(block.type)) {
                  preserve(...continuationClaims);
                  out.push({ ...extra, ...block });
                } else out.push(block);
              }
              for (const key of Object.keys(node.attrs)) {
                if (key.startsWith('data-editor-html-') && !claimed.has(key)) {
                  loss(
                    'dropped',
                    tag,
                    `No HTML mapping represents attribute "${key}" on <${tag}>; it was omitted.`,
                    key
                  );
                }
              }
              handledByCodec = true;
              break;
            }
            const innerChildren = Array.isArray(decodedRec.children)
              ? (decodedRec.children as Descendant[])
              : hasBlockDescendant(node)
                ? decodeBlocks(node.children)
                : decodeInline(node.children, {});
            out.push({
              ...decodedRec,
              ...blockListProps,
              children:
                innerChildren.length > 0 ? innerChildren : [{ text: '' }],
              type:
                typeof decodedRec.type === 'string' &&
                decodedRec.type.length > 0
                  ? decodedRec.type
                  : elType,
            });
            handledByCodec = true;
            break;
          }
        }
        if (handledByCodec) continue;
      }

      if (tag === 'audio' && schemaNodes.has('audio')) {
        const url = sanitizeUrl(node.attrs.src ?? '');
        if (url) out.push({ type: 'audio', url, children: [{ text: '' }] });
        continue;
      }
      if (tag === 'details' && schemaNodes.has('details')) {
        const summary = node.children.find(
          (c) => c.kind === 'element' && c.tag === 'summary'
        );
        const title =
          summary?.kind === 'element' ? decodeInline(summary.children, {}) : [];
        out.push({
          type: 'details',
          children: [
            {
              type: 'summary',
              children: title.length ? title : [{ text: '' }],
            },
            ...decodeBlocks(node.children.filter((c) => c !== summary)),
          ],
        });
        continue;
      }
      if (tag === 'figure') {
        const decodedFigure = decodeFigureBlock(node);
        if (decodedFigure) {
          out.push({
            ...decodedFigure,
            ...blockListProps,
          });
          continue;
        }
      }

      if (tag === 'iframe') {
        const src = node.attrs.src ? sanitizeUrl(node.attrs.src) : null;
        if (src) {
          out.push({
            ...blockListProps,
            children: [{ text: '' }],
            type: 'mediaEmbed',
            url: src,
          });
        }
        continue;
      }

      if (tag === 'li') {
        const style = parseHtmlStyleDeclarations(node.attrs.style)[
          'list-style-type'
        ];
        out.push(
          ...decodeListContainer(
            {
              kind: 'element',
              attrs: {},
              children: [node],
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
          const previous = out.findLast(
            (n): n is ElementNode =>
              isElementNode(n) &&
              n.listType === 'numbered' &&
              n.indent === first.indent
          );
          if (
            previous &&
            readListMarker(out, previous)?.ordinal === num(first.listStart) - 1
          ) {
            const id = first.listId;
            for (const [index, item] of items.entries()) {
              if (item.listId !== id) continue;
              const props: Record<string, unknown> = {
                ...item,
                listId: previous.listId,
              };
              if (index === 0) delete props.listStart;
              items[index] = {
                ...props,
                type: item.type,
                children: item.children,
              };
            }
          }
        }
        out.push(...items);
        continue;
      }
      if (tag === 'hr') {
        out.push({
          ...blockListProps,
          children: [{ text: '' }],
          type: 'horizontalRule',
        });
        continue;
      }
      if (tag === 'img') {
        if (!imageType) continue;
        const src = sanitizeImageHtmlSrc(node.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(node.attrs.width);
          const heightNum = parseSafePositiveNumber(node.attrs.height);
          out.push({
            ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
            ...blockListProps,
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: imageType,
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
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
        if (wrappedList) {
          out.push(...decodeListContainer(wrappedList, 1, hostBase));
        } else {
          const children = decodeInline(
            node.children,
            {},
            false,
            useHeadingLevel ? level : -1
          );
          out.push(
            ...splitInlineIntoBlocks(
              children,
              hostBase.type,
              {
                ...hostBase.extra,
                ...blockListProps,
              },
              true
            )
          );
        }
        continue;
      }
      if (tag === 'pre') {
        const firstCodeChild = node.children.find(
          (c): c is HtmlAstNode & { kind: 'element' } =>
            c.kind === 'element' && c.tag === 'code'
        );
        const preListProps =
          blockListProps ??
          (firstCodeChild ? extractBlockListProps(firstCodeChild) : null);
        const language =
          typeof node.attrs['data-editor-html-language'] === 'string' &&
          node.attrs['data-editor-html-language'].length > 0
            ? node.attrs['data-editor-html-language']
            : undefined;
        const trailingNewlines = parseSafeIntAttr(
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
          const rawChildren = decodeInline(node.children, {}, true);
          const children =
            trailingNewlines !== undefined && trailingNewlines > 0
              ? ensureTrailingCodeNewlines(rawChildren, trailingNewlines)
              : rawChildren;
          out.push({
            ...preListProps,
            children: children.length > 0 ? children : [{ text: '' }],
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
          children:
            inner.length > 0
              ? inner
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
        continue;
      }
      if (tag === 'table') {
        const tableStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const marginLeft = parseCssPxNumber(tableStyle['margin-left']);
        const colEls = collectAstElementsByTag(
          node.children.filter(
            (c) =>
              c.kind === 'element' && (c.tag === 'colgroup' || c.tag === 'col')
          ),
          'col'
        );
        const parsedColWidths = colEls.map((col) => {
          const colStyle = parseHtmlStyleDeclarations(col.attrs.style);
          return (
            parseCssPxNumber(colStyle.width) ??
            parseSafePositiveNumber(col.attrs.width) ??
            0
          );
        });
        const hasColWidths = parsedColWidths.some((w) => w > 0);
        const rows = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children: rows.length > 0 ? rows : [{ text: '' }],
          ...(hasColWidths ? { columnWidths: parsedColWidths } : {}),
          ...(marginLeft !== undefined ? { marginLeft } : {}),
          type: 'table',
        });
        continue;
      }
      if (tag === 'tbody' || tag === 'thead' || tag === 'tfoot') {
        out.push(...decodeBlocks(node.children));
        continue;
      }
      if (tag === 'tr') {
        const trStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const rowHeight = parseCssPxNumber(trStyle.height);
        const cells = decodeBlocks(node.children);
        out.push({
          children: cells.length > 0 ? cells : [{ text: '' }],
          ...(rowHeight !== undefined && rowHeight > 0
            ? { height: rowHeight }
            : {}),
          type: useTableRow ? 'tableRow' : 'tr',
        });
        continue;
      }
      if (tag === 'td' || tag === 'th') {
        const cs = parseSafeIntAttr(node.attrs.colspan);
        const rs = parseSafeIntAttr(node.attrs.rowspan);
        const cellStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const bgColor = cellStyle['background-color'];
        const cellChildren = decodeBlocks(node.children);
        out.push({
          ...(bgColor ? { backgroundColor: bgColor } : {}),
          ...(cs !== undefined && cs > 1
            ? { colSpan: Math.min(1000, cs) }
            : {}),
          ...(rs !== undefined && rs > 1
            ? { rowSpan: Math.min(1000, rs) }
            : {}),
          ...(useTableCell && tag === 'th' ? { header: true } : {}),
          children:
            cellChildren.length > 0
              ? cellChildren
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: useTableCell ? 'tableCell' : tag,
        });
        continue;
      }
      if (
        tag === 'p' ||
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'body' ||
        tag === 'html'
      ) {
        if (tag === 'p') {
          const wrappedList = findSingleListWrapper(node.children);
          if (wrappedList) {
            out.push(
              ...decodeListContainer(wrappedList, 1, { type: 'paragraph' })
            );
            continue;
          }
        }
        const hasBlockChild = node.children.some(
          (c) =>
            c.kind === 'element' &&
            ((!Object.hasOwn(HTML_MARK_TAGS, c.tag) &&
              c.tag !== 'span' &&
              c.tag !== 'a' &&
              c.tag !== 'br' &&
              c.tag !== 'img' &&
              !matchesAnyMarkCodec(c)) ||
              hasBlockDescendant(c))
        );
        if (hasBlockChild) {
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
            Object.keys(blockStyleProps).length > 0 || blockListProps !== null
              ? { ...blockStyleProps, ...blockListProps }
              : null;
          const children = decodeInline(node.children, {});
          out.push(
            ...splitInlineIntoBlocks(
              children,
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
  return decoded.length > 0
    ? decoded
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};

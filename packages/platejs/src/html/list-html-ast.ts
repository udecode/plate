import {
  type Descendant,
  type ElementNode,
  getPlainText,
  isTextNode,
} from '../core';
import { sanitizeUrl } from '../core/render-spec';
import { decodeHtmlEntities } from '../core/render-values';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from './html-scan';

export type HtmlAstNode =
  | { readonly kind: 'text'; text: string }
  | {
      readonly attrs: Record<string, string>;
      children: HtmlAstNode[];
      readonly kind: 'element';
      readonly tag: string;
    };

export type HtmlAstElement = HtmlAstNode & { kind: 'element' };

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

export type ListHtmlDiagnostic = {
  action: 'dropped' | 'replaced' | 'unwrapped';
  code: 'html-unsupported-content';
  kind: 'attribute' | 'element';
  message: string;
  severity: 'error' | 'warning';
  source: { attribute?: string; kind: 'tree'; tag: string };
};

type BaseHtmlParseResult = {
  readonly diagnostics?: readonly ListHtmlDiagnostic[];
  readonly document?: {
    readonly children: readonly Descendant[];
    readonly roots?: Record<string, unknown>;
  };
  readonly ok: boolean;
};

type BaseHtmlParseFn = (
  html: string,
  options?: Record<string, unknown>
) => BaseHtmlParseResult;

export type BaseHtmlRuntimeApi = {
  readonly deserialize?: (html: string) => readonly Descendant[];
  readonly parseDocument?: BaseHtmlParseFn;
};

export const HTML_MARK_TAGS: Readonly<Record<string, string>> = {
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

const AST_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter(
    (t) => !['iframe', 'math', 'noscript'].includes(t)
  )
);

export const SAFE_HTML_LINK_TARGETS: ReadonlySet<string> = new Set([
  '_blank',
  '_parent',
  '_self',
  '_top',
]);

export const parseHtmlToAst = (html: string): HtmlAstNode[] => {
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
      if (
        (tag === 'p' && stack.at(-1)?.tag === 'p') ||
        (tag === 'li' && stack.at(-1)?.tag === 'li') ||
        ((tag === 'td' || tag === 'th') &&
          (stack.at(-1)?.tag === 'td' || stack.at(-1)?.tag === 'th')) ||
        (tag === 'tr' && stack.at(-1)?.tag === 'tr')
      ) {
        stack.pop();
      }
      const el: HtmlAstElement = {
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

export const parseHtmlStyleDeclarations = (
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

export const parseCssPxNumber = (
  raw: string | undefined
): number | undefined => {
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

export const parseCssWidthValue = (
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

export const parseSafePositiveNumber = (
  raw: string | undefined
): number | undefined => {
  if (!raw || !raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export const createSyntheticHtmlAstElement = (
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

export const matchesBaseHtmlCodec = (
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

export const sanitizeImageHtmlSrc = (
  raw: string | undefined
): string | null => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  return (
    sanitizeUrl(trimmed) ??
    (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(trimmed)
      ? trimmed
      : null)
  );
};

export const findFirstAstElementByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string
): HtmlAstElement | null => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) return n;
    const nested = findFirstAstElementByTag(n.children, tag);
    if (nested) return nested;
  }
  return null;
};

export const collectAstElementsByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string,
  out: HtmlAstElement[] = []
): HtmlAstElement[] => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) out.push(n);
    collectAstElementsByTag(n.children, tag, out);
  }
  return out;
};

export const ensureTrailingCodeNewlines = (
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

export const isWhitespaceAst = (n: HtmlAstNode): boolean =>
  n.kind === 'text' && /^\s+$/.test(n.text);

export const isTodoCheckboxAst = (n: HtmlAstNode): boolean => {
  if (n.kind !== 'element') return false;
  if (n.tag === 'button' && n.attrs.role === 'checkbox') return true;
  if (n.tag === 'input' && n.attrs.type === 'checkbox') return true;
  if (n.tag === 'div' || n.tag === 'span') {
    const nonWs = n.children.filter((c) => !isWhitespaceAst(c));
    return nonWs.length === 1 && isTodoCheckboxAst(nonWs[0]);
  }
  return false;
};

export const parseSafeIntAttr = (
  raw: string | undefined
): number | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
};

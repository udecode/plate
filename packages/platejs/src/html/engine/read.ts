import {
  type EditorSchema,
  isElementNode,
  type NodeJSON as Descendant,
} from '../../core';
import {
  asArr,
  getOrInit,
  isObj,
  isPlainObj,
  isString,
} from '../../core/plugin-utils';
import { words } from '../../core/render-values';
import type { Builder, Props } from './builder';
import { readHtmlTree } from './node';
import { isSafeObjectKey, isUnsafeStyleAttr, sanitizeUrl } from './spec';

type CompiledSchema = EditorSchema;

export type Css = Readonly<Record<string, string>>;
export type HtmlCodecLoss = Readonly<{
  action?: 'dropped' | 'replaced' | 'unwrapped';
  kind: 'attribute' | 'element' | 'style';
  message: string;
}>;
export interface HtmlDocumentContext {
  readonly document: Document;
  readonly has: (key: string) => boolean;
  readonly report: (
    loss: HtmlCodecLoss & Readonly<{ element?: Element }>
  ) => void;
}
export interface Scope {
  readonly isRaw: boolean;
  readonly marks: Props;
}
export type HtmlElementKind = 'block' | 'cut' | 'inline' | 'void';
interface HtmlRules<S extends Scope> {
  readonly element: (element: Element, tag: string, scope: S) => void;
  readonly kindOf: (element: Element, tag: string) => HtmlElementKind;
}
interface HtmlFacts {
  readonly css: () => Css;
  readonly get: (attribute: string) => string | null | undefined;
}
export interface HtmlMatcher {
  readonly asksStyle: boolean;
  readonly matches: (facts: HtmlFacts) => boolean;
  readonly tags: readonly string[] | null;
}

const GRID = /^(?:colgroup|ol|table|tbody|tfoot|thead|tr|ul)$/;
export const HEADING = /^h[1-6]$/;
/*#__PURE__*/
export const BLOCK_TAGS: ReadonlySet<string> = words(
  'address article aside blockquote body dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr legend li listing main menu nav ol p plaintext pre search section summary ul xmp'
);
/*#__PURE__*/
export const PLAIN_TAGS: ReadonlySet<string> = words(
  'caption center col colgroup dir html optgroup option table tbody td tfoot th thead tr'
);
/*#__PURE__*/
export const MARK_TAGS: ReadonlyMap<string, string> = new Map([
  ['b', 'bold'],
  ['code', 'code'],
  ['del', 'strikethrough'],
  ['em', 'italic'],
  ['i', 'italic'],
  ['kbd', 'kbd'],
  ['mark', 'highlight'],
  ['s', 'strikethrough'],
  ['strike', 'strikethrough'],
  ['strong', 'bold'],
  ['u', 'underline'],
]);
export const NO_CSS: Css = {};
const BG_RE = /^(?:#[\da-f]+|[a-z]+(?:\([^()]*\))?)(?=\s|$)/i;

export const tagOf = (element: Element): string => {
  const local = element.localName;
  return element.namespaceURI === 'http://www.w3.org/1999/xhtml'
    ? local
    : local.toLowerCase();
};
export const isInlineTag = (tag: string) =>
  !BLOCK_TAGS.has(tag) && !PLAIN_TAGS.has(tag);
export const childOf = (parent: Element, tag: string): Element | undefined =>
  Array.from(parent.children).find((k) => tagOf(k) === tag);

export function parseStyleDeclarations(
  style: string | undefined
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const decl of style ? style.split(';') : []) {
    const c = decl.indexOf(':');
    if (c <= 0) continue;
    const [k, v] = [
      decl.slice(0, c).trim().toLowerCase(),
      decl.slice(c + 1).trim(),
    ];
    if (k && v && isSafeObjectKey(k) && !isUnsafeStyleAttr(`${k}: ${v}`)) {
      map[k] = v.replace(/\s*!important$/i, '');
    }
  }
  return map;
}

export const isCodeElement = (
  el: Element,
  css: Css = parseStyleDeclarations(el.getAttribute('style') ?? undefined)
) =>
  tagOf(el) === 'pre' ||
  (tagOf(el) === 'p' &&
    (/(?:^|\s)SourceCode(?:\s|$)/i.test(el.getAttribute('class') ?? '') ||
      /consolas/i.test(css['font-family'] ?? '')));

export const isRawSpace = (css: Css, outer: boolean) => {
  const sp = css['white-space-collapse'] ?? css['white-space'];
  return sp ? /^(?:break-spaces|pre)/i.test(sp) : outer;
};

export const createStyleReader = (): ((el: Element) => Css) => {
  const cache = new Map<string, Css>();
  return (el) => {
    const s = el.getAttribute('style');
    if (!s) return NO_CSS;
    return getOrInit(cache, s, () => {
      const css = parseStyleDeclarations(s);
      const bg = BG_RE.exec(css.background ?? '')?.[0];
      return bg && !css['background-color']
        ? { ...css, 'background-color': bg }
        : css;
    });
  };
};

export const codeTextOf = (element: Element): string => {
  const parts: string[] = [];
  const atStart = () => parts.at(-1)?.endsWith('\n') ?? true;
  const read = (parent: Element) => {
    const grid = GRID.test(tagOf(parent));
    for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
      if (
        kid.nodeType === 3 &&
        kid.nodeValue &&
        !(grid && !kid.nodeValue.trim())
      ) {
        parts.push(kid.nodeValue);
      } else if (kid.nodeType === 1) {
        const tag = tagOf(kid as Element);
        if (tag === 'select' || tag === 'button') continue;
        if (tag === 'br') parts.push('\n');
        const isCell = tag === 'td' || tag === 'th';
        const isLine = !isCell && !isInlineTag(tag);
        if ((isCell || isLine) && !atStart()) parts.push(isCell ? '\t' : '\n');
        read(kid as Element);
        if (isLine && kid.nextSibling && !atStart()) parts.push('\n');
      }
    }
  };
  read(element);
  return parts.join('').replace(/\r\n?/g, '\n');
};

const toTest = (exp: unknown, isStyle: boolean) =>
  typeof exp === 'boolean'
    ? (v: string | null | undefined) => (v != null) === exp
    : isStyle && exp === '*'
      ? (v: string | null | undefined) => v != null
      : isString(exp)
        ? (v: string | null | undefined) => v === exp
        : exp instanceof RegExp
          ? (v: string | null | undefined) => v != null && v.search(exp) !== -1
          : Array.isArray(exp) && !isStyle
            ? (v: string | null | undefined) => v != null && exp.includes(v)
            : null;

export const compileHtmlRule = (
  rule: Readonly<Record<string, unknown>>
): HtmlMatcher => {
  const styles = rule.styles ?? rule.style;
  const tests: Array<HtmlMatcher['matches']> = [];
  const groups = [rule.tag, rule.tags, rule.nodeNames]
    .map((g) =>
      isString(g)
        ? [g.toLowerCase()]
        : Array.isArray(g)
          ? g.filter(isString).map((t) => t.toLowerCase())
          : null
    )
    .filter((g): g is string[] => g !== null);
  const tags =
    groups[0]?.filter((t) => groups.slice(1).every((o) => o.includes(t))) ??
    null;
  for (const [k, exp] of Object.entries(
    isPlainObj(rule.attributes) ? rule.attributes : {}
  )) {
    const t = toTest(exp, false);
    if (t) tests.push(({ get }) => t(get(k.toLowerCase())));
  }
  for (const [k, exp] of Object.entries(isPlainObj(styles) ? styles : {})) {
    const key = k.replace(/[A-Z]/g, (c) => `-${c}`).toLowerCase();
    const t = toTest(exp, true);
    if (t) {
      tests.push(({ css }) => t(Object.hasOwn(css(), key) ? css()[key] : null));
    }
  }
  const names = [rule.className, ...asArr(rule.classes)].filter(
    (n): n is string => isString(n) && n !== ''
  );
  if (names.length) {
    tests.push(({ get }) =>
      names.every((n) => (get('class')?.split(/\s+/) ?? []).includes(n))
    );
  }
  return {
    asksStyle: isPlainObj(styles),
    matches: (f) => tests.every((t) => t(f)),
    tags,
  };
};

export const matchesHtml = (
  match: readonly HtmlMatcher[],
  tag: string,
  facts: HtmlFacts
) =>
  match.some(
    ({ matches, tags }) => (tags?.includes(tag) ?? true) && matches(facts)
  );

export const elementView = (element: Element): Element =>
  new Proxy(element, {
    get(target, name) {
      if (name === 'children') return Array.from(target.children, elementView);
      if (name === 'attributes') {
        return Object.fromEntries(
          Array.from(target.attributes, (a) => [a.name.toLowerCase(), a.value])
        );
      }
      if (name === 'style') {
        const css = parseStyleDeclarations(
          target.getAttribute('style') ?? undefined
        );
        const style: Record<string, unknown> = {
          getPropertyValue: (k: string) => css[k.toLowerCase()] ?? '',
        };
        for (const [k, v] of Object.entries(css)) {
          style[k] = v;
          style[k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
        }
        return style;
      }
      const v: unknown = Reflect.get(target, name, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });

/** Walks the content of an element, and gives its text to the builder. */
export const createWalker = <S extends Scope>(
  out: Builder,
  { element, kindOf }: HtmlRules<S>
) => {
  const known = new WeakMap<Element, HtmlElementKind>();
  const contentOf = (parent: Element): HtmlElementKind => {
    let found = known.get(parent);
    if (found) return found;
    found = 'inline';
    for (
      let kid = parent.firstElementChild;
      kid && found !== 'block';
      kid = kid.nextElementSibling
    ) {
      const own = kindOf(kid, tagOf(kid));
      const kind = own === 'inline' ? contentOf(kid) : own;
      if (kind === 'block' || kind === 'cut') found = kind;
    }
    known.set(parent, found);
    return found;
  };
  const walk = (parent: Element, scope: S, skipped?: Element): void => {
    const { isRaw, marks } = scope;
    for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
      if (kid.nodeType === 1 && kid !== skipped) {
        element(kid as Element, tagOf(kid as Element), scope);
      } else if (kid.nodeType === 3 && kid.nodeValue) {
        const isBlank = isRaw && !/[^ \t\r\n\f]/.test(kid.nodeValue);
        if (isBlank && contentOf(parent) === 'block') {
          out.gap(kid.nodeValue, marks);
        } else if (!isBlank || !GRID.test(tagOf(parent))) {
          out.text(kid.nodeValue, marks, isRaw);
        }
      }
    }
  };
  return {
    hasBlocks: (parent: Element) => contentOf(parent) !== 'inline',
    walk,
  };
};

type LightCodec = {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (el: unknown, ctx?: unknown) => unknown;
  readonly match?: unknown;
  readonly prepareDocument?: (ctx: HtmlDocumentContext) => void;
  readonly tag?: string;
};

/** Minimal Layer-0 DOM-free HTML reader for feature fallbacks when `HtmlPlugin` is not installed. */
export function parseLightHtml(
  html: string,
  opts: {
    readonly htmlCodecs?: ReadonlyMap<string, unknown>;
    readonly inlineElementTypes?: ReadonlySet<string>;
    readonly schema?: CompiledSchema;
    readonly voidElementTypes?: ReadonlySet<string>;
  } = {}
): Descendant[] {
  const { htmlCodecs, inlineElementTypes, schema, voidElementTypes } = opts;
  const cssOf = createStyleReader();
  const codecs = Array.from(htmlCodecs ?? []).flatMap(([name, given]) => {
    const [own] = Array.isArray(given) ? given : [given];
    if (!isObj(own) || !(own.decode || own.deserialize)) return [];
    const c = own as LightCodec;
    return {
      codec: c,
      isMark:
        c.__isMark ??
        (!schema?.nodes.has(name) && Boolean(schema?.marks.has(name))),
      key: c.__key ?? name,
      match: asArr(c.match ?? (isString(c.tag) ? { tag: c.tag } : []))
        .filter(isObj)
        .map(compileHtmlRule),
    };
  });
  const isInl = (t: string) =>
    inlineElementTypes?.has(t) || schema?.nodes.get(t)?.inline === true;
  const isVoid = (t: string) =>
    voidElementTypes?.has(t) || schema?.nodes.get(t)?.void === true;
  const call = (c: LightCodec, el: Element, tag: string) => {
    const v = elementView(el);
    return c.decode
      ? c.decode({
          attributes: v.attributes,
          attrs: v.attributes,
          element: v,
          html,
          preserve: () => {},
          tag,
        })
      : c.deserialize?.(v, { html, tag });
  };
  const box = (
    type: string,
    kids: Descendant[],
    extra?: Record<string, unknown>
  ): Descendant => ({
    ...extra,
    children: kids.length ? kids : [{ text: '' }],
    type,
  });
  const walk = (
    parent: Element,
    marks: Record<string, unknown>,
    raw: boolean
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (let k = parent.firstChild; k; k = k.nextSibling) {
      if (k.nodeType === 3) {
        const s = raw
          ? (k.nodeValue ?? '')
          : (k.nodeValue ?? '').replace(/\s+/g, ' ');
        if (s) out.push({ ...marks, text: s });
      } else if (k.nodeType === 1) {
        const el = k as Element;
        const tag = tagOf(el);
        const isRaw = isRawSpace(cssOf(el), raw);
        const nextMarks = { ...marks };
        const sem = MARK_TAGS.get(tag);
        if (sem) nextMarks[sem] = true;
        const hits = codecs.filter(({ match }) =>
          matchesHtml(match, tag, {
            css: () => cssOf(el),
            get: (n) => el.getAttribute(n),
          })
        );
        for (const h of hits) {
          if (h.isMark) {
            const v = call(h.codec, el, tag);
            if (v !== undefined && v !== false) nextMarks[h.key] = v;
          }
        }
        const elHit = hits.find((h) => !h.isMark);
        if (elHit) {
          const decoded = call(elHit.codec, el, tag);
          const own = isObj(decoded) ? decoded : undefined;
          const type = isString(own?.type) ? own.type : elHit.key;
          out.push(
            box(type, isVoid(type) ? [] : walk(el, nextMarks, isRaw), own)
          );
        } else if (tag === 'br') out.push({ ...nextMarks, text: '\n' });
        else if (tag === 'pre') {
          out.push(box('codeBlock', [{ text: codeTextOf(el) }]));
        } else if (tag === 'a') {
          const url = sanitizeUrl(el.getAttribute('href') ?? '');
          const kids = walk(el, nextMarks, isRaw);
          out.push(...(url ? [box('link', kids, { url })] : kids));
        } else if (HEADING.test(tag)) {
          out.push(
            box('heading', walk(el, nextMarks, isRaw), {
              level: Number(tag[1]),
            })
          );
        } else if (tag === 'p' || tag === 'blockquote' || tag === 'li') {
          const type = tag === 'blockquote' ? 'blockquote' : 'paragraph';
          const kids = walk(el, nextMarks, isRaw);
          out.push(
            ...(kids.some((c) => isElementNode(c) && !isInl(c.type))
              ? kids.map((c) =>
                  isElementNode(c) && !isInl(c.type) ? c : box(type, [c])
                )
              : [box(type, kids)])
          );
        } else out.push(...walk(el, nextMarks, isRaw));
      }
    }
    return out;
  };
  const root = readHtmlTree(html, { readsMathml: /<math\b/i.test(html) });
  const doc = root.ownerDocument;
  if (doc) {
    const prepCtx: HtmlDocumentContext = {
      document: doc,
      has: (t) => Boolean(schema?.nodes.has(t)),
      report: () => {},
    };
    for (const given of htmlCodecs?.values() ?? []) {
      const [own] = Array.isArray(given) ? given : [given];
      if (isObj(own) && typeof own.prepareDocument === 'function') {
        (own as LightCodec).prepareDocument?.(prepCtx);
      }
    }
  }
  return walk(root, {}, false);
}

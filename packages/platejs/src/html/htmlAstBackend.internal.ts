import { decideInterchangeUrl } from '../interchange/url-policy';
import {
  decodeHtmlEntities,
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from './html-scan';
import {
  getHtmlAstPlainText,
  materializeHtmlAst,
  parseHtmlAst,
} from './htmlAst';
import type {
  CodecHtmlAstElement,
  CodecHtmlAstNode,
  HtmlPrepareDocumentLike,
  HtmlPrepareElementLike,
  HtmlPrepareNodeLike,
  ParseHtmlToCodecAst,
  ParseHtmlToRoot,
  PrepareCodecHtmlAst,
} from './htmlParserBackend.types.internal';

export const parseHtmlToCodecAst: ParseHtmlToCodecAst = (
  source,
  allowEmbed,
  skipRawTags = RAW_SKIP_HTML_TAGS
) => {
  const root: CodecHtmlAstNode[] = [];
  const stack: Array<{
    readonly children: CodecHtmlAstNode[];
    readonly tag: string;
  }> = [{ children: root, tag: '__root__' }];
  scanHtmlTokens(source, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
      if (!allowEmbed || tag !== 'iframe' || isClose) return;
      const raw = parseHtmlAttrs(rawAttrs).src;
      const d =
        typeof raw === 'string'
          ? decideInterchangeUrl('embed', raw)
          : undefined;
      stack.at(-1)?.children.push({
        attrs: d?.ok ? { src: d.url } : {},
        children: [],
        kind: 'element',
        tag,
      });
    },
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
      const el: CodecHtmlAstElement = {
        attrs: rawAttrs.length ? parseHtmlAttrs(rawAttrs) : {},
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
    skipRawTags,
    voidTags: VOID_HTML_TAGS,
  });
  return root;
};

const isAstEl = (n: CodecHtmlAstNode | undefined): n is CodecHtmlAstElement =>
  n?.kind === 'element';
const astText = (nodes: readonly CodecHtmlAstNode[]): string =>
  nodes.map((n) => (n.kind === 'text' ? n.text : astText(n.children))).join('');

const matchesPart = (el: CodecHtmlAstElement, raw: string): boolean => {
  const part = raw.trim();
  if (part.startsWith('#')) return el.attrs.id === part.slice(1);
  const m = /^([a-z0-9_-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(
    part
  );
  if (!m) return el.tag.toLowerCase() === part.toLowerCase();
  const [, tag, attr, val] = m;
  const k = attr.toLowerCase();
  return (
    (!tag || el.tag.toLowerCase() === tag.toLowerCase()) &&
    Object.hasOwn(el.attrs, k) &&
    (val === undefined || el.attrs[k] === val)
  );
};

export const prepareCodecHtmlAst: PrepareCodecHtmlAst = (
  source,
  allowEmbed,
  prepareFns,
  parseAst = parseHtmlToCodecAst
) => {
  const rootChildren = parseAst(source, allowEmbed);
  if (!prepareFns.length) return rootChildren;
  const astByW = new WeakMap<object, CodecHtmlAstNode>();
  const wByAst = new WeakMap<CodecHtmlAstNode, HtmlPrepareNodeLike>();
  const unwrap = (
    v: CodecHtmlAstNode | HtmlPrepareNodeLike
  ): CodecHtmlAstNode | null =>
    !v || typeof v !== 'object'
      ? null
      : (astByW.get(v) ??
        ('kind' in v && (v.kind === 'element' || v.kind === 'text')
          ? v
          : null));
  const locate = (
    t: CodecHtmlAstNode,
    list: CodecHtmlAstNode[] = rootChildren
  ): [CodecHtmlAstNode[], number] | null => {
    const i = list.indexOf(t);
    if (i !== -1) return [list, i];
    for (const c of list) {
      if (isAstEl(c)) {
        const hit = locate(t, c.children);
        if (hit) return hit;
      }
    }
    return null;
  };
  const detach = (n: CodecHtmlAstNode) => {
    const loc = locate(n);
    if (loc) loc[0].splice(loc[1], 1);
  };
  const siblingOf = (n: CodecHtmlAstNode, delta: -1 | 1) => {
    const loc = locate(n);
    const nb = loc?.[0][loc[1] + delta];
    return nb ? wrapNode(nb) : null;
  };
  const matchesChain = (
    el: CodecHtmlAstElement,
    anc: readonly CodecHtmlAstElement[],
    sel: string
  ) =>
    sel.split(',').some((branch) => {
      const parts = branch.trim().split(/\s+/).filter(Boolean);
      const last = parts.at(-1);
      if (!last || !matchesPart(el, last)) return false;
      let p = parts.length - 2;
      for (let a = anc.length - 1; a >= 0 && p >= 0; a -= 1) {
        if (matchesPart(anc[a], parts[p])) p -= 1;
      }
      return p < 0;
    });
  const query = (
    scope: readonly CodecHtmlAstNode[],
    sel: string,
    first: boolean
  ): HtmlPrepareElementLike[] => {
    const out: HtmlPrepareElementLike[] = [];
    const visit = (
      nodes: readonly CodecHtmlAstNode[],
      anc: readonly CodecHtmlAstElement[]
    ) => {
      for (const n of nodes) {
        if (first && out.length) return;
        if (!isAstEl(n)) continue;
        if (matchesChain(n, anc, sel)) {
          out.push(wrapEl(n));
          if (first) return;
        }
        visit(n.children, [...anc, n]);
      }
    };
    visit(scope, []);
    return out;
  };
  const spliceEl = (
    el: CodecHtmlAstElement,
    nodes: ReadonlyArray<CodecHtmlAstNode | HtmlPrepareNodeLike>,
    del: 0 | 1
  ) => {
    if (!locate(el)) return;
    const ins: CodecHtmlAstNode[] = [];
    for (const raw of nodes) {
      const n = unwrap(raw);
      if (n && (del === 0 || n !== el)) {
        detach(n);
        ins.push(n);
      }
    }
    const next = locate(el);
    if (next) next[0].splice(next[1], del, ...ins);
  };
  const wrapEl = (el: CodecHtmlAstElement): HtmlPrepareElementLike => {
    let w = wByAst.get(el) as HtmlPrepareElementLike | undefined;
    if (!w) {
      w = {
        append: (...ns) => {
          for (const r of ns) {
            const n = unwrap(r);
            if (n) {
              detach(n);
              el.children.push(n);
            }
          }
        },
        before: (...ns) => spliceEl(el, ns, 0),
        get childNodes() {
          return el.children.map(wrapNode);
        },
        get children() {
          return el.children.filter(isAstEl).map(wrapEl);
        },
        get firstChild() {
          return el.children[0] ? wrapNode(el.children[0]) : null;
        },
        getAttribute: (name) => {
          const k = name.toLowerCase();
          return Object.hasOwn(el.attrs, k) ? el.attrs[k] : null;
        },
        hasAttribute: (name) => Object.hasOwn(el.attrs, name.toLowerCase()),
        get id() {
          return el.attrs.id ?? '';
        },
        set id(v: string) {
          el.attrs.id = String(v);
        },
        matches: (sel) => matchesChain(el, [], sel),
        get nextSibling() {
          return siblingOf(el, 1);
        },
        nodeType: 1,
        get previousSibling() {
          return siblingOf(el, -1);
        },
        querySelector: (sel) => query(el.children, sel, true)[0] ?? null,
        querySelectorAll: (sel) => query(el.children, sel, false),
        remove: () => detach(el),
        removeAttribute: (name) => {
          delete el.attrs[name.toLowerCase()];
        },
        replaceWith: (...ns) => spliceEl(el, ns, 1),
        setAttribute: (name, v) => {
          el.attrs[name.toLowerCase()] = String(v);
        },
        get tagName() {
          return el.tag.toUpperCase();
        },
        get textContent() {
          return astText(el.children);
        },
        set textContent(v: string) {
          el.children.length = 0;
          if (v) el.children.push({ kind: 'text', text: String(v) });
        },
      };
      astByW.set(w, el);
      wByAst.set(el, w);
    }
    return w;
  };
  const wrapNode = (n: CodecHtmlAstNode): HtmlPrepareNodeLike => {
    if (isAstEl(n)) return wrapEl(n);
    let w = wByAst.get(n);
    if (!w) {
      w = {
        get nextSibling() {
          return siblingOf(n, 1);
        },
        nodeType: 3,
        get previousSibling() {
          return siblingOf(n, -1);
        },
        remove: () => detach(n),
        get textContent() {
          return n.text;
        },
        set textContent(v: string) {
          n.text = String(v);
        },
      };
      astByW.set(w, n);
      wByAst.set(n, w);
    }
    return w;
  };
  const doc: HtmlPrepareDocumentLike = {
    createElement: (tag) =>
      wrapEl({
        attrs: {},
        children: [],
        kind: 'element',
        tag: tag.toLowerCase(),
      }),
    getElementById: (id) => query(rootChildren, `#${id}`, true)[0] ?? null,
    querySelector: (sel) => query(rootChildren, sel, true)[0] ?? null,
    querySelectorAll: (sel) => query(rootChildren, sel, false),
  };
  const seen = new Set<unknown>();
  for (const fn of prepareFns) {
    const key = String(fn);
    if (seen.has(fn) || seen.has(key)) continue;
    seen.add(fn);
    seen.add(key);
    try {
      fn({ document: doc });
    } catch {
      // ignore prepareDocument errors on unsupported DOM methods
    }
  }
  return rootChildren;
};

export const parseHtmlToRoot: ParseHtmlToRoot = (
  source,
  kind,
  getTargetDocument,
  options = {}
) => {
  const { skipWhenPlainTextEquals, ...astOptions } = options;
  const parsed = parseHtmlAst(source, kind, astOptions);
  if (!parsed.ok) return parsed;
  const plainText = getHtmlAstPlainText(parsed.ast);
  if (
    skipWhenPlainTextEquals &&
    plainText !== null &&
    plainText === skipWhenPlainTextEquals
  ) {
    return {
      diagnostics: parsed.ast.diagnostics,
      ok: true,
      skippedPlainTextMatch: true,
    };
  }
  return {
    diagnostics: parsed.ast.diagnostics,
    ok: true,
    plainText,
    root: materializeHtmlAst(parsed.ast, getTargetDocument()),
  };
};

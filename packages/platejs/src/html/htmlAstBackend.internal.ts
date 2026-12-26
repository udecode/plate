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
  ParseHtmlToRoot,
  PrepareCodecHtmlAst,
} from './htmlParserBackend.types.internal';

const isAstEl = (
  node: CodecHtmlAstNode | undefined
): node is CodecHtmlAstElement => node?.kind === 'element';

const astTextContent = (nodes: readonly CodecHtmlAstNode[]): string =>
  nodes
    .map((n) => (n.kind === 'text' ? n.text : astTextContent(n.children)))
    .join('');

function matchesSimpleAttrSelector(
  el: CodecHtmlAstElement,
  part: string
): boolean {
  const trimmed = part.trim();
  if (trimmed.startsWith('#')) return el.attrs.id === trimmed.slice(1);
  const m = /^([a-z0-9_-]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(
    trimmed
  );
  if (!m) return el.tag.toLowerCase() === trimmed.toLowerCase();
  const [, tagPart, attrName, attrVal] = m;
  if (tagPart && el.tag.toLowerCase() !== tagPart.toLowerCase()) return false;
  const lower = attrName.toLowerCase();
  return (
    Object.hasOwn(el.attrs, lower) &&
    (attrVal === undefined || el.attrs[lower] === attrVal)
  );
}

export const prepareCodecHtmlAst: PrepareCodecHtmlAst = (
  source,
  allowEmbed,
  prepareFns,
  parseAst
) => {
  const rootChildren = parseAst(source, allowEmbed);
  if (!prepareFns.length) return rootChildren;

  const astByWrapper = new WeakMap<object, CodecHtmlAstNode>();
  const wrapperByAst = new WeakMap<CodecHtmlAstNode, HtmlPrepareNodeLike>();

  const unwrap = (
    input: CodecHtmlAstNode | HtmlPrepareNodeLike
  ): CodecHtmlAstNode | null =>
    !input || typeof input !== 'object'
      ? null
      : (astByWrapper.get(input) ??
        ('kind' in input && (input.kind === 'element' || input.kind === 'text')
          ? input
          : null));

  const locate = (
    target: CodecHtmlAstNode,
    list: CodecHtmlAstNode[] = rootChildren
  ): [CodecHtmlAstNode[], number] | null => {
    const idx = list.indexOf(target);
    if (idx !== -1) return [list, idx];
    for (const item of list) {
      if (isAstEl(item)) {
        const found = locate(target, item.children);
        if (found) return found;
      }
    }
    return null;
  };

  const detach = (node: CodecHtmlAstNode) => {
    const loc = locate(node);
    if (loc) loc[0].splice(loc[1], 1);
  };

  const siblingOf = (node: CodecHtmlAstNode, delta: -1 | 1) => {
    const loc = locate(node);
    const neighbor = loc?.[0][loc[1] + delta];
    return neighbor ? wrapNode(neighbor) : null;
  };

  const matchesChain = (
    el: CodecHtmlAstElement,
    ancestors: readonly CodecHtmlAstElement[],
    selector: string
  ): boolean =>
    selector.split(',').some((branch) => {
      const parts = branch.trim().split(/\s+/).filter(Boolean);
      const last = parts.at(-1);
      if (!last || !matchesSimpleAttrSelector(el, last)) return false;
      let p = parts.length - 2;
      for (let a = ancestors.length - 1; a >= 0 && p >= 0; a -= 1) {
        if (matchesSimpleAttrSelector(ancestors[a], parts[p])) p -= 1;
      }
      return p < 0;
    });

  const queryNodes = (
    scope: readonly CodecHtmlAstNode[],
    selector: string,
    firstOnly: boolean
  ): HtmlPrepareElementLike[] => {
    const matches: HtmlPrepareElementLike[] = [];
    const visit = (
      nodes: readonly CodecHtmlAstNode[],
      ancestors: readonly CodecHtmlAstElement[]
    ) => {
      for (const node of nodes) {
        if (firstOnly && matches.length) return;
        if (!isAstEl(node)) continue;
        if (matchesChain(node, ancestors, selector)) {
          matches.push(wrapEl(node));
          if (firstOnly) return;
        }
        visit(node.children, [...ancestors, node]);
      }
    };
    visit(scope, []);
    return matches;
  };

  class AstElWrap implements HtmlPrepareElementLike {
    readonly nodeType = 1 as const;
    private readonly el: CodecHtmlAstElement;
    constructor(el: CodecHtmlAstElement) {
      this.el = el;
    }
    get childNodes() {
      return this.el.children.map(wrapNode);
    }
    get children() {
      return this.el.children.filter(isAstEl).map(wrapEl);
    }
    get firstChild() {
      return this.el.children[0] ? wrapNode(this.el.children[0]) : null;
    }
    get id() {
      return this.el.attrs.id ?? '';
    }
    set id(val: string) {
      this.el.attrs.id = String(val);
    }
    get nextSibling() {
      return siblingOf(this.el, 1);
    }
    get previousSibling() {
      return siblingOf(this.el, -1);
    }
    get tagName() {
      return this.el.tag.toUpperCase();
    }
    get textContent() {
      return astTextContent(this.el.children);
    }
    set textContent(val: string) {
      this.el.children.length = 0;
      if (val) this.el.children.push({ kind: 'text', text: String(val) });
    }
    append(...nodes: Array<CodecHtmlAstNode | HtmlPrepareNodeLike>) {
      for (const raw of nodes) {
        const n = unwrap(raw);
        if (!n) continue;
        detach(n);
        this.el.children.push(n);
      }
    }
    before(...nodes: Array<CodecHtmlAstNode | HtmlPrepareNodeLike>) {
      this.splice(nodes, 0);
    }
    getAttribute(name: string) {
      const k = name.toLowerCase();
      return Object.hasOwn(this.el.attrs, k) ? this.el.attrs[k] : null;
    }
    hasAttribute(name: string) {
      return Object.hasOwn(this.el.attrs, name.toLowerCase());
    }
    matches(selector: string) {
      return matchesChain(this.el, [], selector);
    }
    querySelector(selector: string) {
      return queryNodes(this.el.children, selector, true)[0] ?? null;
    }
    querySelectorAll(selector: string) {
      return queryNodes(this.el.children, selector, false);
    }
    remove() {
      detach(this.el);
    }
    removeAttribute(name: string) {
      delete this.el.attrs[name.toLowerCase()];
    }
    replaceWith(...nodes: Array<CodecHtmlAstNode | HtmlPrepareNodeLike>) {
      this.splice(nodes, 1);
    }
    setAttribute(name: string, value: string) {
      this.el.attrs[name.toLowerCase()] = String(value);
    }
    private splice(
      nodes: ReadonlyArray<CodecHtmlAstNode | HtmlPrepareNodeLike>,
      del: 0 | 1
    ) {
      if (!locate(this.el)) return;
      const inserted: CodecHtmlAstNode[] = [];
      for (const raw of nodes) {
        const n = unwrap(raw);
        if (n && (del === 0 || n !== this.el)) {
          detach(n);
          inserted.push(n);
        }
      }
      const next = locate(this.el);
      if (next) next[0].splice(next[1], del, ...inserted);
    }
  }

  const wrapEl = (el: CodecHtmlAstElement): HtmlPrepareElementLike => {
    let w = wrapperByAst.get(el) as HtmlPrepareElementLike | undefined;
    if (!w) {
      w = new AstElWrap(el);
      astByWrapper.set(w, el);
      wrapperByAst.set(el, w);
    }
    return w;
  };

  const wrapNode = (node: CodecHtmlAstNode): HtmlPrepareNodeLike => {
    if (isAstEl(node)) return wrapEl(node);
    let w = wrapperByAst.get(node);
    if (!w) {
      w = {
        get nextSibling() {
          return siblingOf(node, 1);
        },
        nodeType: 3,
        get previousSibling() {
          return siblingOf(node, -1);
        },
        remove: () => detach(node),
        get textContent() {
          return node.text;
        },
        set textContent(val: string) {
          node.text = String(val);
        },
      };
      astByWrapper.set(w, node);
      wrapperByAst.set(node, w);
    }
    return w;
  };

  const documentLike: HtmlPrepareDocumentLike = {
    createElement: (tag) =>
      wrapEl({
        attrs: {},
        children: [],
        kind: 'element',
        tag: tag.toLowerCase(),
      }),
    getElementById: (id) => queryNodes(rootChildren, `#${id}`, true)[0] ?? null,
    querySelector: (selector) =>
      queryNodes(rootChildren, selector, true)[0] ?? null,
    querySelectorAll: (selector) => queryNodes(rootChildren, selector, false),
  };

  const seen = new Set<unknown>();
  for (const fn of prepareFns) {
    const key = String(fn);
    if (seen.has(fn) || seen.has(key)) continue;
    seen.add(fn);
    seen.add(key);
    try {
      fn({ document: documentLike });
    } catch {
      // Ignore prepareDocument errors on unsupported DOM methods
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

import {
  getHtmlAstPlainText,
  materializeHtmlAst,
  parseHtmlAst,
} from './htmlAst';
import type { ParseHtmlToRoot } from './htmlParserBackend.types.internal';

interface MinNode {
  childNodes: MinNode[];
  data?: string;
  nodeType: 1 | 3 | 11;
  nodeValue: string | null;
  ownerDocument: MinDoc;
  parentNode: MinNode | null;
  tag?: string;
  attrs?: Map<string, string>;
  content?: MinNode;
}
interface MinDoc {
  body: MinEl;
  createElement: (tag: string) => MinEl;
  createTextNode: (text: string) => MinTxt;
  documentElement: MinEl;
  getElementById: (id: string) => MinEl | null;
  nodeType: 9;
  querySelector: (sel: string) => MinEl | null;
  querySelectorAll: (sel: string) => MinEl[];
}
type MinEl = MinNode & Record<string, unknown>;
type MinTxt = MinNode & Record<string, unknown>;

const HTML_NS = 'http://www.w3.org/1999/xhtml';

const matchesSimple = (el: MinNode, part: string): boolean => {
  if (el.nodeType !== 1 || !el.attrs) return false;
  let rest = part;
  const tagM = /^([a-z][a-z0-9-]*|\*)/i.exec(rest);
  if (tagM) {
    if (tagM[1] !== '*' && el.tag !== tagM[1].toLowerCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  while (rest) {
    const idM = /^#([^.#[\s>+~]+)/.exec(rest);
    if (idM) {
      if (el.attrs.get('id') !== idM[1]) return false;
      rest = rest.slice(idM[0].length);
      continue;
    }
    const clsM = /^\.([^.#[\s>+~]+)/.exec(rest);
    if (clsM) {
      const cls = el.attrs.get('class')?.split(/\s+/) ?? [];
      if (!cls.includes(clsM[1])) return false;
      rest = rest.slice(clsM[0].length);
      continue;
    }
    const attrM =
      /^\[\s*([^\s=~|^$*\]]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]/.exec(
        rest
      );
    if (attrM) {
      const k = attrM[1].toLowerCase();
      if (!el.attrs.has(k)) return false;
      const expected = attrM[2] ?? attrM[3] ?? attrM[4];
      if (expected !== undefined && el.attrs.get(k) !== expected) return false;
      rest = rest.slice(attrM[0].length);
      continue;
    }
    return false;
  }
  return true;
};

const matchesSel = (el: MinNode, sel: string): boolean =>
  sel.split(',').some((branch) => {
    const tokens = branch
      .trim()
      .replace(/\s*>\s*/g, ' > ')
      .split(/\s+/)
      .filter(Boolean);
    const last = tokens.at(-1);
    if (!last || !matchesSimple(el, last)) {
      return false;
    }
    let cur = el.parentNode;
    for (let i = tokens.length - 2; i >= 0; i -= 1) {
      if (tokens[i] === '>') {
        i -= 1;
        if (!cur || !matchesSimple(cur, tokens[i])) return false;
      } else {
        while (cur && !matchesSimple(cur, tokens[i])) cur = cur.parentNode;
        if (!cur) return false;
      }
      cur = cur.parentNode;
    }
    return true;
  });

const createMinimalHtmlDocument = (): Document => {
  const detach = (n: MinNode) => {
    const p = n.parentNode;
    if (!p) return;
    const i = p.childNodes.indexOf(n);
    if (i !== -1) p.childNodes.splice(i, 1);
    n.parentNode = null;
  };
  const insertAt = (
    p: MinNode,
    idx: number,
    items: Array<MinNode | string>
  ) => {
    const nodes = items.map((x) =>
      typeof x === 'string' ? makeTxt(x) : (detach(x), x)
    );
    for (const n of nodes) n.parentNode = p;
    p.childNodes.splice(idx, 0, ...nodes);
  };
  const sib = (n: MinNode, d: -1 | 1): MinNode | null => {
    const p = n.parentNode;
    if (!p) return null;
    const i = p.childNodes.indexOf(n);
    return i !== -1 ? (p.childNodes[i + d] ?? null) : null;
  };
  const elSib = (n: MinNode, d: -1 | 1): MinNode | null => {
    for (let c = sib(n, d); c; c = sib(c, d)) {
      if (c.nodeType === 1) return c;
    }
    return null;
  };
  const textOf = (n: MinNode): string =>
    n.nodeType === 3 ? (n.nodeValue ?? '') : n.childNodes.map(textOf).join('');
  const query = (root: MinNode, sel: string, first: boolean): MinEl[] => {
    const out: MinEl[] = [];
    const walk = (p: MinNode) => {
      for (const c of p.childNodes) {
        if (first && out.length) return;
        if (c.nodeType === 1) {
          if (matchesSel(c, sel)) {
            out.push(c as MinEl);
            if (first) return;
          }
          walk(c);
        }
      }
    };
    walk(root);
    return out;
  };

  const makeTxt = (text: string): MinTxt => {
    const n: MinTxt = {
      childNodes: [],
      get data() {
        return n.nodeValue ?? '';
      },
      set data(v: string) {
        n.nodeValue = String(v);
      },
      isSameNode: (o: unknown) => o === n,
      get nextSibling() {
        return sib(n, 1);
      },
      nodeName: '#text',
      nodeType: 3,
      nodeValue: text,
      ownerDocument: doc,
      get parentElement() {
        return n.parentNode?.nodeType === 1 ? n.parentNode : null;
      },
      parentNode: null,
      get previousSibling() {
        return sib(n, -1);
      },
      remove: () => detach(n),
      replaceWith: (...xs: Array<MinNode | string>) => {
        const p = n.parentNode;
        if (!p) return;
        const i = p.childNodes.indexOf(n);
        if (i === -1) return;
        p.childNodes.splice(i, 1);
        n.parentNode = null;
        insertAt(p, i, xs);
      },
      get textContent() {
        return n.nodeValue ?? '';
      },
      set textContent(v: string) {
        n.nodeValue = String(v);
      },
    };
    return n;
  };

  const makeEl = (rawTag: string): MinEl => {
    const tag = rawTag.toLowerCase();
    const attrs = new Map<string, string>();
    const el: MinEl = {
      append: (...xs: Array<MinNode | string>) =>
        insertAt(el, el.childNodes.length, xs),
      appendChild: (c: MinNode) => {
        insertAt(el, el.childNodes.length, [c]);
        return c;
      },
      get attributes() {
        return [...attrs.entries()].map(([name, value]) => ({ name, value }));
      },
      attrs,
      before: (...xs: Array<MinNode | string>) => {
        const p = el.parentNode;
        if (!p) return;
        const i = p.childNodes.indexOf(el);
        if (i !== -1) insertAt(p, i, xs);
      },
      childNodes: [],
      get children() {
        return el.childNodes.filter((c) => c.nodeType === 1);
      },
      get className() {
        return attrs.get('class') ?? '';
      },
      set className(v: string) {
        attrs.set('class', String(v));
      },
      closest: (sel: string) => {
        for (let c: MinNode | null = el; c; c = c.parentNode) {
          if (c.nodeType === 1 && matchesSel(c, sel)) return c;
        }
        return null;
      },
      get firstChild() {
        return el.childNodes[0] ?? null;
      },
      get firstElementChild() {
        return el.childNodes.find((c) => c.nodeType === 1) ?? null;
      },
      getAttribute: (k: string) => attrs.get(k.toLowerCase()) ?? null,
      getAttributeNames: () => [...attrs.keys()],
      hasAttribute: (k: string) => attrs.has(k.toLowerCase()),
      get id() {
        return attrs.get('id') ?? '';
      },
      set id(v: string) {
        attrs.set('id', String(v));
      },
      isSameNode: (o: unknown) => o === el,
      get lastChild() {
        return el.childNodes.at(-1) ?? null;
      },
      get lastElementChild() {
        for (let i = el.childNodes.length - 1; i >= 0; i -= 1) {
          if (el.childNodes[i]?.nodeType === 1) return el.childNodes[i];
        }
        return null;
      },
      localName: tag,
      matches: (sel: string) => matchesSel(el, sel),
      namespaceURI: HTML_NS,
      get nextElementSibling() {
        return elSib(el, 1);
      },
      get nextSibling() {
        return sib(el, 1);
      },
      nodeName: tag.toUpperCase(),
      nodeType: 1,
      nodeValue: null,
      ownerDocument: doc,
      get parentElement() {
        return el.parentNode?.nodeType === 1 ? el.parentNode : null;
      },
      parentNode: null,
      get previousElementSibling() {
        return elSib(el, -1);
      },
      get previousSibling() {
        return sib(el, -1);
      },
      querySelector: (sel: string) => query(el, sel, true)[0] ?? null,
      querySelectorAll: (sel: string) => query(el, sel, false),
      remove: () => detach(el),
      removeAttribute: (k: string) => {
        attrs.delete(k.toLowerCase());
      },
      replaceChildren: (...xs: Array<MinNode | string>) => {
        for (const c of el.childNodes) c.parentNode = null;
        el.childNodes.length = 0;
        insertAt(el, 0, xs);
      },
      replaceWith: (...xs: Array<MinNode | string>) => {
        const p = el.parentNode;
        if (!p) return;
        const i = p.childNodes.indexOf(el);
        if (i === -1) return;
        p.childNodes.splice(i, 1);
        el.parentNode = null;
        insertAt(p, i, xs);
      },
      setAttribute: (k: string, v: string) => {
        attrs.set(k.toLowerCase(), String(v));
      },
      tag,
      tagName: tag.toUpperCase(),
      get textContent() {
        return textOf(el);
      },
      set textContent(v: string) {
        for (const c of el.childNodes) c.parentNode = null;
        el.childNodes.length = 0;
        if (v) insertAt(el, 0, [String(v)]);
      },
    };
    if (tag === 'template') {
      const frag: MinNode & {
        append: (...xs: Array<MinNode | string>) => void;
      } = {
        append: (...xs: Array<MinNode | string>) =>
          insertAt(frag, frag.childNodes.length, xs),
        childNodes: [],
        nodeType: 11,
        nodeValue: null,
        ownerDocument: doc,
        parentNode: null,
      };
      el.content = frag;
    }
    return el;
  };

  const doc = {
    body: null as unknown as MinEl,
    createElement: makeEl,
    createTextNode: makeTxt,
    documentElement: null as unknown as MinEl,
    getElementById: (id: string) => query(doc.body, `#${id}`, true)[0] ?? null,
    nodeType: 9 as const,
    querySelector: (sel: string) => query(doc.body, sel, true)[0] ?? null,
    querySelectorAll: (sel: string) => query(doc.body, sel, false),
  };
  doc.documentElement = makeEl('html');
  doc.body = makeEl('body');
  insertAt(doc.documentElement, 0, [doc.body]);
  return doc as unknown as Document;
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
  const targetDoc = getTargetDocument() ?? createMinimalHtmlDocument();
  return {
    diagnostics: parsed.ast.diagnostics,
    ok: true,
    plainText,
    root: materializeHtmlAst(parsed.ast, targetDoc),
  };
};

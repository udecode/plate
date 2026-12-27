import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../core';
import { canvasWhite } from './html-inline-style';
import { parseStyleDeclarations as parseCss } from './html-parse';
import { words } from './html-scan';

export const A = 'data-editor-html-';
const SHARED_KEYS =
  'backgroundColor bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading horizontalRule image indent italic kbd lineHeight link list pageFlow paragraphBorder paragraphShading script strikethrough table tableCell textAlign underline';
export const BUILTIN_KEYS =
  /*#__PURE__*/
  words(`${SHARED_KEYS} align blockquote paragraph summary tableRow`);
export const KNOWN_DECODE_KEYS =
  /*#__PURE__*/
  words(`${SHARED_KEYS} highlight hr mediaEmbed`);
export const INLINE_TAGS =
  /*#__PURE__*/
  words(
    'a abbr b bdi bdo br button cite code data datalist del dfn em font i img input ins kbd label mark noscript q rp rt ruby s samp slot small span strike strong sub sup time u var wbr'
  );
export const MARK_TAG: Record<string, string> = {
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
export const STYLE_MARKS = [
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
] as const;
export const PX_UNIT: Record<string, number> = {
  cm: 96 / 2.54,
  em: 16,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
  rem: 16,
};
export const MONO_RE = /^(?:['"]?)(?:consolas|courier\s+new|monospace)\b/i;
export const CONTENT_SYM = Symbol('editor.html.content');
export const NOOP = () => {};
export const byteLen = (s: string) => new TextEncoder().encode(s).length;

export const leaf = (text = ''): TextNode => ({ text });
export const emptyP = (): ElementNode => ({
  children: [leaf()],
  type: 'paragraph',
});
export const nonEmpty = (c: readonly Descendant[]): Descendant[] =>
  c.length ? [...c] : [leaf()];
export const hasIndent = (n: Descendant) =>
  isElementNode(n) &&
  (n.indent !== undefined ||
    n.indentStart !== undefined ||
    n.indentEnd !== undefined ||
    n.firstLineIndent !== undefined ||
    n.listType !== undefined);
export const plainOf = (n: Descendant): string =>
  isTextNode(n) ? n.text : n.children.map(plainOf).join('');
export const ga = (e: Element, k: string) => e.getAttribute(k);
export const cssOf = (e: Element) => {
  const s = ga(e, 'style');
  return s ? parseCss(s) : {};
};
export const posNum = (v?: string | null) => {
  const n = v ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
export const safeInt = (v?: string | null) => {
  const n = v != null && v !== '' ? Number(v) : Number.NaN;
  return Number.isSafeInteger(n) ? n : undefined;
};
export const tagOf = (e: Element) =>
  (e.localName || e.tagName || '').toLowerCase();
export const isEl = (n: Node): n is Element => n.nodeType === 1;
export const isTxt = (n: Node): n is Text => n.nodeType === 3;
export const isWs = (n: Node) => isTxt(n) && !(n.nodeValue ?? '').trim();
export const asFn = <T>(v: unknown) =>
  typeof v === 'function' ? (v as T) : undefined;
export const flattenCols = (ns: readonly Descendant[]): Descendant[] =>
  ns.flatMap((n) =>
    !isElementNode(n)
      ? [n]
      : n.type === 'columnGroup'
        ? n.children.flatMap((c) =>
            isElementNode(c) && c.type === 'column'
              ? flattenCols(c.children)
              : flattenCols([c])
          )
        : [{ ...n, children: flattenCols(n.children) }]
  );

export const mergeLeaves = (list: readonly Descendant[]): Descendant[] => {
  const out: Descendant[] = [];
  for (const n of list) {
    const p = out.at(-1);
    if (isTextNode(n) && p && isTextNode(p)) {
      const ks = Object.keys(p);
      if (
        ks.length === Object.keys(n).length &&
        ks.every((k) => k === 'text' || p[k] === n[k])
      ) {
        out[out.length - 1] = { ...p, text: p.text + n.text };
        continue;
      }
    }
    out.push(n);
  }
  return out;
};

export const readAttrs = (el: Element) =>
  Object.fromEntries(
    Array.from(el.attributes, (a) => [a.name.toLowerCase(), a.value])
  );

export const wrapEl = (el: Element): Element =>
  new Proxy(el, {
    get(t, p) {
      if (p === 'children') return Array.from(t.children, wrapEl);
      if (p === 'attributes') return readAttrs(t);
      if (p === 'style') {
        const css = cssOf(t);
        const o: Record<string, unknown> = {
          getPropertyValue: (k: string) => css[k.toLowerCase()] ?? '',
        };
        for (const [k, v] of Object.entries(css)) {
          o[k] = v;
          o[k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
        }
        return o;
      }
      const v = Reflect.get(t, p, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });

export const stripLiCheckbox = (listTag: string, li: Element) => {
  if (/^(?:true|false)$/.test(ga(li, `${A}checked`) ?? '')) return;
  const cb = li.querySelector('input[type="checkbox"],.checkbox');
  let state: boolean | undefined;
  if (cb && !cb.closest('ul,ol')?.isSameNode(li) && cb.closest('li') === li) {
    state =
      tagOf(cb) === 'input'
        ? cb.hasAttribute('checked')
        : (ga(cb, 'class')?.split(/\s+/).includes('checkbox-on') ?? false);
    const nx = cb.nextSibling;
    cb.remove();
    if (tagOf(cb) === 'input' && nx && isTxt(nx)) {
      nx.nodeValue = (nx.nodeValue ?? '').replace(/^\s+/, '');
    }
  } else if (listTag === 'ul') {
    const findTxt = (p: Element): Text | null => {
      for (let c = p.firstChild; c; c = c.nextSibling) {
        if (isTxt(c)) {
          if ((c.nodeValue ?? '').trim()) return c;
        } else if (isEl(c) && /^(?:p|div|span|label)$/.test(tagOf(c))) {
          const f = findTxt(c);
          if (f) return f;
        } else if (isEl(c)) return null;
      }
      return null;
    };
    const t = findTxt(li);
    const m = t ? /^\s*\[([ xX])\](?:\s+|$)/.exec(t.nodeValue ?? '') : null;
    if (t && m) {
      state = m[1].toLowerCase() === 'x';
      t.nodeValue = (t.nodeValue ?? '').slice(m[0].length);
    }
  }
  if (state !== undefined) {
    li.setAttribute(`${A}checked`, String(state));
    li.setAttribute(`${A}list-type`, 'task');
  }
};

export const hasShadeBg = (css: Readonly<Record<string, string>>) => {
  const bg = (css['background-color'] ?? css.background ?? '')
    .trim()
    .toLowerCase();
  return Boolean(
    bg && !/^(?:transparent|none|initial|unset)$/.test(bg) && !canvasWhite(bg)
  );
};

export const normalizeInlineVoidSpacers = (
  children: readonly Descendant[]
): Descendant[] => {
  const merged = mergeLeaves(children);
  if (!merged.length) return [leaf()];
  const out: Descendant[] = [];
  for (const child of merged) {
    const prev = out.at(-1);
    if (isElementNode(child)) {
      if (!prev || isElementNode(prev)) out.push(leaf());
      out.push(child);
    } else out.push(child);
  }
  if (isElementNode(out.at(-1))) out.push(leaf());
  return out;
};

export const decodePreBlock = (
  cur: Element,
  listProps?: Record<string, unknown>
): ElementNode => {
  const codeEl = cur.querySelector('code');
  const langOf = (e: Element) =>
    ga(e, `${A}language`) ||
    ga(e, 'data-lang') ||
    ga(e, 'class')?.match(/(?:^|\s)language-([^\s]+)/)?.[1] ||
    undefined;
  const language = langOf(cur) ?? (codeEl ? langOf(codeEl) : undefined);
  const meta = ga(cur, `${A}code-meta`);
  let text = '';
  const walk = (p: Node) => {
    for (let c = p.firstChild; c; c = c.nextSibling) {
      if (isTxt(c)) text += c.nodeValue ?? '';
      else if (isEl(c)) {
        const t = tagOf(c);
        if (t === 'select' || t === 'button') continue;
        if (t === 'br') text += '\n';
        else {
          const sep = /^(?:div|h[1-6]|li|p)$/.test(t);
          if (sep && text && !text.endsWith('\n')) text += '\n';
          walk(c);
          if (sep && c.nextSibling && !text.endsWith('\n')) text += '\n';
        }
      }
    }
  };
  walk(cur);
  text = text.replace(/\r\n?/g, '\n');
  const tr = safeInt(ga(cur, `${A}code-trailing-newlines`));
  if (tr && tr > 0) {
    const ct = text.match(/\n+$/)?.[0].length ?? 0;
    if (ct < tr) text += '\n'.repeat(tr - ct);
  }
  return {
    ...listProps,
    ...(language && { language }),
    ...(meta && { meta }),
    children: [leaf(text)],
    type: 'codeBlock',
  };
};

export const toSlice = (r: {
  inlineOnly: boolean;
  nodes: Descendant[];
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}) => ({
  content:
    r.inlineOnly &&
    r.nodes.length === 1 &&
    isElementNode(r.nodes[0]) &&
    r.nodes[0].type === 'paragraph'
      ? r.nodes[0].children
      : r.nodes,
  openEnd: 0,
  openStart: 0,
  ...(r.roots && { roots: r.roots }),
});

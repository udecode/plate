import {
  decodeCssEscapeAt,
  isCssWhitespaceChar,
  stepCssEscape,
} from '../interchange/css-safety';
import {
  domFirstChild,
  domGetAttribute,
  domNamespaceURI,
  domNextSibling,
  domNodeType,
  domParentElement,
  domPreviousElementSibling,
  domRemove,
  domSetAttribute,
  domTagName,
  domTextContent,
} from './html-dom.internal';
import {
  forEachStyleRule,
  MAX_CSS_MATCHED_DECLARATIONS,
  MAX_CSS_MATCHES_PER_RULE,
  MAX_CSS_SELECTOR_COMPOUNDS,
  MAX_INLINED_STYLE_BYTES,
  type MatchedDeclaration,
  mergeInlinedStyle,
  NON_STYLE_CONTAINER_TAGS,
  type ParsedDeclaration,
  shouldInlineStyleElement,
} from './htmlCssCommon.internal';
import { DEFAULT_TEXT_PARSE_LIMITS } from './htmlLimits.internal';
import type { HtmlParseLimits } from './types';

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const MAX_EVAL_STEPS = 500_000;
const WS_RE = /\s+/;
const TWO_CHAR_OPS = new Set(['~=', '|=', '^=', '$=', '*=']);

type AttrOp = '$=' | '*=' | '=' | '^=' | '|=' | '~=';
type AttrMatcher = Readonly<{
  caseInsensitive: boolean;
  name: string;
  operator?: AttrOp;
  value?: string;
}>;
type CompoundSelector = Readonly<{
  attrs: readonly AttrMatcher[];
  classes: readonly string[];
  ids: readonly string[];
  tag?: string;
}>;
type SelectorCombinator = ' ' | '+' | '>' | '~';
type ParsedSelector = Readonly<{
  combinators: readonly SelectorCombinator[];
  compounds: readonly CompoundSelector[];
  specificity: number;
}>;
type ParsedStyleRule = Readonly<{
  declarations: readonly ParsedDeclaration[];
  order: number;
  selectors: readonly ParsedSelector[];
}>;

type NodeAdapter<TNode extends object> = Readonly<{
  getAttr: (node: TNode, name: string) => string | undefined;
  getParent: (node: TNode) => TNode | null;
  getPreviousElementSibling: (node: TNode) => TNode | null;
  getTagName: (node: TNode) => string;
  setStyle: (node: TNode, value: string) => void;
}>;

export type TreeWalkerAdapter<
  TRoot extends object,
  TNode extends object,
> = NodeAdapter<TNode> &
  Readonly<{
    forEachChildElement: (
      parent: TRoot | TNode,
      visit: (child: TNode) => void
    ) => void;
    getStyleText: (node: TNode) => string;
    isHtmlElement: (node: TNode) => boolean;
    onElementVisited?: (child: TNode, previousElement: TNode | null) => void;
    removeStyleNode?: (node: TNode) => void;
  }>;

export type InlineStyleSheetStats = Readonly<{
  evalSteps: number;
  inlinedStyleBytes: number;
  matchedDeclarations: number;
}>;

const EMPTY_STATS: InlineStyleSheetStats = {
  evalSteps: 0,
  inlinedStyleBytes: 0,
  matchedDeclarations: 0,
};

const skipWs = (s: string, start: number) => {
  let pos = start;
  while (pos < s.length && isCssWhitespaceChar(s[pos])) pos += 1;
  return pos;
};

const readIdent = (s: string, start: number) => {
  let i = start;
  let value = '';
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      const dec = decodeCssEscapeAt(s, i);
      if (!dec) break;
      value += dec.char;
      i = dec.end;
    } else if (/^[A-Za-z0-9_-]$/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      value += ch;
      i += 1;
    } else break;
  }
  return value ? { end: i, value } : null;
};

const parseAttrSel = (
  s: string,
  start: number
): { end: number; matcher: AttrMatcher } | null => {
  let i = skipWs(s, start + 1);
  const tok = readIdent(s, i);
  if (!tok) return null;
  const name = tok.value.toLowerCase();
  i = skipWs(s, tok.end);
  if (s[i] === ']') {
    return { end: i + 1, matcher: { caseInsensitive: false, name } };
  }
  const two = s.slice(i, i + 2);
  let operator: AttrOp;
  if (TWO_CHAR_OPS.has(two)) {
    operator = two as AttrOp;
    i += 2;
  } else if (s[i] === '=') {
    operator = '=';
    i += 1;
  } else return null;
  i = skipWs(s, i);
  let value = '';
  if (s[i] === '"' || s[i] === "'") {
    const q = s[i];
    i += 1;
    while (i < s.length && s[i] !== q) {
      if (s[i] === '\\') {
        const dec = decodeCssEscapeAt(s, i);
        if (dec) {
          value += dec.char;
          i = dec.end;
        } else i = stepCssEscape(s, i);
      } else {
        value += s[i];
        i += 1;
      }
    }
    if (s[i] !== q) return null;
    i += 1;
  } else {
    const vs = i;
    while (i < s.length && s[i] !== ']' && !isCssWhitespaceChar(s[i])) {
      if (s[i] === '\\') {
        const dec = decodeCssEscapeAt(s, i);
        if (!dec) return null;
        value += dec.char;
        i = dec.end;
      } else {
        value += s[i];
        i += 1;
      }
    }
    if (i === vs) return null;
  }
  i = skipWs(s, i);
  let caseInsensitive = false;
  const flag = s[i]?.toLowerCase();
  if (flag === 'i' || flag === 's') {
    caseInsensitive = flag === 'i';
    i = skipWs(s, i + 1);
  }
  return s[i] === ']'
    ? { end: i + 1, matcher: { caseInsensitive, name, operator, value } }
    : null;
};

const parseSelector = (raw: string): ParsedSelector | null => {
  const s = raw.trim();
  if (!s) return null;
  const compounds: CompoundSelector[] = [];
  const combinators: SelectorCombinator[] = [];
  let idsTotal = 0;
  let clsAttrTotal = 0;
  let tagsTotal = 0;
  for (let i = 0; i < s.length;) {
    if (compounds.length >= MAX_CSS_SELECTOR_COMPOUNDS) return null;
    let tag: string | undefined;
    const ids: string[] = [];
    const classes: string[] = [];
    const attrs: AttrMatcher[] = [];
    let any = false;
    if (s[i] === '*') {
      any = true;
      i += 1;
    } else if (!'.#[:'.includes(s[i])) {
      const tok = readIdent(s, i);
      if (!tok) return null;
      tag = tok.value.toLowerCase();
      tagsTotal += 1;
      any = true;
      i = tok.end;
    }
    while (i < s.length) {
      const ch = s[i];
      if (ch === '#' || ch === '.') {
        const tok = readIdent(s, i + 1);
        if (!tok) return null;
        if (ch === '#') {
          ids.push(tok.value);
          idsTotal += 1;
        } else {
          classes.push(tok.value);
          clsAttrTotal += 1;
        }
        any = true;
        i = tok.end;
      } else if (ch === '[') {
        const parsed = parseAttrSel(s, i);
        if (!parsed) return null;
        attrs.push(parsed.matcher);
        clsAttrTotal += 1;
        any = true;
        i = parsed.end;
      } else if (
        isCssWhitespaceChar(ch) ||
        ch === '>' ||
        ch === '+' ||
        ch === '~'
      ) {
        break;
      } else return null;
    }
    if (!any) return null;
    compounds.push({ attrs, classes, ids, tag });
    const nextIdx = skipWs(s, i);
    const sawSpace = nextIdx > i;
    i = nextIdx;
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === '>' || ch === '+' || ch === '~') {
      combinators.push(ch);
      i = skipWs(s, i + 1);
      if (i >= s.length) return null;
    } else if (sawSpace) combinators.push(' ');
    else return null;
  }
  return compounds.length && combinators.length === compounds.length - 1
    ? {
        combinators,
        compounds,
        specificity:
          Math.min(idsTotal, 999) * 1_000_000 +
          Math.min(clsAttrTotal, 999) * 1000 +
          Math.min(tagsTotal, 999),
      }
    : null;
};

const matchesAttr = (actual: string | undefined, m: AttrMatcher): boolean => {
  if (actual === undefined) return false;
  if (!m.operator) return true;
  const l = m.caseInsensitive ? actual.toLowerCase() : actual;
  const r = m.caseInsensitive ? (m.value ?? '').toLowerCase() : (m.value ?? '');
  if (m.operator === '=') return l === r;
  if (m.operator === '|=') return l === r || l.startsWith(`${r}-`);
  if (!r) return false;
  if (m.operator === '^=') return l.startsWith(r);
  if (m.operator === '$=') return l.endsWith(r);
  if (m.operator === '*=') return l.includes(r);
  return (
    m.operator === '~=' && !WS_RE.test(r) && l.trim().split(WS_RE).includes(r)
  );
};

const matchesCompound = <TNode extends object>(
  n: TNode,
  c: CompoundSelector,
  a: NodeAdapter<TNode>
): boolean => {
  if (c.tag && a.getTagName(n) !== c.tag) return false;
  if (c.ids.length) {
    const id = a.getAttr(n, 'id');
    if (!id || c.ids.some((e) => id !== e)) return false;
  }
  if (c.classes.length) {
    const cls = a.getAttr(n, 'class');
    if (!cls) return false;
    const toks = cls.trim().split(WS_RE);
    if (c.classes.some((e) => !toks.includes(e))) return false;
  }
  return c.attrs.every((attr) => matchesAttr(a.getAttr(n, attr.name), attr));
};

const matchesSelectorFrom = <TNode extends object>(
  node: TNode,
  sel: ParsedSelector,
  idx: number,
  adapter: NodeAdapter<TNode>,
  failed: Map<TNode, number>,
  budget: { remaining: number }
): boolean => {
  if (budget.remaining <= 0) return false;
  const bit = 1 << idx;
  const known = failed.get(node) ?? 0;
  if ((known & bit) !== 0) return false;
  budget.remaining -= 1;
  if (!matchesCompound(node, sel.compounds[idx], adapter)) {
    failed.set(node, known | bit);
    return false;
  }
  if (idx === 0) return true;
  const comb = sel.combinators[idx - 1];
  const step =
    comb === '>' || comb === ' '
      ? adapter.getParent
      : adapter.getPreviousElementSibling;
  const recurse = comb === ' ' || comb === '~';
  for (
    let cur = step(node);
    cur && budget.remaining > 0;
    cur = recurse ? step(cur) : null
  ) {
    if (matchesSelectorFrom(cur, sel, idx - 1, adapter, failed, budget)) {
      return true;
    }
  }
  failed.set(node, (failed.get(node) ?? 0) | bit);
  return false;
};

const pushMap = <TNode extends object>(
  map: Map<string, TNode[]>,
  k: string,
  n: TNode
) => {
  let list = map.get(k);
  if (!list) map.set(k, (list = []));
  list.push(n);
};

export const inlineStyleSheetsInTree = <
  TRoot extends object,
  TNode extends object,
>(
  root: TRoot,
  adapter: TreeWalkerAdapter<TRoot, TNode>,
  limits?: Partial<HtmlParseLimits>
): InlineStyleSheetStats => {
  const styleNodes: TNode[] = [];
  const styleTexts: string[] = [];
  const collect = (parent: TRoot | TNode) => {
    adapter.forEachChildElement(parent, (child) => {
      if (!adapter.isHtmlElement(child)) return;
      const tag = adapter.getTagName(child);
      if (tag === 'style') {
        if (adapter.removeStyleNode) styleNodes.push(child);
        if (shouldInlineStyleElement((n) => adapter.getAttr(child, n))) {
          const text = adapter.getStyleText(child);
          if (text.trim()) styleTexts.push(text);
        }
        return;
      }
      if (!NON_STYLE_CONTAINER_TAGS.has(tag)) collect(child);
    });
  };
  collect(root);

  const rules: ParsedStyleRule[] = [];
  if (styleTexts.length) {
    forEachStyleRule(
      styleTexts,
      limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes,
      (parts, declarations, order) => {
        const selectors = parts
          .map(parseSelector)
          .filter((s): s is ParsedSelector => s !== null);
        if (!selectors.length) return false;
        rules.push({ declarations, order, selectors });
        return true;
      }
    );
  }
  let stats: InlineStyleSheetStats = EMPTY_STATS;

  if (rules.length) {
    const all: TNode[] = [];
    const byId = new Map<string, TNode[]>();
    const byClass = new Map<string, TNode[]>();
    const byTag = new Map<string, TNode[]>();
    const walk = (parent: TRoot | TNode) => {
      let prev: TNode | null = null;
      adapter.forEachChildElement(parent, (child) => {
        adapter.onElementVisited?.(child, prev);
        prev = child;
        if (!adapter.isHtmlElement(child)) return;
        const tag = adapter.getTagName(child);
        if (NON_STYLE_CONTAINER_TAGS.has(tag)) return;
        all.push(child);
        pushMap(byTag, tag, child);
        const id = adapter.getAttr(child, 'id');
        if (id) pushMap(byId, id, child);
        const cls = adapter.getAttr(child, 'class');
        if (cls) {
          for (const tok of new Set(cls.trim().split(WS_RE))) {
            if (tok) pushMap(byClass, tok, child);
          }
        }
        walk(child);
      });
    };
    walk(root);

    if (all.length) {
      const matchedByNode = new Map<TNode, MatchedDeclaration[]>();
      const budget = { remaining: MAX_EVAL_STEPS };
      let matchedDeclarations = 0;
      const over = () =>
        budget.remaining <= 0 ||
        matchedDeclarations >= MAX_CSS_MATCHED_DECLARATIONS;
      for (const rule of rules) {
        if (over()) break;
        let matchedCount = 0;
        for (const sel of rule.selectors) {
          if (over() || matchedCount >= MAX_CSS_MATCHES_PER_RULE) break;
          const leaf = sel.compounds.at(-1);
          const cands = !leaf
            ? []
            : leaf.ids.length
              ? (byId.get(leaf.ids[0]) ?? [])
              : leaf.classes.length
                ? (byClass.get(leaf.classes[0]) ?? [])
                : leaf.tag
                  ? (byTag.get(leaf.tag) ?? [])
                  : all;
          const failed = new Map<TNode, number>();
          for (const node of cands) {
            if (over() || matchedCount >= MAX_CSS_MATCHES_PER_RULE) break;
            if (
              !matchesSelectorFrom(
                node,
                sel,
                sel.compounds.length - 1,
                adapter,
                failed,
                budget
              )
            ) {
              continue;
            }
            matchedCount += 1;
            let list = matchedByNode.get(node);
            if (!list) matchedByNode.set(node, (list = []));
            for (
              let dIdx = 0;
              dIdx < rule.declarations.length && !over();
              dIdx += 1
            ) {
              const decl = rule.declarations[dIdx];
              budget.remaining -= 1;
              matchedDeclarations += 1;
              list.push({
                declOrder: dIdx,
                important: decl.important,
                raw: decl.raw,
                ruleOrder: rule.order,
                specificity: sel.specificity,
              });
            }
          }
        }
      }
      let inlinedStyleBytes = 0;
      for (const [node, matched] of matchedByNode) {
        if (inlinedStyleBytes >= MAX_INLINED_STYLE_BYTES) break;
        const merged = mergeInlinedStyle(
          adapter.getAttr(node, 'style'),
          matched
        );
        if (
          merged !== null &&
          inlinedStyleBytes + merged.length <= MAX_INLINED_STYLE_BYTES
        ) {
          inlinedStyleBytes += merged.length;
          adapter.setStyle(node, merged);
        }
      }
      stats = {
        evalSteps: MAX_EVAL_STEPS - budget.remaining,
        inlinedStyleBytes,
        matchedDeclarations,
      };
    }
  }
  if (adapter.removeStyleNode) {
    for (const node of styleNodes) adapter.removeStyleNode(node);
  }
  return stats;
};

const domWalker = (
  remove: boolean
): TreeWalkerAdapter<Document | Element, Element> => ({
  forEachChildElement: (p, visit) => {
    for (let c = domFirstChild(p); c;) {
      const next = domNextSibling(c);
      if (domNodeType(c) === 1) visit(c as Element);
      c = next;
    }
  },
  getAttr: (n, name) => domGetAttribute(n, name) ?? undefined,
  getParent: domParentElement,
  getPreviousElementSibling: domPreviousElementSibling,
  getStyleText: (n) => domTextContent(n) ?? '',
  getTagName: (n) => domTagName(n).toLowerCase(),
  isHtmlElement: (n) => {
    const ns = domNamespaceURI(n);
    return ns === null || ns === HTML_NS;
  },
  ...(remove ? { removeStyleNode: domRemove } : {}),
  setStyle: (n, v) => {
    domSetAttribute(n, 'style', v);
  },
});

const DOM_WALKER_REMOVE =
  /*#__PURE__*/
  domWalker(true);
const DOM_WALKER_KEEP =
  /*#__PURE__*/
  domWalker(false);

export const inlineHtmlDocumentStyleRules = (
  target: Document | Element,
  limits?: Partial<HtmlParseLimits>,
  options?: Readonly<{ removeStyleNodes?: boolean }>
): InlineStyleSheetStats =>
  inlineStyleSheetsInTree(
    target,
    options?.removeStyleNodes !== false ? DOM_WALKER_REMOVE : DOM_WALKER_KEEP,
    limits
  );

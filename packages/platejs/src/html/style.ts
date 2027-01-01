import { getOrInit } from '../core/plugin-utils';
import { words } from '../core/render-values';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../interchange/conversion-laws';
import * as CS from '../interchange/css-safety';
import { getHtmlByteLength, real } from './engine/dom';
import { createMatcher, parseSelector, type Selector } from './engine/selector';
import type { HtmlParseLimits } from './types';

export { createStyleReader, isRawSpace } from './engine/read';
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const CLOSED_STYLE_TAGS =
  /*#__PURE__*/
  words('math noscript script style svg template textarea title');
type StyleDecl = Readonly<{ important: boolean; raw: string }>;
type StyleMatch = StyleDecl & Readonly<{ place: number; specificity: number }>;
const isScreenMedia = (m: string | null) =>
  !m?.trim() ||
  m.split(',').some((q) => /^\s*(?:only\s+)?(?:all|screen)\s*$/i.test(q));
const readDecls = (block: string, isSheet: boolean): StyleDecl[] =>
  CS.splitCssDeclarations(block, {
    maxItems: 256,
    skipNestedBlocks: true,
  }).flatMap((part) => {
    const p = CS.parseCssDeclaration(part);
    return !p || (isSheet && CS.isResourceBearingCss(p.value))
      ? []
      : [{ important: p.important, raw: `${p.property}: ${p.value}` }];
  });
const visitHtmlEls = (
  parent: Node,
  each: (el: Element, raw: Element) => boolean
): void => {
  for (let raw: Node | null = real(parent).firstChild; raw;) {
    const node = real(raw);
    const next = node.nextSibling;
    if (node.nodeType === 1) {
      const el = node as Element;
      if (
        (el.namespaceURI === null || el.namespaceURI === HTML_NS) &&
        each(el, raw as Element)
      ) {
        visitHtmlEls(raw, each);
      }
    }
    raw = next;
  }
};

/** Inlines matching `<style>` rules into element `style` attributes within parse limits. */
export const inlineHtmlDocumentStyleRules = (
  target: Node,
  limits?: Partial<HtmlParseLimits>,
  { removeStyleNodes = true }: Readonly<{ removeStyleNodes?: boolean }> = {}
) => {
  const [sheets, nodes]: [string[], Element[]] = [[], []];
  visitHtmlEls(target, (el) => {
    const tag = el.localName.toLowerCase();
    if (tag === 'style') {
      nodes.push(el);
      if (
        /^\s*(?:text\/css\s*)?$/i.test(el.getAttribute('type') ?? '') &&
        el.getAttribute('disabled') === null &&
        isScreenMedia(el.getAttribute('media'))
      ) {
        sheets.push(el.textContent ?? '');
      }
    }
    return !CLOSED_STYLE_TAGS.has(tag);
  });
  const rules: Array<{
    declarations: readonly StyleDecl[];
    selectors: readonly Selector[];
  }> = [];
  const readSheet = (css: string, depth: number) => {
    for (let at = 0; at < css.length && rules.length < 4000;) {
      while (at < css.length && /[\s}]/.test(css[at])) at += 1;
      if (at >= css.length) return;
      const start = at;
      const brace = css.indexOf('{', at);
      const semi = css[at] === '@' ? css.indexOf(';', at) : -1;
      if (brace === -1 || (semi !== -1 && semi < brace)) {
        at = semi === -1 ? css.length : semi + 1;
        continue;
      }
      const end = CS.skipBalancedCssBlock(css, brace);
      const head = css.slice(start, brace).trim();
      const body = css.slice(
        brace + 1,
        end > brace + 1 && css[end - 1] === '}' ? end - 1 : end
      );
      at = end;
      if (head.startsWith('@')) {
        const media = /^@media(?=\s|$)([^]*)$/i.exec(head);
        if (media && depth < 8 && isScreenMedia(media[1])) {
          readSheet(body, depth + 1);
        }
        continue;
      }
      const declarations = readDecls(body, true);
      const selectors = declarations.length
        ? CS.splitCssTopLevel(head, ',', 64).flatMap(
            (p) => parseSelector(p) ?? []
          )
        : [];
      if (selectors.length) rules.push({ declarations, selectors });
    }
  };
  let left = limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
  for (const sheet of sheets) {
    if (left <= 0) break;
    const css =
      getHtmlByteLength(sheet) > left
        ? sheet.slice(0, left).replace(/[\uD800-\uDBFF]$/, '')
        : sheet;
    left -= getHtmlByteLength(css);
    readSheet(CS.stripCssComments(css, { stripHtmlDelimiters: true }), 0);
  }
  const budget = { left: rules.length ? 500_000 : 0 };
  let [declared, inlined] = [0, 0];
  if (rules.length) {
    const index = new Map<string, Element[]>();
    const file = (k: string, el: Element) =>
      getOrInit(index, k, () => []).push(el);
    visitHtmlEls(target, (el, raw) => {
      const tag = el.localName.toLowerCase();
      if (CLOSED_STYLE_TAGS.has(tag)) return false;
      file('*', raw);
      file(tag, raw);
      if (el.getAttribute('id')) file(`#${el.getAttribute('id')}`, raw);
      for (const name of new Set(el.getAttribute('class')?.split(/\s+/))) {
        if (name) file(`.${name}`, raw);
      }
      return true;
    });
    const found = new Map<Element, StyleMatch[]>();
    const spent = () => budget.left <= 0 || declared >= 200_000;
    for (const { declarations, selectors } of rules) {
      let matched = 0;
      for (const sel of selectors) {
        const key = sel.last.ids[0]
          ? `#${sel.last.ids[0]}`
          : sel.last.classes[0]
            ? `.${sel.last.classes[0]}`
            : (sel.last.tag ?? '*');
        const matches = createMatcher(sel, budget);
        for (const el of index.get(key) ?? []) {
          if (spent() || matched >= 20_000) break;
          if (!matches(el)) continue;
          matched += 1;
          const all = getOrInit(found, el, () => []);
          for (const decl of declarations) {
            if (spent()) break;
            budget.left -= 1;
            all.push({
              ...decl,
              place: declared,
              specificity: sel.specificity,
            });
            declared += 1;
          }
        }
      }
    }
    for (const [raw, matches] of found) {
      const el = real(raw);
      matches.sort(
        (a, b) => a.specificity - b.specificity || a.place - b.place
      );
      const own = el.getAttribute('style');
      const css = own?.trim() ? CS.stripCssComments(own) : '';
      const inline = readDecls(css, false);
      const wr = (all: readonly StyleDecl[], imp: boolean) =>
        all
          .filter((d) => d.important === imp)
          .map(({ raw: r }) => (imp ? `${r} !important` : r));
      const lost =
        own &&
        CS.isResourceBearingCss(own) &&
        !CS.isResourceBearingCss(inline.map((d) => d.raw).join('; '))
          ? [css.trim()]
          : [];
      const style = [
        ...wr(matches, false),
        ...wr(inline, false),
        ...lost,
        ...wr(matches, true),
        ...wr(inline, true),
      ].join('; ');
      if (style && inlined + style.length <= 5 * 1024 * 1024) {
        inlined += style.length;
        el.setAttribute('style', style);
      }
    }
  }
  if (removeStyleNodes) nodes.forEach((n) => n.remove());
  return {
    evalSteps: rules.length ? 500_000 - budget.left : 0,
    inlinedStyleBytes: inlined,
    matchedDeclarations: declared,
  };
};

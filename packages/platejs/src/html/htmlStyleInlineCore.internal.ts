import {
  isCssWhitespaceChar,
  isResourceBearingCss,
  parseCssDeclaration,
  skipBalancedCssBlock,
  skipQuotedCssString,
  splitCssDeclarations,
  splitCssTopLevel,
  stepCssEscape,
  stripCssComments,
} from '../interchange/css-safety';
import { createMatcher, parseSelector, type Selector } from './engine/selector';
import { real } from './html-dom.internal';
import { words } from './html-scan';
import {
  DEFAULT_TEXT_PARSE_LIMITS,
  getHtmlByteLength,
} from './htmlLimits.internal';
import type { HtmlParseLimits } from './types';

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const MAX_AT_RULE_DEPTH = 8;
const MAX_DECLARATIONS_PER_RULE = 256;
const MAX_EVAL_STEPS = 500_000;
const MAX_INLINED_BYTES = 5 * 1024 * 1024;
const MAX_MATCHED_DECLARATIONS = 200_000;
const MAX_MATCHES_PER_RULE = 20_000;
const MAX_RULES = 4000;
const MAX_SELECTORS_PER_RULE = 64;
/** Elements whose content CSS of the page does not reach. */
const CLOSED =
  /*#__PURE__*/
  words('math noscript script style svg template textarea title');

type Declaration = Readonly<{ important: boolean; raw: string }>;
type Rule = Readonly<{
  declarations: readonly Declaration[];
  selectors: readonly Selector[];
}>;
type Match = Declaration & Readonly<{ place: number; specificity: number }>;
type InlineStyleSheetStats = Readonly<{
  evalSteps: number;
  inlinedStyleBytes: number;
  matchedDeclarations: number;
}>;

const isForScreen = (media: string | null): boolean =>
  !media?.trim() ||
  media
    .split(',')
    .some((query) => /^\s*(?:only\s+)?(?:all|screen)\s*$/i.test(query));

const isActiveSheet = (style: Element): boolean =>
  /^\s*(?:text\/css\s*)?$/i.test(style.getAttribute('type') ?? '') &&
  style.getAttribute('disabled') === null &&
  isForScreen(style.getAttribute('media'));

/** Visits the HTML elements below a node while `each` lets it go deeper. */
const visit = (
  parent: Node,
  each: (element: Element, raw: Element) => boolean
): void => {
  let raw: Node | null = real(parent).firstChild;
  while (raw) {
    const node = real(raw);
    const next = node.nextSibling;
    if (node.nodeType === 1) {
      const element = node as Element;
      const space = element.namespaceURI;
      const isHtml = space === null || space === HTML_NS;
      if (isHtml && each(element, raw as Element)) visit(raw, each);
    }
    raw = next;
  }
};
const nameOf = (element: Element) => element.localName.toLowerCase();

const readDeclarations = (block: string, isSheet: boolean): Declaration[] =>
  splitCssDeclarations(block, {
    maxItems: MAX_DECLARATIONS_PER_RULE,
    skipNestedBlocks: true,
  }).flatMap((part) => {
    const parsed = parseCssDeclaration(part);
    return !parsed || (isSheet && isResourceBearingCss(parsed.value))
      ? []
      : [
          {
            important: parsed.important,
            raw: `${parsed.property}: ${parsed.value}`,
          },
        ];
  });

/** The index of the first of two characters that stands outside of brackets. */
const findOutside = (css: string, from: number, stops: string): number => {
  let at = from;
  let depth = 0;
  while (at < css.length) {
    const char = css[at];
    if (char === '"' || char === "'") {
      at = skipQuotedCssString(css, at);
      continue;
    }
    if (char === '\\') {
      at = stepCssEscape(css, at);
      continue;
    }
    if (depth === 0 && stops.includes(char)) break;
    if (char === '(' || char === '[') depth += 1;
    else if ((char === ')' || char === ']') && depth > 0) depth -= 1;
    at += 1;
  }
  return at;
};

/** The start of a sheet that fits in so many bytes, without half of a character. */
const cut = (css: string, maxBytes: number): string => {
  if (getHtmlByteLength(css) <= maxBytes) return css;
  let [low, high] = [0, css.length];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (getHtmlByteLength(css.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return css.slice(0, low).replace(/[\uD800-\uDBFF]$/, '');
};

const readRules = (sheets: readonly string[], maxBytes: number): Rule[] => {
  const rules: Rule[] = [];
  const read = (css: string, depth: number): void => {
    let at = 0;
    while (rules.length < MAX_RULES) {
      while (
        at < css.length &&
        (isCssWhitespaceChar(css[at]) || css[at] === '}')
      ) {
        at += 1;
      }
      if (at >= css.length) return;
      const isAt = css[at] === '@';
      const start = at;
      at = findOutside(css, at, isAt ? ';{' : '{}');
      if (at >= css.length) return;
      if (css[at] !== '{') {
        at += 1;
        continue;
      }
      const head = css.slice(start, at);
      const end = skipBalancedCssBlock(css, at);
      const isClosed = end > at + 1 && css[end - 1] === '}';
      const body = css.slice(at + 1, isClosed ? end - 1 : end);
      at = end;
      if (isAt) {
        const media = /^@media(?=\s|$)([^]*)$/i.exec(head.trim());
        if (media && depth < MAX_AT_RULE_DEPTH && isForScreen(media[1])) {
          read(body, depth + 1);
        }
        continue;
      }
      const declarations = readDeclarations(body, true);
      if (!declarations.length) continue;
      const selectors = splitCssTopLevel(
        head,
        ',',
        MAX_SELECTORS_PER_RULE
      ).flatMap((part) => parseSelector(part) ?? []);
      if (selectors.length) rules.push({ declarations, selectors });
    }
  };
  let left = maxBytes;
  for (const sheet of sheets) {
    if (left <= 0) break;
    const css = cut(sheet, left);
    left -= getHtmlByteLength(css);
    read(stripCssComments(css, { stripHtmlDelimiters: true }), 0);
  }
  return rules;
};

/** One `style` value: sheets first, then the attribute, then all that is important. */
const cascade = (own: string | null, matches: Match[]): string | null => {
  matches.sort((a, b) => a.specificity - b.specificity || a.place - b.place);
  const css = own?.trim() ? stripCssComments(own) : '';
  const inline = readDeclarations(css, false);
  const write = (all: readonly Declaration[], important: boolean) =>
    all
      .filter((declaration) => declaration.important === important)
      .map(({ raw }) => (important ? `${raw} !important` : raw));
  const lost =
    own &&
    isResourceBearingCss(own) &&
    !isResourceBearingCss(inline.map(({ raw }) => raw).join('; '))
      ? [css.trim()]
      : [];
  return (
    [
      ...write(matches, false),
      ...write(inline, false),
      ...lost,
      ...write(matches, true),
      ...write(inline, true),
    ].join('; ') || null
  );
};

/** Moves the rules of all style sheets into the `style` of the elements they match. */
export const inlineHtmlDocumentStyleRules = (
  target: Node,
  limits?: Partial<HtmlParseLimits>,
  { removeStyleNodes = true }: Readonly<{ removeStyleNodes?: boolean }> = {}
): InlineStyleSheetStats => {
  const sheets: string[] = [];
  const nodes: Element[] = [];
  visit(target, (element) => {
    const tag = nameOf(element);
    if (tag === 'style') {
      nodes.push(element);
      if (isActiveSheet(element)) sheets.push(element.textContent ?? '');
    }
    return !CLOSED.has(tag);
  });
  const maxBytes = limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
  const rules = readRules(sheets, maxBytes);
  const budget = { left: rules.length ? MAX_EVAL_STEPS : 0 };
  let declared = 0;
  let inlined = 0;
  if (rules.length) {
    /** Elements by `#id`, `.class` and tag, and all of them as `*`. */
    const index = new Map<string, Element[]>();
    const file = (key: string, element: Element) => {
      const list = index.get(key);
      if (list) list.push(element);
      else index.set(key, [element]);
    };
    visit(target, (element, raw) => {
      const tag = nameOf(element);
      if (CLOSED.has(tag)) return false;
      const names = element.getAttribute('class')?.split(/\s+/) ?? [];
      const id = element.getAttribute('id');
      file('*', raw);
      file(tag, raw);
      if (id) file(`#${id}`, raw);
      for (const name of new Set(names)) if (name) file(`.${name}`, raw);
      return true;
    });
    const found = new Map<Element, Match[]>();
    const isSpent = () =>
      budget.left <= 0 || declared >= MAX_MATCHED_DECLARATIONS;
    for (const { declarations, selectors } of rules) {
      let matched = 0;
      for (const selector of selectors) {
        const { classes, ids, tag = '*' } = selector.last;
        const key = ids.length
          ? `#${ids[0]}`
          : classes.length
            ? `.${classes[0]}`
            : tag;
        const matches = createMatcher(selector, budget);
        for (const element of index.get(key) ?? []) {
          if (isSpent() || matched >= MAX_MATCHES_PER_RULE) break;
          if (!matches(element)) continue;
          matched += 1;
          const all = found.get(element) ?? [];
          found.set(element, all);
          for (const declaration of declarations) {
            if (isSpent()) break;
            budget.left -= 1;
            all.push({
              ...declaration,
              place: declared,
              specificity: selector.specificity,
            });
            declared += 1;
          }
        }
      }
    }
    for (const [raw, matches] of found) {
      const element = real(raw);
      const style = cascade(element.getAttribute('style'), matches);
      if (style === null || inlined + style.length > MAX_INLINED_BYTES) {
        continue;
      }
      inlined += style.length;
      element.setAttribute('style', style);
    }
  }
  if (removeStyleNodes) for (const node of nodes) node.remove();
  return {
    evalSteps: rules.length ? MAX_EVAL_STEPS - budget.left : 0,
    inlinedStyleBytes: inlined,
    matchedDeclarations: declared,
  };
};

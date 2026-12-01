import { defaultTreeAdapter, html, type DefaultTreeAdapterTypes } from 'parse5';

import { DEFAULT_TEXT_PARSE_LIMITS } from '../../../internal/plugin/conversionLaws';
import { isResourceBearingCss } from './htmlSafety';
import type { HtmlParseLimits } from './htmlTypes';

type HtmlAstElement = DefaultTreeAdapterTypes.Element;
type HtmlAstParentNode = DefaultTreeAdapterTypes.ParentNode;

const HTML_NAMESPACE = html.NS.HTML;
const MAX_RULES = 4000;
const MAX_SELECTORS_PER_RULE = 64;
const MAX_DECLARATIONS_PER_RULE = 256;
const MAX_SELECTOR_COMPOUNDS = 16;
const MAX_MATCHES_PER_RULE = 20_000;
const MAX_EVAL_STEPS = 500_000;
const CSS_PROPERTY_NAME_RE = /^(?:--[A-Za-z0-9_-]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/;
const IMPORTANT_SUFFIX_RE = /\s*!\s*important$/i;
const WHITESPACE_RE = /\s+/;
const NON_STYLE_CONTAINER_TAGS = new Set([
  'math',
  'noscript',
  'script',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
]);

type AttrOperator = '$=' | '*=' | '=' | '^=' | '|=' | '~=';

type AttrMatcher = Readonly<{
  caseInsensitive: boolean;
  name: string;
  operator?: AttrOperator;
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

type ParsedDeclaration = Readonly<{
  important: boolean;
  raw: string;
}>;

type ParsedStyleRule = Readonly<{
  declarations: readonly ParsedDeclaration[];
  order: number;
  selectors: readonly ParsedSelector[];
}>;

type MatchedDeclaration = Readonly<{
  declOrder: number;
  important: boolean;
  raw: string;
  ruleOrder: number;
  specificity: number;
}>;

type NodeAdapter<TNode extends object> = Readonly<{
  getAttr: (node: TNode, name: string) => string | undefined;
  getParent: (node: TNode) => TNode | null;
  getPreviousElementSibling: (node: TNode) => TNode | null;
  getTagName: (node: TNode) => string;
  setStyle: (node: TNode, value: string) => void;
}>;

type IndexedTree<TNode extends object> = Readonly<{
  all: readonly TNode[];
  byClass: ReadonlyMap<string, readonly TNode[]>;
  byId: ReadonlyMap<string, readonly TNode[]>;
  byTag: ReadonlyMap<string, readonly TNode[]>;
}>;

type StyleSheetParseState = {
  order: number;
  remainingBytes: number;
};

type EvalBudget = {
  remaining: number;
};

const isWhitespaceChar = (ch: string) =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

/**
 * Strip CSS comments and HTML comment delimiters outside quoted strings so
 * quoted attribute selectors such as `[data-note="<!--"]` remain intact.
 */
const stripCssComments = (input: string): string => {
  let out = '';
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '"' || ch === "'") {
      const quote = ch;

      out += ch;
      i += 1;

      while (i < input.length) {
        const inner = input[i];

        out += inner;
        i += 1;

        if (inner === '\\' && i < input.length) {
          out += input[i];
          i += 1;
          continue;
        }
        if (inner === quote) break;
      }
      continue;
    }

    if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);

      if (end === -1) break;
      out += ' ';
      i = end + 2;
      continue;
    }

    if (ch === '<' && input.startsWith('<!--', i)) {
      out += ' ';
      i += 4;
      continue;
    }

    if (ch === '-' && input.startsWith('-->', i)) {
      out += ' ';
      i += 3;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
};

const skipQuoted = (text: string, start: number): number => {
  const quote = text[start];
  let i = start + 1;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }

  return text.length;
};

const hasUnclosedQuote = (text: string): boolean => {
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;

      i += 1;
      let closed = false;

      while (i < text.length) {
        const inner = text[i];

        if (inner === '\\') {
          i += 2;
          continue;
        }
        if (inner === quote) {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) return true;
      continue;
    }
    i += 1;
  }

  return false;
};

const skipBalancedBlock = (text: string, start: number): number => {
  let depth = 1;
  let i = start + 1;

  while (i < text.length && depth > 0) {
    const ch = text[i];

    if (ch === '"' || ch === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    i += 1;
  }

  return i;
};

const splitTopLevel = (
  text: string,
  separator: string,
  maxItems: number
): string[] => {
  const items: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '"' || ch === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1;
    else if (
      ch === separator &&
      parenDepth === 0 &&
      bracketDepth === 0 &&
      braceDepth === 0
    ) {
      items.push(text.slice(start, i));
      start = i + 1;
      if (items.length >= maxItems) return items;
    }
    i += 1;
  }

  if (start <= text.length) {
    items.push(text.slice(start));
  }

  return items;
};

/**
 * Split top-level declarations inside a rule block while discarding CSS
 * Nesting child blocks (`&:hover { ... }`, nested `@media { ... }`) so nested
 * declarations never leak onto the outer selector.
 */
const splitTopLevelDeclarations = (block: string): string[] => {
  const items: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < block.length) {
    const ch = block[i];

    if (ch === '"' || ch === "'") {
      i = skipQuoted(block, i);
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
      i += 1;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '{') {
        i = skipBalancedBlock(block, i);
        start = i;
        continue;
      }
      if (ch === '}') {
        start = i + 1;
        i += 1;
        continue;
      }
      if (ch === ';') {
        items.push(block.slice(start, i));
        start = i + 1;
        if (items.length >= MAX_DECLARATIONS_PER_RULE) return items;
        i += 1;
        continue;
      }
    }
    i += 1;
  }

  if (start < block.length && items.length < MAX_DECLARATIONS_PER_RULE) {
    items.push(block.slice(start));
  }

  return items;
};

const findTopLevelColon = (declaration: string): number => {
  let parenDepth = 0;
  let i = 0;

  while (i < declaration.length) {
    const ch = declaration[i];

    if (ch === '"' || ch === "'") {
      i = skipQuoted(declaration, i);
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === ':' && parenDepth === 0) return i;
    i += 1;
  }

  return -1;
};

const parseDeclarations = (
  block: string,
  filterUnsafe: boolean
): ParsedDeclaration[] => {
  const parts = splitTopLevelDeclarations(block);
  const declarations: ParsedDeclaration[] = [];

  for (const part of parts) {
    const trimmed = part.trim();

    if (!trimmed) continue;

    const colonIndex = findTopLevelColon(trimmed);

    if (colonIndex <= 0) continue;

    const property = trimmed.slice(0, colonIndex).trim();

    if (!CSS_PROPERTY_NAME_RE.test(property)) continue;

    let value = trimmed.slice(colonIndex + 1).trim();

    if (!value || hasUnclosedQuote(value)) continue;

    let important = false;

    if (IMPORTANT_SUFFIX_RE.test(value)) {
      important = true;
      value = value.replace(IMPORTANT_SUFFIX_RE, '').trim();
    }

    if (!value) continue;
    if (filterUnsafe && isResourceBearingCss(value)) continue;

    declarations.push({
      important,
      raw: `${property}: ${value}`,
    });
  }

  return declarations;
};

const readCssIdentifier = (
  selector: string,
  start: number
): Readonly<{ end: number; value: string }> | null => {
  let i = start;
  let value = '';

  while (i < selector.length) {
    const ch = selector[i];

    if (ch === '\\' && i + 1 < selector.length) {
      value += selector[i + 1];
      i += 2;
      continue;
    }
    if (/^[A-Za-z0-9_-]$/.test(ch) || ch.charCodeAt(0) >= 0x80) {
      value += ch;
      i += 1;
      continue;
    }
    break;
  }

  return value.length > 0 ? { end: i, value } : null;
};

const parseAttributeSelector = (
  selector: string,
  start: number
): Readonly<{ end: number; matcher: AttrMatcher }> | null => {
  let i = start + 1;

  while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;

  const nameToken = readCssIdentifier(selector, i);

  if (!nameToken) return null;

  const name = nameToken.value.toLowerCase();

  i = nameToken.end;

  while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;

  if (selector[i] === ']') {
    return { end: i + 1, matcher: { caseInsensitive: false, name } };
  }

  let operator: AttrOperator | undefined;
  const twoChar = selector.slice(i, i + 2);

  if (
    twoChar === '~=' ||
    twoChar === '|=' ||
    twoChar === '^=' ||
    twoChar === '$=' ||
    twoChar === '*='
  ) {
    operator = twoChar;
    i += 2;
  } else if (selector[i] === '=') {
    operator = '=';
    i += 1;
  } else {
    return null;
  }

  while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;

  let value = '';

  if (selector[i] === '"' || selector[i] === "'") {
    const quote = selector[i];

    i += 1;

    while (i < selector.length && selector[i] !== quote) {
      if (selector[i] === '\\' && i + 1 < selector.length) {
        value += selector[i + 1];
        i += 2;
        continue;
      }
      value += selector[i];
      i += 1;
    }
    if (selector[i] !== quote) return null;
    i += 1;
  } else {
    const valueStart = i;

    while (
      i < selector.length &&
      selector[i] !== ']' &&
      !isWhitespaceChar(selector[i])
    ) {
      if (selector[i] === '\\' && i + 1 < selector.length) {
        value += selector[i + 1];
        i += 2;
        continue;
      }
      value += selector[i];
      i += 1;
    }
    if (i === valueStart) return null;
  }

  while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;

  let caseInsensitive = false;

  if (selector[i] === 'i' || selector[i] === 'I') {
    caseInsensitive = true;
    i += 1;
    while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;
  } else if (selector[i] === 's' || selector[i] === 'S') {
    i += 1;
    while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;
  }

  if (selector[i] !== ']') return null;

  return {
    end: i + 1,
    matcher: { caseInsensitive, name, operator, value },
  };
};

const parseSelector = (rawSelector: string): ParsedSelector | null => {
  const selector = rawSelector.trim();

  if (!selector) return null;

  const compounds: CompoundSelector[] = [];
  const combinators: SelectorCombinator[] = [];
  let idCount = 0;
  let classAndAttrCount = 0;
  let tagCount = 0;
  let i = 0;

  while (i < selector.length) {
    if (compounds.length >= MAX_SELECTOR_COMPOUNDS) return null;

    let tag: string | undefined;
    const ids: string[] = [];
    const classes: string[] = [];
    const attrs: AttrMatcher[] = [];
    let matchedAny = false;

    if (selector[i] === '*') {
      matchedAny = true;
      i += 1;
    } else if (
      selector[i] !== '.' &&
      selector[i] !== '#' &&
      selector[i] !== '[' &&
      selector[i] !== ':'
    ) {
      const tagToken = readCssIdentifier(selector, i);

      if (!tagToken) return null;
      tag = tagToken.value.toLowerCase();
      tagCount += 1;
      matchedAny = true;
      i = tagToken.end;
    }

    while (i < selector.length) {
      const ch = selector[i];

      if (ch === '#') {
        const token = readCssIdentifier(selector, i + 1);

        if (!token) return null;
        ids.push(token.value);
        idCount += 1;
        matchedAny = true;
        i = token.end;
        continue;
      }

      if (ch === '.') {
        const token = readCssIdentifier(selector, i + 1);

        if (!token) return null;
        classes.push(token.value);
        classAndAttrCount += 1;
        matchedAny = true;
        i = token.end;
        continue;
      }

      if (ch === '[') {
        const parsed = parseAttributeSelector(selector, i);

        if (!parsed) return null;
        attrs.push(parsed.matcher);
        classAndAttrCount += 1;
        matchedAny = true;
        i = parsed.end;
        continue;
      }

      if (isWhitespaceChar(ch) || ch === '>' || ch === '+' || ch === '~') {
        break;
      }

      return null;
    }

    if (!matchedAny) return null;

    compounds.push({ attrs, classes, ids, tag });

    let sawSpace = false;

    while (i < selector.length && isWhitespaceChar(selector[i])) {
      sawSpace = true;
      i += 1;
    }

    if (i >= selector.length) break;

    const next = selector[i];

    if (next === '>' || next === '+' || next === '~') {
      combinators.push(next);
      i += 1;
      while (i < selector.length && isWhitespaceChar(selector[i])) i += 1;
      if (i >= selector.length) return null;
    } else if (sawSpace) {
      combinators.push(' ');
    } else {
      return null;
    }
  }

  if (compounds.length === 0 || combinators.length !== compounds.length - 1) {
    return null;
  }

  const specificity =
    Math.min(idCount, 999) * 1_000_000 +
    Math.min(classAndAttrCount, 999) * 1000 +
    Math.min(tagCount, 999);

  return { combinators, compounds, specificity };
};

const parseStyleSheetInto = (
  rawCss: string,
  state: StyleSheetParseState,
  rules: ParsedStyleRule[]
): void => {
  if (
    !rawCss.trim() ||
    state.remainingBytes <= 0 ||
    rules.length >= MAX_RULES
  ) {
    return;
  }

  const bounded =
    rawCss.length > state.remainingBytes
      ? rawCss.slice(0, state.remainingBytes)
      : rawCss;

  state.remainingBytes -= bounded.length;

  const css = stripCssComments(bounded);
  let i = 0;

  while (i < css.length && rules.length < MAX_RULES) {
    while (i < css.length && (isWhitespaceChar(css[i]) || css[i] === '}')) {
      i += 1;
    }
    if (i >= css.length) break;

    if (css[i] === '@') {
      while (i < css.length && css[i] !== ';' && css[i] !== '{') {
        if (css[i] === '"' || css[i] === "'") {
          i = skipQuoted(css, i);
          continue;
        }
        if (css[i] === '\\') {
          i += 2;
          continue;
        }
        i += 1;
      }
      if (i >= css.length) break;
      i = css[i] === '{' ? skipBalancedBlock(css, i) : i + 1;
      continue;
    }

    const selectorStart = i;

    while (i < css.length && css[i] !== '{' && css[i] !== '}') {
      if (css[i] === '"' || css[i] === "'") {
        i = skipQuoted(css, i);
        continue;
      }
      if (css[i] === '\\') {
        i += 2;
        continue;
      }
      i += 1;
    }
    if (i >= css.length) break;
    if (css[i] === '}') {
      i += 1;
      continue;
    }

    const selectorListText = css.slice(selectorStart, i);
    const blockEnd = skipBalancedBlock(css, i);
    const blockContentEnd =
      blockEnd > i + 1 && css[blockEnd - 1] === '}' ? blockEnd - 1 : blockEnd;
    const blockText = css.slice(i + 1, blockContentEnd);

    i = blockEnd;

    const declarations = parseDeclarations(blockText, true);

    if (declarations.length === 0) continue;

    const selectors: ParsedSelector[] = [];

    for (const part of splitTopLevel(
      selectorListText,
      ',',
      MAX_SELECTORS_PER_RULE
    )) {
      const parsed = parseSelector(part);

      if (parsed) selectors.push(parsed);
    }

    if (selectors.length === 0) continue;

    state.order += 1;
    rules.push({ declarations, order: state.order, selectors });
  }
};

const parseStyleSheets = (
  styleTexts: readonly string[],
  maxBytes: number
): ParsedStyleRule[] => {
  const rules: ParsedStyleRule[] = [];
  const state: StyleSheetParseState = {
    order: 0,
    remainingBytes: maxBytes,
  };

  for (const text of styleTexts) {
    parseStyleSheetInto(text, state, rules);
  }

  return rules;
};

const shouldInlineStyleElement = (
  getAttr: (name: string) => string | undefined
): boolean => {
  if (getAttr('disabled') !== undefined) return false;

  const type = getAttr('type')?.trim().toLowerCase();

  if (type && type !== 'text/css') return false;

  const media = getAttr('media')?.trim().toLowerCase();

  if (media) {
    const targets = media.split(',').map((item) => item.trim());

    if (!targets.some((target) => target === 'all' || target === 'screen')) {
      return false;
    }
  }

  return true;
};

const matchesAttr = (
  actual: string | undefined,
  matcher: AttrMatcher
): boolean => {
  if (actual === undefined) return false;
  if (!matcher.operator) return true;

  const expected = matcher.value ?? '';
  const left = matcher.caseInsensitive ? actual.toLowerCase() : actual;
  const right = matcher.caseInsensitive ? expected.toLowerCase() : expected;

  switch (matcher.operator) {
    case '=': {
      return left === right;
    }
    case '~=': {
      return (
        right.length > 0 &&
        !WHITESPACE_RE.test(right) &&
        left.trim().split(WHITESPACE_RE).includes(right)
      );
    }
    case '|=': {
      return left === right || left.startsWith(`${right}-`);
    }
    case '^=': {
      return right.length > 0 && left.startsWith(right);
    }
    case '$=': {
      return right.length > 0 && left.endsWith(right);
    }
    case '*=': {
      return right.length > 0 && left.includes(right);
    }
    default: {
      return false;
    }
  }
};

const matchesCompound = <TNode extends object>(
  node: TNode,
  compound: CompoundSelector,
  adapter: NodeAdapter<TNode>
): boolean => {
  if (compound.tag && adapter.getTagName(node) !== compound.tag) return false;

  if (compound.ids.length > 0) {
    const id = adapter.getAttr(node, 'id');

    if (!id) return false;
    for (const expected of compound.ids) {
      if (id !== expected) return false;
    }
  }

  if (compound.classes.length > 0) {
    const classAttr = adapter.getAttr(node, 'class');

    if (!classAttr) return false;
    const classTokens = classAttr.trim().split(WHITESPACE_RE);

    for (const expected of compound.classes) {
      if (!classTokens.includes(expected)) return false;
    }
  }

  for (const attr of compound.attrs) {
    if (!matchesAttr(adapter.getAttr(node, attr.name), attr)) return false;
  }

  return true;
};

const matchesSelectorFrom = <TNode extends object>(
  node: TNode,
  selector: ParsedSelector,
  compoundIndex: number,
  adapter: NodeAdapter<TNode>,
  failedMask: Map<TNode, number>,
  budget: EvalBudget
): boolean => {
  if (budget.remaining <= 0) return false;

  const bit = 1 << compoundIndex;
  const knownFailed = failedMask.get(node) ?? 0;

  if ((knownFailed & bit) !== 0) return false;

  budget.remaining -= 1;

  if (!matchesCompound(node, selector.compounds[compoundIndex], adapter)) {
    failedMask.set(node, knownFailed | bit);

    return false;
  }
  if (compoundIndex === 0) return true;

  const combinator = selector.combinators[compoundIndex - 1];
  let matched = false;

  switch (combinator) {
    case '>': {
      const parent = adapter.getParent(node);

      matched =
        parent !== null &&
        matchesSelectorFrom(
          parent,
          selector,
          compoundIndex - 1,
          adapter,
          failedMask,
          budget
        );
      break;
    }
    case ' ': {
      let current = adapter.getParent(node);

      while (current && budget.remaining > 0) {
        if (
          matchesSelectorFrom(
            current,
            selector,
            compoundIndex - 1,
            adapter,
            failedMask,
            budget
          )
        ) {
          matched = true;
          break;
        }
        current = adapter.getParent(current);
      }
      break;
    }
    case '+': {
      const previous = adapter.getPreviousElementSibling(node);

      matched =
        previous !== null &&
        matchesSelectorFrom(
          previous,
          selector,
          compoundIndex - 1,
          adapter,
          failedMask,
          budget
        );
      break;
    }
    case '~': {
      let current = adapter.getPreviousElementSibling(node);

      while (current && budget.remaining > 0) {
        if (
          matchesSelectorFrom(
            current,
            selector,
            compoundIndex - 1,
            adapter,
            failedMask,
            budget
          )
        ) {
          matched = true;
          break;
        }
        current = adapter.getPreviousElementSibling(current);
      }
      break;
    }
    default: {
      matched = false;
    }
  }

  if (!matched) {
    failedMask.set(node, (failedMask.get(node) ?? 0) | bit);
  }

  return matched;
};

const candidatesForSelector = <TNode extends object>(
  index: IndexedTree<TNode>,
  selector: ParsedSelector
): readonly TNode[] => {
  const leaf = selector.compounds.at(-1);

  if (!leaf) return [];

  if (leaf.ids.length > 0) {
    return index.byId.get(leaf.ids[0]) ?? [];
  }
  if (leaf.classes.length > 0) {
    return index.byClass.get(leaf.classes[0]) ?? [];
  }
  if (leaf.tag) {
    return index.byTag.get(leaf.tag) ?? [];
  }

  return index.all;
};

const mergeInlinedStyle = (
  existingStyle: string | undefined,
  matched: MatchedDeclaration[]
): string | null => {
  // Preserve unsafe inline styles untouched so applySafetyPolicy reports them.
  if (existingStyle && isResourceBearingCss(existingStyle)) {
    return null;
  }

  matched.sort(
    (left, right) =>
      left.specificity - right.specificity ||
      left.ruleOrder - right.ruleOrder ||
      left.declOrder - right.declOrder
  );

  const sheetNormal: string[] = [];
  const sheetImportant: string[] = [];

  for (const decl of matched) {
    if (decl.important) sheetImportant.push(`${decl.raw} !important`);
    else sheetNormal.push(decl.raw);
  }

  const inlineNormal: string[] = [];
  const inlineImportant: string[] = [];

  if (existingStyle?.trim()) {
    for (const decl of parseDeclarations(
      stripCssComments(existingStyle),
      false
    )) {
      if (decl.important) inlineImportant.push(`${decl.raw} !important`);
      else inlineNormal.push(decl.raw);
    }
  }

  const merged = [
    ...sheetNormal,
    ...inlineNormal,
    ...sheetImportant,
    ...inlineImportant,
  ];

  return merged.length > 0 ? merged.join('; ') : null;
};

const applyParsedRulesToIndexedTree = <TNode extends object>(
  rules: readonly ParsedStyleRule[],
  index: IndexedTree<TNode>,
  adapter: NodeAdapter<TNode>
): void => {
  if (rules.length === 0 || index.all.length === 0) return;

  const matchedByNode = new Map<TNode, MatchedDeclaration[]>();
  const budget: EvalBudget = { remaining: MAX_EVAL_STEPS };

  for (const rule of rules) {
    if (budget.remaining <= 0) break;

    let matchedCount = 0;

    for (const selector of rule.selectors) {
      if (budget.remaining <= 0 || matchedCount >= MAX_MATCHES_PER_RULE) break;

      const candidates = candidatesForSelector(index, selector);
      const lastIndex = selector.compounds.length - 1;
      const failedMask = new Map<TNode, number>();

      for (const node of candidates) {
        if (budget.remaining <= 0 || matchedCount >= MAX_MATCHES_PER_RULE) {
          break;
        }
        if (
          !matchesSelectorFrom(
            node,
            selector,
            lastIndex,
            adapter,
            failedMask,
            budget
          )
        ) {
          continue;
        }

        matchedCount += 1;

        let list = matchedByNode.get(node);

        if (!list) {
          list = [];
          matchedByNode.set(node, list);
        }

        for (
          let declOrder = 0;
          declOrder < rule.declarations.length;
          declOrder += 1
        ) {
          const decl = rule.declarations[declOrder];

          list.push({
            declOrder,
            important: decl.important,
            raw: decl.raw,
            ruleOrder: rule.order,
            specificity: selector.specificity,
          });
        }
      }
    }
  }

  for (const [node, matched] of matchedByNode) {
    const merged = mergeInlinedStyle(adapter.getAttr(node, 'style'), matched);

    if (merged !== null) {
      adapter.setStyle(node, merged);
    }
  }
};

const addToMapList = <TNode extends object>(
  map: Map<string, TNode[]>,
  key: string,
  node: TNode
) => {
  let list = map.get(key);

  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(node);
};

const indexNode = <TNode extends object>(
  node: TNode,
  adapter: NodeAdapter<TNode>,
  all: TNode[],
  byId: Map<string, TNode[]>,
  byClass: Map<string, TNode[]>,
  byTag: Map<string, TNode[]>
) => {
  all.push(node);
  addToMapList(byTag, adapter.getTagName(node), node);

  const id = adapter.getAttr(node, 'id');

  if (id) addToMapList(byId, id, node);

  const classAttr = adapter.getAttr(node, 'class');

  if (classAttr) {
    for (const token of classAttr.trim().split(WHITESPACE_RE)) {
      if (token) addToMapList(byClass, token, node);
    }
  }
};

const collectAstStyleText = (node: HtmlAstElement): string => {
  let text = '';

  for (const child of defaultTreeAdapter.getChildNodes(node)) {
    if (defaultTreeAdapter.isTextNode(child)) text += child.value;
  }

  return text;
};

const getAstAttr = (node: HtmlAstElement, name: string): string | undefined => {
  for (const attr of node.attrs) {
    if (attr.name === name) return attr.value;
  }

  return undefined;
};

const astAdapterWithPrev = (
  prevByElement: ReadonlyMap<HtmlAstElement, HtmlAstElement | null>
): NodeAdapter<HtmlAstElement> => ({
  getAttr: getAstAttr,
  getParent: (node) =>
    node.parentNode && defaultTreeAdapter.isElementNode(node.parentNode)
      ? node.parentNode
      : null,
  getPreviousElementSibling: (node) => prevByElement.get(node) ?? null,
  getTagName: (node) => node.tagName.toLowerCase(),
  setStyle: (node, value) => {
    for (const attr of node.attrs) {
      if (attr.name === 'style') {
        attr.value = value;

        return;
      }
    }
    node.attrs.push({ name: 'style', value });
  },
});

/**
 * Inline safe CSS rules from HTML `<style>` elements (both `<head>` and in-body
 * `<style>` blocks) onto matching elements in a `parse5` AST before
 * `applySafetyPolicy` strips `<style>`.
 *
 * @internal
 */
export const inlineHtmlAstStyleSheets = (
  tree: HtmlAstParentNode,
  limits?: Partial<HtmlParseLimits>
): void => {
  const styleTexts: string[] = [];

  const collectStyles = (parent: HtmlAstParentNode) => {
    for (const child of defaultTreeAdapter.getChildNodes(parent)) {
      if (!defaultTreeAdapter.isElementNode(child)) continue;
      if (child.namespaceURI !== HTML_NAMESPACE) continue;

      const tag = child.tagName.toLowerCase();

      if (tag === 'style') {
        if (shouldInlineStyleElement((name) => getAstAttr(child, name))) {
          const text = collectAstStyleText(child);

          if (text.trim()) styleTexts.push(text);
        }
        continue;
      }
      if (NON_STYLE_CONTAINER_TAGS.has(tag)) continue;

      collectStyles(child);
    }
  };

  collectStyles(tree);

  if (styleTexts.length === 0) return;

  const maxBytes = limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
  const rules = parseStyleSheets(styleTexts, maxBytes);

  if (rules.length === 0) return;

  const all: HtmlAstElement[] = [];
  const byId = new Map<string, HtmlAstElement[]>();
  const byClass = new Map<string, HtmlAstElement[]>();
  const byTag = new Map<string, HtmlAstElement[]>();
  const prevByElement = new Map<HtmlAstElement, HtmlAstElement | null>();
  const adapter = astAdapterWithPrev(prevByElement);

  const walkElements = (parent: HtmlAstParentNode) => {
    let previousElement: HtmlAstElement | null = null;

    for (const child of defaultTreeAdapter.getChildNodes(parent)) {
      if (!defaultTreeAdapter.isElementNode(child)) continue;

      // Record sibling order across all elements so `+` and `~` match DOM semantics.
      prevByElement.set(child, previousElement);
      previousElement = child;

      if (child.namespaceURI !== HTML_NAMESPACE) continue;

      const tag = child.tagName.toLowerCase();

      if (NON_STYLE_CONTAINER_TAGS.has(tag)) continue;

      indexNode(child, adapter, all, byId, byClass, byTag);
      walkElements(child);
    }
  };

  walkElements(tree);
  applyParsedRulesToIndexedTree(rules, { all, byClass, byId, byTag }, adapter);
};

const DOM_ADAPTER: NodeAdapter<Element> = {
  getAttr: (node, name) => node.getAttribute(name) ?? undefined,
  getParent: (node) => node.parentElement,
  getPreviousElementSibling: (node) => node.previousElementSibling,
  getTagName: (node) => node.tagName.toLowerCase(),
  setStyle: (node, value) => {
    node.setAttribute('style', value);
  },
};

/**
 * Inline safe CSS rules from `<style>` elements in a DOM `Document` onto
 * matching elements and remove the `<style>` elements, preserving raw
 * `mso-*` declarations for Word paste normalization.
 *
 * @internal
 */
export const inlineHtmlDocumentStyleRules = (
  document: Document,
  limits?: Partial<HtmlParseLimits>
): void => {
  const styleElements: Element[] = [];
  const styleTexts: string[] = [];

  const collectStyles = (parent: ParentNode) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType !== 1) continue;

      const element = child as Element;
      const tag = element.tagName.toLowerCase();

      if (tag === 'style') {
        styleElements.push(element);
        if (
          shouldInlineStyleElement(
            (name) => element.getAttribute(name) ?? undefined
          )
        ) {
          const text = element.textContent ?? '';

          if (text.trim()) styleTexts.push(text);
        }
        continue;
      }
      if (NON_STYLE_CONTAINER_TAGS.has(tag)) continue;

      collectStyles(element);
    }
  };

  collectStyles(document);

  const maxBytes = limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
  const rules =
    styleTexts.length > 0 ? parseStyleSheets(styleTexts, maxBytes) : [];

  if (rules.length > 0) {
    const all: Element[] = [];
    const byId = new Map<string, Element[]>();
    const byClass = new Map<string, Element[]>();
    const byTag = new Map<string, Element[]>();

    const walkElements = (parent: ParentNode) => {
      for (const child of Array.from(parent.childNodes)) {
        if (child.nodeType !== 1) continue;

        const element = child as Element;
        const tag = element.tagName.toLowerCase();

        if (NON_STYLE_CONTAINER_TAGS.has(tag)) continue;

        indexNode(element, DOM_ADAPTER, all, byId, byClass, byTag);
        walkElements(element);
      }
    };

    walkElements(document);
    applyParsedRulesToIndexedTree(
      rules,
      { all, byClass, byId, byTag },
      DOM_ADAPTER
    );
  }

  for (const element of styleElements) element.remove();
};

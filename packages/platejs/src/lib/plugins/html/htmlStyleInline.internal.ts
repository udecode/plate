import { defaultTreeAdapter, html, type DefaultTreeAdapterTypes } from 'parse5';

import { DEFAULT_TEXT_PARSE_LIMITS } from '../../../internal/plugin/conversionLaws';
import {
  decodeCssEscapeAt,
  isCssWhitespaceChar,
  parseCssDeclaration,
  skipBalancedCssBlock,
  skipQuotedCssString,
  splitCssDeclarations,
  splitCssTopLevel,
  stepCssEscape,
  stripCssComments,
} from './cssLexer.internal';
import { isResourceBearingCss } from './cssSafety.internal';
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
} from './htmlDom';
import type { HtmlParseLimits } from './htmlTypes';

type HtmlAstElement = DefaultTreeAdapterTypes.Element;
type HtmlAstParentNode = DefaultTreeAdapterTypes.ParentNode;

const HTML_NAMESPACE = html.NS.HTML;
const HTML_NAMESPACE_URI: string = HTML_NAMESPACE;
const MAX_RULES = 4000;
const MAX_SELECTORS_PER_RULE = 64;
const MAX_DECLARATIONS_PER_RULE = 256;
const MAX_SELECTOR_COMPOUNDS = 16;
const MAX_MATCHES_PER_RULE = 20_000;
const MAX_EVAL_STEPS = 500_000;
const MAX_MATCHED_DECLARATIONS = 200_000;
const MAX_INLINED_STYLE_BYTES = 5 * 1024 * 1024;
const MAX_AT_RULE_DEPTH = 8;
const WHITESPACE_RE = /\s+/;
const ONLY_MEDIA_PREFIX_RE = /^only\s+/;
const MEDIA_AT_RULE_RE = /^@media(?:\s|$)/i;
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

type TreeWalkerAdapter<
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

export type InlineStyleSheetStats = Readonly<{
  evalSteps: number;
  inlinedStyleBytes: number;
  matchedDeclarations: number;
}>;

const EMPTY_INLINE_STATS: InlineStyleSheetStats = {
  evalSteps: 0,
  inlinedStyleBytes: 0,
  matchedDeclarations: 0,
};

const parseDeclarations = (
  block: string,
  filterUnsafe: boolean
): ParsedDeclaration[] => {
  const parts = splitCssDeclarations(block, {
    maxItems: MAX_DECLARATIONS_PER_RULE,
    skipNestedBlocks: true,
  });
  const declarations: ParsedDeclaration[] = [];

  for (const part of parts) {
    const parsed = parseCssDeclaration(part);

    if (!parsed) continue;
    if (filterUnsafe && isResourceBearingCss(parsed.value)) continue;

    declarations.push({
      important: parsed.important,
      raw: `${parsed.property}: ${parsed.value}`,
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

    if (ch === '\\') {
      const decoded = decodeCssEscapeAt(selector, i);

      if (!decoded) break;
      value += decoded.char;
      i = decoded.end;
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

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  const nameToken = readCssIdentifier(selector, i);

  if (!nameToken) return null;

  const name = nameToken.value.toLowerCase();

  i = nameToken.end;

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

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

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  let value = '';

  if (selector[i] === '"' || selector[i] === "'") {
    const quote = selector[i];

    i += 1;

    while (i < selector.length && selector[i] !== quote) {
      if (selector[i] === '\\') {
        const decoded = decodeCssEscapeAt(selector, i);

        if (decoded) {
          value += decoded.char;
          i = decoded.end;
        } else {
          i = stepCssEscape(selector, i);
        }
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
      !isCssWhitespaceChar(selector[i])
    ) {
      if (selector[i] === '\\') {
        const decoded = decodeCssEscapeAt(selector, i);

        if (!decoded) return null;
        value += decoded.char;
        i = decoded.end;
        continue;
      }
      value += selector[i];
      i += 1;
    }
    if (i === valueStart) return null;
  }

  while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;

  let caseInsensitive = false;

  if (selector[i] === 'i' || selector[i] === 'I') {
    caseInsensitive = true;
    i += 1;
    while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;
  } else if (selector[i] === 's' || selector[i] === 'S') {
    i += 1;
    while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;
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

      if (isCssWhitespaceChar(ch) || ch === '>' || ch === '+' || ch === '~') {
        break;
      }

      return null;
    }

    if (!matchedAny) return null;

    compounds.push({ attrs, classes, ids, tag });

    let sawSpace = false;

    while (i < selector.length && isCssWhitespaceChar(selector[i])) {
      sawSpace = true;
      i += 1;
    }

    if (i >= selector.length) break;

    const next = selector[i];

    if (next === '>' || next === '+' || next === '~') {
      combinators.push(next);
      i += 1;
      while (i < selector.length && isCssWhitespaceChar(selector[i])) i += 1;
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

const matchesInlineMediaTarget = (media: string | undefined): boolean => {
  const trimmed = media?.trim().toLowerCase();

  if (!trimmed) return true;

  return trimmed.split(',').some((raw) => {
    const target = raw.trim().replace(ONLY_MEDIA_PREFIX_RE, '');

    return target === 'all' || target === 'screen';
  });
};

const shouldInlineStyleElement = (
  getAttr: (name: string) => string | undefined
): boolean => {
  if (getAttr('disabled') !== undefined) return false;

  const type = getAttr('type')?.trim().toLowerCase();

  if (type && type !== 'text/css') return false;

  return matchesInlineMediaTarget(getAttr('media'));
};

const parseStyleBlockInto = (
  css: string,
  state: StyleSheetParseState,
  rules: ParsedStyleRule[],
  mediaDepth: number
): void => {
  let i = 0;

  while (i < css.length && rules.length < MAX_RULES) {
    while (i < css.length && (isCssWhitespaceChar(css[i]) || css[i] === '}')) {
      i += 1;
    }
    if (i >= css.length) break;

    if (css[i] === '@') {
      const preludeStart = i;
      let parenDepth = 0;
      let bracketDepth = 0;

      while (i < css.length) {
        const ch = css[i];

        if (ch === '"' || ch === "'") {
          i = skipQuotedCssString(css, i);
          continue;
        }
        if (ch === '\\') {
          i = stepCssEscape(css, i);
          continue;
        }
        if (ch === '(') parenDepth += 1;
        else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
        else if (ch === '[') bracketDepth += 1;
        else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
        else if (
          parenDepth === 0 &&
          bracketDepth === 0 &&
          (ch === ';' || ch === '{')
        ) {
          break;
        }
        i += 1;
      }

      if (i >= css.length) break;

      if (css[i] === ';') {
        i += 1;
        continue;
      }

      const prelude = css.slice(preludeStart, i).trim();
      const blockEnd = skipBalancedCssBlock(css, i);
      const blockContentEnd =
        blockEnd > i + 1 && css[blockEnd - 1] === '}' ? blockEnd - 1 : blockEnd;

      if (
        mediaDepth < MAX_AT_RULE_DEPTH &&
        MEDIA_AT_RULE_RE.test(prelude) &&
        matchesInlineMediaTarget(prelude.slice(6))
      ) {
        parseStyleBlockInto(
          css.slice(i + 1, blockContentEnd),
          state,
          rules,
          mediaDepth + 1
        );
      }

      i = blockEnd;
      continue;
    }

    const selectorStart = i;
    let parenDepth = 0;
    let bracketDepth = 0;

    while (i < css.length) {
      const ch = css[i];

      if (ch === '"' || ch === "'") {
        i = skipQuotedCssString(css, i);
        continue;
      }
      if (ch === '\\') {
        i = stepCssEscape(css, i);
        continue;
      }
      if (ch === '(') parenDepth += 1;
      else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
      else if (ch === '[') bracketDepth += 1;
      else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
      else if (
        parenDepth === 0 &&
        bracketDepth === 0 &&
        (ch === '{' || ch === '}')
      ) {
        break;
      }
      i += 1;
    }

    if (i >= css.length) break;
    if (css[i] === '}') {
      i += 1;
      continue;
    }

    const selectorListText = css.slice(selectorStart, i);
    const blockEnd = skipBalancedCssBlock(css, i);
    const blockContentEnd =
      blockEnd > i + 1 && css[blockEnd - 1] === '}' ? blockEnd - 1 : blockEnd;
    const blockText = css.slice(i + 1, blockContentEnd);

    i = blockEnd;

    const declarations = parseDeclarations(blockText, true);

    if (declarations.length === 0) continue;

    const selectors: ParsedSelector[] = [];

    for (const part of splitCssTopLevel(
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

const sliceUtf8Bytes = (
  input: string,
  maxBytes: number
): Readonly<{ bytes: number; text: string }> => {
  let bytes = 0;
  let index = 0;

  while (index < input.length) {
    const code = input.charCodeAt(index);
    let charBytes = 1;
    let step = 1;

    if (code >= 0x80) {
      if (code < 0x8_00) {
        charBytes = 2;
      } else if (
        code >= 0xd8_00 &&
        code <= 0xdb_ff &&
        index + 1 < input.length &&
        input.charCodeAt(index + 1) >= 0xdc_00 &&
        input.charCodeAt(index + 1) <= 0xdf_ff
      ) {
        charBytes = 4;
        step = 2;
      } else {
        charBytes = 3;
      }
    }
    if (bytes + charBytes > maxBytes) {
      return { bytes, text: input.slice(0, index) };
    }
    bytes += charBytes;
    index += step;
  }

  return { bytes, text: input };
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

  for (const rawCss of styleTexts) {
    if (
      !rawCss.trim() ||
      state.remainingBytes <= 0 ||
      rules.length >= MAX_RULES
    ) {
      continue;
    }

    const bounded = sliceUtf8Bytes(rawCss, state.remainingBytes);

    state.remainingBytes -= bounded.bytes;
    if (!bounded.text) continue;
    parseStyleBlockInto(
      stripCssComments(bounded.text, { stripHtmlDelimiters: true }),
      state,
      rules,
      0
    );
  }

  return rules;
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
    const strippedInline = stripCssComments(existingStyle);

    for (const decl of parseDeclarations(strippedInline, false)) {
      if (decl.important) inlineImportant.push(`${decl.raw} !important`);
      else inlineNormal.push(decl.raw);
    }

    // If resource-bearing inline CSS was malformed and skipped by
    // parseDeclarations, keep it raw so applySafetyPolicy still reports it.
    if (
      isResourceBearingCss(existingStyle) &&
      !isResourceBearingCss([...inlineNormal, ...inlineImportant].join('; '))
    ) {
      inlineNormal.push(strippedInline.trim());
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
): InlineStyleSheetStats => {
  if (rules.length === 0 || index.all.length === 0) return EMPTY_INLINE_STATS;

  const matchedByNode = new Map<TNode, MatchedDeclaration[]>();
  const budget: EvalBudget = { remaining: MAX_EVAL_STEPS };
  let matchedDeclarations = 0;

  for (const rule of rules) {
    if (
      budget.remaining <= 0 ||
      matchedDeclarations >= MAX_MATCHED_DECLARATIONS
    ) {
      break;
    }

    let matchedCount = 0;

    for (const selector of rule.selectors) {
      if (
        budget.remaining <= 0 ||
        matchedCount >= MAX_MATCHES_PER_RULE ||
        matchedDeclarations >= MAX_MATCHED_DECLARATIONS
      ) {
        break;
      }

      const candidates = candidatesForSelector(index, selector);
      const lastIndex = selector.compounds.length - 1;
      const failedMask = new Map<TNode, number>();

      for (const node of candidates) {
        if (
          budget.remaining <= 0 ||
          matchedCount >= MAX_MATCHES_PER_RULE ||
          matchedDeclarations >= MAX_MATCHED_DECLARATIONS
        ) {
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
          if (
            budget.remaining <= 0 ||
            matchedDeclarations >= MAX_MATCHED_DECLARATIONS
          ) {
            break;
          }
          const decl = rule.declarations[declOrder];

          budget.remaining -= 1;
          matchedDeclarations += 1;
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

  let inlinedStyleBytes = 0;

  for (const [node, matched] of matchedByNode) {
    if (inlinedStyleBytes >= MAX_INLINED_STYLE_BYTES) break;
    const merged = mergeInlinedStyle(adapter.getAttr(node, 'style'), matched);

    if (merged !== null) {
      if (inlinedStyleBytes + merged.length > MAX_INLINED_STYLE_BYTES) break;
      inlinedStyleBytes += merged.length;
      adapter.setStyle(node, merged);
    }
  }

  return {
    evalSteps: MAX_EVAL_STEPS - budget.remaining,
    inlinedStyleBytes,
    matchedDeclarations,
  };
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
    const seenClasses = new Set<string>();

    for (const token of classAttr.trim().split(WHITESPACE_RE)) {
      if (token && !seenClasses.has(token)) {
        seenClasses.add(token);
        addToMapList(byClass, token, node);
      }
    }
  }
};

const inlineStyleSheetsInTree = <TRoot extends object, TNode extends object>(
  root: TRoot,
  adapter: TreeWalkerAdapter<TRoot, TNode>,
  limits?: Partial<HtmlParseLimits>
): InlineStyleSheetStats => {
  const styleNodes: TNode[] = [];
  const styleTexts: string[] = [];

  const collectStyles = (parent: TRoot | TNode) => {
    adapter.forEachChildElement(parent, (child) => {
      if (!adapter.isHtmlElement(child)) return;

      const tag = adapter.getTagName(child);

      if (tag === 'style') {
        if (adapter.removeStyleNode) styleNodes.push(child);
        if (shouldInlineStyleElement((name) => adapter.getAttr(child, name))) {
          const text = adapter.getStyleText(child);

          if (text.trim()) styleTexts.push(text);
        }

        return;
      }
      if (NON_STYLE_CONTAINER_TAGS.has(tag)) return;

      collectStyles(child);
    });
  };

  collectStyles(root);

  const maxBytes = limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
  const rules =
    styleTexts.length > 0 ? parseStyleSheets(styleTexts, maxBytes) : [];

  let stats: InlineStyleSheetStats = EMPTY_INLINE_STATS;

  if (rules.length > 0) {
    const all: TNode[] = [];
    const byId = new Map<string, TNode[]>();
    const byClass = new Map<string, TNode[]>();
    const byTag = new Map<string, TNode[]>();

    const walkElements = (parent: TRoot | TNode) => {
      let previousElement: TNode | null = null;

      adapter.forEachChildElement(parent, (child) => {
        adapter.onElementVisited?.(child, previousElement);
        previousElement = child;

        if (!adapter.isHtmlElement(child)) return;
        if (NON_STYLE_CONTAINER_TAGS.has(adapter.getTagName(child))) return;

        indexNode(child, adapter, all, byId, byClass, byTag);
        walkElements(child);
      });
    };

    walkElements(root);
    stats = applyParsedRulesToIndexedTree(
      rules,
      { all, byClass, byId, byTag },
      adapter
    );
  }

  if (adapter.removeStyleNode) {
    for (const node of styleNodes) adapter.removeStyleNode(node);
  }

  return stats;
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

const createAstWalkerAdapter = (): TreeWalkerAdapter<
  HtmlAstParentNode,
  HtmlAstElement
> => {
  const prevByElement = new Map<HtmlAstElement, HtmlAstElement | null>();

  return {
    forEachChildElement: (parent, visit) => {
      for (const child of defaultTreeAdapter.getChildNodes(parent)) {
        if (defaultTreeAdapter.isElementNode(child)) visit(child);
      }
    },
    getAttr: getAstAttr,
    getParent: (node) =>
      node.parentNode && defaultTreeAdapter.isElementNode(node.parentNode)
        ? node.parentNode
        : null,
    getPreviousElementSibling: (node) => prevByElement.get(node) ?? null,
    getStyleText: collectAstStyleText,
    getTagName: (node) => node.tagName.toLowerCase(),
    isHtmlElement: (node) => node.namespaceURI === HTML_NAMESPACE,
    onElementVisited: (child, previousElement) => {
      // Record sibling order across all elements so `+` and `~` match DOM semantics.
      prevByElement.set(child, previousElement);
    },
    setStyle: (node, value) => {
      for (const attr of node.attrs) {
        if (attr.name === 'style') {
          attr.value = value;

          return;
        }
      }
      node.attrs.push({ name: 'style', value });
    },
  };
};

const createDomWalkerAdapter = (
  removeStyleNodes: boolean
): TreeWalkerAdapter<Document | Element, Element> => ({
  forEachChildElement: (parent, visit) => {
    let child = domFirstChild(parent);

    while (child) {
      const next = domNextSibling(child);

      if (domNodeType(child) === 1) visit(child as Element);
      child = next;
    }
  },
  getAttr: (node, name) => domGetAttribute(node, name) ?? undefined,
  getParent: (node) => domParentElement(node),
  getPreviousElementSibling: (node) => domPreviousElementSibling(node),
  getStyleText: (node) => domTextContent(node) ?? '',
  getTagName: (node) => domTagName(node).toLowerCase(),
  isHtmlElement: (node) => {
    const namespace = domNamespaceURI(node);

    return namespace === null || namespace === HTML_NAMESPACE_URI;
  },
  ...(removeStyleNodes
    ? {
        removeStyleNode: (node: Element) => {
          domRemove(node);
        },
      }
    : {}),
  setStyle: (node, value) => {
    domSetAttribute(node, 'style', value);
  },
});

const DOM_DOCUMENT_WALKER_ADAPTER = createDomWalkerAdapter(true);
const DOM_DOCUMENT_WALKER_ADAPTER_KEEP_STYLES = createDomWalkerAdapter(false);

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
): InlineStyleSheetStats =>
  inlineStyleSheetsInTree(tree, createAstWalkerAdapter(), limits);

/**
 * Inline safe CSS rules from `<style>` elements in a DOM `Document` or fragment
 * container onto matching elements and optionally remove the `<style>`
 * elements, preserving raw `mso-*` declarations for Word paste normalization.
 *
 * @internal
 */
export const inlineHtmlDocumentStyleRules = (
  target: Document | Element,
  limits?: Partial<HtmlParseLimits>,
  options?: Readonly<{ removeStyleNodes?: boolean }>
): InlineStyleSheetStats =>
  inlineStyleSheetsInTree(
    target,
    options?.removeStyleNodes !== false
      ? DOM_DOCUMENT_WALKER_ADAPTER
      : DOM_DOCUMENT_WALKER_ADAPTER_KEEP_STYLES,
    limits
  );

import { DEFAULT_TEXT_PARSE_LIMITS } from '../../../internal/plugin/conversionLaws';
import { stripCssComments } from './cssLexer.internal';
import { isResourceBearingCss } from './cssSafety.internal';
import {
  type AttrMatcher,
  type CompoundSelector,
  type ParsedSelector,
  type ParsedStyleRule,
  WHITESPACE_RE,
  parseDeclarations,
  parseStyleSheets,
  shouldInlineStyleElement,
} from './htmlCssParser.internal';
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

const HTML_NAMESPACE_URI = 'http://www.w3.org/1999/xhtml';
const MAX_MATCHES_PER_RULE = 20_000;
const MAX_EVAL_STEPS = 500_000;
const MAX_MATCHED_DECLARATIONS = 200_000;
const MAX_INLINED_STYLE_BYTES = 5 * 1024 * 1024;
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

type IndexedTree<TNode extends object> = Readonly<{
  all: readonly TNode[];
  byClass: ReadonlyMap<string, readonly TNode[]>;
  byId: ReadonlyMap<string, readonly TNode[]>;
  byTag: ReadonlyMap<string, readonly TNode[]>;
}>;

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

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
  MAX_CSS_MATCHED_DECLARATIONS,
  MAX_CSS_MATCHES_PER_RULE,
  MAX_INLINED_STYLE_BYTES,
  type MatchedDeclaration,
  mergeInlinedStyle,
  NON_STYLE_CONTAINER_TAGS,
  shouldInlineStyleElement,
} from './htmlCssCommon.internal';
import {
  type AttrMatcher,
  type CompoundSelector,
  type ParsedSelector,
  parseStyleSheets,
  WHITESPACE_RE,
} from './htmlCssParser.internal';
import { DEFAULT_TEXT_PARSE_LIMITS } from './htmlLimits.internal';
import type { HtmlParseLimits } from './types';

const HTML_NAMESPACE_URI = 'http://www.w3.org/1999/xhtml';
const MAX_EVAL_STEPS = 500_000;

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
  if (matcher.operator === '=') return left === right;
  if (matcher.operator === '|=') {
    return left === right || left.startsWith(`${right}-`);
  }
  if (!right) return false;
  if (matcher.operator === '^=') return left.startsWith(right);
  if (matcher.operator === '$=') return left.endsWith(right);
  if (matcher.operator === '*=') return left.includes(right);
  return (
    matcher.operator === '~=' &&
    !WHITESPACE_RE.test(right) &&
    left.trim().split(WHITESPACE_RE).includes(right)
  );
};

const matchesCompound = <TNode extends object>(
  node: TNode,
  compound: CompoundSelector,
  adapter: NodeAdapter<TNode>
): boolean => {
  if (compound.tag && adapter.getTagName(node) !== compound.tag) return false;
  if (compound.ids.length) {
    const id = adapter.getAttr(node, 'id');
    if (!id || compound.ids.some((expected) => id !== expected)) return false;
  }
  if (compound.classes.length) {
    const classAttr = adapter.getAttr(node, 'class');
    if (!classAttr) return false;
    const tokens = classAttr.trim().split(WHITESPACE_RE);
    if (compound.classes.some((expected) => !tokens.includes(expected))) {
      return false;
    }
  }
  return compound.attrs.every((attr) =>
    matchesAttr(adapter.getAttr(node, attr.name), attr)
  );
};

const matchesSelectorFrom = <TNode extends object>(
  node: TNode,
  selector: ParsedSelector,
  compoundIndex: number,
  adapter: NodeAdapter<TNode>,
  failedMask: Map<TNode, number>,
  budget: { remaining: number }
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
  const step =
    combinator === '>' || combinator === ' '
      ? adapter.getParent
      : adapter.getPreviousElementSibling;
  const recurse = combinator === ' ' || combinator === '~';
  let current = step(node);
  let matched = false;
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
    if (!recurse) break;
    current = step(current);
  }
  if (!matched) failedMask.set(node, (failedMask.get(node) ?? 0) | bit);
  return matched;
};

const addToMapList = <TNode extends object>(
  map: Map<string, TNode[]>,
  key: string,
  node: TNode
) => {
  let list = map.get(key);
  if (!list) map.set(key, (list = []));
  list.push(node);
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
      if (!NON_STYLE_CONTAINER_TAGS.has(tag)) collectStyles(child);
    });
  };
  collectStyles(root);

  const rules = styleTexts.length
    ? parseStyleSheets(
        styleTexts,
        limits?.maxBytes ?? DEFAULT_TEXT_PARSE_LIMITS.maxBytes
      )
    : [];
  let stats: InlineStyleSheetStats = EMPTY_INLINE_STATS;

  if (rules.length) {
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
        const tag = adapter.getTagName(child);
        if (NON_STYLE_CONTAINER_TAGS.has(tag)) return;
        all.push(child);
        addToMapList(byTag, tag, child);
        const id = adapter.getAttr(child, 'id');
        if (id) addToMapList(byId, id, child);
        const classAttr = adapter.getAttr(child, 'class');
        if (classAttr) {
          for (const token of new Set(classAttr.trim().split(WHITESPACE_RE))) {
            if (token) addToMapList(byClass, token, child);
          }
        }
        walkElements(child);
      });
    };
    walkElements(root);

    if (all.length) {
      const matchedByNode = new Map<TNode, MatchedDeclaration[]>();
      const budget = { remaining: MAX_EVAL_STEPS };
      let matchedDeclarations = 0;
      const overBudget = () =>
        budget.remaining <= 0 ||
        matchedDeclarations >= MAX_CSS_MATCHED_DECLARATIONS;

      for (const rule of rules) {
        if (overBudget()) break;
        let matchedCount = 0;
        for (const selector of rule.selectors) {
          if (overBudget() || matchedCount >= MAX_CSS_MATCHES_PER_RULE) break;
          const leaf = selector.compounds.at(-1);
          const candidates = !leaf
            ? []
            : leaf.ids.length
              ? (byId.get(leaf.ids[0]) ?? [])
              : leaf.classes.length
                ? (byClass.get(leaf.classes[0]) ?? [])
                : leaf.tag
                  ? (byTag.get(leaf.tag) ?? [])
                  : all;
          const lastIndex = selector.compounds.length - 1;
          const failedMask = new Map<TNode, number>();
          for (const node of candidates) {
            if (overBudget() || matchedCount >= MAX_CSS_MATCHES_PER_RULE) break;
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
            if (!list) matchedByNode.set(node, (list = []));
            for (let dIdx = 0; dIdx < rule.declarations.length; dIdx += 1) {
              if (overBudget()) break;
              const decl = rule.declarations[dIdx];
              budget.remaining -= 1;
              matchedDeclarations += 1;
              list.push({
                declOrder: dIdx,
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

const createDomWalkerAdapter = (
  removeStyleNodes: boolean
): TreeWalkerAdapter<Document | Element, Element> => ({
  forEachChildElement: (parent, visit) => {
    for (let child = domFirstChild(parent); child;) {
      const next = domNextSibling(child);
      if (domNodeType(child) === 1) visit(child as Element);
      child = next;
    }
  },
  getAttr: (node, name) => domGetAttribute(node, name) ?? undefined,
  getParent: domParentElement,
  getPreviousElementSibling: domPreviousElementSibling,
  getStyleText: (node) => domTextContent(node) ?? '',
  getTagName: (node) => domTagName(node).toLowerCase(),
  isHtmlElement: (node) => {
    const ns = domNamespaceURI(node);
    return ns === null || ns === HTML_NAMESPACE_URI;
  },
  ...(removeStyleNodes ? { removeStyleNode: domRemove } : {}),
  setStyle: (node, value) => {
    domSetAttribute(node, 'style', value);
  },
});

const DOM_WALKER_REMOVE = createDomWalkerAdapter(true);
const DOM_WALKER_KEEP = createDomWalkerAdapter(false);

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

import { ElementApi, TextApi, type Descendant } from '../../../facade';
import { isHtmlBlockElement, isHtmlElement, isHtmlText } from './htmlDom';

const LEADING_WHITE_SPACE_RE = /^\s+/;

const TRAILING_NEWLINE_RE = /\n$/;

type CollapseWhiteSpaceState = {
  inlineFormattingContext: {
    atStart: boolean;
    lastHasTrailingWhiteSpace: boolean;
  } | null;
  whiteSpaceRule: 'normal' | 'pre' | 'pre-line';
};

export const htmlTextNodeToString = (node: ChildNode | HTMLElement) => {
  if (!isHtmlText(node)) return undefined;
  if (node.parentElement?.dataset.editorPreventDeserialization) return '';
  if (
    node.textContent === '\uFEFF' &&
    node.parentElement?.hasAttribute('data-editor-string')
  ) {
    return '';
  }

  return node.textContent || '';
};

export const htmlBrToNewLine = (node: ChildNode | HTMLElement) =>
  node.nodeName === 'BR' ? '\n' : undefined;

const collapseString = (
  text: string,
  {
    shouldCollapseWhiteSpace = true,
    trimEnd = 'collapse',
    trimStart = 'collapse',
    whiteSpaceIncludesNewlines = true,
  }: {
    shouldCollapseWhiteSpace?: boolean;
    trimEnd?: 'collapse' | 'single-newline';
    trimStart?: 'all' | 'collapse';
    whiteSpaceIncludesNewlines?: boolean;
  } = {}
) => {
  let result = text;

  if (trimStart === 'all') {
    result = result.replace(LEADING_WHITE_SPACE_RE, '');
  }
  if (trimEnd === 'single-newline') {
    result = result.replace(TRAILING_NEWLINE_RE, '');
  }
  if (shouldCollapseWhiteSpace) {
    if (whiteSpaceIncludesNewlines) {
      result = result.replaceAll(/\s+/g, ' ');
    } else {
      result = result
        .replaceAll(/[^\S\n\r]+/g, ' ')
        .replaceAll(/^[^\S\n\r]+/gm, '')
        .replaceAll(/[^\S\n\r]+$/gm, '');
    }
  }

  return result;
};

export const inferWhiteSpaceRule = (
  element: HTMLElement
): CollapseWhiteSpaceState['whiteSpaceRule'] | null => {
  const whiteSpace = element.style?.whiteSpace;

  switch (whiteSpace) {
    case 'break-spaces':
    case 'pre':
    case 'pre-wrap': {
      return 'pre';
    }
    case 'normal':
    case 'nowrap': {
      return 'normal';
    }
    case 'pre-line': {
      return 'pre-line';
    }
  }

  if (element.tagName === 'PRE') return 'pre';
  if (whiteSpace === 'initial') return 'normal';

  return null;
};

const isLastNonEmptyText = (initialText: Node): boolean => {
  let currentNode: Node | null = initialText;

  while (true) {
    if (currentNode.nextSibling) {
      currentNode = currentNode.nextSibling;
    } else {
      currentNode = currentNode.parentElement;

      if (currentNode && isHtmlBlockElement(currentNode)) return true;

      currentNode = currentNode?.nextSibling || null;
    }

    if (!currentNode || isHtmlBlockElement(currentNode)) return true;
    if ((currentNode.textContent || '').length > 0) return false;
  }
};

const collapseWhiteSpaceNode = (node: Node, state: CollapseWhiteSpaceState) => {
  const collapseChildren = (parent: Node) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      collapseWhiteSpaceNode(child, state);
    }
  };

  if (isHtmlElement(node)) {
    const element = node as HTMLElement;

    if (element.tagName.toLowerCase() === 'math') {
      state.inlineFormattingContext =
        element.getAttribute('display') === 'block'
          ? null
          : { atStart: false, lastHasTrailingWhiteSpace: false };

      return;
    }
    const isInlineElement = !isHtmlBlockElement(element);
    const previousWhiteSpaceRule = state.whiteSpaceRule;
    const inferredWhiteSpaceRule = inferWhiteSpaceRule(element);

    if (inferredWhiteSpaceRule) {
      state.whiteSpaceRule = inferredWhiteSpaceRule;
    }
    if (!isInlineElement) state.inlineFormattingContext = null;

    collapseChildren(element);

    if (!isInlineElement) state.inlineFormattingContext = null;

    state.whiteSpaceRule = previousWhiteSpaceRule;

    return;
  }

  if (isHtmlText(node)) {
    if (
      node.textContent === '\uFEFF' &&
      node.parentElement?.hasAttribute('data-editor-string')
    ) {
      if (
        node.parentElement.closest(
          '[data-editor-void="true"][data-editor-inline="true"]'
        )
      ) {
        state.inlineFormattingContext = {
          atStart: false,
          lastHasTrailingWhiteSpace: false,
        };
      }

      return;
    }
    const textContent = node.textContent || '';
    const isWhiteSpaceOnly = textContent.trim() === '';

    if (state.inlineFormattingContext || !isWhiteSpaceOnly) {
      if (state.inlineFormattingContext) {
        state.inlineFormattingContext.atStart = false;
      } else {
        state.inlineFormattingContext = {
          atStart: true,
          lastHasTrailingWhiteSpace: false,
        };
      }
    }

    const { whiteSpaceRule } = state;
    const trimStart =
      whiteSpaceRule !== 'normal'
        ? 'collapse'
        : !state.inlineFormattingContext ||
            state.inlineFormattingContext.atStart ||
            state.inlineFormattingContext.lastHasTrailingWhiteSpace
          ? 'all'
          : 'collapse';
    const trimEnd =
      whiteSpaceRule === 'normal'
        ? 'collapse'
        : isLastNonEmptyText(node)
          ? 'single-newline'
          : 'collapse';
    const shouldCollapseWhiteSpace = whiteSpaceRule !== 'pre';
    const collapsedTextContent = collapseString(textContent, {
      shouldCollapseWhiteSpace,
      trimEnd,
      trimStart,
      whiteSpaceIncludesNewlines: whiteSpaceRule !== 'pre-line',
    });

    if (state.inlineFormattingContext && shouldCollapseWhiteSpace) {
      state.inlineFormattingContext.lastHasTrailingWhiteSpace =
        collapsedTextContent.endsWith(' ');
    }

    if (collapsedTextContent !== textContent) {
      node.nodeValue = collapsedTextContent;
    }

    return;
  }

  collapseChildren(node);
};

export const collapseWhiteSpace = (element: HTMLElement) => {
  collapseWhiteSpaceNode(element, {
    inlineFormattingContext: null,
    whiteSpaceRule: 'normal',
  });

  return element;
};

export const fastJsonEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (Number.isNaN(left) && Number.isNaN(right)) return true;
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!fastJsonEqual(left[i], right[i])) return false;
    }

    return true;
  }
  if (Array.isArray(right)) return false;

  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      Object.is(left.getTime(), right.getTime())
    );
  }
  if (left instanceof RegExp || right instanceof RegExp) {
    return (
      left instanceof RegExp &&
      right instanceof RegExp &&
      left.source === right.source &&
      left.flags === right.flags
    );
  }

  const leftProto = Object.getPrototypeOf(left);
  const rightProto = Object.getPrototypeOf(right);

  if (
    (leftProto !== Object.prototype && leftProto !== null) ||
    (rightProto !== Object.prototype && rightProto !== null) ||
    leftProto !== rightProto
  ) {
    return false;
  }

  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  let leftCount = 0;

  for (const key in leftObj) {
    if (!Object.hasOwn(leftObj, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(rightObj, key)) return false;
    if (!fastJsonEqual(leftObj[key], rightObj[key])) return false;
  }

  let rightCount = 0;

  for (const key in rightObj) {
    if (!Object.hasOwn(rightObj, key)) continue;
    rightCount += 1;
    if (rightCount > leftCount) return false;
  }

  return leftCount === rightCount;
};

const sameTextMarks = (
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean => {
  let leftCount = 0;

  for (const key in left) {
    if (key === 'text' || !Object.hasOwn(left, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(right, key)) return false;
    const lv = left[key];
    const rv = right[key];

    if (lv !== rv && !fastJsonEqual(lv, rv)) return false;
  }

  let rightCount = 0;

  for (const key in right) {
    if (key === 'text' || !Object.hasOwn(right, key)) continue;
    rightCount += 1;
    if (rightCount > leftCount) return false;
  }

  return leftCount === rightCount;
};

/** Merge adjacent text leaves whose non-text properties are equal. @internal */
export const coalesceAdjacentText = <T extends Descendant>(
  descendants: readonly T[]
): readonly T[] => {
  let result: T[] | null = null;

  for (let index = 0; index < descendants.length; index += 1) {
    const node = descendants[index];
    let normalized: T = node;

    if (ElementApi.isElement(node)) {
      const nextChildren = coalesceAdjacentText(node.children);

      if (nextChildren !== node.children) {
        normalized = { ...node, children: nextChildren };
      }
    }

    const previous = result
      ? result.at(-1)
      : index > 0
        ? descendants[index - 1]
        : undefined;

    if (
      TextApi.isText(previous) &&
      TextApi.isText(normalized) &&
      sameTextMarks(previous, normalized)
    ) {
      result ??= descendants.slice(0, index);
      result[result.length - 1] = {
        ...previous,
        text: previous.text + normalized.text,
      };
      continue;
    }

    if (result) {
      result.push(normalized);
    } else if (normalized !== node) {
      result = descendants.slice(0, index);
      result.push(normalized);
    }
  }

  return result ?? descendants;
};

import isEqual from 'lodash/isEqual.js';

import { ElementApi, TextApi, type Descendant } from '../../../facade';
import {
  getDomFirstChild,
  getDomNextSibling,
  isHtmlBlockElement,
  isHtmlElement,
  isHtmlText,
} from './htmlDom';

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
    for (
      let child = getDomFirstChild(parent);
      child;
      child = getDomNextSibling(child)
    ) {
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

    if (lv !== rv && !isEqual(lv, rv)) return false;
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

const invalidJsonProperty = (): never => {
  throw new Error('Content slice must encode to JSON-compatible data.');
};

const snapshotDecodedJsonValue = (
  value: unknown,
  active: Set<object>
): unknown => {
  if (value === null) return null;

  switch (typeof value) {
    case 'boolean':
    case 'string': {
      return value;
    }
    case 'number': {
      if (!Number.isFinite(value) || Object.is(value, -0)) {
        return invalidJsonProperty();
      }

      return value;
    }
    case 'object': {
      break;
    }
    default: {
      return invalidJsonProperty();
    }
  }

  if (active.has(value)) return invalidJsonProperty();
  active.add(value);
  try {
    if (Array.isArray(value)) {
      const frozen = Object.isFrozen(value);
      let copy: unknown[] | null = null;

      for (let i = 0; i < value.length; i += 1) {
        if (!Object.hasOwn(value, i)) return invalidJsonProperty();
        const item = value[i];
        const nextItem = snapshotDecodedJsonValue(item, active);

        if (nextItem !== item || !frozen) {
          copy ??= value.slice(0, i);
          copy.push(nextItem);
        } else if (copy) {
          copy.push(nextItem);
        }
      }

      return copy ? Object.freeze(copy) : value;
    }

    const proto = Object.getPrototypeOf(value);

    if (proto !== Object.prototype && proto !== null) {
      return invalidJsonProperty();
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return invalidJsonProperty();
    }

    const frozen = Object.isFrozen(value);
    const keys = Object.keys(value);
    let needsClone = !frozen || proto === null;
    const entries = new Array<readonly [string, unknown]>(keys.length);

    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const desc = Object.getOwnPropertyDescriptor(value, key);

      if (!desc || !('value' in desc)) return invalidJsonProperty();
      const nextVal = snapshotDecodedJsonValue(desc.value, active);

      if (nextVal !== desc.value) needsClone = true;
      entries[i] = [key, nextVal] as const;
    }

    if (!needsClone) return value;

    const copy: Record<string, unknown> = {};

    for (const [key, nextVal] of entries) {
      Object.defineProperty(copy, key, {
        configurable: true,
        enumerable: true,
        value: nextVal,
        writable: true,
      });
    }

    return Object.freeze(copy);
  } finally {
    active.delete(value);
  }
};

/** Deeply validate and freeze freshly decoded HTML nodes without copying owned mutable shells. @internal */
export const freezeOwnedDecodedNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  const active = new Set<object>();
  const freezeList = (list: readonly Descendant[]): readonly Descendant[] => {
    const listFrozen = Object.isFrozen(list);
    let nextList: Descendant[] | null = null;

    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      let nextNode: Descendant = node;

      if (TextApi.isText(node)) {
        const nodeFrozen = Object.isFrozen(node);
        const record = node as Record<string, unknown>;
        let cloned: Record<string, unknown> | null = null;

        for (const key in record) {
          if (key === 'text' || !Object.hasOwn(record, key)) continue;
          const prop = record[key];
          const nextProp = snapshotDecodedJsonValue(prop, active);

          if (nextProp !== prop) {
            if (nodeFrozen) {
              cloned ??= { ...record };
              Object.defineProperty(cloned, key, {
                configurable: true,
                enumerable: true,
                value: nextProp,
                writable: true,
              });
            } else {
              Object.defineProperty(record, key, {
                configurable: true,
                enumerable: true,
                value: nextProp,
                writable: true,
              });
            }
          }
        }
        if (cloned) {
          nextNode = Object.freeze(cloned) as Descendant;
        } else if (!nodeFrozen) {
          Object.freeze(node);
        }
      } else if (ElementApi.isElement(node)) {
        const nodeFrozen = Object.isFrozen(node);
        const nextChildren = freezeList(node.children);
        const record = node as Record<string, unknown>;
        let cloned: Record<string, unknown> | null = null;

        if (nextChildren !== node.children) {
          if (nodeFrozen) {
            cloned = { ...record, children: nextChildren };
          } else {
            record.children = nextChildren;
          }
        }
        for (const key in record) {
          if (
            key === 'children' ||
            key === 'type' ||
            !Object.hasOwn(record, key)
          ) {
            continue;
          }
          const prop = record[key];
          const nextProp = snapshotDecodedJsonValue(prop, active);

          if (nextProp !== prop) {
            if (nodeFrozen) {
              cloned ??= { ...record };
              Object.defineProperty(cloned, key, {
                configurable: true,
                enumerable: true,
                value: nextProp,
                writable: true,
              });
            } else {
              Object.defineProperty(record, key, {
                configurable: true,
                enumerable: true,
                value: nextProp,
                writable: true,
              });
            }
          }
        }
        if (cloned) {
          nextNode = Object.freeze(cloned) as Descendant;
        } else if (!nodeFrozen) {
          Object.freeze(node);
        }
      } else {
        throw new Error('Content slice node must be an element or text node.');
      }

      if (nextNode !== node) {
        if (listFrozen) {
          nextList ??= list.slice(0, i);
          nextList.push(nextNode);
        } else {
          (list as Descendant[])[i] = nextNode;
        }
      } else if (nextList) {
        nextList.push(nextNode);
      }
    }

    if (nextList) return Object.freeze(nextList);

    return listFrozen ? list : Object.freeze(list);
  };

  return freezeList(nodes);
};

import type { Descendant } from 'platejs';
import { jsx } from 'platejs/hyperscript';

import type { CustomElement } from '../custom-types.d';
import { type DeserializedChild, INLINE_ELEMENT_TYPES } from './attributes';

export const isTopLevelBlock = (node: unknown): node is CustomElement =>
  typeof node === 'object' &&
  node != null &&
  'children' in node &&
  'type' in node &&
  !INLINE_ELEMENT_TYPES.has((node as CustomElement).type);

export const getMeaningfulChildren = (children: DeserializedChild[]) =>
  children.filter(
    (child) => !(typeof child === 'string' && child.trim() === '')
  );

export const isOnlyLineBreakChildren = (children: DeserializedChild[]) =>
  children.length > 0 &&
  children.every(
    (child) =>
      typeof child === 'string' && child.replace(/\n/g, '').trim() === ''
  );

const isLineBreakOnlyString = (child: unknown): child is string =>
  typeof child === 'string' &&
  child.includes('\n') &&
  child.replace(/\n/g, '').trim() === '';

const createEmptyParagraph = () => ({
  type: 'paragraph',
  children: [{ text: '' }],
});

const isListItemElement = (node: unknown): node is CustomElement =>
  isTopLevelBlock(node) && node.type === 'list-item';

export const normalizeInlineChildren = (children: DeserializedChild[]) =>
  children.map((child) =>
    typeof child === 'string' ? jsx('text', {}, child) : child
  );

export const normalizeMixedBlockChildren = (children: DeserializedChild[]) => {
  if (!children.some(isTopLevelBlock)) {
    return children;
  }

  const result: DeserializedChild[] = [];
  let inlineChildren: DeserializedChild[] = [];
  const flushInlineChildren = () => {
    const meaningfulChildren = getMeaningfulChildren(inlineChildren);

    if (meaningfulChildren.length > 0) {
      result.push(
        jsx(
          'element',
          { type: 'paragraph' },
          normalizeInlineChildren(meaningfulChildren)
        )
      );
    }
    inlineChildren = [];
  };

  for (const child of children) {
    if (isTopLevelBlock(child)) {
      flushInlineChildren();
      result.push(child);
    } else {
      inlineChildren.push(child);
    }
  }
  flushInlineChildren();

  return result;
};

export const getCommentBoundedFragmentRoot = (
  body: HTMLElement
): HTMLElement => {
  const walker = body.ownerDocument.createTreeWalker(body, 128);
  let start: Comment | null = null;
  let end: Comment | null = null;

  while (walker.nextNode()) {
    const comment = walker.currentNode as Comment;
    const marker = comment.nodeValue?.trim().toLowerCase();

    if (marker === 'startfragment') {
      start = comment;
      continue;
    }

    if (marker === 'endfragment' && start) {
      end = comment;
      break;
    }
  }

  if (!start || !end) {
    return body;
  }

  const range = body.ownerDocument.createRange();
  range.setStartAfter(start);
  range.setEndBefore(end);

  const root = body.ownerDocument.createElement('div');
  root.appendChild(range.cloneContents());

  return root;
};

export const normalizeBodyFragment = (
  children: DeserializedChild[]
): Descendant[] => {
  const fragment: Descendant[] = [];
  let inlineChildren: DeserializedChild[] = [];
  let orphanListItems: CustomElement[] = [];

  const flushInlineChildren = () => {
    if (inlineChildren.length === 0) {
      return;
    }

    fragment.push({
      type: 'paragraph',
      children: normalizeInlineChildren(inlineChildren),
    });
    inlineChildren = [];
  };

  const flushOrphanListItems = () => {
    if (orphanListItems.length === 0) {
      return;
    }

    fragment.push({
      type: 'bulleted-list',
      children: orphanListItems,
    });
    orphanListItems = [];
  };

  for (const child of children) {
    if (typeof child === 'string' && child.trim() === '') {
      if (isLineBreakOnlyString(child)) {
        flushInlineChildren();
        flushOrphanListItems();

        for (const character of child) {
          if (character === '\n') {
            fragment.push(createEmptyParagraph());
          }
        }
      }

      continue;
    }

    if (isTopLevelBlock(child)) {
      flushInlineChildren();

      if (isListItemElement(child)) {
        orphanListItems.push(child);
        continue;
      }

      flushOrphanListItems();
      fragment.push(child);
      continue;
    }

    flushOrphanListItems();
    inlineChildren.push(child);
  }

  flushInlineChildren();
  flushOrphanListItems();

  return fragment;
};

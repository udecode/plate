import { type Descendant, isTextNode } from '../../../core';
import type { WordBlockNode, WordInlineNode } from './readWordTypes';

type StoryCommentAnchor = {
  id: string;
  kind: 'end' | 'ref' | 'start';
  offset: number;
};

export type StoryAnchorState = Readonly<{
  addAnchor: (leaf: Descendant, anchor: StoryCommentAnchor) => void;
  attachVoidBlockComments: (
    decoded: Descendant | readonly Descendant[],
    commentStarts?: readonly string[],
    commentEnds?: readonly string[]
  ) => void;
  commentAnchorsByNode: WeakMap<Descendant, StoryCommentAnchor[]>;
  findFirstTextLeaf: (node: Descendant) => Descendant | undefined;
  findLastTextLeaf: (node: Descendant) => Descendant | undefined;
  flushPendingStartsOnto: (leaf: Descendant, offset?: number) => void;
  pendingStarts: string[];
}>;

export const createStoryAnchorState = (): StoryAnchorState => {
  const commentAnchorsByNode = new WeakMap<Descendant, StoryCommentAnchor[]>();
  const pendingStarts: string[] = [];

  const addAnchor = (leaf: Descendant, anchor: StoryCommentAnchor) => {
    const list = commentAnchorsByNode.get(leaf) ?? [];

    list.push(anchor);
    commentAnchorsByNode.set(leaf, list);
  };

  const findFirstTextLeaf = (node: Descendant): Descendant | undefined => {
    if (isTextNode(node)) return node;
    for (const child of node.children) {
      const found = findFirstTextLeaf(child);

      if (found) return found;
    }

    return undefined;
  };

  const findLastTextLeaf = (node: Descendant): Descendant | undefined => {
    if (isTextNode(node)) return node;
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const found = findLastTextLeaf(node.children[i]);

      if (found) return found;
    }

    return undefined;
  };

  const flushPendingStartsOnto = (leaf: Descendant, offset = 0) => {
    while (pendingStarts.length > 0) {
      const id = pendingStarts.shift() as string;

      addAnchor(leaf, { id, kind: 'start', offset });
    }
  };

  const attachVoidBlockComments = (
    decoded: Descendant | readonly Descendant[],
    commentStarts?: readonly string[],
    commentEnds?: readonly string[]
  ) => {
    const nodes = Array.isArray(decoded) ? decoded : [decoded];
    const firstLeaf = nodes
      .map((node) => findFirstTextLeaf(node as Descendant))
      .find(Boolean);

    if (!firstLeaf) return;
    flushPendingStartsOnto(firstLeaf);
    for (const id of commentStarts ?? []) {
      addAnchor(firstLeaf, { id, kind: 'start', offset: 0 });
    }
    for (const id of commentEnds ?? []) {
      addAnchor(firstLeaf, { id, kind: 'end', offset: 0 });
    }
  };

  return {
    addAnchor,
    attachVoidBlockComments,
    commentAnchorsByNode,
    findFirstTextLeaf,
    findLastTextLeaf,
    flushPendingStartsOnto,
    pendingStarts,
  };
};

export const collectTocComments = (
  anchors: StoryAnchorState,
  firstLeaf: Descendant,
  items: readonly WordBlockNode[]
): void => {
  const walkInlines = (inlines: readonly WordInlineNode[]) => {
    for (const inline of inlines) {
      if (inline.kind === 'commentStart') {
        anchors.addAnchor(firstLeaf, {
          id: inline.id,
          kind: 'start',
          offset: 0,
        });
      } else if (inline.kind === 'commentEnd') {
        anchors.addAnchor(firstLeaf, {
          id: inline.id,
          kind: 'end',
          offset: 0,
        });
      } else if (inline.kind === 'link') {
        walkInlines(inline.children);
      }
    }
  };

  for (const item of items) {
    if (
      item.kind === 'paragraph' ||
      item.kind === 'heading' ||
      item.kind === 'codeBlock'
    ) {
      walkInlines(item.children);
    } else if (item.kind === 'blockquote' || item.kind === 'toc') {
      collectTocComments(anchors, firstLeaf, item.children);
    }
  }
};

export const consumeFieldInventoryStarts = (
  consumedInventoryStarts: Set<number>,
  items: readonly WordInlineNode[]
): void => {
  for (const item of items) {
    if (item.kind === 'wordField' && item.inventoryStarts) {
      for (const start of item.inventoryStarts) {
        consumedInventoryStarts.add(start);
      }
    } else if (item.kind === 'link') {
      consumeFieldInventoryStarts(consumedInventoryStarts, item.children);
    }
  }
};

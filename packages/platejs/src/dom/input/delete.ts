import {
  type Transaction,
  type Point,
  type Path,
  type Descendant,
  type TextSelection,
  getNodeAtDoc,
  pathEquals,
  isElementNode,
  isTextNode,
} from '../../core';
import {
  findFirstLeafPath,
  isCollapsedSelection,
  isInlineTypeName,
  orderedSelectionPoints,
  sameTextLeafMarks,
} from '../input-helpers';

export function textBlockPath(
  path: Path,
  readNode: (path: Path) => Descendant | null | undefined,
  isInline: (type: string) => boolean
): Path {
  let parent = path.slice(0, -1);
  while (parent.length > 1) {
    const node = readNode(parent);
    if (node && isElementNode(node) && !isInlineTypeName(node.type, isInline)) {
      break;
    }
    parent = parent.slice(0, -1);
  }
  return parent;
}

/** Let the browser determine word boundaries, but never consume a preceding soft break. */
export function deletionTarget(
  target: TextSelection | null,
  type: string,
  readNode: (path: Path) => Descendant | null | undefined
) {
  if (!target || isCollapsedSelection(target)) return null;
  const [from, to] = orderedSelectionPoints(target);
  if (
    type.endsWith('LineBackward') &&
    pathEquals(from.path, to.path) &&
    to.offset - from.offset > 1
  ) {
    const leaf = readNode(from.path);
    if (
      leaf &&
      isTextNode(leaf) &&
      leaf.text.slice(from.offset, to.offset).includes('\n')
    ) {
      return null;
    }
  }
  return target;
}

export function wordDeleteOffset(
  text: string,
  offset: number,
  forward: boolean
): number {
  const span = forward
    ? /^\s*(?:[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]+)/u.exec(
        text.slice(offset)
      )
    : /(?:[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]+)\s*$/u.exec(
        text.slice(0, offset)
      );
  if (!span) return forward ? text.length : 0;
  return forward ? offset + span[0].length : span.index;
}

export const removeInlineAndMergeSiblings = (
  { root }: { readonly root?: string },
  tx: Transaction,
  enclosingPath: Path,
  inlineIdx: number,
  fallbackPt: Point,
  fallbackFirstLeaf = false
): Point => {
  tx.removeNodes(enclosingPath, inlineIdx, 1, root);
  const afterBlock = getNodeAtDoc(tx.getValue(), enclosingPath, root);
  if (afterBlock && isElementNode(afterBlock)) {
    const prevIdx = inlineIdx - 1;
    const prevSib = prevIdx >= 0 ? afterBlock.children[prevIdx] : undefined;
    const nextSib = afterBlock.children[inlineIdx];
    if (
      prevSib &&
      nextSib &&
      isTextNode(prevSib) &&
      isTextNode(nextSib) &&
      sameTextLeafMarks(prevSib, nextSib)
    ) {
      const mergeOff = prevSib.text.length;
      if (nextSib.text.length > 0) {
        tx.insertText(
          [...enclosingPath, prevIdx],
          mergeOff,
          nextSib.text,
          root
        );
      }
      tx.removeNodes(enclosingPath, inlineIdx, 1, root);
      return { offset: mergeOff, path: [...enclosingPath, prevIdx] };
    }
    if (prevSib && isTextNode(prevSib)) {
      return {
        offset: prevSib.text.length,
        path: [...enclosingPath, prevIdx],
      };
    }
    if (nextSib && isTextNode(nextSib)) {
      return { offset: 0, path: [...enclosingPath, inlineIdx] };
    }
    if (fallbackFirstLeaf) {
      return {
        offset: 0,
        path: findFirstLeafPath(afterBlock.children, enclosingPath),
      };
    }
  }
  return fallbackPt;
};

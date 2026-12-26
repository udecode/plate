import {
  cloneValue,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  sameValue,
  type Transaction,
} from '../../core';
import {
  getAuthoredEntries,
  isInlineOrLinkType,
  sameAllLeafProps,
  toAuthoredProp,
} from '../node-helpers';

export function mergeNeighborsInTx(
  editor: Editor,
  tx: Transaction,
  parentPath: Path,
  aroundIdx: number,
  root?: string
): void {
  const mergePair = (leftIdx: number) => {
    const parent = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (
      !isElementNode(parent) ||
      leftIdx < 0 ||
      leftIdx + 1 >= parent.children.length
    ) {
      return;
    }
    const left = parent.children[leftIdx];
    const rightIdx = leftIdx + 1;
    let right = parent.children[rightIdx];
    if (
      isElementNode(left) &&
      isInlineOrLinkType(editor, left.type) &&
      isTextNode(right) &&
      right.text.length === 0 &&
      getAuthoredEntries(right).length === 0 &&
      rightIdx + 1 < parent.children.length
    ) {
      const afterEmpty = parent.children[rightIdx + 1];
      if (isElementNode(afterEmpty) && afterEmpty.type === left.type) {
        tx.removeNodes(parentPath, rightIdx, 1, root);
        const updated = getNodeAtDoc(tx.getValue(), parentPath, root);
        if (!isElementNode(updated)) return;
        right = updated.children[rightIdx];
      }
    }
    if (
      isElementNode(left) &&
      isElementNode(right) &&
      left.type === right.type &&
      isInlineOrLinkType(editor, left.type) &&
      sameValue(
        (left as Record<string, unknown>).url,
        (right as Record<string, unknown>).url
      )
    ) {
      const leftChildCount = left.children.length;
      const leftPath = [...parentPath, leftIdx];
      const rightChildren = cloneValue(right.children);
      const nextLeftAuthored = getAuthoredEntries(left).filter(
        (m) => m.cut === undefined
      );
      tx.setNodeProps(
        leftPath,
        { authored: toAuthoredProp(nextLeftAuthored) },
        root
      );
      if (rightChildren.length > 0) {
        tx.insertNodes(leftPath, leftChildCount, rightChildren, root);
      }
      tx.removeNodes(parentPath, leftIdx + 1, 1, root);
      if (leftChildCount > 0) {
        mergeNeighborsInTx(
          editor,
          tx,
          leftPath,
          Math.max(0, leftChildCount - 1),
          root
        );
      }
      return;
    }
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      sameAllLeafProps(left, right)
    ) {
      tx.joinNodes([...parentPath, leftIdx + 1], root);
    }
  };
  mergePair(aroundIdx);
  if (aroundIdx > 0) mergePair(aroundIdx - 1);
}

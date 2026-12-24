import {
  cloneValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  sameValue,
  type Transaction,
} from '../../core';
import { getAuthoredEntries, sameAllLeafProps } from '../node-helpers';

export function mergeNeighborsInTx(
  editor: Editor,
  tx: Transaction,
  parentPath: Path,
  aroundIdx: number,
  root?: string
): void {
  const mergePair = (leftIdx: number) => {
    const parent = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!parent || !isElementNode(parent)) return;
    if (leftIdx < 0 || leftIdx + 1 >= parent.children.length) return;
    const left = parent.children[leftIdx];
    const rightIdx = leftIdx + 1;
    let right = parent.children[rightIdx];
    if (
      left &&
      isElementNode(left) &&
      right &&
      isTextNode(right) &&
      right.text.length === 0 &&
      getAuthoredEntries(right).length === 0 &&
      rightIdx + 1 < parent.children.length
    ) {
      const afterEmpty = parent.children[rightIdx + 1];
      if (
        afterEmpty &&
        isElementNode(afterEmpty) &&
        afterEmpty.type === left.type &&
        (left.type === 'link' ||
          left.type === 'a' ||
          editor.state.schema.isInline(left.type))
      ) {
        tx.removeNodes(parentPath, rightIdx, 1, root);
        const updatedParent = getNodeAtDoc(tx.getValue(), parentPath, root);
        if (!updatedParent || !isElementNode(updatedParent)) return;
        right = updatedParent.children[rightIdx];
      }
    }
    if (
      left &&
      right &&
      isElementNode(left) &&
      isElementNode(right) &&
      left.type === right.type &&
      (left.type === 'link' ||
        left.type === 'a' ||
        editor.state.schema.isInline(left.type))
    ) {
      const leftUrl = (left as Record<string, unknown>).url;
      const rightUrl = (right as Record<string, unknown>).url;
      if (sameValue(leftUrl, rightUrl)) {
        const leftChildCount = left.children.length;
        const leftPath = [...parentPath, leftIdx];
        const rightChildren = cloneValue(right.children);
        const stripCut = (n: ElementNode) =>
          getAuthoredEntries(n).filter((m) => m.cut === undefined);
        const nextLeftAuthored = stripCut(left);
        tx.setNodeProps(
          leftPath,
          {
            authored:
              nextLeftAuthored.length > 0 ? nextLeftAuthored : undefined,
          },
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
    }
    if (
      !left ||
      !right ||
      !isTextNode(left) ||
      !isTextNode(right) ||
      !sameAllLeafProps(left, right)
    ) {
      return;
    }
    tx.joinNodes([...parentPath, leftIdx + 1], root);
  };
  mergePair(aroundIdx);
  if (aroundIdx > 0) mergePair(aroundIdx - 1);
}

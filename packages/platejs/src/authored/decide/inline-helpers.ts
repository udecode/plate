import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  pathEquals,
  type Transaction,
} from '../../core';
import { DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import {
  findEdgeContentBlockPath,
  getAuthoredEntries,
  getChildrenAt,
  getDocRootNodes,
  isBlockContainerElement,
  isEmptyTextBlock,
  isRequiredPrefixSlot,
  isStruckNode,
  isTableElement,
  isVoidElementLike,
} from '../node-helpers';
import {
  countDocElements,
  walkDocPostOrder,
  walkDocPreOrder,
} from '../verdict-helpers';
import { mergeNeighborsInTx } from './merge-neighbors';

export { walkDocPostOrder, walkDocPreOrder };

export function runDecideFixpoint<T>(
  tx: Transaction,
  findNext: (doc: DocumentValue) => T | null,
  applyHit: (hit: T, docBefore: DocumentValue) => void
): void {
  const budget = countDocElements(tx.getValue()) + 16;
  for (let guard = 0; guard < budget; guard += 1) {
    const docBefore = tx.getValue();
    const hit = findNext(docBefore);
    if (hit === null) return;
    const stepsBefore = tx.steps.length;
    applyHit(hit, docBefore);
    if (tx.steps.length === stepsBefore && tx.getValue() === docBefore) {
      throw DECIDE_NON_PROGRESS_ABORT;
    }
  }
  if (findNext(tx.getValue()) !== null) throw DECIDE_NON_PROGRESS_ABORT;
}

export const findNodeWithEndKey = (
  doc: DocumentValue,
  root: string | undefined,
  splitKey: string
): { readonly node: ElementNode; readonly path: Path } | null => {
  let hit: { readonly node: ElementNode; readonly path: Path } | null = null;
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length && !hit; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (
        getAuthoredEntries(node).some(
          (m) => m.kind === 'end' && m.key === splitKey
        )
      ) {
        hit = { node, path };
        return;
      }
      walk(node.children, path);
    }
  };
  walk(getDocRootNodes(doc, root), []);
  return hit;
};

const findSurvivingSibling = (
  doc: DocumentValue,
  path: Path,
  root: string | undefined,
  dir: -1 | 1
): Path | null => {
  if (path.length === 0) return null;
  const parentPath = path.slice(0, -1);
  const siblings = getChildrenAt(doc, parentPath, root);
  for (
    let i = (path.at(-1) ?? 0) + dir;
    i >= 0 && i < siblings.length;
    i += dir
  ) {
    const sib = siblings[i];
    if (isElementNode(sib) && !isStruckNode(sib)) return [...parentPath, i];
  }
  return null;
};

export const findKeptSiblingAfter = (
  doc: DocumentValue,
  sourcePath: Path,
  root: string | undefined
): Path | null => findSurvivingSibling(doc, sourcePath, root, 1);

export const findPrecedingSurvivingSibling = (
  doc: DocumentValue,
  blockPath: Path,
  root: string | undefined
): Path | null => findSurvivingSibling(doc, blockPath, root, -1);

const pruneEmptyContainers = (
  tx: Transaction,
  startPath: Path,
  minDepth: number,
  root: string | undefined
) => {
  for (let cur = startPath; cur.length >= minDepth; cur = cur.slice(0, -1)) {
    const node = getNodeAtDoc(tx.getValue(), cur, root);
    if (
      !isElementNode(node) ||
      node.children.length > 0 ||
      isTableElement(node)
    ) {
      break;
    }
    tx.removeNodes(cur.slice(0, -1), cur.at(-1) ?? 0, 1, root);
  }
};

export const joinBlockIntoTarget = (
  editor: Editor,
  matchesMark: (mark: Record<string, unknown>) => boolean,
  tx: Transaction,
  targetPath: Path,
  sourcePath: Path,
  root: string | undefined,
  carryEnds: ReadonlyArray<Record<string, unknown>>,
  preserveSourceIfTargetEmpty = false
) => {
  const curDoc = tx.getValue();
  const targetNode = getNodeAtDoc(curDoc, targetPath, root);
  const sourceNode = getNodeAtDoc(curDoc, sourcePath, root);
  if (!isElementNode(targetNode) || !isElementNode(sourceNode)) return;

  const targetParent = targetPath.slice(0, -1);
  const sourceParent = sourcePath.slice(0, -1);
  const targetIdx = targetPath.at(-1) ?? 0;
  const sourceIdx = sourcePath.at(-1) ?? 0;
  const targetIsContainer = isBlockContainerElement(editor, targetNode);
  const sourceIsContainer = isBlockContainerElement(editor, sourceNode);
  const canDropEmptyTarget =
    preserveSourceIfTargetEmpty &&
    pathEquals(targetParent, sourceParent) &&
    !isTableElement(targetNode) &&
    !targetIsContainer &&
    !isVoidElementLike(editor, targetNode) &&
    isEmptyTextBlock(targetNode) &&
    !isRequiredPrefixSlot(editor, curDoc, targetParent, targetIdx, root);

  if (canDropEmptyTarget && isTableElement(sourceNode)) {
    if (targetNode.type === 'paragraph') {
      tx.removeNodes(targetParent, targetIdx, 1, root);
    }
    return;
  }
  if (isTableElement(targetNode) || isTableElement(sourceNode)) return;

  if (
    canDropEmptyTarget &&
    !sourceIsContainer &&
    !isVoidElementLike(editor, sourceNode) &&
    targetNode.type !== sourceNode.type
  ) {
    const mergedEnds = [
      ...getAuthoredEntries(targetNode).filter((m) => m.kind === 'end'),
      ...carryEnds,
    ];
    if (mergedEnds.length > 0) {
      tx.setNodeProps(
        sourcePath,
        { authored: [...getAuthoredEntries(sourceNode), ...mergedEnds] },
        root
      );
    }
    tx.removeNodes(targetParent, targetIdx, 1, root);
    return;
  }

  const mismatchedContainers =
    targetIsContainer !== sourceIsContainer ||
    (targetIsContainer &&
      sourceIsContainer &&
      targetNode.type !== sourceNode.type);
  const dstPath =
    mismatchedContainers && targetIsContainer
      ? findEdgeContentBlockPath(
          editor,
          curDoc,
          targetPath,
          root,
          'last',
          false
        )
      : targetPath;
  const srcPath =
    mismatchedContainers && sourceIsContainer
      ? findEdgeContentBlockPath(
          editor,
          curDoc,
          sourcePath,
          root,
          'first',
          false
        )
      : sourcePath;
  if (!dstPath || !srcPath) return;
  const dstNode = getNodeAtDoc(curDoc, dstPath, root);
  const srcNode = getNodeAtDoc(curDoc, srcPath, root);
  if (
    !isElementNode(dstNode) ||
    !isElementNode(srcNode) ||
    !editor.state.schema.canPlace(srcNode.children, {
      parentType: dstNode.type,
    })
  ) {
    return;
  }

  const joinChildIdx = dstNode.children.length;
  if (carryEnds.length > 0) {
    tx.setNodeProps(
      dstPath,
      { authored: [...getAuthoredEntries(dstNode), ...carryEnds] },
      root
    );
  }

  const canJoinDirectly =
    !mismatchedContainers &&
    pathEquals(targetParent, sourceParent) &&
    sourceIdx === targetIdx + 1 &&
    !getAuthoredEntries(srcNode).some(
      (m) => m.kind === 'delete' && !matchesMark(m)
    );

  if (canJoinDirectly) {
    tx.joinNodes(srcPath, root);
  } else {
    const clonedChildren = cloneValue(srcNode.children);
    if (clonedChildren.length > 0) {
      tx.insertNodes(dstPath, joinChildIdx, clonedChildren, root);
    }
    const srcParent = srcPath.slice(0, -1);
    tx.removeNodes(srcParent, srcPath.at(-1) ?? 0, 1, root);
    if (mismatchedContainers && sourceIsContainer) {
      pruneEmptyContainers(tx, srcParent, sourcePath.length, root);
    }
  }

  if (joinChildIdx > 0) {
    mergeNeighborsInTx(
      editor,
      tx,
      dstPath,
      Math.max(0, joinChildIdx - 1),
      root
    );
  }
};

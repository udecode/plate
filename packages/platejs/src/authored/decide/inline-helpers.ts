import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  type Transaction,
} from '../../core';
import {
  findEdgeContentBlockPath,
  getAuthoredEntries,
  isBlockContainerElement,
  isStruckNode,
  isTableElement,
  isVoidElementLike,
} from '../node-helpers';
import { mergeNeighborsInTx } from './merge-neighbors';

const collectRootNames = (doc: DocumentValue): Array<string | undefined> => {
  const out: Array<string | undefined> = [undefined];
  if (doc.roots) {
    for (const rk of Object.keys(doc.roots)) {
      if (isSafeObjectKey(rk) && Object.hasOwn(doc.roots, rk)) {
        out.push(rk);
      }
    }
  }
  return out;
};

export const getRootList = (
  doc: DocumentValue,
  root: string | undefined
): readonly Descendant[] =>
  root && doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : doc.children;

export const walkDocPostOrder = (
  doc: DocumentValue,
  visit: (node: Descendant, path: Path, root: string | undefined) => void
) => {
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ) => {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isElementNode(node)) {
        walk(node.children, path, root);
      }
      visit(node, path, root);
    }
  };
  for (const r of collectRootNames(doc)) {
    walk(getRootList(doc, r), [], r);
  }
};

export const walkDocPreOrder = (
  doc: DocumentValue,
  visit: (
    node: Descendant,
    path: Path,
    root: string | undefined
  ) => boolean | void
) => {
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root: string | undefined
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      const stop = visit(node, path, root);
      if (stop === true) continue;
      if (isElementNode(node)) {
        walk(node.children, path, root);
      }
    }
  };
  for (const r of collectRootNames(doc)) {
    walk(getRootList(doc, r), [], r);
  }
};

export const findNodeWithEndKey = (
  doc: DocumentValue,
  root: string | undefined,
  splitKey: string
): { readonly node: ElementNode; readonly path: Path } | null => {
  let hit: { readonly node: ElementNode; readonly path: Path } | null = null;
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      if (hit) return;
      const node = nodes[i];
      const path = [...prefix, i];
      if (isElementNode(node)) {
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
    }
  };
  walk(getRootList(doc, root), []);
  return hit;
};

export const findKeptSiblingAfter = (
  doc: DocumentValue,
  sourcePath: Path,
  root: string | undefined
): Path | null => {
  if (sourcePath.length === 0) return null;
  const parentPath = sourcePath.slice(0, -1);
  const startIdx = (sourcePath.at(-1) ?? 0) + 1;
  const siblings =
    parentPath.length === 0
      ? getRootList(doc, root)
      : (() => {
          const p = getNodeAtDoc(doc, parentPath, root);
          return p && isElementNode(p) ? p.children : [];
        })();
  for (let i = startIdx; i < siblings.length; i += 1) {
    const sib = siblings[i];
    if (isElementNode(sib) && !isStruckNode(sib)) {
      return [...parentPath, i];
    }
  }
  return null;
};

export const findPrecedingSurvivingSibling = (
  doc: DocumentValue,
  blockPath: Path,
  root: string | undefined
): Path | null => {
  if (blockPath.length === 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const startIdx = (blockPath.at(-1) ?? 0) - 1;
  const siblings =
    parentPath.length === 0
      ? getRootList(doc, root)
      : (() => {
          const p = getNodeAtDoc(doc, parentPath, root);
          return p && isElementNode(p) ? p.children : [];
        })();
  for (let i = startIdx; i >= 0; i -= 1) {
    const sib = siblings[i];
    if (isElementNode(sib) && !isStruckNode(sib)) {
      return [...parentPath, i];
    }
  }
  return null;
};

const pruneEmptyContainers = (
  tx: Transaction,
  startPath: Path,
  minDepth: number,
  root: string | undefined
) => {
  for (let cur = startPath; cur.length >= minDepth; cur = cur.slice(0, -1)) {
    const node = getNodeAtDoc(tx.getValue(), cur, root);
    if (
      !node ||
      !isElementNode(node) ||
      node.children.length > 0 ||
      isTableElement(node)
    ) {
      break;
    }
    tx.removeNodes(cur.slice(0, -1), cur.at(-1) ?? 0, 1, root);
  }
};

const isRequiredPrefixSlot = (
  editor: Editor,
  doc: DocumentValue,
  parentPath: Path,
  idx: number,
  root: string | undefined
): boolean => {
  if (parentPath.length === 0) {
    return !root && Boolean(editor.state.schema.rootConstraint?.prefix[idx]);
  }
  const parent = getNodeAtDoc(doc, parentPath, root);
  return (
    isElementNode(parent) &&
    Boolean(editor.state.schema.nodes.get(parent.type)?.contentPrefix?.[idx])
  );
};

const isEmptyTextBlock = (node: ElementNode): boolean =>
  node.children.length === 1 &&
  isTextNode(node.children[0]) &&
  node.children[0].text.length === 0;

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
  if (
    !targetNode ||
    !sourceNode ||
    !isElementNode(targetNode) ||
    !isElementNode(sourceNode)
  ) {
    return;
  }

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

  if (isTableElement(targetNode) || isTableElement(sourceNode)) {
    return;
  }

  if (
    canDropEmptyTarget &&
    !sourceIsContainer &&
    !isVoidElementLike(editor, sourceNode) &&
    targetNode.type !== sourceNode.type
  ) {
    const targetEnds = getAuthoredEntries(targetNode).filter(
      (m) => m.kind === 'end'
    );
    const mergedEnds = [...targetEnds, ...carryEnds];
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

  if (
    targetIsContainer !== sourceIsContainer ||
    (targetIsContainer &&
      sourceIsContainer &&
      targetNode.type !== sourceNode.type)
  ) {
    const resolvedTargetPath = targetIsContainer
      ? findEdgeContentBlockPath(
          editor,
          curDoc,
          targetPath,
          root,
          'last',
          false
        )
      : targetPath;
    const resolvedSourcePath = sourceIsContainer
      ? findEdgeContentBlockPath(
          editor,
          curDoc,
          sourcePath,
          root,
          'first',
          false
        )
      : sourcePath;
    if (!resolvedTargetPath || !resolvedSourcePath) return;
    const resolvedTarget = getNodeAtDoc(curDoc, resolvedTargetPath, root);
    const resolvedSource = getNodeAtDoc(curDoc, resolvedSourcePath, root);
    if (
      !resolvedTarget ||
      !resolvedSource ||
      !isElementNode(resolvedTarget) ||
      !isElementNode(resolvedSource) ||
      !editor.state.schema.canPlace(resolvedSource.children, {
        parentType: resolvedTarget.type,
      })
    ) {
      return;
    }
    const joinChildIdx = resolvedTarget.children.length;
    if (carryEnds.length > 0) {
      const targetMarks = getAuthoredEntries(resolvedTarget);
      tx.setNodeProps(
        resolvedTargetPath,
        { authored: [...targetMarks, ...carryEnds] },
        root
      );
    }
    const clonedChildren = cloneValue(resolvedSource.children);
    if (clonedChildren.length > 0) {
      tx.insertNodes(resolvedTargetPath, joinChildIdx, clonedChildren, root);
    }
    tx.removeNodes(
      resolvedSourcePath.slice(0, -1),
      resolvedSourcePath.at(-1) ?? 0,
      1,
      root
    );
    if (sourceIsContainer) {
      pruneEmptyContainers(
        tx,
        resolvedSourcePath.slice(0, -1),
        sourcePath.length,
        root
      );
    }
    if (joinChildIdx > 0) {
      mergeNeighborsInTx(
        editor,
        tx,
        resolvedTargetPath,
        Math.max(0, joinChildIdx - 1),
        root
      );
    }
    return;
  }

  if (
    !editor.state.schema.canPlace(sourceNode.children, {
      parentType: targetNode.type,
    })
  ) {
    return;
  }

  const joinChildIdx = targetNode.children.length;

  if (carryEnds.length > 0) {
    const targetMarks = getAuthoredEntries(targetNode);
    tx.setNodeProps(
      targetPath,
      { authored: [...targetMarks, ...carryEnds] },
      root
    );
  }

  const sourceHasUnmatchedDelete = getAuthoredEntries(sourceNode).some(
    (m) => m.kind === 'delete' && !matchesMark(m)
  );
  const directlyAdjacent =
    pathEquals(targetParent, sourceParent) && sourceIdx === targetIdx + 1;

  if (directlyAdjacent && !sourceHasUnmatchedDelete) {
    tx.joinNodes(sourcePath, root);
  } else {
    const clonedChildren = cloneValue(sourceNode.children);
    if (clonedChildren.length > 0) {
      tx.insertNodes(targetPath, joinChildIdx, clonedChildren, root);
    }
    tx.removeNodes(sourceParent, sourceIdx, 1, root);
  }

  if (joinChildIdx > 0) {
    mergeNeighborsInTx(
      editor,
      tx,
      targetPath,
      Math.max(0, joinChildIdx - 1),
      root
    );
  }
};

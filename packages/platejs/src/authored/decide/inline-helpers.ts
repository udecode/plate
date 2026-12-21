import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  type Path,
  pathEquals,
  type Transaction,
} from '../../core';
import { getAuthoredEntries, isStruckNode } from '../node-helpers';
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

export const joinBlockIntoTarget = (
  editor: Editor,
  matchesMark: (mark: Record<string, unknown>) => boolean,
  tx: Transaction,
  targetPath: Path,
  sourcePath: Path,
  root: string | undefined,
  carryEnds: ReadonlyArray<Record<string, unknown>>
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

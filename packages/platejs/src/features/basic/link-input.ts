import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Editor,
  type Transaction,
  type Point,
  type TextNode,
  textInsertAt,
  nodesInsert,
} from '../../core';

export function findInlineLinkEndExit(
  editor: Editor,
  docVal: ReturnType<Transaction['getValue']>,
  pt: Point,
  root: string | undefined,
  isSchemaInline: (type: string) => boolean
) {
  if (
    !editor.kit.pluginsByKey.has('link') &&
    !editor.kit.pluginsByKey.has('a')
  ) {
    return null;
  }
  if (pt.path.length < 3) return null;
  const leaf = getNodeAtDoc(docVal, pt.path, root);
  if (!leaf || !isTextNode(leaf) || leaf.text.length === 0) return null;
  if (pt.offset !== leaf.text.length) return null;
  for (let depth = pt.path.length - 1; depth >= 2; depth -= 1) {
    const ancestorPath = pt.path.slice(0, depth);
    const ancestor = getNodeAtDoc(docVal, ancestorPath, root);
    if (!ancestor || !isElementNode(ancestor)) return null;
    if (pt.path[depth] !== ancestor.children.length - 1) return null;
    if (ancestor.type === 'link' || ancestor.type === 'a') {
      const parentPath = ancestorPath.slice(0, -1);
      const linkIdx = ancestorPath.at(-1) ?? 0;
      return {
        afterLinkPath: [...parentPath, linkIdx + 1],
        linkIdx,
        parentPath,
      };
    }
    if (!isSchemaInline(ancestor.type)) return null;
  }
  return null;
}
export function insertTextExitingInlineLink(
  tx: Transaction,
  pt: Point,
  text: string,
  params: {
    readonly editor: Editor;
    readonly commitCollapsedSelection: (
      transaction: Transaction,
      point: Point
    ) => void;
    readonly root: string | undefined;
    readonly isSchemaInline: (type: string) => boolean;
  }
) {
  const exit = findInlineLinkEndExit(
    params.editor,
    tx.getValue(),
    pt,
    params.root,
    params.isSchemaInline
  );
  if (!exit) return null;
  const nextSib = getNodeAtDoc(tx.getValue(), exit.afterLinkPath, params.root);
  const hasMark = (leaf: TextNode): boolean => {
    for (const [k, v] of Object.entries(leaf)) {
      if (k !== 'text' && v !== undefined && v !== false) return true;
    }
    return false;
  };
  if (nextSib && isTextNode(nextSib) && !hasMark(nextSib)) {
    textInsertAt(
      tx,
      { offset: 0, path: exit.afterLinkPath },
      text,
      params.root
    );
  } else if (nextSib && isTextNode(nextSib) && nextSib.text.length === 0) {
    const clearPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(nextSib)) {
      if (k !== 'text' && v !== undefined && v !== false) {
        clearPatch[k] = undefined;
      }
    }
    if (Object.keys(clearPatch).length > 0) {
      tx.setLeafMarks(exit.afterLinkPath, clearPatch, params.root);
    }
    textInsertAt(
      tx,
      { offset: 0, path: exit.afterLinkPath },
      text,
      params.root
    );
  } else {
    nodesInsert(tx, [{ text }], {
      at: [...exit.parentPath, exit.linkIdx + 1],
      root: params.root,
    });
  }
  tx.setStoredMarks(null);
  const caretAfter: Point = { offset: text.length, path: exit.afterLinkPath };
  params.commitCollapsedSelection(tx, caretAfter);
  return caretAfter;
}

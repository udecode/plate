import {
  compileHtmlToNodes,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../../../core';

const WORD_FRAGMENT_RE = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i;

function isPlainSameMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter((k) => k !== 'text' && a[k] !== false);
  const bKeys = Object.keys(b).filter((k) => k !== 'text' && b[k] !== false);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function findLastTextEnd(node: Descendant, prefix: Path): Point {
  if (isTextNode(node)) {
    return { offset: node.text.length, path: prefix };
  }
  if (node.children.length === 0) {
    return { offset: 0, path: [...prefix, 0] };
  }
  const lastIdx = node.children.length - 1;
  return findLastTextEnd(node.children[lastIdx], [...prefix, lastIdx]);
}

/** Parses pasted HTML (Word/Docs fragments, tables, lists, and marks) via the shared core HTML parser. */
function parseRichHtmlToBlocks(html: string): ElementNode[] {
  const wordMatch = WORD_FRAGMENT_RE.exec(html);
  const cleanedHtml = wordMatch ? wordMatch[1] : html;
  const compiled = compileHtmlToNodes(cleanedHtml);
  if (compiled.length === 0) return [];
  return compiled.map((n) =>
    isElementNode(n) ? n : { children: [n], type: 'paragraph' }
  );
}

export interface RichHtmlPasteResult {
  readonly applied: boolean;
  readonly cancelled: boolean;
  readonly vetoed: boolean;
}

/**
 * Applies rich HTML paste into `editor` at the captured paste-time selection,
 * aborting safely if the view is destroyed, readOnly, or session/epoch/doc changed.
 */
export function applyRichHtmlPasteInPlace(params: {
  readonly boundDocVersion: number;
  readonly boundEpoch: number;
  readonly boundSelection: TextSelection | null;
  readonly boundSession: object;
  readonly deleteRange: (
    tx: Transaction,
    sel: TextSelection,
    root?: string
  ) => Point;
  readonly editor: Editor;
  readonly fallbackPoint: Point;
  readonly html: string;
  readonly isCancelled: () => boolean;
  readonly root?: string;
}): RichHtmlPasteResult {
  const {
    boundDocVersion,
    boundEpoch,
    boundSelection,
    boundSession,
    deleteRange,
    editor,
    fallbackPoint,
    html,
    isCancelled,
    root,
  } = params;
  if (isCancelled()) {
    return { applied: false, cancelled: true, vetoed: false };
  }
  const curSession = editor.getSession();
  if (
    curSession !== boundSession ||
    curSession.epoch !== boundEpoch ||
    editor.read.docVersion() !== boundDocVersion
  ) {
    return { applied: false, cancelled: true, vetoed: false };
  }

  const blocks = parseRichHtmlToBlocks(html);
  if (blocks.length === 0) {
    return { applied: false, cancelled: false, vetoed: false };
  }

  let attempted = false;
  const committed = editor.tx(
    (tx) => {
      attempted = true;
      const textSel =
        boundSelection && boundSelection.root === root ? boundSelection : null;
      const isExpanded =
        textSel !== null &&
        (textSel.anchor.offset !== textSel.focus.offset ||
          !pathEquals(textSel.anchor.path, textSel.focus.path));
      const pt = isExpanded
        ? deleteRange(tx, textSel, root)
        : (textSel?.anchor ?? fallbackPoint);

      if (blocks.length === 1 && blocks[0].type === 'paragraph') {
        const inlineNodes = blocks[0].children;
        const parentPath = pt.path.slice(0, -1);
        const leafIdx = pt.path.at(-1) ?? 0;
        const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
        if (
          inlineNodes.length === 1 &&
          isTextNode(inlineNodes[0]) &&
          leaf &&
          isTextNode(leaf) &&
          isPlainSameMarks(leaf, inlineNodes[0])
        ) {
          tx.insertText(pt.path, pt.offset, inlineNodes[0].text, root);
          const nextPt: Point = {
            offset: pt.offset + inlineNodes[0].text.length,
            path: pt.path,
          };
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
          return;
        }
        let insertIdx = leafIdx;
        if (leaf && isTextNode(leaf)) {
          if (leaf.text.length === 0) {
            tx.removeNodes(parentPath, leafIdx, 1, root);
            insertIdx = leafIdx;
          } else if (pt.offset === 0) {
            insertIdx = leafIdx;
          } else if (pt.offset >= leaf.text.length) {
            insertIdx = leafIdx + 1;
          } else {
            tx.splitLeaf(pt.path, pt.offset, root);
            insertIdx = leafIdx + 1;
          }
        }
        tx.insertNodes(parentPath, insertIdx, inlineNodes, root);
        const lastInsertedIdx = insertIdx + inlineNodes.length - 1;
        const lastInserted = inlineNodes.at(-1);
        if (!lastInserted) return;
        const endPt = findLastTextEnd(lastInserted, [
          ...parentPath,
          lastInsertedIdx,
        ]);
        tx.setSelection({
          anchor: endPt,
          focus: endPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
        return;
      }

      // Resolve enclosing block path (stepping out of inline elements like `link` cleanly)
      let blockPath = pt.path.slice(0, -1);
      const parentNode = getNodeAtDoc(tx.getValue(), blockPath, root);
      const isInsideInline =
        parentNode &&
        isElementNode(parentNode) &&
        (editor.kit.schema.isInline(parentNode.type) ||
          parentNode.type === 'link' ||
          parentNode.type === 'a');

      if (isInsideInline && blockPath.length >= 2) {
        const splitChildIdx = (blockPath.at(-1) ?? 0) + 1;
        blockPath = blockPath.slice(0, -1);
        const containerPath = blockPath.slice(0, -1);
        const blockIdx = blockPath.at(-1) ?? 0;
        tx.splitNode(blockPath, splitChildIdx, undefined, root);
        tx.insertNodes(containerPath, blockIdx + 1, blocks, root);
        const lastBlock = blocks.at(-1);
        if (!lastBlock) return;
        const endPt = findLastTextEnd(lastBlock, [
          ...containerPath,
          blockIdx + blocks.length,
        ]);
        tx.setSelection({
          anchor: endPt,
          focus: endPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
        return;
      }

      const containerPath = blockPath.slice(0, -1);
      const blockIdx = blockPath.at(-1) ?? 0;
      const curBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
      const isEmptyBlock =
        curBlock &&
        isElementNode(curBlock) &&
        curBlock.children.length === 1 &&
        isTextNode(curBlock.children[0]) &&
        curBlock.children[0].text.length === 0;
      if (isEmptyBlock) {
        tx.removeNodes(containerPath, blockIdx, 1, root);
        tx.insertNodes(containerPath, blockIdx, blocks, root);
        const lastBlock = blocks.at(-1);
        if (!lastBlock) return;
        const endPt = findLastTextEnd(lastBlock, [
          ...containerPath,
          blockIdx + blocks.length - 1,
        ]);
        tx.setSelection({
          anchor: endPt,
          focus: endPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
        return;
      }

      tx.splitNode(pt.path, pt.offset, undefined, root);
      tx.insertNodes(containerPath, blockIdx + 1, blocks, root);
      const lastBlock = blocks.at(-1);
      if (!lastBlock) return;
      const endPt = findLastTextEnd(lastBlock, [
        ...containerPath,
        blockIdx + blocks.length,
      ]);
      tx.setSelection({
        anchor: endPt,
        focus: endPt,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      });
    },
    { merge: false, origin: 'dom:paste-html' }
  );
  return {
    applied: committed !== null,
    cancelled: false,
    vetoed: attempted && committed === null,
  };
}

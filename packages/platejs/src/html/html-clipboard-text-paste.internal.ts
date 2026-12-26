import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  marksGet,
  nodesInsert,
  nodesSplit,
  type Point,
  textInsertAt,
  type TextSelection,
} from '../core';
import {
  isCollapsedSelection,
  isInlineTypeName,
  nextSiblingPath,
} from '../dom/input-helpers';
import type { InputClipboardContext } from '../dom/input/clipboard-types';

export function commitPlainTextClipboardPaste(
  ctx: InputClipboardContext,
  rawText: string,
  overrideSel?: TextSelection | null,
  overridePt?: Point | null,
  skipInputRules = false
): void {
  const {
    ORIGIN_PASTE,
    deleteSelectionInTx,
    editor,
    getActiveSelection,
    getActiveTextPoint,
    isSchemaInline,
    root,
    runTx,
  } = ctx;
  const normalized = rawText.replace(/\r\n?/g, '\n');
  if (!normalized) return;
  const activeSel =
    overrideSel !== undefined ? overrideSel : getActiveSelection();
  const isRange = activeSel !== null && !isCollapsedSelection(activeSel);
  const basePt =
    overrideSel !== undefined
      ? (overrideSel?.anchor ?? overridePt ?? getActiveTextPoint())
      : getActiveTextPoint();
  if (!isRange && !basePt) return;
  const lines = normalized.split('\n');
  const targetPt = isRange ? activeSel.anchor : (basePt as Point);
  const targetBlock = ctx.readNode(ctx.resolveBlockPathForPoint(targetPt));
  if (
    lines.length > 1 &&
    targetBlock &&
    isElementNode(targetBlock) &&
    ctx.isTableCellNode(targetBlock) &&
    ctx.isTextOnlyCellNode(targetBlock)
  ) {
    return;
  }
  const storedMarks = marksGet(editor);
  if (lines.length > 1) {
    runTx(
      (tx) => {
        let curPt = isRange
          ? deleteSelectionInTx(tx, activeSel, 'replace')
          : (basePt as Point);
        for (let i = 0; i < lines.length; i += 1) {
          if (i > 0) {
            const parentPath = curPt.path.slice(0, -1);
            const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
            const splitInline =
              parentNode &&
              isElementNode(parentNode) &&
              isInlineTypeName(parentNode.type, isSchemaInline) &&
              parentPath.length >= 2;
            const blockPath = splitInline
              ? parentPath.slice(0, -1)
              : parentPath;
            nodesSplit(
              tx,
              splitInline
                ? {
                    at: blockPath,
                    position: (parentPath.at(-1) ?? 0) + 1,
                    root,
                  }
                : { at: curPt.path, position: curPt.offset, root }
            );
            const nextBlockPath = nextSiblingPath(blockPath);
            const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
            if (
              nextBlock &&
              isElementNode(nextBlock) &&
              !nextBlock.children.length
            ) {
              nodesInsert(tx, [{ text: '' }], {
                at: [...nextBlockPath, 0],
                root,
              });
            }
            curPt = { offset: 0, path: [...nextBlockPath, 0] };
          }
          const line = lines[i];
          if (line) {
            if (storedMarks !== null) {
              curPt = ctx.insertTextWithStoredMarks(
                tx,
                curPt,
                line,
                storedMarks
              );
            } else {
              textInsertAt(tx, curPt, line, root);
              curPt = {
                offset: curPt.offset + line.length,
                path: curPt.path,
              };
            }
          }
        }
        ctx.commitCollapsedSelection(tx, curPt);
        if (storedMarks !== null) {
          const finalLeaf = getNodeAtDoc(tx.getValue(), curPt.path, root);
          if (!finalLeaf || !isTextNode(finalLeaf) || !finalLeaf.text) {
            tx.setStoredMarks(storedMarks);
          }
        }
      },
      ORIGIN_PASTE,
      false
    );
    return;
  }
  if (!skipInputRules && ctx.runInputRules(targetPt, 'paste', normalized)) {
    ctx.maybeScrollForSoftKeyboard();
    return;
  }
  if (storedMarks !== null) {
    runTx(
      (tx) => {
        ctx.insertTextWithStoredMarks(
          tx,
          isRange
            ? deleteSelectionInTx(tx, activeSel, 'replace')
            : (basePt as Point),
          normalized,
          storedMarks
        );
      },
      ORIGIN_PASTE,
      false
    );
  } else {
    ctx.commitInsertText(normalized, ORIGIN_PASTE, false, activeSel, basePt);
  }
}

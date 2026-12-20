import {
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Transaction,
} from '../../core';
import {
  nextSiblingPath,
  isCollapsedSelection,
  codePointStep,
  isInlineTypeName,
  isInsideNestedEditorRoot,
} from '../input-helpers';
import { clearDOMSelection } from '../selection-writes';
import { handleRichAndroidKeyUp } from './android';
import { isCrossCellSelection } from './delete';
import type { InputHandlers } from './handler-types';
import type { InputKeydownAdvancedContext } from './keyboard-types';
import { isNonInclusiveMarkRich } from './marks';

export function handleBeforeInputTranspose(
  ctx: InputKeydownAdvancedContext,
  event: InputEvent,
  isRange: boolean
): void {
  // native-override: transpose adjacent characters through model transaction so marks and selection stay canonical
  event.preventDefault();
  ctx.markBeforeInputHandled();
  if (isRange) return;
  const pt = ctx.getActiveTextPoint();
  if (!pt) return;
  const leaf = ctx.readNode(pt.path);
  if (!leaf || !isTextNode(leaf) || leaf.text.length < 2 || pt.offset <= 0) {
    return;
  }
  let firstStart: number;
  let splitOff: number;
  let secondEnd: number;
  if (pt.offset < leaf.text.length) {
    const backStep = codePointStep(leaf.text, pt.offset, false);
    const fwdStep = codePointStep(leaf.text, pt.offset, true);
    if (backStep <= 0 || fwdStep <= 0) return;
    firstStart = pt.offset - backStep;
    splitOff = pt.offset;
    secondEnd = pt.offset + fwdStep;
  } else {
    const secondStep = codePointStep(leaf.text, pt.offset, false);
    const firstStep = codePointStep(leaf.text, pt.offset - secondStep, false);
    if (secondStep <= 0 || firstStep <= 0) return;
    secondEnd = pt.offset;
    splitOff = pt.offset - secondStep;
    firstStart = splitOff - firstStep;
  }
  const swapped =
    leaf.text.slice(splitOff, secondEnd) +
    leaf.text.slice(firstStart, splitOff);
  const nextCaret: Point = { offset: secondEnd, path: pt.path };
  ctx.runTx(
    (tx) => {
      tx.deleteText(pt.path, firstStart, secondEnd - firstStart, ctx.root);
      tx.insertText(pt.path, firstStart, swapped, ctx.root);
      ctx.commitCollapsedSelection(tx, nextCaret);
    },
    'input:insertTranspose',
    false
  );
}

export function handleMacOpenLine(
  ctx: InputKeydownAdvancedContext,
  event: KeyboardEvent
): boolean {
  const sel = ctx.getActiveSelection();
  if (!sel || ctx.isPointOrSelectionReadOnly(sel)) return false;
  // native-override: macOS Ctrl+O open-line inserts newline after caret while keeping selection on original line
  event.preventDefault();
  const isCollapsed =
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset;
  if (isCollapsed) {
    const voidBlockPath = ctx.findEnclosingVoidPath(sel.anchor.path);
    if (
      voidBlockPath &&
      voidBlockPath.length === 1 &&
      !isInlineTypeName(
        (ctx.readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
        ctx.isSchemaInline
      )
    ) {
      ctx.insertParagraphAfterVoid(voidBlockPath, 'input:openLine');
      ctx.scheduleCaretReveal();
      ctx.syncSelectionToDOM();
      return true;
    }
    const blockPath = ctx.resolveBlockPathForPoint(sel.anchor);
    const blockNode = ctx.readNode(blockPath);
    if (
      blockNode &&
      isElementNode(blockNode) &&
      ctx.isTableCellNode(blockNode) &&
      ctx.isTextOnlyCellNode(blockNode)
    ) {
      return true;
    }
    const parentPath = blockPath.slice(0, -1);
    const insertIdx = blockPath.at(-1) ?? 0;
    const defaultType = ctx.getDefaultParagraphType();
    ctx.runTx((tx) => {
      tx.insertNodes(
        parentPath,
        insertIdx,
        [{ children: [{ text: '' }], type: defaultType }],
        ctx.root
      );
      ctx.commitCollapsedSelection(tx, { offset: 0, path: [...blockPath, 0] });
    }, 'input:openLine');
  } else {
    ctx.runTx((tx) => {
      const pt = ctx.deleteSelectionInTx(tx, sel, 'replace');
      tx.splitNode(pt.path, pt.offset, undefined, ctx.root);
      const nextBlockPath = nextSiblingPath(ctx.resolveBlockPathForPoint(pt));
      const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, ctx.root);
      if (
        nextBlock &&
        isElementNode(nextBlock) &&
        nextBlock.children.length === 0
      ) {
        tx.insertNodes(nextBlockPath, 0, [{ text: '' }], ctx.root);
      }
      ctx.commitCollapsedSelection(tx, {
        offset: 0,
        path: [...nextBlockPath, 0],
      });
    }, 'input:openLine');
  }
  ctx.scheduleCaretReveal();
  ctx.syncSelectionToDOM();
  return true;
}

const splitObjectBlockOnEnter: InputHandlers['splitObjectBlockOnEnter'] = (
  tx,
  params
) => {
  const {
    blockPath,
    commitCollapsedSelection,
    curBlockForEnter,
    getDefaultParagraphType,
    pt,
    root,
    splitInline,
  } = params;
  const trailingLeaves: Descendant[] = [];
  const leafIdx = pt.path.at(-1) ?? 0;
  const splitLeaf = getNodeAtDoc(tx.getValue(), pt.path, root);
  if (splitLeaf && isTextNode(splitLeaf) && pt.offset < splitLeaf.text.length) {
    const tailText = splitLeaf.text.slice(pt.offset);
    tx.deleteText(pt.path, pt.offset, tailText.length, root);
    trailingLeaves.push({ ...splitLeaf, text: tailText });
  }
  if (curBlockForEnter.children.length > leafIdx + 1 && !splitInline) {
    for (let ci = leafIdx + 1; ci < curBlockForEnter.children.length; ci += 1) {
      trailingLeaves.push(curBlockForEnter.children[ci]);
    }
    tx.removeNodes(
      blockPath,
      leafIdx + 1,
      curBlockForEnter.children.length - (leafIdx + 1),
      root
    );
  }
  const nextParentPath = blockPath.slice(0, -1);
  const nextInsertIdx = (blockPath.at(-1) ?? 0) + 1;
  const nextBlockPath: Path = [...nextParentPath, nextInsertIdx];
  tx.insertNodes(
    nextParentPath,
    nextInsertIdx,
    [
      {
        children: trailingLeaves.length > 0 ? trailingLeaves : [{ text: '' }],
        type: getDefaultParagraphType(),
      },
    ],
    root
  );
  commitCollapsedSelection(tx, { offset: 0, path: [...nextBlockPath, 0] });
};

export const executeInsertParagraphRich: InputHandlers['executeInsertParagraphRich'] =
  (ctx, activeSel, isRange) => {
    const {
      commitCollapsedSelection,
      deleteSelectionInTx,
      editor,
      findEnclosingVoidPath,
      getActiveSelection,
      getActiveTextPoint,
      getDefaultParagraphType,
      hasCmdMw,
      insertParagraphAfterVoid,
      isObjectBlock,
      isSchemaInline,
      isTableCellNode,
      isTextOnlyCellNode,
      maybeScrollForSoftKeyboard,
      readNode,
      resolveBlockPathForPoint,
      root,
      runCmdMwInTx,
      runInputRules,
      runTx,
      scheduleCaretReveal,
    } = ctx;
    let handledByRule = false;
    const runDefaultInsertParagraph = () => {
      if (isRange && activeSel && isCrossCellSelection(ctx, activeSel)) {
        return null;
      }
      const basePt = getActiveTextPoint();
      if (!isRange && !basePt) return null;
      const targetPt =
        isRange && activeSel ? activeSel.anchor : (basePt as Point);
      if (!isRange) {
        const voidBlockPath = findEnclosingVoidPath(targetPt.path);
        if (
          voidBlockPath &&
          voidBlockPath.length === 1 &&
          !isInlineTypeName(
            (readNode(voidBlockPath) as ElementNode | null)?.type ?? '',
            isSchemaInline
          )
        ) {
          return insertParagraphAfterVoid(
            voidBlockPath,
            'input:insertParagraph'
          );
        }
      }
      const targetBlock = readNode(resolveBlockPathForPoint(targetPt));
      if (
        targetBlock &&
        isElementNode(targetBlock) &&
        isTableCellNode(targetBlock) &&
        isTextOnlyCellNode(targetBlock)
      ) {
        return null;
      }
      if (!isRange && basePt && runInputRules(basePt, 'break')) {
        handledByRule = true;
        return null;
      }
      const curSel = getActiveSelection();
      const curIsRange = curSel !== null && !isCollapsedSelection(curSel);
      const curBasePt = getActiveTextPoint();
      if (!curIsRange && !curBasePt) return null;
      const storedMarksBeforeEnter = editor.read.marks();
      return runTx((tx: Transaction) => {
        const pt = curIsRange
          ? deleteSelectionInTx(tx, curSel, 'replace')
          : (curBasePt as Point);
        const parentPath = pt.path.slice(0, -1);
        const parentNode = getNodeAtDoc(tx.getValue(), parentPath, root);
        const splitInline =
          parentNode !== null &&
          isElementNode(parentNode) &&
          isInlineTypeName(parentNode.type, isSchemaInline) &&
          parentPath.length >= 2;
        const blockPath = splitInline ? parentPath.slice(0, -1) : parentPath;
        const curBlockForEnter = getNodeAtDoc(tx.getValue(), blockPath, root);
        if (
          curBlockForEnter &&
          isElementNode(curBlockForEnter) &&
          isObjectBlock(curBlockForEnter)
        ) {
          splitObjectBlockOnEnter(tx, {
            blockPath,
            commitCollapsedSelection,
            curBlockForEnter,
            getDefaultParagraphType,
            pt,
            root,
            splitInline,
          });
          return;
        }
        if (splitInline) {
          tx.splitNode(
            blockPath,
            (parentPath.at(-1) ?? 0) + 1,
            undefined,
            root
          );
        } else {
          const splitLeaf = getNodeAtDoc(tx.getValue(), pt.path, root);
          if (
            splitLeaf &&
            isTextNode(splitLeaf) &&
            splitLeaf.text[pt.offset] === '\n'
          ) {
            tx.deleteText(pt.path, pt.offset, 1, root);
          }
          tx.break.insert({ at: pt, root });
        }
        const nextBlockPath = nextSiblingPath(blockPath);
        const nextBlock = getNodeAtDoc(tx.getValue(), nextBlockPath, root);
        let carriedMarks: Record<string, unknown> | null =
          storedMarksBeforeEnter !== null
            ? { ...storedMarksBeforeEnter }
            : null;
        if (nextBlock && isElementNode(nextBlock)) {
          const isNextEmpty =
            nextBlock.children.length === 0 ||
            (nextBlock.children.length === 1 &&
              isTextNode(nextBlock.children[0]) &&
              nextBlock.children[0].text.length === 0);
          if (nextBlock.children.length === 0) {
            tx.insertNodes(nextBlockPath, 0, [{ text: '' }], root);
          } else if (isNextEmpty && isTextNode(nextBlock.children[0])) {
            const emptyLeaf = nextBlock.children[0];
            const leafMarks: Record<string, unknown> = {};
            const clearPatch: Record<string, unknown> = {};
            let hasLeafMarks = false;
            for (const [k, v] of Object.entries(emptyLeaf)) {
              if (k !== 'text' && v !== undefined && v !== false) {
                clearPatch[k] = undefined;
                if (!isNonInclusiveMarkRich(editor, k)) leafMarks[k] = v;
                hasLeafMarks = true;
              }
            }
            if (hasLeafMarks) {
              tx.setLeafMarks([...nextBlockPath, 0], clearPatch, root);
              if (carriedMarks === null && Object.keys(leafMarks).length > 0) {
                carriedMarks = leafMarks;
              }
            }
          }
          if (isNextEmpty && nextBlock.type === 'heading') {
            tx.setNodeProps(
              nextBlockPath,
              { level: undefined, type: 'paragraph' },
              root
            );
          }
        }
        commitCollapsedSelection(tx, {
          offset: 0,
          path: [...nextBlockPath, 0],
        });
        if (carriedMarks !== null) tx.setStoredMarks(carriedMarks);
      }, 'input:insertParagraph');
    };
    const committed = hasCmdMw('insertBreak')
      ? runCmdMwInTx('insertBreak', {}, runDefaultInsertParagraph, {
          origin: 'input:insertParagraph',
        }).committed
      : runDefaultInsertParagraph();
    if (committed || handledByRule) {
      scheduleCaretReveal();
      maybeScrollForSoftKeyboard();
    }
  };

const isKeyUpNavKeyRich = (k: string): boolean =>
  k === 'Home' || k === 'End' || k.startsWith('Arrow') || k.startsWith('Page');

export const handleKeyUpEditableRich: InputHandlers['handleKeyUpEditableRich'] =
  (ctx, rawEvent) => {
    const {
      editable,
      editor,
      getDomSel,
      hasActiveProjectedViewSelection,
      inEditable,
      isForeign,
      ps,
      root,
    } = ctx;
    ps.pendingKeyNavClamp = null;
    const { key } = rawEvent as KeyboardEvent;
    const curRawSel = editor.read.selection();
    const curRawSelKind = curRawSel?.kind;
    if (
      !ctx.compLease.active &&
      (curRawSelKind === 'grid' || curRawSelKind === 'node')
    ) {
      const rawSelRoot = (curRawSel as { readonly root?: string }).root;
      if ((rawSelRoot === 'main' ? undefined : rawSelRoot) === root) {
        const domSel = getDomSel();
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.isCollapsed &&
          domSel.anchorNode &&
          inEditable(domSel.anchorNode) &&
          !isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
          !isForeign(domSel.anchorNode)
        ) {
          ps.suppressSelectionSync = true;
          try {
            clearDOMSelection(domSel);
            ctx.setCachedDomSel(null, 0, null, 0);
          } finally {
            ps.suppressSelectionSync = false;
          }
        }
      }
    }
    if (
      isKeyUpNavKeyRich(key) &&
      !ctx.compLease.active &&
      curRawSelKind !== 'grid' &&
      curRawSelKind !== 'node' &&
      !hasActiveProjectedViewSelection() &&
      !ctx.hasExternalTextHeldSelection() &&
      !ctx.hasUnmountedVirtualizedSelection()
    ) {
      const domSel = getDomSel();
      const cached = ctx.getCachedDomSel();
      if (
        !ctx.shouldGuardProjectedSelection(domSel) &&
        domSel?.anchorNode &&
        domSel.focusNode &&
        inEditable(domSel.anchorNode) &&
        !isInsideNestedEditorRoot(editable, domSel.anchorNode) &&
        !isForeign(domSel.anchorNode) &&
        (domSel.anchorNode !== cached.aNode ||
          domSel.anchorOffset !== cached.aOff ||
          domSel.focusNode !== cached.fNode ||
          domSel.focusOffset !== cached.fOff)
      ) {
        ctx.onSelectionChange();
      }
    }
    if (ctx.isAndroid && ctx.getPendingAndroidCtrlDelete()) {
      handleRichAndroidKeyUp(ctx, rawEvent);
    }
  };

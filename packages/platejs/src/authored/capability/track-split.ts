import {
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  getMarkAuthor,
  isEmptyTextBlock,
  isFormatMark,
  isSingleTextElement,
  isStruckBlockWithoutJoin,
} from '../node-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import {
  appendAuthoredMark,
  type AuthoredTxContext,
  getTxSharedChangeId,
  makeInlineMark,
  mintBoundaryKey,
  setRedirectedCaret,
} from './tx-context';
import {
  findFirstTextPoint,
  findNearestLiveBlockBefore,
  isCollapsedTextSel,
  isInlineElementNode,
  isPathPrefix,
  refuseSingleTextEdit,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

const tagInlineSplitHalves = (
  ctx: AuthoredTxContext,
  leftPath: Path,
  rightPath: Path,
  splitId: string,
  cutKey: string,
  docRoot: string | undefined
): void => {
  for (const [sidePath, side] of [
    [leftPath, 'end'],
    [rightPath, 'start'],
  ] as const) {
    const node = getNodeAtDoc(ctx.tx.getValue(), sidePath, docRoot);
    if (isElementNode(node)) {
      appendAuthoredMark(
        ctx,
        sidePath,
        node,
        makeInlineMark(ctx, 'split', undefined, splitId, { cut: cutKey, side }),
        docRoot
      );
    }
  }
};

const transferEndMarksOnSplit = (
  ctx: AuthoredTxContext,
  leftPath: Path,
  splitId: string,
  splitKey: string,
  docRoot: string | undefined
): Array<Record<string, unknown>> => {
  const leftNode = getNodeAtDoc(ctx.tx.getValue(), leftPath, docRoot);
  if (!isElementNode(leftNode)) return [];
  const marks = getAuthoredEntries(leftNode);
  const priorEnds = marks.filter((m) => m.kind === 'end');
  ctx.origSetNodeProps(
    leftPath,
    {
      authored: [
        ...marks.filter((m) => m.kind !== 'end'),
        makeInlineMark(ctx, 'end', undefined, splitId, { key: splitKey }),
      ],
    },
    docRoot
  );
  return priorEnds;
};

const clearInheritedEmptyLeafAuthored = (
  ctx: AuthoredTxContext,
  block: ElementNode,
  blockPath: Path,
  docRoot: string | undefined,
  keepOwnInsert: boolean
): void => {
  if (!isEmptyTextBlock(block)) return;
  const entries = getAuthoredEntries(block.children[0]);
  if (entries.length === 0) return;
  if (
    keepOwnInsert &&
    entries.some(
      (m) =>
        m.kind === 'insert' && getMarkAuthor(m) === currentAuthorId(ctx.session)
    )
  ) {
    return;
  }
  ctx.origSetNodeProps([...blockPath, 0], { authored: undefined }, docRoot);
};

export const applyStruckBlockEnter = (
  ctx: AuthoredTxContext,
  blockPath: Path,
  docRoot: string | undefined,
  proposing: boolean
): void => {
  const curDoc = ctx.tx.getValue();
  const blockParentPath = blockPath.slice(0, -1);
  const blockIdx = blockPath.at(-1) ?? 0;
  const prevLivePath = findNearestLiveBlockBefore(
    ctx,
    curDoc,
    blockPath,
    docRoot
  );
  const insertIdx = prevLivePath ? (prevLivePath.at(-1) ?? 0) + 1 : blockIdx;
  let newPara: ElementNode = { children: [{ text: '' }], type: 'paragraph' };
  if (proposing) {
    ctx.session.allowInternalInlineAuthored = true;
    const splitId = getTxSharedChangeId(ctx);
    const splitKey = mintBoundaryKey(ctx);
    const priorEnds = prevLivePath
      ? transferEndMarksOnSplit(ctx, prevLivePath, splitId, splitKey, docRoot)
      : [];
    newPara = {
      authored: [
        ...priorEnds,
        makeInlineMark(ctx, 'split', undefined, splitId, { key: splitKey }),
      ],
      children: [{ text: '' }],
      type: 'paragraph',
    };
  }
  ctx.origInsertNodes(blockParentPath, insertIdx, [newPara], docRoot);
  setRedirectedCaret(
    ctx,
    { offset: 0, path: [...blockParentPath, insertIdx, 0] },
    docRoot
  );
};

export const applyInlineSplit = (
  ctx: AuthoredTxContext,
  path: Path,
  position: number,
  props: Readonly<Record<string, unknown>> | undefined,
  root?: string
): void => {
  if (ctx.txRefused) return;
  const docRoot = normalizeRoot(root);
  if (isTargetLocked(ctx.session, path, docRoot)) return;
  const curDoc = ctx.tx.getValue();
  if (checkInsideStruckTable(ctx, curDoc, path, docRoot)) return;
  const target = getNodeAtDoc(curDoc, path, docRoot);
  if (!target) return;

  if (isElementNode(target) && isInlineElementNode(ctx, target)) {
    ctx.session.allowInternalInlineAuthored = true;
    const splitId = getTxSharedChangeId(ctx);
    const cutKey = mintBoundaryKey(ctx);
    ctx.origSplitNode(path, position, props, docRoot);
    tagInlineSplitHalves(
      ctx,
      path,
      [...path.slice(0, -1), (path.at(-1) ?? 0) + 1],
      splitId,
      cutKey,
      docRoot
    );
    return;
  }

  const blockPath = isTextNode(target) ? path.slice(0, -1) : path;
  const blockNode = getNodeAtDoc(curDoc, blockPath, docRoot);
  if (
    isElementNode(blockNode) &&
    isSingleTextElement(getHostEditor(ctx.session), blockNode.type)
  ) {
    refuseSingleTextEdit(ctx);
    return;
  }
  if (isStruckBlockWithoutJoin(blockNode)) {
    applyStruckBlockEnter(ctx, blockPath, docRoot, true);
    return;
  }
  ctx.session.allowInternalInlineAuthored = true;
  const splitId = getTxSharedChangeId(ctx);
  const splitKey = mintBoundaryKey(ctx);

  let splitPath = path;
  let splitPos = position;
  let splitInsideInline = false;
  const curSel = ctx.redirectedSelection ?? ctx.tx.selection();
  if (
    isElementNode(target) &&
    isCollapsedTextSel(curSel) &&
    curSel.anchor.path.length >= path.length + 2 &&
    isPathPrefix(path, curSel.anchor.path)
  ) {
    const childIdx = curSel.anchor.path[path.length];
    const inlineChild =
      childIdx !== undefined ? target.children[childIdx] : undefined;
    if (isElementNode(inlineChild) && isInlineElementNode(ctx, inlineChild)) {
      const inlinePath = [...path, childIdx];
      const leafIdxInInline = curSel.anchor.path[path.length + 1] ?? 0;
      const inlineLeaf = inlineChild.children[leafIdxInInline];
      if (
        isTextNode(inlineLeaf) &&
        curSel.anchor.offset > 0 &&
        curSel.anchor.offset < inlineLeaf.text.length
      ) {
        const cutKey = mintBoundaryKey(ctx);
        ctx.origSplitNode(
          [...inlinePath, leafIdxInInline],
          curSel.anchor.offset,
          undefined,
          docRoot
        );
        tagInlineSplitHalves(
          ctx,
          inlinePath,
          [...path, childIdx + 1],
          splitId,
          cutKey,
          docRoot
        );
        splitPath = path;
        splitPos = childIdx + 1;
        splitInsideInline = true;
      }
    }
  } else if (
    isTextNode(target) &&
    isElementNode(blockNode) &&
    blockPath.length > 0
  ) {
    const leafIdx = path.at(-1) ?? 0;
    if (
      position === target.text.length &&
      leafIdx + 1 < blockNode.children.length
    ) {
      splitPath = blockPath;
      splitPos = leafIdx + 1;
    } else if (position === 0 && leafIdx > 0) {
      splitPath = blockPath;
      splitPos = leafIdx;
    }
  }

  ctx.origSplitNode(splitPath, splitPos, props, docRoot);
  if (blockPath.length === 0) return;

  const leftBlock = getNodeAtDoc(ctx.tx.getValue(), blockPath, docRoot);
  const newBlockPath = [...blockPath.slice(0, -1), (blockPath.at(-1) ?? 0) + 1];
  const newBlock = getNodeAtDoc(ctx.tx.getValue(), newBlockPath, docRoot);
  const hasNewBlock = isElementNode(newBlock);
  let priorEnds: Array<Record<string, unknown>> = [];
  if (isElementNode(leftBlock)) {
    clearInheritedEmptyLeafAuthored(ctx, leftBlock, blockPath, docRoot, false);
    if (hasNewBlock) {
      priorEnds = transferEndMarksOnSplit(
        ctx,
        blockPath,
        splitId,
        splitKey,
        docRoot
      );
    }
  }

  if (hasNewBlock) {
    clearInheritedEmptyLeafAuthored(ctx, newBlock, newBlockPath, docRoot, true);
    const keptMarks = getAuthoredEntries(newBlock).filter(
      (m) =>
        m.kind !== 'split' &&
        m.kind !== 'join' &&
        m.kind !== 'end' &&
        !(
          isFormatMark(m) &&
          typeof m.key === 'string' &&
          blockNode &&
          Object.hasOwn(blockNode, m.key) &&
          !Object.hasOwn(newBlock, m.key)
        )
    );
    ctx.origSetNodeProps(
      newBlockPath,
      {
        authored: [
          ...keptMarks,
          ...priorEnds,
          makeInlineMark(ctx, 'split', undefined, splitId, { key: splitKey }),
        ],
      },
      docRoot
    );
    if (splitInsideInline) {
      const firstPt = findFirstTextPoint(
        ctx,
        ctx.tx.getValue(),
        newBlockPath,
        docRoot
      );
      if (firstPt) setRedirectedCaret(ctx, firstPt, docRoot);
    }
  }
};

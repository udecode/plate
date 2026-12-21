import {
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type ElementNode,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  getMarkAuthor,
  isStruckNode,
  makeCollapsedTextSel,
  isSingleTextElement,
  hasAuthoredKind,
} from '../node-helpers';
import { currentAuthorId, getHostEditor, isTargetLocked } from './session';
import {
  type AuthoredTxContext,
  getTxSharedSplitId,
  makeInlineMark,
  mintBoundaryKey,
} from './tx-context';
import {
  findFirstTextPoint,
  isInlineElementNode,
  findNearestLiveBlockBefore,
  refuseSingleTextEdit,
  isPathPrefix,
} from './tx-nav';
import { checkInsideStruckTable } from './tx-table';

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
  let newPara: ElementNode;
  if (proposing) {
    ctx.session.allowInternalInlineAuthored = true;
    const splitId = getTxSharedSplitId(ctx);
    const splitKey = mintBoundaryKey(ctx);
    let priorEnds: Array<Record<string, unknown>> = [];
    if (prevLivePath) {
      const prevNode = getNodeAtDoc(ctx.tx.getValue(), prevLivePath, docRoot);
      if (prevNode && isElementNode(prevNode)) {
        const prevMarks = getAuthoredEntries(prevNode);
        priorEnds = prevMarks.filter((m) => m.kind === 'end');
        const prevNonEnds = prevMarks.filter((m) => m.kind !== 'end');
        ctx.origSetNodeProps(
          prevLivePath,
          {
            authored: [
              ...prevNonEnds,
              makeInlineMark(ctx, 'end', undefined, splitId, {
                key: splitKey,
              }),
            ],
          },
          docRoot
        );
      }
    }
    newPara = {
      authored: [
        ...priorEnds,
        makeInlineMark(ctx, 'split', undefined, splitId, {
          key: splitKey,
        }),
      ],
      children: [{ text: '' }],
      type: 'paragraph',
    };
  } else {
    newPara = {
      children: [{ text: '' }],
      type: 'paragraph',
    };
  }
  ctx.origInsertNodes(blockParentPath, insertIdx, [newPara], docRoot);
  const pt: Point = {
    offset: 0,
    path: [...blockParentPath, insertIdx, 0],
  };
  ctx.redirectedSelection = makeCollapsedTextSel(pt, docRoot);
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

  // Splitting an inline element (e.g. link during Enter inside a link):
  // tag left/right halves with paired cut marks under the ctx.tx's shared split id.
  if (isElementNode(target) && isInlineElementNode(ctx, target)) {
    ctx.session.allowInternalInlineAuthored = true;
    const splitId = getTxSharedSplitId(ctx);
    const cutKey = mintBoundaryKey(ctx);
    ctx.origSplitNode(path, position, props, docRoot);
    const rightPath = [...path.slice(0, -1), (path.at(-1) ?? 0) + 1];
    const leftAfter = getNodeAtDoc(ctx.tx.getValue(), path, docRoot);
    const rightAfter = getNodeAtDoc(ctx.tx.getValue(), rightPath, docRoot);
    if (leftAfter && isElementNode(leftAfter)) {
      ctx.origSetNodeProps(
        path,
        {
          authored: [
            ...getAuthoredEntries(leftAfter),
            makeInlineMark(ctx, 'split', undefined, splitId, {
              cut: cutKey,
              side: 'end',
            }),
          ],
        },
        docRoot
      );
    }
    if (rightAfter && isElementNode(rightAfter)) {
      ctx.origSetNodeProps(
        rightPath,
        {
          authored: [
            ...getAuthoredEntries(rightAfter),
            makeInlineMark(ctx, 'split', undefined, splitId, {
              cut: cutKey,
              side: 'start',
            }),
          ],
        },
        docRoot
      );
    }
    return;
  }

  const blockPath = isTextNode(target) ? path.slice(0, -1) : path;
  const blockNode = getNodeAtDoc(curDoc, blockPath, docRoot);
  if (
    blockNode &&
    isElementNode(blockNode) &&
    isSingleTextElement(getHostEditor(ctx.session), blockNode.type)
  ) {
    refuseSingleTextEdit(ctx);
    return;
  }
  if (
    blockNode &&
    isElementNode(blockNode) &&
    isStruckNode(blockNode) &&
    !hasAuthoredKind(blockNode, 'join')
  ) {
    applyStruckBlockEnter(ctx, blockPath, docRoot, true);
    return;
  }
  ctx.session.allowInternalInlineAuthored = true;
  const splitId = getTxSharedSplitId(ctx);
  const splitKey = mintBoundaryKey(ctx);

  // Enter inside an inline element (e.g. link) when caller passes blockPath and position = inlineIdx + 1:
  // split the inline element at the caret first so both halves carry paired `cut` marks and reject merges cleanly.
  let splitPath = path;
  let splitPos = position;
  let splitInsideInline = false;
  const curSel = ctx.redirectedSelection ?? ctx.tx.selection();
  if (
    isElementNode(target) &&
    curSel?.kind === 'text' &&
    pathEquals(curSel.anchor.path, curSel.focus.path) &&
    curSel.anchor.offset === curSel.focus.offset &&
    curSel.anchor.path.length >= path.length + 2 &&
    isPathPrefix(path, curSel.anchor.path)
  ) {
    const childIdx = curSel.anchor.path[path.length];
    const inlineChild =
      childIdx !== undefined ? target.children[childIdx] : undefined;
    if (
      inlineChild &&
      isElementNode(inlineChild) &&
      isInlineElementNode(ctx, inlineChild)
    ) {
      const inlinePath = [...path, childIdx];
      const leafIdxInInline = curSel.anchor.path[path.length + 1] ?? 0;
      const inlineLeaf = inlineChild.children[leafIdxInInline];
      if (
        inlineLeaf &&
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
        const rightInlinePath = [...path, childIdx + 1];
        const leftInline = getNodeAtDoc(ctx.tx.getValue(), inlinePath, docRoot);
        const rightInline = getNodeAtDoc(
          ctx.tx.getValue(),
          rightInlinePath,
          docRoot
        );
        if (leftInline && isElementNode(leftInline)) {
          ctx.origSetNodeProps(
            inlinePath,
            {
              authored: [
                ...getAuthoredEntries(leftInline),
                makeInlineMark(ctx, 'split', undefined, splitId, {
                  cut: cutKey,
                  side: 'end',
                }),
              ],
            },
            docRoot
          );
        }
        if (rightInline && isElementNode(rightInline)) {
          ctx.origSetNodeProps(
            rightInlinePath,
            {
              authored: [
                ...getAuthoredEntries(rightInline),
                makeInlineMark(ctx, 'split', undefined, splitId, {
                  cut: cutKey,
                  side: 'start',
                }),
              ],
            },
            docRoot
          );
        }
        splitPath = path;
        splitPos = childIdx + 1;
        splitInsideInline = true;
      }
    }
  } else if (
    isTextNode(target) &&
    blockNode &&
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
  const hasNewBlock = Boolean(newBlock && isElementNode(newBlock));
  let priorEnds: Array<Record<string, unknown>> = [];
  if (leftBlock && isElementNode(leftBlock)) {
    // If splitting at the start of a struck/inserted leaf created an empty leading leaf carrying inherited review marks, strip those review marks.
    if (
      leftBlock.children.length === 1 &&
      isTextNode(leftBlock.children[0]) &&
      leftBlock.children[0].text.length === 0 &&
      getAuthoredEntries(leftBlock.children[0]).length > 0
    ) {
      ctx.origSetNodeProps([...blockPath, 0], { authored: undefined }, docRoot);
    }
    if (hasNewBlock) {
      const leftMarks = getAuthoredEntries(leftBlock);
      priorEnds = leftMarks.filter((m) => m.kind === 'end');
      const leftNonEnds = leftMarks.filter((m) => m.kind !== 'end');
      ctx.origSetNodeProps(
        blockPath,
        {
          authored: [
            ...leftNonEnds,
            makeInlineMark(ctx, 'end', undefined, splitId, {
              key: splitKey,
            }),
          ],
        },
        docRoot
      );
    }
  }

  if (newBlock && isElementNode(newBlock)) {
    // Keep the author's insertion mark on an empty continuation of their own suggestion.
    if (
      newBlock.children.length === 1 &&
      isTextNode(newBlock.children[0]) &&
      newBlock.children[0].text.length === 0 &&
      getAuthoredEntries(newBlock.children[0]).length > 0 &&
      !getAuthoredEntries(newBlock.children[0]).some(
        (m) =>
          m.kind === 'insert' &&
          getMarkAuthor(m) === currentAuthorId(ctx.session)
      )
    ) {
      ctx.origSetNodeProps(
        [...newBlockPath, 0],
        { authored: undefined },
        docRoot
      );
    }
    const keptMarks = getAuthoredEntries(newBlock).filter(
      (m) =>
        m.kind !== 'split' &&
        m.kind !== 'join' &&
        m.kind !== 'end' &&
        !(
          (m.kind === 'format' || m.kind === 'update') &&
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
          makeInlineMark(ctx, 'split', undefined, splitId, {
            key: splitKey,
          }),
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
      if (firstPt) {
        ctx.redirectedSelection = makeCollapsedTextSel(firstPt, docRoot);
      }
    }
  }
};

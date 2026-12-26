import type { DocxListItem } from '../../internal/readDocxNumbering';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  handleBookmarkElement,
  readRevisionWrapperKind,
  recordConsumedElement,
  registerRevisionWrapper,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import { readSingleParagraph } from './readWordParagraph.internal';
import type { BlockContainerReader } from './readWordTable.internal';
import {
  isCleanPlateTocContent,
  parsePlateTocSdtTag,
  parseRepresentableTocInstruction,
} from './readWordTocHelpers.internal';
import {
  collectVerifiedSimpleTocStarts,
  isNonEmptyBlock,
  scanParagraphComplexToc,
  sliceParagraphElement,
} from './readWordTocScanner.internal';
import type { ActiveWordRevision, WordBlockNode } from './readWordTypes';

const pushNonEmpty = (
  target: WordBlockNode[],
  blocks: readonly WordBlockNode[]
) => {
  for (const b of blocks) {
    if (isNonEmptyBlock(b)) target.push(b);
  }
};

const emitTocBlock = (
  ctx: ReadWordStoryContext,
  options: Readonly<{
    captionCategory?: string;
    collectFallback: () => WordBlockNode[];
    consumedElement?: XmlElement;
    consumedStarts?: readonly number[];
    revisions?: () => readonly ActiveWordRevision[];
    skippedBookmarks?: readonly XmlElement[];
  }>
): WordBlockNode => {
  const tocBindings = new Set<string>(ctx.activeBookmarks.values());

  ctx.blockBindingsStack.push(tocBindings);
  if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops += 1;
  let fallbackBlocks: WordBlockNode[] = [];

  try {
    fallbackBlocks = options.collectFallback();
  } finally {
    if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops -= 1;
    ctx.blockBindingsStack.pop();
  }
  for (const bm of options.skippedBookmarks ?? []) {
    handleBookmarkElement(ctx, bm);
  }
  for (const start of options.consumedStarts ?? []) {
    ctx.consumedInventoryStarts.add(start);
  }
  if (options.consumedElement) {
    recordConsumedElement(ctx, options.consumedElement);
  }
  const bindings = tocBindings.size > 0 ? [...tocBindings] : undefined;

  return {
    ...(bindings ? { bindingIds: bindings } : {}),
    ...(options.captionCategory !== undefined
      ? { captionCategory: options.captionCategory }
      : {}),
    children: fallbackBlocks,
    kind: 'toc',
    revisions: options.revisions ? options.revisions() : currentRevisions(ctx),
  };
};

const inferSdtTocRevisions = (
  ctx: ReadWordStoryContext,
  sdtContent: XmlElement
): readonly ActiveWordRevision[] => {
  const current = currentRevisions(ctx);

  if (current.length > 0) return current;
  const sdtParas = xmlChildElements(sdtContent).filter((el) =>
    isWordElement(el, 'p')
  );

  if (
    sdtParas.length === 0 ||
    !sdtParas.every((pEl) => {
      const pRPr = wordChild(wordChild(pEl, 'pPr'), 'rPr');

      return Boolean(
        pRPr && xmlChildElements(pRPr).some((el) => readRevisionWrapperKind(el))
      );
    })
  ) {
    return current;
  }

  const firstPRPr = wordChild(wordChild(sdtParas[0], 'pPr'), 'rPr');

  if (!firstPRPr) return current;

  const inferred: ActiveWordRevision[] = [];
  const seenKeys = new Set<string>();

  for (const mark of xmlChildElements(firstPRPr)) {
    const revKind = readRevisionWrapperKind(mark);

    if (!revKind) continue;
    const rev = registerRevisionWrapper(ctx, mark, revKind);

    if (rev && !seenKeys.has(`${rev.mode}:${rev.id}`)) {
      seenKeys.add(`${rev.mode}:${rev.id}`);
      inferred.push(rev);
    }
  }

  return inferred.length > 0 ? inferred : current;
};

export type ParagraphTocResult =
  | Readonly<{ blocks: WordBlockNode[]; endIdx: number; matched: true }>
  | Readonly<{ eofUnclosed?: boolean; matched: false }>;

export const tryReadParagraphTocBlocks = (
  ctx: ReadWordStoryContext,
  siblings: readonly XmlElement[],
  childIdx: number,
  child: XmlElement,
  pPr: XmlElement | undefined,
  listItem: DocxListItem | undefined,
  leadingUserBookmark: string | undefined,
  unclosedComplexFieldAfter: boolean
): ParagraphTocResult => {
  const pChildren = xmlChildElements(child).filter(
    (el) => !isWordElement(el, 'pPr')
  );
  const simpleTocIndices: Array<{
    captionCategory?: string;
    index: number;
    starts: readonly number[];
  }> = [];

  for (let idx = 0; idx < pChildren.length; idx += 1) {
    const el = pChildren[idx];

    if (!isWordElement(el, 'fldSimple')) continue;
    const parsedToc = parseRepresentableTocInstruction(
      wordAttr(el, 'instr') ?? ''
    );

    if (!parsedToc) continue;
    const starts = collectVerifiedSimpleTocStarts(el);

    if (starts) {
      simpleTocIndices.push({
        ...(parsedToc.captionCategory !== undefined
          ? { captionCategory: parsedToc.captionCategory }
          : {}),
        index: idx,
        starts,
      });
    }
  }

  if (simpleTocIndices.length > 0) {
    const blocks: WordBlockNode[] = [];
    let cursor = 0;

    for (const { captionCategory, index: tocIdx, starts } of simpleTocIndices) {
      const beforeEls = pChildren.slice(cursor, tocIdx);

      if (beforeEls.length > 0) {
        pushNonEmpty(
          blocks,
          readSingleParagraph(
            ctx,
            sliceParagraphElement(child, beforeEls),
            pPr,
            cursor === 0 ? listItem : undefined,
            cursor === 0 ? leadingUserBookmark : undefined
          )
        );
      }
      const tocEl = pChildren[tocIdx];

      blocks.push(
        emitTocBlock(ctx, {
          ...(captionCategory !== undefined ? { captionCategory } : {}),
          collectFallback: () =>
            readSingleParagraph(
              ctx,
              sliceParagraphElement(child, xmlChildElements(tocEl)),
              pPr,
              undefined
            ).filter(isNonEmptyBlock),
          consumedStarts: starts,
        })
      );
      cursor = tocIdx + 1;
    }
    const afterEls = pChildren.slice(cursor);

    if (afterEls.length > 0) {
      pushNonEmpty(
        blocks,
        readSingleParagraph(
          ctx,
          sliceParagraphElement(child, afterEls),
          pPr,
          undefined
        )
      );
    }

    return { blocks, endIdx: childIdx, matched: true };
  }

  if (unclosedComplexFieldAfter) return { matched: false };

  const complexToc = scanParagraphComplexToc(siblings, childIdx);

  if (complexToc.kind === 'eof-unclosed') {
    return { eofUnclosed: true, matched: false };
  }
  if (complexToc.kind !== 'toc') return { matched: false };

  const blocks: WordBlockNode[] = [];

  if (complexToc.beforeRuns.length > 0) {
    pushNonEmpty(
      blocks,
      readSingleParagraph(
        ctx,
        sliceParagraphElement(child, complexToc.beforeRuns),
        pPr,
        listItem,
        leadingUserBookmark
      )
    );
  }

  blocks.push(
    emitTocBlock(ctx, {
      ...(complexToc.captionCategory !== undefined
        ? { captionCategory: complexToc.captionCategory }
        : {}),
      collectFallback: () => {
        const fallbackBlocks: WordBlockNode[] = [];

        for (const tocP of complexToc.tocParagraphs) {
          pushNonEmpty(
            fallbackBlocks,
            readSingleParagraph(ctx, tocP, wordChild(tocP, 'pPr'), undefined)
          );
        }

        return fallbackBlocks;
      },
      consumedStarts: complexToc.consumedStarts,
      skippedBookmarks: complexToc.skippedBookmarks,
    })
  );

  if (complexToc.afterRuns.length > 0) {
    const endP = siblings[complexToc.endIdx];

    pushNonEmpty(
      blocks,
      readSingleParagraph(
        ctx,
        sliceParagraphElement(endP, complexToc.afterRuns),
        wordChild(endP, 'pPr'),
        undefined
      )
    );
  }

  return { blocks, endIdx: complexToc.endIdx, matched: true };
};

export const tryReadSdtTocBlock = (
  ctx: ReadWordStoryContext,
  sdt: XmlElement,
  sdtContent: XmlElement | undefined,
  readBlockContainer: BlockContainerReader
): WordBlockNode | null => {
  const plateTocTag = parsePlateTocSdtTag(sdt);

  if (
    plateTocTag === null ||
    !sdtContent ||
    !isCleanPlateTocContent(sdtContent)
  ) {
    return null;
  }

  return emitTocBlock(ctx, {
    ...(plateTocTag.captionCategory !== undefined
      ? { captionCategory: plateTocTag.captionCategory }
      : {}),
    collectFallback: () => readBlockContainer(ctx, sdtContent, true),
    consumedElement: sdt,
    revisions: () => inferSdtTocRevisions(ctx, sdtContent),
  });
};

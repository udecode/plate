import { docxUnsupportedContent } from '../../internal/diagnostics';
import {
  coalescePairedBodySpans,
  type DocxRawBodySpan,
} from '../../internal/sourceEnvelope';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  handleBookmarkElement,
  handleMoveRangeElement,
  readRevisionWrapperKind,
  recordConsumedElement,
  registerRevisionWrapper,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import { sameRevisions } from './readWordHelpers';
import { readSingleParagraph } from './readWordParagraph.internal';
import { readParagraphFormatChange } from './readWordParagraphFormat.internal';
import { readTable } from './readWordTable.internal';
import {
  tryReadParagraphTocBlocks,
  tryReadSdtTocBlock,
} from './readWordTocBlocks.internal';
import {
  isWordTocGallerySdt,
  parsePlateTocSdtTag,
} from './readWordTocHelpers.internal';
import type { WordBlockNode } from './readWordTypes';
import { coalesceMappedBodySpans } from './verifyReviewShared.internal';

const sameBindings = (
  left: readonly string[] | undefined,
  right: readonly string[] | undefined
): boolean =>
  (!left?.length && !right?.length) ||
  Boolean(
    left &&
    right &&
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );

export const readBlockContainer = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  suppressTocFields = false
): WordBlockNode[] => {
  const isRootContainer = parent === ctx.container;
  const rawBlocks: WordBlockNode[] = [];
  const rawSpans: DocxRawBodySpan[] = [];
  const siblings = xmlChildElements(parent);
  const hasTrailingSectPr = Boolean(
    isRootContainer &&
    siblings.length > 0 &&
    isWordElement(siblings.at(-1), 'sectPr')
  );
  let pendingXmlStart = -1;
  let pendingBlockStart = 0;
  const flushPendingSpan = (nextXmlStart: number) => {
    if (!isRootContainer || pendingXmlStart < 0) return;
    if (hasTrailingSectPr && pendingXmlStart === siblings.length - 1) {
      pendingXmlStart = -1;

      return;
    }
    rawSpans.push({
      blockEnd: rawBlocks.length,
      blockStart: pendingBlockStart,
      xmlEnd: nextXmlStart,
      xmlStart: pendingXmlStart,
    });
    pendingXmlStart = -1;
  };
  let unclosedComplexFieldAfter = false;
  let pendingUserBookmark: Readonly<{ id: string; name: string }> | undefined;

  for (let childIdx = 0; childIdx < siblings.length; childIdx += 1) {
    flushPendingSpan(childIdx);
    pendingXmlStart = childIdx;
    pendingBlockStart = rawBlocks.length;
    const child = siblings[childIdx];

    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
      const id = wordAttr(child, 'id');

      if (isWordElement(child, 'bookmarkStart')) {
        if (!pendingUserBookmark) {
          const name = wordAttr(child, 'name');

          if (
            id &&
            name &&
            !ctx.bindingBookmarks?.has(name) &&
            isValidUserBookmarkSlug(name)
          ) {
            pendingUserBookmark = { id, name };
          }
        }
      } else if (pendingUserBookmark && id === pendingUserBookmark.id) {
        pendingUserBookmark = undefined;
      }
      continue;
    }

    if (handleMoveRangeElement(ctx, child)) continue;

    if (isWordElement(child, 'p')) {
      const leadingUserBookmark = pendingUserBookmark?.name;

      pendingUserBookmark = undefined;
      const pPr = wordChild(child, 'pPr');
      const pPrChange = wordChild(pPr, 'pPrChange');
      const listItem = ctx.numbering.get(child);

      if (!suppressTocFields && !pPrChange) {
        const tocResult = tryReadParagraphTocBlocks(
          ctx,
          siblings,
          childIdx,
          child,
          pPr,
          listItem,
          leadingUserBookmark,
          unclosedComplexFieldAfter
        );

        if (tocResult.matched) {
          rawBlocks.push(...tocResult.blocks);
          childIdx = tocResult.endIdx;
          continue;
        }
        if (tocResult.eofUnclosed) unclosedComplexFieldAfter = true;
      }

      if (pPrChange) {
        const formatChangedBlocks = readParagraphFormatChange(
          ctx,
          child,
          pPr,
          pPrChange,
          listItem,
          readSingleParagraph
        );

        if (formatChangedBlocks !== null) {
          rawBlocks.push(...formatChangedBlocks);
          continue;
        }
      }

      rawBlocks.push(
        ...readSingleParagraph(ctx, child, pPr, listItem, leadingUserBookmark)
      );
      continue;
    }

    if (isWordElement(child, 'tbl')) {
      pendingUserBookmark = undefined;
      rawBlocks.push(readTable(ctx, child, readBlockContainer));
      continue;
    }

    if (isWordElement(child, 'sdt')) {
      pendingUserBookmark = undefined;
      const sdtContent = wordChild(child, 'sdtContent');

      if (!suppressTocFields) {
        const sdtToc = tryReadSdtTocBlock(
          ctx,
          child,
          sdtContent,
          readBlockContainer
        );

        if (sdtToc) {
          rawBlocks.push(sdtToc);
          continue;
        }
      }
      if (sdtContent) {
        const innerBlocks = readBlockContainer(
          ctx,
          sdtContent,
          suppressTocFields
        );

        if (
          !suppressTocFields &&
          (isWordTocGallerySdt(child) || parsePlateTocSdtTag(child) !== null) &&
          innerBlocks.some((b) => b.kind === 'toc')
        ) {
          recordConsumedElement(ctx, child);
        }
        rawBlocks.push(...innerBlocks);
      }
      continue;
    }

    if (isWordElement(child, 'customXml') || isWordElement(child, 'smartTag')) {
      rawBlocks.push(...readBlockContainer(ctx, child, suppressTocFields));
      continue;
    }

    const revKind = readRevisionWrapperKind(child);

    if (revKind) {
      const rev = registerRevisionWrapper(ctx, child, revKind);

      if (rev) ctx.activeRevisions.push(rev);
      rawBlocks.push(...readBlockContainer(ctx, child, suppressTocFields));
      if (rev) ctx.activeRevisions.pop();
      continue;
    }

    const unsupportedChange =
      isWordElement(child, 'sectPr') && wordChild(child, 'sectPrChange')
        ? 'sectPrChange'
        : isWordElement(child) && child.local.endsWith('Change')
          ? child.local
          : undefined;

    if (unsupportedChange) {
      ctx.diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'tracked-revision',
          impact: 'lossy',
          message: `Unsupported Word tracked revision "${unsupportedChange}" was omitted.`,
          part: ctx.part,
        })
      );
    }
  }

  flushPendingSpan(siblings.length);

  // Merge adjacent blockquote blocks that share revision state and are not listed.
  const merged: WordBlockNode[] = [];
  const rawToMerged: number[] = [];

  for (const block of rawBlocks) {
    const prev = merged.at(-1);

    if (
      prev?.kind === 'blockquote' &&
      block.kind === 'blockquote' &&
      !prev.props?.list &&
      !block.props?.list &&
      sameRevisions(prev.revisions, block.revisions) &&
      sameBindings(prev.bindingIds, block.bindingIds)
    ) {
      merged[merged.length - 1] = {
        ...prev,
        children: [...prev.children, ...block.children],
      };
    } else {
      merged.push(block);
    }
    rawToMerged.push(merged.length - 1);
  }

  if (isRootContainer) {
    const mappedSpans = coalesceMappedBodySpans(rawSpans, (idx) => {
      const mergedIdx = rawToMerged[idx];

      return mergedIdx === undefined
        ? undefined
        : { end: mergedIdx + 1, start: mergedIdx };
    });
    const contentSiblings = hasTrailingSectPr
      ? siblings.slice(0, -1)
      : siblings;

    ctx.rootBodySpans = coalescePairedBodySpans(contentSiblings, mappedSpans);
  }

  return merged;
};

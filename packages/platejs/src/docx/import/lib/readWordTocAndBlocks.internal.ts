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
  currentRevisions,
  handleBookmarkElement,
  handleMoveRangeElement,
  recordConsumedElement,
  registerRevision,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  isCleanPlateTocContent,
  isWordTocGallerySdt,
  parsePlateTocSdtTag,
  parseRepresentableTocInstruction,
  sameRevisions,
} from './readWordHelpers';
import {
  readParagraphWithFormatChange,
  readSingleParagraph,
} from './readWordParagraph.internal';
import { readTable } from './readWordTable.internal';
import {
  collectVerifiedSimpleTocStarts,
  isNonEmptyBlock,
  scanParagraphComplexToc,
  sliceParagraphElement,
} from './readWordTocScanner.internal';
import type { ActiveWordRevision, WordBlockNode } from './readWordTypes';

export const readBlockContainer = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  suppressTocFields = false
): WordBlockNode[] => {
  const isRootContainer = parent === ctx.container;
  const rawBlocks: WordBlockNode[] = [];
  const rawSpans: Array<{
    blockEnd: number;
    blockStart: number;
    xmlEnd: number;
    xmlStart: number;
  }> = [];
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
      if (isWordElement(child, 'bookmarkStart')) {
        if (!pendingUserBookmark) {
          const id = wordAttr(child, 'id');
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
      } else if (
        pendingUserBookmark &&
        wordAttr(child, 'id') === pendingUserBookmark.id
      ) {
        pendingUserBookmark = undefined;
      }
      continue;
    }

    if (handleMoveRangeElement(ctx, child)) {
      continue;
    }

    if (isWordElement(child, 'p')) {
      const leadingUserBookmark = pendingUserBookmark?.name;

      pendingUserBookmark = undefined;
      const pPr = wordChild(child, 'pPr');
      const pPrChange = wordChild(pPr, 'pPrChange');
      const listItem = ctx.numbering.get(child);

      if (!suppressTocFields && !pPrChange) {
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

          if (isWordElement(el, 'fldSimple')) {
            const parsedToc = parseRepresentableTocInstruction(
              wordAttr(el, 'instr') ?? ''
            );

            if (parsedToc) {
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
          }
        }

        if (simpleTocIndices.length > 0) {
          let cursor = 0;

          for (const {
            captionCategory,
            index: tocIdx,
            starts,
          } of simpleTocIndices) {
            const beforeEls = pChildren.slice(cursor, tocIdx);

            if (beforeEls.length > 0) {
              const beforeBlocks = readSingleParagraph(
                ctx,
                sliceParagraphElement(child, beforeEls),
                pPr,
                cursor === 0 ? listItem : undefined,
                cursor === 0 ? leadingUserBookmark : undefined
              );

              for (const b of beforeBlocks) {
                if (isNonEmptyBlock(b)) rawBlocks.push(b);
              }
            }
            const tocEl = pChildren[tocIdx];
            const tocBindings = new Set<string>(ctx.activeBookmarks.values());

            ctx.blockBindingsStack.push(tocBindings);
            if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops += 1;
            let fallbackBlocks: WordBlockNode[] = [];

            try {
              fallbackBlocks = readSingleParagraph(
                ctx,
                sliceParagraphElement(child, xmlChildElements(tocEl)),
                pPr,
                undefined
              ).filter(isNonEmptyBlock);
            } finally {
              if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops -= 1;
              ctx.blockBindingsStack.pop();
            }
            for (const s of starts) ctx.consumedInventoryStarts.add(s);
            const bindings =
              tocBindings.size > 0 ? [...tocBindings] : undefined;

            rawBlocks.push({
              ...(bindings ? { bindingIds: bindings } : {}),
              ...(captionCategory !== undefined ? { captionCategory } : {}),
              children: fallbackBlocks,
              kind: 'toc',
              revisions: currentRevisions(ctx),
            });
            cursor = tocIdx + 1;
          }
          const afterEls = pChildren.slice(cursor);

          if (afterEls.length > 0) {
            const afterBlocks = readSingleParagraph(
              ctx,
              sliceParagraphElement(child, afterEls),
              pPr,
              undefined
            );

            for (const b of afterBlocks) {
              if (isNonEmptyBlock(b)) rawBlocks.push(b);
            }
          }
          continue;
        }

        if (!unclosedComplexFieldAfter) {
          const complexToc = scanParagraphComplexToc(siblings, childIdx);

          if (complexToc.kind === 'eof-unclosed') {
            unclosedComplexFieldAfter = true;
          } else if (complexToc.kind === 'toc') {
            if (complexToc.beforeRuns.length > 0) {
              const beforeBlocks = readSingleParagraph(
                ctx,
                sliceParagraphElement(child, complexToc.beforeRuns),
                pPr,
                listItem,
                leadingUserBookmark
              );

              for (const b of beforeBlocks) {
                if (isNonEmptyBlock(b)) rawBlocks.push(b);
              }
            }
            const tocBindings = new Set<string>(ctx.activeBookmarks.values());

            ctx.blockBindingsStack.push(tocBindings);
            if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops += 1;
            const fallbackBlocks: WordBlockNode[] = [];

            try {
              for (const tocP of complexToc.tocParagraphs) {
                const tocBlocks = readSingleParagraph(
                  ctx,
                  tocP,
                  wordChild(tocP, 'pPr'),
                  undefined
                );

                for (const entry of tocBlocks) {
                  if (isNonEmptyBlock(entry)) fallbackBlocks.push(entry);
                }
              }
            } finally {
              if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops -= 1;
              ctx.blockBindingsStack.pop();
            }
            for (const bm of complexToc.skippedBookmarks) {
              handleBookmarkElement(ctx, bm);
            }
            for (const s of complexToc.consumedStarts) {
              ctx.consumedInventoryStarts.add(s);
            }
            const bindings =
              tocBindings.size > 0 ? [...tocBindings] : undefined;

            rawBlocks.push({
              ...(bindings ? { bindingIds: bindings } : {}),
              ...(complexToc.captionCategory !== undefined
                ? { captionCategory: complexToc.captionCategory }
                : {}),
              children: fallbackBlocks,
              kind: 'toc',
              revisions: currentRevisions(ctx),
            });
            if (complexToc.afterRuns.length > 0) {
              const endP = siblings[complexToc.endIdx];
              const afterBlocks = readSingleParagraph(
                ctx,
                sliceParagraphElement(endP, complexToc.afterRuns),
                wordChild(endP, 'pPr'),
                undefined
              );

              for (const b of afterBlocks) {
                if (isNonEmptyBlock(b)) rawBlocks.push(b);
              }
            }
            childIdx = complexToc.endIdx;
            continue;
          }
        }
      }

      if (pPrChange) {
        const formatChangedBlocks = readParagraphWithFormatChange(
          ctx,
          child,
          pPr,
          pPrChange,
          listItem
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
      const plateTocTag = parsePlateTocSdtTag(child);

      if (
        !suppressTocFields &&
        plateTocTag !== null &&
        sdtContent &&
        isCleanPlateTocContent(sdtContent)
      ) {
        const tocBindings = new Set<string>(ctx.activeBookmarks.values());

        ctx.blockBindingsStack.push(tocBindings);
        if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops += 1;
        let fallbackBlocks: WordBlockNode[] = [];

        try {
          fallbackBlocks = readBlockContainer(ctx, sdtContent, true);
        } finally {
          if (ctx.preserveToc) ctx.suppressTocCachedPropertyDrops -= 1;
          ctx.blockBindingsStack.pop();
        }
        recordConsumedElement(ctx, child);
        const bindings = tocBindings.size > 0 ? [...tocBindings] : undefined;
        let tocRevisions = currentRevisions(ctx);

        if (tocRevisions.length === 0) {
          const sdtParas = xmlChildElements(sdtContent).filter((el) =>
            isWordElement(el, 'p')
          );
          const inferred: ActiveWordRevision[] = [];
          const seenKeys = new Set<string>();

          if (
            sdtParas.length > 0 &&
            sdtParas.every((pEl) => {
              const pRPr = wordChild(wordChild(pEl, 'pPr'), 'rPr');

              return Boolean(
                pRPr &&
                xmlChildElements(pRPr).some(
                  (el) =>
                    isWordElement(el, 'ins') ||
                    isWordElement(el, 'del') ||
                    isWordElement(el, 'moveTo') ||
                    isWordElement(el, 'moveFrom')
                )
              );
            })
          ) {
            const firstPRPr = wordChild(wordChild(sdtParas[0], 'pPr'), 'rPr');

            if (firstPRPr) {
              for (const mark of xmlChildElements(firstPRPr)) {
                if (
                  isWordElement(mark, 'ins') ||
                  isWordElement(mark, 'moveTo')
                ) {
                  const revId = registerRevision(
                    ctx,
                    mark,
                    mark.local === 'ins' ? 'ins' : 'moveTo'
                  );

                  if (revId && !seenKeys.has(`insert:${revId}`)) {
                    seenKeys.add(`insert:${revId}`);
                    inferred.push({ id: revId, mode: 'insert' });
                  }
                } else if (
                  isWordElement(mark, 'del') ||
                  isWordElement(mark, 'moveFrom')
                ) {
                  const revId = registerRevision(
                    ctx,
                    mark,
                    mark.local === 'del' ? 'del' : 'moveFrom'
                  );

                  if (revId && !seenKeys.has(`delete:${revId}`)) {
                    seenKeys.add(`delete:${revId}`);
                    inferred.push({ id: revId, mode: 'delete' });
                  }
                }
              }
            }
          }
          if (inferred.length > 0) {
            tocRevisions = inferred;
          }
        }

        rawBlocks.push({
          ...(bindings ? { bindingIds: bindings } : {}),
          ...(plateTocTag.captionCategory !== undefined
            ? { captionCategory: plateTocTag.captionCategory }
            : {}),
          children: fallbackBlocks,
          kind: 'toc',
          revisions: tocRevisions,
        });
        continue;
      }
      if (sdtContent) {
        const innerBlocks = readBlockContainer(
          ctx,
          sdtContent,
          suppressTocFields
        );

        if (
          !suppressTocFields &&
          (isWordTocGallerySdt(child) || plateTocTag !== null) &&
          innerBlocks.some((b) => b.kind === 'toc')
        ) {
          recordConsumedElement(ctx, child);
        }
        rawBlocks.push(...innerBlocks);
      }
      continue;
    }

    // Unwrap w:customXml and w:smartTag at block level while keeping visible content.
    if (isWordElement(child, 'customXml') || isWordElement(child, 'smartTag')) {
      rawBlocks.push(...readBlockContainer(ctx, child, suppressTocFields));
      continue;
    }

    if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
      const revId = registerRevision(
        ctx,
        child,
        child.local === 'ins' ? 'ins' : 'moveTo'
      );

      if (revId) ctx.activeRevisions.push({ id: revId, mode: 'insert' });
      rawBlocks.push(...readBlockContainer(ctx, child, suppressTocFields));
      if (revId) ctx.activeRevisions.pop();
      continue;
    }

    if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
      const revId = registerRevision(
        ctx,
        child,
        child.local === 'del' ? 'del' : 'moveFrom'
      );

      if (revId) ctx.activeRevisions.push({ id: revId, mode: 'delete' });
      rawBlocks.push(...readBlockContainer(ctx, child, suppressTocFields));
      if (revId) ctx.activeRevisions.pop();
      continue;
    }

    if (isWordElement(child, 'sectPr')) {
      if (wordChild(child, 'sectPrChange')) {
        ctx.diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'tracked-revision',
            impact: 'lossy',
            message:
              'Unsupported Word tracked revision "sectPrChange" was omitted.',
            part: ctx.part,
          })
        );
      }
      continue;
    }

    if (isWordElement(child, child.local) && child.local.endsWith('Change')) {
      ctx.diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'tracked-revision',
          impact: 'lossy',
          message: `Unsupported Word tracked revision "${child.local}" was omitted.`,
          part: ctx.part,
        })
      );
    }
  }

  flushPendingSpan(siblings.length);

  // Merge adjacent blockquote blocks that share revision state and are not listed.
  const merged: WordBlockNode[] = [];
  const rawToMerged: number[] = [];

  const sameBindings = (
    left: readonly string[] | undefined,
    right: readonly string[] | undefined
  ): boolean => {
    if (!left?.length && !right?.length) return true;
    if (!left || !right || left.length !== right.length) return false;

    return left.every((id, index) => id === right[index]);
  };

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
    const mappedSpans: DocxRawBodySpan[] = [];
    let blockCursor = 0;

    for (const span of rawSpans) {
      let blockStart: number;
      let blockEnd: number;

      if (span.blockStart < span.blockEnd) {
        blockStart = rawToMerged[span.blockStart];
        blockEnd = rawToMerged[span.blockEnd - 1] + 1;
        blockCursor = blockEnd;
      } else {
        blockStart = blockCursor;
        blockEnd = blockCursor;
      }
      const prev = mappedSpans.at(-1);

      if (
        prev &&
        span.blockStart < span.blockEnd &&
        prev.blockStart < prev.blockEnd &&
        blockStart < prev.blockEnd
      ) {
        mappedSpans[mappedSpans.length - 1] = Object.freeze({
          blockEnd: Math.max(prev.blockEnd, blockEnd),
          blockStart: Math.min(prev.blockStart, blockStart),
          xmlEnd: span.xmlEnd,
          xmlStart: prev.xmlStart,
        });
      } else {
        mappedSpans.push(
          Object.freeze({
            blockEnd,
            blockStart,
            xmlEnd: span.xmlEnd,
            xmlStart: span.xmlStart,
          })
        );
      }
    }
    const contentSiblings = hasTrailingSectPr
      ? siblings.slice(0, -1)
      : siblings;

    ctx.rootBodySpans = coalescePairedBodySpans(contentSiblings, mappedSpans);
  }

  return merged;
};

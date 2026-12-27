import { docxUnsupportedContent } from '../../internal/diagnostics';
import type { DocxListItem } from '../../internal/numbering';
import {
  coalescePairedBodySpans,
  type DocxRawBodySpan,
} from '../../internal/sourceEnvelope';
import {
  isValidCaptionCategory,
  isValidUserBookmarkSlug,
} from '../../internal/wordFields';
import {
  wordValue,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlTextContent,
  type XmlElement,
  readRevisionWrapperKind,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  handleBookmarkElement,
  recordConsumedElement,
  registerRevisionWrapper,
  type ReadWordStoryContext,
  handleMoveRangeElement,
} from './readWordContext.internal';
import { sameRevisions } from './readWordHelpers';
import {
  readSingleParagraph,
  readParagraphFormatChange,
} from './readWordParagraph.internal';
import { type BlockContainerReader, readTable } from './readWordTable.internal';
import type { WordBlockNode, ActiveWordRevision } from './readWordTypes';
import { coalesceMappedBodySpans } from './verifyReviewMatcher.internal';

const parseRepresentableTocInstruction = (
  raw: string
): Readonly<{ captionCategory?: string }> | null => {
  const trimmed = raw.trim();

  if (!/^TOC(?:\s|$)/i.test(trimmed)) return null;
  // Reject non-heading / non-caption TOC switches (\a caption without label, \f TC entry).
  if (/(?:^|\s)\\[af](?:\s|"|$)/i.test(trimmed)) return null;

  const cSwitches = trimmed.match(/(?:^|\s)\\c(?:\s|"|$)/gi);

  if (!cSwitches) return {};
  if (cSwitches.length > 1) return null;

  const cMatch =
    /(?:^|\s)\\c(?:\s+"([^"]+)"|\s+([^\s\\"]+)|"([^"]+)")(?=\s|$)/i.exec(
      trimmed
    );
  const rawCategory = (cMatch?.[1] ?? cMatch?.[2] ?? cMatch?.[3])?.trim();

  if (!rawCategory || !isValidCaptionCategory(rawCategory)) return null;

  return { captionCategory: rawCategory };
};

const isTocNestedFieldInstruction = (raw: string): boolean =>
  /^(?:PAGEREF|HYPERLINK)(?:\s|$)/i.test(raw.trim());

const parsePlateTocSdtTag = (
  sdt: XmlElement
): Readonly<{ captionCategory?: string }> | null => {
  const sdtPr = wordChild(sdt, 'sdtPr');
  const tag = wordValue(sdtPr, 'tag');

  if (tag === 'editor:toc') return {};
  if (tag?.startsWith('editor:toc:')) {
    const category = tag.slice('editor:toc:'.length).trim();

    if (isValidCaptionCategory(category)) {
      return { captionCategory: category };
    }
  }

  return null;
};

const isWordTocGallerySdt = (sdt: XmlElement): boolean => {
  const sdtPr = wordChild(sdt, 'sdtPr');
  const docPartObj = wordChild(sdtPr, 'docPartObj');
  const gallery = wordValue(docPartObj, 'docPartGallery')?.trim().toLowerCase();

  return gallery === 'table of contents' || gallery === 'table of figures';
};

const UNCAPTURABLE_TOC_LOCALS = new Set([
  'commentRangeEnd',
  'commentRangeStart',
  'commentReference',
  'del',
  'drawing',
  'endnoteReference',
  'footnoteReference',
  'ins',
  'moveFrom',
  'moveTo',
  'object',
  'pPrChange',
  'pict',
  'rPrChange',
  'sdt',
  'sectPrChange',
  'tbl',
  'tblGridChange',
  'tblPrChange',
  'tcPrChange',
  'trPrChange',
]);

const hasUncapturableTocMarkup = (
  element: XmlElement,
  includeSelf = true,
  allowWholeTocRev = false
): boolean => {
  if (
    includeSelf &&
    isWordElement(element) &&
    UNCAPTURABLE_TOC_LOCALS.has(element.local) &&
    !(allowWholeTocRev && (element.local === 'ins' || element.local === 'del'))
  ) {
    return true;
  }
  for (const child of xmlChildElements(element)) {
    if (hasUncapturableTocMarkup(child, true, allowWholeTocRev)) return true;
  }

  return false;
};

const EMPTY_TOC_PLACEHOLDER_TEXT =
  'Create a heading to display the table of contents.';

const isUniformWholeTocRevision = (
  paragraphs: readonly XmlElement[]
): boolean => {
  if (paragraphs.length === 0) return false;
  const revSignature = (rPr: XmlElement | undefined): string => {
    if (!rPr) return '';

    return xmlChildElements(rPr)
      .filter((el) => isWordElement(el, 'ins') || isWordElement(el, 'del'))
      .map(
        (el) =>
          `${el.local}:${wordAttr(el, 'id') ?? ''}:${wordAttr(el, 'author') ?? ''}`
      )
      .join(',');
  };
  const firstSig = revSignature(
    wordChild(wordChild(paragraphs[0], 'pPr'), 'rPr')
  );

  if (!firstSig) return false;

  for (const p of paragraphs) {
    if (revSignature(wordChild(wordChild(p, 'pPr'), 'rPr')) !== firstSig) {
      return false;
    }
    for (const child of xmlChildElements(p)) {
      if (
        isWordElement(child, 'pPr') ||
        isWordElement(child, 'bookmarkStart') ||
        isWordElement(child, 'bookmarkEnd')
      ) {
        continue;
      }
      if (!isWordElement(child, 'ins') && !isWordElement(child, 'del')) {
        return false;
      }
    }
  }

  return true;
};

const isCleanPlateTocContent = (sdtContent: XmlElement): boolean => {
  const paragraphs: XmlElement[] = [];

  for (const child of xmlChildElements(sdtContent)) {
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      continue;
    }
    if (!isWordElement(child, 'p')) return false;
    paragraphs.push(child);
  }

  const uniformWholeTocRev = isUniformWholeTocRevision(paragraphs);

  for (const child of paragraphs) {
    if (hasUncapturableTocMarkup(child, true, uniformWholeTocRev)) return false;
    if (
      xmlElements(child).some(
        (el) =>
          isWordElement(el, 'fldSimple') ||
          isWordElement(el, 'instrText') ||
          isWordElement(el, 'fldChar')
      )
    ) {
      return false;
    }
  }

  if (
    paragraphs.length === 1 &&
    xmlTextContent(paragraphs[0]).trim() === EMPTY_TOC_PLACEHOLDER_TEXT
  ) {
    return true;
  }

  return paragraphs.every((paragraph) =>
    xmlChildElements(paragraph).every(
      (pChild) =>
        isWordElement(pChild, 'pPr') ||
        isWordElement(pChild, 'bookmarkStart') ||
        isWordElement(pChild, 'bookmarkEnd') ||
        (isWordElement(pChild, 'hyperlink') &&
          Boolean(wordAttr(pChild, 'anchor')))
    )
  );
};

type TocFieldFrame = { inResult: boolean; instr: string };

const stepTocFieldNode = (
  node: XmlElement,
  stack: TocFieldFrame[],
  consumedStarts: number[],
  outer?: {
    onEnd: () => void;
    onParsedOuter: (captionCategory: string | undefined) => void;
  }
): boolean => {
  if (isWordElement(node, 'fldSimple')) {
    if (!isTocNestedFieldInstruction(wordAttr(node, 'instr') ?? '')) {
      return false;
    }
    if (node.startCodeUnit !== undefined) {
      consumedStarts.push(node.startCodeUnit);
    }

    return xmlChildElements(node).every((c) =>
      stepTocFieldNode(c, stack, consumedStarts, outer)
    );
  }
  if (isWordElement(node, 'fldChar')) {
    const fldType = wordAttr(node, 'fldCharType');

    if (fldType === 'begin') {
      stack.push({ inResult: false, instr: '' });
    } else if (fldType === 'separate') {
      const top = stack.at(-1);

      if (!top) return false;
      if (outer && stack.length === 1) {
        const parsed = parseRepresentableTocInstruction(top.instr);

        if (!parsed) return false;
        outer.onParsedOuter(parsed.captionCategory);
      } else if (!isTocNestedFieldInstruction(top.instr)) {
        return false;
      }
      top.inResult = true;
    } else if (fldType === 'end') {
      outer?.onEnd();
      const top = stack.pop();

      if (!top) return false;
      if (outer && stack.length === 0) {
        const parsed = parseRepresentableTocInstruction(top.instr);

        if (!parsed) return false;
        outer.onParsedOuter(parsed.captionCategory);

        return true;
      }
      if (!isTocNestedFieldInstruction(top.instr)) return false;
    }

    return true;
  }
  if (isWordElement(node, 'instrText')) {
    const top = stack.at(-1);

    if (!top || top.inResult) return false;
    top.instr += xmlTextContent(node);
    if (node.startCodeUnit !== undefined) {
      consumedStarts.push(node.startCodeUnit);
    }
    if (outer && stack.length === 1) {
      const trimmed = top.instr.trimStart();

      if (
        trimmed.length > 0 &&
        !'TOC'.startsWith(trimmed.toUpperCase()) &&
        !/^TOC(?:\s|$)/i.test(trimmed)
      ) {
        return false;
      }
    }

    return true;
  }

  return xmlChildElements(node).every((c) =>
    stepTocFieldNode(c, stack, consumedStarts, outer)
  );
};

/**
 * Collects `startCodeUnit`s for a `w:fldSimple` TOC and any TOC-internal
 * nested `PAGEREF`/`HYPERLINK` fields. Returns `null` if any nested field
 * has an unsupported instruction or uncapturable markup.
 */
const collectVerifiedSimpleTocStarts = (
  tocEl: XmlElement
): readonly number[] | null => {
  if (hasUncapturableTocMarkup(tocEl, true)) return null;
  const starts: number[] = [];

  if (tocEl.startCodeUnit !== undefined) starts.push(tocEl.startCodeUnit);
  const stack: TocFieldFrame[] = [];
  const ok = xmlChildElements(tocEl).every((c) =>
    stepTocFieldNode(c, stack, starts)
  );

  return ok && stack.length === 0 ? starts : null;
};

const sliceParagraphElement = (
  paragraph: XmlElement,
  contentChildren: readonly XmlElement[]
): XmlElement => {
  const pPr = wordChild(paragraph, 'pPr');

  return {
    ...paragraph,
    children: pPr ? [pPr, ...contentChildren] : [...contentChildren],
  };
};

const isNonEmptyBlock = (block: WordBlockNode | null): block is WordBlockNode =>
  Boolean(
    block &&
    (block.kind !== 'paragraph' && block.kind !== 'heading'
      ? true
      : block.children.length > 0)
  );

type ComplexTocScanResult =
  | Readonly<{ kind: 'eof-unclosed' }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{
      afterRuns: readonly XmlElement[];
      beforeRuns: readonly XmlElement[];
      captionCategory?: string;
      consumedStarts: readonly number[];
      endIdx: number;
      kind: 'toc';
      skippedBookmarks: readonly XmlElement[];
      tocParagraphs: readonly XmlElement[];
    }>;

const scanParagraphComplexToc = (
  siblings: readonly XmlElement[],
  startIdx: number
): ComplexTocScanResult => {
  const startP = siblings[startIdx];

  if (
    !isWordElement(startP, 'p') ||
    wordChild(wordChild(startP, 'pPr'), 'pPrChange')
  ) {
    return { kind: 'none' };
  }

  const startChildren = xmlChildElements(startP).filter(
    (el) => !isWordElement(el, 'pPr')
  );
  const beginChildIdx = startChildren.findIndex(
    (el) =>
      isWordElement(el, 'r') &&
      xmlChildElements(el).some(
        (c) =>
          isWordElement(c, 'fldChar') && wordAttr(c, 'fldCharType') === 'begin'
      )
  );

  if (beginChildIdx === -1) return { kind: 'none' };

  const fieldStack: TocFieldFrame[] = [];
  const consumedStarts: number[] = [];
  const beforeRuns = startChildren.slice(0, beginChildIdx);
  const tocParagraphs: XmlElement[] = [];
  const skippedBookmarks: XmlElement[] = [];
  let sawAnyEnd = false;
  let parsedCaptionCategory: string | undefined;
  const outerCallbacks = {
    onEnd: () => {
      sawAnyEnd = true;
    },
    onParsedOuter: (category: string | undefined) => {
      parsedCaptionCategory = category;
    },
  };

  for (let pIdx = startIdx; pIdx < siblings.length; pIdx += 1) {
    const sibling = siblings[pIdx];

    if (
      isWordElement(sibling, 'bookmarkStart') ||
      isWordElement(sibling, 'bookmarkEnd')
    ) {
      skippedBookmarks.push(sibling);
      continue;
    }
    if (
      !isWordElement(sibling, 'p') ||
      wordChild(wordChild(sibling, 'pPr'), 'pPrChange')
    ) {
      return { kind: 'none' };
    }

    const pChildren = xmlChildElements(sibling).filter(
      (el) => !isWordElement(el, 'pPr')
    );
    const startRun = pIdx === startIdx ? beginChildIdx : 0;
    const resultRuns: XmlElement[] = [];

    for (let rIdx = startRun; rIdx < pChildren.length; rIdx += 1) {
      const el = pChildren[rIdx];

      if (hasUncapturableTocMarkup(el, true)) return { kind: 'none' };

      const wasInOuterResult = fieldStack.length > 0 && fieldStack[0].inResult;

      if (!stepTocFieldNode(el, fieldStack, consumedStarts, outerCallbacks)) {
        return { kind: 'none' };
      }

      if (fieldStack.length === 0) {
        if (resultRuns.length > 0) {
          tocParagraphs.push(sliceParagraphElement(sibling, resultRuns));
        }

        return {
          afterRuns: pChildren.slice(rIdx + 1),
          beforeRuns,
          ...(parsedCaptionCategory !== undefined
            ? { captionCategory: parsedCaptionCategory }
            : {}),
          consumedStarts,
          endIdx: pIdx,
          kind: 'toc',
          skippedBookmarks,
          tocParagraphs,
        };
      }

      if (wasInOuterResult && fieldStack[0].inResult) {
        resultRuns.push(el);
      }
    }

    if (resultRuns.length > 0) {
      tocParagraphs.push(sliceParagraphElement(sibling, resultRuns));
    }
  }

  return !sawAnyEnd && fieldStack.length > 0
    ? { kind: 'eof-unclosed' }
    : { kind: 'none' };
};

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

type ParagraphTocResult =
  | Readonly<{ blocks: WordBlockNode[]; endIdx: number; matched: true }>
  | Readonly<{ eofUnclosed?: boolean; matched: false }>;

const tryReadParagraphTocBlocks = (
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

const tryReadSdtTocBlock = (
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

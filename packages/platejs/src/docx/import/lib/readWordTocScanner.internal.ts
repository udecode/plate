import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  hasUncapturableTocMarkup,
  isTocNestedFieldInstruction,
  parseRepresentableTocInstruction,
} from './readWordTocHelpers.internal';
import type { WordBlockNode } from './readWordTypes';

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
export const collectVerifiedSimpleTocStarts = (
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

export const sliceParagraphElement = (
  paragraph: XmlElement,
  contentChildren: readonly XmlElement[]
): XmlElement => {
  const pPr = wordChild(paragraph, 'pPr');

  return {
    ...paragraph,
    children: pPr ? [pPr, ...contentChildren] : [...contentChildren],
  };
};

export const isNonEmptyBlock = (
  block: WordBlockNode | null
): block is WordBlockNode =>
  Boolean(
    block &&
    (block.kind !== 'paragraph' && block.kind !== 'heading'
      ? true
      : block.children.length > 0)
  );

export type ComplexTocScanResult =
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

export const scanParagraphComplexToc = (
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

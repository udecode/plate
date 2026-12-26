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
} from './readWordHelpers';
import type { WordBlockNode } from './readWordTypes';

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

  const nestedFieldStack: Array<{ inResult: boolean; instr: string }> = [];
  const walk = (node: XmlElement): boolean => {
    for (const child of xmlChildElements(node)) {
      if (isWordElement(child, 'fldSimple')) {
        const instr = wordAttr(child, 'instr') ?? '';

        if (!isTocNestedFieldInstruction(instr)) return false;
        if (child.startCodeUnit !== undefined) {
          starts.push(child.startCodeUnit);
        }
        if (!walk(child)) return false;
        continue;
      }
      if (isWordElement(child, 'fldChar')) {
        const fldType = wordAttr(child, 'fldCharType');

        if (fldType === 'begin') {
          nestedFieldStack.push({ inResult: false, instr: '' });
        } else if (fldType === 'separate') {
          const top = nestedFieldStack.at(-1);

          if (!top || !isTocNestedFieldInstruction(top.instr)) return false;
          top.inResult = true;
        } else if (fldType === 'end') {
          const top = nestedFieldStack.pop();

          if (!top || !isTocNestedFieldInstruction(top.instr)) return false;
        }
        continue;
      }
      if (isWordElement(child, 'instrText')) {
        const top = nestedFieldStack.at(-1);

        if (!top || top.inResult) return false;
        top.instr += xmlTextContent(child);
        if (child.startCodeUnit !== undefined) {
          starts.push(child.startCodeUnit);
        }
        continue;
      }
      if (!walk(child)) return false;
    }

    return true;
  };

  if (!walk(tocEl) || nestedFieldStack.length > 0) return null;

  return starts;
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
): block is WordBlockNode => {
  if (!block) return false;
  if (block.kind === 'paragraph' || block.kind === 'heading') {
    return block.children.length > 0;
  }

  return true;
};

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

  const hasRunBegin = (el: XmlElement): boolean =>
    isWordElement(el, 'r') &&
    xmlChildElements(el).some(
      (c) =>
        isWordElement(c, 'fldChar') && wordAttr(c, 'fldCharType') === 'begin'
    );

  let beginChildIdx = -1;

  for (let i = 0; i < startChildren.length; i += 1) {
    if (hasRunBegin(startChildren[i])) {
      beginChildIdx = i;
      break;
    }
  }
  if (beginChildIdx === -1) return { kind: 'none' };

  const fieldStack: Array<{ inResult: boolean; instr: string }> = [];
  const consumedStarts: number[] = [];
  const beforeRuns = startChildren.slice(0, beginChildIdx);
  const tocParagraphs: XmlElement[] = [];
  const skippedBookmarks: XmlElement[] = [];
  let sawAnyEnd = false;
  let parsedCaptionCategory: string | undefined;

  for (let pIdx = startIdx; pIdx < siblings.length; pIdx += 1) {
    const sibling = siblings[pIdx];

    if (
      isWordElement(sibling, 'bookmarkStart') ||
      isWordElement(sibling, 'bookmarkEnd')
    ) {
      skippedBookmarks.push(sibling);
      continue;
    }
    if (!isWordElement(sibling, 'p')) {
      return { kind: 'none' };
    }
    if (wordChild(wordChild(sibling, 'pPr'), 'pPrChange')) {
      return { kind: 'none' };
    }

    const pChildren = xmlChildElements(sibling).filter(
      (el) => !isWordElement(el, 'pPr')
    );
    const startRun = pIdx === startIdx ? beginChildIdx : 0;
    const resultRuns: XmlElement[] = [];

    const visitNestedElement = (node: XmlElement): boolean => {
      if (isWordElement(node, 'fldSimple')) {
        const instr = wordAttr(node, 'instr') ?? '';

        if (!isTocNestedFieldInstruction(instr)) return false;
        if (node.startCodeUnit !== undefined) {
          consumedStarts.push(node.startCodeUnit);
        }
        for (const c of xmlChildElements(node)) {
          if (!visitNestedElement(c)) return false;
        }

        return true;
      }
      if (isWordElement(node, 'fldChar')) {
        const fldType = wordAttr(node, 'fldCharType');

        if (fldType === 'begin') {
          fieldStack.push({ inResult: false, instr: '' });
        } else if (fldType === 'separate') {
          const top = fieldStack.at(-1);

          if (!top) return false;
          if (fieldStack.length === 1) {
            const parsed = parseRepresentableTocInstruction(top.instr);

            if (!parsed) return false;
            parsedCaptionCategory = parsed.captionCategory;
          } else if (!isTocNestedFieldInstruction(top.instr)) {
            return false;
          }
          top.inResult = true;
        } else if (fldType === 'end') {
          sawAnyEnd = true;
          const top = fieldStack.pop();

          if (!top) return false;
          if (fieldStack.length === 0) {
            const parsed = parseRepresentableTocInstruction(top.instr);

            if (!parsed) return false;
            parsedCaptionCategory = parsed.captionCategory;

            return true;
          }
          if (!isTocNestedFieldInstruction(top.instr)) return false;
        }

        return true;
      }
      if (isWordElement(node, 'instrText')) {
        const top = fieldStack.at(-1);

        if (!top || top.inResult) return false;
        top.instr += xmlTextContent(node);
        if (node.startCodeUnit !== undefined) {
          consumedStarts.push(node.startCodeUnit);
        }
        if (fieldStack.length === 1) {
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
      for (const c of xmlChildElements(node)) {
        if (!visitNestedElement(c)) return false;
      }

      return true;
    };

    for (let rIdx = startRun; rIdx < pChildren.length; rIdx += 1) {
      const el = pChildren[rIdx];

      if (hasUncapturableTocMarkup(el, true)) return { kind: 'none' };

      const wasInOuterResult = fieldStack.length > 0 && fieldStack[0].inResult;
      const ok = visitNestedElement(el);

      if (!ok) return { kind: 'none' };

      if (fieldStack.length === 0) {
        if (resultRuns.length > 0) {
          tocParagraphs.push(sliceParagraphElement(sibling, resultRuns));
        }
        const afterRuns = pChildren.slice(rIdx + 1);

        return {
          afterRuns,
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

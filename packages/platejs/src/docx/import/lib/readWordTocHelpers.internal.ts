import { isValidCaptionCategory } from '../../internal/wordFields';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';

export const parseRepresentableTocInstruction = (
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

export const isTocNestedFieldInstruction = (raw: string): boolean =>
  /^(?:PAGEREF|HYPERLINK)(?:\s|$)/i.test(raw.trim());

export const parsePlateTocSdtTag = (
  sdt: XmlElement
): Readonly<{ captionCategory?: string }> | null => {
  const sdtPr = wordChild(sdt, 'sdtPr');
  const tag = wordAttr(wordChild(sdtPr, 'tag'), 'val');

  if (tag === 'editor:toc') return {};
  if (tag?.startsWith('editor:toc:')) {
    const category = tag.slice('editor:toc:'.length).trim();

    if (isValidCaptionCategory(category)) {
      return { captionCategory: category };
    }
  }

  return null;
};

export const isWordTocGallerySdt = (sdt: XmlElement): boolean => {
  const sdtPr = wordChild(sdt, 'sdtPr');
  const docPartObj = wordChild(sdtPr, 'docPartObj');
  const gallery = wordAttr(wordChild(docPartObj, 'docPartGallery'), 'val')
    ?.trim()
    .toLowerCase();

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

export const hasUncapturableTocMarkup = (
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

export const isCleanPlateTocContent = (sdtContent: XmlElement): boolean => {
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

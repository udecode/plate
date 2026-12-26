import type { BoundedDocxPackage } from './docxPackage';
import { decodeXml } from './packageParts';
import {
  elementHasHiddenText,
  type DocxHiddenStyleInfo,
} from './sourceHiddenText.internal';
import {
  isRelationshipNamespace,
  isToggleDisabled,
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  wordAttr,
  wordChild,
  xmlElements,
  type XmlElement,
} from './xmlTree';

export const REVIEW_BOOKMARK_PREFIX = '_ReviewBlock';

/** Raw mapping from direct `<w:body>` XML child indices to top-level block indices. */
export type DocxRawBodySpan = Readonly<{
  blockEnd: number;
  blockStart: number;
  xmlEnd: number;
  xmlStart: number;
}>;

/** Maximum numeric IDs observed across retained source package parts. */
export type DocxSourceMaxIds = Readonly<{
  abstractNumId: number;
  bookmarkId: number;
  commentId: number;
  docPrId: number;
  footnoteId: number;
  numId: number;
  revisionId: number;
}>;

const parseNonNegativeInt = (value: string | undefined): number | null => {
  if (!value || !/^\d+$/u.test(value)) return null;
  const parsed = Number.parseInt(value, 10);

  return Number.isSafeInteger(parsed) ? parsed : null;
};

/**
 * Coalesce adjacent raw body spans whenever a paired OOXML range (bookmark,
 * comment range, move range, permission range, or complex field) stays open
 * across the boundary between two spans.
 */
export const coalescePairedBodySpans = (
  bodyChildren: readonly XmlElement[],
  spans: readonly DocxRawBodySpan[]
): readonly DocxRawBodySpan[] => {
  if (spans.length <= 1) return spans;

  const openBookmarks = new Set<string>();
  const openComments = new Set<string>();
  const openMoveFrom = new Set<string>();
  const openMoveTo = new Set<string>();
  const openPerms = new Set<string>();
  let fieldDepth = 0;

  const openAfterChild = new Array<boolean>(bodyChildren.length).fill(false);

  for (let childIdx = 0; childIdx < bodyChildren.length; childIdx += 1) {
    const child = bodyChildren[childIdx];

    for (const el of xmlElements(child)) {
      if (isWordElement(el, 'bookmarkStart')) {
        const id = wordAttr(el, 'id');
        const name = wordAttr(el, 'name') ?? '';

        if (id && !name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
          openBookmarks.add(id);
        }
      } else if (isWordElement(el, 'bookmarkEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openBookmarks.delete(id);
      } else if (isWordElement(el, 'commentRangeStart')) {
        const id = wordAttr(el, 'id');

        if (id) openComments.add(id);
      } else if (isWordElement(el, 'commentRangeEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openComments.delete(id);
      } else if (isWordElement(el, 'moveFromRangeStart')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveFrom.add(id);
      } else if (isWordElement(el, 'moveFromRangeEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveFrom.delete(id);
      } else if (isWordElement(el, 'moveToRangeStart')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveTo.add(id);
      } else if (isWordElement(el, 'moveToRangeEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveTo.delete(id);
      } else if (isWordElement(el, 'permStart')) {
        const id = wordAttr(el, 'id');

        if (id) openPerms.add(id);
      } else if (isWordElement(el, 'permEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openPerms.delete(id);
      } else if (isWordElement(el, 'fldChar')) {
        const type = wordAttr(el, 'fldCharType');

        if (type === 'begin') fieldDepth += 1;
        else if (type === 'end' && fieldDepth > 0) fieldDepth -= 1;
      }
    }

    openAfterChild[childIdx] =
      openBookmarks.size > 0 ||
      openComments.size > 0 ||
      openMoveFrom.size > 0 ||
      openMoveTo.size > 0 ||
      openPerms.size > 0 ||
      fieldDepth > 0;
  }

  const merged: DocxRawBodySpan[] = [];

  for (const span of spans) {
    const prev = merged.at(-1);

    if (
      prev &&
      prev.xmlEnd > 0 &&
      prev.xmlEnd <= bodyChildren.length &&
      openAfterChild[prev.xmlEnd - 1]
    ) {
      merged[merged.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, span.blockEnd),
        blockStart: Math.min(prev.blockStart, span.blockStart),
        xmlEnd: Math.max(prev.xmlEnd, span.xmlEnd),
        xmlStart: Math.min(prev.xmlStart, span.xmlStart),
      });
    } else {
      merged.push(span);
    }
  }

  return Object.freeze(merged);
};

const OPAQUE_WORD_ELEMENTS = new Set([
  'customXml',
  'drawing',
  'endnoteReference',
  'fldChar',
  'fldSimple',
  'object',
  'pict',
  'sdt',
  'smartTag',
  'sym',
  'txbxContent',
]);

const REVISION_WORD_ELEMENTS = new Set([
  'del',
  'delInstrText',
  'delText',
  'ins',
  'moveFrom',
  'moveFromRangeEnd',
  'moveFromRangeStart',
  'moveTo',
  'moveToRangeEnd',
  'moveToRangeStart',
]);

const COMMENT_WORD_ELEMENTS = new Set([
  'commentRangeEnd',
  'commentRangeStart',
  'commentReference',
]);

export const inspectXmlSlice = (
  elements: readonly XmlElement[],
  hiddenStyles: DocxHiddenStyleInfo
): Readonly<{
  bookmarkIds: readonly string[];
  bookmarkNames: readonly string[];
  endnoteIds: readonly string[];
  footnoteIds: readonly string[];
  hasComments: boolean;
  hasHiddenText: boolean;
  hasOpaqueContent: boolean;
  hasRevisions: boolean;
  relIds: readonly string[];
  trailingSectPrXml: string | null;
}> => {
  const bookmarkIds = new Set<string>();
  const bookmarkNames = new Set<string>();
  const endnoteIds = new Set<string>();
  const footnoteIds = new Set<string>();
  const relIds = new Set<string>();
  let hasComments = false;
  let hasHiddenText = false;
  let hasOpaqueContent = false;
  let hasRevisions = false;
  let trailingSectPrXml: string | null = null;

  for (const root of elements) {
    if (elementHasHiddenText(root, hiddenStyles)) {
      hasHiddenText = true;
    }
    if (isWordElement(root, 'p')) {
      const pPr = wordChild(root, 'pPr');
      const sectPr = wordChild(pPr, 'sectPr');

      if (sectPr) {
        trailingSectPrXml = serializeXmlTree({ root: sectPr }, false);
      }
    }

    for (const el of xmlElements(root)) {
      for (const attr of el.attributes) {
        if (isRelationshipNamespace(attr.uri) && attr.value) {
          relIds.add(attr.value);
        }
      }

      if (el.local === 'AlternateContent') {
        hasOpaqueContent = true;
      }

      if (!isWordElement(el, el.local)) continue;

      if (REVISION_WORD_ELEMENTS.has(el.local) || el.local.endsWith('Change')) {
        hasRevisions = true;
      }
      if (COMMENT_WORD_ELEMENTS.has(el.local)) {
        hasComments = true;
      }
      if (OPAQUE_WORD_ELEMENTS.has(el.local)) {
        hasOpaqueContent = true;
      }
      if (
        (el.local === 'vanish' || el.local === 'webHidden') &&
        !isToggleDisabled(wordAttr(el, 'val'))
      ) {
        hasHiddenText = true;
      }
      if (el.local === 'bookmarkStart') {
        const id = wordAttr(el, 'id');
        const name = wordAttr(el, 'name') ?? '';

        if (id && !name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
          bookmarkIds.add(id);
          if (name) bookmarkNames.add(name);
        }
      } else if (el.local === 'endnoteReference') {
        const id = wordAttr(el, 'id');

        if (id) endnoteIds.add(id);
      } else if (el.local === 'footnoteReference') {
        const id = wordAttr(el, 'id');

        if (id) footnoteIds.add(id);
      }
    }
  }

  return Object.freeze({
    bookmarkIds: Object.freeze([...bookmarkIds]),
    bookmarkNames: Object.freeze([...bookmarkNames]),
    endnoteIds: Object.freeze([...endnoteIds]),
    footnoteIds: Object.freeze([...footnoteIds]),
    hasComments,
    hasHiddenText,
    hasOpaqueContent,
    hasRevisions,
    relIds: Object.freeze([...relIds]),
    trailingSectPrXml,
  });
};

export const scanPackageIds = (
  pkg: BoundedDocxPackage
): Readonly<{
  maxIds: DocxSourceMaxIds;
  revisionAuthors: readonly string[];
}> => {
  let abstractNumId = 0;
  let bookmarkId = 0;
  let commentId = 0;
  let docPrId = 0;
  let footnoteId = 0;
  let numId = 0;
  let revisionId = 0;
  const revisionAuthors = new Set<string>();

  for (const [partName, bytes] of pkg.entries) {
    if (!partName.toLowerCase().endsWith('.xml')) continue;
    if (partName === '[Content_Types].xml') continue;
    let doc: ReturnType<typeof parseXmlTree>;

    try {
      doc = parseXmlTree(decodeXml(bytes));
    } catch {
      continue;
    }
    for (const el of xmlElements(doc)) {
      if (el.local === 'docPr' || el.local === 'cNvPr') {
        const id = parseNonNegativeInt(
          el.attributes.find((attr) => attr.local === 'id')?.value
        );

        if (id !== null && id > docPrId) docPrId = id;
        continue;
      }
      if (!isWordElement(el, el.local)) continue;
      if (el.local === 'bookmarkStart' || el.local === 'bookmarkEnd') {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > bookmarkId) bookmarkId = id;
      } else if (
        el.local === 'comment' ||
        el.local === 'commentRangeStart' ||
        el.local === 'commentRangeEnd' ||
        el.local === 'commentReference'
      ) {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > commentId) commentId = id;
      } else if (el.local === 'footnote' || el.local === 'footnoteReference') {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > footnoteId) footnoteId = id;
      } else if (el.local === 'abstractNum') {
        const id = parseNonNegativeInt(wordAttr(el, 'abstractNumId'));

        if (id !== null && id > abstractNumId) abstractNumId = id;
      } else if (el.local === 'num' || el.local === 'numId') {
        const id = parseNonNegativeInt(
          wordAttr(el, 'numId') ?? wordAttr(el, 'val')
        );

        if (id !== null && id > numId) numId = id;
      } else if (
        REVISION_WORD_ELEMENTS.has(el.local) ||
        el.local.endsWith('Change')
      ) {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > revisionId) revisionId = id;
        const author = wordAttr(el, 'author');

        if (author) revisionAuthors.add(author);
      }
    }
  }

  return Object.freeze({
    maxIds: Object.freeze({
      abstractNumId,
      bookmarkId,
      commentId,
      docPrId,
      footnoteId,
      numId,
      revisionId,
    }),
    revisionAuthors: Object.freeze([...revisionAuthors]),
  });
};

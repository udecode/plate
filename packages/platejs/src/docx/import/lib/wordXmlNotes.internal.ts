import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import { drawsParagraphProperties } from './wordStyleClassify.internal';

const INVISIBLE_STORY_MARKERS = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'proofErr',
]);

const NOTE_SEPARATORS = new Set(['continuationSeparator', 'separator']);

export const isEmptyXmlStory = (
  story: XmlElement,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean =>
  xmlChildElements(story).every((paragraph) => {
    if (!isWordElement(paragraph, 'p')) return false;
    const pPr = wordChild(paragraph, 'pPr');
    const styleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');

    if (drawsParagraphProperties(pPr) || mayParagraphDraw(styleId)) {
      return false;
    }

    return xmlChildElements(paragraph).every((child) => {
      if (!isWordElement(child)) return false;
      if (child.local === 'pPr' || INVISIBLE_STORY_MARKERS.has(child.local)) {
        return true;
      }
      if (child.local === 'r') {
        return xmlChildElements(child).every(
          (runChild) =>
            isWordElement(runChild, 'rPr') ||
            (isWordElement(runChild, 't') &&
              runChild.children.every(
                (n) => n.kind === 'text' && n.value === ''
              ))
        );
      }

      return false;
    });
  });

export const xmlPartHoldsNotes = (
  partDoc: XmlDocument,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean =>
  xmlChildElements(partDoc.root).some((element) => {
    if (
      !isWordElement(element, 'footnote') &&
      !isWordElement(element, 'endnote')
    ) {
      return false;
    }
    const type = wordAttr(element, 'type');

    if (type && NOTE_SEPARATORS.has(type)) return false;

    return (
      type !== 'continuationNotice' ||
      !isEmptyXmlStory(element, mayParagraphDraw)
    );
  });

export const findXmlNoteElements = (
  partDoc: XmlDocument,
  kind: 'endnote' | 'footnote'
): ReadonlyArray<Readonly<{ element: XmlElement; id: string }>> => {
  const notes: Array<Readonly<{ element: XmlElement; id: string }>> = [];

  for (const element of xmlChildElements(partDoc.root)) {
    if (!isWordElement(element, kind)) continue;
    const type = wordAttr(element, 'type');

    if (type && (NOTE_SEPARATORS.has(type) || type === 'continuationNotice')) {
      continue;
    }
    const id = wordAttr(element, 'id');

    if (id !== undefined) notes.push({ element, id });
  }

  return notes;
};

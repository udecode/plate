import { isDOMText } from '../../dom';
import {
  closestShadowAware,
  getPliteTextHostStrings,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowInsertTarget,
  resolveDOMTextFlowOffset,
} from '../../dom/internal';
import { containsShadowAware, isDOMHTMLElement } from '../../dom/utils/dom';
import { getNativeTextInsertDelta } from './native-text-input-delta';

export const applyTextInsert = (
  text: string,
  insert: {
    offset: number;
    text: string;
  }
) => text.slice(0, insert.offset) + insert.text + text.slice(insert.offset);

export const getDOMTextRepairInsert = ({
  inputText,
  preferCapturedInsert,
  selectionOffset,
  editorText,
  targetInsert,
  textHostText,
}: {
  inputText: string;
  preferCapturedInsert?: boolean;
  selectionOffset: number;
  editorText: string;
  targetInsert?: {
    offset: number;
    text: string;
  };
  textHostText: string;
}) => {
  const clampedTargetInsert = targetInsert
    ? {
        offset: Math.max(0, Math.min(editorText.length, targetInsert.offset)),
        text: targetInsert.text,
      }
    : null;

  if (clampedTargetInsert && preferCapturedInsert) {
    return clampedTargetInsert;
  }

  const insert = getNativeTextInsertDelta({
    inputText,
    selectionOffset,
    editorText,
    textHostText,
  });

  if (applyTextInsert(editorText, insert) === textHostText) {
    return insert;
  }

  if (clampedTargetInsert) {
    return clampedTargetInsert;
  }

  return insert;
};

export const getTextHostSelectionOffset = ({
  anchorNode,
  anchorOffset,
  textHost,
}: {
  anchorNode: Node | null;
  anchorOffset: number | null;
  textHost: Element;
}) => {
  if (anchorOffset == null || !anchorNode) {
    return null;
  }
  const flowEntry = resolveDOMTextFlowEntry(anchorNode, anchorOffset);

  if (flowEntry) return flowEntry.offset;

  const textFlowOffset = isDOMHTMLElement(textHost)
    ? resolveDOMTextFlowOffset(textHost, anchorNode, anchorOffset)
    : null;

  if (textFlowOffset != null) return textFlowOffset;

  const strings = getPliteTextHostStrings(textHost);
  let offset = 0;

  for (const string of strings) {
    const textNode = Array.from(string.childNodes).find(isDOMText);
    const lengthAttribute = string.getAttribute('data-editor-length');
    const length =
      lengthAttribute == null
        ? (textNode?.textContent?.length ?? string.textContent?.length ?? 0)
        : Number.parseInt(lengthAttribute, 10);
    const safeLength = Number.isFinite(length) ? length : 0;

    if (anchorNode === textNode || containsShadowAware(string, anchorNode)) {
      return offset + Math.max(0, Math.min(anchorOffset, safeLength));
    }

    offset += safeLength;
  }

  return null;
};

export const resolveTextHostInsertOffset = ({
  anchorNode,
  anchorOffset,
  insertedText,
  textHost,
}: {
  anchorNode: Node | null;
  anchorOffset: number | null;
  insertedText: string;
  textHost: Element;
}): number | null => {
  if (anchorOffset == null || !anchorNode) {
    return null;
  }

  if (isDOMHTMLElement(textHost)) {
    const flowInsertTarget = resolveDOMTextFlowInsertTarget(
      textHost,
      anchorNode,
      anchorOffset,
      insertedText
    );

    if (flowInsertTarget) {
      return flowInsertTarget.insertOffset;
    }

    const preInsertOffset = Math.max(0, anchorOffset - insertedText.length);
    const flowEntry = resolveDOMTextFlowEntry(anchorNode, preInsertOffset);

    if (flowEntry) {
      return flowEntry.offset;
    }

    const textFlowOffset = resolveDOMTextFlowOffset(
      textHost,
      anchorNode,
      preInsertOffset
    );

    if (textFlowOffset != null) {
      return textFlowOffset;
    }
  }

  const strings = getPliteTextHostStrings(textHost);
  let offset = 0;

  for (const string of strings) {
    const textNode = Array.from(string.childNodes).find(isDOMText);
    const lengthAttribute = string.getAttribute('data-editor-length');
    const length =
      lengthAttribute == null
        ? (textNode?.textContent?.length ?? string.textContent?.length ?? 0)
        : Number.parseInt(lengthAttribute, 10);
    const safeLength = Number.isFinite(length) ? length : 0;

    if (anchorNode === textNode || containsShadowAware(string, anchorNode)) {
      let localOffset = anchorOffset;
      if (isDOMText(anchorNode) && anchorNode.parentNode === string) {
        for (const child of string.childNodes) {
          if (child === anchorNode) break;
          if (isDOMText(child)) {
            localOffset += child.nodeValue?.length ?? 0;
          }
        }
      }

      return (
        offset +
        Math.max(0, Math.min(localOffset - insertedText.length, safeLength))
      );
    }

    offset += safeLength;
  }

  return null;
};

export const isInsideVirtualizedDOM = (element: Element) =>
  !!closestShadowAware(
    element,
    [
      '[data-editor-virtualized-row="true"]',
      '[data-editor-virtualized-viewport="true"]',
    ].join(',')
  );

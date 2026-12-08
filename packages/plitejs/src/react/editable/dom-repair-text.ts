import { isDOMElement, isDOMText } from '../../dom';
import {
  closestShadowAware,
  getPliteTextHostStrings,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowInsertTarget,
  resolveDOMTextFlowOffset,
} from '../../dom/internal';
import { containsShadowAware, isDOMHTMLElement } from '../../dom/utils/dom';
import { getNativeTextInsertDelta } from './native-text-input-delta';

const readDOMNodeVisibleTextLength = (node: Node) =>
  (node.textContent ?? '').replaceAll('\uFEFF', '').length;

const readDOMLocalOffsetInContainer = (
  container: Element,
  anchorNode: Node,
  anchorOffset: number
) => {
  let localOffset = 0;

  if (isDOMText(anchorNode)) {
    localOffset = anchorOffset;
  } else if (isDOMElement(anchorNode)) {
    const childLimit = Math.max(
      0,
      Math.min(anchorOffset, anchorNode.childNodes.length)
    );
    for (let index = 0; index < childLimit; index++) {
      localOffset += readDOMNodeVisibleTextLength(anchorNode.childNodes[index]);
    }
  }

  let current: Node | null = anchorNode;
  while (current && current !== container) {
    let sibling = current.previousSibling;
    while (sibling) {
      localOffset += readDOMNodeVisibleTextLength(sibling);
      sibling = sibling.previousSibling;
    }
    current =
      current.parentNode ??
      (current.nodeType === 11 && 'host' in current
        ? (current as ShadowRoot).host
        : null);
  }

  return localOffset;
};

const readStringLogicalLength = (string: Element) => {
  const lengthAttribute = string.getAttribute('data-editor-length');
  const length =
    lengthAttribute == null
      ? readDOMNodeVisibleTextLength(string)
      : Number.parseInt(lengthAttribute, 10);

  return Number.isFinite(length) ? length : 0;
};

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
    const safeLength = readStringLogicalLength(string);

    if (containsShadowAware(string, anchorNode)) {
      const localOffset = readDOMLocalOffsetInContainer(
        string,
        anchorNode,
        anchorOffset
      );

      return offset + Math.max(0, Math.min(localOffset, safeLength));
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

  if (isDOMHTMLElement(textHost) && isDOMText(anchorNode)) {
    const flowInsertTarget = resolveDOMTextFlowInsertTarget(
      textHost,
      anchorNode,
      anchorOffset,
      insertedText
    );

    if (flowInsertTarget) {
      return flowInsertTarget.insertOffset;
    }

    const stringParent = anchorNode.parentElement
      ? closestShadowAware(
          anchorNode.parentElement,
          '[data-editor-string], [data-editor-zero-width]'
        )
      : null;

    if (!stringParent) {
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
  }

  const strings = getPliteTextHostStrings(textHost);
  let offset = 0;

  for (const string of strings) {
    const safeLength = readStringLogicalLength(string);

    if (containsShadowAware(string, anchorNode)) {
      const localOffset = readDOMLocalOffsetInContainer(
        string,
        anchorNode,
        anchorOffset
      );

      return (
        offset +
        Math.max(0, Math.min(localOffset - insertedText.length, safeLength))
      );
    }

    offset += safeLength;
  }

  if (containsShadowAware(textHost, anchorNode)) {
    const hostLocalOffset = readDOMLocalOffsetInContainer(
      textHost,
      anchorNode,
      anchorOffset
    );

    return Math.max(0, hostLocalOffset - insertedText.length);
  }

  return null;
};

export const isInsideVirtualizedDOM = (element: Element) =>
  !!closestShadowAware(element, '[data-editor-virtualized="true"]');

export const findVirtualizedTopLevelRow = (
  element: Element | null | undefined
): Element | null => {
  if (!element) return null;
  const virtualizedRoot = closestShadowAware(
    element,
    '[data-editor-virtualized="true"]'
  );

  if (!virtualizedRoot || element === virtualizedRoot) return null;

  let current: Element | null = element;

  while (current && current.parentElement !== virtualizedRoot) {
    current = current.parentElement;
  }

  return current?.parentElement === virtualizedRoot ? current : null;
};

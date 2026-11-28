import { getSelection } from '../../dom';
import { isGeckoDOMHost } from '../../dom/internal';
import {
  readEditableDOMSelectionPoints,
  writeEditableDOMSelection,
} from '../../dom/plugin/dom-root-runtime';
import { containsShadowAware } from '../../dom/utils/dom';
import {
  type DOMSelectionPoints,
  readDOMSelectionRange,
} from '../../dom/utils/selection-writes';

const readExpandedSelectionPointsInTarget = (
  target: HTMLElement
): DOMSelectionPoints | null => {
  const rootNode = target.getRootNode() as Document | ShadowRoot;
  const selection = getSelection(rootNode);

  if (!selection) {
    return null;
  }

  const inShadowRoot = rootNode.nodeType === rootNode.DOCUMENT_FRAGMENT_NODE;

  if (!inShadowRoot && (selection.rangeCount === 0 || selection.isCollapsed)) {
    return null;
  }

  const points: DOMSelectionPoints | null = inShadowRoot
    ? readEditableDOMSelectionPoints(target, selection)
    : selection.anchorNode && selection.focusNode
      ? {
          anchor: [selection.anchorNode, selection.anchorOffset],
          focus: [selection.focusNode, selection.focusOffset],
        }
      : null;

  if (
    !points ||
    (points.anchor[0] === points.focus[0] &&
      points.anchor[1] === points.focus[1])
  ) {
    return null;
  }

  if (
    !containsShadowAware(target, points.anchor[0]) ||
    !containsShadowAware(target, points.focus[0])
  ) {
    return null;
  }

  return points;
};

export const hasExpandedDOMSelectionInTarget = (target: HTMLElement) =>
  readExpandedSelectionPointsInTarget(target) !== null;

export const getExpandedDOMSelectionInTarget = (
  target: HTMLElement
): DOMSelectionPoints | null => readExpandedSelectionPointsInTarget(target);

export const restoreDOMSelectionInTarget = (
  target: HTMLElement,
  points: DOMSelectionPoints
) => {
  if (
    !containsShadowAware(target, points.anchor[0]) ||
    !containsShadowAware(target, points.focus[0])
  ) {
    return false;
  }

  const rootNode = target.getRootNode() as Document | ShadowRoot;

  if (!getSelection(rootNode)) {
    return false;
  }

  return writeEditableDOMSelection(target, points);
};

export const isPointInsideDOMSelection = ({
  clientX,
  clientY,
  target,
}: {
  clientX: number;
  clientY: number;
  target: HTMLElement;
}) => {
  const rootNode = target.getRootNode() as Document | ShadowRoot;
  const selection = getSelection(rootNode);

  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }

  for (let index = 0; index < selection.rangeCount; index++) {
    const range = readDOMSelectionRange(selection, index);

    for (const rect of Array.from(range.getClientRects())) {
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        return true;
      }
    }
  }

  return false;
};

export const needsMouseUpDOMSelectionReplay = (target: HTMLElement) =>
  isGeckoDOMHost(target);

export const shouldReplayMouseUpDOMSelection = ({
  hasExpandedDOMRange,
  isFirefox,
  nativeSelectedTextClick,
  pointerMoved,
}: {
  hasExpandedDOMRange: boolean;
  isFirefox: boolean;
  nativeSelectedTextClick: boolean;
  pointerMoved: boolean;
}) =>
  hasExpandedDOMRange && isFirefox && pointerMoved && !nativeSelectedTextClick;

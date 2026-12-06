import { containsShadowAware, getSelection } from '../utils/dom';
import { readShadowAwareDOMSelectionPoints } from '../utils/selection-writes';
import type { ViewportRect } from './dom-geometry';

type WritingModeValue =
  | 'horizontal-tb'
  | 'sideways-lr'
  | 'sideways-rl'
  | 'vertical-lr'
  | 'vertical-rl';

type WritingAxis = 'x' | 'y';

export type WritingAxes = Readonly<{
  blockAxis: WritingAxis;
  blockForwardSign: -1 | 1;
  direction: 'ltr' | 'rtl';
  inlineAxis: WritingAxis;
  inlineForwardSign: -1 | 1;
  isVertical: boolean;
  writingMode: WritingModeValue;
}>;

export type WritingRectLike = Pick<
  ViewportRect,
  'bottom' | 'height' | 'left' | 'right' | 'top' | 'width'
>;

export type PhysicalArrowKey =
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'ArrowUp';

export type ArrowAxisMotion = Readonly<{
  forward: boolean;
  kind: 'block' | 'inline';
  physicalSign: -1 | 1;
}>;

const HORIZONTAL_LTR_AXES: WritingAxes = Object.freeze({
  blockAxis: 'y',
  blockForwardSign: 1,
  direction: 'ltr',
  inlineAxis: 'x',
  inlineForwardSign: 1,
  isVertical: false,
  writingMode: 'horizontal-tb',
});

const normalizeWritingMode = (raw: string | undefined): WritingModeValue => {
  switch (raw) {
    case 'vertical-rl':
    case 'tb-rl': {
      return 'vertical-rl';
    }
    case 'vertical-lr':
    case 'tb-lr': {
      return 'vertical-lr';
    }
    case 'sideways-rl': {
      return 'sideways-rl';
    }
    case 'sideways-lr': {
      return 'sideways-lr';
    }
    default: {
      return 'horizontal-tb';
    }
  }
};

const createWritingAxes = (
  rawWritingMode: string | undefined,
  rawDirection: string | undefined,
  rawTextOrientation?: string
): WritingAxes => {
  const writingMode = normalizeWritingMode(rawWritingMode);
  const declaredRtl = rawDirection === 'rtl';
  // CSS Writing Modes L4 §5.1: `text-orientation: upright` only applies to
  // `vertical-rl` and `vertical-lr` (never `sideways-*`) and forces used direction to LTR.
  const usedRtl =
    rawTextOrientation === 'upright' &&
    (writingMode === 'vertical-rl' || writingMode === 'vertical-lr')
      ? false
      : declaredRtl;
  const direction: 'ltr' | 'rtl' = usedRtl ? 'rtl' : 'ltr';

  if (writingMode === 'horizontal-tb') {
    if (!usedRtl) return HORIZONTAL_LTR_AXES;

    return Object.freeze({
      blockAxis: 'y',
      blockForwardSign: 1,
      direction: 'rtl',
      inlineAxis: 'x',
      inlineForwardSign: -1,
      isVertical: false,
      writingMode,
    });
  }

  const blockForwardSign: -1 | 1 =
    writingMode === 'vertical-rl' || writingMode === 'sideways-rl' ? -1 : 1;
  // CSS Writing Modes L4 §6.4: `sideways-lr` inline LTR runs bottom-to-top (-y).
  const inlineForwardSign: -1 | 1 =
    writingMode === 'sideways-lr' ? (usedRtl ? 1 : -1) : usedRtl ? -1 : 1;

  return Object.freeze({
    blockAxis: 'x',
    blockForwardSign,
    direction,
    inlineAxis: 'y',
    inlineForwardSign,
    isVertical: true,
    writingMode,
  });
};

export const readWritingAxes = (
  element: Element | null | undefined
): WritingAxes => {
  const view = element?.ownerDocument?.defaultView;

  if (!element || !view || typeof view.getComputedStyle !== 'function') {
    return HORIZONTAL_LTR_AXES;
  }

  const style = view.getComputedStyle(element);
  let { writingMode } = style;
  let { direction } = style;
  let { textOrientation } = style;

  if (!writingMode) {
    for (
      let current: Element | null = element.parentElement;
      current && !writingMode;
      current = current.parentElement
    ) {
      const {
        direction: parentDirection,
        textOrientation: parentTextOrientation,
        writingMode: parentWritingMode,
      } = view.getComputedStyle(current);

      if (parentWritingMode) writingMode = parentWritingMode;
      if (!direction && parentDirection) {
        direction = parentDirection;
      }
      if (!textOrientation && parentTextOrientation) {
        textOrientation = parentTextOrientation;
      }
    }
  }

  return createWritingAxes(writingMode, direction, textOrientation);
};

export const resolveWritingAxesInRoot = (
  root: Element | null | undefined
): WritingAxes => {
  if (!root) return HORIZONTAL_LTR_AXES;
  const rootNode = root.getRootNode() as Document | ShadowRoot;
  const domSelection = getSelection(rootNode);
  const focusNode =
    readShadowAwareDOMSelectionPoints(root, domSelection)?.focus[0] ?? null;

  if (focusNode && containsShadowAware(root, focusNode)) {
    const focusEl =
      focusNode.nodeType === 1
        ? (focusNode as Element)
        : focusNode.parentElement;

    if (focusEl) {
      return readWritingAxes(focusEl);
    }
  }

  return readWritingAxes(root);
};

export const isPhysicalArrowKey = (key: string): key is PhysicalArrowKey =>
  key === 'ArrowLeft' ||
  key === 'ArrowRight' ||
  key === 'ArrowUp' ||
  key === 'ArrowDown';

export const classifyPhysicalArrowKey = (
  key: PhysicalArrowKey,
  axes: WritingAxes
): ArrowAxisMotion => {
  const keyAxis: WritingAxis =
    key === 'ArrowLeft' || key === 'ArrowRight' ? 'x' : 'y';
  const physicalSign: -1 | 1 =
    key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;

  if (keyAxis === axes.inlineAxis) {
    return {
      forward: physicalSign * axes.inlineForwardSign > 0,
      kind: 'inline',
      physicalSign,
    };
  }

  return {
    forward: physicalSign * axes.blockForwardSign > 0,
    kind: 'block',
    physicalSign,
  };
};

export const rectInlineStart = (
  rect: WritingRectLike,
  axes: WritingAxes
): number => (axes.inlineAxis === 'x' ? rect.left : rect.top);

export const rectInlineEnd = (
  rect: WritingRectLike,
  axes: WritingAxes
): number => (axes.inlineAxis === 'x' ? rect.right : rect.bottom);

export const rectBlockStart = (
  rect: WritingRectLike,
  axes: WritingAxes
): number => (axes.blockAxis === 'y' ? rect.top : rect.left);

export const rectBlockEnd = (
  rect: WritingRectLike,
  axes: WritingAxes
): number => (axes.blockAxis === 'y' ? rect.bottom : rect.right);

export const rectBlockSize = (
  rect: WritingRectLike,
  axes: WritingAxes
): number => (axes.blockAxis === 'y' ? rect.height : rect.width);

export const rectBlockOverlap = (
  left: WritingRectLike,
  right: WritingRectLike,
  axes: WritingAxes
): number =>
  Math.min(rectBlockEnd(left, axes), rectBlockEnd(right, axes)) -
  Math.max(rectBlockStart(left, axes), rectBlockStart(right, axes));

export const rectInlineDistance = (
  rect: WritingRectLike,
  coord: number,
  axes: WritingAxes
): number => {
  const start = rectInlineStart(rect, axes);
  const end = rectInlineEnd(rect, axes);

  return coord < start ? start - coord : coord > end ? coord - end : 0;
};

export const isRectOnSameVisualLine = (
  rect: WritingRectLike,
  line: WritingRectLike,
  axes: WritingAxes
): boolean => {
  const rectSize = rectBlockSize(rect, axes);
  const lineSize = rectBlockSize(line, axes);

  if (rectSize === 0 && lineSize === 0) {
    return rectBlockStart(rect, axes) === rectBlockStart(line, axes);
  }

  return rectBlockOverlap(rect, line, axes) > Math.min(rectSize, lineSize) / 2;
};

export const compareVisualRects = (
  left: WritingRectLike,
  right: WritingRectLike,
  axes: WritingAxes
): number => {
  const blockDiff =
    (rectBlockStart(left, axes) - rectBlockStart(right, axes)) *
    axes.blockForwardSign;

  if (blockDiff !== 0) return blockDiff;

  return (
    (rectInlineStart(left, axes) - rectInlineStart(right, axes)) *
    axes.inlineForwardSign
  );
};

export const makeAxisCoordinates = (
  inlineCoord: number,
  blockCoord: number,
  axes: WritingAxes
): Readonly<{ x: number; y: number }> =>
  axes.inlineAxis === 'x'
    ? { x: inlineCoord, y: blockCoord }
    : { x: blockCoord, y: inlineCoord };

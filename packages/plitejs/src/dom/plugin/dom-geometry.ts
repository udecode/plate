import { failInvariant } from '../../internal/fail-invariant';
import { isDOMHTMLElement, isDOMText } from '../utils/dom';
import { resolveDOMTextFlowStringOffset } from './dom-text-flow-index';
import {
  compareVisualRects,
  isRectOnSameVisualLine,
  makeAxisCoordinates,
  readWritingAxes,
  rectBlockOverlap,
  rectBlockSize,
  rectBlockStart,
  rectInlineDistance,
  rectInlineEnd,
  rectInlineStart,
  type WritingAxes,
} from './writing-mode';

const CSS_BREAK_WHITESPACE_PATTERN = /^[\t\n\f\r ]+$/;
const BLOCK_EDGE_HIT_SLOP = 16;
const STRING_EDGE_HIT_SLOP = 3;
const VISUAL_LINE_TOLERANCE = 2;
const VERTICAL_NAVIGATION_CARET_WIDTH = 1;

type DOMGeometryAssociation = 'backward' | 'forward';

export type DOMGeometryPoint = readonly [globalThis.Node, number];

/** An immutable rectangle in viewport coordinates. */
export type ViewportRect = Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
  x: number;
  y: number;
}>;

type RectLike = Readonly<{
  bottom: number;
  height: number;
  left: number;
  right: number;
  top: number;
  width: number;
}>;

export const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect =>
  Object.freeze({
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
    x: left,
    y: top,
  });

const PLITE_STRING_PRESS_REACH_PX = 16;

export type PliteStringCoordinatePlacement = {
  edge: 'end' | 'start';
  offset?: number;
  rect: DOMRect;
  source: 'root-edge' | 'string-edge' | 'string-offset';
  string: HTMLElement;
} | null;

type PliteStringRectCandidate = {
  rect: DOMRect;
  string: HTMLElement;
  verticalCenterDistance: number;
  verticalDistance: number;
};

const getRectVerticalDistance = (rect: DOMRect, y: number) =>
  y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;

const getRectVerticalCenterDistance = (rect: DOMRect, y: number) =>
  Math.abs(rect.top + rect.height / 2 - y);

const getRectHorizontalDistance = (rect: DOMRect, x: number) =>
  x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;

const getRectOverlap = (
  left: { bottom: number; top: number },
  right: { bottom: number; top: number }
) => Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);

export const isOnVisualRow = (
  rect: Pick<
    RectLike,
    'bottom' | 'height' | 'left' | 'right' | 'top' | 'width'
  >,
  row: Pick<RectLike, 'bottom' | 'height' | 'left' | 'right' | 'top' | 'width'>,
  axes?: WritingAxes
) => {
  if (axes?.isVertical) {
    return isRectOnSameVisualLine(rect, row, axes);
  }
  if (rect.height === 0 && row.height === 0) {
    return rect.top === row.top;
  }

  return getRectOverlap(rect, row) > Math.min(rect.height, row.height) / 2;
};

type VisualLineGroup<T> = {
  bottom: number;
  height: number;
  items: T[];
  left: number;
  right: number;
  top: number;
  width: number;
};

const groupVisualLines = <T>(
  items: readonly T[],
  getRect: (item: T) => RectLike,
  matchesLine: (rect: RectLike, group: VisualLineGroup<T>) => boolean,
  axes?: WritingAxes
): Array<VisualLineGroup<T>> => {
  const lines: Array<VisualLineGroup<T>> = [];

  for (const item of [...items].sort((left, right) => {
    const leftRect = getRect(left);
    const rightRect = getRect(right);

    return axes?.isVertical
      ? compareVisualRects(leftRect, rightRect, axes)
      : leftRect.top - rightRect.top || leftRect.left - rightRect.left;
  })) {
    const rect = getRect(item);
    const line = lines.find((group) => matchesLine(rect, group));

    if (!line) {
      lines.push({
        bottom: rect.bottom,
        height: rect.height,
        items: [item],
        left: rect.left,
        right: rect.right,
        top: rect.top,
        width: rect.width,
      });
      continue;
    }

    line.bottom = Math.max(line.bottom, rect.bottom);
    line.items.push(item);
    line.left = Math.min(line.left, rect.left);
    line.right = Math.max(line.right, rect.right);
    line.top = Math.min(line.top, rect.top);
    line.height = line.bottom - line.top;
    line.width = line.right - line.left;
  }

  return lines;
};

const hasStackedHorizontalOverlap = (
  rect: RectLike,
  line: VisualLineGroup<PliteStringRectCandidate>
) =>
  line.items.some(
    (existing) =>
      getRectOverlap(rect, existing.rect) <= 0 &&
      Math.min(rect.right, existing.rect.right) -
        Math.max(rect.left, existing.rect.left) >
        0
  );

const selectNearestPliteStringCandidate = (
  candidates: PliteStringRectCandidate[],
  { x, y }: { x: number; y: number }
): {
  candidate: PliteStringRectCandidate;
  lineHeight: number;
  lineVerticalDistance: number;
} | null => {
  const lines = groupVisualLines(
    candidates,
    (candidate) => candidate.rect,
    (rect, group) =>
      isOnVisualRow(rect, group) && !hasStackedHorizontalOverlap(rect, group)
  );

  let bestLine: {
    horizontalCenterDistance: number;
    horizontalDistance: number;
    line: VisualLineGroup<PliteStringRectCandidate>;
    verticalCenterDistance: number;
    verticalDistance: number;
  } | null = null;

  for (const line of lines) {
    const next = {
      horizontalCenterDistance: Math.abs((line.left + line.right) / 2 - x),
      horizontalDistance:
        x < line.left ? line.left - x : x > line.right ? x - line.right : 0,
      line,
      verticalCenterDistance: Math.abs((line.top + line.bottom) / 2 - y),
      verticalDistance:
        y < line.top ? line.top - y : y > line.bottom ? y - line.bottom : 0,
    };

    if (
      !bestLine ||
      next.verticalDistance < bestLine.verticalDistance ||
      (next.verticalDistance === bestLine.verticalDistance &&
        next.horizontalDistance < bestLine.horizontalDistance) ||
      (next.verticalDistance === bestLine.verticalDistance &&
        next.horizontalDistance === bestLine.horizontalDistance &&
        next.verticalCenterDistance < bestLine.verticalCenterDistance) ||
      (next.verticalDistance === bestLine.verticalDistance &&
        next.horizontalDistance === bestLine.horizontalDistance &&
        next.verticalCenterDistance === bestLine.verticalCenterDistance &&
        next.horizontalCenterDistance < bestLine.horizontalCenterDistance)
    ) {
      bestLine = next;
    }
  }

  if (!bestLine) return null;

  const candidate = [...bestLine.line.items].sort((left, right) => {
    const leftHorizontalDistance = getRectHorizontalDistance(left.rect, x);
    const rightHorizontalDistance = getRectHorizontalDistance(right.rect, x);

    if (leftHorizontalDistance !== rightHorizontalDistance) {
      return leftHorizontalDistance - rightHorizontalDistance;
    }

    if (left.verticalDistance !== right.verticalDistance) {
      return left.verticalDistance - right.verticalDistance;
    }

    if (left.verticalCenterDistance !== right.verticalCenterDistance) {
      return left.verticalCenterDistance - right.verticalCenterDistance;
    }

    return (
      Math.abs(left.rect.left + left.rect.width / 2 - x) -
      Math.abs(right.rect.left + right.rect.width / 2 - x)
    );
  })[0];

  return candidate
    ? {
        candidate,
        lineHeight: bestLine.line.height,
        lineVerticalDistance: bestLine.verticalDistance,
      }
    : null;
};

export const getVerticalNavigationCaretX = ({
  boundaryX,
  containerX,
}: {
  boundaryX: number;
  containerX: number;
}) =>
  containerX +
  Math.round(boundaryX - containerX - VERTICAL_NAVIGATION_CARET_WIDTH / 2);

const getPliteStringRects = (string: HTMLElement): DOMRect[] => {
  const clientRects = Array.from(string.getClientRects()).filter(
    (rect) => rect.width > 0 || rect.height > 0
  );

  if (clientRects.length > 0) return clientRects;

  const bounding = string.getBoundingClientRect();

  return bounding.width > 0 || bounding.height > 0 ? [bounding] : [];
};

const getPliteStringRectCandidates = ({
  event,
  strings,
}: {
  event: Pick<MouseEvent, 'clientY'>;
  strings: HTMLElement[];
}): PliteStringRectCandidate[] =>
  strings.flatMap((string) =>
    getPliteStringRects(string).map((rect) => ({
      rect,
      string,
      verticalCenterDistance: getRectVerticalCenterDistance(
        rect,
        event.clientY
      ),
      verticalDistance: getRectVerticalDistance(rect, event.clientY),
    }))
  );

const getPliteStringDirection = (string: HTMLElement) => {
  const textHost = string.closest<HTMLElement>('[data-editor-node="text"]');
  const element =
    textHost?.closest<HTMLElement>('[data-editor-node="element"]') ??
    textHost ??
    string;
  const view = string.ownerDocument.defaultView;
  const computedDirection = view?.getComputedStyle(element).direction;
  const declaredDirection =
    element.style.direction || element.getAttribute('dir');

  return computedDirection === 'rtl' ||
    (computedDirection !== 'ltr' && declaredDirection === 'rtl')
    ? 'rtl'
    : 'ltr';
};

const getLogicalEdgeFromPhysicalEdge = (
  string: HTMLElement,
  physicalEdge: 'left' | 'right'
) => {
  const direction = getPliteStringDirection(string);

  if (direction === 'rtl') {
    return physicalEdge === 'left' ? 'end' : 'start';
  }

  return physicalEdge === 'left' ? 'start' : 'end';
};

const getPhysicalEdgeFromLogicalEdge = (
  string: HTMLElement,
  logicalEdge: 'end' | 'start'
) => {
  const direction = getPliteStringDirection(string);

  if (direction === 'rtl') {
    return logicalEdge === 'start' ? 'right' : 'left';
  }

  return logicalEdge === 'start' ? 'left' : 'right';
};

export const getPliteStringLength = (string: HTMLElement) => {
  const lengthAttribute = string.getAttribute('data-editor-length');
  const length =
    lengthAttribute === null ? null : Number.parseInt(lengthAttribute, 10);

  if (length !== null && Number.isFinite(length)) {
    return length;
  }

  if (string.hasAttribute('data-editor-zero-width')) {
    return 0;
  }

  return string.textContent?.length ?? 0;
};

export const PLITE_STRING_SELECTOR =
  '[data-editor-string], [data-editor-zero-width]';

const PLITE_TEXT_SEGMENT_SELECTOR =
  '[data-editor-string], [data-editor-zero-width], [data-editor-decoration-replace]';

const DECORATION_HOST_SELECTOR =
  '[data-editor-decoration-widget], [data-editor-decoration-replace]';
const INLINE_VOID_SELECTOR =
  '[data-editor-inline="true"][data-editor-void="true"]';

const isInsideNestedDecorationHost = (
  element: Element,
  textHost: Element | null
) => {
  const parent = element.parentElement;

  if (!parent || parent === textHost) return false;
  const host = parent.closest(DECORATION_HOST_SELECTOR);

  return Boolean(host && host !== element && textHost?.contains(host));
};

const tryCollectSimpleTextHostSegments = (
  textHost: Element,
  includeReplace: boolean
): HTMLElement[] | null => {
  if (textHost.getAttribute('data-editor-node') !== 'text') return null;
  let child = textHost.firstElementChild;
  if (!child) return null;

  const segments: HTMLElement[] = [];

  while (child) {
    if (child.getAttribute('data-editor-leaf') !== 'true') {
      if (
        includeReplace &&
        child.hasAttribute('data-editor-decoration-replace') &&
        isDOMHTMLElement(child)
      ) {
        segments.push(child);
        child = child.nextElementSibling;
        continue;
      }
      return null;
    }

    if (
      child.firstElementChild === null &&
      isDOMHTMLElement(child) &&
      (child.hasAttribute('data-editor-string') ||
        child.hasAttribute('data-editor-zero-width') ||
        (includeReplace &&
          child.hasAttribute('data-editor-decoration-replace')))
    ) {
      segments.push(child);
      child = child.nextElementSibling;
      continue;
    }

    let inner: Element | null = child.firstElementChild;
    let found = false;
    for (let depth = 0; depth < 3 && inner; depth += 1) {
      if (inner.nextElementSibling !== null) return null;
      if (
        inner.hasAttribute('data-editor-string') ||
        inner.hasAttribute('data-editor-zero-width') ||
        (includeReplace && inner.hasAttribute('data-editor-decoration-replace'))
      ) {
        if (!isDOMHTMLElement(inner)) return null;
        segments.push(inner);
        found = true;
        break;
      }
      if (
        inner.hasAttribute('data-editor-node') ||
        inner.hasAttribute('data-editor-decoration-widget') ||
        inner.hasAttribute('data-editor-decoration-anchor')
      ) {
        return null;
      }
      inner = inner.firstElementChild;
    }
    if (!found) return null;
    child = child.nextElementSibling;
  }

  return segments;
};

export const getPliteTextHostStrings = (textHost: Element): HTMLElement[] => {
  if (isDOMHTMLElement(textHost) && textHost.matches(PLITE_STRING_SELECTOR)) {
    return [textHost];
  }
  const fast = tryCollectSimpleTextHostSegments(textHost, false);
  if (fast) return fast;

  const owner = textHost.closest('[data-editor-node="text"]');
  return Array.from(
    textHost.querySelectorAll<HTMLElement>(PLITE_STRING_SELECTOR)
  ).filter(
    (string) =>
      string.closest('[data-editor-node="text"]') === owner &&
      !isInsideNestedDecorationHost(string, owner)
  );
};

export const getPliteTextHostSegments = (textHost: Element): HTMLElement[] => {
  if (
    isDOMHTMLElement(textHost) &&
    textHost.matches(PLITE_TEXT_SEGMENT_SELECTOR)
  ) {
    return [textHost];
  }
  const fast = tryCollectSimpleTextHostSegments(textHost, true);
  if (fast) return fast;

  const owner = textHost.closest('[data-editor-node="text"]');
  return Array.from(
    textHost.querySelectorAll<HTMLElement>(PLITE_TEXT_SEGMENT_SELECTOR)
  ).filter(
    (segment) =>
      segment.closest('[data-editor-node="text"]') === owner &&
      !isInsideNestedDecorationHost(segment, owner)
  );
};

export const getPliteTextHostBounds = (textHost: Element) => {
  if (!textHost.firstElementChild) {
    return { end: Infinity, start: 0 };
  }

  if (textHost.getAttribute('data-editor-node') === 'text') {
    let child: Element | null = textHost.firstElementChild;
    let firstBounded: Element | null = null;
    let lastBounded: Element | null = null;
    let allSimpleLeaves = true;

    while (child) {
      if (child.getAttribute('data-editor-leaf') !== 'true') {
        allSimpleLeaves = false;
        break;
      }
      if (
        child.hasAttribute('data-editor-leaf-start') ||
        child.hasAttribute('data-editor-replace-start')
      ) {
        if (!firstBounded) firstBounded = child;
        lastBounded = child;
      }
      let inner: Element | null = child.firstElementChild;
      let resolvedInner = false;
      for (let depth = 0; depth < 3 && inner; depth += 1) {
        if (
          inner.nextElementSibling !== null ||
          inner.hasAttribute('data-editor-leaf-start') ||
          inner.hasAttribute('data-editor-replace-start') ||
          inner.hasAttribute('data-editor-node') ||
          inner.hasAttribute('data-editor-decoration-widget')
        ) {
          break;
        }
        if (
          inner.hasAttribute('data-editor-string') ||
          inner.hasAttribute('data-editor-zero-width')
        ) {
          resolvedInner = true;
          break;
        }
        inner = inner.firstElementChild;
      }
      if (child.firstElementChild && !resolvedInner) {
        allSimpleLeaves = false;
        break;
      }
      child = child.nextElementSibling;
    }

    if (allSimpleLeaves) {
      const startAttr =
        firstBounded?.getAttribute('data-editor-leaf-start') ??
        firstBounded?.getAttribute('data-editor-replace-start');
      const endAttr =
        lastBounded?.getAttribute('data-editor-leaf-end') ??
        lastBounded?.getAttribute('data-editor-replace-end');

      return {
        end: Number(endAttr ?? Infinity),
        start: Number(startAttr ?? 0),
      };
    }
  }

  const segments = [
    ...textHost.querySelectorAll(
      '[data-editor-leaf-start], [data-editor-replace-start]'
    ),
  ].filter(
    (segment) =>
      segment.closest('[data-editor-node="text"]') === textHost &&
      !isInsideNestedDecorationHost(segment, textHost)
  );
  const first = segments[0];
  const last = segments.at(-1);
  const startAttr =
    first?.getAttribute('data-editor-leaf-start') ??
    first?.getAttribute('data-editor-replace-start');
  const endAttr =
    last?.getAttribute('data-editor-leaf-end') ??
    last?.getAttribute('data-editor-replace-end');

  return {
    end: Number(endAttr ?? Infinity),
    start: Number(startAttr ?? 0),
  };
};

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const getGraphemeBoundaryOffsets = (text: string) => {
  if (graphemeSegmenter) {
    return [
      0,
      ...Array.from(
        graphemeSegmenter.segment(text),
        ({ index, segment }) => index + segment.length
      ),
    ];
  }

  let offset = 0;

  return [
    0,
    ...Array.from(text, (character) => {
      offset += character.length;

      return offset;
    }),
  ];
};

const getUsableRangeRects = (range: globalThis.Range): DOMRect[] => {
  const hasRect = (rect: DOMRect | null): rect is DOMRect =>
    !!rect && (rect.width > 0 || rect.height > 0);
  const clientRects =
    typeof range.getClientRects === 'function'
      ? Array.from(range.getClientRects()).filter(hasRect)
      : [];

  if (clientRects.length > 0) {
    return clientRects;
  }

  const boundingRect =
    typeof range.getBoundingClientRect === 'function'
      ? range.getBoundingClientRect()
      : null;

  return hasRect(boundingRect) ? [boundingRect] : [];
};

const getUsableRangeRect = (range: globalThis.Range): DOMRect | null =>
  getUsableRangeRects(range)[0] ?? null;

const getCollapsedOffsetLineRelation = ({
  offset,
  range,
  rect,
  textNode,
}: {
  offset: number;
  range: globalThis.Range;
  rect: DOMRect;
  textNode: globalThis.Node;
}): 'inside' | 'outside' | 'unavailable' => {
  range.setStart(textNode, offset);
  range.setEnd(textNode, offset);

  const collapsedRects = getUsableRangeRects(range);

  if (collapsedRects.length === 0) {
    return 'unavailable';
  }

  const y = rect.top + rect.height / 2;
  const tolerance = Math.max(2, rect.height / 4);

  return collapsedRects.every(
    (collapsedRect) => getRectVerticalDistance(collapsedRect, y) > tolerance
  )
    ? 'outside'
    : 'inside';
};

const areSegmentRectsOutsideLine = ({
  end,
  range,
  rect,
  start,
  textNode,
}: {
  end: number;
  range: globalThis.Range;
  rect: DOMRect;
  start: number;
  textNode: globalThis.Node;
}) => {
  range.setStart(textNode, start);
  range.setEnd(textNode, end);

  const segmentRects = getUsableRangeRects(range);

  if (segmentRects.length === 0) {
    return false;
  }

  const y = rect.top + rect.height / 2;
  const tolerance = Math.max(2, rect.height / 4);

  return segmentRects.every(
    (segmentRect) => getRectVerticalDistance(segmentRect, y) > tolerance
  );
};

const isNextPliteStringSegmentOutsideLine = ({
  range,
  rect,
  string,
}: {
  range: globalThis.Range;
  rect: DOMRect;
  string: HTMLElement;
}) => {
  const textHost = string.closest<HTMLElement>('[data-editor-node="text"]');
  const scope = textHost?.parentElement ?? textHost;

  if (!scope) {
    return false;
  }

  const strings = Array.from(
    scope.querySelectorAll<HTMLElement>(
      '[data-editor-string], [data-editor-zero-width]'
    )
  );
  const stringIndex = strings.indexOf(string);

  if (stringIndex === -1) {
    return false;
  }

  for (const nextString of strings.slice(stringIndex + 1)) {
    if (nextString.hasAttribute('data-editor-zero-width')) {
      continue;
    }

    const nextTextNode = Array.from(nextString.childNodes).find(
      (node) => node.nodeType === 3
    );
    const nextText = nextTextNode?.textContent ?? '';

    if (!nextTextNode || nextText.length === 0) {
      continue;
    }

    const nextOffsets = getGraphemeBoundaryOffsets(nextText);
    const nextEnd = nextOffsets[1];

    return nextEnd == null
      ? false
      : areSegmentRectsOutsideLine({
          end: nextEnd,
          range,
          rect,
          start: 0,
          textNode: nextTextNode,
        });
  }

  return false;
};

const getSegmentEndOffset = ({
  end,
  index,
  offsets,
  range,
  rect,
  segment,
  segmentRect,
  start,
  string,
  textNode,
}: {
  end: number;
  index: number;
  offsets: number[];
  range: globalThis.Range;
  rect: DOMRect;
  segment: string;
  segmentRect: DOMRect;
  start: number;
  string: HTMLElement;
  textNode: globalThis.Node;
}) => {
  const nextEnd = offsets[index + 2];
  const collapsedRelation = CSS_BREAK_WHITESPACE_PATTERN.test(segment)
    ? getCollapsedOffsetLineRelation({ offset: end, range, rect, textNode })
    : 'inside';

  return CSS_BREAK_WHITESPACE_PATTERN.test(segment) &&
    (collapsedRelation === 'outside' ||
      (nextEnd != null &&
        collapsedRelation === 'unavailable' &&
        segmentRect.width === 0 &&
        areSegmentRectsOutsideLine({
          end: nextEnd,
          range,
          rect,
          start: end,
          textNode,
        })) ||
      (nextEnd == null &&
        collapsedRelation === 'unavailable' &&
        segmentRect.width === 0 &&
        isNextPliteStringSegmentOutsideLine({ range, rect, string })))
    ? start
    : end;
};

const getGraphemeHitOffset = ({
  direction,
  end,
  rect,
  start,
  x,
}: {
  direction: 'ltr' | 'rtl';
  end: number;
  rect: RectLike;
  start: number;
  x: number;
}) => {
  const midpoint = rect.left + rect.width / 2;

  return direction === 'rtl'
    ? x <= midpoint
      ? end
      : start
    : x <= midpoint
      ? start
      : end;
};

function* getTextNodeGraphemeRects(textNode: globalThis.Node) {
  const document = textNode.ownerDocument;

  if (!document) return;

  const text = textNode.textContent ?? '';
  const offsets = getGraphemeBoundaryOffsets(text);
  const range = document.createRange();

  for (let index = 0; index < offsets.length - 1; index++) {
    const start = offsets[index];
    const end = offsets[index + 1];
    const segment = text.slice(start, end);

    range.setStart(textNode, start);
    range.setEnd(textNode, end);

    for (const rect of getUsableRangeRects(range)) {
      yield { end, index, offsets, range, rect, segment, start };
    }
  }
}

type VisualRowGraphemeCandidate = Readonly<{
  horizontalDistance: number;
  offset: number;
  onTargetLine: boolean;
  verticalCenterDistance: number;
  verticalDistance: number;
}>;

const isBetterVisualRowGraphemeCandidate = (
  candidate: VisualRowGraphemeCandidate,
  best: VisualRowGraphemeCandidate | null
): boolean =>
  !best ||
  (candidate.onTargetLine !== best.onTargetLine
    ? candidate.onTargetLine
    : candidate.onTargetLine
      ? candidate.horizontalDistance < best.horizontalDistance ||
        (candidate.horizontalDistance === best.horizontalDistance &&
          candidate.verticalDistance < best.verticalDistance) ||
        (candidate.horizontalDistance === best.horizontalDistance &&
          candidate.verticalDistance === best.verticalDistance &&
          candidate.verticalCenterDistance < best.verticalCenterDistance)
      : candidate.verticalDistance < best.verticalDistance ||
        (candidate.verticalDistance === best.verticalDistance &&
          candidate.horizontalDistance < best.horizontalDistance) ||
        (candidate.verticalDistance === best.verticalDistance &&
          candidate.horizontalDistance === best.horizontalDistance &&
          candidate.verticalCenterDistance < best.verticalCenterDistance));

const getPliteStringLineEdgeTextOffset = ({
  edge,
  rect,
  string,
}: {
  edge: 'end' | 'start';
  rect: DOMRect;
  string: HTMLElement;
}) => {
  const textNode = Array.from(string.childNodes).find(
    (node) => node.nodeType === 3
  );

  if (!textNode) {
    return edge === 'start' ? 0 : getPliteStringLength(string);
  }

  const textLength = textNode.textContent?.length ?? 0;

  if (textLength === 0) {
    return 0;
  }

  const physicalEdge = getPhysicalEdgeFromLogicalEdge(string, edge);
  const y = rect.top + rect.height / 2;
  let best: VisualRowGraphemeCandidate | null = null;

  for (const {
    end,
    index,
    offsets,
    range,
    rect: characterRect,
    segment,
    start,
  } of getTextNodeGraphemeRects(textNode)) {
    const candidate: VisualRowGraphemeCandidate = {
      horizontalDistance:
        physicalEdge === 'left'
          ? Math.abs(characterRect.left - rect.left)
          : Math.abs(characterRect.right - rect.right),
      offset:
        edge === 'start'
          ? start
          : getSegmentEndOffset({
              end,
              index,
              offsets,
              range,
              rect,
              segment,
              segmentRect: characterRect,
              start,
              string,
              textNode,
            }),
      onTargetLine: isOnVisualRow(characterRect, rect),
      verticalCenterDistance: getRectVerticalCenterDistance(characterRect, y),
      verticalDistance: getRectVerticalDistance(characterRect, y),
    };

    if (isBetterVisualRowGraphemeCandidate(candidate, best)) {
      best = candidate;
    }
  }

  return best?.offset ?? (edge === 'start' ? 0 : textLength);
};

const getPliteStringLineHitAtX = ({
  event,
  lineHeight,
  maxVerticalDistance,
  rect,
  string,
}: {
  event: Pick<MouseEvent, 'clientX' | 'clientY'>;
  lineHeight?: number;
  maxVerticalDistance?: number;
  rect: DOMRect;
  string: HTMLElement;
}): number | null => {
  const textNode = Array.from(string.childNodes).find(
    (node) => node.nodeType === 3
  );

  if (!textNode) {
    return null;
  }

  if ((textNode.textContent ?? '').length === 0) {
    return 0;
  }

  const direction = getPliteStringDirection(string);
  let best: VisualRowGraphemeCandidate | null = null;

  for (const {
    end,
    index,
    offsets,
    range,
    rect: characterRect,
    segment,
    start,
  } of getTextNodeGraphemeRects(textNode)) {
    const endOffset = getSegmentEndOffset({
      end,
      index,
      offsets,
      range,
      rect,
      segment,
      segmentRect: characterRect,
      start,
      string,
      textNode,
    });
    const candidate: VisualRowGraphemeCandidate = {
      horizontalDistance: getRectHorizontalDistance(
        characterRect,
        event.clientX
      ),
      offset: getGraphemeHitOffset({
        direction,
        end: endOffset,
        rect: characterRect,
        start,
        x: event.clientX,
      }),
      onTargetLine: isOnVisualRow(characterRect, rect),
      verticalCenterDistance: getRectVerticalCenterDistance(
        characterRect,
        event.clientY
      ),
      verticalDistance: getRectVerticalDistance(characterRect, event.clientY),
    };

    if (isBetterVisualRowGraphemeCandidate(candidate, best)) {
      best = candidate;
    }
  }

  return best?.verticalDistance != null &&
    best.verticalDistance <=
      Math.max(
        maxVerticalDistance ?? 0,
        lineHeight ?? rect.height,
        rect.height,
        16
      )
    ? best.offset
    : null;
};

export const getPliteStringCoordinatePlacement = ({
  includeInsideString = false,
  maxVerticalDistance = PLITE_STRING_PRESS_REACH_PX,
  event,
  strings,
}: {
  includeInsideString?: boolean;
  maxVerticalDistance?: number;
  event: Pick<MouseEvent, 'clientX' | 'clientY'>;
  strings: HTMLElement[];
}): PliteStringCoordinatePlacement => {
  const selection = selectNearestPliteStringCandidate(
    getPliteStringRectCandidates({
      event,
      strings,
    }),
    { x: event.clientX, y: event.clientY }
  );

  if (!selection || selection.lineVerticalDistance > maxVerticalDistance) {
    return null;
  }

  const nearestString = selection.candidate;

  if (event.clientX <= nearestString.rect.left + STRING_EDGE_HIT_SLOP) {
    return {
      edge: getLogicalEdgeFromPhysicalEdge(nearestString.string, 'left'),
      rect: nearestString.rect,
      source: 'string-edge',
      string: nearestString.string,
    };
  }

  if (event.clientX >= nearestString.rect.right - STRING_EDGE_HIT_SLOP) {
    return {
      edge: getLogicalEdgeFromPhysicalEdge(nearestString.string, 'right'),
      rect: nearestString.rect,
      source: 'string-edge',
      string: nearestString.string,
    };
  }

  if (includeInsideString) {
    const offset = getPliteStringLineHitAtX({
      event,
      lineHeight: selection.lineHeight,
      maxVerticalDistance,
      rect: nearestString.rect,
      string: nearestString.string,
    });

    if (offset != null) {
      return {
        edge: 'start',
        offset,
        rect: nearestString.rect,
        source: 'string-offset',
        string: nearestString.string,
      };
    }
  }

  return null;
};

const getDOMPointElement = (point: DOMGeometryPoint) => {
  const [node] = point;

  return node.nodeType === 1 ? (node as Element) : node.parentElement;
};

const isFiniteRect = (rect: RectLike | null): rect is RectLike =>
  !!rect &&
  Number.isFinite(rect.left) &&
  Number.isFinite(rect.right) &&
  Number.isFinite(rect.top) &&
  Number.isFinite(rect.bottom);

export const hasUsableDOMRect = (rect: RectLike | null): rect is RectLike =>
  isFiniteRect(rect) &&
  (rect.width > 0 ||
    rect.height > 0 ||
    rect.left !== 0 ||
    rect.right !== 0 ||
    rect.top !== 0 ||
    rect.bottom !== 0);

const getElementDirection = (element: Element | null) => {
  const computedDirection =
    element?.ownerDocument.defaultView?.getComputedStyle(element).direction;
  const declaredDirection =
    (element as HTMLElement | null)?.style?.direction ??
    element?.getAttribute('dir');

  return computedDirection === 'rtl' ||
    (computedDirection !== 'ltr' && declaredDirection === 'rtl')
    ? 'rtl'
    : 'ltr';
};

const createCollapsedVerticalRect = (
  document: Document,
  rect: RectLike,
  y: number
): DOMRect => {
  const DOMRectConstructor = document.defaultView?.DOMRect;

  if (DOMRectConstructor) {
    return new DOMRectConstructor(rect.left, y, rect.width, 0);
  }

  return {
    bottom: y,
    height: 0,
    left: rect.left,
    right: rect.right,
    toJSON: () => ({
      bottom: y,
      height: 0,
      left: rect.left,
      right: rect.right,
      top: y,
      width: rect.width,
      x: rect.left,
      y,
    }),
    top: y,
    width: rect.width,
    x: rect.left,
    y,
  };
};

const createCollapsedRect = (
  document: Document,
  rect: RectLike,
  x: number
): DOMRect => {
  const DOMRectConstructor = document.defaultView?.DOMRect;

  if (DOMRectConstructor) {
    return new DOMRectConstructor(x, rect.top, 0, rect.height);
  }

  return {
    bottom: rect.bottom,
    height: rect.height,
    left: x,
    right: x,
    top: rect.top,
    width: 0,
    x,
    y: rect.top,
    toJSON: () => ({
      bottom: rect.bottom,
      height: rect.height,
      left: x,
      right: x,
      top: rect.top,
      width: 0,
      x,
      y: rect.top,
    }),
  };
};

const getClosestBoundary = (
  boundaries: number[],
  offset: number,
  association: DOMGeometryAssociation
) => {
  if (boundaries.includes(offset)) return offset;

  if (association === 'backward') {
    return boundaries.findLast((boundary) => boundary < offset) ?? 0;
  }

  return (
    boundaries.find((boundary) => boundary > offset) ??
    boundaries.at(-1) ??
    failInvariant('Expected value to be defined')
  );
};

const getAdjacentGrapheme = (
  text: string,
  offset: number,
  association: DOMGeometryAssociation
) => {
  const boundaries = getGraphemeBoundaryOffsets(text);
  const boundary = getClosestBoundary(boundaries, offset, association);
  const boundaryIndex = boundaries.indexOf(boundary);
  const previousStart = boundaries[boundaryIndex - 1];
  const nextEnd = boundaries[boundaryIndex + 1];

  if (association === 'backward' && previousStart != null) {
    return { edge: 'end' as const, end: boundary, start: previousStart };
  }

  if (association === 'forward' && nextEnd != null) {
    return { edge: 'start' as const, end: nextEnd, start: boundary };
  }

  if (previousStart != null) {
    return { edge: 'end' as const, end: boundary, start: previousStart };
  }

  return nextEnd == null
    ? null
    : { edge: 'start' as const, end: nextEnd, start: boundary };
};

const getCaretPositionDOMPointAtCoordinates = (
  document: Document,
  x: number,
  y: number
): DOMGeometryPoint | null => {
  const position = document.caretPositionFromPoint?.(x, y);

  return position ? [position.offsetNode, position.offset] : null;
};

const getCaretRangeDOMPointAtCoordinates = (
  document: Document,
  x: number,
  y: number
): DOMGeometryPoint | null => {
  // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] WebKit exposes caretRangeFromPoint instead of the standard caretPositionFromPoint API.
  if (typeof document.caretRangeFromPoint === 'function') {
    // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] Call the WebKit API only after its runtime presence check.
    const range = document.caretRangeFromPoint(x, y);

    return range ? [range.startContainer, range.startOffset] : null;
  }

  return null;
};

const getNativeDOMPointAtCoordinates = (
  document: Document,
  x: number,
  y: number
): DOMGeometryPoint | null => {
  // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] A present WebKit caret API owns the result, including null, instead of falling through to different hit-testing semantics.
  if (typeof document.caretRangeFromPoint === 'function') {
    return getCaretRangeDOMPointAtCoordinates(document, x, y);
  }

  return getCaretPositionDOMPointAtCoordinates(document, x, y);
};

const isPointInside = (point: DOMGeometryPoint, host: Element) => {
  const [node] = point;

  return node === host || host.contains(node);
};

const getOwnedPliteStrings = ({
  root,
  target,
}: {
  root: HTMLElement;
  target?: Element | null;
}) => {
  const targetTextHost = target?.closest<HTMLElement>(
    '[data-editor-node="text"]'
  );
  const targetElementHost = target?.closest<HTMLElement>(
    '[data-editor-node="element"]'
  );
  const targetHost = targetTextHost ?? targetElementHost;
  const targetOwner = targetHost?.closest<HTMLElement>('[data-editor="true"]');
  const scope = targetHost && targetOwner === root ? targetHost : root;
  const candidates = [
    ...(scope.matches('[data-editor-string], [data-editor-zero-width]')
      ? [scope]
      : []),
    ...Array.from(
      scope.querySelectorAll<HTMLElement>(
        '[data-editor-string], [data-editor-zero-width]'
      )
    ),
  ];

  return candidates.filter((string) => {
    const owner = string.closest<HTMLElement>('[data-editor="true"]');
    const decorationHost = string.parentElement?.closest<HTMLElement>(
      DECORATION_HOST_SELECTOR
    );
    const inlineVoidHost = string.closest<HTMLElement>(INLINE_VOID_SELECTOR);

    return (
      root.contains(string) &&
      (!owner || owner === root) &&
      (!decorationHost || !root.contains(decorationHost)) &&
      (!inlineVoidHost ||
        !root.contains(inlineVoidHost) ||
        inlineVoidHost.contains(scope))
    );
  });
};

const getNativePointNearbyRects = (
  host: HTMLElement,
  node: Text,
  offset: number
) => {
  const range = host.ownerDocument.createRange();

  range.setStart(...moveTextPoint(host, node, offset, -TEXT_FLOW_CARET_REACH));
  range.setEnd(...moveTextPoint(host, node, offset, TEXT_FLOW_CARET_REACH));

  return getUsableRangeRects(range);
};

export const hasNativeTextPointInTarget = ({
  target,
  x,
  y,
}: {
  target: HTMLElement;
  x: number;
  y: number;
}) => {
  const point = getNativeDOMPointAtCoordinates(target.ownerDocument, x, y);

  if (!point) return false;

  const [node, offset] = point;

  if (!isDOMText(node) || !isPointInside(point, target)) return false;

  const parent = node.parentElement;

  if (
    parent?.closest('[data-editor-void="true"]') ||
    parent?.isContentEditable === false
  ) {
    return false;
  }

  return getNativePointNearbyRects(target, node, offset).some(
    (rect) =>
      x >= rect.left &&
      x <= rect.right &&
      getRectVerticalDistance(rect, y) <= Math.max(rect.height / 2, 6)
  );
};

export const caretShowsPointOffTextFlowCharacters = ({
  host,
  x,
  y,
}: {
  host: HTMLElement;
  x: number;
  y: number;
}) => {
  const point = getNativeDOMPointAtCoordinates(host.ownerDocument, x, y);

  if (!point) return false;

  const [node, offset] = point;

  if (!isPointInside(point, host) || !isDOMText(node)) return true;

  // A caret at a text node edge can belong to either node, and it can sit past
  // or inside a cluster or pair, so the check reads every box near the caret
  // instead of one code point.
  return !getNativePointNearbyRects(host, node, offset).some(
    (rect) =>
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
  );
};

const TEXT_FLOW_CARET_REACH = 16;

const moveTextPoint = (
  host: HTMLElement,
  node: Text,
  offset: number,
  units: number
): [Text, number] => {
  const walker = host.ownerDocument.createTreeWalker(
    host,
    host.ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4
  );
  let current = node;
  let at = offset + units;

  walker.currentNode = node;
  while (at < 0 || at > current.data.length) {
    const next = (
      at < 0 ? walker.previousNode() : walker.nextNode()
    ) as Text | null;

    if (!next) return [current, at < 0 ? 0 : current.data.length];
    at = at < 0 ? at + next.data.length : at - current.data.length;
    current = next;
  }

  return [current, at];
};

const getRootEdgeCoordinatePlacement = ({
  root,
  strings,
  x,
  y,
}: {
  root: HTMLElement;
  strings: HTMLElement[];
  x: number;
  y: number;
}): PliteStringCoordinatePlacement => {
  const rootRect = root.getBoundingClientRect();

  if (y < rootRect.top || y > rootRect.bottom) return null;

  const candidates = getPliteStringRectCandidates({
    event: { clientY: y },
    strings,
  });
  const nearest = selectNearestPliteStringCandidate(candidates, {
    x,
    y,
  })?.candidate;

  if (!nearest) return null;

  const firstTop = Math.min(...candidates.map(({ rect }) => rect.top));
  const lastBottom = Math.max(...candidates.map(({ rect }) => rect.bottom));
  const horizontalDistance = getRectHorizontalDistance(nearest.rect, x);

  if (y < nearest.rect.top && (y < firstTop || horizontalDistance === 0)) {
    return {
      edge: 'start',
      rect: nearest.rect,
      source: 'root-edge',
      string: nearest.string,
    };
  }

  if (y > nearest.rect.bottom && (y > lastBottom || horizontalDistance === 0)) {
    return {
      edge: 'end',
      rect: nearest.rect,
      source: 'root-edge',
      string: nearest.string,
    };
  }

  return null;
};

const getTopLevelElement = (root: HTMLElement, string: HTMLElement) => {
  let top: HTMLElement | null = null;
  let current: HTMLElement | null = string.closest<HTMLElement>(
    '[data-editor-node="element"]'
  );

  while (current && current !== root && root.contains(current)) {
    const owner = current.closest<HTMLElement>('[data-editor="true"]');

    if (owner !== root) break;
    top = current;
    current =
      current.parentElement?.closest<HTMLElement>(
        '[data-editor-node="element"]'
      ) ?? null;
  }

  return top;
};

const getBlockEdgeCoordinatePlacement = ({
  root,
  strings,
  x,
  y,
}: {
  root: HTMLElement;
  strings: HTMLElement[];
  x: number;
  y: number;
}): PliteStringCoordinatePlacement => {
  const candidates = Array.from(
    new Set(strings.map((string) => getTopLevelElement(root, string)))
  )
    .filter((element): element is HTMLElement => element !== null)
    .flatMap((element, order) => {
      const rect = element.getBoundingClientRect();
      const verticalDistance = getRectVerticalDistance(rect, y);

      if (
        verticalDistance === 0 ||
        verticalDistance > BLOCK_EDGE_HIT_SLOP ||
        x < rect.left ||
        x > rect.right
      ) {
        return [];
      }

      return [{ element, order, rect, verticalDistance }];
    })
    .sort(
      (left, right) =>
        left.verticalDistance - right.verticalDistance ||
        left.order - right.order
    );
  const nearest = candidates[0];

  if (!nearest) return null;

  const blockStrings = strings.filter(
    (string) => getTopLevelElement(root, string) === nearest.element
  );
  const edge = y < nearest.rect.top ? 'start' : 'end';
  const string = edge === 'start' ? blockStrings[0] : blockStrings.at(-1);
  const rects = string
    ? Array.from(string.getClientRects()).filter(hasUsableDOMRect)
    : [];
  const rect = edge === 'start' ? rects[0] : rects.at(-1);

  return string && rect ? { edge, rect, source: 'string-edge', string } : null;
};

const getStringPlacementDOMPoint = (
  placement: NonNullable<PliteStringCoordinatePlacement>
): DOMGeometryPoint | null => {
  const textNode = Array.from(placement.string.childNodes).find(
    (node) => node.nodeType === 3
  );

  if (!textNode) return null;

  const textLength = textNode.textContent?.length ?? 0;
  const offset =
    placement.offset ??
    getPliteStringLineEdgeTextOffset({
      edge: placement.edge,
      rect: placement.rect,
      string: placement.string,
    });

  return [textNode, Math.max(0, Math.min(offset, textLength))];
};

export const getPliteStringDocumentOffset = ({
  offset: stringOffset,
  string,
  textHost,
}: {
  offset: number;
  string: HTMLElement;
  textHost: HTMLElement;
}) => {
  const textFlowOffset = resolveDOMTextFlowStringOffset(
    textHost,
    string,
    stringOffset
  );

  if (textFlowOffset != null) return textFlowOffset;
  const leaf = string.closest<HTMLElement>('[data-editor-leaf]');
  const leafStartAttribute = leaf?.getAttribute('data-editor-leaf-start');
  const leafEndAttribute = leaf?.getAttribute('data-editor-leaf-end');

  if (leafStartAttribute != null && leafEndAttribute != null) {
    const leafStart = Number(leafStartAttribute);
    const leafEnd = Number(leafEndAttribute);

    if (!Number.isFinite(leafStart) || !Number.isFinite(leafEnd)) return null;

    return Math.max(leafStart, Math.min(leafStart + stringOffset, leafEnd));
  }

  let offset = 0;

  for (const candidate of getPliteTextHostStrings(textHost)) {
    const length = getPliteStringLength(candidate);

    if (candidate === string) return offset + stringOffset;

    offset += length;
  }

  return null;
};

export const getPliteStringEdgeOffset = ({
  edge,
  rect,
  string,
  textHost,
}: {
  edge: 'end' | 'start';
  rect: DOMRect;
  string: HTMLElement;
  textHost: HTMLElement;
}) =>
  getPliteStringDocumentOffset({
    offset: getPliteStringLineEdgeTextOffset({ edge, rect, string }),
    string,
    textHost,
  });

export const getPliteStringPlacementDOMPoint = getStringPlacementDOMPoint;

const groupVisualLineRects = (
  rects: RectLike[],
  axes?: WritingAxes
): RectLike[] =>
  groupVisualLines(
    rects,
    (rect) => rect,
    (rect, candidate) =>
      axes?.isVertical
        ? rectBlockOverlap(rect, candidate, axes) > VISUAL_LINE_TOLERANCE
        : getRectOverlap(rect, candidate) > VISUAL_LINE_TOLERANCE,
    axes
  ).map(({ bottom, height, left, right, top, width }) => ({
    bottom,
    height,
    left,
    right,
    top,
    width,
  }));

const getElementTextNodes = (element: Element) => {
  const document = element.ownerDocument;
  const showText = document.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = document.createTreeWalker(element, showText);
  const nodes: Text[] = [];

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
  }

  return nodes;
};

const TEXT_FLOW_LINE_BREAKS = /\r\n|[\n\r]/g;
const TEXT_FLOW_UNPAINTED = /^(?:\r\n|[\n\r\uFEFF])$/;
const GRAPHEME_CHUNK_LENGTH = 32;

const codePointLengthAt = (data: string, offset: number) =>
  (data.codePointAt(offset) ?? 0) > 0xff_ff ? 2 : 1;

const isTextFlowBreak = (unit: string) =>
  unit === '\n' || unit === '\r' || unit === '\r\n';

function* getGraphemeRangesFrom(
  data: string,
  from: number
): Generator<readonly [number, number]> {
  let start = from;
  let length = GRAPHEME_CHUNK_LENGTH;

  while (start < data.length) {
    let chunkEnd = Math.min(start + length, data.length);

    if (chunkEnd < data.length && /[\uD800-\uDBFF]/.test(data[chunkEnd - 1])) {
      chunkEnd += 1;
    }

    const chunk = data.slice(start, chunkEnd);
    let next = chunkEnd;

    if (graphemeSegmenter) {
      for (const { index, segment } of graphemeSegmenter.segment(chunk)) {
        const end = start + index + segment.length;

        if (end === chunkEnd && chunkEnd < data.length) {
          next = start + index;
          break;
        }
        yield [start + index, end];
      }
    } else {
      let offset = start;

      for (const character of chunk) {
        yield [offset, offset + character.length];
        offset += character.length;
      }
    }
    if (next === start) length *= 2;
    start = next;
  }
}

// The browser's caret for a point beside a line can land on another line.
export const getTextFlowPointAtCoordinates = ({
  host,
  x,
  y,
}: {
  host: HTMLElement;
  x: number;
  y: number;
}): DOMGeometryPoint | null => {
  const nodes = getElementTextNodes(host).filter((node) => node.data !== '');
  const starts: number[] = [];
  let text = '';

  for (const node of nodes) {
    starts.push(text.length);
    text += node.data;
  }

  if (nodes.length === 0) return null;

  const range = host.ownerDocument.createRange();
  const nodeIndexAt = (index: number) => {
    let low = 0;
    let high = nodes.length - 1;

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if (starts[middle] <= index) low = middle;
      else high = middle - 1;
    }

    return low;
  };
  const pointAt = (index: number, from = index): DOMGeometryPoint => {
    const nodeIndex = nodeIndexAt(from);

    return [nodes[nodeIndex], index - starts[nodeIndex]];
  };
  const probes = new Map<number, DOMRect | null>();
  const unitRectAt = (index: number) => {
    if (!probes.has(index)) {
      const end = index + codePointLengthAt(text, index);

      range.setStart(...pointAt(index));
      range.setEnd(...pointAt(end, end - 1));
      probes.set(index, getUsableRangeRects(range)[0] ?? null);
    }

    return probes.get(index) ?? null;
  };
  const paintedUnitAt = (from: number, step: -1 | 1) => {
    for (let index = from; index >= 0 && index < text.length; index += step) {
      if (TEXT_FLOW_UNPAINTED.test(text[index])) continue;

      const rect = unitRectAt(index);

      if (rect) return { index, rect };
    }

    return null;
  };
  const probesInSourceOrder = () => {
    let maxTop = Number.NEGATIVE_INFINITY;

    for (const [, rect] of [...probes].sort(([a], [b]) => a - b)) {
      if (!rect) continue;
      if (rect.bottom < maxTop) return false;
      maxTop = Math.max(maxTop, rect.top);
    }

    return true;
  };

  const firstIndexEndingBelowY = () => {
    let low = 0;
    let high = text.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const unit = paintedUnitAt(middle, 1);

      if (!unit || unit.rect.bottom > y) high = middle;
      else low = middle + 1;
    }

    return low;
  };

  const split = firstIndexEndingBelowY();
  const below = paintedUnitAt(split, 1);
  const above = split > 0 ? paintedUnitAt(split - 1, -1) : null;
  const nearest =
    below &&
    (!above ||
      getRectVerticalDistance(below.rect, y) <=
        getRectVerticalDistance(above.rect, y))
      ? below
      : above;

  if (!nearest) {
    const rowStarts = [...text.matchAll(TEXT_FLOW_LINE_BREAKS)].map(
      (match) => match.index + match[0].length
    );

    let low = 0;
    let high = rowStarts.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const rect = unitRectAt(rowStarts[middle] - 1);

      if (!rect) return null;
      if (rect.bottom <= y) low = middle + 1;
      else high = middle;
    }

    return (rowStarts.length > 0 || unitRectAt(0)) && probesInSourceOrder()
      ? pointAt(low === 0 ? 0 : rowStarts[low - 1])
      : null;
  }

  if (!below || below.rect.top > y) {
    const from = above ? above.index + 1 : 0;
    const breaks = [
      ...text
        .slice(from, below?.index ?? text.length)
        .matchAll(TEXT_FLOW_LINE_BREAKS),
    ];
    const breaksEndingAbove = above ? 1 : 0;
    const emptyRows = breaks.length - breaksEndingAbove;

    if (emptyRows > 0) {
      const height =
        above && below
          ? (below.rect.top - above.rect.bottom) / emptyRows
          : nearest.rect.height;
      const top = above
        ? above.rect.bottom
        : nearest.rect.top - emptyRows * height;
      const row = Math.max(
        0,
        Math.min(emptyRows - 1, Math.floor((y - top) / height))
      );
      const previousBreak = above ? breaks[row] : breaks[row - 1];

      return pointAt(
        previousBreak
          ? from + previousBreak.index + previousBreak[0].length
          : from
      );
    }
  }

  const row = nearest.rect;

  let low = 0;
  let high = nearest.index;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const unit = paintedUnitAt(middle, 1);

    if (
      unit &&
      unit.index < nearest.index &&
      unit.rect.top < row.top &&
      !isOnVisualRow(unit.rect, row)
    ) {
      low = unit.index + 1;
    } else {
      high = middle;
    }
  }

  if (!probesInSourceOrder()) return null;

  const rowStart = paintedUnitAt(low, 1)?.index ?? nearest.index;
  let best: { distance: number; point: DOMGeometryPoint } | null = null;
  let hit: DOMGeometryPoint | null = null;
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let last: {
    rect: DOMRect;
    space: boolean;
    start: DOMGeometryPoint;
  } | null = null;
  let end: DOMGeometryPoint = pointAt(rowStart);
  let reachedNearest = false;
  let wrapped = false;

  for (const [start, stop] of getGraphemeRangesFrom(text, rowStart)) {
    const unit = text.slice(start, stop);

    if (isTextFlowBreak(unit)) break;
    if (unit === '\uFEFF') continue;

    const from = pointAt(start);
    const to = pointAt(stop, stop - 1);

    const direction = getElementDirection(from[0].parentElement);

    range.setStart(...from);
    range.setEnd(...to);

    const rects = getUsableRangeRects(range);

    if (rects.length === 0) continue;

    const rect = rects.find((candidate) => isOnVisualRow(candidate, row));
    const startsNextRow =
      rect &&
      last &&
      (rect.top >= last.rect.bottom ||
        (rect.top > last.rect.top + last.rect.height / 2 &&
          (direction === 'rtl' ? rect.right >= right : rect.left <= left)));

    if (!rect || startsNextRow) {
      wrapped = true;
      break;
    }

    reachedNearest ||= stop > nearest.index;
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    last = {
      rect,
      space: unit.length === 1 && CSS_BREAK_WHITESPACE_PATTERN.test(unit),
      start: from,
    };
    end = to;

    if (!hit && x >= rect.left && x <= rect.right) {
      const midpoint = rect.left + rect.width / 2;
      const beforeMidpoint = direction === 'rtl' ? x > midpoint : x <= midpoint;

      hit = beforeMidpoint ? from : to;
    }

    for (const [point, edgeX] of [
      [from, direction === 'rtl' ? rect.right : rect.left],
      [to, direction === 'rtl' ? rect.left : rect.right],
    ] as const) {
      const distance = Math.abs(edgeX - x);

      if (!best || distance < best.distance) best = { distance, point };
    }
  }

  if (!reachedNearest) return null;
  if (hit) return hit;

  const logicalStart = pointAt(rowStart);
  const logicalEnd = wrapped && last?.space ? last.start : end;
  const rtl = getElementDirection(host) === 'rtl';

  if (x > right) return rtl ? logicalStart : logicalEnd;
  if (x < left) return rtl ? logicalEnd : logicalStart;

  return best?.point ?? null;
};

const getTextOffsetInVisualLineByX = ({
  axes,
  line,
  textNode,
  x,
}: {
  axes?: WritingAxes;
  line: RectLike;
  textNode: Text;
  x: number;
}): number | null => {
  const resolvedAxes = axes ?? readWritingAxes(textNode.parentElement);
  const { direction } = resolvedAxes;
  let best: { distance: number; offset: number } | null = null;

  for (const { end, rect, start } of getTextNodeGraphemeRects(textNode)) {
    const overlap = resolvedAxes.isVertical
      ? rectBlockOverlap(rect, line, resolvedAxes)
      : getRectOverlap(rect, line);

    if (overlap <= VISUAL_LINE_TOLERANCE) continue;

    const inlineStart = rectInlineStart(rect, resolvedAxes);
    const inlineEnd = rectInlineEnd(rect, resolvedAxes);

    if (x >= inlineStart && x <= inlineEnd) {
      if (!resolvedAxes.isVertical) {
        return getGraphemeHitOffset({ direction, end, rect, start, x });
      }
      const mid = (inlineStart + inlineEnd) / 2;
      const forwardHalf =
        resolvedAxes.inlineForwardSign > 0 ? x >= mid : x <= mid;

      return forwardHalf ? end : start;
    }

    const startCoord =
      resolvedAxes.inlineForwardSign > 0 ? inlineStart : inlineEnd;
    const endCoord =
      resolvedAxes.inlineForwardSign > 0 ? inlineEnd : inlineStart;

    for (const candidate of [
      { coord: startCoord, offset: start },
      { coord: endCoord, offset: end },
    ]) {
      const distance = Math.abs(candidate.coord - x);

      if (!best || distance < best.distance) {
        best = { distance, offset: candidate.offset };
      }
    }
  }

  return best?.offset ?? null;
};

const copyTextMeasurementStyles = (from: HTMLElement, to: HTMLElement) => {
  const style = from.ownerDocument.defaultView?.getComputedStyle(from);

  if (!style) return;

  to.style.boxSizing = 'border-box';
  to.style.direction = style.direction;
  to.style.font = style.font;
  to.style.letterSpacing = style.letterSpacing;
  to.style.lineHeight = style.lineHeight;
  to.style.overflowWrap = style.overflowWrap;
  to.style.padding = style.padding;
  to.style.textTransform = style.textTransform;
  to.style.whiteSpace = style.whiteSpace;
  to.style.wordBreak = style.wordBreak;
  to.style.wordSpacing = style.wordSpacing;
};

export const createDOMGeometryKernel = ({
  root,
  target = null,
}: {
  root: HTMLElement;
  target?: Element | null;
}) => {
  const ownsPoint = (point: DOMGeometryPoint, scope = target) => {
    if (!isPointInside(point, root)) return false;

    const element = getDOMPointElement(point);
    const owner = element?.closest<HTMLElement>('[data-editor="true"]');
    const textHost = scope?.closest<HTMLElement>('[data-editor-node="text"]');

    return (
      (!owner || owner === root) &&
      (!textHost || isPointInside(point, textHost))
    );
  };

  const ownsRange = (range: globalThis.Range) =>
    ownsPoint([range.startContainer, range.startOffset], null) &&
    ownsPoint([range.endContainer, range.endOffset], null);

  const pointRect = (
    point: DOMGeometryPoint,
    {
      association = 'backward',
      mode = 'caret',
    }: {
      association?: DOMGeometryAssociation;
      mode?: 'caret' | 'probe';
    } = {}
  ): DOMRect | null => {
    if (!ownsPoint(point, null)) return null;

    const [node, offset] = point;
    const document = node.ownerDocument;

    if (!document) return null;

    if (node.nodeType !== 3) {
      const element = node as Element;
      const childIndex =
        association === 'backward'
          ? Math.max(0, offset - 1)
          : Math.min(offset, element.childNodes.length - 1);
      const child = element.childNodes[childIndex];
      const childElement =
        child?.nodeType === 1
          ? (child as Element)
          : (child?.parentElement ?? element);
      const rect = childElement.getBoundingClientRect();

      if (!hasUsableDOMRect(rect) || mode === 'probe') return rect;

      const x = association === 'backward' ? rect.right : rect.left;

      return createCollapsedRect(document, rect, x);
    }

    const textNode = node as Text;
    const text = textNode.textContent ?? '';
    const safeOffset = Math.max(0, Math.min(offset, text.length));
    const collapsed = document.createRange();

    collapsed.setStart(textNode, safeOffset);
    collapsed.collapse(true);

    const collapsedRects = getUsableRangeRects(collapsed);
    const collapsedRect =
      association === 'forward'
        ? (collapsedRects.at(-1) ?? null)
        : (collapsedRects[0] ?? null);
    const readSegmentRect = (
      seg: NonNullable<ReturnType<typeof getAdjacentGrapheme>>
    ) => {
      collapsed.setStart(textNode, seg.start);
      collapsed.setEnd(textNode, seg.end);
      const rects = getUsableRangeRects(collapsed);

      return association === 'backward'
        ? (rects.at(-1) ?? null)
        : (rects[0] ?? null);
    };
    const segment =
      !collapsedRect ||
      (collapsedRects.length === 1 &&
        safeOffset > 0 &&
        safeOffset < text.length)
        ? getAdjacentGrapheme(text, safeOffset, association)
        : null;
    // Firefox returns only the previous line's end rect and WebKit only the
    // next line's start rect for a collapsed range at a soft wrap.
    const probeRect =
      collapsedRect &&
      segment &&
      (association === 'forward'
        ? segment.start === safeOffset
        : segment.end === safeOffset) &&
      !/[\r\n]/.test(text.slice(segment.start, segment.end))
        ? readSegmentRect(segment)
        : null;
    const axes = readWritingAxes(textNode.parentElement);

    if (
      collapsedRect &&
      (!probeRect || isRectOnSameVisualLine(collapsedRect, probeRect, axes))
    ) {
      if (mode === 'probe') return collapsedRect;
      if (axes.isVertical) {
        return collapsedRect.height === 0
          ? collapsedRect
          : createCollapsedVerticalRect(
              document,
              collapsedRect,
              collapsedRect.top
            );
      }

      return collapsedRect.width === 0
        ? collapsedRect
        : createCollapsedRect(document, collapsedRect, collapsedRect.left);
    }

    if (!segment) return null;

    const rect = probeRect ?? readSegmentRect(segment);

    if (!rect || mode === 'probe') return rect;

    if (axes.isVertical) {
      const y =
        segment.edge === 'start'
          ? axes.inlineForwardSign > 0
            ? rect.top
            : rect.bottom
          : axes.inlineForwardSign > 0
            ? rect.bottom
            : rect.top;

      return createCollapsedVerticalRect(document, rect, y);
    }

    const direction = getElementDirection(textNode.parentElement);
    const x =
      segment.edge === 'start'
        ? direction === 'rtl'
          ? rect.right
          : rect.left
        : direction === 'rtl'
          ? rect.left
          : rect.right;

    return createCollapsedRect(document, rect, x);
  };

  const coordinatePlacement = ({
    includeInsideString = false,
    x,
    y,
  }: {
    includeInsideString?: boolean;
    x: number;
    y: number;
  }): PliteStringCoordinatePlacement => {
    const strings = getOwnedPliteStrings({ root, target });

    return (
      getPliteStringCoordinatePlacement({
        event: { clientX: x, clientY: y },
        includeInsideString,
        strings,
      }) ??
      getBlockEdgeCoordinatePlacement({ root, strings, x, y }) ??
      getRootEdgeCoordinatePlacement({ root, strings, x, y })
    );
  };

  const associationForPoint = (
    point: DOMGeometryPoint,
    x: number,
    axes?: WritingAxes
  ): DOMGeometryAssociation => {
    const backward = pointRect(point, { association: 'backward' });
    const forward = pointRect(point, { association: 'forward' });

    if (!backward) return 'forward';
    if (!forward) return 'backward';

    const backwardCoord = axes?.isVertical
      ? rectInlineStart(backward, axes)
      : backward.left;
    const forwardCoord = axes?.isVertical
      ? rectInlineStart(forward, axes)
      : forward.left;

    return Math.abs(backwardCoord - x) <= Math.abs(forwardCoord - x)
      ? 'backward'
      : 'forward';
  };

  const pointAtCoordinates = ({
    axes,
    useFallback = true,
    useNative = true,
    x,
    y,
  }: {
    axes?: WritingAxes;
    useFallback?: boolean;
    useNative?: boolean;
    x: number;
    y: number;
  }): {
    association: DOMGeometryAssociation;
    point: DOMGeometryPoint;
  } | null => {
    if (useNative) {
      const nativePoint = getNativeDOMPointAtCoordinates(
        root.ownerDocument,
        x,
        y
      );
      const nativeInlineVoidHost = nativePoint
        ? getDOMPointElement(nativePoint)?.closest<HTMLElement>(
            INLINE_VOID_SELECTOR
          )
        : null;

      if (
        nativePoint &&
        ownsPoint(nativePoint) &&
        (!nativeInlineVoidHost ||
          !root.contains(nativeInlineVoidHost) ||
          Boolean(target && nativeInlineVoidHost.contains(target)))
      ) {
        const inlineCoord = axes?.isVertical ? y : x;
        return {
          association: associationForPoint(nativePoint, inlineCoord, axes),
          point: nativePoint,
        };
      }
    }

    if (!useFallback) return null;

    const placement =
      coordinatePlacement({
        includeInsideString: true,
        x,
        y,
      }) ??
      getPliteStringCoordinatePlacement({
        event: { clientX: x, clientY: y },
        includeInsideString: true,
        maxVerticalDistance: Number.POSITIVE_INFINITY,
        strings: getOwnedPliteStrings({ root, target }),
      });
    const placementPoint = placement
      ? getStringPlacementDOMPoint(placement)
      : null;

    if (placement && placementPoint && ownsPoint(placementPoint)) {
      return {
        association:
          placement.offset == null
            ? placement.edge === 'start'
              ? 'forward'
              : 'backward'
            : associationForPoint(placementPoint, x),
        point: placementPoint,
      };
    }

    return null;
  };

  const rangeRect = (
    range: globalThis.Range | null,
    {
      association = 'backward',
      fallbackPoint,
    }: {
      association?: DOMGeometryAssociation;
      fallbackPoint?: DOMGeometryPoint | null;
    } = {}
  ): DOMRect | null => {
    if (range && ownsRange(range)) {
      const rect = getUsableRangeRect(range);

      if (rect) return rect;
    }

    const point =
      fallbackPoint ??
      (range?.collapsed
        ? ([range.startContainer, range.startOffset] as const)
        : null);

    return point ? pointRect(point, { association }) : null;
  };

  const visualLines = (
    source: Element | globalThis.Range = target ?? root
  ): RectLike[] => {
    if ('startContainer' in source) {
      if (!ownsRange(source)) return [];
      const hostEl =
        source.startContainer.nodeType === 1
          ? (source.startContainer as Element)
          : source.startContainer.parentElement;
      const axes = readWritingAxes(hostEl ?? root);

      return groupVisualLineRects(getUsableRangeRects(source), axes);
    }

    if (source !== root && !root.contains(source)) return [];

    const axes = readWritingAxes(source);
    const strings = getOwnedPliteStrings({ root, target: source }).filter(
      (string) =>
        source === root || source === string || source.contains(string)
    );
    const rects = strings.flatMap((string) =>
      getPliteStringRects(string).filter(hasUsableDOMRect)
    );

    return groupVisualLineRects(rects, axes);
  };

  const visualLineHost = (point: DOMGeometryPoint): HTMLElement | null => {
    if (!ownsPoint(point, null)) return null;

    const element = getDOMPointElement(point);
    const textHost =
      element?.closest<HTMLElement>('[data-editor-node="text"]') ?? null;

    return (
      textHost?.closest<HTMLElement>('[data-editor-node="element"]') ?? textHost
    );
  };

  const verticalNavigationX = (point: DOMGeometryPoint): number | null => {
    const host = visualLineHost(point);
    const boundary = pointRect(point);

    if (!host || !boundary) return null;

    const axes = readWritingAxes(host);
    const container = host.getBoundingClientRect();
    const containerEdge = rectInlineStart(container, axes);
    const boundaryEdge = rectInlineStart(boundary, axes);

    if (!Number.isFinite(containerEdge) || !Number.isFinite(boundaryEdge)) {
      return null;
    }

    // Bar-caret navigation uses the rounded leading edge of the painted caret;
    // a collapsed DOM Range exposes the unrounded insertion boundary instead.
    return getVerticalNavigationCaretX({
      boundaryX: boundaryEdge,
      containerX: containerEdge,
    });
  };

  const pointInVisualLine = ({
    host,
    line,
    x,
  }: {
    host: HTMLElement;
    line: RectLike;
    x: number;
  }): DOMGeometryPoint | null => {
    if (!root.contains(host)) return null;

    const axes = readWritingAxes(host);
    const blockMid = rectBlockStart(line, axes) + rectBlockSize(line, axes) / 2;
    const coords = makeAxisCoordinates(x, blockMid, axes);
    const native = pointAtCoordinates({
      axes,
      useFallback: false,
      x: coords.x,
      y: coords.y,
    });

    if (native && isPointInside(native.point, host)) {
      const probe = pointRect(native.point, {
        association: native.association,
        mode: 'probe',
      });
      const overlap = probe
        ? axes.isVertical
          ? rectBlockOverlap(probe, line, axes)
          : getRectOverlap(probe, line)
        : Number.POSITIVE_INFINITY;

      if (overlap > VISUAL_LINE_TOLERANCE) {
        return native.point;
      }
    }

    let best: { distance: number; point: DOMGeometryPoint } | null = null;

    for (const textNode of getElementTextNodes(host)) {
      const offset = getTextOffsetInVisualLineByX({ axes, line, textNode, x });

      if (offset == null) continue;

      const candidate: DOMGeometryPoint = [textNode, offset];
      const rect = pointRect(candidate, { mode: 'probe' });

      if (!rect) continue;

      const distance = axes.isVertical
        ? rectInlineDistance(rect, x, axes)
        : getRectHorizontalDistance(rect, x);

      if (!best || distance < best.distance) {
        best = { distance, point: candidate };
      }
    }

    return best?.point ?? null;
  };

  const pointAtVisualLineEdge = ({
    edge,
    host,
    line,
  }: {
    edge: 'end' | 'start';
    host: HTMLElement;
    line: RectLike;
  }) => {
    const axes = readWritingAxes(host);
    const useStartEdge =
      edge === 'start'
        ? axes.inlineForwardSign > 0
        : axes.inlineForwardSign < 0;

    return pointInVisualLine({
      host,
      line,
      x: useStartEdge
        ? rectInlineStart(line, axes) - 1
        : rectInlineEnd(line, axes) + 1,
    });
  };

  const measureTextVisualLineOffset = ({
    edge,
    sourceHost,
    text,
    x,
  }: {
    edge: 'end' | 'start';
    sourceHost: HTMLElement;
    text: string;
    x: number;
  }) => {
    const document = sourceHost.ownerDocument;
    const probe = document.createElement(sourceHost.tagName.toLowerCase());
    const textNode = document.createTextNode(text);
    const sourceRect = sourceHost.getBoundingClientRect();

    copyTextMeasurementStyles(sourceHost, probe);
    probe.style.color = 'transparent';
    probe.style.contain = 'layout style paint';
    probe.style.left = `${sourceRect.left}px`;
    probe.style.pointerEvents = 'none';
    probe.style.position = 'fixed';
    probe.style.top = '0';
    probe.style.width = `${sourceRect.width}px`;
    probe.append(textNode);
    document.body.append(probe);

    try {
      const range = document.createRange();

      range.selectNodeContents(probe);

      const lines = groupVisualLineRects(getUsableRangeRects(range));
      const line = edge === 'start' ? lines[0] : lines.at(-1);

      if (!line) return null;

      return getTextOffsetInVisualLineByX({
        line,
        textNode,
        x,
      });
    } finally {
      probe.remove();
    }
  };

  return {
    associationForPoint,
    coordinatePlacement,
    measureTextVisualLineOffset,
    pointAtCoordinates,
    pointAtVisualLineEdge,
    pointInVisualLine,
    pointRect,
    rangeRect,
    verticalNavigationX,
    visualLineHost,
    visualLines,
  };
};

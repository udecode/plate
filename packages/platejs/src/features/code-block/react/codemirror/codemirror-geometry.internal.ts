import { findClusterBreak, type SelectionRange } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export const makeDOMRect = (
  left: number,
  top: number,
  width: number,
  height: number
): DOMRect => {
  if (typeof DOMRect === 'function') {
    return new DOMRect(left, top, width, height);
  }

  return {
    bottom: top + height,
    height,
    left,
    right: left + width,
    toJSON() {
      return this;
    },
    top,
    width,
    x: left,
    y: top,
  };
};

const RIGHT_TO_LEFT =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u200F\u202B\u202E\u2067\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

type CaretGeometry = {
  bottom: number;
  left: number;
  top: number;
};

export type EdgeLineResult = {
  assoc?: -1 | 1;
  offset: number;
};

const sameVisualRow = (a: CaretGeometry, b: CaretGeometry) => {
  const tolerance = Math.max(
    2,
    Math.min(a.bottom - a.top, b.bottom - b.top) * 0.5
  );

  return Math.abs(a.top - b.top) <= tolerance;
};

export const selectionSide = (
  selection: SelectionRange,
  forward: boolean
): -1 | 1 =>
  selection.assoc
    ? selection.assoc > 0
      ? 1
      : -1
    : (selection.empty ? forward : selection.head === selection.from)
      ? 1
      : -1;

const textCaretOnSide = (
  view: EditorView,
  offset: number,
  side: -1 | 1,
  trailingEdge = false
): CaretGeometry | null => {
  let { node, offset: domOffset } = view.domAtPos(offset, side);

  while (node.nodeType === 1) {
    if (side < 0) {
      const before = node.childNodes[domOffset - 1];
      if (before) {
        node = before;
        domOffset =
          before.nodeType === 3
            ? (before as Text).length
            : before.childNodes.length;
        continue;
      }
      const after = node.childNodes[domOffset];
      if (!after) return null;
      node = after;
      domOffset = 0;
      continue;
    }
    const after = node.childNodes[domOffset];
    if (after) {
      node = after;
      domOffset = 0;
      continue;
    }
    const before = node.childNodes[domOffset - 1];
    if (!before) return null;
    node = before;
    domOffset =
      before.nodeType === 3
        ? (before as Text).length
        : before.childNodes.length;
  }
  const widget = node.parentElement?.closest('[contenteditable="false"]');
  const walkedPastWidget = view.posAtDOM(node, domOffset) !== offset;
  if (
    node.nodeType !== 3 ||
    (widget &&
      widget !== view.contentDOM &&
      view.contentDOM.contains(widget)) ||
    walkedPastWidget
  ) {
    return null;
  }
  const range = view.dom.ownerDocument.createRange();
  if (trailingEdge && domOffset > 0) {
    range.setStart(node, domOffset - 1);
    range.setEnd(node, domOffset);
    const rects = range.getClientRects();
    const trailing = [...rects].at(-1);
    if (trailing) {
      return {
        bottom: trailing.bottom,
        left: trailing.right,
        top: trailing.top,
      };
    }
  }
  range.setStart(node, domOffset);
  range.setEnd(node, domOffset);
  const rect = range.getClientRects()[0];

  return rect ? { bottom: rect.bottom, left: rect.left, top: rect.top } : null;
};

const drawnCaret = (view: EditorView, offset: number) =>
  textCaretOnSide(view, offset, 1) ?? textCaretOnSide(view, offset, -1);

const textInsetLeft = (view: EditorView, lineFrom: number) => {
  const drawn = drawnCaret(view, lineFrom);
  if (drawn !== null) return drawn.left;
  const { node, offset } = view.domAtPos(lineFrom);
  const at = node === view.contentDOM ? node.childNodes[offset] : node;
  const line = (
    at?.nodeType === 1 ? (at as Element) : at?.parentElement
  )?.closest('.cm-line');
  const box = line ?? view.contentDOM;
  const style = getComputedStyle(box);

  return (
    box.getBoundingClientRect().left +
    (Number.parseFloat(style.borderLeftWidth) || 0) +
    (Number.parseFloat(style.paddingLeft) || 0)
  );
};

const estimateOffset = (
  view: EditorView,
  lineFrom: number,
  text: string,
  x: number
) => {
  const { tabSize } = view.state;
  const charWidth = view.defaultCharacterWidth;
  const textLeft = textInsetLeft(view, view.viewport.from);
  let column = 0;

  for (let index = 0; index < text.length;) {
    const next = findClusterBreak(text, index);
    const width =
      text.charCodeAt(index) === 9 ? tabSize - (column % tabSize) : 1;
    const left = textLeft + column * charWidth;
    const right = left + width * charWidth;

    if (x < right) return lineFrom + (x - left <= right - x ? index : next);
    column += width;
    index = next;
  }

  return lineFrom + text.length;
};

/** Avoids posAtCoords and coordsAtPos, which flush CodeMirror's pending measure. */
export const readEdgeLineOffset = (
  view: EditorView,
  edge: 'end' | 'start',
  x: number
): EdgeLineResult => {
  const { doc } = view.state;
  const line = edge === 'start' ? doc.line(1) : doc.line(doc.lines);
  const edgeOffset = edge === 'start' ? line.from : line.to;
  if (line.length === 0) return { offset: edgeOffset };
  const boundaries: number[] = [];

  for (const range of view.visibleRanges) {
    const from = Math.max(range.from, line.from);
    const to = Math.min(range.to, line.to);
    for (let index = from - line.from; index <= to - line.from;) {
      boundaries.push(line.from + index);
      if (index >= line.length) break;
      index = findClusterBreak(line.text, index);
    }
  }
  type Candidate = CaretGeometry & {
    assoc?: -1 | 1;
    index: number;
    offset: number;
  };
  const candidates = new Map<number, Candidate | null>();
  const read = (index: number) => {
    let candidate = candidates.get(index);
    if (candidate === undefined) {
      const bound = boundaries[index];
      const caret = bound !== undefined ? drawnCaret(view, bound) : null;
      candidate =
        caret === null || bound === undefined
          ? null
          : { ...caret, index, offset: bound };
      candidates.set(index, candidate);
    }
    return candidate;
  };
  const nearestDrawnCandidate = (index: number, low: number, high: number) => {
    for (let step = 0; index - step > low || index + step < high; step++) {
      const below = index - step > low ? read(index - step) : null;
      if (below) return below;
      const above = index + step < high ? read(index + step) : null;
      if (above) return above;
    }
    return null;
  };
  const lastBoundary = boundaries.at(-1);
  const undrawnFallback = (): EdgeLineResult => ({
    offset: view.lineWrapping
      ? edgeOffset
      : estimateOffset(view, line.from, line.text, x),
  });

  if (lastBoundary === undefined) return undrawnFallback();
  if (
    view.lineWrapping &&
    ((edge === 'start' && (boundaries[0] ?? 0) > line.from) ||
      (edge === 'end' && lastBoundary < line.to))
  ) {
    return { offset: edgeOffset };
  }

  const first = nearestDrawnCandidate(0, -1, boundaries.length);
  if (!first) return undrawnFallback();
  const last =
    nearestDrawnCandidate(boundaries.length - 1, -1, boundaries.length) ??
    first;

  const isRtl = RIGHT_TO_LEFT.test(line.text);
  const searchRowByX = (rowStart: Candidate, rowEnd: Candidate) => {
    if (isRtl) {
      const list: Array<Candidate | null> = [];
      for (let { index } = rowStart; index <= rowEnd.index; index++) {
        list.push(read(index));
      }
      return list;
    }
    let low = rowStart;
    let high = rowEnd;
    if (low.left >= x) high = low;
    else if (high.left < x) low = high;
    while (high.index - low.index > 1) {
      const middle = nearestDrawnCandidate(
        (low.index + high.index) >> 1,
        low.index,
        high.index
      );
      if (!middle) break;
      if (middle.left < x) low = middle;
      else high = middle;
    }
    return [low, high];
  };

  if (view.lineWrapping) {
    let rowStart = first;
    let rowEnd = last;
    let trailingWrap: Candidate | null = null;
    let wrappedRowStart = false;

    if (edge === 'start') {
      if (!sameVisualRow(last, first)) {
        let low = first;
        let high = last;
        while (high.index - low.index > 1) {
          const middle = nearestDrawnCandidate(
            (low.index + high.index) >> 1,
            low.index,
            high.index
          );
          if (!middle) break;
          if (sameVisualRow(middle, first)) low = middle;
          else high = middle;
        }
        rowEnd = low;
        const trailing = textCaretOnSide(view, high.offset, -1, true);
        if (trailing && sameVisualRow(trailing, first)) {
          trailingWrap = {
            ...trailing,
            assoc: -1,
            index: high.index,
            offset: high.offset,
          };
        }
      }
    } else if (!sameVisualRow(first, last)) {
      let low = first;
      let high = last;
      while (high.index - low.index > 1) {
        const middle = nearestDrawnCandidate(
          (low.index + high.index) >> 1,
          low.index,
          high.index
        );
        if (!middle) break;
        if (sameVisualRow(middle, last)) high = middle;
        else low = middle;
      }
      rowStart = high;
      wrappedRowStart = true;
    }

    const found = searchRowByX(rowStart, rowEnd);
    if (trailingWrap) found.push(trailingWrap);
    const nearest = found
      .filter((candidate): candidate is Candidate => !!candidate)
      .reduce((a, b) => (Math.abs(b.left - x) < Math.abs(a.left - x) ? b : a));

    return {
      assoc:
        nearest.assoc ??
        (wrappedRowStart && nearest.index === rowStart.index ? 1 : undefined),
      offset: nearest.offset,
    };
  }

  const found = searchRowByX(first, last);
  const nearest = found
    .filter((candidate): candidate is Candidate => !!candidate)
    .reduce((a, b) => (Math.abs(b.left - x) < Math.abs(a.left - x) ? b : a));
  const beyond =
    (x < first.left && (boundaries[0] ?? 0) > line.from) ||
    (x > last.left && lastBoundary < line.to);

  return {
    offset: beyond
      ? estimateOffset(view, line.from, line.text, x)
      : nearest.offset,
  };
};

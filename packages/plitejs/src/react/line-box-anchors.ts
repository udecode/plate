import {
  type Descendant,
  type Editor,
  ElementApi,
  type NamedRootKey,
  PathApi,
  TextApi,
} from '..';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../core/editor-runtime';
import { subscribeEditorViewState } from '../core/public-state';
import { subscribeShownViewUse } from '../core/root-target';
import {
  createViewportRect,
  EDITOR_TO_ELEMENT,
  type ViewportRect,
} from '../dom/internal';
import { subscribeEditorDOMScope } from '../dom/plugin/dom-editor';
import {
  type AnchorGeometry,
  type AnchorGeometryOptions,
  isNumberWithin,
  isRectWithin,
  measureElementAnchorGeometryWithFrame,
  measureOffscreenHeightMapAnchorGeometry,
  type NodeAnchorTarget,
  resolveAnchorElement,
  resolveOffscreenTargetPath,
  resolveViewAndEditable,
} from './anchor-geometry';
import {
  createGeometryFrameReadCache,
  enqueueGeometryBatchTask,
  type GeometryFrameReadCache,
  projectViewportRectToContainer,
} from './geometry-frame.internal';
import { toViewportRect, unionRects } from './range-geometry';
import { subscribeHeightMapAnchorHost } from './viewport-bridge';

const VOID_SENTINEL = '\uFFFC';
const DEFAULT_EPSILON = 0.0005;

const validateEpsilon = (value: number | undefined): number => {
  const resolved = value ?? DEFAULT_EPSILON;

  if (
    typeof resolved !== 'number' ||
    !Number.isFinite(resolved) ||
    resolved < 0
  ) {
    throw new RangeError(
      'Line-box anchor epsilon must be a non-negative finite number.'
    );
  }

  return resolved;
};

const isHighSurrogate = (code: number) => code >= 0xd8_00 && code <= 0xdb_ff;
const isLowSurrogate = (code: number) => code >= 0xdc_00 && code <= 0xdf_ff;

/** One visual line box inside a mounted text-bearing block. */
export type LineBox = Readonly<{
  /** Exclusive UTF-16 offset in `LineBoxAnchors.text` (`\uFFFC` per inline void). */
  endOffset: number;
  /** 0-based visual line index inside the block. */
  index: number;
  /** Line bounding box in unscaled container padding-box pixels (`null` under rotated/skewed/zero-scale container). */
  relativeRect: ViewportRect | null;
  /** Inclusive UTF-16 offset in `LineBoxAnchors.text`. */
  startOffset: number;
  /** Line bounding box in viewport coordinates. */
  viewportRect: ViewportRect;
}>;

/**
 * Visual line-box snapshot for an AST block target.
 *
 * When the block is virtualized off-screen (`blockGeometry.estimated === true`),
 * `lines` is empty `[]` because no live DOM line wrapping exists.
 */
export type LineBoxAnchors = Readonly<{
  blockGeometry: AnchorGeometry;
  lines: readonly LineBox[];
  text: string;
}>;

/** AST block targets accepted by `LineBoxAnchors` APIs (excludes raw elements and named chrome). */
export type LineBoxAnchorTarget = Exclude<
  NodeAnchorTarget,
  | Readonly<{ id: string; kind: 'named' }>
  | Readonly<{ element: HTMLElement | null; kind: 'element' }>
>;

/** Imperative subscription controller for one block's visual line boxes. */
export type LineBoxAnchorsOwner = Readonly<{
  activate: () => () => void;
  getServerSnapshot: () => null;
  getSnapshot: () => LineBoxAnchors | null;
  measureNow: () => LineBoxAnchors | null;
  refresh: () => void;
  subscribe: (
    listener: (snapshot: LineBoxAnchors | null) => void
  ) => () => void;
}>;

type LineBoxAnchorsOwnerInternal = LineBoxAnchorsOwner &
  Readonly<{
    reconcile: (target: LineBoxAnchorTarget | null, epsilon: number) => void;
  }>;

type DOMTextPiece =
  | Readonly<{
      end: number;
      kind: 'text';
      length: number;
      node: Text;
      start: number;
    }>
  | Readonly<{
      element: Element;
      end: number;
      kind: 'element';
      start: number;
    }>;

const isInlineVoidElement = (element: Element) =>
  element.getAttribute('data-editor-node') === 'element' &&
  element.getAttribute('data-editor-inline') === 'true' &&
  element.getAttribute('data-editor-void') === 'true';

const isReplaceDecorationElement = (element: Element) =>
  element.getAttribute('data-editor-decoration-replace') === 'true' ||
  element.hasAttribute('data-editor-replace-start');

const isWidgetDecorationElement = (element: Element) =>
  element.getAttribute('data-editor-decoration-widget') === 'true';

const linearizeModelBlockText = (view: Editor, node: Descendant): string => {
  if (TextApi.isText(node)) return node.text;

  const { schema } = view.read;
  const parts: string[] = [];

  const visit = (cur: Descendant) => {
    if (TextApi.isText(cur)) {
      parts.push(cur.text);
      return;
    }
    if (!ElementApi.isElement(cur)) return;
    if (schema.isVoid(cur)) {
      parts.push(VOID_SENTINEL);
      return;
    }
    for (const child of cur.children) {
      visit(child);
    }
  };

  if (ElementApi.isElement(node)) {
    for (const child of node.children) {
      visit(child);
    }
  }

  return parts.join('');
};

/**
 * Collect ordered DOM pieces covering model text, `#5` inline replace
 * decorations, and inline voids inside `blockElement`, skipping `#5` widgets
 * and `[data-editor-zero-width]` caret placeholders.
 */
const collectBlockDOMPieces = (blockElement: HTMLElement): DOMTextPiece[] => {
  const pieces: DOMTextPiece[] = [];
  const remainingByLengthOwner = new Map<Element, number>();
  let cursor = 0;

  const visit = (node: Element, inText: boolean) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        if (!inText) continue;

        const textNode = child as Text;
        const owner = node.closest('[data-editor-length]');
        const remaining =
          owner === null
            ? textNode.length
            : (remainingByLengthOwner.get(owner) ??
              Number(owner.getAttribute('data-editor-length')));
        const length = Math.max(0, Math.min(textNode.length, remaining));

        if (owner) remainingByLengthOwner.set(owner, remaining - length);
        if (length > 0) {
          pieces.push({
            end: cursor + length,
            kind: 'text',
            length,
            node: textNode,
            start: cursor,
          });
          cursor += length;
        }
        continue;
      }

      if (child.nodeType !== 1) continue;
      const el = child as Element;

      if (
        el.hasAttribute('data-editor-zero-width') ||
        isWidgetDecorationElement(el)
      ) {
        continue;
      }

      if (isInlineVoidElement(el)) {
        pieces.push({
          element: el,
          end: cursor + 1,
          kind: 'element',
          start: cursor,
        });
        cursor += 1;
        continue;
      }

      if (isReplaceDecorationElement(el)) {
        const declared = Number(el.getAttribute('data-editor-length'));
        const length =
          Number.isSafeInteger(declared) && declared > 0 ? declared : 1;

        pieces.push({
          element: el,
          end: cursor + length,
          kind: 'element',
          start: cursor,
        });
        cursor += length;
        continue;
      }

      if (el.getAttribute('contenteditable') === 'false') continue;

      visit(el, inText || el.getAttribute('data-editor-node') === 'text');
    }
  };

  visit(
    blockElement,
    blockElement.getAttribute('data-editor-node') === 'text' ||
      blockElement.hasAttribute('data-editor-string')
  );

  return pieces;
};

/**
 * Band-aware predicate: returns true only when `candidate` starts on a visual
 * line below `head`. Keeps tall baseline-aligned inline voids grouped with
 * shorter same-line text (whose vertical band stays contained within the void),
 * while separating tight-leading wrapped lines (e.g. `36px/40px` headings or
 * `16px/1` CJK text) whose top, bottom, and midpoint all advance downward.
 */
const isVisuallyBelowLine = (
  head: ViewportRect,
  candidate: ViewportRect
): boolean => {
  if (candidate.top >= head.bottom - 1) return true;

  const headMid = head.top + head.height * 0.5;
  const candMid = candidate.top + candidate.height * 0.5;
  const minHeight = Math.min(head.height, candidate.height);

  return (
    candidate.top > head.top + 1 &&
    candidate.bottom > head.bottom + 1 &&
    candMid - headMid >= Math.max(1, minHeight * 0.5)
  );
};

const rectsOverlapSingleBand = (rects: readonly ViewportRect[]): boolean => {
  if (rects.length <= 1) return true;

  const first = rects[0];

  for (let i = 1; i < rects.length; i += 1) {
    const prev = rects[i - 1];
    const cur = rects[i];

    if (
      isVisuallyBelowLine(prev, cur) ||
      isVisuallyBelowLine(cur, prev) ||
      isVisuallyBelowLine(first, cur) ||
      isVisuallyBelowLine(cur, first)
    ) {
      return false;
    }
  }

  return true;
};

const safeRangeClientRects = (domRange: globalThis.Range): ViewportRect[] =>
  typeof domRange.getClientRects === 'function'
    ? Array.from(domRange.getClientRects(), toViewportRect)
    : [];

const safeRangeBoundingRect = (
  domRange: globalThis.Range
): ViewportRect | null =>
  typeof domRange.getBoundingClientRect === 'function'
    ? toViewportRect(domRange.getBoundingClientRect())
    : null;

const measurePieceRangeRect = (
  doc: Document,
  domRange: globalThis.Range,
  pieces: readonly DOMTextPiece[],
  from: number,
  to: number
): ViewportRect | null => {
  const rects: ViewportRect[] = [];

  for (const piece of pieces) {
    if (piece.end <= from) continue;
    if (piece.start >= to) break;

    if (piece.kind === 'element') {
      const r = toViewportRect(piece.element.getBoundingClientRect());

      if (r.width > 0 || r.height > 0) rects.push(r);
    } else {
      const startOff = Math.max(0, from - piece.start);
      const endOff = Math.min(piece.length, to - piece.start);

      if (endOff > startOff) {
        domRange.setStart(piece.node, startOff);
        domRange.setEnd(piece.node, endOff);
        const clientRects = safeRangeClientRects(domRange);

        for (const r of clientRects) {
          if (r.width > 0 || r.height > 0) rects.push(r);
        }
      }
    }
  }

  return unionRects(rects);
};

const extractVisualLines = (
  blockElement: HTMLElement,
  blockViewportRect: ViewportRect,
  text: string,
  container: HTMLElement | null,
  cache: GeometryFrameReadCache,
  blockScaleX: number,
  blockScaleY: number
): readonly LineBox[] => {
  const frame = container ? cache.getContainerFrame(container) : null;
  const toRelative = (vp: ViewportRect): ViewportRect | null =>
    container ? projectViewportRectToContainer(vp, frame) : vp;
  const doc = blockElement.ownerDocument;
  const computed = doc.defaultView?.getComputedStyle?.(blockElement) ?? null;
  const parsedPaddingLeft = computed
    ? Number.parseFloat(computed.paddingLeft)
    : Number.NaN;
  const parsedBorderLeft = computed
    ? Number.parseFloat(computed.borderLeftWidth)
    : Number.NaN;
  const parsedPaddingTop = computed
    ? Number.parseFloat(computed.paddingTop)
    : Number.NaN;
  const parsedBorderTop = computed
    ? Number.parseFloat(computed.borderTopWidth)
    : Number.NaN;
  const parsedLineHeight = computed
    ? Number.parseFloat(computed.lineHeight)
    : Number.NaN;
  const contentLeft =
    blockViewportRect.left +
    ((Number.isFinite(parsedBorderLeft) ? parsedBorderLeft : 0) +
      (Number.isFinite(parsedPaddingLeft) ? parsedPaddingLeft : 0)) *
      blockScaleX;
  const contentTop =
    blockViewportRect.top +
    ((Number.isFinite(parsedBorderTop) ? parsedBorderTop : 0) +
      (Number.isFinite(parsedPaddingTop) ? parsedPaddingTop : 0)) *
      blockScaleY;
  const cssLineStep =
    Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
      ? parsedLineHeight * blockScaleY
      : null;

  const makeEmptyLineRect = (prevLine: LineBox | undefined): ViewportRect => {
    const left = contentLeft;
    const height = prevLine
      ? prevLine.viewportRect.height
      : (cssLineStep ?? Math.max(0, blockViewportRect.height));
    const step = cssLineStep ?? height;
    const top = prevLine ? prevLine.viewportRect.top + step : contentTop;

    return createViewportRect(left, top, left, top + height);
  };

  // Empty block: return one zero-width caret line box.
  if (text.length === 0) {
    const caretEl =
      blockElement.querySelector<HTMLElement>('[data-editor-zero-width]') ??
      blockElement.querySelector<HTMLElement>('[data-editor-node="text"]');
    const raw = caretEl
      ? toViewportRect(caretEl.getBoundingClientRect())
      : blockViewportRect;
    const caretRect = createViewportRect(
      caretEl ? raw.left : contentLeft,
      caretEl ? raw.top : contentTop,
      caretEl ? raw.left : contentLeft,
      raw.bottom > raw.top
        ? raw.bottom
        : contentTop + (cssLineStep ?? Math.max(0, blockViewportRect.height))
    );

    return Object.freeze([
      Object.freeze({
        endOffset: 0,
        index: 0,
        relativeRect: toRelative(caretRect),
        startOffset: 0,
        viewportRect: caretRect,
      }),
    ]);
  }

  const pieces = collectBlockDOMPieces(blockElement);

  if (pieces.length === 0) return Object.freeze([]);

  const domRange = doc.createRange();
  const lastPiece = pieces.at(-1);

  if (!lastPiece) return Object.freeze([]);

  const totalMeasuredLength = lastPiece.end;
  const size = Math.min(text.length, totalMeasuredLength);

  if (size === 0) return Object.freeze([]);

  const hasHardNewline = text.includes('\n');
  const hasAtomicElement = pieces.some((p) => p.kind === 'element');

  // O(1) single-line fast path: strictly gated on no '\n', no inline voids/replaces,
  // and all client rects overlapping one visual band.
  if (!hasHardNewline && !hasAtomicElement && pieces.length === 1) {
    const only = pieces[0];

    if (only.kind === 'text') {
      domRange.setStart(only.node, 0);
      domRange.setEnd(only.node, Math.min(only.length, size));
      const rawRects = safeRangeClientRects(domRange).filter(
        (r) => r.width > 0 || r.height > 0
      );

      if (rawRects.length > 0 && rectsOverlapSingleBand(rawRects)) {
        const lineRect = unionRects(rawRects);

        if (lineRect) {
          return Object.freeze([
            Object.freeze({
              endOffset: size,
              index: 0,
              relativeRect: toRelative(lineRect),
              startOffset: 0,
              viewportRect: lineRect,
            }),
          ]);
        }
      }
    }
  }

  const snapToCodePointStart = (offset: number): number => {
    if (
      offset > 0 &&
      offset < size &&
      isLowSurrogate(text.charCodeAt(offset)) &&
      isHighSurrogate(text.charCodeAt(offset - 1))
    ) {
      return offset - 1;
    }

    return offset;
  };

  const charRectCache = new Map<number, ViewportRect | null>();
  const readCharRect = (rawOffset: number): ViewportRect | null => {
    const offset = snapToCodePointStart(rawOffset);

    if (charRectCache.has(offset)) return charRectCache.get(offset) ?? null;

    let result: ViewportRect | null = null;

    for (const piece of pieces) {
      if (offset < piece.start || offset >= piece.end) continue;
      if (piece.kind === 'element') {
        result = toViewportRect(piece.element.getBoundingClientRect());
      } else {
        const local = offset - piece.start;
        const unitSpan =
          local + 1 < piece.length &&
          isHighSurrogate(piece.node.data.charCodeAt(local)) &&
          isLowSurrogate(piece.node.data.charCodeAt(local + 1))
            ? 2
            : 1;

        domRange.setStart(piece.node, local);
        domRange.setEnd(piece.node, Math.min(piece.length, local + unitSpan));
        const r = safeRangeBoundingRect(domRange);

        result = r && (r.width > 0 || r.height > 0) ? r : null;
      }
      break;
    }

    charRectCache.set(offset, result);

    return result;
  };

  // Split first on hard '\n' boundaries (preserving a trailing empty line after terminal '\n').
  const hardSegments: Array<{ end: number; start: number }> = [];
  let segStart = 0;

  for (let i = 0; i < size; i += 1) {
    if (text.charCodeAt(i) === 10) {
      hardSegments.push({ end: i + 1, start: segStart });
      segStart = i + 1;
    }
  }
  if (segStart < size || (size > 0 && text.charCodeAt(size - 1) === 10)) {
    hardSegments.push({ end: size, start: segStart });
  }

  const lines: LineBox[] = [];

  for (const seg of hardSegments) {
    if (seg.start === seg.end) {
      const emptyRect = makeEmptyLineRect(lines.at(-1));

      lines.push(
        Object.freeze({
          endOffset: seg.end,
          index: lines.length,
          relativeRect: toRelative(emptyRect),
          startOffset: seg.start,
          viewportRect: emptyRect,
        })
      );
      continue;
    }

    const contentEnd =
      seg.end > seg.start && text.charCodeAt(seg.end - 1) === 10
        ? seg.end - 1
        : seg.end;

    let cursor = seg.start;

    while (cursor < contentEnd) {
      // Find first rendered offset in [cursor, contentEnd)
      let headAt = cursor;
      let headRect: ViewportRect | null = null;

      while (headAt < contentEnd) {
        const r = readCharRect(headAt);

        if (r && (r.width > 0 || r.height > 0)) {
          headRect = r;
          break;
        }
        headAt += 1;
      }

      if (!headRect) {
        const fallback = createViewportRect(
          contentLeft,
          contentTop,
          contentLeft,
          blockViewportRect.bottom
        );

        lines.push(
          Object.freeze({
            endOffset: seg.end,
            index: lines.length,
            relativeRect: toRelative(fallback),
            startOffset: cursor,
            viewportRect: fallback,
          })
        );
        cursor = seg.end;
        break;
      }

      // Scan backward from contentEnd - 1 so a trailing zero-width char never
      // masks wrapped lines earlier in the segment.
      let tailAt = contentEnd - 1;
      let tailRect: ViewportRect | null = null;

      while (tailAt > headAt) {
        const r = readCharRect(tailAt);

        if (r && (r.width > 0 || r.height > 0)) {
          tailRect = r;
          break;
        }
        tailAt -= 1;
      }

      let lineEnd = contentEnd;

      // Only binary-search when the segment actually wraps below headRect.
      if (tailRect && isVisuallyBelowLine(headRect, tailRect)) {
        const headStep =
          headAt + 1 < contentEnd &&
          isHighSurrogate(text.charCodeAt(headAt)) &&
          isLowSurrogate(text.charCodeAt(headAt + 1))
            ? 2
            : 1;
        let low = Math.min(contentEnd, headAt + headStep);
        let high = contentEnd;

        while (low < high) {
          const mid = (low + high) >>> 1;
          let probe = snapToCodePointStart(mid);
          let probeRect: ViewportRect | null = null;

          while (probe < contentEnd) {
            const r = readCharRect(probe);

            if (r && (r.width > 0 || r.height > 0)) {
              probeRect = r;
              break;
            }
            probe += 1;
          }

          if (probeRect && isVisuallyBelowLine(headRect, probeRect)) {
            high = mid;
          } else {
            low = mid + 1;
          }
        }
        lineEnd = Math.max(headAt + headStep, low);
        // Never split inside a UTF-16 surrogate pair.
        if (
          lineEnd > cursor &&
          lineEnd < contentEnd &&
          isLowSurrogate(text.charCodeAt(lineEnd)) &&
          isHighSurrogate(text.charCodeAt(lineEnd - 1))
        ) {
          lineEnd += 1;
        }
      }

      const finalEnd = lineEnd === contentEnd ? seg.end : lineEnd;
      const lineRect =
        measurePieceRangeRect(doc, domRange, pieces, cursor, lineEnd) ??
        headRect;

      lines.push(
        Object.freeze({
          endOffset: finalEnd,
          index: lines.length,
          relativeRect: toRelative(lineRect),
          startOffset: cursor,
          viewportRect: lineRect,
        })
      );

      cursor = lineEnd;
    }

    // Handle a segment consisting solely of a bare '\n'.
    if (contentEnd === seg.start && seg.end > seg.start) {
      const nlRect = makeEmptyLineRect(lines.at(-1));

      lines.push(
        Object.freeze({
          endOffset: seg.end,
          index: lines.length,
          relativeRect: toRelative(nlRect),
          startOffset: seg.start,
          viewportRect: nlRect,
        })
      );
    }
  }

  return Object.freeze(lines);
};

const areLineBoxTargetsEqual = (
  left: LineBoxAnchorTarget | null,
  right: LineBoxAnchorTarget | null
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;

  if (left.kind === 'node-key' && right.kind === 'node-key') {
    return left.key === right.key && left.root === right.root;
  }
  if (left.kind === 'node-id' && right.kind === 'node-id') {
    return left.id === right.id && left.root === right.root;
  }
  if (left.kind === 'node-path' && right.kind === 'node-path') {
    return PathApi.equals(left.path, right.path) && left.root === right.root;
  }
  if (left.kind === 'anchor' && right.kind === 'anchor') {
    return left.anchor === right.anchor;
  }

  return false;
};

const isLineBoxAnchorsEqual = (
  left: LineBoxAnchors | null,
  right: LineBoxAnchors | null,
  epsilon: number
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.text !== right.text ||
    left.lines.length !== right.lines.length ||
    left.blockGeometry.estimated !== right.blockGeometry.estimated ||
    left.blockGeometry.visible !== right.blockGeometry.visible ||
    !isNumberWithin(
      left.blockGeometry.containerScaleX,
      right.blockGeometry.containerScaleX,
      epsilon
    ) ||
    !isNumberWithin(
      left.blockGeometry.containerScaleY,
      right.blockGeometry.containerScaleY,
      epsilon
    ) ||
    !isRectWithin(
      left.blockGeometry.viewportRect,
      right.blockGeometry.viewportRect,
      epsilon
    ) ||
    !isRectWithin(
      left.blockGeometry.relativeRect,
      right.blockGeometry.relativeRect,
      epsilon
    )
  ) {
    return false;
  }

  for (let i = 0; i < left.lines.length; i += 1) {
    const a = left.lines[i];
    const b = right.lines[i];

    if (
      a.index !== b.index ||
      a.startOffset !== b.startOffset ||
      a.endOffset !== b.endOffset ||
      !isRectWithin(a.viewportRect, b.viewportRect, epsilon) ||
      !isRectWithin(a.relativeRect, b.relativeRect, epsilon)
    ) {
      return false;
    }
  }

  return true;
};

const requestedRootOfLineTarget = (
  editor: EditorRuntimeCarrier,
  target: LineBoxAnchorTarget
): NamedRootKey | undefined =>
  target.kind === 'anchor'
    ? (target.anchor.root ?? getEditorRuntimeRoot(editor as unknown as Editor))
    : (target.root ?? getEditorRuntimeRoot(editor as unknown as Editor));

const measureLineBoxAnchorsWithCache = (
  editor: EditorRuntimeCarrier,
  target: LineBoxAnchorTarget,
  container: HTMLElement | null,
  editableOverride: HTMLElement | null,
  explicitClipRect: ViewportRect | null | undefined,
  cache: GeometryFrameReadCache
): LineBoxAnchors | null => {
  const requestedRoot = requestedRootOfLineTarget(editor, target);
  const resolved = resolveViewAndEditable(
    editor,
    editableOverride,
    requestedRoot
  );

  if (!resolved) return null;

  const { editable, view } = resolved;
  const path = resolveOffscreenTargetPath(view, target, requestedRoot);

  if (!path) return null;

  const entry = view.read((state) => state.nodes.get(path));

  if (!entry) return null;
  const [modelNode] = entry;

  if (!ElementApi.isElement(modelNode) && !TextApi.isText(modelNode)) {
    return null;
  }

  const text = linearizeModelBlockText(view, modelNode);
  const element = resolveAnchorElement(view, target, editable);

  if (!element) {
    const estimatedBlock = measureOffscreenHeightMapAnchorGeometry(
      view,
      editable,
      target,
      requestedRoot,
      container,
      {
        containerFrame: container ? cache.getContainerFrame(container) : null,
        editableFrame: cache.getContainerFrame(editable),
      }
    );

    if (!estimatedBlock) return null;

    return Object.freeze({
      blockGeometry: estimatedBlock,
      lines: Object.freeze([]),
      text,
    });
  }

  const containerFrame = container ? cache.getContainerFrame(container) : null;
  const editableFrame = cache.getContainerFrame(editable);
  const clipResult =
    explicitClipRect === undefined && element === editable
      ? cache.getClipResult(editable)
      : undefined;
  const blockGeometry = measureElementAnchorGeometryWithFrame(element, {
    clipRect: explicitClipRect,
    clipResult,
    container,
    containerFrame,
  });
  const lines = extractVisualLines(
    element,
    blockGeometry.viewportRect,
    text,
    container,
    cache,
    editableFrame?.scaleX ?? blockGeometry.containerScaleX ?? 1,
    editableFrame?.scaleY ?? blockGeometry.containerScaleY ?? 1
  );

  return Object.freeze({
    blockGeometry,
    lines,
    text,
  });
};

/** Synchronously measure the visual line boxes of one AST block target. */
export const measureLineBoxAnchors = (
  editor: EditorRuntimeCarrier,
  target: LineBoxAnchorTarget,
  options?: Readonly<{
    clipRect?: ViewportRect | null;
    container?: HTMLElement | null;
    editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null =>
  measureLineBoxAnchorsWithCache(
    editor,
    target,
    options?.container ?? null,
    options?.editable ?? null,
    options?.clipRect,
    createGeometryFrameReadCache()
  );

/**
 * Create an imperative single-frame (`#17` `requestMeasure`) subscription owner
 * for one block's visual `LineBoxAnchors`.
 */
export const createLineBoxAnchorsOwner = (
  editor: EditorRuntimeCarrier,
  initialTarget: LineBoxAnchorTarget | null,
  options?: AnchorGeometryOptions
): LineBoxAnchorsOwner => {
  const listeners = new Set<(snapshot: LineBoxAnchors | null) => void>();
  const batchKey = {};
  let activeLeases = 0;
  let currentTarget: LineBoxAnchorTarget | null = initialTarget;
  let epsilon = validateEpsilon(options?.epsilon);
  let snapshot: LineBoxAnchors | null = null;
  let cancelBatch: (() => void) | null = null;

  let boundEditable: HTMLElement | null = null;
  let boundView: Editor | null = null;
  let observedContainer: HTMLElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let unsubscribeCommit: (() => void) | null = null;
  let unsubscribeViewState: (() => void) | null = null;
  let unsubscribeDOMScope: (() => void) | null = null;
  let unsubscribeViewUse: (() => void) | null = null;
  let unsubscribeHeightMap: (() => void) | null = null;
  let detachWindowListeners: (() => void) | null = null;

  const computeNow = (cache: GeometryFrameReadCache): LineBoxAnchors | null => {
    if (!currentTarget) return null;

    return measureLineBoxAnchorsWithCache(
      editor,
      currentTarget,
      options?.containerRef?.current ?? null,
      options?.editableRef?.current ?? null,
      undefined,
      cache
    );
  };

  const publish = (next: LineBoxAnchors | null) => {
    if (isLineBoxAnchorsEqual(snapshot, next, epsilon)) return;
    snapshot = next;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener(next);
    }
  };

  const scheduleMeasure = () => {
    if (activeLeases === 0) return;

    syncDomBindings();
    const targetView = boundView ?? (editor as unknown as Editor);

    cancelBatch?.();
    cancelBatch = enqueueGeometryBatchTask(targetView, batchKey, {
      read: (cache) => computeNow(cache),
      write: (next) => {
        cancelBatch = null;
        if (activeLeases === 0) return;
        publish(next as LineBoxAnchors | null);
      },
    });
  };

  const cleanupBindings = () => {
    cancelBatch?.();
    cancelBatch = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    mutationObserver?.disconnect();
    mutationObserver = null;
    unsubscribeCommit?.();
    unsubscribeCommit = null;
    unsubscribeViewState?.();
    unsubscribeViewState = null;
    unsubscribeHeightMap?.();
    unsubscribeHeightMap = null;
    detachWindowListeners?.();
    detachWindowListeners = null;
    boundEditable = null;
    boundView = null;
    observedContainer = null;
  };

  const syncDomBindings = () => {
    const requestedRoot = currentTarget
      ? requestedRootOfLineTarget(editor, currentTarget)
      : undefined;
    const resolved = resolveViewAndEditable(
      editor,
      options?.editableRef?.current ?? null,
      requestedRoot
    );
    const nextEditable = resolved?.editable ?? null;
    const nextView = resolved?.view ?? null;
    const nextContainer = options?.containerRef?.current ?? null;

    if (
      nextEditable === boundEditable &&
      nextView === boundView &&
      nextContainer === observedContainer
    ) {
      return;
    }

    cleanupBindings();
    boundEditable = nextEditable;
    boundView = nextView;
    observedContainer = nextContainer;

    if (!nextEditable || !nextView) return;
    if (EDITOR_TO_ELEMENT.get(nextView) !== nextEditable) return;

    unsubscribeCommit = nextView.subscribeCommit(() => scheduleMeasure());
    unsubscribeViewState = subscribeEditorViewState(nextView, () =>
      scheduleMeasure()
    );
    unsubscribeHeightMap = subscribeHeightMapAnchorHost(nextEditable, () =>
      scheduleMeasure()
    );

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => scheduleMeasure());
      resizeObserver.observe(nextEditable);
      if (nextContainer && nextContainer !== nextEditable) {
        resizeObserver.observe(nextContainer);
      }
    }

    if (typeof MutationObserver === 'function') {
      mutationObserver = new MutationObserver(() => scheduleMeasure());
      mutationObserver.observe(nextEditable, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
      if (nextContainer && nextContainer !== nextEditable) {
        mutationObserver.observe(nextContainer, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }

    const doc = nextEditable.ownerDocument;
    const win = doc.defaultView;
    const onLayoutChange = () => scheduleMeasure();

    doc.addEventListener('scroll', onLayoutChange, true);
    doc.addEventListener('load', onLayoutChange, true);
    win?.addEventListener('resize', onLayoutChange);
    win?.visualViewport?.addEventListener('resize', onLayoutChange);
    win?.visualViewport?.addEventListener('scroll', onLayoutChange);
    const { fonts } = doc;

    fonts?.addEventListener?.('loadingdone', onLayoutChange);

    detachWindowListeners = () => {
      doc.removeEventListener('scroll', onLayoutChange, true);
      doc.removeEventListener('load', onLayoutChange, true);
      win?.removeEventListener('resize', onLayoutChange);
      win?.visualViewport?.removeEventListener('resize', onLayoutChange);
      win?.visualViewport?.removeEventListener('scroll', onLayoutChange);
      fonts?.removeEventListener?.('loadingdone', onLayoutChange);
    };
  };

  const ownerApi: LineBoxAnchorsOwnerInternal = {
    activate() {
      activeLeases += 1;
      if (activeLeases === 1) {
        const owner = getEditorRuntimeOwner(editor);

        unsubscribeDOMScope = subscribeEditorDOMScope(owner, () =>
          scheduleMeasure()
        );
        unsubscribeViewUse = subscribeShownViewUse(owner, () =>
          scheduleMeasure()
        );
        syncDomBindings();
        publish(computeNow(createGeometryFrameReadCache()));
      }

      let released = false;

      return () => {
        if (released) return;
        released = true;
        activeLeases -= 1;
        if (activeLeases === 0) {
          unsubscribeDOMScope?.();
          unsubscribeDOMScope = null;
          unsubscribeViewUse?.();
          unsubscribeViewUse = null;
          cleanupBindings();
        }
      };
    },
    getServerSnapshot: () => null,
    getSnapshot: () => snapshot,
    measureNow() {
      const next = computeNow(createGeometryFrameReadCache());

      if (activeLeases > 0) publish(next);

      return next;
    },
    reconcile(nextTarget, nextEpsilon) {
      const validatedEpsilon = validateEpsilon(nextEpsilon);
      const targetChanged = !areLineBoxTargetsEqual(currentTarget, nextTarget);
      const epsilonChanged = epsilon !== validatedEpsilon;

      if (!targetChanged && !epsilonChanged) return;

      cancelBatch?.();
      cancelBatch = null;
      currentTarget = nextTarget;
      epsilon = validatedEpsilon;

      if (activeLeases > 0) {
        syncDomBindings();
        publish(computeNow(createGeometryFrameReadCache()));
      }
    },
    refresh() {
      if (activeLeases > 0) scheduleMeasure();
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return ownerApi;
};

/** @internal */
export const reconcileLineBoxAnchorsOwner = (
  owner: LineBoxAnchorsOwner,
  target: LineBoxAnchorTarget | null,
  epsilon?: number
) => {
  (owner as LineBoxAnchorsOwnerInternal).reconcile(
    target,
    epsilon ?? DEFAULT_EPSILON
  );
};

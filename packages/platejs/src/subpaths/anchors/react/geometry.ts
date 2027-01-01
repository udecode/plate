import {
  byId,
  type Editor,
  elementOf,
  ends,
  isCollapsed,
  type NodeKey,
  type Point,
  relocateTextQuoteAnchor,
  span,
  type Span,
  type TextQuoteAnchor,
} from '../../../core';
import { recall } from '../../../core/recall';
import { selectionRoot } from '../../../core/tree-selection';
import {
  getEditableElement,
  type Mounted,
  mountedOf,
  mountsOf,
  resolveDOMNode,
} from '../../../dom';
import { caretBox } from '../../../dom/focus';
import type {
  AnchorGeometry,
  LineBox,
  LineBoxAnchors,
  LineBoxAnchorTarget,
  NodeAnchorTarget,
  RangeAnchorGeometry,
  RangeAnchorStatus,
  RangeAnchorTarget,
  RangeRects,
  ViewportRect,
} from './types';

const NAMED_ANCHORS = new WeakMap<Editor, Map<string, HTMLElement>>();
const NAMED_ANCHOR_LISTENERS = new WeakMap<Editor, Set<() => void>>();

export function setNamedAnchor(
  editor: Editor,
  key: string,
  el: HTMLElement | null
): void {
  let map = NAMED_ANCHORS.get(editor);
  if (!map) {
    if (!el) return;
    map = new Map();
    NAMED_ANCHORS.set(editor, map);
  }
  if (el) map.set(key, el);
  else map.delete(key);
  const listeners = NAMED_ANCHOR_LISTENERS.get(editor);
  if (listeners) {
    for (const fn of [...listeners]) fn();
  }
}

export function subscribeNamedAnchors(
  editor: Editor,
  listener: () => void
): () => void {
  let listeners = NAMED_ANCHOR_LISTENERS.get(editor);
  if (!listeners) {
    listeners = new Set();
    NAMED_ANCHOR_LISTENERS.set(editor, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function createViewportRect(
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect {
  return Object.freeze({
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
  });
}

const domRectToViewportRect = (
  rect: Readonly<{
    bottom: number;
    height: number;
    left: number;
    right: number;
    top: number;
    width: number;
  }>
): ViewportRect =>
  Object.freeze({
    bottom: rect.bottom,
    height: rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    width: rect.width,
  });

export function unionViewportRects(
  rects: readonly ViewportRect[]
): ViewportRect | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    const { bottom: rb, left: rl, right: rr, top: rt } = r;
    if (rl < left) left = rl;
    if (rt < top) top = rt;
    if (rr > right) right = rr;
    if (rb > bottom) bottom = rb;
  }
  return createViewportRect(left, top, right, bottom);
}

export function cutViewportRect(
  box: Readonly<Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>>,
  clip: Readonly<Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>>
): ViewportRect | null {
  const left = Math.max(box.left, clip.left);
  const top = Math.max(box.top, clip.top);
  const right = Math.min(box.right, clip.right);
  const bottom = Math.min(box.bottom, clip.bottom);
  if (right < left || bottom < top) return null;
  return createViewportRect(left, top, right, bottom);
}

export function cutViewportRects(
  boxes: Iterable<
    Readonly<Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>>
  >,
  clip: Readonly<Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>>
): readonly ViewportRect[] {
  const out: ViewportRect[] = [];
  for (const box of boxes) {
    const cut = cutViewportRect(box, clip);
    if (cut && (cut.width > 0 || cut.height > 0)) out.push(cut);
  }
  return Object.freeze(out);
}

export function readElementClipRect(
  element: HTMLElement | null
): ViewportRect | null {
  if (!element || !element.isConnected) return null;
  const win = element.ownerDocument.defaultView;
  let clip = domRectToViewportRect(element.getBoundingClientRect());
  if (win) {
    const vp = createViewportRect(0, 0, win.innerWidth, win.innerHeight);
    clip = cutViewportRect(clip, vp) ?? clip;
  }
  return clip;
}

interface ContainerFrame {
  readonly paddingOriginLeft: number;
  readonly paddingOriginTop: number;
  readonly rect: ViewportRect;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
}

/** Reads viewport and scroll dimensions for a positioned overlay `container`. */
export function readContainerFrame(container: HTMLElement): ContainerFrame {
  const rect = domRectToViewportRect(container.getBoundingClientRect());
  const style =
    container.ownerDocument.defaultView?.getComputedStyle(container);
  const borderLeft = style ? Number.parseFloat(style.borderLeftWidth) || 0 : 0;
  const borderTop = style ? Number.parseFloat(style.borderTopWidth) || 0 : 0;
  const scaleX =
    container.offsetWidth > 0 ? rect.width / container.offsetWidth : 1;
  const scaleY =
    container.offsetHeight > 0 ? rect.height / container.offsetHeight : 1;
  return Object.freeze({
    paddingOriginLeft: rect.left + borderLeft * scaleX,
    paddingOriginTop: rect.top + borderTop * scaleY,
    rect,
    scaleX: Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 1,
    scaleY: Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1,
    scrollLeft: container.scrollLeft,
    scrollTop: container.scrollTop,
  });
}

function toRelativeRect(
  rect: ViewportRect,
  frame: ContainerFrame | null
): ViewportRect | null {
  if (!frame) return null;
  const left =
    (rect.left - frame.paddingOriginLeft) / frame.scaleX + frame.scrollLeft;
  const top =
    (rect.top - frame.paddingOriginTop) / frame.scaleY + frame.scrollTop;
  const width = rect.width / frame.scaleX;
  const height = rect.height / frame.scaleY;
  return createViewportRect(left, top, left + width, top + height);
}

/** Places in the viewport, with the same ones in the container and the parts of them that show. */
function geometryOf(
  { boundingRect, focusRect, rects }: RangeRects,
  frame: ContainerFrame | null,
  clipRect: ViewportRect | null
) {
  const relativeRect = toRelativeRect(boundingRect, frame);
  const visibleRect = clipRect
    ? cutViewportRect(boundingRect, clipRect)
    : boundingRect;
  return {
    ...boundingRect,
    boundingRect,
    clipRect,
    containerScaleX: frame?.scaleX ?? null,
    containerScaleY: frame?.scaleY ?? null,
    estimated: false,
    focusRect,
    layoutRect: relativeRect,
    paddingOriginLeft: frame?.paddingOriginLeft ?? 0,
    paddingOriginTop: frame?.paddingOriginTop ?? 0,
    rects,
    relativeRect,
    relativeRects: frame
      ? Object.freeze(
          rects.flatMap((each) => toRelativeRect(each, frame) ?? [])
        )
      : null,
    scaleX: frame?.scaleX ?? 1,
    scaleY: frame?.scaleY ?? 1,
    scrollLeft: frame?.scrollLeft ?? 0,
    scrollTop: frame?.scrollTop ?? 0,
    viewportRect: boundingRect,
    visible: Boolean(
      visibleRect && (visibleRect.width > 0 || visibleRect.height > 0)
    ),
    visibleRect,
    visibleRects: clipRect ? cutViewportRects(rects, clipRect) : rects,
  };
}

export function measureElementOrRangeGeometry(
  target: HTMLElement | globalThis.Range | null,
  container: HTMLElement | null
): AnchorGeometry | null {
  if (!target) return null;
  if (target instanceof HTMLElement && !target.isConnected) return null;
  const boundingRect = domRectToViewportRect(target.getBoundingClientRect());
  const own = Array.from(
    target.getClientRects?.() ?? [],
    domRectToViewportRect
  );
  const rects = Object.freeze(own.length > 0 ? own : [boundingRect]);
  const frame = container ? readContainerFrame(container) : null;
  return Object.freeze(
    geometryOf(
      { boundingRect, focusRect: boundingRect, rects },
      frame,
      readElementClipRect(container)
    )
  );
}

export function resolveAnchorElement(
  editor: Editor | null,
  target: NodeAnchorTarget | null | undefined,
  editable: HTMLElement | null
): HTMLElement | globalThis.Range | null {
  if (!target) return null;
  if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
    return target;
  }
  if (typeof Range !== 'undefined' && target instanceof Range) {
    return target;
  }
  if (typeof target === 'string') {
    if (editor) {
      const named = NAMED_ANCHORS.get(editor)?.get(target);
      if (named) return named;
      const key = byId(editor, target);
      if (key) return resolveDOMNode(editor, key);
    }
    return editable?.querySelector<HTMLElement>(`[id="${target}"]`) ?? null;
  }
  if ('current' in target) {
    return target.current;
  }
  if ('kind' in target) {
    switch (target.kind) {
      case 'element': {
        return target.element;
      }
      case 'named': {
        return editor
          ? (NAMED_ANCHORS.get(editor)?.get(target.id) ?? null)
          : null;
      }
      case 'node-key': {
        return editor ? resolveDOMNode(editor, target.key) : null;
      }
      case 'node-id': {
        if (!editor) return null;
        const key = byId(editor, target.id, target.root);
        return key ? resolveDOMNode(editor, key) : null;
      }
      default: {
        return null;
      }
    }
  }
  return null;
}

function isQuoteAnchorTarget(target: unknown): target is Readonly<{
  kind: 'quote';
  maxErrorRatio?: number;
  quote: TextQuoteAnchor;
  root?: string;
}> {
  return (
    typeof target === 'object' &&
    target !== null &&
    (target as { readonly kind?: unknown }).kind === 'quote' &&
    typeof (target as { readonly quote?: unknown }).quote === 'object' &&
    (target as { readonly quote?: unknown }).quote !== null
  );
}

function isRangeValidInEditor(editor: Editor, range: Span): boolean {
  const { from, to, root } = ends(range);
  const size = editor.doc.size(root);
  return from >= 0 && to <= size && from <= to;
}

function resolveRangeAnchorTarget(
  editor: Editor,
  rawTarget: RangeAnchorTarget | Record<string, unknown>
): Readonly<{ range: Span; status: RangeAnchorStatus }> | null {
  if (isQuoteAnchorTarget(rawTarget)) {
    const relocated = relocateTextQuoteAnchor(editor, rawTarget.quote, {
      maxErrorRatio: rawTarget.maxErrorRatio,
    });
    if (relocated.status === 'exact' || relocated.status === 'fuzzy') {
      return { range: relocated.range, status: relocated.status };
    }
    return null;
  }
  if (rawTarget.kind === 'anchor' && 'anchor' in rawTarget) {
    const handle = rawTarget.anchor as {
      readonly resolve?: (ed?: Editor) => Span | null;
    };
    const resolved = handle.resolve?.(editor) ?? null;
    if (resolved && isRangeValidInEditor(editor, resolved)) {
      return { range: resolved, status: 'exact' };
    }
    return null;
  }
  if (
    'range' in rawTarget &&
    rawTarget.range &&
    typeof rawTarget.range === 'object' &&
    'anchor' in rawTarget.range &&
    'focus' in rawTarget.range
  ) {
    const spanTarget = rawTarget.range as Span;
    if (isRangeValidInEditor(editor, spanTarget)) {
      return { range: spanTarget, status: 'exact' };
    }
  }
  return null;
}

/** Firefox draws a caret after a line break on the line before it. */
const isAfterBreak = ({ view }: Mounted, at: Point): boolean => {
  const [node, offset = 0] = view.toDOM(at) ?? [];
  return (node as Partial<Text> | undefined)?.data?.[offset - 1] === '\n';
};

/**
 * The boxes of each range and that of its focus, with the element that its view is in. All ranges in one view take one
 * read of the page. `editable` chooses between the views of a root.
 */
export function measureRanges(
  editor: Editor,
  ranges: readonly Span[],
  editable?: HTMLElement | null
): ReadonlyArray<(RangeRects & Readonly<{ host: HTMLElement }>) | null> {
  const mounts = [...mountsOf(editor)];
  const shown = new Map<string | undefined, Mounted | null>();
  const views = new Map<Mounted, Span[]>();
  for (const range of ranges) {
    const root = selectionRoot(range);
    const mounted = recall(
      shown,
      root,
      () =>
        mounts.find((each) => each.host === editable && each.root === root) ??
        mountedOf(editor, { root })
    );
    if (mounted) recall(views, mounted, () => []).push(range);
  }
  const measured = new Map<Span, ReturnType<typeof measureRanges>[number]>();
  for (const [mounted, own] of views) {
    const carets = own.map(({ focus }) =>
      span(focus.pos, focus.pos, mounted.root)
    );
    const boxes = mounted.view.rectsBatch([...own, ...carets]);
    for (const [i, range] of own.entries()) {
      const all = boxes[i] ?? [];
      if (!all.length && !isCollapsed(range)) continue;
      const { anchor: at } = carets[i];
      const [known] = boxes[own.length + i] ?? [];
      const caret =
        known && !isAfterBreak(mounted, at) ? known : caretBox(mounted, at.pos);
      const focus = caret && domRectToViewportRect(caret);
      const rects = all.map(domRectToViewportRect);
      if (!rects.length && focus) rects.push(focus);
      const boundingRect = unionViewportRects(rects);
      if (!boundingRect) continue;
      measured.set(range, {
        boundingRect,
        focusRect: focus ?? rects.at(-1) ?? boundingRect,
        host: mounted.host,
        rects: Object.freeze(rects),
      });
    }
  }
  return ranges.map((range) => measured.get(range) ?? null);
}

function collectLineBoxesFromElement(
  el: HTMLElement,
  container: HTMLElement | null
): { readonly lines: readonly LineBox[]; readonly text: string } {
  const ownerDoc = el.ownerDocument;
  const walker = ownerDoc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textParts: string[] = [];
  const lineBuckets: Array<{
    endOffset: number;
    rects: ViewportRect[];
    startOffset: number;
    top: number;
  }> = [];
  let offset = 0;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const content = node.textContent ?? '';
    textParts.push(content);
    if (content.length > 0) {
      const r = ownerDoc.createRange();
      r.selectNodeContents(node);
      const clientRects = Array.from(r.getClientRects(), domRectToViewportRect);
      for (const rect of clientRects) {
        if (rect.width === 0 && rect.height === 0) continue;
        const existing = lineBuckets.find(
          (b) => Math.abs(b.top - rect.top) <= 2
        );
        if (existing) {
          existing.rects.push(rect);
          existing.endOffset = offset + content.length;
        } else {
          lineBuckets.push({
            endOffset: offset + content.length,
            rects: [rect],
            startOffset: offset,
            top: rect.top,
          });
        }
      }
    }
    offset += content.length;
  }

  const frame = container ? readContainerFrame(container) : null;
  const lines: LineBox[] = [];
  for (let i = 0; i < lineBuckets.length; i += 1) {
    const bucket = lineBuckets[i];
    if (!bucket) continue;
    const union = unionViewportRects(bucket.rects);
    if (!union) continue;
    lines.push(
      Object.freeze({
        endOffset: bucket.endOffset,
        index: i,
        relativeRect: toRelativeRect(union, frame),
        startOffset: bucket.startOffset,
        viewportRect: union,
      })
    );
  }
  return { lines: Object.freeze(lines), text: textParts.join('') };
}

/** Measures per-line client bounding boxes for an editor node, element, or DOM range. */
export function measureLineBoxAnchors(
  editor: Editor,
  target: LineBoxAnchorTarget,
  options?: Readonly<{
    container?: HTMLElement | null;
    editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null;
export function measureLineBoxAnchors(
  target: HTMLElement | globalThis.Range | null,
  container?: HTMLElement | null
): LineBoxAnchors | null;
export function measureLineBoxAnchors(
  first: Editor | HTMLElement | globalThis.Range | null,
  second?: LineBoxAnchorTarget | HTMLElement | null,
  third?: Readonly<{
    container?: HTMLElement | null;
    editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null {
  let element: HTMLElement | globalThis.Range | null = null;
  let container: HTMLElement | null = null;
  if (
    first &&
    typeof first === 'object' &&
    'doc' in first &&
    'update' in first
  ) {
    const editable = third?.editable ?? getEditableElement(first);
    element = resolveAnchorElement(first, second, editable);
    container = third?.container ?? null;
  } else {
    element = first;
    container = (second as HTMLElement | null) ?? null;
  }
  const blockGeometry = measureElementOrRangeGeometry(element, container);
  if (!blockGeometry) return null;
  if (element instanceof HTMLElement) {
    const { lines, text } = collectLineBoxesFromElement(element, container);
    return Object.freeze({ blockGeometry, lines, text });
  }
  return Object.freeze({
    blockGeometry,
    lines: Object.freeze([]),
    text: element ? element.toString() : '',
  });
}

/** Measures viewport and container-relative geometry for a list of document range anchors. */
export function measureRangeAnchors(
  editor: Editor,
  targets: readonly RangeAnchorTarget[],
  options?: Readonly<{
    container?: HTMLElement | null;
    editable?: HTMLElement | null;
  }>
): ReadonlyArray<RangeAnchorGeometry | null> {
  const { container = null, editable } = options ?? {};
  const resolved = targets.map((each) =>
    resolveRangeAnchorTarget(editor, each)
  );
  const ranges = resolved.flatMap((each) => each?.range ?? []);
  if (!ranges.length) return targets.map(() => null);
  const measured = measureRanges(editor, ranges, editable).values();
  const frame = container ? readContainerFrame(container) : null;
  const isView = [...mountsOf(editor)].some(({ host }) => host === editable);
  const within = container ?? (isView ? null : editable);
  const clips = new Map<HTMLElement, ViewportRect | null>();
  // A target in another root is in another element, so that is what cuts it.
  const clipOf = (host: HTMLElement) =>
    recall(clips, within ?? host, () => readElementClipRect(within ?? host));
  return resolved.map((each) => {
    const boxes = each && measured.next().value;
    if (!boxes) return null;
    const { range: resolvedRange, status } = each;
    return Object.freeze({
      ...geometryOf(boxes, frame, clipOf(boxes.host)),
      resolvedRange,
      status,
    });
  });
}

/** Schedules a cancellable animation-frame measurement read and optional write phase. */
export function requestMeasure(cb: () => void): () => void;
export function requestMeasure<T>(
  read: () => T,
  write?: (value: T) => void
): () => void;
export function requestMeasure<T>(
  fn: () => T,
  write?: (value: T) => void
): () => void {
  if (typeof requestAnimationFrame === 'undefined') {
    const result = fn();
    write?.(result);
    return () => {};
  }
  let cancelled = false;
  const id = requestAnimationFrame(() => {
    if (cancelled) return;
    const result = fn();
    if (!cancelled) write?.(result);
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(id);
  };
}

/** Resolves the document position and root of the block identified by `key`. */
export function resolveAnchorPoint(
  editor: Editor,
  key: NodeKey
): { readonly at: number; readonly root?: string } | null {
  const block = elementOf(editor, key);
  if (!block) return null;
  return { at: block.at, ...(block.root ? { root: block.root } : {}) };
}

import {
  type Editor as CoreEditor,
  type NodeKey,
  type Path,
  type Descendant,
  type TextQuoteAnchor,
  type Range,
  type RootKey,
  isTextNode,
  isElementNode,
  type Point,
  relocateTextQuoteAnchorInNodes,
  pathEquals,
  pathCompare,
  selectionRoot,
  childrenGet,
  getEditableElement,
  nodeGet,
  nodeKey,
  nodesGet,
  resolveDOMNode,
  toDOMRange,
} from '../../../core';
import {
  type ViewportRect,
  projectViewportRectToContainer,
  isHTMLElementNode,
  getFlatTreeParentElement,
  getActiveGeometryFrameReadCache,
  readElementBoundingRect,
  createViewportRect,
  unionViewportRects,
  cutViewportRects,
  cutViewportRect,
  readElementClipResult,
  withGeometryFrameReadCache,
} from '../../../dom/geometry';
import {
  EDITOR_DOM_RUNTIME,
  isObj,
  isEditorLike,
  NOOP,
} from '../../../react/dom-state';
import type { Editor } from '../../../react/types';
import { resolveNodeKeyPath } from '../../foreign-surface/react/hooks';
import type {
  AnchorGeometry,
  LineBoxAnchorTarget,
  NodeAnchorTarget,
  RangeAnchorTarget,
  RangeAnchorStatus,
  RangeAnchorGeometry,
  LineBox,
  LineBoxAnchors,
} from './types';

const ZERO_ORIGIN = { left: 0, top: 0 } as const;

export const domRectToViewportRect = (
  r: DOMRect | DOMRectReadOnly
): ViewportRect => projectViewportRectToContainer(r, ZERO_ORIGIN);

function buildAnchorGeometry(
  bounding: ViewportRect,
  rects: readonly ViewportRect[],
  container?:
    | ViewportRect
    | { readonly left: number; readonly top: number }
    | null,
  clip?: Readonly<{
    clipRect: ViewportRect | null;
    visibleRect: ViewportRect | null;
  }>
): AnchorGeometry {
  const relativeRect = container
    ? projectViewportRectToContainer(bounding, container)
    : bounding;
  const relativeRects = container
    ? rects.map((r) => projectViewportRectToContainer(r, container))
    : rects;
  const focusRect = rects.at(-1) ?? bounding;
  const clipRect =
    clip !== undefined
      ? clip.clipRect
      : container && 'width' in container && 'height' in container
        ? container
        : bounding;
  const visibleRect = clip !== undefined ? clip.visibleRect : bounding;
  const visible = Boolean(
    visibleRect && (visibleRect.width > 0 || visibleRect.height > 0)
  );
  return {
    ...bounding,
    boundingRect: bounding,
    clipRect,
    focusRect,
    paddingOriginTop: 0,
    rects,
    relativeRect,
    relativeRects,
    scaleX: 1,
    scaleY: 1,
    viewportRect: bounding,
    visible,
    visibleRect,
  };
}

export function measureElementOrRangeGeometry(
  target: HTMLElement | globalThis.Range | null | undefined,
  containerEl?: HTMLElement | null
): AnchorGeometry | null {
  if (!target || typeof target.getBoundingClientRect !== 'function') {
    return null;
  }
  const bounding = domRectToViewportRect(target.getBoundingClientRect());
  const rawRects =
    typeof target.getClientRects === 'function'
      ? Array.from(target.getClientRects(), domRectToViewportRect)
      : [bounding];
  const containerRect = containerEl
    ? domRectToViewportRect(containerEl.getBoundingClientRect())
    : null;
  let clip:
    | Readonly<{
        clipRect: ViewportRect | null;
        visibleRect: ViewportRect | null;
      }>
    | undefined;
  if (isHTMLElementNode(target)) {
    const clipResult = readElementClipResult(target);
    if (clipResult.kind === 'bounded') {
      const { clipRect } = clipResult;
      clip = {
        clipRect,
        visibleRect: clipRect ? cutViewportRect(bounding, clipRect) : null,
      };
    }
  }
  return buildAnchorGeometry(
    bounding,
    rawRects.length > 0 ? rawRects : [bounding],
    containerRect,
    clip
  );
}

export function resolveAnchorElement(
  editor: CoreEditor | null,
  target: NodeAnchorTarget | null | undefined,
  editable?: HTMLElement | null
): HTMLElement | globalThis.Range | null {
  if (
    target &&
    typeof target === 'object' &&
    'kind' in target &&
    target.kind === 'named'
  ) {
    return editor
      ? (EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(target.id) ?? null)
      : null;
  }
  return resolveLineBoxElement(editor, target, editable);
}

function resolveLineBoxDomNode(
  editor: CoreEditor,
  key: NodeKey | null | undefined,
  path: Path | null | undefined,
  node?: Descendant | null,
  editable?: HTMLElement | null
): HTMLElement | null {
  if (key != null) {
    const byKey = resolveDOMNode(editor, key);
    if (isHTMLElementNode(byKey)) return byKey;
  }
  if (node) {
    const byNode = resolveDOMNode(editor, node);
    if (isHTMLElementNode(byNode)) return byNode;
  }
  if (path && path.length > 0) {
    const byPath = resolveDOMNode(editor, path);
    if (isHTMLElementNode(byPath)) return byPath;
  }
  if (key != null && editable) {
    const keyStr = String(key);
    const byAttr = editable.querySelector<HTMLElement>(
      `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"],[data-widget-key="${keyStr}"]`
    );
    if (byAttr) return byAttr;
  }
  return null;
}

function resolveLineBoxElement(
  editor: CoreEditor | null,
  target: LineBoxAnchorTarget | null | undefined,
  editable?: HTMLElement | null
): HTMLElement | globalThis.Range | null {
  if (!target) return null;
  if (isHTMLElementNode(target)) {
    return target;
  }
  if (globalThis.Range !== undefined && target instanceof globalThis.Range) {
    return target;
  }
  if (typeof target === 'string') {
    if (editor) {
      const registered = EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(target);
      if (registered) return registered;
      const hit = nodesGet(editor, target);
      if (hit) {
        const key = nodeKey(editor, hit[0]);
        const domEl = resolveLineBoxDomNode(
          editor,
          key,
          hit[1],
          hit[0],
          editable
        );
        if (domEl) return domEl;
      }
    }
    return (
      editable?.querySelector<HTMLElement>(`[data-node-id="${target}"]`) ?? null
    );
  }
  if (typeof target === 'object') {
    if ('current' in target) {
      return target.current ?? null;
    }
    if ('kind' in target) {
      if (target.kind === 'element') return target.element;
      if (target.kind === 'node-id') {
        if (editor) {
          const hit = nodesGet(editor, target.id, target.root);
          if (hit) {
            const key = nodeKey(editor, hit[0], target.root);
            const domEl = resolveLineBoxDomNode(
              editor,
              key,
              hit[1],
              hit[0],
              editable
            );
            if (domEl) return domEl;
          }
          const byAnchor = EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(
            target.id
          );
          if (byAnchor) return byAnchor;
        }
        return (
          editable?.querySelector<HTMLElement>(
            `[data-node-id="${target.id}"]`
          ) ?? null
        );
      }
      if (target.kind === 'node-key') {
        if (editor) {
          const byKey = resolveDOMNode(editor, target.key);
          if (
            typeof HTMLElement !== 'undefined' &&
            byKey instanceof HTMLElement
          ) {
            return byKey;
          }
          const path = resolveNodeKeyPath(editor, target.key);
          if (path) {
            const node = nodeGet(editor, path, target.root) ?? null;
            const domEl = resolveLineBoxDomNode(
              editor,
              target.key,
              path,
              node,
              editable
            );
            if (domEl) return domEl;
          }
        }
        const keyStr = String(target.key);
        return (
          editable?.querySelector<HTMLElement>(
            `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"],[data-widget-key="${keyStr}"]`
          ) ?? null
        );
      }
      if ((target.kind === 'path' || target.kind === 'node-path') && editor) {
        const key = nodeKey(editor, target.path, target.root);
        const node = nodeGet(editor, target.path, target.root) ?? null;
        const domEl = resolveLineBoxDomNode(
          editor,
          key,
          target.path,
          node,
          editable
        );
        if (domEl) return domEl;
      }
    }
  }
  return null;
}

interface InternalContainerFrame {
  readonly clientLeft: number;
  readonly clientTop: number;
  readonly container: HTMLElement;
  readonly height: number;
  readonly left: number;
  readonly paddingOriginLeft: number;
  readonly paddingOriginTop: number;
  readonly rect: ViewportRect;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly top: number;
  readonly width: number;
}

function parseTransformMatrix(transform: string): Readonly<{
  axisAligned: boolean;
  scaleX: number;
  scaleY: number;
}> | null {
  if (!transform || transform === 'none') return null;

  if (typeof globalThis.DOMMatrixReadOnly === 'function') {
    try {
      const m = new globalThis.DOMMatrixReadOnly(transform);
      if (
        !Number.isFinite(m.m11) ||
        !Number.isFinite(m.m22) ||
        Math.abs(m.m12) > 1e-6 ||
        Math.abs(m.m13) > 1e-6 ||
        Math.abs(m.m14) > 1e-6 ||
        Math.abs(m.m21) > 1e-6 ||
        Math.abs(m.m23) > 1e-6 ||
        Math.abs(m.m24) > 1e-6 ||
        Math.abs(m.m31) > 1e-6 ||
        Math.abs(m.m32) > 1e-6 ||
        Math.abs(m.m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }
      return {
        axisAligned: true,
        scaleX: Math.abs(m.m11),
        scaleY: Math.abs(m.m22),
      };
    } catch {
      // Fall through to regex parser for partial DOMMatrix environments.
    }
  }

  const m2d = transform.match(/^matrix\(([^)]+)\)$/);
  if (m2d) {
    const nums = m2d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));
    if (nums.length === 6 && nums.every(Number.isFinite)) {
      const [a, b, c, d] = nums as [number, number, number, number];
      if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }
      return { axisAligned: true, scaleX: Math.abs(a), scaleY: Math.abs(d) };
    }
  }

  const scaleFn = transform.match(
    /^scale\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)$/
  );
  if (scaleFn) {
    const sx = Number.parseFloat(scaleFn[1]);
    const sy = scaleFn[2] !== undefined ? Number.parseFloat(scaleFn[2]) : sx;
    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      return { axisAligned: true, scaleX: Math.abs(sx), scaleY: Math.abs(sy) };
    }
  }

  if (/\b(?:rotate|skew|matrix)/i.test(transform)) {
    return { axisAligned: false, scaleX: 0, scaleY: 0 };
  }

  return null;
}

function parseCssZoom(style: CSSStyleDeclaration): number {
  const raw = (style as CSSStyleDeclaration & { zoom?: string }).zoom;
  if (!raw || raw === 'normal' || raw === '1') return 1;
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw.slice(0, -1));
    return Number.isFinite(pct) && pct > 0 ? pct / 100 : 1;
  }
  const numeric = Number.parseFloat(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
}

function computeAxisAlignedScale(
  container: HTMLElement,
  containerRect: ViewportRect
): Readonly<{ scaleX: number; scaleY: number }> | null {
  const view = container.ownerDocument.defaultView;
  let cssScaleX = 1;
  let cssScaleY = 1;
  let hasExplicitCssScale = false;

  if (view?.getComputedStyle) {
    let cur: Element | null = container;
    while (cur) {
      const style = view.getComputedStyle(cur);
      const parsed = parseTransformMatrix(style.transform);
      if (parsed) {
        if (!parsed.axisAligned) return null;
        cssScaleX *= parsed.scaleX;
        cssScaleY *= parsed.scaleY;
        if (
          Math.abs(parsed.scaleX - 1) > 1e-6 ||
          Math.abs(parsed.scaleY - 1) > 1e-6
        ) {
          hasExplicitCssScale = true;
        }
      }
      const zoom = parseCssZoom(style);
      if (Math.abs(zoom - 1) > 1e-6) {
        cssScaleX *= zoom;
        cssScaleY *= zoom;
        hasExplicitCssScale = true;
      }
      cur = getFlatTreeParentElement(cur);
    }
  }

  if (
    !Number.isFinite(cssScaleX) ||
    !Number.isFinite(cssScaleY) ||
    cssScaleX <= 1e-6 ||
    cssScaleY <= 1e-6
  ) {
    return null;
  }

  if (hasExplicitCssScale) {
    return { scaleX: cssScaleX, scaleY: cssScaleY };
  }

  let scaleX = 1;
  let scaleY = 1;
  if (
    container.offsetWidth > 0 &&
    Math.abs(containerRect.width - container.offsetWidth) > 0.501
  ) {
    scaleX = containerRect.width / container.offsetWidth;
  }
  if (
    container.offsetHeight > 0 &&
    Math.abs(containerRect.height - container.offsetHeight) > 0.501
  ) {
    scaleY = containerRect.height / container.offsetHeight;
  }
  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 1e-6 ||
    scaleY <= 1e-6
  ) {
    return null;
  }
  return { scaleX, scaleY };
}

function readContainerFrameInternal(
  container: HTMLElement
): InternalContainerFrame | null {
  const cache = getActiveGeometryFrameReadCache();
  if (cache && cache.containerFrames.has(container)) {
    return cache.containerFrames.get(
      container
    ) as InternalContainerFrame | null;
  }
  const domRect = readElementBoundingRect(container, cache);
  const rect = createViewportRect(
    domRect.left,
    domRect.top,
    domRect.right,
    domRect.bottom
  );
  const scale = computeAxisAlignedScale(container, rect);
  if (!scale) {
    cache?.containerFrames.set(container, null);
    return null;
  }

  const view = container.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(container) ?? null;
  const parsedBorderLeft = computed
    ? Number.parseFloat(computed.borderLeftWidth)
    : Number.NaN;
  const parsedBorderTop = computed
    ? Number.parseFloat(computed.borderTopWidth)
    : Number.NaN;
  const borderLeft =
    Number.isFinite(parsedBorderLeft) &&
    parsedBorderLeft > 0 &&
    Math.abs(container.clientLeft - parsedBorderLeft) <= 1.5
      ? parsedBorderLeft
      : container.clientLeft;
  const borderTop =
    Number.isFinite(parsedBorderTop) &&
    parsedBorderTop > 0 &&
    Math.abs(container.clientTop - parsedBorderTop) <= 1.5
      ? parsedBorderTop
      : container.clientTop;
  const paddingOriginLeft = rect.left + borderLeft * scale.scaleX;
  const paddingOriginTop = rect.top + borderTop * scale.scaleY;

  const frame: InternalContainerFrame = Object.freeze({
    clientLeft: borderLeft,
    clientTop: borderTop,
    container,
    height: rect.height / scale.scaleY,
    left: paddingOriginLeft,
    paddingOriginLeft,
    paddingOriginTop,
    rect,
    scaleX: scale.scaleX,
    scaleY: scale.scaleY,
    top: paddingOriginTop,
    width: rect.width / scale.scaleX,
  });
  cache?.containerFrames.set(container, frame);
  return frame;
}

function readCumulativeScroll(
  element: HTMLElement,
  container: HTMLElement | null
): Readonly<{ scrollLeft: number; scrollTop: number }> {
  if (!container) {
    const doc = element.ownerDocument;
    const scrolling = doc.scrollingElement;
    const view = doc.defaultView;
    return {
      scrollLeft: scrolling?.scrollLeft ?? view?.scrollX ?? 0,
      scrollTop: scrolling?.scrollTop ?? view?.scrollY ?? 0,
    };
  }
  let { scrollLeft, scrollTop } = container;
  let cur: Element | null = getFlatTreeParentElement(element);
  let reachedContainer = false;
  let innerLeft = 0;
  let innerTop = 0;
  let guard = 0;
  while (cur && guard < 256) {
    guard += 1;
    if (cur === container) {
      reachedContainer = true;
      break;
    }
    innerLeft += cur.scrollLeft;
    innerTop += cur.scrollTop;
    cur = getFlatTreeParentElement(cur);
  }
  if (reachedContainer) {
    scrollLeft += innerLeft;
    scrollTop += innerTop;
  }
  return { scrollLeft, scrollTop };
}

export function isQuoteAnchorTarget(target: unknown): target is Readonly<{
  kind: 'quote';
  maxErrorRatio?: number;
  quote: TextQuoteAnchor;
  root?: string;
}> {
  return isObj(target) && target.kind === 'quote' && isObj(target.quote);
}

export function isRangeValidInEditor(
  editor: CoreEditor,
  range: Range
): boolean {
  let root: RootKey | undefined;
  try {
    root = selectionRoot(range);
  } catch {
    return false;
  }
  const aEntry = nodesGet(editor, range.anchor.path, root);
  const fEntry = nodesGet(editor, range.focus.path, root);
  if (!aEntry || !fEntry) return false;
  const [aNode] = aEntry;
  const [fNode] = fEntry;
  if (!isTextNode(aNode) || !isTextNode(fNode)) return false;
  return (
    range.anchor.offset >= 0 &&
    range.anchor.offset <= aNode.text.length &&
    range.focus.offset >= 0 &&
    range.focus.offset <= fNode.text.length
  );
}

function boundedEditDistance(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function fuzzyRelocateQuoteInEditor(
  editor: CoreEditor,
  quote: TextQuoteAnchor,
  root: string | undefined,
  maxErrorRatio = 0.25
): Range | null {
  const exact =
    quote.exact ??
    (typeof quote.quote === 'string' ? quote.quote : quote.quote?.exact) ??
    '';
  if (exact.length === 0) return null;

  const spans: Array<{
    readonly end: number;
    readonly path: Path;
    readonly start: number;
  }> = [];
  let fullText = '';
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        const start = fullText.length;
        fullText += node.text;
        spans.push({ end: fullText.length, path, start });
      } else if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(childrenGet(editor, root), []);
  if (fullText.length === 0) return null;

  const maxDist = Math.max(1, Math.ceil(exact.length * maxErrorRatio));
  const winLen = exact.length;
  let bestPos = -1;
  let bestDist = maxDist + 1;
  const maxStart = Math.max(0, fullText.length - winLen);
  for (let pos = 0; pos <= maxStart; pos += 1) {
    const candidate = fullText.slice(pos, pos + winLen);
    const dist = boundedEditDistance(exact, candidate, bestDist - 1);
    if (dist < bestDist) {
      bestDist = dist;
      bestPos = pos;
    }
  }
  if (bestPos < 0) return null;
  const toPoint = (offset: number): Point | null => {
    for (const s of spans) {
      if (offset >= s.start && offset <= s.end) {
        return {
          offset: offset - s.start,
          path: s.path,
          ...(root ? { root } : {}),
        };
      }
    }
    return null;
  };
  const anchor = toPoint(bestPos);
  const focus = toPoint(bestPos + winLen);
  return anchor && focus ? { anchor, focus } : null;
}

export function resolveRangeAnchorTarget(
  editor: CoreEditor,
  target: RangeAnchorTarget | Record<string, unknown>
): Readonly<{ range: Range; status: RangeAnchorStatus }> | null {
  if (isQuoteAnchorTarget(target)) {
    const quoteRoot = (target.quote as { readonly root?: unknown }).root;
    const targetRoot =
      target.root ?? (typeof quoteRoot === 'string' ? quoteRoot : undefined);
    const res = relocateTextQuoteAnchorInNodes(
      childrenGet(editor, targetRoot),
      target.quote
    );
    if (res.status === 'found' || res.status === 'exact') {
      return { range: res.range, status: 'exact' };
    }
    if (res.status === 'fuzzy' && res.range) {
      return { range: res.range, status: 'fuzzy' };
    }
    const fuzzy = fuzzyRelocateQuoteInEditor(
      editor,
      target.quote,
      targetRoot,
      target.maxErrorRatio
    );
    return fuzzy ? { range: fuzzy, status: 'fuzzy' } : null;
  }
  if (isObj(target) && target.kind === 'anchor' && isObj(target.anchor)) {
    const resolveFn = (target.anchor as { readonly resolve?: unknown }).resolve;
    if (typeof resolveFn === 'function') {
      try {
        const resolved = (resolveFn as (ed: CoreEditor) => Range | null)(
          editor
        );
        return resolved ? { range: resolved, status: 'exact' } : null;
      } catch {
        return null;
      }
    }
  }
  if (isObj(target) && 'range' in target && isObj(target.range)) {
    return { range: target.range as unknown as Range, status: 'exact' };
  }
  return null;
}

export function measureResolvedRangeAnchorGeometry(
  editor: CoreEditor,
  editable: HTMLElement,
  range: Range,
  status: RangeAnchorStatus,
  container: HTMLElement | null,
  explicitClipRect?: ViewportRect | null
): RangeAnchorGeometry | null {
  if (!isRangeValidInEditor(editor, range)) return null;
  const domRange = toDOMRange(editor, range);
  if (!domRange) return null;

  const isCollapsed =
    pathEquals(range.anchor.path, range.focus.path) &&
    range.anchor.offset === range.focus.offset;
  const backward =
    pathCompare(range.anchor.path, range.focus.path) > 0 ||
    (pathEquals(range.anchor.path, range.focus.path) &&
      range.anchor.offset > range.focus.offset);

  const rawList =
    typeof domRange.getClientRects === 'function'
      ? Array.from(domRange.getClientRects(), domRectToViewportRect)
      : [];
  const usableRects = domRange.collapsed
    ? rawList.filter((r) => r.height > 0 || r.width > 0)
    : rawList.filter((r) => r.width > 0 && r.height > 0);
  const rawBounding = domRectToViewportRect(domRange.getBoundingClientRect());
  const rects =
    usableRects.length > 0
      ? usableRects
      : rawBounding.width > 0 || rawBounding.height > 0
        ? [rawBounding]
        : [];
  const viewportRect = unionViewportRects(rects) ?? rawBounding;
  if (
    rects.length === 0 &&
    viewportRect.width === 0 &&
    viewportRect.height === 0 &&
    !isCollapsed
  ) {
    return null;
  }

  let focusRect: ViewportRect | null = null;
  try {
    const collapsed = domRange.cloneRange();
    collapsed.collapse(backward);
    const fRaw = domRectToViewportRect(collapsed.getBoundingClientRect());
    if (fRaw.height > 0 || fRaw.width > 0) {
      focusRect = fRaw;
    }
  } catch {
    // ignore focus collapse errors
  }
  if (!focusRect) {
    focusRect = (backward ? rects[0] : rects.at(-1)) ?? viewportRect;
  }

  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;
  let relativeRects: readonly ViewportRect[] | null = rects;
  let paddingOriginLeft = 0;
  let paddingOriginTop = 0;

  if (container) {
    const frame = readContainerFrameInternal(container);
    if (!frame) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
      relativeRects = null;
    } else {
      ({
        paddingOriginLeft,
        paddingOriginTop,
        scaleX: containerScaleX,
        scaleY: containerScaleY,
      } = frame);
      relativeRect = projectViewportRectToContainer(viewportRect, frame);
      relativeRects = Object.freeze(
        rects.map((r) => projectViewportRectToContainer(r, frame))
      );
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(editable, container);
  let clipRect: ViewportRect | null;
  let visibleRects: readonly ViewportRect[];
  let visibleRect: ViewportRect | null;
  const isCollapsedCaret =
    rects.length === 0 &&
    (isCollapsed || (viewportRect.width === 0 && viewportRect.height === 0));

  if (explicitClipRect !== undefined) {
    clipRect = explicitClipRect;
    visibleRects = clipRect ? cutViewportRects(rects, clipRect) : [];
    visibleRect =
      visibleRects.length > 0
        ? unionViewportRects(visibleRects)
        : isCollapsedCaret && clipRect
          ? cutViewportRect(viewportRect, clipRect)
          : null;
  } else {
    const clipResult = readElementClipResult(editable, {
      checkHidden: false,
      includeSelf: true,
    });
    if (clipResult.kind === 'unbounded') {
      clipRect = null;
      visibleRects = [...rects];
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = clipResult);
      visibleRects = clipRect ? cutViewportRects(rects, clipRect) : [];
      visibleRect =
        visibleRects.length > 0
          ? unionViewportRects(visibleRects)
          : isCollapsedCaret && clipRect
            ? cutViewportRect(viewportRect, clipRect)
            : null;
    }
  }

  const visible =
    visibleRect !== null &&
    (visibleRect.width > 0 || visibleRect.height > 0 || isCollapsedCaret);

  return Object.freeze({
    ...viewportRect,
    boundingRect: viewportRect,
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: false,
    focusRect,
    paddingOriginLeft,
    paddingOriginTop,
    rects: Object.freeze(rects),
    relativeRect,
    relativeRects,
    resolvedRange: range,
    scaleX: containerScaleX ?? 1,
    scaleY: containerScaleY ?? 1,
    scrollLeft,
    scrollTop,
    status,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
    visibleRects: Object.freeze(visibleRects),
  });
}

function measureElementAnchorGeometryWithFrame(
  element: HTMLElement,
  container: HTMLElement | null,
  explicitClipRect?: ViewportRect | null
): AnchorGeometry {
  const viewportRect = domRectToViewportRect(element.getBoundingClientRect());
  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;
  let paddingOriginLeft = 0;
  let paddingOriginTop = 0;

  if (container) {
    const frame = readContainerFrameInternal(container);
    if (!frame) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
    } else {
      ({
        paddingOriginLeft,
        paddingOriginTop,
        scaleX: containerScaleX,
        scaleY: containerScaleY,
      } = frame);
      relativeRect = projectViewportRectToContainer(viewportRect, frame);
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(element, container);
  let clipRect: ViewportRect | null;
  let visibleRect: ViewportRect | null;

  if (explicitClipRect !== undefined) {
    clipRect = explicitClipRect;
    visibleRect = clipRect ? cutViewportRect(viewportRect, clipRect) : null;
  } else {
    const clipResult = readElementClipResult(element, {
      checkHidden: false,
      includeSelf: false,
    });
    if (clipResult.kind === 'unbounded') {
      clipRect = null;
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = clipResult);
      visibleRect = clipRect ? cutViewportRect(viewportRect, clipRect) : null;
    }
  }

  const visible =
    visibleRect !== null && (visibleRect.width > 0 || visibleRect.height > 0);

  return Object.freeze({
    ...viewportRect,
    boundingRect: viewportRect,
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: false,
    focusRect: viewportRect,
    paddingOriginLeft,
    paddingOriginTop,
    rects: Object.freeze([viewportRect]),
    relativeRect,
    relativeRects: relativeRect ? Object.freeze([relativeRect]) : null,
    scaleX: containerScaleX ?? 1,
    scaleY: containerScaleY ?? 1,
    scrollLeft,
    scrollTop,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
    visibleRects:
      visible && visibleRect ? Object.freeze([visibleRect]) : Object.freeze([]),
  });
}

const LINE_BOX_VOID_SENTINEL = '\uFFFC';

const isHighSurrogate = (code: number) => code >= 0xd8_00 && code <= 0xdb_ff;

const isLowSurrogate = (code: number) => code >= 0xdc_00 && code <= 0xdf_ff;

type LineDOMPiece =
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

function unwrapWidgetRenderedElement(element: Element): Element {
  if (
    element.hasAttribute('data-widget-key') ||
    element.getAttribute('data-editor-widget') === 'element'
  ) {
    return (
      element.querySelector(
        ':scope > [data-widget-portal="true"] > [data-editor-node="element"], :scope > [data-widget-portal="true"] > *'
      ) ?? element
    );
  }
  return element;
}

function linearizeModelBlockText(editor: CoreEditor, node: Descendant): string {
  if (isTextNode(node)) return node.text;
  const parts: string[] = [];
  const visit = (cur: Descendant) => {
    if (isTextNode(cur)) {
      parts.push(cur.text);
      return;
    }
    if (!isElementNode(cur)) return;
    if (editor.state.schema.isVoid(cur)) {
      parts.push(LINE_BOX_VOID_SENTINEL);
      return;
    }
    for (const child of cur.children) visit(child);
  };
  if (isElementNode(node)) {
    for (const child of node.children) visit(child);
  }
  return parts.join('');
}

function collectBlockDOMPieces(blockElement: HTMLElement): LineDOMPiece[] {
  const pieces: LineDOMPiece[] = [];
  const remainingByLengthOwner = new Map<Element, number>();
  let cursor = 0;

  const isInlineVoid = (el: Element) =>
    el.getAttribute('data-editor-inline') === 'true' &&
    el.getAttribute('data-editor-void') === 'true';

  const isReplaceDeco = (el: Element) =>
    el.getAttribute('data-editor-decoration-replace') === 'true' ||
    el.hasAttribute('data-editor-replace-start');

  const isWidgetDeco = (el: Element) =>
    el.getAttribute('data-editor-decoration-widget') === 'true';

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
      if (el.hasAttribute('data-editor-zero-width') || isWidgetDeco(el)) {
        continue;
      }
      if (isInlineVoid(el)) {
        pieces.push({
          element: unwrapWidgetRenderedElement(el),
          end: cursor + 1,
          kind: 'element',
          start: cursor,
        });
        cursor += 1;
        continue;
      }
      if (isReplaceDeco(el)) {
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
      visit(
        el,
        inText ||
          el.getAttribute('data-editor-node') === 'text' ||
          el.hasAttribute('data-editor-string')
      );
    }
  };

  visit(
    blockElement,
    blockElement.getAttribute('data-editor-node') === 'text' ||
      blockElement.hasAttribute('data-editor-string')
  );

  if (
    pieces.length === 0 &&
    !blockElement.querySelector(
      '[data-editor-node="text"], [data-editor-string]'
    )
  ) {
    visit(blockElement, true);
  }

  return pieces;
}

function isVisuallyBelowLine(
  head: ViewportRect,
  candidate: ViewportRect
): boolean {
  if (candidate.top >= head.bottom - 1) return true;
  const headMid = head.top + head.height * 0.5;
  const candMid = candidate.top + candidate.height * 0.5;
  const minHeight = Math.min(head.height, candidate.height);
  return (
    candidate.top > head.top + 1 &&
    candidate.bottom > head.bottom + 1 &&
    candMid - headMid >= Math.max(1, minHeight * 0.5)
  );
}

function rectsOverlapSingleBand(rects: readonly ViewportRect[]): boolean {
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
}

function measurePieceRangeRect(
  domRange: globalThis.Range,
  pieces: readonly LineDOMPiece[],
  from: number,
  to: number
): ViewportRect | null {
  const rects: ViewportRect[] = [];
  for (const piece of pieces) {
    if (piece.end <= from) continue;
    if (piece.start >= to) break;
    if (piece.kind === 'element') {
      const r = domRectToViewportRect(piece.element.getBoundingClientRect());
      if (r.width > 0 || r.height > 0) rects.push(r);
    } else {
      const startOff = Math.max(0, from - piece.start);
      const endOff = Math.min(piece.length, to - piece.start);
      if (endOff > startOff) {
        domRange.setStart(piece.node, startOff);
        domRange.setEnd(piece.node, endOff);
        const clientRects =
          typeof domRange.getClientRects === 'function'
            ? Array.from(domRange.getClientRects(), domRectToViewportRect)
            : [];
        for (const r of clientRects) {
          if (r.width > 0 || r.height > 0) rects.push(r);
        }
      }
    }
  }
  return unionViewportRects(rects);
}

function extractVisualLines(
  rawBlockElement: HTMLElement,
  blockViewportRect: ViewportRect,
  text: string,
  containerFrame: InternalContainerFrame | null,
  hasContainer: boolean,
  blockScaleX: number,
  blockScaleY: number
): readonly LineBox[] {
  const blockElement = unwrapWidgetRenderedElement(
    rawBlockElement
  ) as HTMLElement;
  const toRelative = (vp: ViewportRect): ViewportRect | null =>
    hasContainer
      ? containerFrame
        ? projectViewportRectToContainer(vp, containerFrame)
        : null
      : vp;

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

  if (text.length === 0) {
    const caretEl =
      blockElement.querySelector<HTMLElement>('[data-editor-zero-width]') ??
      blockElement.querySelector<HTMLElement>('[data-editor-node="text"]');
    const raw = caretEl
      ? domRectToViewportRect(caretEl.getBoundingClientRect())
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
  const lastPiece = pieces.at(-1);
  if (!lastPiece) return Object.freeze([]);
  const size = Math.min(text.length, lastPiece.end);
  if (size === 0) return Object.freeze([]);

  const domRange = doc.createRange();
  const hasHardNewline = text.includes('\n');
  const hasAtomicElement = pieces.some((p) => p.kind === 'element');

  if (!hasHardNewline && !hasAtomicElement && pieces.length === 1) {
    const only = pieces[0];
    if (only.kind === 'text') {
      domRange.setStart(only.node, 0);
      domRange.setEnd(only.node, Math.min(only.length, size));
      const rawRects = (
        typeof domRange.getClientRects === 'function'
          ? Array.from(domRange.getClientRects(), domRectToViewportRect)
          : []
      ).filter((r) => r.width > 0 || r.height > 0);
      if (rawRects.length > 0 && rectsOverlapSingleBand(rawRects)) {
        const lineRect = unionViewportRects(rawRects);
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
        result = domRectToViewportRect(piece.element.getBoundingClientRect());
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
        const r =
          typeof domRange.getBoundingClientRect === 'function'
            ? domRectToViewportRect(domRange.getBoundingClientRect())
            : null;
        result = r && (r.width > 0 || r.height > 0) ? r : null;
      }
      break;
    }
    charRectCache.set(offset, result);
    return result;
  };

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
        measurePieceRangeRect(domRange, pieces, cursor, lineEnd) ?? headRect;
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
}

function resolveLineBoxModelNode(
  editor: CoreEditor,
  target: LineBoxAnchorTarget | null | undefined
): Descendant | null {
  if (!target || typeof target !== 'object') {
    if (typeof target === 'string') {
      return nodesGet(editor, target)?.[0] ?? null;
    }
    return null;
  }
  if ('kind' in target) {
    if (target.kind === 'node-id') {
      return nodesGet(editor, target.id, target.root)?.[0] ?? null;
    }
    if (target.kind === 'node-key') {
      const p = resolveNodeKeyPath(editor, target.key);
      return p ? (nodeGet(editor, p, target.root) ?? null) : null;
    }
    if (target.kind === 'path' || target.kind === 'node-path') {
      return nodeGet(editor, target.path, target.root) ?? null;
    }
  }
  return null;
}

function buildLineBoxesFromTarget(
  target: HTMLElement | globalThis.Range,
  container: HTMLElement | null,
  options?: {
    readonly clipRect?: ViewportRect | null;
    readonly editable?: HTMLElement | null;
    readonly modelText?: string;
  }
): LineBoxAnchors | null {
  if (isHTMLElementNode(target)) {
    const renderedEl = unwrapWidgetRenderedElement(target) as HTMLElement;
    const blockGeometry = measureElementAnchorGeometryWithFrame(
      renderedEl,
      container,
      options?.clipRect
    );
    const containerFrame = container
      ? readContainerFrameInternal(container)
      : null;
    const editableFrame = options?.editable
      ? readContainerFrameInternal(options.editable)
      : null;
    const text = options?.modelText ?? renderedEl.textContent ?? '';
    const lines = extractVisualLines(
      renderedEl,
      blockGeometry.viewportRect,
      text,
      containerFrame,
      Boolean(container),
      editableFrame?.scaleX ?? blockGeometry.containerScaleX ?? 1,
      editableFrame?.scaleY ?? blockGeometry.containerScaleY ?? 1
    );
    return Object.freeze({
      blockGeometry,
      lines,
      text,
    });
  }

  const blockGeometry = measureElementOrRangeGeometry(target, container);
  if (!blockGeometry) return null;
  const text =
    options?.modelText ??
    (typeof target.toString === 'function' ? target.toString() : '');
  const containerFrame = container
    ? readContainerFrameInternal(container)
    : null;
  const rawRects = (
    typeof target.getClientRects === 'function'
      ? Array.from(target.getClientRects(), domRectToViewportRect)
      : [blockGeometry.viewportRect]
  ).filter((r) => r.width > 0 || r.height > 0);
  const used = rawRects.length > 0 ? rawRects : [blockGeometry.viewportRect];
  const mergedRects: ViewportRect[] = [];
  for (const rect of used) {
    const prev = mergedRects.at(-1);
    if (prev && Math.abs(prev.top - rect.top) <= 2) {
      mergedRects[mergedRects.length - 1] =
        unionViewportRects([prev, rect]) ?? rect;
    } else {
      mergedRects.push(rect);
    }
  }
  const lineCount = mergedRects.length;
  const totalLen = text.length;
  const lines: LineBox[] = mergedRects.map((viewportRect, index) => ({
    endOffset:
      index === lineCount - 1
        ? totalLen
        : Math.floor(((index + 1) * totalLen) / lineCount),
    index,
    relativeRect: container
      ? containerFrame
        ? projectViewportRectToContainer(viewportRect, containerFrame)
        : null
      : viewportRect,
    startOffset:
      lineCount <= 1 ? 0 : Math.floor((index * totalLen) / lineCount),
    viewportRect,
  }));
  return Object.freeze({
    blockGeometry,
    lines: Object.freeze(lines),
    text,
  });
}

/** Synchronously measures visual line boxes and block geometry for a block target. */
export function measureLineBoxAnchors(
  editor: CoreEditor,
  target: LineBoxAnchorTarget,
  options?: Readonly<{
    readonly clipRect?: ViewportRect | null;
    readonly container?: HTMLElement | null;
    readonly editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null;

export function measureLineBoxAnchors(
  target?: HTMLElement | globalThis.Range | null,
  container?: HTMLElement | null
): LineBoxAnchors | null;

export function measureLineBoxAnchors(
  editorOrTarget?: CoreEditor | HTMLElement | globalThis.Range | null,
  targetOrContainer?: LineBoxAnchorTarget | HTMLElement | null,
  options?: Readonly<{
    readonly clipRect?: ViewportRect | null;
    readonly container?: HTMLElement | null;
    readonly editable?: HTMLElement | null;
  }>
): LineBoxAnchors | null {
  if (!editorOrTarget) return null;
  if (isEditorLike(editorOrTarget)) {
    const editable =
      options?.editable ??
      EDITOR_DOM_RUNTIME.get(editorOrTarget)?.editableElement ??
      getEditableElement(editorOrTarget) ??
      null;
    const container =
      options && 'container' in options ? (options.container ?? null) : null;
    const lineTarget = targetOrContainer;
    const resolved = resolveLineBoxElement(
      editorOrTarget,
      lineTarget,
      editable
    );
    if (!resolved) return null;
    const modelNode = resolveLineBoxModelNode(editorOrTarget, lineTarget);
    const modelText = modelNode
      ? linearizeModelBlockText(editorOrTarget, modelNode)
      : undefined;
    return buildLineBoxesFromTarget(resolved, container, {
      clipRect: options?.clipRect,
      editable,
      modelText,
    });
  }
  return buildLineBoxesFromTarget(
    editorOrTarget,
    (targetOrContainer as HTMLElement | null | undefined) ?? null
  );
}

/** Synchronously measures viewport geometry for one or more range anchor targets. */
export function measureRangeAnchors(
  editorOrTargets?:
    | CoreEditor
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>,
  targetsOrContainer?:
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>
    | HTMLElement
    | {
        readonly clipRect?: ViewportRect | null;
        readonly container?: HTMLElement | null;
        readonly editable?: HTMLElement | null;
        readonly [key: string]: unknown;
      }
    | null,
  container?:
    | HTMLElement
    | {
        readonly clipRect?: ViewportRect | null;
        readonly container?: HTMLElement | null;
        readonly editable?: HTMLElement | null;
        readonly [key: string]: unknown;
      }
    | null
): Map<string, RangeAnchorGeometry> {
  const result = new Map<string, RangeAnchorGeometry>();
  if (!editorOrTargets) return result;
  const hasEditor = isEditorLike(editorOrTargets);
  const editor = hasEditor ? editorOrTargets : null;
  const targets = hasEditor ? targetsOrContainer : editorOrTargets;
  if (!isObj(targets)) return result;
  const rawContainer = hasEditor ? container : targetsOrContainer;
  const optsObj =
    isObj(rawContainer) && !('getBoundingClientRect' in rawContainer)
      ? (rawContainer as {
          readonly clipRect?: ViewportRect | null;
          readonly container?: HTMLElement | null;
          readonly editable?: HTMLElement | null;
        })
      : undefined;
  const containerEl = optsObj
    ? (optsObj.container ?? null)
    : isObj(rawContainer) && 'getBoundingClientRect' in rawContainer
      ? (rawContainer as unknown as HTMLElement)
      : null;
  const editableEl =
    optsObj?.editable ??
    (editor
      ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
        getEditableElement(editor) ??
        null)
      : null);

  return withGeometryFrameReadCache(() => {
    for (const [key, item] of targets instanceof Map
      ? targets.entries()
      : Object.entries(targets)) {
      if (!isObj(item)) continue;
      if (typeof item.getBoundingClientRect === 'function') {
        const geo = measureElementOrRangeGeometry(
          item as unknown as globalThis.Range,
          containerEl
        );
        if (geo) {
          result.set(key, {
            ...geo,
            clipRect: geo.clipRect ?? null,
            containerScaleX: geo.containerScaleX ?? geo.scaleX,
            containerScaleY: geo.containerScaleY ?? geo.scaleY,
            estimated: false,
            focusRect: geo.focusRect ?? geo.viewportRect,
            resolvedRange: {
              anchor: { offset: 0, path: [0, 0] },
              focus: { offset: 0, path: [0, 0] },
            },
            scrollLeft: geo.scrollLeft ?? 0,
            scrollTop: geo.scrollTop ?? 0,
            status: 'exact',
            visibleRect: geo.visible ? geo.viewportRect : null,
            visibleRects: geo.visible ? geo.rects : [],
          });
        }
        continue;
      }
      if (editor && editableEl) {
        const resolved = resolveRangeAnchorTarget(editor, item);
        if (resolved) {
          const geo = measureResolvedRangeAnchorGeometry(
            editor,
            editableEl,
            resolved.range,
            resolved.status,
            containerEl,
            optsObj?.clipRect
          );
          if (geo) result.set(key, geo);
        }
      }
    }
    return result;
  });
}

/** Reads bounding geometry and CSS transform scale factors for a container element. */
export function readContainerFrame(
  el: HTMLElement | null
): AnchorGeometry | null {
  if (!el) return null;
  const frame = readContainerFrameInternal(el);
  if (!frame) return null;
  return {
    ...buildAnchorGeometry(frame.rect, [], null),
    containerScaleX: frame.scaleX,
    containerScaleY: frame.scaleY,
    paddingOriginLeft: frame.paddingOriginLeft,
    paddingOriginTop: frame.paddingOriginTop,
    scaleX: frame.scaleX,
    scaleY: frame.scaleY,
    visible: true,
  };
}

/** Schedules a batched DOM read/write measurement callback on the editor frame queue. */
export function requestMeasure(cb: () => void): () => void;

export function requestMeasure<T = any>(
  editor: Editor,
  options: {
    readonly key?: unknown;
    readonly read: () => T;
    readonly write: (next: T) => void;
    readonly [key: string]: unknown;
  }
): () => void;

export function requestMeasure(
  cbOrEditor: (() => void) | Editor,
  options?: {
    readonly key?: unknown;
    readonly read?: () => unknown;
    readonly write?: (next: unknown) => void;
    readonly [key: string]: unknown;
  }
): () => void {
  const run =
    typeof cbOrEditor === 'function'
      ? cbOrEditor
      : () => options?.write?.(options?.read?.());
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  run();
  return NOOP;
}

/** Computes a point inside a rectangle using normalized horizontal and vertical ratios. */
export function resolveAnchorPoint(
  rect: {
    readonly height: number;
    readonly left: number;
    readonly top: number;
    readonly width: number;
  },
  ratioX = 0,
  ratioY = 0
): { readonly x: number; readonly y: number } {
  return {
    x: rect.left + rect.width * ratioX,
    y: rect.top + rect.height * ratioY,
  };
}

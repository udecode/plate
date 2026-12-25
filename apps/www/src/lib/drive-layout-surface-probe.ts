import {
  type ClipBox,
  CONTROL_SELECTOR,
  describe,
  EDGES,
  type Edge,
  hasFullBorder,
  hasRadius,
  hiddenByStyle,
  isInClosedDetails,
  isVisibleElement,
  MAX_DESCENDANTS,
  MIN_CONTROL_INSET,
  MIN_SURFACE_SIZE,
  MIN_TEXT_INSET,
  px,
  visuallyHidden,
} from './drive-layout-dom';

const MAX_SURFACES = 250;

const POPUP_SURFACE_SELECTOR = [
  '[role="listbox"]',
  '[role="menu"]',
  '[role="dialog"]',
  '[data-slot="popover-content"]',
  '[data-slot="dialog-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="select-content"]',
  '[data-slot="hover-card-content"]',
  '[data-slot="command"]',
].join(', ');

const PREVIEW_SURFACE_SELECTOR = '.preview, [data-block-preview]';

const FULL_BLEED_SLOTS = new Set([
  'card-content',
  'card-footer',
  'card-header',
  'dialog-footer',
  'dialog-header',
  'editor-frame',
  'popover-anchor',
  'scroll-area',
  'scroll-area-scrollbar',
  'scroll-area-thumb',
  'scroll-area-viewport',
  'separator',
  'tabs-list',
]);

const FULL_BLEED_PREVIEW_ANCESTORS =
  '[role="toolbar"], [data-slate-editor="true"], [contenteditable="true"], [data-board-frame-name], pre, code, table, iframe, [data-full-bleed="true"]';

const ITEM_ROLES = new Set([
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'tab',
]);

const MEDIA_TAGS = new Set([
  'AUDIO',
  'CANVAS',
  'EMBED',
  'IFRAME',
  'IMG',
  'OBJECT',
  'PICTURE',
  'VIDEO',
]);

function lineageToSurface(
  element: Element,
  surface: Element,
  getStyle: (el: Element) => CSSStyleDeclaration
): { clips: ClipBox[]; inItem: boolean } | null {
  const clips: ClipBox[] = [];
  let inItem = ITEM_ROLES.has(element.getAttribute('role') ?? '');
  for (
    let current = element.parentElement;
    current && current !== surface;
    current = current.parentElement
  ) {
    const style = getStyle(current);
    if (
      hiddenByStyle(style) ||
      style.position === 'absolute' ||
      style.position === 'fixed' ||
      current.classList.contains('sr-only')
    ) {
      return null;
    }
    if (ITEM_ROLES.has(current.getAttribute('role') ?? '')) {
      inItem = true;
    }
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      clips.push({
        element: current,
        x: style.overflowX !== 'visible',
        y: style.overflowY !== 'visible',
      });
    }
  }
  const surfaceStyle = getStyle(surface);
  if (
    surfaceStyle.overflowX !== 'visible' ||
    surfaceStyle.overflowY !== 'visible'
  ) {
    clips.push({
      element: surface,
      x: surfaceStyle.overflowX !== 'visible',
      y: surfaceStyle.overflowY !== 'visible',
    });
  }
  return { clips, inItem };
}

function clippedEdges(rect: DOMRect, clips: ClipBox[]): Set<Edge> | null {
  const cut = new Set<Edge>();
  for (const clip of clips) {
    const bounds = clip.element.getBoundingClientRect();
    if (clip.y) {
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) return null;
      if (rect.top < bounds.top - 0.5) cut.add('top');
      if (rect.bottom > bounds.bottom + 0.5) cut.add('bottom');
    }
    if (clip.x) {
      if (rect.right <= bounds.left || rect.left >= bounds.right) return null;
      if (rect.left < bounds.left - 0.5) cut.add('left');
      if (rect.right > bounds.right + 0.5) cut.add('right');
    }
  }
  return cut;
}

function probeSurfaceInset(
  surface: Element,
  getStyle: (el: Element) => CSSStyleDeclaration,
  push: (issue: string) => void
) {
  const rect = surface.getBoundingClientRect();
  const surfaceStyle = getStyle(surface);
  const inner = {
    bottom: rect.bottom - px(surfaceStyle.borderBottomWidth),
    left: rect.left + px(surfaceStyle.borderLeftWidth),
    right: rect.right - px(surfaceStyle.borderRightWidth),
    top: rect.top + px(surfaceStyle.borderTopWidth),
  };
  if (inner.right - inner.left <= 0 || inner.bottom - inner.top <= 0) return;

  // Full-viewport block previews naturally scroll off the bottom edge.
  const edges: readonly Edge[] = surface.hasAttribute('data-block-preview')
    ? ['top', 'right', 'left']
    : EDGES;

  const checkBox = (
    box: DOMRect,
    floor: number,
    clips: ClipBox[],
    label: string
  ) => {
    if (box.width <= 0 || box.height <= 0) return;
    const cut = clippedEdges(box, clips);
    if (!cut) return;
    const gap: Record<Edge, number> = {
      bottom: inner.bottom - box.bottom,
      left: box.left - inner.left,
      right: inner.right - box.right,
      top: box.top - inner.top,
    };
    for (const edge of edges) {
      if (cut.has(edge) || gap[edge] >= floor) continue;
      if (gap[edge] < -Math.max(box.width, box.height)) continue;
      push(
        `surface-inset: ${label} is ${Math.round(gap[edge])}px from ${describe(surface)} ${edge} edge`
      );
      return;
    }
  };

  const descendants = surface.querySelectorAll(CONTROL_SELECTOR);
  const limit = Math.min(descendants.length, MAX_DESCENDANTS);
  for (let index = 0; index < limit; index += 1) {
    const element = descendants[index];
    const slot = element.getAttribute('data-slot') ?? '';
    if (
      FULL_BLEED_SLOTS.has(slot) ||
      MEDIA_TAGS.has(element.tagName) ||
      element.hasAttribute('data-full-bleed') ||
      element.matches(FULL_BLEED_PREVIEW_ANCESTORS)
    ) {
      continue;
    }
    const fullBleedAncestor = element.closest(FULL_BLEED_PREVIEW_ANCESTORS);
    if (fullBleedAncestor && surface.contains(fullBleedAncestor)) continue;
    if (isInClosedDetails(element)) continue;
    const style = getStyle(element);
    const box = element.getBoundingClientRect();
    if (
      hiddenByStyle(style) ||
      style.position === 'absolute' ||
      style.position === 'fixed' ||
      visuallyHidden(element, style, box)
    ) {
      continue;
    }
    const lineage = lineageToSurface(element, surface, getStyle);
    if (!lineage) continue;
    checkBox(box, MIN_CONTROL_INSET, lineage.clips, describe(element));
  }

  const doc = surface.ownerDocument;
  const walker = doc.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let measured = 0;
  for (
    let node = walker.nextNode();
    node && measured < MAX_DESCENDANTS;
    node = walker.nextNode()
  ) {
    const text = node.nodeValue?.trim();
    if (!text) continue;
    measured += 1;
    const parent = node.parentElement;
    if (
      !parent ||
      parent.closest('svg, script, style, template, noscript') ||
      isInClosedDetails(parent)
    ) {
      continue;
    }
    const fullBleedAncestor = parent.closest(FULL_BLEED_PREVIEW_ANCESTORS);
    if (fullBleedAncestor && surface.contains(fullBleedAncestor)) continue;
    const parentStyle = getStyle(parent);
    if (
      hiddenByStyle(parentStyle) ||
      (parent !== surface &&
        (parentStyle.position === 'absolute' ||
          parentStyle.position === 'fixed'))
    ) {
      continue;
    }
    const lineage =
      parent === surface
        ? { clips: [], inItem: false }
        : lineageToSurface(parent, surface, getStyle);
    if (!lineage) continue;
    range.selectNodeContents(node);
    const textRect = range.getBoundingClientRect();
    if (visuallyHidden(parent, parentStyle, textRect)) continue;
    checkBox(
      textRect,
      lineage.inItem ? MIN_CONTROL_INSET : MIN_TEXT_INSET,
      lineage.clips,
      `text "${text.slice(0, 32)}"`
    );
  }
}

export function collectSurfaceInsetIssues(
  root: Document | HTMLElement,
  getStyle: (el: Element) => CSSStyleDeclaration,
  win: Window,
  push: (issue: string) => void
) {
  const surfaces = new Set<Element>();
  const add = (element: Element) => {
    if (surfaces.size >= MAX_SURFACES || surfaces.has(element)) return;
    if (!isVisibleElement(element, getStyle, win)) return;
    surfaces.add(element);
  };

  for (const el of root.querySelectorAll(PREVIEW_SURFACE_SELECTOR)) {
    add(el);
  }
  for (const el of root.querySelectorAll(POPUP_SURFACE_SELECTOR)) {
    add(el);
  }

  for (const preview of root.querySelectorAll(PREVIEW_SURFACE_SELECTOR)) {
    for (const candidate of preview.querySelectorAll('*')) {
      if (surfaces.size >= MAX_SURFACES) break;
      if (surfaces.has(candidate)) continue;
      if (
        candidate.matches(CONTROL_SELECTOR) ||
        candidate.matches(FULL_BLEED_PREVIEW_ANCESTORS) ||
        FULL_BLEED_SLOTS.has(candidate.getAttribute('data-slot') ?? '')
      ) {
        continue;
      }
      if (!isVisibleElement(candidate, getStyle, win)) continue;
      const rect = candidate.getBoundingClientRect();
      if (Math.min(rect.width, rect.height) < MIN_SURFACE_SIZE) continue;
      const style = getStyle(candidate);
      if (style.display === 'inline') continue;
      if (hasRadius(style) && hasFullBorder(style)) {
        surfaces.add(candidate);
      }
    }
  }

  for (const surface of surfaces) {
    try {
      probeSurfaceInset(surface, getStyle, push);
    } catch {
      // One unreadable surface must not abort the remaining checks.
    }
  }
}

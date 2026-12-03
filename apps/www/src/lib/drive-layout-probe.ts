// Runtime layout and surface-inset probe for Plate www hand-drive visits.
// Runs in dev when PLATE_WWW_DRIVE is enabled; reports concrete visual defects
// (option overflow/collision, flush controls/text against container borders,
// and page horizontal overflow) into visits.jsonl.

const MAX_LAYOUT_ISSUES = 12;
const MAX_ISSUE_LENGTH = 240;
const MAX_SURFACES = 250;
const MAX_DESCENDANTS = 800;
const MIN_CONTROL_INSET = 3.5;
const MIN_TEXT_INSET = 3.5;
const MIN_SURFACE_SIZE = 32;

const OPTION_CONTAINER_SELECTOR = '[role="listbox"], [role="menu"]';
const OPTION_ITEM_SELECTOR =
  '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';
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
const CONTROL_SELECTOR = [
  'button',
  'a[href]',
  'input:not([type="hidden"])',
  'textarea',
  'select',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]:not([contenteditable="true"])',
].join(', ');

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
const EDGES = ['top', 'right', 'bottom', 'left'] as const;

type Edge = (typeof EDGES)[number];
type ClipBox = { element: Element; x: boolean; y: boolean };

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isTransparent(color: string): boolean {
  if (!color || color === 'transparent' || color === 'none') return true;
  const compact = color.replaceAll(/\s+/g, '');
  return (
    /^rgba\(\d+,\d+,\d+,0(?:\.0+)?\)$/.test(compact) ||
    /\/0(?:\.0+)?%?\)$/.test(compact)
  );
}

function hasFullBorder(style: CSSStyleDeclaration): boolean {
  return EDGES.every(
    (edge) =>
      px(style.getPropertyValue(`border-${edge}-width`)) > 0 &&
      style.getPropertyValue(`border-${edge}-style`) !== 'none' &&
      !isTransparent(style.getPropertyValue(`border-${edge}-color`))
  );
}

function hasRadius(style: CSSStyleDeclaration): boolean {
  return (
    px(style.borderTopLeftRadius) > 0 ||
    px(style.borderTopRightRadius) > 0 ||
    px(style.borderBottomRightRadius) > 0 ||
    px(style.borderBottomLeftRadius) > 0
  );
}

function hiddenByStyle(style: CSSStyleDeclaration): boolean {
  return (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    Number.parseFloat(style.opacity) === 0
  );
}

function visuallyHidden(
  element: Element,
  style: CSSStyleDeclaration,
  rect: DOMRect
): boolean {
  return (
    element.classList.contains('sr-only') ||
    style.getPropertyValue('clip') === 'rect(0px, 0px, 0px, 0px)' ||
    style.clipPath === 'inset(50%)' ||
    style.clipPath === 'inset(100%)' ||
    (rect.width <= 1 && rect.height <= 1)
  );
}

function isInClosedDetails(element: Element): boolean {
  for (
    let closedDetails = element.parentElement?.closest('details:not([open])');
    closedDetails;
    closedDetails = closedDetails.parentElement?.closest('details:not([open])')
  ) {
    const firstSummary = closedDetails.querySelector(':scope > summary');
    if (!firstSummary?.contains(element)) {
      return true;
    }
  }
  return false;
}

function isVisibleElement(
  element: Element,
  getStyle: (el: Element) => CSSStyleDeclaration,
  win: Window
): boolean {
  if (element.closest('[hidden]') || isInClosedDetails(element)) return false;
  const style = getStyle(element);
  if (hiddenByStyle(style)) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < win.innerHeight &&
    rect.left < win.innerWidth
  );
}

function describe(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const slot = element.getAttribute('data-slot');
  const role = element.getAttribute('role');
  const label = (
    element.getAttribute('aria-label') ||
    element.textContent ||
    ''
  )
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const qualifier = slot ? `[${slot}]` : role ? `[role=${role}]` : '';
  return `${tag}${qualifier}${label ? ` "${label}"` : ''}`;
}

function effectiveContentBottom(
  element: Element,
  rect: DOMRect,
  style: CSSStyleDeclaration,
  getStyle: (el: Element) => CSSStyleDeclaration
): number {
  let { bottom } = rect;
  if (style.overflowY !== 'visible') return bottom;

  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue?.trim()) continue;
    const parent = node.parentElement;
    if (
      !parent ||
      hiddenByStyle(getStyle(parent)) ||
      isInClosedDetails(parent)
    ) {
      continue;
    }
    range.selectNodeContents(node);
    const { bottom: textBottom, height } = range.getBoundingClientRect();
    if (height > 0 && textBottom > bottom) {
      bottom = textBottom;
    }
  }
  return bottom;
}

function collectOptionIssues(
  root: Document | HTMLElement,
  getStyle: (el: Element) => CSSStyleDeclaration,
  win: Window,
  push: (issue: string) => void
) {
  const containers = root.querySelectorAll(OPTION_CONTAINER_SELECTOR);
  for (const container of containers) {
    if (!isVisibleElement(container, getStyle, win)) continue;
    const items = [...container.querySelectorAll(OPTION_ITEM_SELECTOR)].filter(
      (item) => isVisibleElement(item, getStyle, win)
    );
    if (items.length === 0) continue;

    let prevItem: Element | null = null;
    let prevRect: DOMRect | null = null;
    let prevBottom = 0;

    for (const item of items) {
      const style = getStyle(item);
      const rect = item.getBoundingClientRect();
      const contentBottom = effectiveContentBottom(item, rect, style, getStyle);

      if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') {
        const scrollOverflow = item.scrollHeight - item.clientHeight;
        const paintedOverflow = contentBottom - rect.bottom;
        const overflow = Math.max(scrollOverflow, paintedOverflow);
        if (overflow > 2) {
          push(
            `option-overflow: ${describe(item)} overflows vertically by ${Math.round(overflow)}px`
          );
        }
      }

      if (prevItem && prevRect) {
        const horizontalOverlap =
          Math.min(prevRect.right, rect.right) -
          Math.max(prevRect.left, rect.left);
        if (horizontalOverlap > 2 && prevBottom > rect.top + 1) {
          push(
            `option-overlap: ${describe(prevItem)} overlaps ${describe(item)} by ${Math.round(prevBottom - rect.top)}px`
          );
        }
      }

      prevItem = item;
      prevRect = rect;
      prevBottom = contentBottom;
    }
  }
}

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
    owner: Element,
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
    checkBox(element, box, MIN_CONTROL_INSET, lineage.clips, describe(element));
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
      parent,
      textRect,
      lineage.inItem ? MIN_CONTROL_INSET : MIN_TEXT_INSET,
      lineage.clips,
      `text "${text.slice(0, 32)}"`
    );
  }
}

function collectSurfaceInsetIssues(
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

  // Also check bordered rounded card boxes inside preview frames.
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

export function collectDriveLayoutIssues(
  root: Document | HTMLElement = document
): string[] {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win) return [];

  const issues: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const issue = raw.slice(0, MAX_ISSUE_LENGTH);
    if (issues.length >= MAX_LAYOUT_ISSUES || seen.has(issue)) return;
    seen.add(issue);
    issues.push(issue);
  };

  const styles = new Map<Element, CSSStyleDeclaration>();
  const getStyle = (element: Element) => {
    let cached = styles.get(element);
    if (!cached) {
      cached = win.getComputedStyle(element);
      styles.set(element, cached);
    }
    return cached;
  };

  try {
    if (root === doc) {
      const { scrollWidth } = doc.documentElement;
      if (scrollWidth > win.innerWidth + 2) {
        push(`page-overflow-x: ${scrollWidth}px > ${win.innerWidth}px`);
      }
    }
    collectOptionIssues(root, getStyle, win, push);
    collectSurfaceInsetIssues(root, getStyle, win, push);
  } catch {
    // Return findings collected before any unexpected DOM read failure.
  }

  return issues;
}

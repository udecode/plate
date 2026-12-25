import React, {
  type HTMLAttributes,
  createElement,
  type ReactElement,
  useCallback,
  useSyncExternalStore,
  useState,
  useRef,
  Fragment,
  useEffect,
} from 'react';
import ReactDOM from 'react-dom';

import {
  type NodeKey,
  type ElementNode,
  type Path,
  pathEquals,
  type Editor as CoreEditor,
  isElementNode,
  pathCompare,
  type Descendant,
  type Point,
  isTextNode,
  type Selection,
  childrenGet,
  focusEditor,
  getEditableElement,
  isEditorDragging,
  lastCommitGet,
  nodeGet,
  nodeKey as plateNodeKey,
  nodesEntries,
  resolveDOMNode,
  scrollEditor,
  scrollEditorIntoView,
  selectionGet,
  selectionNodeEntries,
  selectionSet,
  selectionSetNodes,
  toPath,
} from '../../../core';
import { readDropIndicator } from '../../../dom/drag-registry';
import { readShadowAwareSelectionPoints } from '../../../dom/foreign-surface';
import { caretPointFromCoords } from '../../../dom/pointer';
import { clearDOMSelection } from '../../../dom/selection-writes';
import {
  subscribeDomRuntime,
  EDITOR_DOM_RUNTIME,
  useIsomorphicLayoutEffect,
} from '../../../react/dom-state';
import { NOOP_ELEMENT_SUBSCRIBE } from '../../../react/element';
import {
  getMountedRootEditable,
  writeSelectionToMountedEditable,
} from '../../../react/plate-view-lazy-shared';
import { useOptionalEditor as useCoreOptionalEditor } from '../../../react/primitives';
import { nsContainsShadowAware } from '../../foreign-surface/react/contains';
import { findAdjacentEditableExitPoint } from '../../foreign-surface/react/hooks';

const isTrailingBlockPointDrag = (
  start: Readonly<{ x: number; y: number }> | null,
  end: Readonly<{ x: number; y: number }>
): boolean =>
  start !== null &&
  Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) >= 4;

const NS_EDITOR_ELEMENT_SELECTOR = '[data-editor-node="element"]';

const NS_START_ATTRIBUTE = 'data-node-selection-start';

const NS_DRAG_START_DISTANCE = 4;

const NS_AUTOSCROLL_EDGE_SIZE = 48;

const NS_AUTOSCROLL_BASE_FRAME_MS = 1000 / 60;

const NS_AUTOSCROLL_MAX_SPEED = 28 * 60;

const NS_AUTOSCROLL_MAX_DT_MS = 64;

const NS_AUTOSCROLL_RESET_MS = 200;

const NS_SCROLLABLE_OVERFLOW_RE = /(auto|scroll|overlay)/;

const NS_CLIPPING_OVERFLOW_RE = /^(auto|clip|hidden|overlay|scroll)$/;

const NS_POSITIONED_RE = /^(absolute|fixed|relative|sticky)$/;

const NS_CONTAINING_CONTAIN_RE = /\b(content|layout|paint|strict)\b/;

const NS_CONTAINING_WILL_CHANGE_RE = /\b(filter|perspective|transform)\b/;

const NS_NON_BLOCK_CONTENT_TYPES = new Set([
  'boardArrow',
  'boardFrame',
  'boardImage',
  'boardShape',
  'boardStroke',
  'codeLine',
  'code_line',
  'code-line',
  'column',
  'detailsSummary',
  'summary',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'table_cell',
  'table_header_cell',
  'table_row',
  'td',
  'th',
  'tr',
]);

type NsRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

type NsBounds = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type NsClientPoint = Readonly<{ x: number; y: number }>;

type NsSelectionEntry = Readonly<{
  key: NodeKey;
  node: ElementNode;
  path: Path;
}>;

type NsSelectionCandidate = NsSelectionEntry &
  Readonly<{ rect: DOMRect; target: HTMLElement }>;

type NsMarqueeStart = NsClientPoint & {
  readonly follow?: Readonly<{
    edge: 'above' | 'below' | 'within';
    key: NodeKey;
    offset: number;
  }>;
};

const NS_INVALIDATION_RANK = { none: 0, geometry: 1, candidates: 2 } as const;

type NsInvalidation = keyof typeof NS_INVALIDATION_RANK;

type NsAutoScrollState = Readonly<{
  direction: -1 | 1;
  lastTime: number;
  remainder: number;
}>;

const NS_AUTOSCROLL_STATE = new WeakMap<Element, NsAutoScrollState>();

function nsPathIsAncestor(ancestor: Path, descendant: Path): boolean {
  if (ancestor.length >= descendant.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== descendant[i]) return false;
  }
  return true;
}

function nsSamePaths(left: readonly Path[], right: readonly Path[]): boolean {
  return (
    left.length === right.length &&
    left.every((path, index) => pathEquals(path, right[index]))
  );
}

function nsGetFlatTreeParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return 'host' in root && root.host instanceof Element ? root.host : null;
}

function nsResolveDeepActiveElement(
  root: Document | ShadowRoot
): globalThis.Element | null {
  let active: globalThis.Element | null = root.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function nsIsElementFocused(editable: HTMLElement): boolean {
  const rootNode = editable.getRootNode();
  const active =
    'activeElement' in rootNode
      ? nsResolveDeepActiveElement(rootNode as Document | ShadowRoot)
      : nsResolveDeepActiveElement(editable.ownerDocument);
  return (
    active !== null &&
    (active === editable || nsContainsShadowAware(editable, active))
  );
}

function nsHasExternalFocus(
  editable: HTMLElement,
  ownerDocument: Document,
  ownerWindow: Window
): boolean {
  const rootNode = editable.getRootNode();
  let active: globalThis.Element | null =
    'activeElement' in rootNode
      ? nsResolveDeepActiveElement(rootNode as Document | ShadowRoot)
      : null;
  if (!active) {
    active = nsResolveDeepActiveElement(ownerDocument);
  }
  if (
    !active ||
    active === ownerDocument.body ||
    active === ownerDocument.documentElement
  ) {
    try {
      const frame = ownerWindow.frameElement;
      const parentDoc = frame?.ownerDocument;
      if (parentDoc) {
        const parentActive = nsResolveDeepActiveElement(parentDoc);
        if (
          parentActive &&
          parentActive !== frame &&
          parentActive !== parentDoc.body &&
          parentActive !== parentDoc.documentElement
        ) {
          return true;
        }
      }
    } catch {
      // Cross-origin frame access is denied.
    }
    return false;
  }
  return active !== editable && !nsContainsShadowAware(editable, active);
}

function nsGetRootSelection(scope: Element): globalThis.Selection | null {
  const rootNode = scope.getRootNode();
  if (
    rootNode &&
    'getSelection' in rootNode &&
    typeof (rootNode as Document).getSelection === 'function'
  ) {
    return (rootNode as Document).getSelection();
  }
  return scope.ownerDocument.getSelection();
}

function nsClearEditableDOMSelection(
  scope: HTMLElement,
  policy: 'focused' | 'owned'
): boolean {
  if (!scope.isConnected) return false;
  if (policy === 'focused' && !nsIsElementFocused(scope)) return false;
  const domSelection = nsGetRootSelection(scope);
  if (!domSelection || domSelection.rangeCount === 0) return false;
  const root = scope.getRootNode();
  const points = readShadowAwareSelectionPoints(
    scope,
    domSelection,
    'host' in root ? [root as ShadowRoot] : undefined
  );
  if (
    !points ||
    !(
      nsContainsShadowAware(scope, points.anchor[0]) ||
      nsContainsShadowAware(scope, points.focus[0])
    )
  ) {
    return false;
  }
  const elOf = (node: Node) =>
    node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (
    policy === 'focused' &&
    points.anchor[0] === points.focus[0] &&
    points.anchor[1] === points.focus[1] &&
    elOf(points.anchor[0])?.closest?.('[data-editor-node-selection-ime]')
  ) {
    return true;
  }
  if (
    policy === 'owned' &&
    [points.anchor, points.focus].some(([node]) =>
      elOf(node)?.closest('[data-editor]')
    )
  ) {
    return false;
  }
  clearDOMSelection(domSelection);
  return true;
}

function nsIsSelectionCandidate(
  editor: CoreEditor,
  element: ElementNode
): boolean {
  if (NS_NON_BLOCK_CONTENT_TYPES.has(element.type)) return false;
  const behavior = editor.state.schema.getElementBehavior(element);
  if (behavior.inline || !behavior.selectable) return false;
  const rawEl = editor.state.schema.element(element.type) as
    | { readonly blockContent?: boolean }
    | undefined;
  if (rawEl?.blockContent === false) return false;
  return true;
}

function nsIsContainingBlock(style: CSSStyleDeclaration): boolean {
  const isSet = (value: string | undefined) => !!value && value !== 'none';
  return (
    isSet(style.transform) ||
    isSet(style.perspective) ||
    isSet(style.filter) ||
    isSet(style.getPropertyValue('backdrop-filter')) ||
    NS_CONTAINING_CONTAIN_RE.test(style.contain ?? '') ||
    NS_CONTAINING_WILL_CHANGE_RE.test(style.willChange ?? '')
  );
}

function nsGetVisibleRect(element: Element): NsBounds | null {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) return null;

  const ownStyle = view.getComputedStyle(element);
  let { position } = ownStyle;
  let parent = nsGetFlatTreeParent(element);
  const clipBoxes: Array<{
    readonly clientHeight: number;
    readonly clientLeft: number;
    readonly clientTop: number;
    readonly clientWidth: number;
    readonly element: Element;
    readonly offsetHeight: number | undefined;
    readonly offsetWidth: number | undefined;
    readonly x: boolean;
    readonly y: boolean;
  }> = [];

  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const next = nsGetFlatTreeParent(parent);
    const style = view.getComputedStyle(parent);
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' && !NS_POSITIONED_RE.test(style.position))) &&
      !nsIsContainingBlock(style);
    if (!escapes) {
      const clips = style.display !== 'contents' && style.display !== 'inline';
      const x = clips && NS_CLIPPING_OVERFLOW_RE.test(style.overflowX);
      const y = clips && NS_CLIPPING_OVERFLOW_RE.test(style.overflowY);
      if (x || y) {
        const htmlParent = parent as Partial<HTMLElement>;
        clipBoxes.push({
          clientHeight: parent.clientHeight,
          clientLeft: parent.clientLeft,
          clientTop: parent.clientTop,
          clientWidth: parent.clientWidth,
          element: parent,
          offsetHeight: htmlParent.offsetHeight,
          offsetWidth: htmlParent.offsetWidth,
          x,
          y,
        });
      }
      ({ position } = style);
    }
    parent = next;
  }

  const rect = element.getBoundingClientRect();
  const docEl = doc.documentElement;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, 0);
  let right = Math.min(rect.right, docEl.clientWidth || view.innerWidth);
  let bottom = Math.min(rect.bottom, docEl.clientHeight || view.innerHeight);

  for (const box of clipBoxes) {
    const clip = box.element.getBoundingClientRect();
    const scaleX = box.offsetWidth ? clip.width / box.offsetWidth : 1;
    const scaleY = box.offsetHeight ? clip.height / box.offsetHeight : 1;
    if (box.x) {
      const clipLeft = clip.left + box.clientLeft * scaleX;
      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.clientTop * scaleY;
      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.clientHeight * scaleY);
    }
  }

  return right > left && bottom > top ? { bottom, left, right, top } : null;
}

function nsAutoScroll(rootElement: HTMLElement, point: NsClientPoint): number {
  const doc = rootElement.ownerDocument;
  const win = doc.defaultView;
  if (!win) return 0;

  const timelineNow = doc.timeline?.currentTime;
  const timestamp =
    typeof timelineNow === 'number' && timelineNow > 0
      ? timelineNow
      : (win.performance?.now() ?? Date.now());

  const tryScroller = (
    scroller: Element,
    box: NsBounds,
    maxScrollTop: number,
    readTop: () => number,
    scrollBy: (delta: number) => void
  ): number | null => {
    if (point.x < box.left || point.x > box.right) return null;
    const edgeSize = Math.min(
      NS_AUTOSCROLL_EDGE_SIZE,
      (box.bottom - box.top) / 2
    );
    if (edgeSize <= 0) return null;
    const topDistance = point.y - box.top;
    const bottomDistance = box.bottom - point.y;
    let direction: -1 | 1;
    let intensity: number;
    if (topDistance < edgeSize) {
      direction = -1;
      intensity = 1 - Math.max(0, topDistance) / edgeSize;
    } else if (bottomDistance < edgeSize) {
      direction = 1;
      intensity = 1 - Math.max(0, bottomDistance) / edgeSize;
    } else {
      return null;
    }
    const currentTop = readTop();
    const canMove = direction < 0 ? currentTop > 0 : currentTop < maxScrollTop;
    if (!canMove) return null;

    const previous = NS_AUTOSCROLL_STATE.get(scroller);
    const elapsed =
      previous && previous.direction === direction
        ? timestamp - previous.lastTime
        : Number.POSITIVE_INFINITY;
    const isContinuous = elapsed > 0 && elapsed <= NS_AUTOSCROLL_RESET_MS;
    const dt = isContinuous
      ? Math.min(elapsed, NS_AUTOSCROLL_MAX_DT_MS)
      : NS_AUTOSCROLL_BASE_FRAME_MS;
    const carry = isContinuous && previous ? previous.remainder : 0;
    const exact =
      direction * intensity * NS_AUTOSCROLL_MAX_SPEED * (dt / 1000) + carry;
    const truncated = Math.trunc(exact);
    const delta = truncated === 0 ? direction : truncated;
    const remainder = truncated === 0 ? 0 : exact - truncated;

    scrollBy(delta);
    NS_AUTOSCROLL_STATE.set(scroller, {
      direction,
      lastTime: timestamp,
      remainder,
    });
    return readTop() - currentTop;
  };

  for (
    let parent: Element | null = rootElement;
    parent;
    parent = nsGetFlatTreeParent(parent)
  ) {
    const style = win.getComputedStyle(parent);
    if (
      !NS_SCROLLABLE_OVERFLOW_RE.test(style.overflowY ?? '') ||
      parent.scrollHeight <= parent.clientHeight
    ) {
      continue;
    }
    const box = nsGetVisibleRect(parent);
    if (!box) continue;
    const scroller = parent;
    const moved = tryScroller(
      scroller,
      box,
      scroller.scrollHeight - scroller.clientHeight,
      () => scroller.scrollTop,
      (delta) => {
        scroller.scrollTop += delta;
      }
    );
    if (moved !== null) return moved;
  }

  const { scrollingElement } = doc;
  if (
    scrollingElement &&
    scrollingElement.scrollHeight > scrollingElement.clientHeight
  ) {
    const docEl = doc.documentElement;
    const moved = tryScroller(
      scrollingElement,
      {
        bottom: docEl.clientHeight || win.innerHeight,
        left: 0,
        right: docEl.clientWidth || win.innerWidth,
        top: 0,
      },
      scrollingElement.scrollHeight - scrollingElement.clientHeight,
      () => scrollingElement.scrollTop,
      (delta) => {
        win.scrollBy(0, delta);
      }
    );
    if (moved !== null) return moved;
  }

  return 0;
}

const nsRectFromPoints = (
  start: NsClientPoint,
  end: NsClientPoint
): NsRect => ({
  height: Math.abs(end.y - start.y),
  left: Math.min(start.x, end.x),
  top: Math.min(start.y, end.y),
  width: Math.abs(end.x - start.x),
});

const nsClipRect = (rect: NsRect, visible: NsBounds | null): NsRect => {
  if (!visible) return { height: 0, left: rect.left, top: rect.top, width: 0 };
  const left = Math.max(rect.left, visible.left);
  const top = Math.max(rect.top, visible.top);
  return {
    height: Math.max(0, Math.min(rect.top + rect.height, visible.bottom) - top),
    left,
    top,
    width: Math.max(0, Math.min(rect.left + rect.width, visible.right) - left),
  };
};

const nsIntersects = (selection: NsRect, target: DOMRect): boolean =>
  selection.left <= target.right &&
  selection.left + selection.width >= target.left &&
  selection.top <= target.bottom &&
  selection.top + selection.height >= target.top;

const nsHasBox = (rect: DOMRect): boolean => rect.width > 0 || rect.height > 0;

const nsDistance = (value: number, low: number, high: number): number =>
  Math.max(low - value, value - high, 0);

const nsIsNearer = (
  point: NsClientPoint,
  candidate: NsSelectionCandidate,
  nearest: NsSelectionCandidate
): boolean => {
  const vertical =
    nsDistance(point.y, candidate.rect.top, candidate.rect.bottom) -
    nsDistance(point.y, nearest.rect.top, nearest.rect.bottom);
  if (vertical !== 0) return vertical < 0;
  const horizontal =
    nsDistance(point.x, candidate.rect.left, candidate.rect.right) -
    nsDistance(point.x, nearest.rect.left, nearest.rect.right);
  if (horizontal !== 0) return horizontal < 0;
  return candidate.path.length > nearest.path.length;
};

const nsCaptureStart = (
  point: NsClientPoint,
  candidates: readonly NsSelectionCandidate[],
  content: NsClientPoint
): NsMarqueeStart => {
  const start = { x: point.x - content.x, y: point.y - content.y };
  let nearest: NsSelectionCandidate | undefined;
  for (const candidate of candidates) {
    if (
      nsHasBox(candidate.rect) &&
      (!nearest || nsIsNearer(point, candidate, nearest))
    ) {
      nearest = candidate;
    }
  }
  if (!nearest) return start;
  const { bottom, top } = nearest.rect;
  const follow =
    point.y < top
      ? ({ edge: 'above', offset: top - point.y } as const)
      : point.y > bottom
        ? ({ edge: 'below', offset: point.y - bottom } as const)
        : ({ edge: 'within', offset: point.y - top } as const);
  return { ...start, follow: { ...follow, key: nearest.key } };
};

const nsFollowStart = (
  start: NsMarqueeStart,
  candidates: readonly NsSelectionCandidate[],
  content: NsClientPoint
): NsMarqueeStart => {
  const { follow } = start;
  const rect = follow
    ? candidates.find(({ key }) => key === follow.key)?.rect
    : undefined;
  if (!follow || !rect || !nsHasBox(rect)) return start;
  const y =
    follow.edge === 'above'
      ? rect.top - follow.offset
      : follow.edge === 'below'
        ? rect.bottom + follow.offset
        : Math.min(rect.top + follow.offset, rect.bottom);
  return { ...start, y: y - content.y };
};

function nsBuildElementKeyMap(
  editor: CoreEditor,
  root?: string
): Map<string, NsSelectionEntry> {
  const byKey = new Map<string, NsSelectionEntry>();
  for (const [node, path] of nodesEntries(
    editor,
    root ? { root } : undefined
  )) {
    if (path.length === 0 || !isElementNode(node)) continue;
    const key = plateNodeKey(editor, node, root);
    if (key === null || key === undefined) continue;
    byKey.set(String(key), { key, node, path });
  }
  return byKey;
}

function unwrapNsCandidateElement(element: HTMLElement): HTMLElement {
  if (
    !element.hasAttribute('data-widget-key') &&
    element.getAttribute('data-editor-widget') !== 'element'
  ) {
    return element;
  }
  const portal = Array.from(element.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child.getAttribute('data-widget-portal') === 'true'
  );
  if (!portal) return element;
  const keyAttr =
    element.getAttribute('data-editor-node-key') ??
    element.getAttribute('data-widget-key');
  if (keyAttr) {
    const safeKey =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(keyAttr)
        : keyAttr.replace(/["\\]/g, '\\$&');
    const keyed = portal.querySelector<HTMLElement>(
      `[data-editor-node="element"][data-editor-node-key="${safeKey}"], [data-node-key="${safeKey}"]`
    );
    if (keyed && nsHasBox(keyed.getBoundingClientRect())) {
      return keyed;
    }
  }
  const firstChild = portal.firstElementChild;
  if (
    firstChild instanceof HTMLElement &&
    portal.children.length === 1 &&
    nsHasBox(firstChild.getBoundingClientRect())
  ) {
    return firstChild;
  }
  return element;
}

function nsGetSelectionCandidates(
  editor: CoreEditor,
  editable: HTMLElement,
  existingByKey?: Map<string, NsSelectionEntry>
): readonly NsSelectionCandidate[] {
  const rawRoot = editable.getAttribute('data-editor-root');
  const root =
    rawRoot && rawRoot.length > 0 && rawRoot !== 'main' ? rawRoot : undefined;
  const byKey = existingByKey ?? nsBuildElementKeyMap(editor, root);
  const entries = new Map<string, NsSelectionCandidate>();
  const targetsByPath = new Map<string, HTMLElement>();

  const resolveElementEntry = (
    element: HTMLElement
  ): NsSelectionEntry | undefined => {
    const keyAttr =
      element.getAttribute('data-editor-node-key') ??
      element.getAttribute('data-node-key') ??
      element.getAttribute('data-widget-key');
    if (keyAttr) {
      const byAttr = byKey.get(keyAttr);
      if (byAttr) return byAttr;
    }
    const fallbackPath = toPath(editor, element) ?? null;
    if (fallbackPath && fallbackPath.length > 0) {
      const fallbackNode = nodeGet(editor, fallbackPath, root);
      if (fallbackNode && isElementNode(fallbackNode)) {
        const fallbackKey = plateNodeKey(editor, fallbackNode, root);
        if (fallbackKey !== null && fallbackKey !== undefined) {
          return {
            key: fallbackKey,
            node: fallbackNode,
            path: fallbackPath,
          };
        }
      }
    }
    return undefined;
  };

  editable
    .querySelectorAll<HTMLElement>('[data-node-selection-target]')
    .forEach((target) => {
      let owner = target.closest<HTMLElement>(NS_EDITOR_ELEMENT_SELECTOR);
      while (owner && nsContainsShadowAware(editable, owner)) {
        const entry = resolveElementEntry(owner);
        if (entry) {
          if (nsIsSelectionCandidate(editor, entry.node)) {
            const pathKey = entry.path.join(',');
            if (!targetsByPath.has(pathKey)) targetsByPath.set(pathKey, target);
          }
          break;
        }
        owner =
          owner.parentElement?.closest<HTMLElement>(
            NS_EDITOR_ELEMENT_SELECTOR
          ) ?? null;
      }
    });

  editable
    .querySelectorAll<HTMLElement>(NS_EDITOR_ELEMENT_SELECTOR)
    .forEach((element) => {
      const entry = resolveElementEntry(element);
      if (!entry || !nsIsSelectionCandidate(editor, entry.node)) return;
      const pathKey = entry.path.join(',');
      const target =
        targetsByPath.get(pathKey) ?? unwrapNsCandidateElement(element);
      entries.set(pathKey, {
        ...entry,
        rect: target.getBoundingClientRect(),
        target,
      });
    });

  return [...entries.values()];
}

function nsGetSelectionEntriesByKeys(
  editor: CoreEditor,
  keys: readonly NodeKey[],
  existingByKey?: Map<string, NsSelectionEntry>,
  root?: string
): readonly NsSelectionEntry[] {
  if (keys.length === 0) return [];
  const byKey = existingByKey ?? nsBuildElementKeyMap(editor, root);
  const out: NsSelectionEntry[] = [];
  for (const key of keys) {
    const entry = byKey.get(String(key));
    if (entry && nsIsSelectionCandidate(editor, entry.node)) {
      out.push(entry);
    }
  }
  return out;
}

function nsGetSelectableEntries(
  candidates: readonly NsSelectionCandidate[],
  selectionRect: NsRect,
  baseEntries: readonly NsSelectionEntry[]
): readonly NsSelectionEntry[] {
  const entries = new Map<string, NsSelectionEntry>();
  for (const entry of baseEntries) {
    entries.set(entry.path.join(','), entry);
  }
  for (const candidate of candidates) {
    if (nsIntersects(selectionRect, candidate.rect)) {
      entries.set(candidate.path.join(','), candidate);
    }
  }
  const ordered = [...entries.values()].sort((left, right) =>
    pathCompare(left.path, right.path)
  );
  const kept: NsSelectionEntry[] = [];
  for (const entry of ordered) {
    const prev = kept.at(-1);
    if (
      prev &&
      (pathEquals(prev.path, entry.path) ||
        nsPathIsAncestor(prev.path, entry.path))
    ) {
      continue;
    }
    kept.push(entry);
  }
  return kept;
}

function nsFindEdgeTextPoint(
  node: Descendant,
  path: Path,
  edge: 'end' | 'start'
): Point | null {
  if (isTextNode(node)) {
    return { offset: edge === 'start' ? 0 : node.text.length, path };
  }
  if (!isElementNode(node) || node.children.length === 0) return null;
  if (edge === 'start') {
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = nsFindEdgeTextPoint(node.children[i], [...path, i], 'start');
      if (hit) return hit;
    }
  } else {
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const hit = nsFindEdgeTextPoint(node.children[i], [...path, i], 'end');
      if (hit) return hit;
    }
  }
  return null;
}

function nsResolveCaretAtClientPoint(
  editor: CoreEditor,
  editable: HTMLElement,
  clientX: number,
  clientY: number
): Selection | null {
  const rawRoot = editable.getAttribute('data-editor-root');
  const root =
    rawRoot && rawRoot.length > 0 && rawRoot !== 'main' ? rawRoot : undefined;
  const hit = caretPointFromCoords(
    editable.ownerDocument,
    clientX,
    clientY,
    editable
  );
  const hitNode = hit?.node ?? null;
  const hitOffset = hit?.offset ?? 0;

  if (hitNode && nsContainsShadowAware(editable, hitNode)) {
    const textHostEl =
      hitNode.nodeType === 3
        ? hitNode.parentElement?.closest<HTMLElement>(
            '[data-editor-node="text"]'
          )
        : hitNode instanceof Element
          ? hitNode.closest<HTMLElement>('[data-editor-node="text"]')
          : null;
    const textKey = textHostEl?.getAttribute('data-editor-node-key');
    if (textKey) {
      for (const [node, path] of nodesEntries(
        editor,
        root ? { root } : undefined
      )) {
        if (!isTextNode(node)) continue;
        const key = plateNodeKey(editor, node, root);
        if (key !== null && key !== undefined && String(key) === textKey) {
          let offset = hitOffset;
          if (hitNode.nodeType === 3) {
            const raw = hitNode.textContent ?? '';
            if (raw.startsWith('\uFEFF') && offset > 0) offset -= 1;
          }
          const clamped = Math.max(0, Math.min(offset, node.text.length));
          const pt: Point = { offset: clamped, path };
          return root
            ? { anchor: pt, focus: pt, kind: 'text', root }
            : { anchor: pt, focus: pt, kind: 'text' };
        }
      }
    }
  }

  const children = childrenGet(editor, root);
  if (children.length === 0) return null;

  const candidates = nsGetSelectionCandidates(editor, editable);
  let nearest: NsSelectionCandidate | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (!nsHasBox(candidate.rect)) continue;
    const dist = nsDistance(clientY, candidate.rect.top, candidate.rect.bottom);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = candidate;
    }
  }

  if (nearest) {
    const edge: 'end' | 'start' =
      clientY < nearest.rect.top
        ? 'start'
        : clientY > nearest.rect.bottom
          ? 'end'
          : clientX <= nearest.rect.left + nearest.rect.width / 2
            ? 'start'
            : 'end';
    const pt = nsFindEdgeTextPoint(nearest.node, nearest.path, edge);
    if (pt) {
      return root
        ? { anchor: pt, focus: pt, kind: 'text', root }
        : { anchor: pt, focus: pt, kind: 'text' };
    }
  }

  const editableRect = editable.getBoundingClientRect();
  const fallbackEdge: 'end' | 'start' =
    clientY > editableRect.bottom ? 'end' : 'start';
  const idx = fallbackEdge === 'start' ? 0 : children.length - 1;
  const fallbackPt = nsFindEdgeTextPoint(children[idx], [idx], fallbackEdge);
  return fallbackPt
    ? root
      ? { anchor: fallbackPt, focus: fallbackPt, kind: 'text', root }
      : { anchor: fallbackPt, focus: fallbackPt, kind: 'text' }
    : null;
}

type NsDragEntry = {
  cancelGesture: () => void;
  claimPress: (event: PointerEvent) => void;
  editable: HTMLElement;
  onClick: (event: MouseEvent) => void;
  onDragStart: (event: Event) => void;
  onGeometryChange: () => void;
  onKey: (event: KeyboardEvent) => void;
  onPointerDown: (event: PointerEvent) => void;
  onPointerEnd: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
};

type NsDocumentHub = {
  activeEntries: Set<NsDragEntry>;
  detach: () => void;
  entries: Set<NsDragEntry>;
  entriesByEditable: Map<HTMLElement, NsDragEntry>;
};

const NS_DOCUMENT_HUBS = new WeakMap<Document, NsDocumentHub>();

function nsGetDocumentHub(
  ownerDocument: Document,
  ownerWindow: Window
): NsDocumentHub {
  let hub = NS_DOCUMENT_HUBS.get(ownerDocument);
  if (hub) return hub;

  const entries = new Set<NsDragEntry>();
  const activeEntries = new Set<NsDragEntry>();
  const entriesByEditable = new Map<HTMLElement, NsDragEntry>();

  const onBlur = () => {
    for (const entry of [...activeEntries]) entry.cancelGesture();
  };
  const onKey = (event: KeyboardEvent) => {
    const called = new Set<NsDragEntry>();
    for (const entry of [...activeEntries]) {
      called.add(entry);
      entry.onKey(event);
    }
    const [composedOrigin] = event.composedPath();
    const origin = composedOrigin ?? event.target;
    const HTMLElementCtor = (
      ownerWindow as Window & { HTMLElement?: typeof HTMLElement }
    ).HTMLElement;
    if (HTMLElementCtor && origin instanceof HTMLElementCtor) {
      const entry = entriesByEditable.get(origin);
      if (entry && !called.has(entry)) {
        entry.onKey(event);
      }
    }
  };
  const onClick = (event: MouseEvent) => {
    for (const entry of [...activeEntries]) entry.onClick(event);
  };
  const onDragStart = (event: Event) => {
    for (const entry of [...activeEntries]) entry.onDragStart(event);
  };
  const onPointerDown = (event: PointerEvent) => {
    for (const entry of [...entries]) entry.onPointerDown(event);
  };
  const onPointerMove = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.onPointerMove(event);
  };
  const onClaimPress = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.claimPress(event);
  };
  const onPointerEnd = (event: PointerEvent) => {
    for (const entry of [...activeEntries]) entry.onPointerEnd(event);
  };
  const onGeometryChange = () => {
    for (const entry of [...activeEntries]) entry.onGeometryChange();
  };

  ownerWindow.addEventListener('blur', onBlur);
  ownerDocument.addEventListener('keydown', onKey, true);
  ownerDocument.addEventListener('keyup', onKey, true);
  ownerDocument.addEventListener('click', onClick, true);
  ownerDocument.addEventListener('dragstart', onDragStart, true);
  ownerDocument.addEventListener('lostpointercapture', onPointerEnd, true);
  ownerDocument.addEventListener('pointercancel', onPointerEnd, true);
  ownerDocument.addEventListener('pointerdown', onPointerDown, true);
  ownerDocument.addEventListener('pointermove', onPointerMove, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener('pointerup', onPointerEnd, true);
  ownerWindow.addEventListener('pointermove', onClaimPress, {
    capture: true,
    passive: false,
  });
  ownerDocument.addEventListener('scroll', onGeometryChange, {
    capture: true,
    passive: true,
  });
  ownerWindow.addEventListener('resize', onGeometryChange, { passive: true });

  hub = {
    activeEntries,
    detach: () => {
      ownerWindow.removeEventListener('blur', onBlur);
      ownerDocument.removeEventListener('keydown', onKey, true);
      ownerDocument.removeEventListener('keyup', onKey, true);
      ownerDocument.removeEventListener('click', onClick, true);
      ownerDocument.removeEventListener('dragstart', onDragStart, true);
      ownerDocument.removeEventListener(
        'lostpointercapture',
        onPointerEnd,
        true
      );
      ownerDocument.removeEventListener('pointercancel', onPointerEnd, true);
      ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
      ownerDocument.removeEventListener('pointermove', onPointerMove, true);
      ownerDocument.removeEventListener('pointerup', onPointerEnd, true);
      ownerWindow.removeEventListener('pointermove', onClaimPress, true);
      ownerDocument.removeEventListener('scroll', onGeometryChange, true);
      ownerWindow.removeEventListener('resize', onGeometryChange);
      NS_DOCUMENT_HUBS.delete(ownerDocument);
    },
    entries,
    entriesByEditable,
  };
  NS_DOCUMENT_HUBS.set(ownerDocument, hub);
  return hub;
}

/** Props for the NodeSelectionHighlight overlay component. */
export interface NodeSelectionHighlightProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly container?: HTMLElement | null;
}

function syncHighlightTargetPositions(
  patched: Map<HTMLElement, string>,
  nextTargetElements: readonly HTMLElement[]
): void {
  const nextSet = new Set(nextTargetElements);
  const toRestore: Array<readonly [HTMLElement, string]> = [];
  for (const [el, prevPos] of patched) {
    if (!nextSet.has(el)) {
      toRestore.push([el, prevPos]);
    }
  }
  const toRelativize: HTMLElement[] = [];
  for (const target of nextTargetElements) {
    if (target.getAttribute('data-editor-inline') === 'true') continue;
    const inlinePos = target.style.position;
    if (patched.has(target)) {
      if (inlinePos !== 'relative') {
        const computedPos =
          target.ownerDocument.defaultView?.getComputedStyle?.(
            target
          )?.position;
        if (
          !computedPos ||
          computedPos === 'static' ||
          computedPos === 'relative'
        ) {
          toRelativize.push(target);
        }
      }
      continue;
    }
    const win = target.ownerDocument.defaultView;
    const computedPos = win?.getComputedStyle?.(target)?.position;
    if (
      computedPos === 'static' ||
      ((!computedPos || computedPos === 'relative') && !inlinePos)
    ) {
      toRelativize.push(target);
    }
  }
  for (const [el, prevPos] of toRestore) {
    if (el.style.position === 'relative') {
      if (prevPos) {
        el.style.position = prevPos;
      } else {
        el.style.removeProperty('position');
      }
    }
    patched.delete(el);
  }
  for (const target of toRelativize) {
    if (!patched.has(target)) {
      patched.set(target, target.style.position);
    }
    target.style.position = 'relative';
  }
}

function restoreHighlightTargetPositions(
  patched: Map<HTMLElement, string>
): void {
  for (const [el, prevPos] of patched) {
    if (el.style.position === 'relative') {
      if (prevPos) {
        el.style.position = prevPos;
      } else {
        el.style.removeProperty('position');
      }
    }
  }
  patched.clear();
}

const SelectionPortal = React.memo(
  ({
    target,
    className,
    style,
    ...props
  }: Omit<NodeSelectionHighlightProps, 'container'> & {
    target: HTMLElement;
  }) =>
    ReactDOM.createPortal(
      createElement('div', {
        ...props,
        'aria-hidden': true,
        className,
        contentEditable: false,
        'data-editor-root-chrome-ignore': 'true',
        'data-node-selection-highlight': 'true',
        'data-slot': 'node-selection-highlight',
        style: {
          ...style,
          inset: 0,
          pointerEvents: 'none',
          position: 'absolute',
        },
      }),
      target
    )
);

SelectionPortal.displayName = 'SelectionPortal';

/** Renders visual selection highlights over selected block and void elements. */
export function NodeSelectionHighlight({
  className,
  container: _container,
  style,
  ...props
}: NodeSelectionHighlightProps): ReactElement | null {
  const editor = useCoreOptionalEditor();
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!editor) return NOOP_ELEMENT_SUBSCRIBE();
      const unsubEditor = editor.subscribe(onChange);
      const unsubDom = subscribeDomRuntime(editor, onChange);
      return () => {
        unsubEditor();
        unsubDom();
      };
    },
    [editor]
  );
  const selectionKey = useSyncExternalStore(
    subscribe,
    () => {
      if (!editor) return '';
      const sel = selectionGet(editor);
      if (
        !sel ||
        sel.kind !== 'node' ||
        (sel.mode ?? 'block') !== 'block' ||
        sel.paths.length === 0
      ) {
        return '';
      }
      const selRoot = (sel as { readonly root?: string }).root ?? '';
      return `${selRoot}:${sel.paths.map((p) => p.join(',')).join('|')}`;
    },
    () => ''
  );
  const [targetRevision, setTargetRevision] = useState(0);

  const resolveTargets = (
    revision: number
  ): ReadonlyArray<{
    readonly key: string;
    readonly target: HTMLElement;
  }> => {
    if (!editor || !selectionKey) return [];
    const sel = selectionGet(editor);
    if (
      !sel ||
      sel.kind !== 'node' ||
      (sel.mode ?? 'block') !== 'block' ||
      sel.paths.length === 0
    ) {
      return [];
    }
    const rawRoot = (sel as { readonly root?: string }).root;
    const normRoot = rawRoot === 'main' ? undefined : rawRoot;
    const editable =
      (normRoot
        ? (getMountedRootEditable(editor, normRoot) ??
          getEditableElement(editor, normRoot))
        : null) ??
      EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
      getEditableElement(editor);
    if (!editable) return [];
    const out: Array<{ readonly key: string; readonly target: HTMLElement }> =
      [];
    for (const p of sel.paths) {
      const node = nodeGet(editor, p, normRoot);
      if (
        !node ||
        !isElementNode(node) ||
        !nsIsSelectionCandidate(editor, node)
      ) {
        continue;
      }
      const nodeKey = plateNodeKey(editor, node, normRoot);
      if (nodeKey === null || nodeKey === undefined) continue;
      const keyStr = String(nodeKey);
      const safeKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(keyStr)
          : keyStr.replace(/["\\]/g, '\\$&');
      const portalMatch = editable.querySelector<HTMLElement>(
        `[data-widget-portal="true"] [data-editor-node="element"][data-editor-node-key="${safeKey}"]`
      );
      let directMatch: HTMLElement | null =
        portalMatch ??
        editable.querySelector<HTMLElement>(
          `[data-editor-node="element"][data-editor-node-key="${safeKey}"]`
        );
      if (!directMatch) {
        const apiNode = resolveDOMNode(editor, nodeKey) ?? null;
        if (
          apiNode instanceof HTMLElement &&
          nsContainsShadowAware(editable, apiNode)
        ) {
          directMatch = apiNode;
        }
      }
      const hasSelfHighlight = (el: HTMLElement): boolean => {
        if (el.dataset.nodeSelectionHighlight === 'self') return true;
        const portal = el.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"]'
        );
        if (!portal) return false;
        for (const child of Array.from(portal.children)) {
          if (
            child instanceof HTMLElement &&
            child.dataset.nodeSelectionHighlight === 'self'
          ) {
            return true;
          }
        }
        return (
          portal.querySelector<HTMLElement>(
            `[data-node-key="${safeKey}"][data-node-selection-highlight="self"]`
          ) !== null
        );
      };
      if (!directMatch || hasSelfHighlight(directMatch)) {
        continue;
      }
      out.push({ key: `${revision}:${keyStr}`, target: directMatch });
    }
    return out;
  };

  const resolveEditable = (): HTMLElement | null => {
    if (!editor || !selectionKey) return null;
    const sel = selectionGet(editor);
    if (
      !sel ||
      sel.kind !== 'node' ||
      (sel.mode ?? 'block') !== 'block' ||
      sel.paths.length === 0
    ) {
      return null;
    }
    const rawRoot = (sel as { readonly root?: string }).root;
    const normRoot = rawRoot === 'main' ? undefined : rawRoot;
    return (
      (normRoot
        ? (getMountedRootEditable(editor, normRoot) ??
          getEditableElement(editor, normRoot))
        : null) ??
      EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
      getEditableElement(editor) ??
      null
    );
  };

  const targets = resolveTargets(targetRevision);
  const targetsRef = useRef(targets);
  const resolveTargetsRef = useRef(resolveTargets);
  const targetRevisionRef = useRef(targetRevision);
  const patchedPositionRef = useRef<Map<HTMLElement, string>>(new Map());

  useIsomorphicLayoutEffect(() => {
    targetsRef.current = targets;
    resolveTargetsRef.current = resolveTargets;
    targetRevisionRef.current = targetRevision;
  });

  useIsomorphicLayoutEffect(() => {
    const patched = patchedPositionRef.current;
    return () => {
      restoreHighlightTargetPositions(patched);
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const currentTargets = targetsRef.current;
    if (!selectionKey) {
      syncHighlightTargetPositions(patchedPositionRef.current, []);
      return;
    }
    const committed = resolveTargetsRef.current(targetRevisionRef.current);
    syncHighlightTargetPositions(
      patchedPositionRef.current,
      committed.map((entry) => entry.target)
    );
    const same =
      committed.length === currentTargets.length &&
      committed.every(
        (entry, index) =>
          entry.key === currentTargets[index]?.key &&
          entry.target === currentTargets[index]?.target
      );
    if (!same) {
      setTargetRevision((rev) => rev + 1);
    }
  }, [editor, selectionKey]);

  useIsomorphicLayoutEffect(() => {
    if (!selectionKey) return undefined;
    const editable = resolveEditable();
    if (!editable) return undefined;
    const MutationObserverCtor =
      editable.ownerDocument.defaultView?.MutationObserver ??
      (typeof MutationObserver === 'function' ? MutationObserver : undefined);
    if (typeof MutationObserverCtor !== 'function') return undefined;
    const observer = new MutationObserverCtor((records) => {
      const hasRelevantMutation = records.some(
        (record) =>
          record.type !== 'attributes' ||
          record.attributeName !== 'style' ||
          (record.target instanceof HTMLElement &&
            record.target.style.position !== 'relative' &&
            targetsRef.current.some((entry) => entry.target === record.target))
      );
      if (!hasRelevantMutation) return;
      const nextTargets = resolveTargetsRef.current(targetRevisionRef.current);
      const prevTargets = targetsRef.current;
      syncHighlightTargetPositions(
        patchedPositionRef.current,
        nextTargets.map((entry) => entry.target)
      );
      const same =
        nextTargets.length === prevTargets.length &&
        nextTargets.every(
          (entry, index) =>
            entry.target === prevTargets[index]?.target &&
            entry.target.isConnected
        );
      if (!same) {
        setTargetRevision((rev) => rev + 1);
      }
    });
    observer.observe(editable, {
      attributeFilter: [
        'data-editor-node',
        'data-editor-node-key',
        'data-node-selection-highlight',
        'data-widget-portal',
        'style',
      ],
      attributes: true,
      childList: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
    };
  }, [editor, selectionKey]);

  if (targets.length === 0) return null;

  return createElement(
    Fragment,
    null,
    ...targets.map(({ key, target }) =>
      createElement(SelectionPortal, {
        ...props,
        className,
        key,
        style,
        target,
      })
    )
  );
}

/** Props for the NodeSelectionDrag marquee selection component. */
export interface NodeSelectionDragProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> {
  readonly container?: HTMLElement | null;
}

/** Renders a drag-to-select marquee overlay for multi-block node selection. */
export function NodeSelectionDrag({
  className,
  container,
  style,
  ...props
}: NodeSelectionDragProps): ReactElement | null {
  const editor = useCoreOptionalEditor();
  const selectionElementRef = useRef<HTMLDivElement>(null);
  const subscribeReadOnly = useCallback(
    (onChange: () => void) =>
      editor ? editor.subscribe(onChange) : NOOP_ELEMENT_SUBSCRIBE(),
    [editor]
  );
  const readOnly = useSyncExternalStore(
    subscribeReadOnly,
    () => (editor ? editor.state.readOnly : false),
    () => false
  );
  const [selectionRect, setSelectionRect] = useState<NsRect | null>(null);

  useEffect(() => {
    if (!editor || readOnly) return undefined;

    let boundEditable: HTMLElement | null = null;
    let detachEditable: (() => void) | undefined;

    const resolveContainer = (): HTMLElement | null => {
      if (container !== undefined) return container;
      const rt = EDITOR_DOM_RUNTIME.get(editor);
      const scrollEl = rt?.scrollElement ?? scrollEditor(editor) ?? null;
      const editableEl = boundEditable ?? rt?.editableElement ?? null;
      if (scrollEl && scrollEl !== editableEl) return scrollEl;
      return rt?.containerRef.current ?? scrollEl;
    };

    const bindEditable = (editable: HTMLElement | null) => {
      if (editable === boundEditable) return;
      detachEditable?.();
      detachEditable = undefined;
      boundEditable = editable;
      if (!editable) return;
      const { ownerDocument } = editable;
      const ownerWindow = ownerDocument.defaultView;
      if (!ownerWindow) return;

      let clickResetTimer: ReturnType<typeof setTimeout> | undefined;
      let finishFrame: number | undefined;
      let frame: number | undefined;
      let suppressClick = false;
      let unsubscribeCommit: (() => void) | undefined;
      const hub = nsGetDocumentHub(ownerDocument, ownerWindow);
      let dragEntry: NsDragEntry | undefined;

      let areaPress:
        | {
            baseAnchorKey?: NodeKey;
            clip: HTMLElement;
            down: PointerEvent;
            previousMove?: PointerEvent;
            selectedKeys?: readonly NodeKey[];
          }
        | undefined;
      let gesture:
        | {
            baseAnchor?: NodeKey;
            baseEntries: readonly NsSelectionEntry[];
            candidates: readonly NsSelectionCandidate[];
            clip: HTMLElement;
            invalid: NsInvalidation;
            lastAnchorPath?: Path;
            lastFocusPath?: Path;
            lastPaths: readonly Path[] | null;
            modifiers: boolean;
            moved: boolean;
            painted: NsClientPoint;
            pointer: { x: number; y: number };
            pointerId: number;
            primaryButtonHeld: boolean;
            scale?: { x: number; y: number };
            start: NsMarqueeStart;
            startClient: NsClientPoint;
            startedOnEditable: boolean;
          }
        | undefined;

      const syncActive = () => {
        if (!dragEntry) return;
        if (gesture || areaPress || suppressClick) {
          hub.activeEntries.add(dragEntry);
        } else {
          hub.activeEntries.delete(dragEntry);
        }
      };

      const boxScale = (element: globalThis.Element) => {
        if (!(element instanceof ownerWindow.HTMLElement)) {
          return { x: 1, y: 1 };
        }
        const box = element.getBoundingClientRect();
        const ratio = (rendered: number, layout: number) =>
          layout && Math.abs(rendered - layout) >= 1 ? rendered / layout : 1;
        return {
          x: ratio(box.width, element.offsetWidth),
          y: ratio(box.height, element.offsetHeight),
        };
      };

      const contentOrigin = (rect: DOMRect): NsClientPoint => ({
        x: rect.left - editable.scrollLeft,
        y: rect.top - editable.scrollTop,
      });

      const scheduleUpdate = (invalidation: NsInvalidation = 'none') => {
        if (!gesture) return;
        if (
          NS_INVALIDATION_RANK[invalidation] >
          NS_INVALIDATION_RANK[gesture.invalid]
        ) {
          gesture.invalid = invalidation;
        }
        if (gesture.startedOnEditable && !gesture.moved) return;
        if (frame !== undefined) return;
        frame = ownerWindow.requestAnimationFrame(() => updateSelection(true));
      };

      let candidateObserver: MutationObserver | undefined;
      const getCandidateObserver = () =>
        (candidateObserver ??= new ownerWindow.MutationObserver((records) => {
          if (!gesture) return;
          const selector = `${NS_EDITOR_ELEMENT_SELECTOR},[data-node-selection-target]`;
          const hasCandidates = (node: Node) =>
            node instanceof ownerWindow.Element &&
            (node.matches(selector) || node.querySelector(selector) !== null);
          if (
            records.some(
              (record) =>
                record.type === 'attributes' ||
                [...record.addedNodes, ...record.removedNodes].some(
                  hasCandidates
                )
            )
          ) {
            scheduleUpdate('candidates');
          }
        }));

      let sizeObserver: ResizeObserver | undefined;
      const onGeometryChange = () => {
        scheduleUpdate('geometry');
      };
      const observeSizes = (candidates: readonly NsSelectionCandidate[]) => {
        sizeObserver ??= new ownerWindow.ResizeObserver(onGeometryChange);
        sizeObserver.observe(editable);
        for (const { target } of candidates) {
          sizeObserver.observe(target, { box: 'border-box' });
        }
      };

      const clearGesture = () => {
        candidateObserver?.disconnect();
        sizeObserver?.disconnect();
        unsubscribeCommit?.();
        unsubscribeCommit = undefined;
        const pointerId = gesture?.pointerId;
        gesture = undefined;
        areaPress = undefined;
        editable.removeAttribute('data-editor-marquee-active');
        syncActive();
        if (
          pointerId !== undefined &&
          editable.hasPointerCapture?.(pointerId)
        ) {
          editable.releasePointerCapture?.(pointerId);
        }
      };

      const cancelGesture = () => {
        clearGesture();
        if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
        frame = undefined;
        if (finishFrame !== undefined) {
          ownerWindow.cancelAnimationFrame(finishFrame);
        }
        finishFrame = undefined;
        if (clickResetTimer !== undefined) {
          globalThis.clearTimeout(clickResetTimer);
        }
        clickResetTimer = undefined;
        suppressClick = false;
        syncActive();
        setSelectionRect(null);
      };

      const clearNativeDrag = () => {
        const activeContainer = resolveContainer();
        if (
          !nsClearEditableDOMSelection(editable, 'focused') &&
          activeContainer &&
          nsIsElementFocused(editable)
        ) {
          nsClearEditableDOMSelection(activeContainer, 'owned');
        }
      };

      const updateSelection = (autoScroll: boolean) => {
        frame = undefined;
        if (!gesture) return;
        if (editor.state.readOnly) {
          cancelGesture();
          return;
        }

        if (autoScroll && nsAutoScroll(editable, gesture.pointer) !== 0) {
          scheduleUpdate('geometry');
        }

        if (gesture.invalid === 'candidates') {
          const rawRoot = editable.getAttribute('data-editor-root');
          const scopedRoot =
            rawRoot && rawRoot.length > 0 && rawRoot !== 'main'
              ? rawRoot
              : undefined;
          const sharedKeyMap = nsBuildElementKeyMap(editor, scopedRoot);
          gesture.candidates = nsGetSelectionCandidates(
            editor,
            editable,
            sharedKeyMap
          );
          sizeObserver?.disconnect();
          observeSizes(gesture.candidates);
          gesture.baseEntries = nsGetSelectionEntriesByKeys(
            editor,
            gesture.baseEntries.map(({ key }) => key),
            sharedKeyMap,
            scopedRoot
          );
        } else if (gesture.invalid === 'geometry') {
          gesture.candidates = gesture.candidates.map((candidate) => ({
            ...candidate,
            rect: candidate.target.getBoundingClientRect(),
          }));
        }

        gesture.invalid = 'none';
        const editableRect = editable.getBoundingClientRect();
        const content = contentOrigin(editableRect);
        gesture.start = nsFollowStart(
          gesture.start,
          gesture.candidates,
          content
        );
        const start = {
          x: content.x + gesture.start.x,
          y: content.y + gesture.start.y,
        };
        const hitRect = nsRectFromPoints(start, gesture.pointer);
        const entries = nsGetSelectableEntries(
          gesture.candidates,
          hitRect,
          gesture.baseEntries
        );

        const selectionElement = selectionElementRef.current;
        let nextPaint:
          | Readonly<{ height: number; width: number; x: number; y: number }>
          | undefined;

        if (selectionElement) {
          const paint = nsClipRect(hitRect, nsGetVisibleRect(gesture.clip));
          if (!gesture.scale) {
            // Measure the overlay itself since a display:contents parent has no box.
            selectionElement.style.width = '100px';
            selectionElement.style.height = '100px';
            gesture.scale = boxScale(selectionElement);
          }
          const placed = selectionElement.getBoundingClientRect();
          const { scale } = gesture;
          gesture.painted = {
            x: gesture.painted.x + (paint.left - placed.left) / scale.x,
            y: gesture.painted.y + (paint.top - placed.top) / scale.y,
          };
          nextPaint = {
            height: paint.height / scale.y,
            width: paint.width / scale.x,
            x: gesture.painted.x,
            y: gesture.painted.y,
          };
        }

        const applySelectionBoxStyle = () => {
          if (!selectionElement || !nextPaint) return;
          selectionElement.style.height = `${nextPaint.height}px`;
          selectionElement.style.transform = `translate3d(${nextPaint.x}px, ${nextPaint.y}px, 0)`;
          selectionElement.style.width = `${nextPaint.width}px`;
        };

        if (entries.length === 0) {
          if (gesture.baseEntries.length === 0) {
            if (
              !editor.state.readOnly &&
              (gesture.lastPaths === null || gesture.lastPaths.length > 0)
            ) {
              editor.update((tx) => {
                selectionSetNodes(tx, []);
              });
            }
            gesture.lastAnchorPath = undefined;
            gesture.lastFocusPath = undefined;
            gesture.lastPaths = [];
          }
          clearNativeDrag();
          applySelectionBoxStyle();
          return;
        }

        const first = entries[0];
        const last = entries.at(-1);
        if (!first || !last) {
          applySelectionBoxStyle();
          return;
        }

        const reverse =
          gesture.pointer.y < start.y ||
          (gesture.pointer.y === start.y && gesture.pointer.x < start.x);
        const edge = reverse ? first : last;
        const gestureBaseAnchor = gesture.baseAnchor;
        const baseAnchor = gestureBaseAnchor
          ? entries.find(({ key }) => key === gestureBaseAnchor)
          : undefined;
        const anchor = baseAnchor ?? (reverse ? last : first);

        gesture.baseAnchor = anchor.key;
        const paths = entries.map(({ path }) => path);
        const selectionChanged =
          gesture.lastPaths === null ||
          !nsSamePaths(gesture.lastPaths, paths) ||
          !gesture.lastAnchorPath ||
          !pathEquals(gesture.lastAnchorPath, anchor.path) ||
          !gesture.lastFocusPath ||
          !pathEquals(gesture.lastFocusPath, edge.path);

        gesture.lastAnchorPath = anchor.path;
        gesture.lastFocusPath = edge.path;
        gesture.lastPaths = paths;

        if (selectionChanged && !editor.state.readOnly) {
          editor.update((tx) => {
            selectionSetNodes(tx, paths, {
              anchor: anchor.path,
              focus: edge.path,
              mode: 'block',
            });
          });
        }
        clearNativeDrag();
        applySelectionBoxStyle();
      };

      const snapshotSelectedKeys = (): {
        readonly baseAnchorKey?: NodeKey;
        readonly selectedKeys: NodeKey[];
      } => {
        const selectedKeys: NodeKey[] = [];
        const addKey = (k: NodeKey | null | undefined) => {
          if (k !== null && k !== undefined && !selectedKeys.includes(k)) {
            selectedKeys.push(k);
          }
        };
        for (const [node] of selectionNodeEntries(editor)) {
          addKey(plateNodeKey(editor, node));
        }
        const selection = selectionGet(editor);
        if (selection?.kind === 'node') {
          for (const p of selection.paths) {
            const node = nodeGet(editor, p);
            if (node) addKey(plateNodeKey(editor, node));
          }
        }
        let baseAnchorKey: NodeKey | undefined;
        if (selection) {
          const anchorPath =
            selection.kind === 'node'
              ? (selection.anchorPath ?? selection.paths[0])
              : selection.kind === 'text'
                ? selection.anchor.path.slice(0, 1)
                : undefined;
          const anchorNode = anchorPath ? nodeGet(editor, anchorPath) : null;
          if (anchorNode) {
            const k = plateNodeKey(editor, anchorNode);
            if (k !== null && k !== undefined) baseAnchorKey = k;
          }
        }
        return { baseAnchorKey, selectedKeys };
      };

      const startGesture = (
        point: NsClientPoint,
        {
          initialBaseAnchorKey,
          initialSelectedKeys,
          modifiers,
          pointerId,
          primaryButtonHeld,
          shiftKey,
          startedOnEditable,
        }: {
          initialBaseAnchorKey?: NodeKey;
          initialSelectedKeys?: readonly NodeKey[];
          modifiers: boolean;
          pointerId: number;
          primaryButtonHeld: boolean;
          shiftKey: boolean;
          startedOnEditable: boolean;
        },
        clip: HTMLElement
      ) => {
        if (finishFrame !== undefined) {
          ownerWindow.cancelAnimationFrame(finishFrame);
          finishFrame = undefined;
        }
        if (clickResetTimer !== undefined) {
          globalThis.clearTimeout(clickResetTimer);
          clickResetTimer = undefined;
        }
        suppressClick = false;

        const liveSnapshot = snapshotSelectedKeys();
        const selectedKeys: NodeKey[] = [];
        const addKey = (k: NodeKey) => {
          if (!selectedKeys.includes(k)) selectedKeys.push(k);
        };
        if (initialSelectedKeys) {
          for (const k of initialSelectedKeys) addKey(k);
        }
        for (const k of liveSnapshot.selectedKeys) addKey(k);
        const baseAnchorKey = shiftKey
          ? (initialBaseAnchorKey ?? liveSnapshot.baseAnchorKey)
          : undefined;

        const nextRect = nsRectFromPoints(point, point);
        const editableRect = editable.getBoundingClientRect();
        const candidates = nsGetSelectionCandidates(editor, editable);

        setSelectionRect(nextRect);

        gesture = {
          baseAnchor: baseAnchorKey,
          baseEntries: shiftKey
            ? nsGetSelectionEntriesByKeys(editor, selectedKeys)
            : [],
          candidates,
          clip,
          invalid: 'none',
          lastPaths: null,
          modifiers,
          moved: false,
          painted: { x: nextRect.left, y: nextRect.top },
          pointer: point,
          pointerId,
          primaryButtonHeld,
          start: nsCaptureStart(point, candidates, contentOrigin(editableRect)),
          startClient: point,
          startedOnEditable,
        };
        try {
          editable.setPointerCapture?.(pointerId);
        } catch {
          // Synthetic or already-released pointers cannot be captured.
        }
        getCandidateObserver().observe(editable, {
          attributeFilter: ['data-node-selection-target'],
          attributes: true,
          childList: true,
          subtree: true,
        });
        observeSizes(candidates);
        if (!unsubscribeCommit) {
          unsubscribeCommit = editor.subscribe((commit) => {
            if (commit.docChanged) scheduleUpdate('candidates');
          });
        }
        editable.setAttribute('data-editor-marquee-active', 'true');
        syncActive();
        editable.focus({ preventScroll: true });
        clearNativeDrag();
      };

      const moveGesture = (point: NsClientPoint) => {
        if (!gesture) return;
        if (
          !gesture.moved &&
          Math.max(
            Math.abs(point.x - gesture.startClient.x),
            Math.abs(point.y - gesture.startClient.y)
          ) >= NS_DRAG_START_DISTANCE
        ) {
          gesture.moved = true;
        }
        gesture.pointer = point;
        scheduleUpdate();
      };

      const finishGesture = () => {
        if (!gesture) return;
        if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
        updateSelection(false);
        if (!gesture) return;

        const committedPaths = selectionNodeEntries(editor).map(
          ([, path]) => path
        );
        const committedAnchorPath = gesture.lastAnchorPath;
        const committedFocusPath = gesture.lastFocusPath;
        const gesturePointer = gesture.pointer;
        const committedChange = lastCommitGet(editor);
        const clearOwnedRoot = areaPress ? resolveContainer() : null;

        clearGesture();
        suppressClick = true;
        syncActive();
        clickResetTimer = globalThis.setTimeout(() => {
          clickResetTimer = undefined;
          suppressClick = false;
          syncActive();
        }, 0);
        setSelectionRect(null);

        if (committedPaths.length === 0) {
          if (clearOwnedRoot) {
            nsClearEditableDOMSelection(clearOwnedRoot, 'owned');
          }
          const clickCaret = nsResolveCaretAtClientPoint(
            editor,
            editable,
            gesturePointer.x,
            gesturePointer.y
          );
          if (clickCaret) {
            if (!editor.state.readOnly) {
              editor.update((tx) => {
                selectionSet(tx, clickCaret);
              });
            }
            focusEditor(editor);
            return;
          }
        }

        finishFrame = ownerWindow.requestAnimationFrame(() => {
          finishFrame = undefined;
          if (!editable.isConnected) return;
          if (lastCommitGet(editor) !== committedChange) return;
          if (
            !nsIsElementFocused(editable) &&
            nsHasExternalFocus(editable, ownerDocument, ownerWindow)
          ) {
            return;
          }
          if (
            editable.getAttribute('contenteditable') === 'false' &&
            !editable.hasAttribute('tabindex')
          ) {
            return;
          }
          editable.focus({ preventScroll: true });
          if (
            !nsClearEditableDOMSelection(editable, 'focused') &&
            clearOwnedRoot &&
            nsIsElementFocused(editable)
          ) {
            nsClearEditableDOMSelection(clearOwnedRoot, 'owned');
          }
          if (
            !editor.state.readOnly &&
            committedPaths.length > 0 &&
            committedAnchorPath &&
            committedFocusPath
          ) {
            editor.update((tx) => {
              selectionSetNodes(tx, committedPaths, {
                anchor: committedAnchorPath,
                focus: committedFocusPath,
                mode: 'block',
              });
            });
          }
        });
      };

      const isScrollbarPress = (
        element: globalThis.Element,
        event: PointerEvent
      ): boolean => {
        let x = event.clientX;
        let y = event.clientY;
        if (element !== ownerDocument.documentElement) {
          const box = element.getBoundingClientRect();
          const scale = boxScale(element);
          x = (x - box.left) / scale.x - element.clientLeft;
          y = (y - box.top) / scale.y - element.clientTop;
        }
        return (
          (element.scrollHeight > element.clientHeight &&
            (x < 0 || x >= element.clientWidth)) ||
          (element.scrollWidth > element.clientWidth &&
            y >= element.clientHeight)
        );
      };

      const onPointerDown = (event: PointerEvent) => {
        const path = event.composedPath();
        const [composedOrigin] = path;
        const origin = composedOrigin ?? event.target;

        if (
          gesture ||
          event.button !== 0 ||
          event.pointerType === 'pen' ||
          event.pointerType === 'touch' ||
          editor.state.readOnly ||
          editable.getAttribute('contenteditable') === 'false' ||
          editable.getAttribute('data-ink-frozen') === 'true'
        ) {
          return;
        }
        areaPress = undefined;
        syncActive();
        if (origin === editable) {
          if (event.defaultPrevented || isScrollbarPress(editable, event)) {
            return;
          }
          startGesture(
            { x: event.clientX, y: event.clientY },
            {
              modifiers:
                event.shiftKey ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey,
              pointerId: event.pointerId,
              primaryButtonHeld: (event.buttons & 1) !== 0,
              shiftKey: event.shiftKey,
              startedOnEditable: true,
            },
            editable
          );
          return;
        }

        const [pressed] = path;
        const activeContainer = resolveContainer();
        const isDraggableTarget = (node: EventTarget | undefined) =>
          node instanceof ownerWindow.Element &&
          (node.getAttribute('draggable') === 'true' ||
            node.getAttribute('data-dnd-handle') === 'true' ||
            Boolean(
              node.closest?.('[draggable="true"], [data-dnd-handle="true"]')
            ));
        const isNonDraggableGutterTarget =
          pressed instanceof ownerWindow.Element &&
          !isDraggableTarget(pressed) &&
          !path.some(isDraggableTarget) &&
          Boolean(pressed.closest?.('[data-dnd-gutter-for]'));
        if (
          !(pressed instanceof ownerWindow.Element) ||
          !activeContainer ||
          !nsContainsShadowAware(activeContainer, pressed) ||
          nsContainsShadowAware(editable, pressed) ||
          isDraggableTarget(pressed) ||
          path.some(isDraggableTarget) ||
          (!isNonDraggableGutterTarget &&
            (pressed.getAttribute(NS_START_ATTRIBUTE) ??
              (pressed === activeContainer ? '' : 'false')) === 'false') ||
          path.find((node) => node instanceof ownerWindow.HTMLElement)
            ?.isContentEditable ||
          isScrollbarPress(pressed, event)
        ) {
          return;
        }

        const pressSelection = event.shiftKey
          ? snapshotSelectedKeys()
          : undefined;
        areaPress = {
          ...(pressSelection
            ? {
                baseAnchorKey: pressSelection.baseAnchorKey,
                selectedKeys: pressSelection.selectedKeys,
              }
            : {}),
          clip: activeContainer,
          down: event,
        };
        syncActive();
      };

      const pageRefused = () =>
        areaPress?.down.defaultPrevented ||
        areaPress?.previousMove?.defaultPrevented;

      const claimPress = (event: PointerEvent) => {
        if (
          !areaPress ||
          gesture ||
          areaPress.down.pointerId !== event.pointerId
        ) {
          return;
        }

        const { baseAnchorKey, clip, down, previousMove, selectedKeys } =
          areaPress;
        const dragActive = Boolean(
          readDropIndicator(editable) ||
          readDropIndicator(editor) ||
          isEditorDragging(editor)
        );
        const taken = event.defaultPrevented || dragActive;
        const releaseMissed =
          event.type === 'pointermove' &&
          (down.buttons & 1) !== 0 &&
          (event.buttons & 1) === 0;

        if (taken || pageRefused() || releaseMissed) {
          areaPress = undefined;
          syncActive();
        } else if (
          previousMove &&
          Math.max(
            Math.abs(previousMove.clientX - down.clientX),
            Math.abs(previousMove.clientY - down.clientY)
          ) >= NS_DRAG_START_DISTANCE
        ) {
          startGesture(
            { x: down.clientX, y: down.clientY },
            {
              initialBaseAnchorKey: baseAnchorKey,
              initialSelectedKeys: selectedKeys,
              modifiers:
                down.shiftKey ||
                event.shiftKey ||
                down.metaKey ||
                down.ctrlKey ||
                down.altKey,
              pointerId: event.pointerId,
              primaryButtonHeld: ((down.buttons | event.buttons) & 1) !== 0,
              shiftKey: down.shiftKey || event.shiftKey,
              startedOnEditable: false,
            },
            clip
          );
          // native-override: prevent native text drag selection once pointer crosses marquee block selection threshold
          event.preventDefault();
        } else if (event.type === 'pointermove') {
          areaPress.previousMove = event;
        } else {
          areaPress = undefined;
          syncActive();
        }
      };

      const onPointerMove = (event: PointerEvent) => {
        if (gesture?.pointerId !== event.pointerId) return;
        if (gesture.startedOnEditable && !gesture.moved) {
          if (gesture.primaryButtonHeld && (event.buttons & 1) === 0) {
            cancelGesture();
            return;
          }
          if (
            !isTrailingBlockPointDrag(gesture.startClient, {
              x: event.clientX,
              y: event.clientY,
            })
          ) {
            return;
          }
        }
        // native-override: suppress native text selection updates while dragging the block marquee selection box
        event.preventDefault();
        event.stopPropagation();
        if (gesture.primaryButtonHeld && (event.buttons & 1) === 0) {
          finishGesture();
          return;
        }
        clearNativeDrag();
        moveGesture({ x: event.clientX, y: event.clientY });
      };

      const onDragStart = (event: Event) => {
        const [dragOrigin] = event.composedPath();
        const dragTarget = dragOrigin ?? event.target;
        if (
          dragTarget instanceof ownerWindow.Element &&
          (dragTarget.getAttribute('draggable') === 'true' ||
            dragTarget.getAttribute('data-dnd-handle') === 'true' ||
            Boolean(
              dragTarget.closest?.(
                '[draggable="true"], [data-dnd-handle="true"]'
              )
            ))
        ) {
          areaPress = undefined;
          syncActive();
          return;
        }
        if (areaPress && !pageRefused()) {
          // native-override: block native HTML5 dragstart from hijacking a pending marquee block selection gesture
          event.preventDefault();
        }
      };

      const onPointerEnd = (event: PointerEvent) => {
        if (event.type === 'pointerup') {
          claimPress(event);
        } else if (!gesture && areaPress?.down.pointerId === event.pointerId) {
          areaPress = undefined;
          syncActive();
        }
        const [composedOrigin] = event.composedPath();
        const origin = composedOrigin ?? event.target;
        if (
          gesture?.pointerId !== event.pointerId ||
          (event.type === 'lostpointercapture' &&
            origin !== editable &&
            editable.hasPointerCapture?.(event.pointerId))
        ) {
          return;
        }

        if (
          event.type === 'pointerup' &&
          gesture.startedOnEditable &&
          !gesture.moved &&
          !isTrailingBlockPointDrag(gesture.startClient, {
            x: event.clientX,
            y: event.clientY,
          })
        ) {
          cancelGesture();
          const cur = selectionGet(editor);
          if (cur?.kind === 'grid' || cur?.kind === 'node') {
            const clickCaret = nsResolveCaretAtClientPoint(
              editor,
              editable,
              event.clientX,
              event.clientY
            );
            if (clickCaret) {
              editor.tx((tx) => tx.setSelection(clickCaret), {
                origin: 'dom:selection',
                save: false,
              });
              focusEditor(editor);
            }
          }
          return;
        }
        // native-override: finalize active marquee block selection without triggering native click or caret placement
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'pointerup') {
          moveGesture({ x: event.clientX, y: event.clientY });
          finishGesture();
        } else {
          cancelGesture();
        }
      };

      const onClick = (event: MouseEvent) => {
        if (!suppressClick) return;
        suppressClick = false;
        syncActive();
        if (clickResetTimer !== undefined) {
          globalThis.clearTimeout(clickResetTimer);
          clickResetTimer = undefined;
        }
        // native-override: suppress synthetic click emitted immediately after completing a marquee block selection drag
        event.preventDefault();
        event.stopPropagation();
      };

      const findLeafPointInNode = (
        node: Descendant | null | undefined,
        path: Path,
        edge: 'first' | 'last'
      ): Point | null => {
        if (!node) return null;
        if (isTextNode(node)) {
          return { offset: edge === 'first' ? 0 : node.text.length, path };
        }
        if (isElementNode(node) && node.children.length > 0) {
          if (edge === 'first') {
            for (let i = 0; i < node.children.length; i += 1) {
              const pt = findLeafPointInNode(
                node.children[i],
                [...path, i],
                'first'
              );
              if (pt) return pt;
            }
          } else {
            for (let i = node.children.length - 1; i >= 0; i -= 1) {
              const pt = findLeafPointInNode(
                node.children[i],
                [...path, i],
                'last'
              );
              if (pt) return pt;
            }
          }
        }
        return null;
      };

      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          if (event.defaultPrevented) {
            return;
          }
          if (gesture) {
            // native-override: cancel active marquee block selection gesture on Escape without leaking to outer handlers
            event.preventDefault();
            event.stopPropagation();
            cancelGesture();
            return;
          }
          areaPress = undefined;
          syncActive();
          if (
            event.type === 'keydown' &&
            !event.defaultPrevented &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey
          ) {
            const [escapeOrigin] = event.composedPath();
            const escTarget = escapeOrigin ?? event.target;
            const targetsEditable =
              escTarget === editable ||
              (escTarget instanceof ownerWindow.Node &&
                nsContainsShadowAware(editable, escTarget));
            const selection = selectionGet(editor);
            if (
              targetsEditable &&
              selection?.kind === 'node' &&
              selection.paths.length > 0
            ) {
              const focusPath =
                selection.focusPath ??
                selection.paths.at(-1) ??
                selection.paths[0];
              const selRoot = selection.root;
              let collapsePt: Point | null = null;
              if (selection.mode === 'object') {
                const nextSiblingPath = [
                  ...focusPath.slice(0, -1),
                  (focusPath.at(-1) ?? 0) + 1,
                ];
                const nextSiblingNode = nodeGet(
                  editor,
                  nextSiblingPath,
                  selRoot
                );
                collapsePt =
                  findLeafPointInNode(
                    nextSiblingNode,
                    nextSiblingPath,
                    'first'
                  ) ??
                  findAdjacentEditableExitPoint(editor, focusPath, 'forward') ??
                  findLeafPointInNode(
                    nodeGet(editor, focusPath, selRoot),
                    focusPath,
                    'last'
                  );
              } else {
                collapsePt =
                  findLeafPointInNode(
                    nodeGet(editor, focusPath, selRoot),
                    focusPath,
                    'last'
                  ) ??
                  findAdjacentEditableExitPoint(editor, focusPath, 'forward');
              }
              if (collapsePt) {
                // native-override: collapse block or object node selection to adjacent text caret on Escape
                event.preventDefault();
                event.stopPropagation();
                const nextSel: Selection = {
                  anchor: collapsePt,
                  focus: collapsePt,
                  kind: 'text',
                  ...(selRoot ? { root: selRoot } : {}),
                };
                editor.tx(
                  (tx) => {
                    tx.setSelection(nextSel);
                  },
                  { origin: 'node-selection:escape', save: false }
                );
                writeSelectionToMountedEditable(
                  editor,
                  selRoot ?? 'main',
                  editable,
                  nextSel
                );
                return;
              }
            }
          }
        }
        const [composedOrigin] = event.composedPath();
        const origin = composedOrigin ?? event.target;
        if (
          origin !== editable ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          (event.key !== 'ArrowUp' &&
            event.key !== 'ArrowDown' &&
            event.key !== 'Shift')
        ) {
          return;
        }
        const selection = selectionGet(editor);
        if (
          !selection ||
          selection.kind !== 'node' ||
          (selection.root ?? 'main') !==
            (editable.dataset.editorRoot ?? 'main') ||
          selection.paths.length === 0
        ) {
          return;
        }
        const focusPath =
          selection.focusPath ?? selection.paths.at(-1) ?? selection.paths[0];
        const anchorPath = selection.anchorPath ?? selection.paths[0];
        const parent = focusPath.slice(0, -1);
        if (selection.paths.some((p) => !pathEquals(p.slice(0, -1), parent))) {
          return;
        }
        const parentNode = parent.length === 0 ? null : nodeGet(editor, parent);
        const children =
          parent.length === 0
            ? childrenGet(editor)
            : parentNode && isElementNode(parentNode)
              ? parentNode.children
              : [];
        const isCandidate = (
          node: Descendant | undefined
        ): node is ElementNode =>
          node !== undefined &&
          isElementNode(node) &&
          nsIsSelectionCandidate(editor, node);
        const anchorIdx = anchorPath.at(-1) ?? -1;
        const focusIdx = focusPath.at(-1) ?? -1;
        if (
          !isCandidate(children[anchorIdx]) ||
          !isCandidate(children[focusIdx]) ||
          (!event.shiftKey && selection.mode === 'object')
        ) {
          return;
        }
        if (
          event.type === 'keydown' &&
          (event.key === 'ArrowUp' || event.key === 'ArrowDown')
        ) {
          // native-override: move or extend block node selection with ArrowUp or ArrowDown instead of scrolling
          event.preventDefault();
          event.stopPropagation();
        }
        nsClearEditableDOMSelection(editable, 'focused');
        if (event.type === 'keyup' || event.key === 'Shift') return;
        const step = event.key === 'ArrowUp' ? -1 : 1;
        let next = focusIdx + step;
        while (
          next >= 0 &&
          next < children.length &&
          !isCandidate(children[next])
        ) {
          next += step;
        }
        const targetNode = children[next];
        if (!isCandidate(targetNode)) return;
        const targetKey = plateNodeKey(editor, targetNode);
        if (targetKey === null || targetKey === undefined) return;
        const safeKey =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(String(targetKey))
            : String(targetKey).replace(/["\\]/g, '\\$&');
        if (
          !editable.querySelector(
            `${NS_EDITOR_ELEMENT_SELECTOR}[data-editor-node-key="${safeKey}"]`
          )
        ) {
          return;
        }
        const target = [...parent, next];
        const [from, to] = event.shiftKey
          ? [Math.min(anchorIdx, next), Math.max(anchorIdx, next)]
          : [next, next];
        const selected: Path[] = [];
        for (let index = from; index <= to; index += 1) {
          if (isCandidate(children[index])) selected.push([...parent, index]);
        }
        if (selected.length > 0 && !editor.state.readOnly) {
          editor.update((tx) => {
            selectionSetNodes(tx, selected, {
              anchor: event.shiftKey ? anchorPath : target,
              focus: target,
              mode: 'block',
              ...(selection.root ? { root: selection.root } : {}),
            });
          });
        }
        scrollEditorIntoView(editor, target);
      };

      dragEntry = {
        cancelGesture,
        claimPress,
        editable,
        onClick,
        onDragStart,
        onGeometryChange,
        onKey,
        onPointerDown,
        onPointerEnd,
        onPointerMove,
      };
      hub.entries.add(dragEntry);
      hub.entriesByEditable.set(editable, dragEntry);

      detachEditable = () => {
        cancelGesture();
        editable.removeAttribute('data-editor-marquee-active');
        if (dragEntry) {
          hub.activeEntries.delete(dragEntry);
          hub.entries.delete(dragEntry);
          if (hub.entriesByEditable.get(editable) === dragEntry) {
            hub.entriesByEditable.delete(editable);
          }
          if (hub.entries.size === 0) {
            hub.detach();
          }
        }
      };
    };

    const sync = () => {
      bindEditable(
        EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          getEditableElement(editor) ??
          null
      );
    };

    sync();
    const stopScope = subscribeDomRuntime(editor, sync);

    return () => {
      stopScope();
      detachEditable?.();
      detachEditable = undefined;
      boundEditable = null;
    };
  }, [container, editor, readOnly]);

  if (!selectionRect || readOnly) return null;

  return React.createElement('div', {
    ...props,
    'aria-hidden': true,
    className,
    'data-node-selection-drag': 'true',
    'data-slot': 'node-selection-drag',
    ref: selectionElementRef,
    style: {
      ...style,
      height: selectionRect.height,
      left: 0,
      pointerEvents: 'none',
      position: 'fixed',
      top: 0,
      transform: `translate3d(${selectionRect.left}px, ${selectionRect.top}px, 0)`,
      width: selectionRect.width,
    },
  });
}

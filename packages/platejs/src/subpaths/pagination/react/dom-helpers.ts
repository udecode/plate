import type { Editor } from '../../../core';
import { getEditableElement } from '../../../dom';
import type { BlockFlowHints, ScrollWindowMetrics } from './types';

export function setRuntimeStyle(
  el: HTMLElement,
  _namespace: string,
  styles: Readonly<Record<string, string | null>>
): void {
  for (const [prop, value] of Object.entries(styles)) {
    if (value === null) el.style.removeProperty(prop);
    else el.style.setProperty(prop, value);
  }
}

function observeElementResize(
  el: Element,
  callback: (entries: readonly ResizeObserverEntry[]) => void
): () => void {
  const Ctor =
    el.ownerDocument?.defaultView?.ResizeObserver ??
    (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
  if (!Ctor) return () => {};
  const observer = new Ctor((entries) => callback(entries));
  observer.observe(el);
  return () => observer.disconnect();
}

export function subscribeEditableDomMutations(
  editable: HTMLElement,
  callback: (records: MutationRecord[]) => void,
  options?: MutationObserverInit
): () => void {
  const Ctor =
    editable.ownerDocument?.defaultView?.MutationObserver ??
    (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);
  if (!Ctor) return () => {};
  const observer = new Ctor((records) => callback(records));
  observer.observe(
    editable,
    options
      ? { attributes: true, ...options }
      : { characterData: true, childList: true, subtree: true }
  );
  return () => observer.disconnect();
}

/** Reads a cloned DOM Range from Selection endpoints without invoking Selection.getRangeAt. */
export function readSelectionRangeSafe(
  selection: globalThis.Selection | null
): globalThis.Range | null {
  if (!selection?.anchorNode || !selection.focusNode) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const doc =
    anchorNode.ownerDocument ??
    (anchorNode.nodeType === 9 ? (anchorNode as Document) : null);
  if (!doc) return null;
  try {
    const range = doc.createRange();
    const backward =
      anchorNode === focusNode
        ? anchorOffset > focusOffset
        : Boolean(anchorNode.compareDocumentPosition(focusNode) & 2);
    range.setStart(
      backward ? focusNode : anchorNode,
      backward ? focusOffset : anchorOffset
    );
    range.setEnd(
      backward ? anchorNode : focusNode,
      backward ? anchorOffset : focusOffset
    );
    return range;
  } catch {
    return null;
  }
}

export const createSharedPaginationResizeHandle = (
  onEntries: (entries: readonly ResizeObserverEntry[]) => void
) => {
  const cleanups = new Map<Element, () => void>();
  let pending: ResizeObserverEntry[] = [];
  let scheduled = false;
  let disconnected = false;
  const onBatch = (entries: readonly ResizeObserverEntry[]) => {
    if (disconnected) return;
    pending.push(...entries);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disconnected || pending.length === 0) return;
      const batch = pending;
      pending = [];
      onEntries(batch);
    });
  };
  return {
    disconnect: () => {
      disconnected = true;
      pending = [];
      for (const stop of cleanups.values()) stop();
      cleanups.clear();
    },
    track: (el: Element) => {
      if (!cleanups.has(el)) {
        cleanups.set(el, observeElementResize(el, onBatch));
      }
    },
    untrack: (el: Element) => {
      const stop = cleanups.get(el);
      if (!stop) return;
      cleanups.delete(el);
      stop();
    },
  };
};

export const observePaginationElementResize = (
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void,
  options?: { readonly immediate?: boolean }
): (() => void) => {
  const handle = createSharedPaginationResizeHandle(() => listener());
  for (const el of targets) if (el) handle.track(el);
  if (options?.immediate) listener();
  return handle.disconnect;
};

export const resolveZoomFromRect = (
  editable: HTMLElement,
  rect: DOMRect
): number => {
  const w = editable.offsetWidth;
  if (w <= 0) return 1;
  const ratio = rect.width / w;
  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
};

export const resolveZoom = (editable: HTMLElement): number =>
  editable.offsetWidth > 0
    ? resolveZoomFromRect(editable, editable.getBoundingClientRect())
    : 1;

export function getDirectBlockKey(el: HTMLElement, index: number): string {
  const direct =
    el.getAttribute('data-editor-node-key') ??
    el.getAttribute('data-widget-key');
  if (direct) return direct;
  const nested = el.querySelector<HTMLElement>(
    ':scope [data-editor-node="element"][data-editor-node-key], :scope [data-widget-key]'
  );
  return (
    nested?.getAttribute('data-editor-node-key') ??
    nested?.getAttribute('data-widget-key') ??
    `idx:${index}`
  );
}

export function readBlockFlowHints(el: HTMLElement): BlockFlowHints {
  const target =
    el.getAttribute('data-editor-node') === 'element'
      ? el
      : (el.querySelector<HTMLElement>(':scope [data-editor-node="element"]') ??
        el);
  const attr = (name: string) =>
    el.getAttribute(name) ?? (target !== el ? target.getAttribute(name) : null);
  const flag = (name: string) => attr(name) === 'true';
  return {
    ...(flag('data-editor-column-break-before') && { columnBreakBefore: true }),
    ...(flag('data-editor-keep-lines-together') && { keepLinesTogether: true }),
    ...(flag('data-editor-keep-with-next') && { keepWithNext: true }),
    ...((flag('data-editor-page-break') ||
      flag('data-page-break-after') ||
      flag('data-editor-page-break-after')) && { pageBreakAfter: true }),
    ...(flag('data-editor-page-break-before') && { pageBreakBefore: true }),
    ...(attr('data-editor-widow-control') === 'false' && {
      widowControl: false,
    }),
  };
}

export const isVirtualSpacerElement = (el: Element): boolean =>
  el.hasAttribute('data-editor-viewport-spacer') ||
  el.hasAttribute('data-virtual-spacer');

export function collectDirectBlocks(
  editable: HTMLElement,
  _editor: Editor | null
): Readonly<{
  blockByKey: Map<string, HTMLElement>;
  elements: HTMLElement[];
  keys: string[];
}> {
  const elements: HTMLElement[] = [];
  const keys: string[] = [];
  const blockByKey = new Map<string, HTMLElement>();
  for (const child of editable.children) {
    if (
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-editor-root-chrome-ignore') ||
      isVirtualSpacerElement(child)
    ) {
      continue;
    }
    const key = getDirectBlockKey(child, elements.length);
    elements.push(child);
    keys.push(key);
    blockByKey.set(key, child);
  }
  return { blockByKey, elements, keys };
}

export function findOwnedTable(blockEl: HTMLElement): HTMLTableElement | null {
  const table =
    typeof HTMLTableElement !== 'undefined' &&
    blockEl instanceof HTMLTableElement
      ? blockEl
      : blockEl.querySelector('table');
  if (!table) return null;
  const closestEditor = table.closest('[data-editor]');
  if (closestEditor && closestEditor !== blockEl.closest('[data-editor]')) {
    return null;
  }
  const blockKey =
    blockEl.getAttribute('data-editor-node-key') ??
    blockEl.getAttribute('data-widget-key');
  const blockNodeType = blockEl.getAttribute('data-node-type');
  const blockIsTableHost =
    blockNodeType === 'table' ||
    (blockNodeType === null &&
      (blockEl.getAttribute('data-editor-widget') === 'element' ||
        blockEl.hasAttribute('data-editor-widget-host')));

  let cur: HTMLElement | null = table;
  let seenTableElement = false;
  while (cur && cur !== blockEl) {
    if (
      !cur.hasAttribute('data-editor-widget-host') &&
      !cur.hasAttribute('data-widget-portal') &&
      !cur.hasAttribute('data-widget-content') &&
      (cur.getAttribute('data-editor-node') === 'element' ||
        cur.getAttribute('data-editor-widget') === 'element')
    ) {
      const curKey =
        cur.getAttribute('data-editor-node-key') ??
        cur.getAttribute('data-widget-key');
      if (!(blockKey && curKey && curKey === blockKey)) {
        if (
          seenTableElement &&
          !(blockIsTableHost && cur.getAttribute('data-node-type') === 'table')
        ) {
          return null;
        }
        seenTableElement = true;
      }
    }
    cur = cur.parentElement;
  }
  return seenTableElement &&
    !blockIsTableHost &&
    blockEl.getAttribute('data-editor-node') === 'element'
    ? null
    : table;
}

export const readBreakMarginSignature = (
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): string =>
  `${el.style.marginTop}|${el.className}|${el.tagName}|${prevEl?.style.marginBottom ?? ''}|${prevEl?.className ?? ''}|${prevEl?.tagName ?? ''}`;

const EDITABLE_PAGED_ATTRS = [
  'data-editor-paged',
  'data-editor-paged-id',
  'data-editor-paged-placer',
  'data-editor-col-width',
  'data-editor-pagination-measuring',
];
const CHILD_PAGED_ATTRS = [
  'data-editor-page-gap',
  'data-editor-page-col',
  'data-editor-page-section',
  'data-editor-page-cut',
  'data-editor-page-cut-measuring',
];
const CUT_ATTRS = [
  'data-editor-page-cut',
  'data-editor-page-cut-measuring',
  'data-editor-child-gap',
  'data-editor-table-cell-cut',
];

export function clearEditablePaginationAttrs(editable: HTMLElement): void {
  for (const attr of EDITABLE_PAGED_ATTRS) editable.removeAttribute(attr);
  setRuntimeStyle(editable, 'pagination', {
    '--editor-col-width-default': null,
  });
  for (const child of Array.from(editable.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.getAttribute('data-editor-paged-spacer') === 'true') {
      child.remove();
      continue;
    }
    for (const attr of CHILD_PAGED_ATTRS) child.removeAttribute(attr);
    setRuntimeStyle(child, 'pagination', {
      '--editor-col-left': null,
      '--editor-col-top': null,
      '--editor-col-width': null,
      '--editor-cut-h': null,
      '--editor-cut-poly': null,
      '--editor-page-gap': null,
    });
  }
  for (const cutEl of editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-cut], [data-editor-child-gap="true"], [data-editor-table-cell-cut="true"]'
  )) {
    for (const attr of CUT_ATTRS) cutEl.removeAttribute(attr);
    setRuntimeStyle(cutEl, 'pagination', {
      '--editor-child-gap': null,
      '--editor-cut-h': null,
      '--editor-cut-poly': null,
    });
  }
  for (const el of editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-placed-insertion="true"]'
  )) {
    el.removeAttribute('data-editor-page-placed-insertion');
  }
}

export function findPaginationScrollContainer(
  el: HTMLElement
): HTMLElement | null {
  const win = el.ownerDocument.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;
  for (
    let cur = el.parentElement;
    cur && cur !== el.ownerDocument.documentElement;
    cur = cur.parentElement
  ) {
    if (!cur.hasAttribute('data-editor-pagination-shell')) {
      const oy = win.getComputedStyle(cur).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return cur;
    }
  }
  return null;
}

export function readPaginationScrollMetrics(
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollWindowMetrics {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const editableRect = editable.getBoundingClientRect();
  const zoom = resolveZoomFromRect(editable, editableRect);
  const winH = win?.innerHeight || doc.documentElement?.clientHeight || 900;
  if (!scroller) {
    return {
      scrollTop: Math.max(0, -editableRect.top / zoom),
      viewportHeight: winH / zoom,
    };
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const scrollerZoom = resolveZoomFromRect(scroller, scrollerRect);
  const scrollerVh =
    scroller.clientHeight > 0
      ? scroller.clientHeight * scrollerZoom
      : scrollerRect.height > 0
        ? scrollerRect.height
        : winH;
  return {
    scrollTop: Math.max(
      0,
      (Math.max(0, scrollerRect.top) - editableRect.top) / zoom
    ),
    viewportHeight: Math.max(1, Math.min(scrollerVh, winH)) / zoom,
  };
}

export function findEditableInside(
  surface: HTMLDivElement | null,
  editor: Editor | null
): HTMLElement | null {
  if (surface) {
    for (const c of surface.querySelectorAll<HTMLElement>(
      '[data-editor="true"], [contenteditable="true"]'
    )) {
      if (c.closest('[data-editor-page-breaks="true"]') === null) return c;
    }
  }
  const fromApi = editor ? getEditableElement(editor) : undefined;
  return typeof HTMLElement !== 'undefined' &&
    fromApi instanceof HTMLElement &&
    fromApi.closest('[data-editor-page-breaks="true"]') === null
    ? fromApi
    : null;
}

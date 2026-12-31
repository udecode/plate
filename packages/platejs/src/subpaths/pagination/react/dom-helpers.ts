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

const observeDom = <E>(
  el: Element,
  key: 'MutationObserver' | 'ResizeObserver',
  cb: (entries: E) => void,
  opts?: MutationObserverInit
): (() => void) => {
  const Ctor = (el.ownerDocument?.defaultView?.[key] ??
    globalThis[key]) as unknown as
    | (new (fn: (entries: E) => void) => {
        disconnect(): void;
        observe(target: Element, options?: MutationObserverInit): void;
      })
    | undefined;
  if (!Ctor) return () => {};
  const observer = new Ctor(cb);
  observer.observe(el, opts);
  return () => observer.disconnect();
};

export const subscribeEditableDomMutations = (
  editable: HTMLElement,
  callback: (records: MutationRecord[]) => void,
  options?: MutationObserverInit
): (() => void) =>
  observeDom(
    editable,
    'MutationObserver',
    callback,
    options
      ? { attributes: true, ...options }
      : { characterData: true, childList: true, subtree: true }
  );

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
    const [sn, so, en, eo] = backward
      ? [focusNode, focusOffset, anchorNode, anchorOffset]
      : [anchorNode, anchorOffset, focusNode, focusOffset];
    range.setStart(sn, so);
    range.setEnd(en, eo);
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
        cleanups.set(el, observeDom(el, 'ResizeObserver', onBatch));
      }
    },
    untrack: (el: Element) => {
      cleanups.get(el)?.();
      cleanups.delete(el);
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
  const ratio =
    editable.offsetWidth > 0 ? rect.width / editable.offsetWidth : 1;
  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
};

export const resolveZoom = (editable: HTMLElement): number =>
  editable.offsetWidth > 0
    ? resolveZoomFromRect(editable, editable.getBoundingClientRect())
    : 1;

const readBlockKey = (el: Element | null): string | null =>
  el?.getAttribute('data-editor-node-key') ??
  el?.getAttribute('data-widget-key') ??
  null;

export const getDirectBlockKey = (el: HTMLElement, index: number): string =>
  readBlockKey(el) ??
  readBlockKey(
    el.querySelector(
      ':scope [data-editor-node="element"][data-editor-node-key], :scope [data-widget-key]'
    )
  ) ??
  `idx:${index}`;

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

const isChunk = (el: Element): boolean => el.hasAttribute('data-editor-chunk');
const hasChunks = (el: HTMLElement): boolean =>
  Boolean(el.children[0] && isChunk(el.children[0]));

export const countTopLevelBlocks = (el: HTMLElement): number => {
  if (!hasChunks(el)) return el.children.length;
  let total = 0;
  for (const child of el.children) {
    total += isChunk(child) ? child.children.length : 1;
  }
  return total;
};

export const getTopLevelBlockAt = (
  el: HTMLElement,
  index: number
): Element | undefined => {
  if (index < 0 || !hasChunks(el)) return el.children[index];
  let rem = index;
  for (const child of el.children) {
    const count = isChunk(child) ? child.children.length : 1;
    if (rem < count) return isChunk(child) ? child.children[rem] : child;
    rem -= count;
  }
  return undefined;
};

const topLevelList = (el: HTMLElement): Element[] =>
  hasChunks(el)
    ? [...el.children].flatMap((c) => (isChunk(c) ? [...c.children] : [c]))
    : [...el.children];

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
  for (const child of topLevelList(editable)) {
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
  const blockKey = readBlockKey(blockEl);
  const blockNodeType = blockEl.getAttribute('data-node-type');
  const blockIsTableHost =
    blockNodeType === 'table' ||
    (blockNodeType === null &&
      (blockEl.getAttribute('data-editor-widget') === 'element' ||
        blockEl.hasAttribute('data-editor-widget-host')));
  let seenTableElement = false;
  for (
    let cur: HTMLElement | null = table;
    cur && cur !== blockEl;
    cur = cur.parentElement
  ) {
    if (
      cur.hasAttribute('data-editor-widget-host') ||
      cur.hasAttribute('data-widget-portal') ||
      cur.hasAttribute('data-widget-content') ||
      (cur.getAttribute('data-editor-node') !== 'element' &&
        cur.getAttribute('data-editor-widget') !== 'element')
    ) {
      continue;
    }
    const curKey = readBlockKey(cur);
    if (blockKey && curKey && curKey === blockKey) continue;
    if (
      seenTableElement &&
      !(blockIsTableHost && cur.getAttribute('data-node-type') === 'table')
    ) {
      return null;
    }
    seenTableElement = true;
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

const removeProps = (el: HTMLElement, attrs: string, vars: string) => {
  for (const attr of attrs.split(' ')) if (attr) el.removeAttribute(attr);
  for (const prop of vars.split(' ')) if (prop) el.style.removeProperty(prop);
};

export function clearEditablePaginationAttrs(editable: HTMLElement): void {
  removeProps(
    editable,
    'data-editor-paged data-editor-paged-id data-editor-paged-placer data-editor-col-width data-editor-pagination-measuring',
    '--editor-col-width-default'
  );
  for (const child of topLevelList(editable)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.getAttribute('data-editor-paged-spacer') === 'true') {
      child.remove();
      continue;
    }
    removeProps(
      child,
      'data-editor-page-gap data-editor-page-col data-editor-page-section data-editor-page-cut data-editor-page-cut-measuring',
      '--editor-col-left --editor-col-top --editor-col-width --editor-cut-h --editor-cut-poly --editor-page-gap'
    );
  }
  for (const cutEl of editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-cut], [data-editor-child-gap="true"], [data-editor-table-cell-cut="true"], [data-editor-page-placed-insertion="true"]'
  )) {
    removeProps(
      cutEl,
      'data-editor-page-cut data-editor-page-cut-measuring data-editor-child-gap data-editor-table-cell-cut data-editor-page-placed-insertion',
      '--editor-child-gap --editor-cut-h --editor-cut-poly'
    );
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
    if (
      !cur.hasAttribute('data-editor-pagination-shell') &&
      /^(auto|scroll|overlay)$/.test(win.getComputedStyle(cur).overflowY)
    ) {
      return cur;
    }
  }
  return null;
}

export function readPaginationScrollMetrics(
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollWindowMetrics {
  const doc = editable.ownerDocument;
  const editableRect = editable.getBoundingClientRect();
  const zoom = resolveZoomFromRect(editable, editableRect);
  const winH =
    doc.defaultView?.innerHeight || doc.documentElement?.clientHeight || 900;
  if (!scroller) {
    return {
      scrollTop: Math.max(0, -editableRect.top / zoom),
      viewportHeight: winH / zoom,
    };
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const scrollerVh =
    scroller.clientHeight > 0
      ? scroller.clientHeight * resolveZoomFromRect(scroller, scrollerRect)
      : scrollerRect.height || winH;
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
  const ok = (el: unknown): el is HTMLElement =>
    typeof HTMLElement !== 'undefined' &&
    el instanceof HTMLElement &&
    el.closest('[data-editor-page-breaks="true"]') === null;
  for (const c of surface?.querySelectorAll(
    '[data-editor="true"], [contenteditable="true"]'
  ) ?? []) {
    if (ok(c)) return c;
  }
  const fromApi = editor ? getEditableElement(editor) : undefined;
  return ok(fromApi) ? fromApi : null;
}

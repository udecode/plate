import { getCaretViewportRect } from './selection-writes';

type MountScrollMargin =
  | number
  | Readonly<{
      bottom?: number;
      left?: number;
      right?: number;
      top?: number;
    }>;

export type MountScrollIntoViewOptions =
  | boolean
  | {
      readonly behavior?: ScrollBehavior;
      readonly block?: ScrollLogicalPosition;
      readonly boundary?: Element | ((parent: Element) => boolean) | null;
      readonly inline?: ScrollLogicalPosition;
      readonly scroll?: boolean;
      readonly scrollMargin?: MountScrollMargin;
      readonly scrollMode?: 'always' | 'if-needed';
      readonly skipOverflowHiddenElements?: boolean;
    };

const scrollable = (el: HTMLElement) =>
  el.scrollHeight > el.clientHeight + 1 &&
  /^(auto|scroll|overlay)$/.test(
    el.ownerDocument.defaultView?.getComputedStyle?.(el).overflowY ?? ''
  );

function nearestScroller(el: HTMLElement) {
  const { body, documentElement } = el.ownerDocument;
  let cur: HTMLElement | null = el;
  while (cur && cur !== body && cur !== documentElement) {
    if (scrollable(cur)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function caretDelta(
  rect: DOMRect,
  top: number,
  height: number,
  margin: number
) {
  const pad = Math.max(0, Math.min(margin, (height - rect.height) / 2));
  if (rect.top < top + pad) return rect.top - top - pad;
  return Math.max(0, rect.bottom - top - height + pad);
}

export function scrollTargetIntoView(
  target: HTMLElement | Range,
  host: HTMLElement | null,
  options: Exclude<MountScrollIntoViewOptions, false | undefined>
) {
  const {
    behavior = 'auto',
    block = options === true ? 'start' : 'nearest',
    inline,
    scrollMargin,
    scrollMode,
  } = typeof options === 'object' ? options : {};
  const el =
    'startContainer' in target ? target.startContainer.parentElement : target;
  if (!el) return;
  const container = host && scrollable(host) ? host : nearestScroller(el);
  const rect = target.getBoundingClientRect?.();
  const box = container?.getBoundingClientRect();
  if (!container || !box?.height || !rect?.height) {
    el.scrollIntoView?.({ behavior, block, inline });
    return;
  }

  const win = el.ownerDocument.defaultView;
  const style = win?.getComputedStyle?.(el);
  const margin =
    typeof scrollMargin === 'number'
      ? { top: scrollMargin, bottom: scrollMargin }
      : scrollMargin;
  const start =
    rect.top -
    Math.max(0, box.top) -
    (margin?.top ?? (Number.parseFloat(style?.scrollMarginTop ?? '') || 0));
  const end =
    rect.bottom -
    Math.min(box.bottom, win?.innerHeight || box.bottom) +
    (margin?.bottom ??
      (Number.parseFloat(style?.scrollMarginBottom ?? '') || 0));
  if (scrollMode === 'if-needed' && start >= 0 && end <= 0) return;
  const delta =
    block === 'start'
      ? start
      : block === 'end'
        ? end
        : block === 'center'
          ? (start + end) / 2
          : Math.min(start, 0) || Math.max(end, 0);
  if (!delta) return;
  container.scroll({
    behavior,
    left: container.scrollLeft,
    top: container.scrollTop + delta,
  });
}

/** Keeps the caret inside the editor's scroll host or the document viewport. */
export function ensureSelectionVisible(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 24
): void {
  const rect = getCaretViewportRect(editable);
  if (!rect) return;
  const { defaultView: win, scrollingElement } = editable.ownerDocument;
  let container = scrollContainer ?? nearestScroller(editable);
  if (!container) {
    if (
      win &&
      win.innerHeight > 0 &&
      scrollingElement &&
      scrollingElement.scrollHeight > win.innerHeight + 1
    ) {
      const delta = caretDelta(rect, 0, win.innerHeight, marginPx);
      if (delta) win.scrollBy(0, delta);
      return;
    }
    container = editable.parentElement;
  }
  const box = container?.getBoundingClientRect?.();
  if (container && box && box.height > 0) {
    const delta = caretDelta(rect, box.top, box.height, marginPx);
    if (delta) container.scrollTop += delta;
  }
}

export function scrollCaretIntoVisualViewportHelper(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 16
): void {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  if (!win) return;
  const rect = getCaretViewportRect(editable);
  const vv = win.visualViewport;
  const height = vv?.height ?? win.innerHeight;
  if (!rect || height <= 0) return;
  let remaining = caretDelta(rect, vv?.offsetTop ?? 0, height, marginPx);

  const scrollIfScrollable = (el: HTMLElement) => {
    if (!scrollable(el)) return;
    const before = el.scrollTop;
    el.scrollTop += remaining;
    remaining -= el.scrollTop - before;
  };
  let cur =
    scrollContainer && scrollContainer !== editable
      ? scrollContainer
      : editable.parentElement;
  while (
    cur &&
    cur !== doc.body &&
    cur !== doc.documentElement &&
    Math.abs(remaining) >= 1
  ) {
    scrollIfScrollable(cur);
    cur = cur.parentElement;
  }
  if (Math.abs(remaining) >= 1) scrollIfScrollable(editable);
  if (Math.abs(remaining) >= 1) win.scrollBy?.(0, remaining);
}

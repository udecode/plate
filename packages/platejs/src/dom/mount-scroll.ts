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
  const px = (k: 'bottom' | 'top', css?: string) =>
    (typeof scrollMargin === 'number' ? scrollMargin : scrollMargin?.[k]) ??
    (Number.parseFloat(css ?? '') || 0);
  const start =
    rect.top - Math.max(0, box.top) - px('top', style?.scrollMarginTop);
  const end =
    rect.bottom -
    Math.min(box.bottom, win?.innerHeight || box.bottom) +
    px('bottom', style?.scrollMarginBottom);
  if (scrollMode === 'if-needed' && start >= 0 && end <= 0) return;
  const delta =
    block === 'start'
      ? start
      : block === 'end'
        ? end
        : block === 'center'
          ? (start + end) / 2
          : Math.min(start, 0) || Math.max(end, 0);
  if (delta) {
    container.scroll({
      behavior,
      left: container.scrollLeft,
      top: container.scrollTop + delta,
    });
  }
}

function scrollCaretIntoBox(
  editable: HTMLElement,
  scrollContainer: HTMLElement | null | undefined,
  marginPx: number,
  visual: boolean
): void {
  const {
    body,
    defaultView: win,
    documentElement,
    scrollingElement,
  } = editable.ownerDocument;
  const rect = getCaretViewportRect(editable);
  if (!rect) return;
  if (!visual) {
    const c = scrollContainer ?? nearestScroller(editable);
    if (
      !c &&
      win &&
      win.innerHeight > 0 &&
      scrollingElement &&
      scrollingElement.scrollHeight > win.innerHeight + 1
    ) {
      const d = caretDelta(rect, 0, win.innerHeight, marginPx);
      if (d) win.scrollBy(0, d);
      return;
    }
    const target = c ?? editable.parentElement;
    const box = target?.getBoundingClientRect?.();
    if (target && box?.height) {
      target.scrollTop += caretDelta(rect, box.top, box.height, marginPx);
    }
    return;
  }
  const vv = win?.visualViewport;
  const height = vv?.height ?? win?.innerHeight ?? 0;
  if (!win || height <= 0) return;
  let rem = caretDelta(rect, vv?.offsetTop ?? 0, height, marginPx);
  const bump = (el: HTMLElement) => {
    if (!scrollable(el) || Math.abs(rem) < 1) return;
    const prev = el.scrollTop;
    el.scrollTop += rem;
    rem -= el.scrollTop - prev;
  };
  for (
    let cur =
      scrollContainer && scrollContainer !== editable
        ? scrollContainer
        : editable.parentElement;
    cur && cur !== body && cur !== documentElement && Math.abs(rem) >= 1;
    cur = cur.parentElement
  ) {
    bump(cur);
  }
  bump(editable);
  if (Math.abs(rem) >= 1) win.scrollBy?.(0, rem);
}

export const ensureSelectionVisible = (
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 24
) => scrollCaretIntoBox(editable, scrollContainer, marginPx, false);

export const scrollCaretIntoVisualViewportHelper = (
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 16
) => scrollCaretIntoBox(editable, scrollContainer, marginPx, true);

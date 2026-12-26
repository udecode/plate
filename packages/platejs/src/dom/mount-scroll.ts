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

const hasOverflow = (el: HTMLElement | null | undefined): el is HTMLElement =>
  Boolean(el && el.scrollHeight > el.clientHeight + 1);

export const SCROLL_Y = /^(?:auto|scroll|overlay)$/;
export const hasScrollY = (el: HTMLElement) =>
  SCROLL_Y.test(
    el.ownerDocument.defaultView?.getComputedStyle?.(el).overflowY ?? ''
  );
export const scrollable = (el: HTMLElement) =>
  hasOverflow(el) && hasScrollY(el);

function walkScrollables(
  el: HTMLElement | null,
  fn: (c: HTMLElement) => unknown
) {
  const doc = el?.ownerDocument;
  for (
    let cur = el;
    cur && cur !== doc?.body && cur !== doc?.documentElement;
    cur = cur.parentElement
  ) {
    if (scrollable(cur) && fn(cur)) return;
  }
}

const caretDelta = (r: DOMRect, top: number, h: number, m: number) => {
  const pad = Math.max(0, Math.min(m, (h - r.height) / 2));
  return (
    Math.min(r.top - top - pad, 0) || Math.max(r.bottom - top - h + pad, 0)
  );
};

export function scrollTargetIntoView(
  target: HTMLElement | Range,
  options: Exclude<MountScrollIntoViewOptions, false | undefined>,
  explicitRect?: DOMRect
) {
  const o = options === true ? { block: 'start' as const } : options;
  const behavior = o.behavior ?? 'auto';
  let mode = o.block ?? 'nearest';
  const el =
    'startContainer' in target ? target.startContainer.parentElement : target;
  if (!el) return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  const rect = explicitRect ?? target.getBoundingClientRect?.();
  if (!win || !rect?.height) {
    el.scrollIntoView?.({ behavior, block: mode, inline: o.inline });
    return;
  }
  const st = win.getComputedStyle?.(el);
  const sm = o.scrollMargin;
  const px = (k: 'bottom' | 'top', css?: string) =>
    (typeof sm === 'number' ? sm : sm?.[k]) ??
    (Number.parseFloat(css ?? '') || 0);
  let top = rect.top - px('top', st?.scrollMarginTop);
  let bottom = rect.bottom + px('bottom', st?.scrollMarginBottom);
  const step = (cur: HTMLElement, low: number, high: number) => {
    const start = Math.floor(top - low);
    const end = Math.ceil(bottom - high);
    if (o.scrollMode !== 'if-needed' || start < 0 || end > 0) {
      const d =
        mode === 'start'
          ? start
          : mode === 'end'
            ? end
            : mode === 'center'
              ? (start + end) / 2
              : Math.min(start, 0) || Math.max(end, 0);
      const next = Math.min(
        cur.scrollHeight - cur.clientHeight,
        Math.max(0, cur.scrollTop + d)
      );
      const moved = next - cur.scrollTop;
      if (moved) {
        cur.scroll({ behavior, left: cur.scrollLeft, top: next });
        top -= moved;
        bottom -= moved;
      }
    }
    mode = 'nearest';
  };
  walkScrollables(explicitRect ? el : el.parentElement, (cur) => {
    const y = cur.getBoundingClientRect().top;
    step(cur, y, y + cur.clientHeight);
  });
  const root = doc.scrollingElement as HTMLElement | null;
  if (hasOverflow(root)) step(root, 0, win.innerHeight);
}

export const ensureSelectionVisible = (
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 24
): void => {
  const rect = getCaretViewportRect(editable);
  if (!rect) return;
  const apply = (el: HTMLElement, low: number, h: number) => {
    const d = h ? caretDelta(rect, low, h, marginPx) : 0;
    if (!d) return false;
    const p = el.scrollTop;
    el.scrollTop += d;
    return el.scrollTop !== p;
  };
  if (scrollContainer) {
    const { height, top } = scrollContainer.getBoundingClientRect();
    apply(scrollContainer, top, height);
    return;
  }
  let moved = false;
  walkScrollables(editable, (cur) => {
    const r = cur.getBoundingClientRect();
    if (apply(cur, r.top, cur.clientHeight)) {
      moved = true;
      return true;
    }
    return false;
  });
  const doc = editable.ownerDocument;
  const root = doc.scrollingElement as HTMLElement | null;
  const win = doc.defaultView;
  if (!moved && win && hasOverflow(root)) apply(root, 0, win.innerHeight);
};

export const scrollCaretIntoVisualViewportHelper = (
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 16
): void => {
  const win = editable.ownerDocument.defaultView;
  const rect = win && getCaretViewportRect(editable);
  const vv = win?.visualViewport;
  const h = vv?.height ?? win?.innerHeight ?? 0;
  if (!rect || h <= 0) return;
  let rem = caretDelta(rect, vv?.offsetTop ?? 0, h, marginPx);
  const apply = (el: HTMLElement) => {
    const p = el.scrollTop;
    el.scrollTop += rem;
    return Math.abs((rem -= el.scrollTop - p)) < 1;
  };
  walkScrollables(
    scrollContainer && scrollContainer !== editable
      ? scrollContainer
      : editable.parentElement,
    apply
  );
  if (Math.abs(rem) >= 1 && !(scrollable(editable) && apply(editable))) {
    win.scrollBy?.(0, rem);
  }
};

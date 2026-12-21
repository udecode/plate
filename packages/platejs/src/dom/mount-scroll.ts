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
  !!el && el.scrollHeight > el.clientHeight + 1;

const scrollable = (el: HTMLElement) =>
  hasOverflow(el) &&
  /^(auto|scroll|overlay)$/.test(
    el.ownerDocument.defaultView?.getComputedStyle?.(el).overflowY ?? ''
  );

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

function caretDelta(
  rect: DOMRect,
  top: number,
  height: number,
  margin: number
) {
  const pad = Math.max(0, Math.min(margin, (height - rect.height) / 2));
  return (
    Math.min(rect.top - top - pad, 0) ||
    Math.max(rect.bottom - top - height + pad, 0)
  );
}

export function scrollTargetIntoView(
  target: HTMLElement | Range,
  options: Exclude<MountScrollIntoViewOptions, false | undefined>,
  explicitRect?: DOMRect
) {
  const opts: Exclude<MountScrollIntoViewOptions, boolean | undefined> =
    options === true ? { block: 'start' } : options;
  const {
    behavior = 'auto',
    block = 'nearest',
    inline,
    scrollMargin,
    scrollMode,
  } = opts;
  const el =
    'startContainer' in target ? target.startContainer.parentElement : target;
  if (!el) return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  const rect = explicitRect ?? target.getBoundingClientRect?.();
  if (!win || !rect?.height) {
    el.scrollIntoView?.({ behavior, block, inline });
    return;
  }

  const style = win.getComputedStyle?.(el);
  const px = (k: 'top' | 'bottom', css?: string) =>
    (typeof scrollMargin === 'number' ? scrollMargin : scrollMargin?.[k]) ??
    (Number.parseFloat(css ?? '') || 0);
  let top = rect.top - px('top', style?.scrollMarginTop);
  let bottom = rect.bottom + px('bottom', style?.scrollMarginBottom);
  let mode = block;

  const step = (cur: HTMLElement, low: number, high: number) => {
    const start = top - low;
    const end = bottom - high;
    if (scrollMode !== 'if-needed' || start < 0 || end > 0) {
      const delta =
        mode === 'start'
          ? start
          : mode === 'end'
            ? end
            : mode === 'center'
              ? (start + end) / 2
              : Math.min(start, 0) || Math.max(end, 0);
      const prev = cur.scrollTop;
      const applied =
        Math.min(
          cur.scrollHeight - cur.clientHeight,
          Math.max(0, prev + delta)
        ) - prev;
      if (applied) {
        cur.scroll({ behavior, left: cur.scrollLeft, top: prev + applied });
        top -= applied;
        bottom -= applied;
      }
    }
    mode = 'nearest';
  };

  walkScrollables(explicitRect ? el : el.parentElement, (cur) => {
    const { top: boxTop } = cur.getBoundingClientRect();
    step(cur, boxTop, boxTop + cur.clientHeight);
  });

  const root = doc.scrollingElement as HTMLElement | null;
  if (hasOverflow(root)) step(root, 0, win.innerHeight);
}

/** Keeps the caret inside the editor's scroll host or the document viewport. */
export function ensureSelectionVisible(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 24
): void {
  const rect = getCaretViewportRect(editable);
  if (!rect) return;
  if (scrollContainer) {
    const box = scrollContainer.getBoundingClientRect();
    if (box.height) {
      scrollContainer.scrollTop += caretDelta(
        rect,
        box.top,
        box.height,
        marginPx
      );
    }
    return;
  }
  scrollTargetIntoView(
    editable,
    { scrollMargin: marginPx, scrollMode: 'if-needed' },
    rect
  );
}

export function scrollCaretIntoVisualViewportHelper(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 16
): void {
  const win = editable.ownerDocument.defaultView;
  const rect = win && getCaretViewportRect(editable);
  if (!rect) return;
  const vv = win.visualViewport;
  const height = vv?.height ?? win.innerHeight;
  if (height <= 0) return;
  let remaining = caretDelta(rect, vv?.offsetTop ?? 0, height, marginPx);
  const apply = (el: HTMLElement) => {
    const before = el.scrollTop;
    el.scrollTop += remaining;
    remaining -= el.scrollTop - before;
    return Math.abs(remaining) < 1;
  };
  walkScrollables(
    scrollContainer && scrollContainer !== editable
      ? scrollContainer
      : editable.parentElement,
    apply
  );
  if (Math.abs(remaining) >= 1 && !(scrollable(editable) && apply(editable))) {
    win.scrollBy?.(0, remaining);
  }
}

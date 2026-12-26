import { childrenGet, type Editor as CoreEditor } from '../core';
import { findLastLeafPoint } from '../dom/input-helpers';

export type TrailingBlockPointerDown =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

export const captureTrailingBlockPointerDown = (
  ev: Pick<
    PointerEvent,
    'button' | 'clientX' | 'clientY' | 'defaultPrevented' | 'target'
  >,
  surface: EventTarget
): TrailingBlockPointerDown =>
  !ev.defaultPrevented && ev.button === 0 && ev.target === surface
    ? { eligible: true, x: ev.clientX, y: ev.clientY }
    : { eligible: false };

export const isEligibleTrailingBlockClick = (
  down: TrailingBlockPointerDown | null,
  ev: Pick<
    MouseEvent,
    | 'altKey'
    | 'button'
    | 'clientX'
    | 'clientY'
    | 'ctrlKey'
    | 'defaultPrevented'
    | 'metaKey'
    | 'shiftKey'
    | 'target'
  >,
  surface: HTMLElement
): boolean => {
  if (
    ev.defaultPrevented ||
    ev.button ||
    ev.shiftKey ||
    ev.metaKey ||
    ev.ctrlKey ||
    ev.altKey ||
    ev.target !== surface ||
    down?.eligible === false ||
    (down?.eligible &&
      Math.max(Math.abs(ev.clientX - down.x), Math.abs(ev.clientY - down.y)) >=
        4)
  ) {
    return false;
  }
  const sel =
    down === null ? surface.ownerDocument.defaultView?.getSelection() : null;
  return !(
    sel &&
    !sel.isCollapsed &&
    sel.anchorNode &&
    surface.contains(sel.anchorNode)
  );
};

export const isTrailingBlockScrollbarClick = (
  el: HTMLElement,
  clientX: number,
  clientY: number
): boolean => {
  const b = el.getBoundingClientRect();
  const sc = (r: number, o: number) => (o && Math.abs(r - o) >= 1 ? r / o : 1);
  const x = (clientX - b.left) / sc(b.width, el.offsetWidth) - el.clientLeft;
  const y = (clientY - b.top) / sc(b.height, el.offsetHeight) - el.clientTop;
  return (
    (el.scrollHeight > el.clientHeight && (x < 0 || x >= el.clientWidth)) ||
    (el.scrollWidth > el.clientWidth && y >= el.clientHeight)
  );
};

export const selectLastTextPoint = (
  editor: CoreEditor,
  root?: string
): boolean => {
  const kids = childrenGet(editor, root);
  const last = kids.at(-1);
  if (!last) return false;
  const base = findLastLeafPoint(last, [kids.length - 1]);
  const end = root !== undefined ? { ...base, root } : base;
  editor.update((tx) =>
    tx.setSelection({
      anchor: end,
      focus: end,
      kind: 'text',
      ...(root !== undefined && { root }),
    })
  );
  return true;
};

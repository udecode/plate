import type { Span } from '../../model';
import { ordered, point } from './edit';
import type { Renderer } from './render';
import { ancestors, type Box, meet } from './viewport';

export function selection(host: HTMLElement) {
  const tree = host.getRootNode() as ShadowRoot & {
    getSelection?(): Selection | null;
  };
  return tree.getSelection?.() ?? host.ownerDocument.getSelection?.();
}
type End = readonly [node: Node, offset: number];
/** Where the browser's selection starts and ends, when an element holds all of it. */
export function ends(host: HTMLElement, within = host) {
  const {
    anchorNode,
    anchorOffset = 0,
    focusNode,
    focusOffset = 0,
  } = selection(host) ?? {};
  return anchorNode &&
    focusNode &&
    within.contains(anchorNode) &&
    within.contains(focusNode)
    ? ([
        [anchorNode, anchorOffset],
        [focusNode, focusOffset],
      ] as const)
    : null;
}
export const isAt = (a: End | null | undefined, b: End | null | undefined) =>
  !!a && !!b && a[0] === b[0] && a[1] === b[1];
/**
 * Every write to the browser's selection goes through here. Without a place it clears the selection. `isBefore` shows
 * a caret at the end of a line that wraps there, and not at the start of the next one.
 */
export function writeSelection(
  host: HTMLElement,
  anchor: End | null,
  focus: End | null = anchor,
  isBefore = false
) {
  const native = selection(host);
  if (!native || !anchor || !focus) {
    native?.removeAllRanges();
    return;
  }
  const [node, offset] = focus;
  if (isBefore && offset && node.nodeValue?.[offset]) {
    // Both sides of the wrap are one place in the text. Only a move to the end of the line stays on that line.
    native.collapse(node, offset - 1);
    native.modify('move', 'forward', 'lineboundary');
    if (native.focusNode === node && native.focusOffset === offset) return;
  }
  native.setBaseAndExtent(...anchor, ...focus);
}
export function focused(host: HTMLElement) {
  return (host.getRootNode() as Document | ShadowRoot).activeElement;
}
export function active(host: HTMLElement) {
  return focused(host) === host;
}
/** A caret after the last character of a text stays in that text, not at the start of the next one. */
export const sideOf = (node: Node, offset: number) =>
  offset && offset === node.nodeValue?.length ? -1 : 1;
/** The place that the browser finds at a point, when it is in an element. */
export function placeAt(
  host: HTMLElement,
  x: number,
  y: number
): readonly [Node, number] | null {
  const doc: Partial<Pick<Document, 'caretPositionFromPoint'>> & {
    caretRangeFromPoint?(x: number, y: number): Range | null;
  } = host.ownerDocument;
  const tree = host.getRootNode() as ShadowRoot;
  const caret = doc.caretPositionFromPoint?.(x, y, {
    shadowRoots: tree.host ? [tree] : [],
  });
  const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  return node && host.contains(node)
    ? [node, caret?.offset ?? range?.startOffset ?? 0]
    : null;
}

/** The parts of a range that are on the page. */
export function rangesOf(draw: Renderer, range: Span) {
  const { anchor, focus } = ordered(range);
  const { root, spans } = draw.viewport;
  const result: Range[] = [];
  if (anchor.root !== root || focus.root !== root) return result;
  for (const interval of spans) {
    const start = Math.max(interval.anchor.pos, anchor.pos);
    const end = Math.min(interval.focus.pos, focus.pos);
    if (end < start || (start === end && anchor.pos !== focus.pos)) continue;
    const a = draw.toDOM(point(start, root));
    const b = draw.toDOM(point(end, root, -1));
    if (!a || !b) continue;
    const r = draw.doc.createRange();
    r.setStart(...a);
    r.setEnd(...b);
    if (!r.collapsed || anchor.pos === focus.pos) result.push(r);
  }
  return result;
}
/** The boxes of ranges, without what the elements around the host cut off. */
export function rectsOf(draw: Renderer, spans: readonly Span[]) {
  // What cuts them off makes the browser lay out the page, also for nothing.
  if (!spans.length) return [];
  const limits = ancestors(draw.host).map((el) => el.getBoundingClientRect());
  return spans.map((range) =>
    rangesOf(draw, range)
      .flatMap((r) => [...r.getClientRects()])
      .flatMap((box) => {
        const { bottom, left, right, top } = limits.reduce<Box>(meet, box);
        return right >= left && bottom > top
          ? new draw.viewport.win.DOMRect(left, top, right - left, bottom - top)
          : [];
      })
  );
}

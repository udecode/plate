import type { Span } from '../../model';
import type { Decoration } from '../../view/types';
import { isSame, ordered, point, required } from './edit';
import type { Renderer } from './render';
import { firstNot } from './rows';
import { ancestors, type ViewWindow } from './viewport';

export function selection(host: HTMLElement) {
  const tree = host.getRootNode() as ShadowRoot & {
    getSelection?(): Selection | null;
  };
  return tree.getSelection?.() ?? host.ownerDocument.getSelection?.();
}
type End = readonly [node: Node, offset: number];
/** Where the browser's selection starts and ends, when an element holds all of it. */
export function ends(host: HTMLElement, within = host) {
  const sel = selection(host);
  if (!sel?.anchorNode || !sel.focusNode) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = sel;
  return within.contains(anchorNode) && within.contains(focusNode)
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

type Edges = Pick<DOMRectReadOnly, 'bottom' | 'left' | 'right' | 'top'>;
/** The part that some boxes share, or the box around all of them. */
function join(boxes: readonly Edges[], isShared?: boolean) {
  const [low, high] = isShared ? [Math.max, Math.min] : [Math.min, Math.max];
  const left = low(...boxes.map((b) => b.left));
  const top = low(...boxes.map((b) => b.top));
  const right = high(...boxes.map((b) => b.right));
  const bottom = high(...boxes.map((b) => b.bottom));
  return { left, top, right, bottom };
}
export class Paint {
  #layers: HTMLElement[] = [];
  /** The ranges it has in the highlights of the page. Other views can have some of the same name. */
  #ranges: Array<readonly [name: string, range: StaticRange]> = [];
  readonly #win: ViewWindow;
  readonly #draw: Renderer;
  constructor(draw: Renderer) {
    this.#draw = draw;
    this.#win = draw.viewport.win;
  }
  ranges(range: Span, spans: readonly Span[] = this.#draw.viewport.spans) {
    const { anchor, focus } = ordered(range);
    const { root } = this.#draw.viewport;
    const result: Range[] = [];
    if (anchor.root !== root || focus.root !== root) return result;
    for (const interval of spans) {
      const start = Math.max(interval.anchor.pos, anchor.pos);
      const end = Math.min(interval.focus.pos, focus.pos);
      if (end < start || (start === end && anchor.pos !== focus.pos)) continue;
      const a = this.#draw.toDOM(point(start, root));
      const b = this.#draw.toDOM(point(end, root, -1));
      if (!a || !b) continue;
      const r = this.#draw.doc.createRange();
      r.setStart(...a);
      r.setEnd(...b);
      if (!r.collapsed || anchor.pos === focus.pos) result.push(r);
    }
    return result;
  }
  /** The parts of some boxes that nothing around the host cuts off. */
  #seen(boxes: readonly Edges[]) {
    if (!boxes.length) return [];
    const limits = ancestors(this.#draw.host).map((el) =>
      el.getBoundingClientRect()
    );
    return boxes.flatMap((box) => {
      const { left, top, right, bottom } = join([box, ...limits], true);
      return right >= left && bottom > top
        ? new this.#win.DOMRect(left, top, right - left, bottom - top)
        : [];
    });
  }
  rects(range: Span) {
    return this.#seen(
      this.ranges(range).flatMap((r) => [...r.getClientRects()])
    );
  }
  /**
   * The part of the document near the window. A view without a policy has rows far from it. What scrolls them does not
   * matter for this, so a new style around the view leaves no row on the screen without its colors.
   */
  #near() {
    const { hooks, viewport } = this.#draw;
    const { rows, spans, root } = viewport;
    if (hooks.viewport || !rows.length) return spans;
    const { innerHeight: height } = this.#win;
    /** The first row whose end is below a line on the screen. */
    const below = (y: number) => {
      const isAbove = (index: number) => {
        const { host } = required(rows[index]);
        const home = required(host.parentElement);
        const box = home.getBoundingClientRect();
        // The rows of a chunk above or below the line get no layout for this.
        return (
          (home === this.#draw.host || (box.top <= y && y <= box.bottom)
            ? host.getBoundingClientRect()
            : box
          ).bottom < y
        );
      };
      return required(rows[firstNot(rows.length - 1, isAbove)]);
    };
    const { start } = below(-height);
    const { end } = below(2 * height);
    return [{ anchor: point(start, root), focus: point(end, root, -1) }];
  }
  clear() {
    const registry = this.#win.CSS?.highlights;
    for (const [name, range] of this.#ranges) {
      const highlight = registry?.get(name);
      highlight?.delete(range);
      if (!highlight?.size) registry?.delete(name);
    }
    this.#ranges = [];
    for (const el of this.#layers) el.remove();
    this.#layers = [];
  }
  paint(decorations: readonly Decoration[], current: Span | null) {
    this.clear();
    const drawn = decorations.filter((d) =>
      /^(find|review|remote|inactive)$/.test(d.kind)
    );
    if (!drawn.length) return;
    const near = this.#near();
    const win = this.#win;
    const registry = win.CSS?.highlights;
    const overlays = new Map<string, Edges[]>();
    const overlay = (name: string, boxes: Iterable<Edges>) => {
      const all = overlays.get(name) ?? [];
      overlays.set(name, all);
      for (const box of boxes) all.push(box);
    };
    const add = (name: string, range: Span) => {
      if (
        name === 'inactive' &&
        current &&
        isSame(ordered(current), ordered(range))
      ) {
        return;
      }
      const ranges = this.ranges(range, near);
      for (const r of ranges) {
        if (registry && !r.collapsed) {
          // The browser updates a live range at every change of the page. These last until the next draw only.
          const part = new win.StaticRange(r);
          const highlight = registry.get(name);
          if (highlight) highlight.add(part);
          else registry.set(name, new win.Highlight(part));
          this.#ranges.push([name, part]);
        } else overlay(name, r.getClientRects());
      }
    };
    for (const d of drawn) {
      const channel = ('highlight' in d && d.highlight) || d.kind;
      const sel = 'selection' in d ? d.selection : d;
      if ('range' in sel) add(channel, sel.range);
      else if ('ranges' in sel) {
        for (const range of sel.ranges) add(channel, range);
      } else {
        const isGrid = 'table' in sel;
        const keys = isGrid
          ? [sel.anchor, sel.focus]
          : 'keys' in sel
            ? sel.keys
            : [];
        const boxes = keys.flatMap(
          (key) => this.#draw.elementOf(key)?.getBoundingClientRect() ?? []
        );
        overlay(channel, isGrid && boxes.length ? [join(boxes)] : boxes);
      }
    }
    // An overlay on the page would make each later box cost a layout.
    const layers = [...overlays].map(
      ([name, boxes]) => [name, this.#seen(boxes)] as const
    );
    const { doc } = this.#draw;
    for (const [name, boxes] of layers) {
      for (const { left, top, width, height } of boxes) {
        const el = doc.createElement('div');
        el.setAttribute('data-highlight', name);
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText = `position:fixed;pointer-events:none;left:${left}px;top:${top}px;width:${Math.max(width, 1)}px;height:${height}px;background:var(--${name}-highlight,rgba(125,155,255,.32))`;
        doc.body.append(el);
        this.#layers.push(el);
      }
    }
  }
}

import type { NodeKey, Span } from '../../model';
import type { Decoration } from '../../view/types';
import { ordered, point, required } from './edit';
import type { Renderer } from './render';
import { firstNot } from './rows';
import { ancestors } from './viewport';

const owners = new WeakMap<Document, Map<string, Map<Paint, StaticRange[]>>>();

export function selection(host: HTMLElement) {
  const tree = host.getRootNode() as ShadowRoot & {
    getSelection?(): Selection | null;
  };
  return tree.getSelection?.() ?? host.ownerDocument.getSelection?.() ?? null;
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
  node.nodeType === 3 && offset && offset === node.nodeValue?.length ? -1 : 1;
export function hit(draw: Renderer, x: number, y: number) {
  const doc = draw.host.ownerDocument;
  const tree = draw.host.getRootNode() as ShadowRoot;
  const caret = doc.caretPositionFromPoint?.(
    x,
    y,
    tree.host ? { shadowRoots: [tree] } : {}
  );
  const webkit: { caretRangeFromPoint?(x: number, y: number): Range | null } =
    doc;
  const range = caret ? null : webkit.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (!node || !draw.host.contains(node)) return null;
  const offset = caret?.offset ?? range?.startOffset ?? 0;
  return draw.fromDOM(node, offset, sideOf(node, offset));
}

export class Paint {
  #layers: HTMLElement[] = [];
  readonly #names = new Set<string>();
  readonly #doc: Document;
  readonly #win: Window & typeof globalThis;
  readonly #draw: Renderer;
  constructor(draw: Renderer) {
    this.#draw = draw;
    this.#doc = draw.host.ownerDocument;
    this.#win = required(this.#doc.defaultView);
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
      const r = this.#doc.createRange();
      r.setStart(...a);
      r.setEnd(...b);
      if (!r.collapsed || anchor.pos === focus.pos) result.push(r);
    }
    return result;
  }
  #clip(box: DOMRectReadOnly, limits: DOMRectReadOnly[]) {
    let { left, right, top, bottom } = box;
    for (const limit of limits) {
      left = Math.max(left, limit.left);
      top = Math.max(top, limit.top);
      right = Math.min(right, limit.right);
      bottom = Math.min(bottom, limit.bottom);
    }
    return right >= left && bottom > top
      ? new this.#win.DOMRect(left, top, right - left, bottom - top)
      : null;
  }
  rects(range: Span) {
    const limits = ancestors(this.#draw.host).map((el) =>
      el.getBoundingClientRect()
    );
    return this.ranges(range)
      .flatMap((r) => [...r.getClientRects()])
      .map((b) => this.#clip(b, limits))
      .filter((b) => b !== null);
  }
  get #highlightWindow() {
    return this.#doc === globalThis.document && globalThis.CSS?.highlights
      ? globalThis
      : this.#win;
  }
  #publish(name: string, ranges: StaticRange[]) {
    let groups = owners.get(this.#doc);
    if (!groups) owners.set(this.#doc, (groups = new Map()));
    let byView = groups.get(name);
    if (!byView) groups.set(name, (byView = new Map()));
    if (ranges.length) byView.set(this, ranges);
    else byView.delete(this);
    const hw = this.#highlightWindow;
    const registry = hw.CSS.highlights;
    if (!byView.size) {
      groups.delete(name);
      registry?.delete(name);
    } else if (registry) {
      const highlight = new hw.Highlight();
      for (const batch of byView.values()) {
        for (const range of batch) highlight.add(range);
      }
      registry.set(name, highlight);
    }
  }
  /** The part of the document near the viewport. A view without a policy has rows far from it. */
  #near() {
    const { rows, spans, root, policy } = this.#draw.viewport;
    if (policy || !rows.length) return spans;
    const { top, bottom, height } = this.#draw.viewport.frame();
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
    const { start } = below(top - height);
    const { end } = below(bottom + height);
    return [{ anchor: point(start, root), focus: point(end, root, -1) }];
  }
  clear() {
    for (const name of this.#names) this.#publish(name, []);
    this.#names.clear();
    for (const el of this.#layers) el.remove();
    this.#layers = [];
  }
  paint(decorations: readonly Decoration[], current: Span | null) {
    this.clear();
    const drawn = decorations.filter(
      (
        d
      ): d is Extract<
        Decoration,
        { kind: 'find' | 'review' | 'remote' | 'inactive' }
      > => /^(find|review|remote|inactive)$/.test(d.kind)
    );
    if (!drawn.length) return;
    const near = this.#near();
    const groups = new Map<string, StaticRange[]>();
    const hw = this.#highlightWindow;
    const native = hw.CSS?.highlights && hw.Highlight;
    let limits: DOMRectReadOnly[] | undefined;
    const overlay = (rect: DOMRectReadOnly, name: string) => {
      limits ??= ancestors(this.#draw.host).map((el) =>
        el.getBoundingClientRect()
      );
      const box = this.#clip(rect, limits);
      if (!box) return;
      const el = this.#doc.createElement('div');
      el.setAttribute('data-highlight', name);
      el.setAttribute('aria-hidden', 'true');
      Object.assign(el.style, {
        position: 'fixed',
        pointerEvents: 'none',
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${Math.max(box.width, 1)}px`,
        height: `${box.height}px`,
        background: `var(--${name}-highlight, rgba(125,155,255,.32))`,
      });
      this.#doc.body.append(el);
      this.#layers.push(el);
    };
    const nodeBox = (key: NodeKey) =>
      this.#draw.slots.get(key)?.slot.host.getBoundingClientRect();
    const add = (name: string, range: Span) => {
      if (name === 'inactive' && current) {
        const a = ordered(current);
        const b = ordered(range);
        if (a.anchor.pos === b.anchor.pos && a.focus.pos === b.focus.pos) {
          return;
        }
      }
      const ranges = this.ranges(range, near);
      if (native && range.anchor.pos !== range.focus.pos) {
        const batch = groups.get(name) ?? [];
        // The browser updates a live range at every change of the page. These last until the next draw only.
        batch.push(...ranges.map((r) => new this.#win.StaticRange(r)));
        groups.set(name, batch);
      } else {
        for (const r of ranges) {
          for (const box of r.getClientRects()) overlay(box, name);
        }
      }
    };
    for (const d of drawn) {
      const channel = ('highlight' in d && d.highlight) || d.kind;
      if ('range' in d) add(channel, d.range);
      else {
        const sel = d.selection;
        if (sel.kind === 'text') add(channel, sel.range);
        else if (sel.kind === 'multi-range') {
          for (const range of sel.ranges) add(channel, range);
        } else if (sel.kind === 'grid') {
          const first = nodeBox(sel.anchor);
          const last = nodeBox(sel.focus);
          const a = first ?? last;
          const b = last ?? first;
          if (a && b) {
            const x = Math.min(a.left, b.left);
            const y = Math.min(a.top, b.top);
            overlay(
              new this.#win.DOMRect(
                x,
                y,
                Math.max(a.right, b.right) - x,
                Math.max(a.bottom, b.bottom) - y
              ),
              channel
            );
          }
        } else if (sel.kind === 'node') {
          for (const key of sel.keys) {
            const box = nodeBox(key);
            if (box) overlay(box, channel);
          }
        }
      }
    }
    for (const [name, ranges] of groups) {
      this.#publish(name, ranges);
      this.#names.add(name);
    }
  }
}

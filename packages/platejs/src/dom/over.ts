// What lies over or under the text of a view without being a part of it. The layer is in the host, so it scrolls, turns and
// grows with the text, in a shadow root too.
import type { OverItem } from '../core/facets';
import { isCollapsed } from '../core/read';
import type { Span } from '../core/types';
import type { MountedView } from '../kernel/view';
import { attributes, type Box } from '../kernel/view/parts';

/** Makes an element in a host, once something asks for it, that nobody reads, presses or prints. */
export function layerIn(host: HTMLElement) {
  const { ownerDocument: doc, style } = host;
  let layer: HTMLElement | undefined;
  let ruler: HTMLElement | undefined;
  /** What the host itself said before it had to hold the layer. */
  let position: string | undefined;
  const get = () => {
    if (layer) return layer;
    layer = doc.createElement('div');
    // The view skips an element with these three, and its own rows go in front of it.
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('contenteditable', 'false');
    layer.setAttribute('data-foreign-surface', 'over');
    // Its size says how much the elements around it enlarge what is in it.
    layer.style.cssText =
      'position:absolute;top:0;left:0;width:1px;height:1px;pointer-events:none;user-select:none';
    if (doc.defaultView?.getComputedStyle(host).position === 'static') {
      ({ position } = style);
      style.position = 'relative';
    }
    host.append(layer);
    const clip = layer.appendChild(doc.createElement('div'));
    clip.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    ruler = clip.appendChild(doc.createElement('div'));
    ruler.style.cssText = 'width:4096px;height:4096px';
    return layer;
  };
  return {
    holds: (node: Node) => layer?.contains(node),
    add: <K extends 'canvas' | 'div'>(name: K) =>
      get().appendChild(doc.createElement(name)),
    /** Turns places on the screen into ones in here. What is around can enlarge it more to one side than down. */
    place() {
      const { left: x0, top: y0 } = get().getBoundingClientRect();
      const own = (ruler as HTMLElement).getBoundingClientRect();
      const from = {
        left: x0,
        top: y0,
        width: own.width / 4096,
        height: own.height / 4096,
      };
      return ({ bottom, left, right, top }: Box) =>
        `position:absolute;left:${(left - from.left) / from.width}px;top:${(top - from.top) / from.height}px;width:${(right - left) / from.width}px;height:${(bottom - top) / from.height}px;`;
    },
    remove() {
      layer?.remove();
      if (position !== undefined) style.position = position;
    },
  };
}
export type Layer = ReturnType<typeof layerIn>;
/** Draws the items of a view. It reads them again at each call. */
export function overOf(
  viewOf: () => MountedView | undefined,
  layer: Layer,
  items: () => readonly OverItem[]
) {
  const bars: HTMLElement[] = [];
  return () => {
    const view = viewOf();
    if (!view) return;
    const all = items();
    const spansOf = ({ range, selection }: OverItem): readonly Span[] =>
      range
        ? [range]
        : 'ranges' in selection
          ? selection.ranges
          : 'range' in selection
            ? [selection.range]
            : [];
    // One read of the layout for all of them, and then the writes.
    const texts = all.length ? [...view.rectsBatch(all.flatMap(spansOf))] : [];
    const drawn = all.flatMap((item) => {
      const { selection } = item;
      const boxes: Array<readonly [shape: string, box: Box]> = spansOf(
        item
      ).flatMap((range) => {
        const rects = texts.shift() ?? [];
        const isCaret = isCollapsed(range);
        return rects
          .slice(0, isCaret ? 1 : undefined)
          .map((box) => [isCaret ? 'caret' : 'range', box] as const);
      });
      const keys =
        selection?.kind === 'grid'
          ? [selection.anchor, selection.focus]
          : selection?.kind === 'node'
            ? selection.keys
            : [];
      const cells: Box[] = keys.flatMap(
        (key) => view.elementOf(key)?.getBoundingClientRect() ?? []
      );
      const around =
        selection?.kind === 'grid' && cells.length
          ? [
              cells.reduce((a, b) => ({
                left: Math.min(a.left, b.left),
                top: Math.min(a.top, b.top),
                right: Math.max(a.right, b.right),
                bottom: Math.max(a.bottom, b.bottom),
              })),
            ]
          : cells;
      boxes.push(...around.map((box) => ['box', box] as const));
      return boxes.map(([shape, box]) => [item, shape, box] as const);
    });
    const place = drawn.length ? layer.place() : undefined;
    for (const [i, [{ attrs, color }, shape, box]] of drawn.entries()) {
      const bar = bars[i] ?? layer.add('div');
      bars[i] = bar;
      // It can have been one of somebody else.
      attributes(bar, { ...attrs, 'data-over': shape });
      bar.style.cssText = `${place?.(box)}background:${color ?? 'currentColor'};${shape === 'caret' ? 'width:2px' : 'opacity:.3'}`;
    }
    for (const bar of bars.splice(drawn.length)) bar.remove();
  };
}

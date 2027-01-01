// What lies over or under the text of a view without being a part of it. The layer is in the host, so it scrolls, turns and
// grows with the text, in a shadow root too.
import type { OverItem } from '../core/facets';
import type { MountedView } from '../kernel/view';
import { attributes, type Box } from '../kernel/view/parts';

/** Makes an element in a host, once something asks for it, that nobody reads, presses or prints. */
export function layerIn(host: HTMLElement) {
  const { ownerDocument: doc, style } = host;
  let layer: HTMLElement | undefined;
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
    return layer;
  };
  return {
    holds: (node: Node) => layer?.contains(node),
    add: <K extends 'canvas' | 'div'>(name: K) =>
      get().appendChild(doc.createElement(name)),
    /** Turns places on the screen into ones in here. What is around can enlarge it more to one side than down. */
    place() {
      const from = get().getBoundingClientRect();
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
    const boxOf = (key: Parameters<MountedView['elementOf']>[0]) =>
      view.elementOf(key)?.getBoundingClientRect() ?? [];
    const all = items();
    const spans = all.map(({ range, selection }) =>
      range
        ? [range]
        : selection.kind === 'text'
          ? [selection.range]
          : selection.kind === 'multi-range'
            ? selection.ranges
            : []
    );
    // One read of the layout for all of them, and then the writes.
    const texts = all.length ? [...view.rectsBatch(spans.flat())] : [];
    const drawn = all.flatMap((item, i) => {
      const { selection } = item;
      const boxes: Array<readonly [shape: string, box: Box]> = [];
      for (const { anchor, focus } of spans[i] ?? []) {
        const isCaret = anchor.pos === focus.pos;
        for (const box of (texts.shift() ?? []).slice(
          0,
          isCaret ? 1 : undefined
        )) {
          boxes.push([isCaret ? 'caret' : 'range', box]);
        }
      }
      if (selection?.kind === 'node') {
        for (const box of selection.keys.flatMap(boxOf)) {
          boxes.push(['box', box]);
        }
      }
      const cells =
        selection?.kind === 'grid'
          ? [selection.anchor, selection.focus].flatMap(boxOf)
          : [];
      if (cells.length) {
        const edges = (side: keyof Box) => cells.map((box) => box[side]);
        boxes.push([
          'box',
          {
            left: Math.min(...edges('left')),
            top: Math.min(...edges('top')),
            right: Math.max(...edges('right')),
            bottom: Math.max(...edges('bottom')),
          },
        ]);
      }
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

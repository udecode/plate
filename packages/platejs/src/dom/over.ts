// What lies over or under the text of a view without being a part of it. The layer is in the host, so it scrolls, turns and
// grows with the text, in a shadow root too.
import type { Editor } from '../core/editor';
import type { OverItem } from '../core/facets';
import { ends, isCollapsed, point, rangeOf } from '../core/read';
import type { Span } from '../core/types';
import type { MountedView, PageRow } from '../kernel/view';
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
    layer.ariaHidden = 'true';
    layer.contentEditable = 'false';
    layer.dataset.foreignSurface = 'over';
    layer.style.cssText =
      'position:absolute;inset:0;pointer-events:none;user-select:none';
    if (getComputedStyle(host).position === 'static') {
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
      const el = get();
      const own = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      const width = own.width / Number.parseFloat(css.width);
      const height = own.height / Number.parseFloat(css.height);
      return ({ bottom, left, right, top }: Box) =>
        `position:absolute;left:${(left - own.left) / width}px;top:${(top - own.top) / height}px;width:${(right - left) / width}px;height:${(bottom - top) / height}px;`;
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
  editor: Editor,
  viewOf: () => MountedView | undefined,
  layer: Layer,
  items: () => readonly OverItem[],
  /** The block that an input method writes in. */
  composing: () => PageRow | undefined
) {
  const bars: HTMLElement[] = [];
  /** Measures a range that starts or ends in that block. The document gets the new letters only when they are done. */
  let measure: ((range: Span) => Iterable<Box> | undefined) | undefined;
  const follow = (view: MountedView, { lines }: PageRow): typeof measure => {
    const { doc, selection } = editor.state;
    const over = rangeOf(selection);
    if (!over) return undefined;
    const { from, root, to } = ends(over);
    const texts = lines
      .flatMap((line) => line.leaves)
      .map((leaf) => [leaf, leaf.node.length] as const);
    return (range) => {
      const own = new Range();
      const sides = ends(range);
      let isIn = false;
      const set = (isEnd: boolean, pos: number) => {
        const at = point(pos, sides.root, isEnd ? -1 : 1);
        // The block does not show what others write there meanwhile.
        const then = doc.locate(editor.state.doc.anchor(at)).pieces[0]?.anchor;
        const text =
          then?.root === root &&
          texts[isEnd ? 'find' : 'findLast'](
            ([leaf]) => leaf.start <= then.pos && then.pos <= leaf.end
          );
        let place = view.toDOM(at);
        if (then && text) {
          const [{ node, start }, size] = text;
          // What is behind the new letters moved along with them. A range that only touches them does not get them.
          const now = (isEnd ? then.pos > to : then.pos >= from)
            ? Math.max(then.pos, to) + node.length - size
            : Math.min(then.pos, from);
          place = [node, Math.max(0, Math.min(now - start, node.length))];
          isIn = true;
        }
        if (place) own[isEnd ? 'setEnd' : 'setStart'](...place);
        return !!place;
      };
      return set(false, sides.from) && set(true, sides.to) && isIn
        ? own.getClientRects()
        : undefined;
    };
  };
  return () => {
    const view = viewOf();
    if (!view) return;
    const row = composing();
    measure = row && (measure ?? follow(view, row));
    const all = items().map(
      (item) =>
        [
          item,
          item.selection?.kind === 'multi-range'
            ? item.selection.ranges
            : [item.range ?? rangeOf(item.selection) ?? []].flat(),
        ] as const
    );
    // One read of the layout for all of them, and then the writes.
    const texts = all.length
      ? [...view.rectsBatch(all.flatMap(([, own]) => own))]
      : [];
    const drawn: Array<readonly [item: OverItem, shape: string, box: Box]> = [];
    for (const [item, own] of all) {
      for (const range of own) {
        const boxes = texts.shift() ?? [];
        const isCaret = isCollapsed(range);
        for (const box of measure?.(range) ?? boxes) {
          drawn.push([item, isCaret ? 'caret' : 'range', box]);
          if (isCaret) break;
        }
      }
      const { selection } = item;
      const isGrid = selection?.kind === 'grid';
      const cells: Box[] = (
        isGrid
          ? [selection.anchor, selection.focus]
          : selection?.kind === 'node'
            ? selection.keys
            : []
      ).flatMap((key) => view.elementOf(key)?.getBoundingClientRect() ?? []);
      for (const box of isGrid && cells.length
        ? [
            cells.reduce((a, b) => ({
              left: Math.min(a.left, b.left),
              right: Math.max(a.right, b.right),
              top: Math.min(a.top, b.top),
              bottom: Math.max(a.bottom, b.bottom),
            })),
          ]
        : cells) {
        drawn.push([item, 'box', box]);
      }
    }
    for (const bar of bars.splice(drawn.length)) bar.remove();
    if (!drawn.length) return;
    const place = layer.place();
    drawn.forEach(([{ attrs, color }, shape, box], i) => {
      const bar = bars[i] ?? layer.add('div');
      bars[i] = bar;
      // It can have been one of somebody else.
      attributes(bar, { ...attrs, 'data-over': shape });
      bar.style.cssText = `${place(box)}background:${color ?? 'currentColor'};${shape === 'caret' ? 'width:2px' : 'opacity:.3'}`;
    });
  };
}

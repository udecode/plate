// Which annotations are at a place in a view, and under the pointer. Nothing in a view loads this.
import type { AnnotationHit, HighlightChannel } from '../core/facets';
import { CHANNELS } from '../core/lanes';
import { isInline, span } from '../core/read';
import type { Point } from '../core/types';
import { drivers } from './decorate';
import type { Mounted } from './focus';

/** What is at a place on the screen. */
export interface HitResult {
  readonly point: Point;
  /** The topmost first. */
  readonly annotations: readonly AnnotationHit[];
}
/** A place in a line is at most this many letters from the ones that a caret there can belong to, whichever way they go. */
const NEAR = 300;

function find(
  mounted: Mounted,
  { pos, root }: Point,
  slack: number,
  channels: readonly HighlightChannel[] = CHANNELS
): readonly AnnotationHit[] {
  const driver = drivers.get(mounted);
  if (!driver) return [];
  const { state } = driver;
  const { doc } = state;
  const chain = doc
    .resolve({ pos, assoc: 1, ...(root !== undefined && { root }) })
    .flatMap(({ key }) => {
      const node = doc.node(key);
      return node && !isInline(state, node.value) ? { key, ...node } : [];
    });
  const block = chain.at(-1);
  if (!block) return [];
  const base = block.at.pos + 1;
  return driver
    .lights(block.value, block.key, chain.at(-2)?.value)
    .filter(
      ({ channel, from, to }) =>
        channels.includes(channel) &&
        from - slack <= pos - base &&
        pos - base <= to + slack
    )
    .sort(
      (a, b) =>
        CHANNELS.indexOf(b.channel) - CHANNELS.indexOf(a.channel) ||
        a.to - a.from - (b.to - b.from)
    )
    .flatMap(({ channel, from, key, source, to }) =>
      key === undefined
        ? []
        : { source, key, channel, range: span(base + from, base + to, root) }
    );
}
/** What is highlighted at a place in the document, the topmost first. */
export const annotationsAt = (mounted: Mounted, at: Point) =>
  find(mounted, at, 0);
/** What is at a place on the screen. A place beside the text of a comment is not on that comment. */
export function hitTest(
  mounted: Mounted,
  x: number,
  y: number,
  channels?: readonly HighlightChannel[]
): HitResult | null {
  const { view } = mounted;
  const point = view.hit(x, y);
  if (!point) return null;
  const all = find(mounted, point, NEAR, channels);
  const boxes = view.rectsBatch(all.map(({ range }) => range));
  const annotations = all.filter((_, i) =>
    boxes[i]?.some(
      ({ bottom, left, right, top }) =>
        left <= x && x < right && top <= y && y < bottom
    )
  );
  return { point, annotations };
}
/** Hears which annotations the pointer is on, once a frame at most and only when that changes. */
export function observeAnnotationHover(
  mounted: Mounted,
  hear: (hit: HitResult | null) => void,
  channels?: readonly HighlightChannel[]
) {
  const { host } = mounted;
  const win = host.ownerDocument.defaultView as Window;
  const life = new AbortController();
  let at: readonly [x: number, y: number] | null = null;
  let frame = 0;
  let before = 'null';
  const look = () => {
    frame = 0;
    const hit = at && hitTest(mounted, ...at, channels);
    const found = hit?.annotations.length ? hit : null;
    const name = JSON.stringify(
      found && found.annotations.map(({ key, source }) => [source, key])
    );
    if (name === before) return;
    before = name;
    hear(found);
  };
  const later = (next: typeof at) => {
    at = next;
    frame ||= win.requestAnimationFrame?.(look) ?? 0;
  };
  host.addEventListener(
    'pointermove',
    ({ clientX, clientY }) => later([clientX, clientY]),
    life
  );
  host.addEventListener('pointerleave', () => later(null), life);
  return () => {
    life.abort();
    win.cancelAnimationFrame?.(frame);
  };
}

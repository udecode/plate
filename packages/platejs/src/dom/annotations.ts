// Which annotations are in a view: under the pointer, at the caret and next to it. Nothing in a view loads this.
import { countsOf, entriesIn, hitsNear, nameOf } from '../core/annotations';
import type {
  AnnotationEntry,
  AnnotationHit,
  HighlightChannel,
} from '../core/facets';
import { rangeOf } from '../core/read';
import { revealTarget } from '../core/reveal';
import type { Point } from '../core/types';
import { select } from '../core/verbs';
import { drivers } from './decorate';
import type { Mounted } from './focus';
import { speakFrom } from './live';

/** What is at a place on the screen. */
export interface HitResult {
  readonly point: Point;
  /** The topmost first. */
  readonly annotations: readonly AnnotationHit[];
}
/** A place in a line is at most this many letters from the ones that a caret there can belong to, whichever way they go. */
const NEAR = 300;
const find = (
  mounted: Mounted,
  at: Point,
  slack: number,
  channels?: readonly HighlightChannel[]
) => {
  const driver = drivers.get(mounted)?.driver;
  return driver ? hitsNear(driver, at, slack, channels) : [];
};
/** What is highlighted at a place in the document, the topmost first. */
export const annotationsAt = (
  mounted: Mounted,
  at: Point,
  channels?: readonly HighlightChannel[]
) => find(mounted, at, 0, channels);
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
/**
 * Hears which annotations the pointer is on, once a frame at most and only when that changes. A pointer that rests comes to
 * others when the text moves under it.
 */
export function observeAnnotationHover(
  mounted: Mounted,
  hear: (hit: HitResult | null) => void,
  channels?: readonly HighlightChannel[]
) {
  const { host, view } = mounted;
  const win = host.ownerDocument.defaultView as Window;
  const life = new AbortController();
  let at: readonly [x: number, y: number] | null = null;
  let frame = 0;
  let before = '';
  const look = () => {
    frame = 0;
    const hit = at && hitTest(mounted, ...at, channels);
    const found = hit?.annotations.length ? hit : null;
    const name = found?.annotations.map(nameOf).join(',') ?? '';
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
  const stop = view.subscribe(() => at && later(at));
  return () => {
    stop();
    life.abort();
    win.cancelAnimationFrame?.(frame);
  };
}

/**
 * All annotations of a view in the order of the document, also those that are not on the page. One over several blocks is
 * there once. It reads the whole document, so call it when somebody asks and not on each change.
 */
export function listAnnotations(
  mounted: Mounted,
  channels?: readonly HighlightChannel[]
): readonly AnnotationEntry[] {
  const driver = drivers.get(mounted)?.driver;
  return driver ? entriesIn(driver, mounted.root, channels) : [];
}
const visited =
  /*#__PURE__*/
  new WeakMap<Mounted, string>();
/**
 * Selects the start of the next annotation after the caret, or of the one before it, opens what hides it and scrolls there.
 * After the last one comes the first. The focus stays where it is. Null when there is none.
 */
export function nextAnnotation(
  mounted: Mounted,
  delta: -1 | 1,
  channels?: readonly HighlightChannel[]
): AnnotationEntry | null {
  const { editor, root, scope, view } = mounted;
  // The caret can have moved in the browser only.
  view.flush();
  const all = listAnnotations(mounted, channels);
  const caret = rangeOf(editor.selection)?.focus;
  const pos = caret && caret.root === root ? caret.pos : Number.NaN;
  const startOf = ({ range }: AnnotationHit) => range.anchor.pos;
  const order = delta > 0 ? all : [...all].reverse();
  // Several can start at one place, so the caret alone does not say which of them was the last one.
  const last = visited.get(mounted);
  const here = order.findIndex(
    (each) => startOf(each) === pos && nameOf(each) === last
  );
  const entry =
    here === -1
      ? (order.find((each) => (startOf(each) - pos) * delta > 0) ?? order[0])
      : order[(here + 1) % order.length];
  if (!entry) return null;
  visited.set(mounted, nameOf(entry));
  const { anchor } = entry.range;
  // Text in a closed fold is not on the page, so no browser could put the caret there.
  revealTarget(editor, entry.range, scope);
  editor.update((tx) => select(tx, anchor), { save: false });
  void view.reveal(anchor);
  return entry;
}

/** How `announceAnnotations` speaks. */
export interface AnnounceAnnotationsOptions {
  /** What to speak of. All annotations when omitted. */
  readonly channels?: readonly HighlightChannel[] | undefined;
  /** Writes the message for what is at the caret, the topmost first. A count of each kind when it is missing or returns nothing. */
  readonly describe?:
    | ((hits: readonly AnnotationHit[]) => string | null | undefined)
    | undefined;
  /** Milliseconds that the caret rests before a message. 200 when omitted. */
  readonly wait?: number | undefined;
}
/**
 * Tells a screen reader when the caret comes to an annotation, since no browser tells it of a highlight. It says nothing
 * while the caret stays on the same ones or leaves them, or while the editor has no focus. The result stops it.
 */
export function announceAnnotations(
  mounted: Mounted,
  { channels, describe, wait = 200 }: AnnounceAnnotationsOptions = {}
): () => void {
  const { editor, host, root } = mounted;
  let told: readonly string[] = [];
  return speakFrom(host, editor, wait, (isHeard) => {
    if (!isHeard) return null;
    const caret = rangeOf(editor.selection)?.focus;
    const hits =
      caret && caret.root === root
        ? annotationsAt(mounted, caret, channels)
        : [];
    const names = hits.map(nameOf).sort();
    if (names.join(',') === told.join(',')) return null;
    const isNew = names.some((name) => !told.includes(name));
    told = names;
    return isNew ? (describe?.(hits) ?? countsOf(hits)) : '';
  });
}

/** Whether a view draws its highlights as elements. */
export const isReviewAccessibilityMode = (mounted: Mounted): boolean =>
  !!drivers.get(mounted)?.own.reviewAccessibilityMode;
/**
 * Draws the highlights of a view as elements from now on, which every screen reader tells, or as colors of the browser
 * again. An app can offer it as a setting, since a long review costs the page many elements.
 */
export function setReviewAccessibilityMode(
  mounted: Mounted,
  enabled: boolean
): void {
  const shown = drivers.get(mounted);
  if (!shown || isReviewAccessibilityMode(mounted) === enabled) return;
  shown.own.reviewAccessibilityMode = enabled;
  shown.refresh(null);
  shown.painter.update();
}

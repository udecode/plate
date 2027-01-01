import { InkPlugin } from '..';
import { type Editor, getPluginViewStore } from '../../core';
import { onPaperCopy } from '../../dom/paper-copy';
import {
  boundsOf,
  clamp,
  distanceToRect,
  distanceToSegment,
  type InkRect,
  type InkXY,
  intersect,
  isEmpty,
  isInside,
  isWithin,
  rectOf,
  segmentGap,
  shifted,
} from '../lib/inkGeometry.internal';
import {
  inkBrushOpacity,
  inkLines,
  inkPath,
  isInkHighlighter,
} from '../lib/inkPen.internal';
import { type InkPlacement, placeMark } from '../lib/inkReflow.internal';
import {
  copiesOf,
  findBlock,
  inkMarks,
  inkShownMarks,
} from '../lib/inkStore.internal';
import type { InkBox, InkBrush, InkMark, InkSample } from '../types';
import {
  blockBox,
  clippedTo,
  clipsOf,
  findPageBlock,
  frameOf,
  type InkClip,
  type InkFrame,
  type InkHost,
  type InkMeasured,
  type InkPageBlock,
  listen,
  marginEdges,
  measureBlock,
  pageAreas,
} from './inkPage.internal';

const perStroke = <T>(
  make: (samples: readonly InkSample[], brush: InkBrush) => T
) => {
  const known = new WeakMap<
    readonly InkSample[],
    Readonly<{ brush: InkBrush; made: T }>
  >();
  return (item: InkPlaced): readonly T[] =>
    strokesOf(item).map((samples) => {
      const { brush } = item.mark;
      const last = known.get(samples);
      if (last?.brush === brush) return last.made;
      const made = make(samples, brush);
      known.set(samples, { brush, made });
      return made;
    });
};
const pathsOf =
  /*#__PURE__*/
  perStroke(inkPath);
const linesOf =
  /*#__PURE__*/
  perStroke(inkLines);
export const isShown = ({ clips }: InkPlaced, at: InkXY) =>
  clips?.some((clip) => distanceToRect(at, clip) === 0) ?? true;
export const touches = (
  item: InkPlaced,
  a: InkXY,
  b: InkXY,
  reach: number
): boolean => {
  const { height, left, top, width } = placedBounds(item);
  const far = Math.hypot(width, height) / 2 + reach;
  const middle: InkXY = [left + width / 2, top + height / 2];
  if (!isShown(item, b) || distanceToSegment(middle, a, b) > far) return false;
  const from: InkXY = [a[0] - item.dx, a[1] - item.dy];
  const to: InkXY = [b[0] - item.dx, b[1] - item.dy];
  return linesOf(item)
    .flat()
    .some((line) =>
      line.some(([x, y, radius], index) => {
        const [nextX, nextY, nextRadius] = line[index + 1] ?? line[index];
        return (
          segmentGap(from, to, [x, y], [nextX, nextY]) <=
          reach + Math.max(radius, nextRadius)
        );
      })
    );
};
export const markAt = (
  items: readonly InkPlaced[],
  at: InkXY,
  reach: number
): InkPlaced | undefined =>
  items.findLast((item) => touches(item, at, at, reach));
export const isLassoed = (item: InkPlaced, loop: readonly InkXY[]) => {
  let inside = 0;
  let all = 0;
  for (const samples of strokesOf(item)) {
    for (const [index, [x, y]] of samples.entries()) {
      const [nextX, nextY] = samples[index + 1] ?? samples[index];
      const at: InkXY = [(x + nextX) / 2 + item.dx, (y + nextY) / 2 + item.dy];
      // A dot has no length, and still counts.
      const length = Math.hypot(nextX - x, nextY - y) + 1e-6;
      if (!isShown(item, at)) continue;
      all += length;
      if (isInside(loop, at)) inside += length;
    }
  }
  return inside > all / 2;
};
type Attributes = Readonly<
  Record<string, boolean | number | string | null | undefined>
>;
export const setAttributes = (element: Element, attributes: Attributes) => {
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined) element.removeAttribute(name);
    else if (element.getAttribute(name) !== String(value)) {
      element.setAttribute(name, String(value));
    }
  }
};
export const svgElement = <K extends keyof SVGElementTagNameMap>(
  parent: Element,
  tag: K,
  attributes: Attributes = {}
): SVGElementTagNameMap[K] => {
  const element = parent.ownerDocument.createElementNS(
    'http://www.w3.org/2000/svg',
    tag
  );
  setAttributes(element, attributes);
  parent.append(element);
  return element;
};
export const drawStroke = (
  path: SVGPathElement,
  samples: readonly InkSample[],
  brush: InkBrush
) =>
  setAttributes(path, {
    d: inkPath(samples, brush),
    fill: brush.color,
    opacity: inkBrushOpacity(brush),
  });
type InkLook = Readonly<{
  drag: Readonly<{ dx: number; dy: number; ids: ReadonlySet<string> }> | null;
  erasing: ReadonlySet<string>;
  isDim: boolean;
  picked: readonly string[];
}>;
type Painted = {
  clip?: Readonly<{ group: SVGGElement; shape: Element }>;
  readonly path: SVGPathElement;
};
let clipCount = 0;
export const createInkPainter = (
  highlights: SVGGElement,
  strokes: SVGGElement
) => {
  const paints = new Map<string, Painted>();
  let items: readonly InkPlaced[] = [];
  let look: InkLook = {
    drag: null,
    erasing: new Set(),
    isDim: false,
    picked: [],
  };
  const setClip = (
    paint: Painted,
    layer: Element,
    clips?: readonly InkRect[]
  ) => {
    if (!clips) {
      paint.clip?.group.remove();
      paint.clip = undefined;
      return paint.path;
    }
    if (!paint.clip) {
      const id = `ink-clip-${(clipCount += 1)}`;
      const group = svgElement(layer, 'g', {
        'clip-path': `url(#${id})`,
        'data-ink-clip': '',
      });
      const shape = svgElement(svgElement(group, 'clipPath', { id }), 'path');
      paint.clip = { group, shape };
    }
    const { group, shape } = paint.clip;
    // SVG has no endless side.
    const near = (edge: number) => clamp(edge, -1e6, 1e6);
    setAttributes(shape, {
      d: clips
        .map(
          ({ bottom, left, right, top }) =>
            `M${near(left)} ${near(top)}H${near(right)}V${near(bottom)}H${near(left)}z`
        )
        .join(''),
    });
    if (paint.path.parentNode !== group) group.append(paint.path);
    return group;
  };
  const paint = () => {
    const seen = new Set<string>();
    const ends = new Map<Element, Element>();
    const { drag, erasing, isDim, picked } = look;
    for (const item of items) {
      const { brush, id } = item.mark;
      const moved = drag?.ids.has(id) ? drag : null;
      const isErasing = erasing.has(id);
      const isPicked = picked.includes(id);
      const layer = isInkHighlighter(brush) ? highlights : strokes;
      const own = paints.get(id) ?? { path: svgElement(layer, 'path') };
      seen.add(id);
      paints.set(id, own);
      setAttributes(own.path, {
        d: pathsOf(item).join(''),
        'data-ink-digitized': item.digitized,
        'data-ink-drifted': item.drifted,
        'data-ink-erasing': isErasing || null,
        'data-ink-mark': id,
        'data-picked': isPicked || null,
        fill: brush.color,
        opacity:
          inkBrushOpacity(brush) *
          (item.digitized && isDim ? 0.3 : 1) *
          (item.drifted ? 0.35 : 1) *
          (isErasing ? 0.25 : 1),
        stroke: isPicked ? brush.color : null,
        'stroke-linejoin': isPicked ? 'round' : null,
        'stroke-opacity': isPicked ? 0.35 : null,
        'stroke-width': isPicked ? brush.size * 2 : null,
        transform: `translate(${item.dx + (moved?.dx ?? 0)} ${item.dy + (moved?.dy ?? 0)})`,
      });
      // A mark that is dragged leaves the block that cuts it off.
      const child = setClip(own, layer, moved ? undefined : item.clips);
      // Later marks are painted over earlier ones.
      const last = ends.get(layer);
      const place = last ? last.nextSibling : layer.firstChild;
      if (place !== child && last) last.after(child);
      else if (place !== child) layer.prepend(child);
      ends.set(layer, child);
    }
    for (const [id, { clip, path }] of paints) {
      if (seen.has(id)) continue;
      path.remove();
      clip?.group.remove();
      paints.delete(id);
    }
  };
  return {
    flash: (boxes: readonly InkBox[]) => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const group = svgElement(highlights, 'g', {
        'data-ink-anchor-flash': '',
        fill: 'var(--ink-anchor-flash,#3b82f6)',
        'fill-opacity': 0.16,
      });
      for (const { height, left: x, top: y, width } of boxes) {
        svgElement(group, 'rect', { height, rx: 3, width, x, y });
      }
      group.animate([{ opacity: 1 }, { opacity: 0 }], 250).onfinish = () =>
        group.remove();
    },
    paint: (next: readonly InkPlaced[]) => {
      items = next;
      paint();
    },
    setLook: (patch: Partial<InkLook>) => {
      look = { ...look, ...patch };
      paint();
    },
  };
};
export type InkPainter = ReturnType<typeof createInkPainter>;
export type InkPlaced = InkPlacement &
  Readonly<{ clips?: readonly InkRect[]; digitized?: true; mark: InkMark }>;
export const strokesOf = ({
  mark,
  strokes,
}: InkPlaced): ReadonlyArray<readonly InkSample[]> => strokes ?? [mark.samples];
const bounds = new WeakMap<object, InkRect>();
export const placedBounds = (item: InkPlaced): InkRect => {
  const key: object = item.strokes ?? item.mark.samples;
  const known =
    bounds.get(key) ?? boundsOf(strokesOf(item), item.mark.brush.size / 2);
  bounds.set(key, known);
  return shifted(known, item.dx, item.dy);
};

/** Below a layout unit of every browser, and above what adding floats loses. */
const isNear = (a: number, b: number) => a === b || Math.abs(a - b) <= 0.01;
export const isSameBox = (a: InkBox, b: InkBox) =>
  isNear(a.left, b.left) &&
  isNear(a.top, b.top) &&
  isNear(a.width, b.width) &&
  isNear(a.height, b.height);
type Known = {
  block: InkPageBlock;
  box: InkRect;
  clips?: readonly InkClip[];
  doc: Editor['doc'];
  live?: InkMeasured | null;
};
type LaidOut = Readonly<{
  from: readonly unknown[];
  placement: InkPlacement | null;
}>;
const SHOWN = ['mark', 'strokes', 'drifted', 'digitized'] as const;
const STEPS = Array.from({ length: 21 }, (_, step) => step / 20);
type Watch = {
  readonly at: InkRect;
  isMoved: boolean;
  readonly stop: () => void;
};
type Resized = (entries: readonly ResizeObserverEntry[]) => void;
type Sizes = Readonly<{ listeners: Set<Resized>; observer: ResizeObserver }>;
const sizesOf = new WeakMap<Window, Sizes>();

/** One observer serves a window. It tells of another size before that is painted. */
const watchSizes = (view: Window & typeof globalThis): Sizes => {
  const listeners = new Set<Resized>();
  const sizes = sizesOf.get(view) ?? {
    listeners,
    observer: new view.ResizeObserver((entries) => {
      for (const listener of listeners) listener(entries);
    }),
  };
  sizesOf.set(view, sizes);
  return sizes;
};

const boxWithin = (root: Element, element: Element) => {
  const { left, top } = root.getBoundingClientRect();
  return shifted(rectOf(element.getBoundingClientRect()), -left, -top);
};

/**
 * Tells once an element moves inside `root`: the observed part of the root is
 * exactly the element, so any move takes some of it out of view.
 */
const watchPlace = (
  element: Element,
  root: Element,
  onMove: () => void
): Watch => {
  const { height, width } = root.getBoundingClientRect();
  const at = boxWithin(root, element);
  const insets = [at.top, width - at.right, height - at.bottom, at.left];
  const watch = { at, isMoved: false, stop: () => observer.disconnect() };
  const observer = new IntersectionObserver(
    () => {
      if (watch.isMoved || isSameBox(at, boxWithin(root, element))) return;
      watch.isMoved = true;
      onMove();
    },
    {
      root,
      rootMargin: insets.map((inset) => `${-Math.floor(inset)}px`).join(' '),
      threshold: STEPS,
    }
  );
  observer.observe(element);
  return watch;
};

/**
 * Keeps every mark near the screen where its words are. All that can move
 * words asks for one pass before the next paint, and a pass only measures
 * blocks again that changed.
 */
export const createInkPlacer = (
  host: InkHost,
  onPlaced: (items: readonly InkPlaced[]) => void,
  onLayout: () => void
) => {
  const { editor, layer, mounted } = host;
  const { host: editable } = mounted;
  const page = layer.ownerDocument;
  const sizes = page.defaultView && watchSizes(page.defaultView);
  const store = getPluginViewStore(editor, InkPlugin);
  const blocks = new Map<string, Known>();
  const watches = new Map<Element, Watch>();
  let onScreen = { bottom: 0, top: 0 };
  let laidOut = new Map<string, LaidOut>();
  let placed: readonly InkPlaced[] = [];
  let scale = 1;
  let frameId: number | undefined;
  let isMoved = true;
  // What was asked for before can still come when nothing is there to place.
  let isDisposed = false;
  const find = (id: string, frame: InkFrame): Known | null => {
    const block = findPageBlock(host, id);
    return block && { block, box: blockBox(block, frame), doc: editor.doc };
  };
  /** Where a block is now, which is all that is asked of one far from the screen. */
  const readBox = (id: string, frame: InkFrame): Known | null => {
    const known = blocks.get(id);
    if (!known?.block.element.isConnected) return find(id, frame);
    if (!isMoved) return known;
    const box = blockBox(known.block, frame);
    const isSame =
      isNear(box.width, known.box.width) &&
      isNear(box.height, known.box.height);
    return {
      ...known,
      box,
      ...(!isSame && { clips: undefined, live: undefined }),
    };
  };
  const readBlock = (id: string, known: Known, frame: InkFrame) => {
    const { doc } = editor;
    if (known.doc === doc) return known;
    const found = findBlock(editor, id);
    return found?.node === known.block.node
      ? { ...known, block: { ...known.block, ...found }, doc }
      : find(id, frame);
  };
  /** Lays a mark out, unless its blocks only moved up or down since the last time. */
  const layOut = (mark: InkMark, held: readonly Known[], frame: InkFrame) => {
    const { top } = held[0].box;
    const own = held.map(({ block }) => block);
    const { left, right } = marginEdges(host, frame, own);
    const live = held.map((known) => {
      known.live ??= measureBlock(host, known.block, frame);
      return known.live && { ...known.live, box: shifted(known.box, 0, -top) };
    });
    const from = [
      mark,
      left,
      right,
      ...held.map((known) => known.live),
      ...live.flatMap((each) => each && [each.box.left, each.box.top]),
    ];
    const last = laidOut.get(mark.id);
    const isSame = last?.from.every(
      (value, index) =>
        value === from[index] ||
        (typeof value === 'number' && isNear(value, Number(from[index])))
    );
    if (last && isSame) return last;
    const copies = copiesOf(mark);
    return {
      from,
      placement: placeMark({ copies, layer: { left, right }, live, mark }),
    };
  };
  const clipsAt = (
    own: InkRect,
    held: readonly Known[],
    areas: readonly InkRect[],
    frame: InkFrame
  ) => {
    const [first, ...others] = held.map(
      (known) => (known.clips ??= clipsOf(host, known.block))
    );
    const shared = first.filter(({ element }) =>
      others.every((clips) => clips.some((clip) => clip.element === element))
    );
    const isFree = shared.length === 0;
    if (isFree && areas.some((area) => isWithin(own, area))) return undefined;
    const clip = clippedTo(frame, shared);
    return areas
      .map((area) => intersect(area, clip))
      .filter((area) => !isEmpty(intersect(area, own)));
  };
  const place = (isWhole: boolean): readonly InkPlaced[] => {
    const { digitizedMode, hidden, hiddenAuthors } = store.get();
    const frame = frameOf(layer);
    const height = (page.defaultView?.innerHeight ?? 0) / frame.scaleY;
    const top = -frame.top / frame.scaleY;
    onScreen = { bottom: top + height, top };
    const [low, high] = [top - height, top + 2 * height];
    const read = new Map<string, Known | null>();
    const open = new Set(inkShownMarks(editor));
    const areas = pageAreas(host, frame);
    const next = new Map<string, LaidOut>();
    if (frame.scaleX !== scale) blocks.clear();
    scale = frame.scaleX;
    const items = inkMarks(editor).flatMap((mark): readonly InkPlaced[] => {
      const isOpen = open.has(mark);
      const isHidden =
        hidden ||
        hiddenAuthors.includes(mark.author) ||
        (!isOpen && digitizedMode === 'hide');
      if (isHidden) return [];
      const ids = copiesOf(mark).map(({ block }) => block);
      const boxes = ids.flatMap((id) => {
        if (!read.has(id)) read.set(id, readBox(id, frame));
        return read.get(id)?.box ?? [];
      });
      if (boxes.length < ids.length) return [];
      const dy = boxes[0].top - mark.blocks[0].top;
      const isFar = [placedBounds({ dx: 0, dy, mark }), ...boxes].every(
        (box) => box.bottom < low || box.top > high
      );
      if (isFar && !isWhole) return [];
      const held = ids.flatMap((id) => {
        const known = read.get(id);
        const now = known ? readBlock(id, known, frame) : null;
        read.set(id, now);
        return now ?? [];
      });
      if (held.length < ids.length) return [];
      const known = layOut(mark, held, frame);
      if (!known.placement) return [];
      next.set(mark.id, known);
      const item = {
        ...known.placement,
        dy: known.placement.dy + held[0].box.top,
        mark,
        ...(!isOpen && { digitized: true as const }),
      };
      const clips = clipsAt(placedBounds(item), held, areas, frame);
      return clips?.length === 0 ? [] : [clips ? { ...item, clips } : item];
    });
    blocks.clear();
    for (const [id, known] of read) if (known) blocks.set(id, known);
    laidOut = next;
    isMoved = false;
    return items;
  };
  const isSameItem = (a: InkPlaced, b: InkPlaced) =>
    SHOWN.every((key) => a[key] === b[key]) &&
    isNear(a.dx, b.dx) &&
    isNear(a.dy, b.dy) &&
    a.clips?.length === b.clips?.length &&
    (a.clips ?? []).every((clip, at) => isSameBox(clip, b.clips?.[at] ?? clip));
  const show = (items: readonly InkPlaced[]) => {
    const isSame =
      items.length === placed.length &&
      items.every((item, at) => isSameItem(item, placed[at]));
    if (isSame) return;
    placed = items;
    onPlaced(items);
  };
  /** Asks for a pass. What scrolls the whole layer moves no block inside of it. */
  const request = () => {
    if (isDisposed) return;
    onLayout();
    if (placed.length === 0 && inkMarks(editor).length === 0) return;
    frameId ??= requestAnimationFrame(() => pass(false));
  };
  const schedule = () => {
    isMoved = true;
    request();
  };
  const forget = (within?: Node) => {
    for (const known of blocks.values()) {
      if (within && !known.block.element.contains(within)) continue;
      known.clips = undefined;
      known.live = undefined;
    }
    schedule();
  };
  const onResize: Resized = (entries) => {
    const own = entries.filter(({ target }) => watches.has(target));
    if (own.length === 0) return;
    // The layer covers all of an Editable that is higher than what it scrolls in.
    layer.style.minHeight = `${editable.offsetTop + editable.offsetHeight}px`;
    // An element is also reported when it is first watched, with the size that was just read.
    const isResized = own.some(({ target }) => {
      const { height, width } = target.getBoundingClientRect();
      const at = watches.get(target)?.at;
      return !at || !isNear(height, at.height) || !isNear(width, at.width);
    });
    if (!isResized) return;
    schedule();
    // Before this frame is painted. The next one only fits the watches.
    show(place(false));
  };
  const watch = () => {
    const near = new Map<Element, Element>([
      [editable, layer.offsetParent ?? page.documentElement],
    ]);
    for (const { block, box } of blocks.values()) {
      if (box.top < onScreen.bottom && box.bottom > onScreen.top) {
        near.set(block.element, editable);
      }
    }
    for (const [element, { stop }] of watches) {
      if (near.has(element)) continue;
      stop();
      sizes?.observer.unobserve(element);
      watches.delete(element);
    }
    for (const [element, root] of near) {
      const known = watches.get(element);
      // Scrolling moves the Editable in what it is watched in, and no block in the Editable.
      const isFitted =
        root === editable ||
        (known && isSameBox(known.at, boxWithin(root, element)));
      if (known && isFitted && !known.isMoved) continue;
      if (known) known.stop();
      else sizes?.observer.observe(element);
      watches.set(element, watchPlace(element, root, schedule));
    }
  };
  const pass = (isWhole: boolean) => {
    if (isDisposed) return;
    if (frameId !== undefined) cancelAnimationFrame(frameId);
    frameId = undefined;
    const items = place(isWhole);
    // Before the paint, which would make the browser lay the page out once more for it.
    watch();
    show(items);
  };
  const hear = (records: readonly MutationRecord[]) => {
    for (const target of new Set(records.map((record) => record.target))) {
      const isText = target !== editable && editable.contains(target);
      forget(isText ? target : undefined);
    }
  };
  const changes = new MutationObserver(hear);
  const everything = { characterData: true, childList: true, subtree: true };
  changes.observe(editable, { ...everything, attributes: true });
  // A style sheet or a class can move words and leave the box of every block as it was.
  changes.observe(page.head, everything);
  const now = (isWhole = false) => {
    isMoved = true;
    pass(isWhole);
  };
  for (let at = editable.parentElement; at; at = at.parentElement) {
    changes.observe(at, { attributes: true });
  }
  sizes?.listeners.add(onResize);
  watch();
  const stops = [
    editor.subscribe(schedule),
    listen(
      page,
      {
        scroll: ({ target }) => {
          if (!(target instanceof Node)) return;
          if (editable.contains(target)) forget(target);
          else if (target.contains(layer)) request();
        },
      },
      { capture: true, passive: true }
    ),
    listen(page.defaultView, {
      afterprint: () => now(),
      beforeprint: () => now(true),
      resize: schedule,
    }),
    page.defaultView &&
      onPaperCopy(page.defaultView, (isOn) => {
        // The rows for paper came a moment ago, and the observer did not tell yet.
        hear(changes.takeRecords());
        now(isOn);
      }),
    // WebKit has no event for a font that is done.
    listen(page.fonts, {
      loading: () => {
        void page.fonts.ready.then(() => forget());
      },
    }),
    () => changes.disconnect(),
  ];
  return {
    destroy: () => {
      isDisposed = true;
      if (frameId !== undefined) cancelAnimationFrame(frameId);
      for (const stop of stops) stop?.();
      sizes?.listeners.delete(onResize);
      for (const [element, { stop }] of watches) {
        stop();
        sizes?.observer.unobserve(element);
      }
    },
    now,
    placed: () => placed,
    schedule,
  };
};
export type InkPlacer = ReturnType<typeof createInkPlacer>;

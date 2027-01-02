import { type Editor, elementOf, isTextNode, point, span } from '../../core';
import type { Mounted } from '../../dom';
import {
  edges,
  FAR,
  type InkRect,
  type InkXY,
  intersect,
  isEmpty,
  rectOf,
  shifted,
  unionOf,
} from '../lib/inkGeometry.internal';
import type { InkLiveBlock } from '../lib/inkReflow.internal';
import { findBlock, type InkBlock } from '../lib/inkStore.internal';
import {
  gapAround,
  inkText,
  type InkText,
  inkWords,
  isTextBlock,
  isVoidBlock,
  lineOf,
  lineStart,
  readStretches,
} from '../lib/inkText.internal';
import type {
  InkBox,
  InkDirection,
  InkLine,
  InkPassageSvgBlockLayout,
  InkRun,
} from '../types';

export type InkHost = Readonly<{
  editor: Editor;
  layer: HTMLElement;
  mounted: Mounted;
}>;

/** The view of each page that a tool was used in last. It gets the keys that nothing has the focus for. */
export const activeHosts = new WeakMap<Document, InkHost>();
export type InkFrame = Readonly<{
  left: number;
  scaleX: number;
  scaleY: number;
  top: number;
  width: number;
}>;
export const frameOf = (layer: HTMLElement): InkFrame => {
  const { height, left, top, width } = layer.getBoundingClientRect();
  return {
    left,
    scaleX: width / layer.offsetWidth || 1,
    scaleY: height / layer.offsetHeight || 1,
    top,
    width: layer.offsetWidth,
  };
};
export const pointIn = (
  { left, scaleX, scaleY, top }: InkFrame,
  { clientX, clientY }: Readonly<{ clientX: number; clientY: number }>
): InkXY => [(clientX - left) / scaleX, (clientY - top) / scaleY];
const boxIn = ({ left, scaleX, scaleY, top }: InkFrame, box: InkBox): InkRect =>
  rectOf({
    height: box.height / scaleY,
    left: (box.left - left) / scaleX,
    top: (box.top - top) / scaleY,
    width: box.width / scaleX,
  });
type Events = FontFaceSetEventMap & HTMLElementEventMap & WindowEventMap;
type Handlers = {
  readonly [K in keyof Events]?: (event: Events[K]) => void;
};
export const listen = (
  target: EventTarget | null | undefined,
  handlers: Handlers,
  options?: AddEventListenerOptions
) => {
  const stop = new AbortController();
  for (const [type, handler] of Object.entries(handlers)) {
    target?.addEventListener(type, handler as EventListener, {
      ...options,
      signal: stop.signal,
    });
  }
  return () => stop.abort();
};
export const capturePointer = (target: Element, pointerId: number) => {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // A pointer that ended already cannot be captured.
  }
};

/** Moves with a pointer from its press until it goes up. A lost pointer ends the drag without a commit. */
export const startDrag = (
  event: React.PointerEvent<HTMLElement>,
  layer: HTMLElement,
  onMove: (at: InkXY, event: PointerEvent, start: InkXY) => void,
  onEnd: (isCommit: boolean) => void = () => {}
) => {
  if (event.button !== 0) return;
  event.stopPropagation();
  // native-override: a drag of a handle neither selects text nor draws
  event.preventDefault();
  const { currentTarget: target, pointerId } = event;
  const frame = frameOf(layer);
  const start = pointIn(frame, event);
  const end = (isCommit: boolean) => {
    stopTarget();
    stopWindow();
    onEnd(isCommit);
  };
  const endOf = (isCommit: boolean) => (e: PointerEvent) => {
    if (e.pointerId === pointerId) end(isCommit);
  };
  const stopTarget = listen(target, {
    lostpointercapture: endOf(false),
    pointercancel: endOf(false),
    pointermove: (e) => {
      if (e.pointerId === pointerId) onMove(pointIn(frame, e), e, start);
    },
    pointerup: endOf(true),
  });
  const stopWindow = listen(target.ownerDocument.defaultView, {
    blur: () => end(false),
  });
  capturePointer(target, pointerId);
};

/** Lets the pen write over the text without a caret, a selection or a drag of the browser. */
export const freezeEditable = (host: HTMLElement, isFrozen: boolean) => {
  if (host.hasAttribute('data-ink-frozen') === isFrozen) return;
  for (const name of ['data-ink-frozen', 'data-editor-draw-active']) {
    if (isFrozen) host.setAttribute(name, 'true');
    else host.removeAttribute(name);
  }
  host.dispatchEvent(new Event('editor-dom-freeze-change'));
};
const RING = 'var(--ring,#3b82f6)';
const PILL =
  'padding:2px 8px;border-radius:999px;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;white-space:nowrap;';
const HANDLE = `position:absolute;box-sizing:border-box;border:1.5px solid ${RING};background:var(--background,#fff);pointer-events:auto;touch-action:none;`;
const LAYER_CSS = `
[data-ink-frozen="true"],[data-ink-frozen="true"] *,[data-ink-tool]{user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important}
@media print{[data-ink-layer][data-ink-print="hide"],[data-ink-ruler],[data-ink-selection-box]{display:none!important}}
[data-ink-highlights],[data-ink-strokes]{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
[data-ink-highlights]{mix-blend-mode:var(--ink-highlight-blend,multiply);z-index:49}
[data-ink-strokes]{z-index:50}
[data-ink-capture]{position:absolute;inset:0;pointer-events:inherit;touch-action:inherit;cursor:inherit;z-index:50}
[data-ink-announcer]{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
[data-ink-brush-cursor]{position:absolute;left:0;top:0;opacity:0;overflow:visible;pointer-events:none;z-index:60}
[data-ink-selection-box]{position:absolute;z-index:55;box-sizing:border-box;border:1.5px dashed ${RING};border-radius:4px;pointer-events:none}
[data-ink-resize-handle]{${HANDLE}width:10px;height:10px;border-radius:2px;transform:translate(-50%,-50%)}
[data-ink-rotate-handle]{${HANDLE}left:50%;top:-26px;width:12px;height:12px;border-radius:50%;cursor:grab;transform:translateX(-50%)}
[data-ink-angle-pill]{${PILL}position:absolute;left:50%;top:-50px;background:rgba(15,23,42,.85);color:#fff;transform:translateX(-50%)}
[data-ink-ruler]{position:absolute;z-index:54;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;padding:0 10px;border:1px solid rgba(15,23,42,.22);border-radius:6px;background:rgba(255,255,255,.86);backdrop-filter:blur(6px);box-shadow:0 4px 16px rgba(15,23,42,.14);color:#0f172a;cursor:grab;pointer-events:auto;touch-action:none;user-select:none}
[data-ink-ruler] svg{position:absolute;inset:0;pointer-events:none}
[data-ink-ruler] button{z-index:1;width:24px;height:24px;border:1.5px solid transparent;border-radius:999px;background:none;color:inherit;cursor:pointer;touch-action:none}
[data-ink-ruler] [data-ink-ruler-rotate]{border-color:#3b82f6;background:#fff;color:#2563eb;cursor:grab}
[data-ink-ruler-angle]{${PILL}background:rgba(15,23,42,.08);font-weight:600}
`;
export const addInkStyles = (layer: HTMLElement) => {
  const root = layer.getRootNode() as Document | ShadowRoot;
  if (root.querySelector('[data-ink-freeze-styles]')) return;
  const element = layer.ownerDocument.createElement('style');
  element.setAttribute('data-ink-freeze-styles', '');
  element.textContent = LAYER_CSS;
  ('head' in root ? root.head : root).append(element);
};
export type InkPageBlock = InkBlock &
  InkText &
  Readonly<{ element: HTMLElement; id: string; isMedia: boolean }>;
export type InkMeasured = InkLiveBlock &
  Readonly<{ direction: InkDirection; lines: readonly InkLine[] }>;
const pageBlockOf = (
  { editor, mounted }: InkHost,
  block: InkBlock | null
): InkPageBlock | null => {
  const { schema } = editor.state;
  if (!block || block.root !== mounted.root) return null;
  const { at, key, node, root } = block;
  const { id } = node;
  const isMedia = isVoidBlock(schema, node);
  if (typeof id !== 'string' || !(isMedia || isTextBlock(schema, node))) {
    return null;
  }
  // The first place is inside the element. One without content only has the place before it.
  for (const pos of [at + 1, at]) {
    const [home, offset = 0] = mounted.view.toDOM(point(pos, root)) ?? [];
    let hit = mounted.closest(home?.childNodes[offset] ?? home ?? null);
    while (hit && hit[0] !== key) hit = mounted.closest(hit[1].parentNode);
    if (!hit) continue;
    return { ...block, ...inkText(schema, node), element: hit[1], id, isMedia };
  }
  return null;
};
export const findPageBlock = (host: InkHost, id: string) =>
  pageBlockOf(host, findBlock(host.editor, id));
export const pageBlocks = (host: InkHost): InkPageBlock[] => {
  const { editor, mounted } = host;
  const { root } = mounted;
  const all = editor.doc.nodes(span(0, editor.doc.size(root), root));
  return [...all].flatMap(
    ([key]) => pageBlockOf(host, elementOf(editor, key)) ?? []
  );
};
const inkedOf = ({ element, isMedia }: InkPageBlock): HTMLElement =>
  (isMedia && element.querySelector<HTMLElement>('[data-ink-box]')) || element;
export const blockBox = (block: InkPageBlock, frame: InkFrame): InkRect =>
  boxIn(frame, inkedOf(block).getBoundingClientRect());
type DOMPlace = readonly [node: Node, offset: number];
type Piece = Readonly<{
  end: number;
  from: DOMPlace;
  start: number;
  to?: DOMPlace;
}>;
/** Where the characters of a block are on the page, or null when it does not show all of them. */
const piecesOf = (
  { editor: { state }, mounted: { root, view } }: InkHost,
  { end, start }: InkPageBlock
): readonly Piece[] | null => {
  const pieces: Piece[] = [];
  for (const stretch of readStretches(state, start, end, root)) {
    const { node, pos, start: first, text } = stretch;
    for (let at = 0; at < text.length;) {
      const from = view.toDOM(point(pos + at, root));
      const to = !isTextNode(node) && view.toDOM(point(pos + 1, root, -1));
      // An element has no length.
      const all = (from?.[0] as Partial<Text> | undefined)?.length ?? 0;
      const left = Math.min(text.length - at, all - (from?.[1] ?? 0));
      const length = to ? 1 : left;
      if (!from || length <= 0) return null;
      const [low, high] = [first + at, first + at + length];
      pieces.push({ end: high, from, start: low, ...(to && { to }) });
      at += length;
    }
  }
  return pieces;
};
export const measureBlock = (
  host: InkHost,
  block: InkPageBlock,
  frame: InkFrame
): InkMeasured | null => {
  const { element, isMedia, text, voids } = block;
  const box = blockBox(block, frame);
  const direction =
    getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr';
  const lines: InkLine[] = [];
  const about = { box, direction, lines, text, voids } as const;
  if (isMedia) {
    const nothing = () => undefined;
    return isEmpty(box) ? null : { ...about, line: nothing, measure: nothing };
  }
  const pieces = piecesOf(host, block);
  if (!pieces) return null;
  const range = element.ownerDocument.createRange();
  const known = new Map<string, InkRect | null>();
  const inBlock = (rects: readonly DOMRect[]) => {
    const { left, top } = element.getBoundingClientRect();
    return unionOf(rects.map((rect) => boxIn({ ...frame, left, top }, rect)));
  };
  const boxOf = (start: number, end = start + 1): InkRect | null => {
    const key = `${start}:${end}`;
    const rects = (known.has(key) ? [] : pieces)
      .filter((piece) => piece.end > start && piece.start < end)
      .flatMap(({ end: last, from: [node, offset], start: first, to }) => {
        range.setStart(node, offset + (to ? 0 : Math.max(0, start - first)));
        if (to) range.setEnd(...to);
        else range.setEnd(node, offset + Math.min(end, last) - first);
        return [...range.getClientRects()].filter(
          ({ height, width }) => height > 0 || width > 0
        );
      });
    if (!known.has(key)) known.set(key, inBlock(rects));
    return known.get(key) ?? null;
  };
  const size = text.length;
  const shownFrom = (offset: number) => {
    let at = offset;
    while (at < size && !boxOf(at)) at += 1;
    return at;
  };
  for (let first = 0; first < size;) {
    const headAt = shownFrom(first);
    const head = headAt < size ? boxOf(headAt) : null;
    const middleOfHead = head ? head.top + head.height / 2 : 0;
    let low = head ? headAt + 1 : size;
    let high = size;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const at = shownFrom(middle);
      const next = at < size ? boxOf(at) : null;
      if (next && next.top >= middleOfHead) high = middle;
      else low = middle + 1;
    }
    const end = shownFrom(low);
    lines.push({ ...(boxOf(first, end) ?? edges(0, 0, 0, 0)), end });
    first = end;
  }
  if (size === 0) {
    const place = host.mounted.view.toDOM(point(block.start, block.root));
    const hole = place?.[0].nodeType === 1 ? (place[0] as Element) : null;
    const caret = hole && inBlock([hole.getBoundingClientRect()]);
    lines.push({ ...(caret ?? { ...box, left: 0, top: 0 }), end: 0, width: 0 });
  }
  return {
    ...about,
    line: (offset) => lines[lineOf(lines, offset)],
    measure: (start, end) => {
      const line = lines[lineOf(lines, start)];
      const { height, top } = line;
      const onLine = (from: number, to = from + 1) =>
        from >= 0 && to <= size && lines[lineOf(lines, to - 1)] === line
          ? boxOf(from, to)
          : null;
      if (start < end) {
        const run = onLine(start, end);
        return run ? { ...run, height, top } : undefined;
      }
      const last = onLine(start - 1);
      const next = onLine(start);
      const isTurned =
        direction === 'rtl' && next && last && next.left < last.left;
      const left = isTurned ? last.left : (last?.right ?? next?.left);
      return { height, left: left ?? line.left, top, width: 0 };
    },
  };
};
export const runsOf = (
  live: InkMeasured,
  [start, end]: readonly [start: number, end: number]
): InkRun[] =>
  live.lines.flatMap((line, index) => {
    const from = Math.max(start, lineStart(live.lines, index));
    const to = Math.min(end, line.end);
    const box = from < to ? live.measure(from, to) : undefined;
    return box
      ? [{ end: to, left: box.left, start: from, width: box.width }]
      : [];
  });
export const runBox = (
  { box, lines }: InkMeasured,
  { left, start, width }: InkRun
): InkRect => {
  const { height, top } = lines[lineOf(lines, start)];
  return rectOf({ height, left: box.left + left, top: box.top + top, width });
};
export const placeBox = (live: InkMeasured, offset: number) =>
  live.measure(...gapAround(live.text, offset)) ?? live.measure(offset, offset);

/** Reads every word now, so that a change of the page leaves the answers as they were. */
export const readWords = (live: InkMeasured) => {
  for (const word of inkWords(live.text)) {
    runsOf(live, word);
    placeBox(live, word[1]);
  }
  for (const { end } of live.lines) placeBox(live, end);
};
export type InkClip = Readonly<{
  element: HTMLElement;
  x: boolean;
  y: boolean;
}>;
export const clipsOf = (
  { mounted: { host: editable, root, view } }: InkHost,
  block: InkPageBlock
): readonly InkClip[] => {
  const { element, isMedia, start } = block;
  const home = view.toDOM(point(start, root))?.[0];
  const clips: InkClip[] = [];
  let next: HTMLElement | null | undefined = element;
  if (isMedia) next = inkedOf(block).parentElement;
  else if (home && element.contains(home)) next = home.parentElement;
  while (next) {
    const { display, overflowX, overflowY } = getComputedStyle(next);
    const isEditable: boolean = next === editable;
    // An inline part of the text cuts off its own content only.
    const isInline =
      next !== element &&
      element.contains(next) &&
      display.startsWith('inline');
    // An Editable that clips one axis still shows its margins.
    const cutting = isEditable
      ? /auto|hidden|scroll/
      : /auto|clip|hidden|scroll/;
    const [x, y] = [overflowX, overflowY].map(
      (overflow) => !isInline && cutting.test(overflow)
    );
    if (x || y) clips.push({ element: next, x, y });
    next = isEditable ? null : next.parentElement;
  }
  return clips;
};
const innerBox = (frame: InkFrame, element: HTMLElement): InkRect => {
  const { left, top } = boxIn(frame, element.getBoundingClientRect());
  const { clientHeight, clientLeft, clientTop, clientWidth } = element;
  return shifted(
    edges(left, top, left + clientWidth, top + clientHeight),
    clientLeft,
    clientTop
  );
};
/** What some clips leave of the page, which is all of it without any. */
export const clippedTo = (
  frame: InkFrame,
  clips: readonly InkClip[]
): InkRect =>
  clips.reduce(
    (rest, { element, x, y }) => {
      const { bottom, left, right, top } = innerBox(frame, element);
      const [low, high] = [x ? left : -FAR, x ? right : FAR];
      return intersect(
        rest,
        edges(low, y ? top : -FAR, high, y ? bottom : FAR)
      );
    },
    edges(-FAR, -FAR, FAR, FAR)
  );
export const shownBox = (
  host: InkHost,
  block: InkPageBlock,
  frame: InkFrame
): InkRect | null => {
  const box = blockBox(block, frame);
  const shown = intersect(box, clippedTo(frame, clipsOf(host, block)));
  return isEmpty(shown) ? null : shown;
};

/** The edges a margin note stays inside: those of the column or cell that holds all its blocks, else the layer's. */
export const marginEdges = (
  { mounted: { host: editable } }: InkHost,
  frame: InkFrame,
  blocks: readonly InkPageBlock[]
): Readonly<{ left: number; right: number }> => {
  const [shared, ...others] = new Set(
    blocks.map(({ element }) =>
      element.closest<HTMLElement>('[data-slot="column"], td, th')
    )
  );
  const isShared = others.length === 0 && editable.contains(shared);
  const { left, right } =
    shared && isShared ? innerBox(frame, shared) : { left: 0, right: FAR };
  return { left: Math.max(0, left), right: Math.min(frame.width, right) };
};
export const pageAreas = (
  { mounted: { host: editable } }: InkHost,
  frame: InkFrame
): readonly InkRect[] => {
  const shell = editable.closest(
    '[data-editor-pagination-shell="true"][data-editor-paged="true"]'
  );
  const bands = [
    ...(shell?.querySelectorAll(
      '[data-editor-page-gutter],[data-editor-page-header],[data-editor-page-footer],[data-editor-page-footnotes],[data-editor-page-surface="true"]'
    ) ?? []),
  ]
    .flatMap((element) => {
      const { bottom, top } = boxIn(frame, element.getBoundingClientRect());
      if (!element.hasAttribute('data-editor-page-surface')) {
        return [[top, bottom]];
      }
      const [above, below] = ['top', 'bottom'].map(
        (side) =>
          Number(element.getAttribute(`data-editor-page-margin-${side}`)) || 0
      );
      return [
        [top, top + above],
        [bottom - below, bottom],
      ];
    })
    .filter(([top, bottom]) => bottom > top)
    .sort((a, b) => a[0] - b[0]);
  const areas: InkRect[] = [];
  let from = -FAR;
  for (const [top, bottom] of [...bands, [FAR, FAR]]) {
    if (top > from) areas.push(edges(-FAR, from, FAR, top));
    from = Math.max(from, bottom);
  }
  return areas;
};
export const layoutOf = (
  host: InkHost,
  id: string
): InkPassageSvgBlockLayout | undefined => {
  const block = findPageBlock(host, id);
  const live = block && measureBlock(host, block, frameOf(host.layer));
  if (!live) return undefined;
  const { box, lines, text } = live;
  return {
    blockGeometry: { relativeRect: box },
    lines: lines.map((line, index) => ({
      endOffset: line.end,
      relativeRect: shifted(rectOf(line), box.left, box.top),
      startOffset: lineStart(lines, index),
    })),
    text,
  };
};

import type { EditorCommit, NodeKey } from '../../../facade';
import type {
  InkCopy,
  InkCopyPlace,
  InkMark,
  InkSample,
} from '../../../features/ink/lib';
import {
  type InkBox,
  type InkLiveBlock,
  type InkPlacement,
  type InkText,
  placedPolylinesOf,
  placeMark,
} from '../../../features/ink/lib/inkMatch.internal';
import {
  byMark,
  idOf,
  type InkIndexedMark,
  readInkIndexedMark,
} from '../../../features/ink/lib/inkPlaces.internal';
import type { Editor } from '../../core';
import { createInkLayouts } from './inkLayout.internal';
import {
  type InkBand,
  type InkLayerOrigin,
  type InkMeasuredBlock,
  inkBoxOf,
  inkLayerOriginOf,
  inkTextBlockOf,
  inkToViewportY,
  inkVoidBlockOf,
  inkVoidBoxOf,
  sameInkBox,
} from './inkMeasure.internal';
import { InkPlugin } from './InkPlugin';
import type { InkLayoutChange } from './inkWatch.internal';

type InkPin = Readonly<{ at: InkLayerOrigin; element: Element }>;

export type InkPlaced = Readonly<{
  bottom: number;
  contentOrigin: InkLayerOrigin;
  ink: ReadonlyArray<
    Readonly<{
      digitized?: boolean;
      dx: number;
      dy: number;
      mark: InkMark;
      pin?: InkPin;
      strokes?: ReadonlyArray<readonly InkSample[]>;
    }>
  >;
}>;

export const NOTHING_PLACED: InkPlaced = {
  bottom: 0,
  contentOrigin: { left: 0, top: 0 },
  ink: [],
};

export type InkArrival = Readonly<{
  placed: InkPlaced;
  undecided: 'band' | 'screen' | undefined;
}>;

type Places = ReadonlyArray<InkCopyPlace | undefined>;

type Witness = Readonly<{
  boxFromFirst: InkBox;
  key: NodeKey;
  lines: InkMeasuredBlock['lines'] | undefined;
}>;

type Decided = Readonly<{
  pin: Element | undefined;
  placement: InkPlacement;
}>;

type Held = Decided &
  Readonly<{
    bandFromFirst: InkBand;
    crossing: number;
    entry: InkIndexedMark;
    firstKey: NodeKey;
    firstLeft: number;
    firstTop: number;
    width: number;
    witnesses: readonly Witness[];
  }>;

type Decide = (mark: InkMark, entry: InkIndexedMark) => Decided;

export type InkAudit = (expired: () => boolean) => boolean;

type InkInputs = Readonly<{
  band: InkBand;
  crossing: number;
  first: InkLiveBlock | undefined;
  keys: readonly NodeKey[];
  live: ReadonlyArray<InkLiveBlock | undefined>;
}>;

const metrics = {
  arrivalLookups: 0,
  decided: 0,
  indexRebuilds: 0,
  placeWithinCalls: 0,
  sampleVisits: 0,
  shownIds: 0,
};

export const getInkPlacementMetrics = () => Object.freeze({ ...metrics });

const sameMarks = (
  a: readonly InkMark[] | undefined,
  b: readonly InkMark[] | undefined
) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((mark, idx) => mark === b[idx]));

const isClippedByInnerAncestor = (
  element: Element,
  editable: HTMLElement,
  origin: InkLayerOrigin,
  polylines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  radius: number
) => {
  if (!element.parentElement || element.parentElement === editable) {
    return false;
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const points of polylines) {
    for (const [x, y] of points) {
      minX = Math.min(minX, x - radius);
      maxX = Math.max(maxX, x + radius);
      minY = Math.min(minY, y - radius);
      maxY = Math.max(maxY, y + radius);
    }
  }
  if (!Number.isFinite(minX)) return false;

  for (
    let ancestor: HTMLElement | null = element.parentElement;
    ancestor && ancestor !== editable;
    ancestor = ancestor.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(ancestor);
    const clipsX = /auto|clip|hidden|scroll/.test(overflowX);
    const clipsY = /auto|clip|hidden|scroll/.test(overflowY);

    if (!clipsX && !clipsY) continue;

    const clip = inkBoxOf(ancestor, origin);

    if (
      (clipsX && (minX < clip.left - 1 || maxX > clip.left + clip.width + 1)) ||
      (clipsY && (minY < clip.top - 1 || maxY > clip.top + clip.height + 1))
    ) {
      return true;
    }
  }

  return false;
};

const crosses = (box: InkBox, { from, to }: InkBand) =>
  box.top <= to && box.top + box.height >= from;

const bandOfPolylines = (
  polylines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  reach: number
): InkBand => {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const points of polylines) {
    for (const [, y] of points) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  return Number.isFinite(minY)
    ? { from: minY - reach, to: maxY + reach }
    : { from: 0, to: 0 };
};

const inkInputs = (
  mark: InkMark,
  copies: readonly InkCopy[],
  places: Places,
  live: ReadonlyArray<InkLiveBlock | undefined>,
  placement: InkPlacement,
  candidatesBetween: (from: number, to: number) => readonly NearBlock[]
): InkInputs => {
  const at = live.findIndex((block) => block !== undefined);
  const first = live[at];
  const reach =
    mark.brush.size / 2 +
    Math.max(
      0,
      ...copies.flatMap((copy) => copy.lines.map((line) => line.height))
    );
  const band = placement
    ? bandOfPolylines(placedPolylinesOf(mark, placement), reach)
    : (() => {
        const shift = first ? first.box.top - mark.blocks[at].top : 0;
        const [minY, maxY] = markYRange(mark);

        return Number.isFinite(minY)
          ? { from: minY + shift - reach, to: maxY + shift + reach }
          : { from: 0, to: 0 };
      })();
  const marked = new Set(places.flatMap((place) => (place ? [place.key] : [])));
  const crossing = candidatesBetween(band.from, band.to).filter(({ box }) =>
    crosses(box, band)
  );

  return {
    band,
    crossing: crossing.length,
    first,
    keys: [...marked],
    live,
  };
};

const MARGIN_BURST_MS = 4000;
const MARGIN_BURST_LINE_GAP = 0.65;

const markYRange = (mark: InkMark): readonly [number, number] => {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [, y] of mark.samples) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  return [minY, maxY];
};

const alignMarginBursts = (
  ink: Array<InkPlaced['ink'][number]>,
  entryOf: (mark: InkMark) => InkIndexedMark | undefined
) => {
  const calloutAnchors: Array<
    Readonly<{
      at: number;
      author: string;
      avgLh: number;
      blockId: string;
      dy: number;
      side: 'left' | 'right';
      tipX: number;
      tipY: number;
    }>
  > = [];
  const groups = new Map<string, number[]>();

  for (const [index, item] of ink.entries()) {
    const entry = entryOf(item.mark);
    const copy = entry?.copies[0];
    const block = item.mark.blocks[0];

    if (!copy || !block) continue;

    if (!item.mark.margin) {
      if (item.mark.blocks.length !== 1 || copy.lines.length === 0) continue;

      const avgLh =
        copy.lines.reduce((sum, line) => sum + line.height, 0) /
        copy.lines.length;
      const edgeThreshold = Math.max(10, 0.45 * avgLh);
      let minSample = item.mark.samples[0];
      let maxSample = item.mark.samples[0];

      for (const sample of item.mark.samples) {
        if (sample[0] < minSample[0]) minSample = sample;
        if (sample[0] > maxSample[0]) maxSample = sample;
      }
      if (!minSample || !maxSample) continue;

      const reachesRight =
        maxSample[0] - block.left > copy.width + edgeThreshold;
      const reachesLeft = minSample[0] - block.left < -edgeThreshold;

      if (reachesRight === reachesLeft) continue;

      const side = reachesRight ? 'right' : 'left';
      const savedTip = reachesRight ? maxSample : minSample;
      const placedPts = (item.strokes ?? [item.mark.samples]).flat();
      let placedTip = placedPts[0];

      for (const pt of placedPts) {
        if (reachesRight ? pt[0] > placedTip[0] : pt[0] < placedTip[0]) {
          placedTip = pt;
        }
      }
      if (!placedTip) continue;

      calloutAnchors.push({
        at: item.mark.at,
        author: item.mark.author,
        avgLh,
        blockId: copy.block,
        dy: placedTip[1] + item.dy - savedTip[1],
        side,
        tipX: savedTip[0],
        tipY: savedTip[1],
      });
      continue;
    }

    if (item.strokes !== undefined) continue;

    const key = `${copy.block}|${item.mark.author}|${item.mark.margin.side}`;
    const list = groups.get(key) ?? [];

    list.push(index);
    groups.set(key, list);
  }

  for (const indices of groups.values()) {
    if (indices.length === 0) continue;

    indices.sort((a, b) => byMark(ink[a].mark, ink[b].mark));

    for (const idx of indices) {
      const item = ink[idx];
      const side = item.mark.margin?.side;
      const blockId = entryOf(item.mark)?.copies[0]?.block;

      if (!side || !blockId) continue;

      const [minY, maxY] = markYRange(item.mark);
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;

      for (const [x] of item.mark.samples) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }

      const attached = calloutAnchors.find(
        (anchor) =>
          anchor.blockId === blockId &&
          anchor.author === item.mark.author &&
          anchor.side === side &&
          Math.abs(item.mark.at - anchor.at) <= MARGIN_BURST_MS &&
          Math.max(0, minY - anchor.tipY, anchor.tipY - maxY) <=
            0.75 * anchor.avgLh &&
          Math.max(0, minX - anchor.tipX, anchor.tipX - maxX) <=
            2 * anchor.avgLh
      );

      if (attached && item.dy !== attached.dy) {
        ink[idx] = { ...item, dy: attached.dy };
      }
    }

    if (indices.length < 2) continue;

    indices.sort((a, b) => byMark(ink[a].mark, ink[b].mark));

    let leader = ink[indices[0]];
    let prevAt = leader.mark.at;
    let [burstTop, burstBottom] = markYRange(leader.mark);
    const lines = entryOf(leader.mark)?.copies[0]?.lines ?? [];
    const avgLh =
      lines.length > 0
        ? lines.reduce((sum, line) => sum + line.height, 0) / lines.length
        : 24;

    for (let i = 1; i < indices.length; i += 1) {
      const idx = indices[i];
      const item = ink[idx];
      const [minY, maxY] = markYRange(item.mark);
      const yGap = Math.max(0, minY - burstBottom, burstTop - maxY);

      if (
        item.mark.at - prevAt <= MARGIN_BURST_MS &&
        yGap <= MARGIN_BURST_LINE_GAP * avgLh
      ) {
        burstTop = Math.min(burstTop, minY);
        burstBottom = Math.max(burstBottom, maxY);
        prevAt = item.mark.at;
        if (item.dy !== leader.dy) {
          ink[idx] = { ...item, dy: leader.dy };
        }
      } else {
        leader = item;
        prevAt = item.mark.at;
        [burstTop, burstBottom] = [minY, maxY];
      }
    }
  }
};

const placeInkMarks = (
  editable: HTMLElement,
  origin: InkLayerOrigin,
  marks: readonly InkMark[],
  entryOf: (mark: InkMark) => InkIndexedMark | undefined,
  decide: (...of: Parameters<Decide>) => Decided | undefined,
  isDigitized: (mark: InkMark) => boolean
): InkPlaced => {
  const editableBox = inkBoxOf(editable, origin);
  const pins = new Map<Element, InkPin>();
  const pinAt = (element: Element) => {
    let pin = pins.get(element);

    if (!pin) {
      const { left, top } = inkBoxOf(element, origin);

      pin = { at: { left, top }, element };
      pins.set(element, pin);
    }

    return pin;
  };
  const ink: Array<InkPlaced['ink'][number]> = [];

  for (const mark of marks) {
    const entry = entryOf(mark);

    if (!entry) continue;

    const decided = decide(mark, entry);

    if (!decided?.placement) continue;

    const { pin, placement } = decided;
    const digitized = isDigitized(mark);

    ink.push({
      ...(digitized && { digitized: true }),
      dx: placement.dx,
      dy: placement.dy,
      mark,
      ...(pin && { pin: pinAt(pin) }),
      ...(placement.strokes && { strokes: placement.strokes }),
    });
  }

  alignMarginBursts(ink, entryOf);

  return {
    bottom: editable.offsetTop + editable.offsetHeight,
    contentOrigin: {
      left: editableBox.left - editable.scrollLeft,
      top: editableBox.top - editable.scrollTop,
    },
    ink,
  };
};

const LOWEST = '[data-editor-node="element"]:not([data-editor-inline])';

const AUTO = new Set(['', 'auto']);

const stacksChildren = (style: CSSStyleDeclaration) =>
  !/flex|grid|table/.test(style.display) &&
  AUTO.has(style.columnCount) &&
  AUTO.has(style.columnWidth);

const firstEndingBelow = (children: HTMLCollection, y: number) => {
  let from = 0;
  let to = children.length;

  while (from < to) {
    const mid = (from + to) >> 1;

    if (children[mid].getBoundingClientRect().bottom < y) from = mid + 1;
    else to = mid;
  }

  return from;
};

type MarkIndex = Readonly<{
  byBlock: ReadonlyMap<string, readonly InkMark[]>;
  marks: readonly InkMark[];
  reachAbove: number;
  reachBelow: number;
}>;

type Span = (
  screen: number,
  index: MarkIndex
) => readonly [viewportFrom: number, viewportTo: number];

const nearView: Span = (screen, { reachAbove, reachBelow }) => [
  -Math.max(screen, reachBelow),
  screen + Math.max(screen, reachAbove),
];

const everywhere: Span = () => [
  Number.NEGATIVE_INFINITY,
  Number.POSITIVE_INFINITY,
];

type ResolvedBlock = InkText & Readonly<{ id: string; isVoid?: boolean }>;

type NearBlock = ResolvedBlock &
  Readonly<{
    box: InkBox;
    element: HTMLElement;
    key: NodeKey;
  }>;

export const createInkPlacer = ({
  editable,
  layer,
  view,
}: Readonly<{ editable: HTMLElement; layer: HTMLElement; view: Editor }>) => {
  const { read } = view.plugin(InkPlugin);
  const layouts = createInkLayouts();
  const lowestOf = new WeakMap<Element, readonly HTMLElement[]>();
  const textBlocks = new WeakMap<
    object,
    WeakMap<object, ResolvedBlock | undefined>
  >();
  const held = new Map<string, Held>();
  const knownBoxes = new WeakMap<Element, InkBox>();
  const markedKeys = new Set<NodeKey>();
  let index: MarkIndex | null = null;
  let heading = 1;
  let contentTop: number | undefined;
  let hasPlaced = false;
  let placedCount = 0;
  let placedMarks: readonly InkMark[] | undefined;
  let placedShownMarks: readonly InkMark[] | undefined;
  let placedShowDigitized = false;

  const activeMarks = () => {
    const showDigitized =
      view.plugin(InkPlugin).viewStore.get('digitizedMode') !== 'hide';
    const shownMarks = read.shownMarks();
    const marks = showDigitized ? read.marks() : shownMarks;

    return { marks, showDigitized, shownMarks };
  };

  const contentBoxOf = (element: Element, origin: InkLayerOrigin): InkBox => {
    const box = inkBoxOf(element, origin);

    return {
      height: box.height,
      left: box.left + editable.scrollLeft,
      top: box.top + editable.scrollTop,
      width: box.width,
    };
  };

  const entryOf = (mark: InkMark) =>
    view.read((state) =>
      readInkIndexedMark({ copy: read.copy, editor: view, state }, mark)
    );

  const inkBlock = (key: NodeKey): ResolvedBlock | undefined => {
    const node = view.read.nodes.get(key)?.[0];

    if (!node) return undefined;

    const { schema } = view.read;
    let bySchema = textBlocks.get(schema.identity());

    if (!bySchema) {
      bySchema = new WeakMap();
      textBlocks.set(schema.identity(), bySchema);
    }
    if (!bySchema.has(node)) {
      const text = inkTextBlockOf(schema, node);
      const voided = text ? undefined : inkVoidBlockOf(schema, node);

      bySchema.set(
        node,
        text ?? (voided ? { ...voided, isVoid: true } : undefined)
      );
    }

    return bySchema.get(node);
  };

  const lowestBlocks = (element: HTMLElement) => {
    let lowest = lowestOf.get(element);

    if (!lowest) {
      const inner = element.querySelectorAll<HTMLElement>(LOWEST);

      lowest =
        inner.length === 0
          ? [element]
          : [...inner].filter((child) => !child.querySelector(LOWEST));
      lowestOf.set(element, lowest);
    }

    return lowest;
  };

  const indexed = (marks: readonly InkMark[]) => {
    if (index?.marks === marks) return index;

    metrics.indexRebuilds += 1;

    const byBlock = new Map<string, InkMark[]>();
    const saved = new Set(marks.map((mark) => mark.id));
    let reachAbove = 0;
    let reachBelow = 0;

    for (const id of held.keys()) {
      if (!saved.has(id)) held.delete(id);
    }
    markedKeys.clear();
    for (const mark of marks) {
      for (const block of mark.blocks) {
        const copy = read.copy(block.copy);

        if (!copy) continue;

        const list = byBlock.get(copy.block) ?? [];

        if (!list.includes(mark)) list.push(mark);
        byBlock.set(copy.block, list);
      }

      const [first] = mark.blocks;
      const radius = mark.brush.size / 2;

      for (const [, y] of first ? mark.samples : []) {
        metrics.sampleVisits += 1;
        reachAbove = Math.max(reachAbove, first.top - y + radius);
        reachBelow = Math.max(reachBelow, y + radius - first.top);
      }
    }
    index = { byBlock, marks, reachAbove, reachBelow };

    return index;
  };

  const openPass = (span: Span, fresh: boolean) => {
    const { marks, showDigitized, shownMarks } = activeMarks();

    if (marks.length === 0) return undefined;

    const shownIds =
      showDigitized && shownMarks !== marks
        ? new Set(shownMarks.map((mark) => mark.id))
        : null;
    const isDigitized = (mark: InkMark) =>
      shownIds !== null && !shownIds.has(mark.id);

    const origin = inkLayerOriginOf(layer);

    if (!origin) return undefined;

    const { width: layerWidth } = origin;
    const stacks = stacksChildren(getComputedStyle(editable));
    const markIndex = indexed(marks);
    const [viewportLow, viewportHigh] = span(
      layer.ownerDocument.defaultView?.innerHeight ?? 0,
      markIndex
    );

    const blocksBetween = (viewportFrom: number, viewportTo: number) => {
      const top = editable.children;
      const between: NearBlock[] = [];

      for (
        let at = stacks ? firstEndingBelow(top, viewportFrom) : 0;
        at < top.length;
        at++
      ) {
        let allBelow = true;

        for (const element of lowestBlocks(top[at] as HTMLElement)) {
          const outer = inkBoxOf(element, origin);

          if (inkToViewportY(outer.top, origin) > viewportTo) continue;
          allBelow = false;
          if (inkToViewportY(outer.top + outer.height, origin) < viewportFrom) {
            continue;
          }

          const key = element.getAttribute(
            'data-editor-node-key'
          ) as NodeKey | null;
          const block =
            key && element.getAttribute('data-editor-node') === 'element'
              ? inkBlock(key)
              : undefined;

          if (!key || !block) continue;

          const box = block.isVoid ? inkVoidBoxOf(element, origin) : outer;

          knownBoxes.set(element, {
            height: outer.height,
            left: outer.left + editable.scrollLeft,
            top: outer.top + editable.scrollTop,
            width: outer.width,
          });
          if (markIndex.byBlock.has(block.id)) markedKeys.add(key);
          if (box) between.push({ box, element, key, ...block });
        }
        if (allBelow && stacks) break;
      }

      return between;
    };

    const blocks = blocksBetween(viewportLow, viewportHigh);
    const byKey = new Map<
      NodeKey,
      | Pick<NearBlock, 'box' | 'element' | 'isVoid' | 'text' | 'voids'>
      | undefined
    >(blocks.map((block) => [block.key, block]));
    const measured = new Map<NodeKey, InkMeasuredBlock | undefined>();
    const blockAt = (key: NodeKey) => {
      if (!byKey.has(key)) {
        const element = view.api.dom.resolveDOMNode(key);
        const found = inkBlock(key);
        const box =
          element && found
            ? found.isVoid
              ? inkVoidBoxOf(element, origin)
              : inkBoxOf(element, origin)
            : undefined;

        byKey.set(
          key,
          element && found && box
            ? {
                box,
                element,
                isVoid: found.isVoid,
                text: found.text,
                voids: found.voids,
              }
            : undefined
        );
      }

      return byKey.get(key);
    };
    const measure = (key: NodeKey) => {
      if (!measured.has(key)) {
        const block = blockAt(key);
        const layout =
          block &&
          layouts.measure(block.element, block.text, block.box, origin, fresh);

        // A layout is kept per element, and a mention changed in place can
        // leave its element untouched, so the voids come from the node.
        measured.set(
          key,
          layout && block.voids !== undefined
            ? { ...layout, voids: block.voids }
            : layout
        );
      }

      return measured.get(key);
    };
    const candidatesBetween = (from: number, to: number) => {
      const fromViewport = inkToViewportY(from, origin);
      const toViewport = inkToViewportY(to, origin);

      if (fromViewport >= viewportLow && toViewport <= viewportHigh) {
        return blocks;
      }

      const band = blocksBetween(fromViewport, toViewport);

      for (const block of band) {
        if (!byKey.has(block.key)) byKey.set(block.key, block);
      }

      return band;
    };
    const pinsOf = new Map<Element, Element | undefined>();
    const pinOf = (element: Element) => {
      if (!pinsOf.has(element)) {
        let pin: Element | null = element;

        while (
          pin &&
          pin !== editable &&
          !/sticky|fixed/.test(getComputedStyle(pin).position)
        ) {
          pin = pin.parentElement;
        }
        pinsOf.set(element, pin && pin !== editable ? pin : undefined);
      }

      return pinsOf.get(element);
    };
    const candidatesMovingWith = (pin: Element | undefined) =>
      pin
        ? (from: number, to: number) =>
            candidatesBetween(from, to).filter(
              ({ element }) => pinOf(element) === pin
            )
        : candidatesBetween;

    const stillHeld = (
      mark: InkMark,
      entry: InkIndexedMark
    ): Decided | undefined => {
      const kept = held.get(mark.id);

      if (kept?.entry !== entry || kept.width !== layerWidth) {
        return undefined;
      }

      const firstBlock = blockAt(kept.firstKey);

      if (!firstBlock) return undefined;

      const { left, top } = firstBlock.box;

      if (
        left !== kept.firstLeft &&
        firstBlock.element.parentElement !== editable
      ) {
        return undefined;
      }
      const band = {
        from: kept.bandFromFirst.from + top,
        to: kept.bandFromFirst.to + top,
      };
      const crossing = candidatesMovingWith(kept.pin)(
        band.from,
        band.to
      ).filter(({ box }) => crosses(box, band)).length;

      if (
        crossing !== kept.crossing ||
        !kept.witnesses.every(({ boxFromFirst, key, lines }) => {
          const now = blockAt(key);

          return (
            now !== undefined &&
            (lines === undefined || layouts.lines(now.element) === lines) &&
            sameInkBox(
              {
                ...now.box,
                left: now.box.left - left,
                top: now.box.top - top,
              },
              boxFromFirst
            )
          );
        })
      ) {
        return undefined;
      }

      const { pin, placement } = kept;

      return {
        pin,
        placement: placement
          ? {
              ...placement,
              dx: placement.dx + left - kept.firstLeft,
              dy: placement.dy + top - kept.firstTop,
            }
          : placement,
      };
    };

    const decide: Decide = (mark, entry) => {
      const kept = fresh ? undefined : stillHeld(mark, entry);

      if (kept) return kept;

      const { copies } = entry;
      const places = copies.map((copy) => read.place(copy.id));
      for (const place of places) {
        if (place) markedKeys.add(place.key);
      }
      const [start] = places.flatMap((at) => (at ? [at.key] : []));
      const anchor = start === undefined ? undefined : blockAt(start)?.element;
      const pin = anchor && pinOf(anchor);
      const boxOnly = (key: NodeKey): InkLiveBlock | undefined => {
        const block = blockAt(key);

        return block
          ? {
              box: block.box,
              line: () => undefined,
              measure: () => undefined,
              text: block.text,
              ...(block.voids !== undefined ? { voids: block.voids } : {}),
            }
          : undefined;
      };
      const needsLines =
        entry.aligned && copies.every((copy) => copy.lines.length > 0);
      const measuredLive = places.map((place) => {
        if (!place) return undefined;

        return needsLines ? measure(place.key) : boxOnly(place.key);
      });
      const firstMeasured = measuredLive.find((block) => block !== undefined);
      const candidate = placeMark({
        copies,
        live: measuredLive,
        margins: firstMeasured
          ? {
              left: firstMeasured.box.left,
              right:
                layerWidth - firstMeasured.box.left - firstMeasured.box.width,
            }
          : { left: 0, right: 0 },
        mark,
      });
      const { band, crossing, first, keys, live } = inkInputs(
        mark,
        copies,
        places,
        measuredLive,
        candidate,
        candidatesMovingWith(pin)
      );
      const polylines =
        candidate && !mark.margin
          ? placedPolylinesOf(mark, candidate)
          : undefined;
      const placement: InkPlacement =
        polylines !== undefined &&
        places.some((at) => {
          if (!at) return false;

          const element = blockAt(at.key)?.element;

          return (
            element !== undefined &&
            isClippedByInnerAncestor(
              element,
              editable,
              origin,
              polylines,
              mark.brush.size / 2
            )
          );
        })
          ? null
          : candidate;
      const firstLeft = first?.box.left ?? 0;
      const firstTop = first?.box.top ?? 0;
      const witnesses = keys.flatMap((key): Witness[] => {
        const block = blockAt(key);
        const lines = needsLines ? measure(key)?.lines : undefined;

        return block && (!needsLines || lines)
          ? [
              {
                boxFromFirst: {
                  ...block.box,
                  left: block.box.left - firstLeft,
                  top: block.box.top - firstTop,
                },
                key,
                lines,
              },
            ]
          : [];
      });
      const everyBlockMeasured =
        live[0] !== undefined && witnesses.length === keys.length;

      metrics.decided += 1;
      if (everyBlockMeasured) {
        held.set(mark.id, {
          bandFromFirst: { from: band.from - firstTop, to: band.to - firstTop },
          crossing,
          entry,
          firstKey: keys[0],
          firstLeft,
          firstTop,
          pin,
          placement,
          width: layerWidth,
          witnesses,
        });
      } else {
        held.delete(mark.id);
      }

      return { pin, placement };
    };

    const visible = new Set(
      blocks.flatMap((block) => markIndex.byBlock.get(block.id) ?? [])
    );

    return {
      blocks,
      decide,
      isDigitized,
      marks,
      marksOn: (block: string) => markIndex.byBlock.get(block) ?? [],
      origin,
      showDigitized,
      shown: [...visible].sort(byMark),
      shownMarks,
      stillHeld,
    };
  };

  const recordPlaced = (
    marks: readonly InkMark[],
    shownMarks: readonly InkMark[],
    showDigitized: boolean,
    count: number
  ) => {
    hasPlaced = true;
    placedCount = count;
    placedMarks = marks;
    placedShownMarks = shownMarks;
    placedShowDigitized = showDigitized;
  };

  const placeWithin = (span: Span): InkPlaced => {
    metrics.placeWithinCalls += 1;

    const pass = openPass(span, false);

    if (!pass) {
      const { marks, showDigitized, shownMarks } = activeMarks();

      recordPlaced(marks, shownMarks, showDigitized, 0);

      return {
        ...NOTHING_PLACED,
        bottom: editable.offsetTop + editable.offsetHeight,
      };
    }

    const placed = placeInkMarks(
      editable,
      pass.origin,
      pass.shown,
      entryOf,
      pass.decide,
      pass.isDigitized
    );

    recordPlaced(
      pass.marks,
      pass.shownMarks,
      pass.showDigitized,
      placed.ink.length
    );

    return placed;
  };

  return {
    arrive: (
      shown: InkPlaced,
      expired: (onScreen: boolean) => boolean
    ): InkArrival => {
      const pass = openPass(nearView, false);

      if (!pass) {
        return { placed: placeWithin(nearView), undecided: undefined };
      }

      const screen = layer.ownerDocument.defaultView?.innerHeight ?? 0;
      const ranks = new Map<InkMark, number>();

      for (const { box, id } of pass.blocks) {
        const top = inkToViewportY(box.top, pass.origin);
        const bottom = inkToViewportY(box.top + box.height, pass.origin);
        const ahead = top >= screen === heading > 0 ? 1 : 2;
        const rank = top < screen && bottom > 0 ? 0 : ahead;

        for (const mark of pass.marksOn(id)) {
          ranks.set(mark, Math.min(rank, ranks.get(mark) ?? rank));
        }
      }

      let before: ReadonlySet<string> | undefined;
      const shownBefore = (id: string) => {
        metrics.arrivalLookups += 1;
        if (!before) {
          before = new Set(shown.ink.map(({ mark }) => mark.id));
          metrics.shownIds += before.size;
        }

        return before.has(id);
      };
      const decided = new Map<InkMark, Decided>();
      let undecided: InkArrival['undecided'];
      let arrivalsDecided = 0;

      for (const [mark, rank] of [...ranks].sort(([, a], [, b]) => a - b)) {
        const entry = entryOf(mark);

        if (!entry) continue;

        const kept = pass.stillHeld(mark, entry);

        const arriving = !kept && !shownBefore(mark.id);

        if (arriving) {
          if (undecided || (arrivalsDecided > 0 && expired(rank === 0))) {
            undecided ??= rank === 0 ? 'screen' : 'band';
            continue;
          }
          arrivalsDecided += 1;
        }
        decided.set(mark, kept ?? pass.decide(mark, entry));
      }

      const placed = placeInkMarks(
        editable,
        pass.origin,
        pass.shown,
        entryOf,
        (mark) => decided.get(mark),
        pass.isDigitized
      );

      recordPlaced(
        pass.marks,
        pass.shownMarks,
        pass.showDigitized,
        placed.ink.length
      );

      return {
        placed,
        undecided,
      };
    },
    audit: (): InkAudit => {
      const pass = openPass(nearView, true);
      let at = 0;

      return (expired) => {
        if (!pass) return false;
        while (at < pass.shown.length) {
          const mark = pass.shown[at];
          const entry = entryOf(mark);

          at += 1;
          if (entry) pass.decide(mark, entry);
          if (expired()) break;
        }

        return at < pass.shown.length;
      };
    },
    commitAffectsInk: (commit: EditorCommit): boolean => {
      const { marks, showDigitized, shownMarks } = activeMarks();

      if (!hasPlaced) return marks.length > 0;
      if (
        showDigitized !== placedShowDigitized ||
        !sameMarks(marks, placedMarks) ||
        !sameMarks(shownMarks, placedShownMarks)
      ) {
        return true;
      }
      if (marks.length === 0) return false;
      if (
        commit.changed.hasAny('replace') ||
        commit.changed.hasAny('structure')
      ) {
        return true;
      }

      const markIndex = indexed(marks);
      const keys = commit.changed.hasAny('properties')
        ? [
            ...commit.changed.nodeKeysAll('node'),
            ...commit.changed.nodeKeysAll('presence'),
          ]
        : commit.changed.nodeKeysAll('node');

      for (const key of keys) {
        if (markedKeys.has(key)) return true;

        const node = view.read.nodes.get(key)?.[0];
        const id = idOf(node);

        if (id !== undefined && markIndex.byBlock.has(id)) {
          markedKeys.add(key);

          return true;
        }
      }

      return false;
    },
    follow: ({ contentOrigin, ink }: InkPlaced): InkPlaced['ink'] => {
      const origin = inkLayerOriginOf(layer);

      if (!origin) return ink;

      const box = inkBoxOf(editable, origin);
      const top = box.top - editable.scrollTop;
      const moved = new Map<Element | undefined, InkLayerOrigin>([
        [
          undefined,
          {
            left: box.left - editable.scrollLeft - contentOrigin.left,
            top: top - contentOrigin.top,
          },
        ],
      ]);
      const viewportTop = inkToViewportY(top, origin);

      if (contentTop !== undefined && viewportTop !== contentTop) {
        heading = viewportTop < contentTop ? 1 : -1;
      }
      contentTop = viewportTop;

      const next = ink.map((each) => {
        let by = moved.get(each.pin?.element);

        if (!by && each.pin) {
          const now = inkBoxOf(each.pin.element, origin);

          by = {
            left: now.left - each.pin.at.left,
            top: now.top - each.pin.at.top,
          };
          moved.set(each.pin.element, by);
        }

        return by && (by.left !== 0 || by.top !== 0)
          ? { ...each, dx: each.dx + by.left, dy: each.dy + by.top }
          : each;
      });

      return next.every((each, n) => each === ink[n]) ? ink : next;
    },
    hasMarks: () => activeMarks().marks.length > 0,
    layoutChanged: (change: InkLayoutChange, within?: Element): boolean => {
      layouts.changed(change, within);
      if (change === 'words') {
        for (
          let node = within;
          node?.parentElement;
          node = node.parentElement
        ) {
          if (node.parentElement === editable) {
            lowestOf.delete(node);
            break;
          }
        }
      }
      if (change === 'scroll') return false;

      const { marks, showDigitized, shownMarks } = activeMarks();

      if (marks.length === 0 && placedCount === 0) {
        return change === 'boxes' && within === undefined;
      }
      if (
        !hasPlaced ||
        showDigitized !== placedShowDigitized ||
        !sameMarks(marks, placedMarks) ||
        !sameMarks(shownMarks, placedShownMarks)
      ) {
        return true;
      }
      if (change !== 'words' || !within) return true;

      const blockEl = within.closest<HTMLElement>(LOWEST);

      if (
        !blockEl ||
        blockEl === editable ||
        !editable.contains(blockEl) ||
        blockEl.querySelector(LOWEST)
      ) {
        return true;
      }

      const key = blockEl.getAttribute(
        'data-editor-node-key'
      ) as NodeKey | null;

      if (!key) return true;

      const markIndex = indexed(marks);
      const id = idOf(view.read.nodes.get(key)?.[0]);

      if (
        markedKeys.has(key) ||
        id === undefined ||
        markIndex.byBlock.has(id)
      ) {
        return true;
      }

      const origin = inkLayerOriginOf(layer);

      if (!origin) return true;

      const nextBox = contentBoxOf(blockEl, origin);
      const prevBox = knownBoxes.get(blockEl);

      knownBoxes.set(blockEl, nextBox);
      if (!prevBox || !sameInkBox(prevBox, nextBox)) {
        return true;
      }

      let topEl: HTMLElement | null = blockEl;

      while (topEl.parentElement && topEl.parentElement !== editable) {
        topEl = topEl.parentElement;
      }
      if (topEl !== blockEl) {
        const nextTop = contentBoxOf(topEl, origin);
        const prevTop = knownBoxes.get(topEl);

        knownBoxes.set(topEl, nextTop);
        if (!prevTop || !sameInkBox(prevTop, nextTop)) {
          return true;
        }
      }

      return false;
    },
    place: () => placeWithin(nearView),
    placeEvery: () => placeWithin(everywhere),
  };
};

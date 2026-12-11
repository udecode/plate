import type { EditorCommit, NodeKey } from '../../../facade';
import type {
  InkCopy,
  InkCopyPlace,
  InkMark,
  InkSample,
} from '../../../features/ink/lib';
import { alignClusterPlacements } from '../../../features/ink/lib/inkCluster.internal';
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
import {
  clipPlacedCandidate,
  containerOwnsMarkedBlock,
  createScrollPin,
  firstChildEndingBelow,
  followPlacedInk,
  type InkClipAncestor,
  type InkClipRect,
  type InkElementBoxes,
  type InkPinChain,
  type InkScrollPin,
  intersectPinChains,
  lowestBlockElements,
  marginBoundsOf,
  pageGutterBandsOf,
  resolvePinChain,
  splitSamplesAroundGutters,
  stacksEditableChildren,
  touchedMarksOnMount,
} from './inkScrollClip.internal';
import type { InkLayoutChange } from './inkWatch.internal';

const visibleBox = (box: InkBox): InkBox | undefined =>
  box.width > 0 && box.height > 0 ? box : undefined;

export type InkPlaced = Readonly<{
  bottom: number;
  contentOrigin: InkLayerOrigin;
  ink: ReadonlyArray<
    Readonly<{
      clip?: InkClipRect;
      digitized?: boolean;
      drifted?: true;
      dx: number;
      dy: number;
      localBounds?: InkClipRect;
      mark: InkMark;
      pin?: InkScrollPin;
      sourceStrokes?: ReadonlyArray<readonly InkSample[]>;
      strokes?: ReadonlyArray<readonly InkSample[]>;
      wrapSplit?: true;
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
  clip: InkClipRect | undefined;
  clipAncestors: readonly InkClipAncestor[];
  localBounds: InkClipRect | undefined;
  pin: HTMLElement | undefined;
  placement: InkPlacement;
}>;

type Held = Decided &
  Readonly<{
    bandFromFirst: InkBand;
    crossing: number;
    entry: InkIndexedMark;
    firstKey: NodeKey;
    firstLeft: number;
    firstScrollLeft: number;
    firstScrollTop: number;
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

const markYRange = (mark: InkMark): readonly [number, number] => {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [, y] of mark.samples) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  return [minY, maxY];
};

const placeInkMarks = (
  editable: HTMLElement,
  origin: InkLayerOrigin,
  marks: readonly InkMark[],
  entryOf: (mark: InkMark) => InkIndexedMark | undefined,
  decide: (...of: Parameters<Decide>) => Decided | undefined,
  isDigitized: (mark: InkMark) => boolean,
  boxCache: Map<Element, InkElementBoxes>
): InkPlaced => {
  const editableBox = inkBoxOf(editable, origin);
  const pins = new Map<HTMLElement, InkScrollPin>();
  const pinAt = (
    element: HTMLElement,
    clipAncestors: readonly InkClipAncestor[]
  ) => {
    let pin = pins.get(element);

    if (!pin) {
      pin = createScrollPin(element, clipAncestors, origin, boxCache);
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

    const { clip, clipAncestors, localBounds, pin, placement } = decided;
    const digitized = isDigitized(mark);

    ink.push({
      ...(clip && { clip }),
      ...(digitized && { digitized: true }),
      ...(placement.drifted && { drifted: true as const }),
      dx: placement.dx,
      dy: placement.dy,
      ...(localBounds && { localBounds }),
      mark,
      ...(pin && { pin: pinAt(pin, clipAncestors) }),
      ...(placement.strokes && { strokes: placement.strokes }),
      ...(placement.wrapSplit && { wrapSplit: true as const }),
    });
  }

  alignClusterPlacements(ink, (mark) => entryOf(mark)?.copies ?? []);

  const pageGutters = pageGutterBandsOf(editable, origin);

  if (pageGutters.length > 0) {
    for (let i = ink.length - 1; i >= 0; i -= 1) {
      const item = ink[i];

      if (item.pin) continue;

      const source = item.strokes ?? [item.mark.samples];
      let changed = false;
      const nextStrokes: Array<readonly InkSample[]> = [];

      for (const polyline of source) {
        const split = splitSamplesAroundGutters(polyline, item.dy, pageGutters);

        if (split === null) {
          nextStrokes.push(polyline);
        } else {
          changed = true;
          nextStrokes.push(...split);
        }
      }

      if (!changed) continue;
      if (nextStrokes.length === 0) {
        ink.splice(i, 1);
      } else {
        ink[i] = {
          ...item,
          sourceStrokes: item.sourceStrokes ?? source,
          strokes: nextStrokes,
        };
      }
    }
  }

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
  let lowestOf = new WeakMap<Element, readonly HTMLElement[]>();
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

  let cachedFilterSource: readonly InkMark[] | undefined;
  let cachedFilterHidden: readonly string[] | undefined;
  let cachedFilteredMarks: readonly InkMark[] = [];

  const filterByAuthors = (
    list: readonly InkMark[],
    hiddenAuthors: readonly string[]
  ): readonly InkMark[] => {
    if (hiddenAuthors.length === 0) return list;
    if (list === cachedFilterSource && hiddenAuthors === cachedFilterHidden) {
      return cachedFilteredMarks;
    }
    const hiddenSet = new Set(hiddenAuthors);

    cachedFilterSource = list;
    cachedFilterHidden = hiddenAuthors;
    cachedFilteredMarks = list.filter((mark) => !hiddenSet.has(mark.author));

    return cachedFilteredMarks;
  };

  const activeMarks = () => {
    const { viewStore } = view.plugin(InkPlugin);
    const showDigitized = viewStore.get('digitizedMode') !== 'hide';
    const hiddenAuthors = viewStore.get('hiddenAuthors');
    const shownMarks = read.shownMarks();
    const rawMarks = showDigitized ? read.marks() : shownMarks;
    const marks = filterByAuthors(rawMarks, hiddenAuthors);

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

  const lowestBlocks = (element: HTMLElement) =>
    lowestBlockElements(element, lowestOf);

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
    if (fresh) lowestOf = new WeakMap();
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
    const stacks = stacksEditableChildren(editable, getComputedStyle(editable));
    const markIndex = indexed(marks);
    const [viewportLow, viewportHigh] = span(
      layer.ownerDocument.defaultView?.innerHeight ?? 0,
      markIndex
    );

    const blocksBetween = (viewportFrom: number, viewportTo: number) => {
      const top = editable.children;
      const between: NearBlock[] = [];

      for (
        let at = stacks ? firstChildEndingBelow(top, viewportFrom) : 0;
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

          const box = block.isVoid
            ? inkVoidBoxOf(element, origin)
            : visibleBox(outer);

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
        const resolved = view.api.dom.resolveDOMNode(key);
        const element =
          resolved?.isConnected && editable.contains(resolved)
            ? resolved
            : undefined;
        const found = inkBlock(key);
        const box =
          element && found
            ? found.isVoid
              ? inkVoidBoxOf(element, origin)
              : visibleBox(inkBoxOf(element, origin))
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
    const pinChains = new Map<Element, InkPinChain>();
    const clipBoxCache = new Map<Element, InkElementBoxes>();
    const pinChainOf = (element: Element) => {
      let chain = pinChains.get(element);

      if (!chain) {
        chain = resolvePinChain(element, editable);
        pinChains.set(element, chain);
      }

      return chain;
    };
    const candidatesMovingWith = (pin: HTMLElement | undefined) =>
      pin
        ? (from: number, to: number) =>
            candidatesBetween(from, to).filter(
              ({ element }) => pinChainOf(element).host === pin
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

      if (
        !firstBlock ||
        (kept.pin && !kept.pin.isConnected) ||
        kept.clipAncestors.some(({ element }) => !element.isConnected)
      ) {
        return undefined;
      }

      const { left, top } = firstBlock.box;

      const scrollHost = kept.pin ?? firstBlock.element;

      if (
        kept.firstScrollLeft !== scrollHost.scrollLeft ||
        kept.firstScrollTop !== scrollHost.scrollTop
      ) {
        return undefined;
      }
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

      const { clipAncestors, pin, placement } = kept;
      const shifted = placement
        ? {
            ...placement,
            dx: placement.dx + left - kept.firstLeft,
            dy: placement.dy + top - kept.firstTop,
          }
        : placement;
      const clipped = clipPlacedCandidate(
        mark,
        shifted,
        clipAncestors,
        origin,
        clipBoxCache
      );

      return {
        clip: clipped.clip,
        clipAncestors,
        localBounds: clipped.localBounds,
        pin,
        placement: clipped.placement,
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
      const mountedAnchors = places.flatMap((at) => {
        const el = at ? blockAt(at.key)?.element : undefined;

        return el ? [el] : [];
      });
      const chain = intersectPinChains(mountedAnchors.map(pinChainOf));
      const pin = chain.host;
      const { clipAncestors } = chain;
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
      const keysWithLines = new Set<NodeKey>();
      const measuredLive = places.map((place, blockIndex) => {
        if (!place) return undefined;
        if (entry.aligned && copies[blockIndex].lines.length > 0) {
          keysWithLines.add(place.key);

          return measure(place.key);
        }

        return boxOnly(place.key);
      });
      const presentLive = measuredLive.filter(
        (block): block is InkLiveBlock => block !== undefined
      );
      const minBlockLeft =
        presentLive.length > 0
          ? Math.min(...presentLive.map((b) => b.box.left))
          : 0;
      const maxBlockRight =
        presentLive.length > 0
          ? Math.max(...presentLive.map((b) => b.box.left + b.box.width))
          : 0;
      const marginBounds = marginBoundsOf(
        mountedAnchors,
        editable,
        origin,
        layerWidth,
        clipBoxCache
      );
      const candidate = placeMark({
        copies,
        live: measuredLive,
        margins:
          presentLive.length > 0
            ? {
                left: Math.max(0, minBlockLeft - marginBounds.left),
                right: Math.max(0, marginBounds.right - maxBlockRight),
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
      const { clip, localBounds, placement } = clipPlacedCandidate(
        mark,
        candidate,
        clipAncestors,
        origin,
        clipBoxCache
      );
      const firstLeft = first?.box.left ?? 0;
      const firstTop = first?.box.top ?? 0;
      const firstElement =
        keys[0] === undefined ? undefined : blockAt(keys[0])?.element;
      const scrollHost = pin ?? firstElement;
      const witnesses = keys.flatMap((key): Witness[] => {
        const block = blockAt(key);
        const needsBlockLines = keysWithLines.has(key);
        const lines = needsBlockLines ? measure(key)?.lines : undefined;

        return block && (!needsBlockLines || lines)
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
          clip: placement ? clip : undefined,
          clipAncestors,
          crossing,
          entry,
          firstKey: keys[0],
          firstLeft,
          firstScrollLeft: scrollHost?.scrollLeft ?? 0,
          firstScrollTop: scrollHost?.scrollTop ?? 0,
          firstTop,
          localBounds: placement ? localBounds : undefined,
          pin,
          placement: candidate,
          width: layerWidth,
          witnesses,
        });
      } else {
        held.delete(mark.id);
      }

      return {
        clip: placement ? clip : undefined,
        clipAncestors,
        localBounds: placement ? localBounds : undefined,
        pin,
        placement,
      };
    };

    const visible = new Set(
      blocks.flatMap((block) => markIndex.byBlock.get(block.id) ?? [])
    );

    return {
      blocks,
      boxCache: clipBoxCache,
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
      pass.isDigitized,
      pass.boxCache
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
        pass.isDigitized,
        pass.boxCache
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
      const viewportTop = inkToViewportY(top, origin);

      if (contentTop !== undefined && viewportTop !== contentTop) {
        heading = viewportTop < contentTop ? 1 : -1;
      }
      contentTop = viewportTop;

      return followPlacedInk(
        ink,
        editable,
        contentOrigin,
        origin,
        top,
        box.left
      );
    },
    hasMarks: () => activeMarks().marks.length > 0,
    layoutChanged: (
      change: InkLayoutChange,
      within?: Element,
      touched?: readonly Element[]
    ): boolean => {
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

      const { marks, showDigitized, shownMarks } = activeMarks();

      if (marks.length === 0 && placedCount === 0) {
        return change === 'boxes' && within === undefined;
      }
      if (change === 'scroll') {
        return (
          within !== undefined &&
          within !== editable &&
          containerOwnsMarkedBlock(
            within,
            markedKeys,
            indexed(marks).byBlock,
            view
          )
        );
      }
      if (change === 'mount') {
        return (
          touched !== undefined &&
          touched.length > 0 &&
          touchedMarksOnMount(
            touched,
            markedKeys,
            indexed(marks).byBlock,
            held,
            lowestOf,
            view,
            editable
          )
        );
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

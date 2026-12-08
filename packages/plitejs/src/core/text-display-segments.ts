/** Half-open character span (`[start, end)`) within a text node used as input to text segmentation. */
export type TextSegmentSlice = Readonly<{
  end: number;
  start: number;
}>;

/** Contiguous text segment produced by partitioning a text string across overlapping slices. */
export type TextSegment<TSlice extends TextSegmentSlice = TextSegmentSlice> =
  Readonly<{
    active: readonly TSlice[];
    end: number;
    identity: string;
    start: number;
    text: string;
  }>;

/** Optional boundary, windowing, and identity callbacks for text segmentation. */
export type TextSegmentOptions<
  TSlice extends TextSegmentSlice = TextSegmentSlice,
> = Readonly<{
  extraBoundaries?: readonly number[];
  getIdentity?: (slice: TSlice, index: number) => string;
  windowEnd?: number;
  windowStart?: number;
}>;

/** Result of segmenting text, including the ordered segments and boundary visit count. */
export type TextSegmentPlan<
  TSlice extends TextSegmentSlice = TextSegmentSlice,
> = Readonly<{
  boundaryVisits: number;
  segments: ReadonlyArray<TextSegment<TSlice>>;
}>;

export type TextZeroWidthDisplay = Readonly<{
  isLineBreak: boolean;
  isVoid?: true;
  length?: number;
}>;

const clampOffset = (text: string, offset: number): number =>
  Math.max(0, Math.min(text.length, offset));

const defaultSliceIdentity = (_slice: TextSegmentSlice, index: number) =>
  String(index);

const compileOrderedNonOverlappingWindow = <TSlice extends TextSegmentSlice>(
  text: string,
  slices: readonly TSlice[],
  windowStart: number,
  windowEnd: number,
  getIdentity: (slice: TSlice, index: number) => string
): TextSegmentPlan<TSlice> | null => {
  const ranges: Array<{
    end: number;
    id: string;
    slice: TSlice;
    start: number;
  }> = [];
  let previousEnd = 0;

  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    const start = clampOffset(text, slice.start);
    const end = clampOffset(text, slice.end);

    if (end <= start) continue;
    if (start < previousEnd) return null;
    ranges.push({ end, id: getIdentity(slice, index), slice, start });
    previousEnd = end;
  }

  const segments: Array<TextSegment<TSlice>> = [];
  let cursor = 0;
  let previousBoundary = 'start';
  let boundaryVisits = 0;

  for (const { end, id, slice, start } of ranges) {
    if (start > cursor && cursor < windowEnd && start > windowStart) {
      const segStart = Math.max(cursor, windowStart);
      const segEnd = Math.min(start, windowEnd);

      segments.push({
        active: [],
        end: segEnd,
        identity: `gap:${previousBoundary}:start:${id}:0`,
        start: segStart,
        text: text.slice(segStart, segEnd),
      });
    }
    if (start < windowEnd && end > windowStart) {
      const segStart = Math.max(start, windowStart);
      const segEnd = Math.min(end, windowEnd);

      boundaryVisits += 2;
      segments.push({
        active: [slice],
        end: segEnd,
        identity: `active:${id}:0`,
        start: segStart,
        text: text.slice(segStart, segEnd),
      });
    }
    cursor = end;
    previousBoundary = `end:${id}`;
  }

  if (cursor < windowEnd) {
    const segStart = Math.max(cursor, windowStart);

    segments.push({
      active: [],
      end: windowEnd,
      identity: `gap:${previousBoundary}:end:0`,
      start: segStart,
      text: text.slice(segStart, windowEnd),
    });
  }

  return { boundaryVisits, segments };
};

export const segmentTextWindow = <TSlice extends TextSegmentSlice>(
  text: string,
  slices: readonly TSlice[],
  options?: TextSegmentOptions<TSlice>
): TextSegmentPlan<TSlice> => {
  const windowStart = options?.windowStart ?? 0;
  const windowEnd = options?.windowEnd ?? text.length;
  const extraBoundaries = options?.extraBoundaries;
  const hasExtraBoundaries =
    extraBoundaries !== undefined && extraBoundaries.length > 0;

  if (windowEnd <= windowStart) {
    return { boundaryVisits: 0, segments: [] };
  }

  if (slices.length === 0 && !hasExtraBoundaries) {
    return {
      boundaryVisits: 0,
      segments: [
        {
          active: [],
          end: windowEnd,
          identity: 'plain',
          start: windowStart,
          text: text.slice(windowStart, windowEnd),
        },
      ],
    };
  }

  const getIdentity = options?.getIdentity ?? defaultSliceIdentity;

  if (!hasExtraBoundaries) {
    const ordered = compileOrderedNonOverlappingWindow(
      text,
      slices,
      windowStart,
      windowEnd,
      getIdentity
    );

    if (ordered) return ordered;
  }

  // Event encoding per offset:
  //   [0 .. sliceCount - 1]           -> slice end
  //   [sliceCount .. 2*sliceCount - 1] -> slice start
  //   [2*sliceCount]                  -> extra split boundary (widget/replace)
  const sliceCount = slices.length;
  const eventStride = sliceCount * 2 + 2;
  const events: number[] = [];

  for (let index = 0; index < sliceCount; index += 1) {
    const slice = slices[index];
    const start = clampOffset(text, slice.start);
    const end = clampOffset(text, slice.end);

    if (end <= start) continue;
    events.push(start * eventStride + sliceCount + index);
    events.push(end * eventStride + index);
  }

  if (hasExtraBoundaries) {
    for (const boundary of extraBoundaries) {
      const offset = clampOffset(text, boundary);

      if (offset > 0 && offset < text.length) {
        events.push(offset * eventStride + sliceCount * 2);
      }
    }
  }

  events.sort((left, right) => left - right);

  const getEventOffset = (event: number) => Math.floor(event / eventStride);
  const readEvent = (event: number) => {
    const remainder = event % eventStride;

    if (remainder === sliceCount * 2) {
      return { kind: 'split' as const, sliceIndex: -1 };
    }
    if (remainder >= sliceCount) {
      return { kind: 'start' as const, sliceIndex: remainder - sliceCount };
    }

    return { kind: 'end' as const, sliceIndex: remainder };
  };

  const active = new Set<number>();
  const identityCounts = new Map<string, number>();
  const segments: Array<TextSegment<TSlice>> = [];
  let cursor = 0;
  let eventIndex = 0;
  let previousBoundary = 'start';

  while (
    eventIndex < events.length &&
    getEventOffset(events[eventIndex]) === 0
  ) {
    const event = readEvent(events[eventIndex]);

    if (event.kind === 'start') active.add(event.sliceIndex);
    else if (event.kind === 'end') active.delete(event.sliceIndex);
    eventIndex += 1;
  }

  while (cursor < windowEnd) {
    const nextOffset = Math.min(
      text.length,
      events[eventIndex] === undefined
        ? text.length
        : getEventOffset(events[eventIndex])
    );
    const boundaryEventStart = eventIndex;
    let nextEventIndex = eventIndex;

    while (
      nextEventIndex < events.length &&
      getEventOffset(events[nextEventIndex]) === nextOffset
    ) {
      nextEventIndex += 1;
    }

    if (nextOffset > cursor) {
      const activeIndexes = [...active].sort((left, right) => left - right);
      const activeSlices = activeIndexes.map((index) => slices[index]);
      let nextBoundary = '';

      for (
        let boundaryIndex = boundaryEventStart;
        boundaryIndex < nextEventIndex;
        boundaryIndex += 1
      ) {
        const event = readEvent(events[boundaryIndex]);

        if (event.kind === 'split') {
          nextBoundary += `${nextBoundary ? ',' : ''}split:${nextOffset}`;
          continue;
        }
        nextBoundary += `${nextBoundary ? ',' : ''}${event.kind}:${getIdentity(
          slices[event.sliceIndex],
          event.sliceIndex
        )}`;
      }
      if (!nextBoundary) nextBoundary = 'end';
      const identityBase =
        activeSlices.length > 0
          ? `active:${activeIndexes
              .map((index) => getIdentity(slices[index], index))
              .join(',')}`
          : `gap:${previousBoundary}:${nextBoundary}`;
      const identityCount = identityCounts.get(identityBase) ?? 0;

      identityCounts.set(identityBase, identityCount + 1);
      if (nextOffset > windowStart) {
        const segStart = Math.max(cursor, windowStart);
        const segEnd = Math.min(nextOffset, windowEnd);

        segments.push({
          active: activeSlices,
          end: segEnd,
          identity: `${identityBase}:${identityCount}`,
          start: segStart,
          text: text.slice(segStart, segEnd),
        });
      }
      previousBoundary = nextBoundary;
    }

    for (
      let boundaryIndex = boundaryEventStart;
      boundaryIndex < nextEventIndex;
      boundaryIndex += 1
    ) {
      const event = readEvent(events[boundaryIndex]);

      if (event.kind === 'start') active.add(event.sliceIndex);
      else if (event.kind === 'end') active.delete(event.sliceIndex);
    }
    cursor = nextOffset;
    eventIndex = nextEventIndex;
  }

  return { boundaryVisits: events.length, segments };
};

export const segmentText = <TSlice extends TextSegmentSlice>(
  text: string,
  slices: readonly TSlice[],
  options?: Omit<TextSegmentOptions<TSlice>, 'windowEnd' | 'windowStart'>
): ReadonlyArray<TextSegment<TSlice>> => {
  if (text.length === 0) {
    return [{ active: [], end: 0, identity: 'empty', start: 0, text: '' }];
  }

  return segmentTextWindow(text, slices, options).segments;
};

export const isTrailingDisplayNewline = (
  text: string,
  isLastSegment: boolean,
  isLastTextNode: boolean
): boolean => isLastTextNode && isLastSegment && text.endsWith('\n');

export const formatDOMStringText = (text: string, isTrailing: boolean) =>
  `${text}${isTrailing ? '\n' : ''}`;

export const formatDisplayedDOMStringData = (
  modelText: string,
  hasTrailingDisplayNewline: boolean
) => {
  if (modelText === '') return '\uFEFF';

  return hasTrailingDisplayNewline ? `${modelText}\n` : modelText;
};

export const resolveTextZeroWidthDisplay = ({
  isLastChild,
  parentIsBlockElement,
  parentIsEmptyText,
  parentIsVoid,
  parentVoidTextLength,
  text,
}: Readonly<{
  isLastChild: boolean;
  parentIsBlockElement: boolean;
  parentIsEmptyText: boolean;
  parentIsVoid: boolean;
  parentVoidTextLength?: number;
  text: string;
}>): TextZeroWidthDisplay => {
  if (parentIsVoid) {
    return {
      isLineBreak: false,
      isVoid: true,
      length: parentVoidTextLength ?? 0,
    };
  }

  if (text !== '') {
    return { isLineBreak: true };
  }

  if (parentIsBlockElement && isLastChild && parentIsEmptyText) {
    return { isLineBreak: true };
  }

  return { isLineBreak: false };
};

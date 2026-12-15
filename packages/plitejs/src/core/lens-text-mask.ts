import type { AnyEditor as Editor } from '../interfaces/editor';
import {
  ElementApi,
  type Element,
  type ReadElement,
} from '../interfaces/element';
import {
  EditorLensError,
  type EditorLensTextMask,
  type LensReadContext,
} from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { TextApi, type Text } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { type ProjectionLane, inheritNodeKey } from '../utils/node-keys';
import { jsonEqual } from './change/json';
import type { V4Step } from './change/v4/types';

/** Typed V4 stream unit distinguishing plain text slices from inline elements. */
export type TextMaskStreamUnit =
  | Readonly<{
      childIndex: number;
      kind: 'text';
      marks: Readonly<Record<string, unknown>>;
      text: string;
    }>
  | Readonly<{
      childIndex: number;
      id: string | undefined;
      kind: 'inline';
      node: Element;
    }>;

/** Compiled non-overlapping masked span mapping canonical `[cStart, cEnd)` to view `[vStart, vEnd)`. */
type CompiledTextMaskSpan = Readonly<{
  cEnd: number;
  cStart: number;
  canonicalUnits: readonly TextMaskStreamUnit[];
  coveredInlineIds: readonly string[];
  replacement: string;
  vEnd: number;
  vStart: number;
}>;

/** Compiled single-stage text-mask projection for one text-bearing element. */
export type CompiledElementTextMask = Readonly<{
  canonicalChildren: readonly Descendant[];
  canonicalLength: number;
  elementId: string | undefined;
  projectedChildren: readonly Descendant[];
  spans: readonly CompiledTextMaskSpan[];
  viewLength: number;
}>;

/** Ordered stage-stack (outer -> inner) of compiled text masks for one element. */
export type ElementTextMaskStack = readonly CompiledElementTextMask[];

export type OffsetAffinity = 'caret' | 'left' | 'right';

export const isTextBearingChildren = (
  children: readonly Descendant[]
): boolean => children.some((child) => TextApi.isText(child));

const extractTextMarks = (leaf: Text): Readonly<Record<string, unknown>> => {
  const marks: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(leaf)) {
    if (key === 'text') continue;
    marks[key] = value;
  }

  return Object.freeze(marks);
};

const sameMarks = (
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>
): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (!jsonEqual(left[key], right[key])) return false;
  }

  return true;
};

/** Build typed V4 stream units and the aligned plain string passed to `text.mask`. */
export const buildTypedTextStream = (
  children: readonly Descendant[]
): Readonly<{
  length: number;
  text: string;
  units: readonly TextMaskStreamUnit[];
}> => {
  const units: TextMaskStreamUnit[] = [];
  const parts: string[] = [];
  let length = 0;

  for (let i = 0; i < children.length; i += 1) {
    const child = getDefined(children[i]);

    if (ElementApi.isElement(child)) {
      const rawId = (child as Readonly<{ id?: unknown }>).id;

      units.push({
        childIndex: i,
        id: typeof rawId === 'string' && rawId.length > 0 ? rawId : undefined,
        kind: 'inline',
        node: child,
      });
      parts.push('\uFFFC');
      length += 1;
    } else {
      const leaf = child;

      units.push({
        childIndex: i,
        kind: 'text',
        marks: extractTextMarks(leaf),
        text: leaf.text,
      });
      parts.push(leaf.text);
      length += leaf.text.length;
    }
  }

  return { length, text: parts.join(''), units };
};

const sliceTypedUnits = (
  units: readonly TextMaskStreamUnit[],
  start: number,
  end: number
): Readonly<{
  coveredInlineIds: readonly string[];
  slice: readonly TextMaskStreamUnit[];
}> => {
  const slice: TextMaskStreamUnit[] = [];
  const inlineIds: string[] = [];
  let cursor = 0;

  for (const unit of units) {
    const unitLen = unit.kind === 'inline' ? 1 : unit.text.length;
    const unitEnd = cursor + unitLen;

    if (unitEnd <= start || cursor >= end) {
      cursor = unitEnd;
      continue;
    }
    if (unit.kind === 'inline') {
      slice.push(unit);
      if (unit.id) inlineIds.push(unit.id);
    } else {
      const cutStart = Math.max(0, start - cursor);
      const cutEnd = Math.min(unitLen, end - cursor);

      if (cutEnd > cutStart) {
        slice.push({
          childIndex: unit.childIndex,
          kind: 'text',
          marks: unit.marks,
          text: unit.text.slice(cutStart, cutEnd),
        });
      }
    }
    cursor = unitEnd;
  }

  return {
    coveredInlineIds: Object.freeze(inlineIds),
    slice: Object.freeze(slice),
  };
};

const appendTextLeaf = (
  out: Descendant[],
  text: string,
  marks: Readonly<Record<string, unknown>>
): void => {
  if (text.length === 0) return;
  const prev = out.at(-1);

  if (
    prev &&
    TextApi.isText(prev) &&
    sameMarks(extractTextMarks(prev), marks)
  ) {
    out[out.length - 1] = Object.freeze({
      ...marks,
      text: `${prev.text}${text}`,
    });

    return;
  }

  out.push(Object.freeze({ ...marks, text }));
};

/** Validate and normalize raw mask spans returned by `defineLens({ text: { mask } })`. */
const normalizeTextMasks = (
  raw: readonly EditorLensTextMask[],
  streamLength: number
): readonly EditorLensTextMask[] => {
  if (!Array.isArray(raw)) {
    throw new EditorLensError(
      'confinement-violation',
      'Lens text.mask must return an array of spans.'
    );
  }
  if (raw.length === 0) return Object.freeze([]);

  const validated: EditorLensTextMask[] = [];

  for (const span of raw) {
    if (typeof span !== 'object' || span === null) {
      throw new EditorLensError(
        'confinement-violation',
        'Lens text.mask span must be an object.'
      );
    }
    const { end, replacement, start } = span;

    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end > streamLength ||
      start >= end
    ) {
      throw new EditorLensError(
        'confinement-violation',
        `Lens text.mask span [${String(start)}, ${String(end)}) is invalid for stream length ${streamLength}.`
      );
    }
    if (typeof replacement !== 'string') {
      throw new EditorLensError(
        'confinement-violation',
        'Lens text.mask replacement must be a string.'
      );
    }
    validated.push({ end, replacement, start });
  }

  validated.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < validated.length; i += 1) {
    const prev = getDefined(validated[i - 1]);
    const curr = getDefined(validated[i]);

    if (curr.start < prev.end) {
      throw new EditorLensError(
        'confinement-violation',
        `Lens text.mask returned overlapping spans [${prev.start}, ${prev.end}) and [${curr.start}, ${curr.end}).`
      );
    }
  }

  return Object.freeze(validated);
};

/** Compile one stage's text-mask spans for a text-bearing element. */
const compileElementTextMask = (
  element: Element,
  maskFn: (
    text: string,
    element: ReadElement,
    ctx: LensReadContext
  ) => readonly EditorLensTextMask[],
  ctx: LensReadContext,
  canonicalSourceChildren?: readonly Descendant[]
): CompiledElementTextMask | null => {
  if (!isTextBearingChildren(element.children)) return null;

  const stream = buildTypedTextStream(element.children);
  const canonicalStream =
    canonicalSourceChildren && canonicalSourceChildren !== element.children
      ? buildTypedTextStream(canonicalSourceChildren)
      : stream;
  const rawSpans = maskFn(stream.text, element as ReadElement, ctx);
  const normalized = normalizeTextMasks(rawSpans, stream.length);

  if (normalized.length === 0) return null;

  const compiledSpans: CompiledTextMaskSpan[] = [];
  const projectedOut: Descendant[] = [];
  let delta = 0;
  let canonicalPos = 0;

  const emitUnmaskedRange = (from: number, to: number) => {
    if (to <= from) return;
    const { slice } = sliceTypedUnits(stream.units, from, to);

    for (const unit of slice) {
      if (unit.kind === 'inline') {
        projectedOut.push(unit.node);
      } else {
        appendTextLeaf(projectedOut, unit.text, unit.marks);
      }
    }
  };

  for (const span of normalized) {
    emitUnmaskedRange(canonicalPos, span.start);

    const vStart = span.start + delta;
    const vEnd = vStart + span.replacement.length;
    const { coveredInlineIds, slice } = sliceTypedUnits(
      canonicalStream.units,
      span.start,
      span.end
    );

    if (span.replacement.length > 0) {
      appendTextLeaf(projectedOut, span.replacement, Object.freeze({}));
    }

    compiledSpans.push(
      Object.freeze({
        cEnd: span.end,
        cStart: span.start,
        canonicalUnits: slice,
        coveredInlineIds,
        replacement: span.replacement,
        vEnd,
        vStart,
      })
    );

    delta += span.replacement.length - (span.end - span.start);
    canonicalPos = span.end;
  }

  emitUnmaskedRange(canonicalPos, stream.length);

  // Preserve valid Plite text-bearing invariant: at least one text leaf.
  if (
    projectedOut.length === 0 ||
    !projectedOut.some((n) => TextApi.isText(n))
  ) {
    projectedOut.push(Object.freeze({ text: '' }));
  }

  const rawId = (element as Readonly<{ id?: unknown }>).id;

  return Object.freeze({
    canonicalChildren: canonicalSourceChildren ?? element.children,
    canonicalLength: stream.length,
    elementId:
      typeof rawId === 'string' && rawId.length > 0 ? rawId : undefined,
    projectedChildren: Object.freeze(projectedOut),
    spans: Object.freeze(compiledSpans),
    viewLength: stream.length + delta,
  });
};

/** Recursively project a descendant tree through one stage's `text.mask`. */
export const projectChildrenWithTextMask = (
  children: readonly Descendant[],
  maskFn: (
    text: string,
    element: ReadElement,
    ctx: LensReadContext
  ) => readonly EditorLensTextMask[],
  ctx: LensReadContext,
  owner: Editor | null,
  lane: ProjectionLane,
  recordMask: (
    canonicalEl: Element,
    projectedEl: Element,
    mask: CompiledElementTextMask
  ) => void,
  onElementCloned?: (upstreamEl: Element, clonedEl: Element) => void
): readonly Descendant[] => {
  let changed = false;
  const nextChildren = children.map((child) => {
    if (!ElementApi.isElement(child)) return child;

    const projectedSubChildren = projectChildrenWithTextMask(
      child.children,
      maskFn,
      ctx,
      owner,
      lane,
      recordMask,
      onElementCloned
    );
    const workingEl: Element =
      projectedSubChildren === child.children
        ? child
        : Object.freeze({ ...child, children: projectedSubChildren });
    const compiled = compileElementTextMask(
      workingEl,
      maskFn,
      ctx,
      child.children
    );

    if (!compiled) {
      if (workingEl !== child) {
        changed = true;
        if (owner) inheritNodeKey(workingEl, child, owner, lane);
        onElementCloned?.(child, workingEl);
      }

      return workingEl;
    }

    changed = true;
    const maskedEl = Object.freeze({
      ...workingEl,
      children: compiled.projectedChildren,
    }) as Element;

    if (owner) inheritNodeKey(maskedEl, child, owner, lane);
    recordMask(child, maskedEl, compiled);

    return maskedEl;
  });

  return changed ? Object.freeze(nextChildren) : children;
};

/** Map a single-stage view stream offset to canonical offset with endpoint affinity. */
const mapViewOffsetToCanonicalSingle = (
  mask: CompiledElementTextMask,
  vOffset: number,
  affinity: OffsetAffinity
): number => {
  if (vOffset < 0 || vOffset > mask.viewLength) {
    throw new RangeError(
      `View stream offset ${vOffset} exceeds projected length ${mask.viewLength}.`
    );
  }

  let delta = 0;

  for (const span of mask.spans) {
    if (vOffset < span.vStart) {
      return vOffset - delta;
    }
    if (span.vStart === span.vEnd) {
      // Zero-width mask at `span.vStart`: caret is ambiguous; left/right range endpoints disambiguate.
      if (vOffset === span.vStart) {
        if (affinity === 'caret') {
          throw new EditorLensError(
            'gap-spanning-write',
            'Cannot place an edit directly on a zero-width masked text span.'
          );
        }
        if (affinity === 'left') {
          return span.cStart;
        }
        // affinity === 'right': continue past any touching zero-width masks or return cEnd.
        delta += span.replacement.length - (span.cEnd - span.cStart);
        continue;
      }
      delta += span.replacement.length - (span.cEnd - span.cStart);
      continue;
    }

    if (vOffset === span.vStart) {
      if (affinity === 'right') {
        // A range starting at vStart with non-empty length would enter the mask; callers check range first.
        return span.cStart;
      }
      return span.cStart;
    }
    if (vOffset > span.vStart && vOffset < span.vEnd) {
      throw new EditorLensError(
        'gap-spanning-write',
        'Cannot write inside a masked text span.'
      );
    }
    delta += span.replacement.length - (span.cEnd - span.cStart);
  }

  return vOffset - delta;
};

/**
 * Non-throwing outer coordinate expansion used strictly for composed mask provenance:
 * any inner span endpoint landing inside an outer replacement expands outward to cover
 * the outer masked span's canonical bounds.
 */
const expandViewOffsetToCanonicalOuter = (
  mask: CompiledElementTextMask,
  vOffset: number,
  side: 'end' | 'start'
): number => {
  let delta = 0;

  for (const span of mask.spans) {
    if (vOffset < span.vStart) {
      return vOffset - delta;
    }
    if (span.vStart === span.vEnd) {
      if (vOffset === span.vStart) {
        if (side === 'start') return span.cStart;
        delta += span.replacement.length - (span.cEnd - span.cStart);
        continue;
      }
      delta += span.replacement.length - (span.cEnd - span.cStart);
      continue;
    }
    if (vOffset >= span.vStart && vOffset <= span.vEnd) {
      if (vOffset === span.vStart && side === 'start') return span.cStart;
      if (vOffset === span.vEnd && side === 'end') {
        delta += span.replacement.length - (span.cEnd - span.cStart);
        continue;
      }
      if (vOffset > span.vStart && vOffset < span.vEnd) {
        return side === 'start' ? span.cStart : span.cEnd;
      }
      if (vOffset === span.vStart && side === 'end') return span.cStart;
    }
    delta += span.replacement.length - (span.cEnd - span.cStart);
  }

  return vOffset - delta;
};

/** Map a single-stage view range `[vOffset, vOffset + vLength)` to canonical coordinates. */
const mapViewRangeToCanonicalSingle = (
  mask: CompiledElementTextMask,
  vOffset: number,
  vLength: number
): Readonly<{ cLength: number; cOffset: number }> => {
  if (vOffset < 0 || vLength < 0 || vOffset + vLength > mask.viewLength) {
    throw new RangeError(
      `View stream range [${vOffset}, ${vOffset + vLength}) exceeds projected length ${mask.viewLength}.`
    );
  }
  if (vLength === 0) {
    const cOffset = mapViewOffsetToCanonicalSingle(mask, vOffset, 'caret');

    return { cLength: 0, cOffset };
  }

  const vEnd = vOffset + vLength;

  for (const span of mask.spans) {
    if (span.vStart === span.vEnd) {
      if (vOffset < span.vStart && vEnd > span.vStart) {
        throw new EditorLensError(
          'gap-spanning-write',
          'Cannot span a write across a hidden text span.'
        );
      }
      continue;
    }
    if (vOffset < span.vEnd && vEnd > span.vStart) {
      throw new EditorLensError(
        'gap-spanning-write',
        'Cannot modify or delete a masked text span.'
      );
    }
  }

  const cStart = mapViewOffsetToCanonicalSingle(mask, vOffset, 'right');
  const cEnd = mapViewOffsetToCanonicalSingle(mask, vEnd, 'left');

  if (cEnd - cStart !== vLength) {
    throw new EditorLensError(
      'gap-spanning-write',
      'Write range spans across a masked text span.'
    );
  }

  return { cLength: vLength, cOffset: cStart };
};

/** Map a canonical stream offset to view offset through one stage; `null` if strictly inside a mask. */
const mapCanonicalOffsetToViewSingle = (
  mask: CompiledElementTextMask,
  cOffset: number
): number | null => {
  if (cOffset < 0 || cOffset > mask.canonicalLength) return null;

  let delta = 0;

  for (const span of mask.spans) {
    if (cOffset < span.cStart) return cOffset + delta;
    if (cOffset === span.cStart) return span.vStart;
    if (cOffset > span.cStart && cOffset < span.cEnd) return null;
    if (cOffset === span.cEnd) return span.vEnd;
    delta += span.replacement.length - (span.cEnd - span.cStart);
  }

  return cOffset + delta;
};

/** Compose offset lift across an outer -> inner stage stack (lifts inner -> outer). */
export const mapViewOffsetToCanonical = (
  stack: ElementTextMaskStack,
  vOffset: number,
  affinity: OffsetAffinity
): number => {
  let offset = vOffset;

  for (let i = stack.length - 1; i >= 0; i -= 1) {
    offset = mapViewOffsetToCanonicalSingle(
      getDefined(stack[i]),
      offset,
      affinity
    );
  }

  return offset;
};

/** Compose range lift across an outer -> inner stage stack (lifts inner -> outer). */
export const mapViewRangeToCanonical = (
  stack: ElementTextMaskStack,
  vOffset: number,
  vLength: number
): Readonly<{ cLength: number; cOffset: number }> => {
  let offset = vOffset;
  let length = vLength;

  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const mapped = mapViewRangeToCanonicalSingle(
      getDefined(stack[i]),
      offset,
      length
    );

    offset = mapped.cOffset;
    length = mapped.cLength;
  }

  return { cLength: length, cOffset: offset };
};

/** Compose canonical -> view offset projection across an outer -> inner stage stack. */
export const mapCanonicalOffsetToView = (
  stack: ElementTextMaskStack,
  cOffset: number
): number | null => {
  let offset: number | null = cOffset;

  for (const stageMask of stack) {
    if (offset === null) return null;
    offset = mapCanonicalOffsetToViewSingle(stageMask, offset);
  }

  return offset;
};

/**
 * Return `true` when canonical text interval `[cStart, cEnd]` overlaps or falls
 * strictly inside any redacted span across the multi-stage text-mask stack.
 */
export const doesCanonicalRangeTouchTextMask = (
  stack: ElementTextMaskStack,
  cStart: number,
  cEnd: number
): boolean => {
  let start = Math.min(cStart, cEnd);
  let end = Math.max(cStart, cEnd);

  for (const stageMask of stack) {
    if (start === end) {
      const mapped = mapCanonicalOffsetToViewSingle(stageMask, start);

      if (mapped === null) return true;
      start = mapped;
      end = mapped;
      continue;
    }

    for (const span of stageMask.spans) {
      if (span.cEnd <= start) continue;
      if (span.cStart >= end) break;
      if (start < span.cEnd && end > span.cStart) {
        return true;
      }
    }

    const mappedStart = mapCanonicalOffsetToViewSingle(stageMask, start);
    const mappedEnd = mapCanonicalOffsetToViewSingle(stageMask, end);

    if (mappedStart === null || mappedEnd === null) return true;
    start = Math.min(mappedStart, mappedEnd);
    end = Math.max(mappedStart, mappedEnd);
  }

  return false;
};

/**
 * Project a canonical text range `[cStart, cEnd]` onto visible view-space
 * intervals through a multi-stage text-mask stack, clipping out masked spans.
 * Returns an empty array when the range lies entirely inside masked spans.
 */
export const mapCanonicalRangeToView = (
  stack: ElementTextMaskStack,
  cStart: number,
  cEnd: number
): ReadonlyArray<readonly [number, number]> => {
  let intervals: Array<readonly [number, number]> = [[cStart, cEnd]];

  for (const stageMask of stack) {
    const next: Array<readonly [number, number]> = [];

    for (const [a, b] of intervals) {
      if (a === b) {
        const mapped = mapCanonicalOffsetToViewSingle(stageMask, a);

        if (mapped !== null) next.push([mapped, mapped]);
        continue;
      }

      let cur = a;

      for (const span of stageMask.spans) {
        if (span.cEnd <= cur) continue;
        if (span.cStart >= b) break;
        if (cur < span.cStart) {
          const vs = mapCanonicalOffsetToViewSingle(stageMask, cur);
          const ve = mapCanonicalOffsetToViewSingle(stageMask, span.cStart);

          if (vs !== null && ve !== null) {
            next.push([Math.min(vs, ve), Math.max(vs, ve)]);
          }
        }
        cur = Math.max(cur, span.cEnd);
      }

      if (cur < b) {
        const vs = mapCanonicalOffsetToViewSingle(stageMask, cur);
        const ve = mapCanonicalOffsetToViewSingle(stageMask, b);

        if (vs !== null && ve !== null) {
          next.push([Math.min(vs, ve), Math.max(vs, ve)]);
        }
      }
    }

    intervals = next;
    if (intervals.length === 0) break;
  }

  return intervals;
};

/** Convert `(childIndex, leafOffset)` inside a text-bearing element's children into V4 stream offset. */
export const childPointToStreamOffset = (
  children: readonly Descendant[],
  childIndex: number,
  leafOffset: number
): number | null => {
  if (childIndex < 0 || childIndex >= children.length) return null;

  let streamOffset = 0;

  for (let i = 0; i < childIndex; i += 1) {
    const child = getDefined(children[i]);

    streamOffset += ElementApi.isElement(child) ? 1 : child.text.length;
  }

  const target = getDefined(children[childIndex]);

  if (ElementApi.isElement(target)) {
    return streamOffset;
  }
  const clamped = Math.max(0, Math.min(leafOffset, target.text.length));

  return streamOffset + clamped;
};

/** Convert a V4 stream offset back into `(childIndex, leafOffset)` inside a text-bearing element. */
export const streamOffsetToChildPoint = (
  children: readonly Descendant[],
  streamOffset: number
): Readonly<{ childIndex: number; leafOffset: number }> | null => {
  let cursor = 0;
  let lastTextIdx = -1;

  for (let i = 0; i < children.length; i += 1) {
    const child = getDefined(children[i]);

    if (ElementApi.isElement(child)) {
      if (streamOffset === cursor && lastTextIdx !== -1) {
        const prev = getDefined(children[lastTextIdx]) as Text;

        return { childIndex: lastTextIdx, leafOffset: prev.text.length };
      }
      cursor += 1;
      continue;
    }

    lastTextIdx = i;
    const end = cursor + child.text.length;

    if (streamOffset >= cursor && streamOffset <= end) {
      return { childIndex: i, leafOffset: streamOffset - cursor };
    }
    cursor = end;
  }

  if (lastTextIdx !== -1) {
    const last = getDefined(children[lastTextIdx]) as Text;

    return { childIndex: lastTextIdx, leafOffset: last.text.length };
  }

  return null;
};

/**
 * Resolve the text child index at `streamOffset`. When `preferRight` is true
 * (non-empty leaf start), matches `[cursor, end)` so a boundary between adjacent
 * text leaves picks the right-hand leaf instead of the preceding leaf's end.
 */
export const streamOffsetToTextChildIndex = (
  children: readonly Descendant[],
  streamOffset: number,
  preferRight: boolean
): number | null => {
  if (preferRight) {
    let cursor = 0;

    for (let i = 0; i < children.length; i += 1) {
      const child = getDefined(children[i]);

      if (ElementApi.isElement(child)) {
        cursor += 1;
        continue;
      }

      const end = cursor + child.text.length;

      if (streamOffset >= cursor && streamOffset < end) {
        return i;
      }
      cursor = end;
    }
  }

  return streamOffsetToChildPoint(children, streamOffset)?.childIndex ?? null;
};

/** Locate the inline `Element` child sitting at exact V4 `streamOffset`, if any. */
export const streamOffsetToInlineChildIndex = (
  children: readonly Descendant[],
  streamOffset: number
): number | null => {
  let cursor = 0;

  for (let i = 0; i < children.length; i += 1) {
    const child = getDefined(children[i]);

    if (ElementApi.isElement(child)) {
      if (cursor === streamOffset) return i;
      cursor += 1;
    } else {
      cursor += child.text.length;
    }
  }

  return null;
};

/** Convert a view child index inside a masked text-bearing element into a canonical child insertion index. */
export const mapViewChildIndexToCanonical = (
  stack: ElementTextMaskStack,
  vChildIndex: number
): number => {
  const innermost = stack.at(-1);

  if (!innermost) return vChildIndex;

  let streamOffset = 0;

  for (
    let i = 0;
    i < Math.min(vChildIndex, innermost.projectedChildren.length);
    i += 1
  ) {
    const child = getDefined(innermost.projectedChildren[i]);

    streamOffset += ElementApi.isElement(child) ? 1 : child.text.length;
  }

  const cOffset = mapViewOffsetToCanonical(stack, streamOffset, 'caret');
  const outermost = getDefined(stack[0]);
  let cursor = 0;

  for (let i = 0; i < outermost.canonicalChildren.length; i += 1) {
    if (cursor >= cOffset) return i;
    const child = getDefined(outermost.canonicalChildren[i]);

    cursor += ElementApi.isElement(child) ? 1 : child.text.length;
  }

  return outermost.canonicalChildren.length;
};

export type TransformTextMaskExtra = Readonly<{
  inlineLength?: number;
  inlineOffset?: number;
  rightCanonicalChildren?: readonly Descendant[];
  sourceInlineOffset?: number;
}>;

/** Shift a compiled mask stack across one lifted canonical step on the same element. */
export const transformTextMaskStackAcrossStep = (
  stack: ElementTextMaskStack,
  step: V4Step,
  nextCanonicalChildren: readonly Descendant[],
  extra?: TransformTextMaskExtra
): Readonly<{
  rightSplitStack?: ElementTextMaskStack;
  stack: ElementTextMaskStack;
}> => {
  if (stack.length === 0) return { stack };

  let shiftAt = -1;
  let shiftRangeEnd = -1;
  let shiftDelta = 0;

  if (step.op === 'insert_text') {
    shiftAt = step.offset;
    shiftDelta = step.text.length;
  } else if (step.op === 'delete_text') {
    shiftAt = step.offset;
    shiftRangeEnd = step.offset + step.length;
    shiftDelta = -step.length;
  } else if (step.op === 'wrap_inline') {
    shiftAt = step.offset;
    shiftRangeEnd = step.offset + step.length;
    shiftDelta = 1 - step.length;
  } else if (
    step.op === 'unwrap_inline' &&
    extra?.inlineOffset !== undefined &&
    extra?.inlineLength !== undefined
  ) {
    shiftAt = extra.inlineOffset;
    shiftRangeEnd = extra.inlineOffset + 1;
    shiftDelta = extra.inlineLength - 1;
  } else if (
    (step.op === 'remove_node' || step.op === 'move_node') &&
    extra?.sourceInlineOffset !== undefined
  ) {
    shiftAt = extra.sourceInlineOffset;
    shiftRangeEnd = extra.sourceInlineOffset + 1;
    shiftDelta = -1;
  } else if (
    (step.op === 'insert_node' || step.op === 'move_node') &&
    'offset' in step.to
  ) {
    shiftAt = step.to.offset;
    shiftDelta = 1;
  } else if (step.op === 'split_node') {
    let curSplitAt = step.at;
    const leftStack: CompiledElementTextMask[] = [];
    const rightStack: CompiledElementTextMask[] = [];
    const rightChildren =
      extra?.rightCanonicalChildren ?? nextCanonicalChildren;

    for (const mask of stack) {
      const leftSpans: CompiledTextMaskSpan[] = [];
      const rightSpans: CompiledTextMaskSpan[] = [];
      let leftDelta = 0;
      let rightDelta = 0;

      for (const span of mask.spans) {
        if (span.cEnd <= curSplitAt) {
          leftSpans.push(span);
          leftDelta += span.replacement.length - (span.cEnd - span.cStart);
        } else if (span.cStart >= curSplitAt) {
          const ncStart = span.cStart - curSplitAt;
          const ncEnd = span.cEnd - curSplitAt;
          const nvStart = ncStart + rightDelta;
          const nvEnd = nvStart + span.replacement.length;

          rightSpans.push(
            Object.freeze({
              ...span,
              cEnd: ncEnd,
              cStart: ncStart,
              vEnd: nvEnd,
              vStart: nvStart,
            })
          );
          rightDelta += span.replacement.length - (ncEnd - ncStart);
        } else {
          throw new EditorLensError(
            'gap-spanning-write',
            'Cannot split inside a masked text span.'
          );
        }
      }

      const nextStageSplitAt = curSplitAt + leftDelta;

      if (leftSpans.length > 0) {
        leftStack.push(
          Object.freeze({
            ...mask,
            canonicalChildren: nextCanonicalChildren,
            canonicalLength: curSplitAt,
            spans: Object.freeze(leftSpans),
            viewLength: nextStageSplitAt,
          })
        );
      }
      if (rightSpans.length > 0) {
        const rightLen = Math.max(0, mask.canonicalLength - curSplitAt);

        rightStack.push(
          Object.freeze({
            ...mask,
            canonicalChildren: rightChildren,
            canonicalLength: rightLen,
            elementId: step.newId,
            spans: Object.freeze(rightSpans),
            viewLength: rightLen + rightDelta,
          })
        );
      }
      curSplitAt = nextStageSplitAt;
    }

    return {
      ...(rightStack.length > 0
        ? { rightSplitStack: Object.freeze(rightStack) }
        : {}),
      stack: Object.freeze(leftStack),
    };
  } else {
    return { stack };
  }

  if (shiftAt < 0 || shiftDelta === 0) return { stack };

  // Propagate the canonical shift stage-by-stage (outer -> inner).
  let currentStageShiftAt = shiftAt;
  let currentStageRangeEnd = shiftRangeEnd;
  const nextStages: CompiledElementTextMask[] = [];

  for (const mask of stack) {
    let deltaBefore = 0;
    const nextSpans: CompiledTextMaskSpan[] = [];
    const effectiveEnd =
      currentStageRangeEnd >= 0 ? currentStageRangeEnd : currentStageShiftAt;

    for (const span of mask.spans) {
      if (span.cEnd <= currentStageShiftAt) {
        nextSpans.push(span);
        deltaBefore += span.replacement.length - (span.cEnd - span.cStart);
      } else if (span.cStart >= effectiveEnd) {
        const ncStart = span.cStart + shiftDelta;
        const ncEnd = span.cEnd + shiftDelta;

        nextSpans.push(
          Object.freeze({
            ...span,
            cEnd: ncEnd,
            cStart: ncStart,
            vEnd: span.vEnd + shiftDelta,
            vStart: span.vStart + shiftDelta,
          })
        );
      } else {
        throw new EditorLensError(
          'non-interference',
          'Step attempted to mutate interior of a masked text span.'
        );
      }
    }

    const viewShiftAt = currentStageShiftAt + deltaBefore;
    const viewRangeEnd =
      currentStageRangeEnd >= 0 ? currentStageRangeEnd + deltaBefore : -1;

    nextStages.push(
      Object.freeze({
        ...mask,
        canonicalChildren: nextCanonicalChildren,
        canonicalLength: mask.canonicalLength + shiftDelta,
        spans: Object.freeze(nextSpans),
        viewLength: mask.viewLength + shiftDelta,
      })
    );
    currentStageShiftAt = viewShiftAt;
    currentStageRangeEnd = viewRangeEnd;
  }

  return { stack: Object.freeze(nextStages) };
};

/**
 * Merge `sourceStack` onto `targetStack` when `join_nodes` appends `source`'s children
 * onto `target` at canonical length `targetLengthBefore`.
 */
export const mergeTextMaskStacksOnJoin = (
  targetId: string,
  targetStack: ElementTextMaskStack | undefined,
  sourceStack: ElementTextMaskStack | undefined,
  targetLengthBefore: number,
  sourceLengthBefore: number,
  nextCanonicalChildren: readonly Descendant[]
): ElementTextMaskStack => {
  const stageCount = Math.max(
    targetStack?.length ?? 0,
    sourceStack?.length ?? 0
  );

  if (stageCount === 0) return Object.freeze([]);

  const mergedStages: CompiledElementTextMask[] = [];
  let curTargetLen = targetLengthBefore;
  let curSourceLen = sourceLengthBefore;

  for (let i = 0; i < stageCount; i += 1) {
    const tMask = targetStack?.[i];
    const sMask = sourceStack?.[i];
    const spans: CompiledTextMaskSpan[] = [];
    let delta = 0;

    if (tMask) {
      for (const span of tMask.spans) {
        spans.push(span);
        delta += span.replacement.length - (span.cEnd - span.cStart);
      }
    }
    const targetViewLen = curTargetLen + delta;
    let sourceDelta = 0;

    if (sMask) {
      for (const span of sMask.spans) {
        const ncStart = curTargetLen + span.cStart;
        const ncEnd = curTargetLen + span.cEnd;
        const nvStart = ncStart + delta + sourceDelta;
        const nvEnd = nvStart + span.replacement.length;

        spans.push(
          Object.freeze({
            ...span,
            cEnd: ncEnd,
            cStart: ncStart,
            vEnd: nvEnd,
            vStart: nvStart,
          })
        );
        sourceDelta += span.replacement.length - (ncEnd - ncStart);
      }
    }
    const totalCanonical = curTargetLen + curSourceLen;
    const totalView = totalCanonical + delta + sourceDelta;

    mergedStages.push(
      Object.freeze({
        canonicalChildren: nextCanonicalChildren,
        canonicalLength: totalCanonical,
        elementId: targetId,
        projectedChildren: Object.freeze([]),
        spans: Object.freeze(spans),
        viewLength: totalView,
      })
    );
    curTargetLen = targetViewLen;
    curSourceLen += sourceDelta;
  }

  return Object.freeze(mergedStages);
};

/**
 * Verify whether `element` or any descendant element has any active masked text spans
 * in `elementTextMasks`.
 */
export const subtreeHasMaskedText = (
  node: Descendant,
  elementTextMasks: ReadonlyMap<string, ElementTextMaskStack>,
  maskedRefs?: WeakMap<Element, ElementTextMaskStack>
): boolean => {
  if (!ElementApi.isElement(node)) return false;
  const rawId = (node as Readonly<{ id?: unknown }>).id;

  if (typeof rawId === 'string' && elementTextMasks.has(rawId)) return true;
  if (maskedRefs?.has(node)) return true;

  return node.children.some((child) =>
    subtreeHasMaskedText(child, elementTextMasks, maskedRefs)
  );
};

/** Check whether deleting canonical range `[cOffset, cOffset + cLength)` covers an inline with masked text. */
export const deleteRangeCoversMaskedInline = (
  children: readonly Descendant[],
  cOffset: number,
  cLength: number,
  elementTextMasks: ReadonlyMap<string, ElementTextMaskStack>,
  maskedRefs?: WeakMap<Element, ElementTextMaskStack>
): boolean => {
  if (cLength <= 0) return false;

  const end = cOffset + cLength;
  let cursor = 0;

  for (const child of children) {
    if (
      ElementApi.isElement(child) &&
      cursor >= cOffset &&
      cursor < end &&
      subtreeHasMaskedText(child, elementTextMasks, maskedRefs)
    ) {
      return true;
    }
    cursor += ElementApi.isElement(child) ? 1 : child.text.length;
  }

  return false;
};

/** Tracked protected canonical text slice used for complement provenance verification. */
export type TrackedProtectedSlice = Readonly<{
  cEnd: number;
  cStart: number;
  canonicalUnits: readonly TextMaskStreamUnit[];
  coveredInlineIds: readonly string[];
  elementId: string;
}>;

/**
 * Collect every protected canonical slice across all stages of `elementTextMasks`
 * before a write executes (outermost canonical coordinates).
 */
export const collectProtectedSlices = (
  elementTextMasks: ReadonlyMap<string, ElementTextMaskStack>
): Map<string, readonly TrackedProtectedSlice[]> => {
  const out = new Map<string, readonly TrackedProtectedSlice[]>();

  for (const [elementId, stack] of elementTextMasks) {
    if (stack.length === 0) continue;

    // Collect every stage's spans projected back into canonical element coordinates.
    const slices: TrackedProtectedSlice[] = [];
    const canonicalStream = buildTypedTextStream(
      getDefined(stack[0]).canonicalChildren
    );

    for (let stageIdx = 0; stageIdx < stack.length; stageIdx += 1) {
      const stageMask = getDefined(stack[stageIdx]);

      for (const span of stageMask.spans) {
        let { cEnd, cStart } = span;

        for (let up = stageIdx - 1; up >= 0; up -= 1) {
          const parentMask = getDefined(stack[up]);

          cStart = expandViewOffsetToCanonicalOuter(
            parentMask,
            cStart,
            'start'
          );
          cEnd = expandViewOffsetToCanonicalOuter(parentMask, cEnd, 'end');
        }

        const { coveredInlineIds, slice } = sliceTypedUnits(
          canonicalStream.units,
          cStart,
          cEnd
        );

        slices.push(
          Object.freeze({
            cEnd,
            cStart,
            canonicalUnits: slice,
            coveredInlineIds,
            elementId,
          })
        );
      }
    }

    if (slices.length > 0) {
      out.set(elementId, Object.freeze(slices));
    }
  }

  return out;
};

const unitsEqual = (
  left: readonly TextMaskStreamUnit[],
  right: readonly TextMaskStreamUnit[]
): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = getDefined(left[i]);
    const b = getDefined(right[i]);

    if (a.kind !== b.kind) return false;
    if (a.kind === 'inline' && b.kind === 'inline') {
      if (a.id !== b.id || !jsonEqual(a.node, b.node)) return false;
    } else if (
      a.kind === 'text' &&
      b.kind === 'text' &&
      (a.text !== b.text || !sameMarks(a.marks, b.marks))
    ) {
      return false;
    }
  }

  return true;
};

/**
 * Compute canonical covered intervals `[cStart, cEnd)` from an element's composed mask stack.
 */
const canonicalCoveredIntervalsOfStack = (
  stack: ElementTextMaskStack
): ReadonlyArray<Readonly<{ cEnd: number; cStart: number }>> => {
  const intervals: Array<Readonly<{ cEnd: number; cStart: number }>> = [];

  for (let stageIdx = 0; stageIdx < stack.length; stageIdx += 1) {
    const stageMask = getDefined(stack[stageIdx]);

    for (const span of stageMask.spans) {
      let { cEnd, cStart } = span;

      for (let up = stageIdx - 1; up >= 0; up -= 1) {
        const parentMask = getDefined(stack[up]);

        cStart = expandViewOffsetToCanonicalOuter(parentMask, cStart, 'start');
        cEnd = expandViewOffsetToCanonicalOuter(parentMask, cEnd, 'end');
      }
      intervals.push({ cEnd, cStart });
    }
  }

  intervals.sort((a, b) => a.cStart - b.cStart || a.cEnd - b.cEnd);
  const merged: Array<{ cEnd: number; cStart: number }> = [];

  for (const iv of intervals) {
    const last = merged.at(-1);

    if (last && iv.cStart <= last.cEnd) {
      last.cEnd = Math.max(last.cEnd, iv.cEnd);
    } else {
      merged.push({ ...iv });
    }
  }

  return merged;
};

type TrackedStreamSlot =
  | { id: string; kind: 'inline' }
  | { kind: 'text'; length: number };

const normalizeTrackedSlots = (
  slots: readonly TrackedStreamSlot[]
): TrackedStreamSlot[] => {
  const out: TrackedStreamSlot[] = [];

  for (const slot of slots) {
    if (slot.kind === 'text') {
      if (slot.length <= 0) continue;
      const last = out.at(-1);

      if (last && last.kind === 'text') {
        last.length += slot.length;
      } else {
        out.push({ kind: 'text', length: slot.length });
      }
    } else {
      out.push({ id: slot.id, kind: 'inline' });
    }
  }

  return out;
};

const trackedSlotsLength = (slots: readonly TrackedStreamSlot[]): number => {
  let len = 0;

  for (const slot of slots) {
    len += slot.kind === 'text' ? slot.length : 1;
  }

  return len;
};

const spliceTrackedSlots = (
  slots: readonly TrackedStreamSlot[],
  start: number,
  deleteCount: number,
  insert: readonly TrackedStreamSlot[]
): Readonly<{
  next: TrackedStreamSlot[];
  removed: TrackedStreamSlot[];
}> => {
  const end = start + deleteCount;
  const before: TrackedStreamSlot[] = [];
  const removed: TrackedStreamSlot[] = [];
  const after: TrackedStreamSlot[] = [];
  let cursor = 0;

  for (const slot of slots) {
    const slotLen = slot.kind === 'text' ? slot.length : 1;
    const slotEnd = cursor + slotLen;

    if (slotEnd <= start) {
      before.push(slot);
    } else if (cursor >= end) {
      after.push(slot);
    } else if (slot.kind === 'text') {
      const pre = Math.max(0, start - cursor);
      const post = Math.max(0, slotEnd - end);
      const del = slotLen - pre - post;

      if (pre > 0) before.push({ kind: 'text', length: pre });
      if (del > 0) removed.push({ kind: 'text', length: del });
      if (post > 0) after.push({ kind: 'text', length: post });
    } else {
      removed.push(slot);
    }
    cursor = slotEnd;
  }

  return {
    next: normalizeTrackedSlots([...before, ...insert, ...after]),
    removed: normalizeTrackedSlots(removed),
  };
};

const findInlineSlotOffset = (
  slots: readonly TrackedStreamSlot[],
  inlineId: string
): number | null => {
  let cursor = 0;

  for (const slot of slots) {
    if (slot.kind === 'inline') {
      if (slot.id === inlineId) return cursor;
      cursor += 1;
    } else {
      cursor += slot.length;
    }
  }

  return null;
};

const advanceTrackedSlicesAcrossSteps = (
  beforeSlicesByElement: ReadonlyMap<string, readonly TrackedProtectedSlice[]>,
  liftedSteps: readonly V4Step[],
  beforeDoc: Readonly<{
    children: readonly Descendant[];
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>
): Map<string, readonly TrackedProtectedSlice[]> => {
  type MutableSlice = {
    cEnd: number;
    cStart: number;
    canonicalUnits: readonly TextMaskStreamUnit[];
    coveredInlineIds: readonly string[];
    elementId: string;
  };
  const active: MutableSlice[] = [];
  const elementSlots = new Map<string, TrackedStreamSlot[]>();
  const inlineToParent = new Map<string, string>();

  const indexNodes = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      const rawId = (node as Readonly<{ id?: unknown }>).id;

      if (
        typeof rawId === 'string' &&
        rawId.length > 0 &&
        isTextBearingChildren(node.children)
      ) {
        const slots: TrackedStreamSlot[] = [];

        for (const child of node.children) {
          if (ElementApi.isElement(child)) {
            const childId = (child as Readonly<{ id?: unknown }>).id;
            const idStr = typeof childId === 'string' ? childId : '';

            slots.push({ id: idStr, kind: 'inline' });
            if (idStr.length > 0) inlineToParent.set(idStr, rawId);
          } else {
            slots.push({ kind: 'text', length: child.text.length });
          }
        }
        elementSlots.set(rawId, normalizeTrackedSlots(slots));
      }
      indexNodes(node.children);
    }
  };

  indexNodes(beforeDoc.children);
  if (beforeDoc.roots) {
    for (const children of Object.values(beforeDoc.roots)) {
      indexNodes(children);
    }
  }

  for (const slices of beforeSlicesByElement.values()) {
    for (const s of slices) {
      active.push({ ...s });
    }
  }

  const shiftElement = (
    elId: string,
    at: number,
    rangeEnd: number,
    delta: number
  ) => {
    for (const s of active) {
      if (s.elementId !== elId) continue;
      if (s.cEnd <= at) continue;
      if (s.cStart >= rangeEnd) {
        s.cStart += delta;
        s.cEnd += delta;
      } else {
        throw new EditorLensError(
          'non-interference',
          `Write would mutate or delete protected text in element "${elId}".`
        );
      }
    }
  };

  const rebindInlineParents = (
    slots: readonly TrackedStreamSlot[],
    parentId: string | null
  ) => {
    for (const slot of slots) {
      if (slot.kind === 'inline' && slot.id.length > 0) {
        if (parentId === null) {
          inlineToParent.delete(slot.id);
        } else {
          inlineToParent.set(slot.id, parentId);
        }
      }
    }
  };

  for (const step of liftedSteps) {
    switch (step.op) {
      case 'insert_text': {
        const cur = elementSlots.get(step.target);

        if (cur) {
          const { next } = spliceTrackedSlots(cur, step.offset, 0, [
            { kind: 'text', length: step.text.length },
          ]);

          elementSlots.set(step.target, next);
        }
        shiftElement(step.target, step.offset, step.offset, step.text.length);
        break;
      }
      case 'delete_text': {
        const cur = elementSlots.get(step.target);

        if (cur) {
          const { next, removed } = spliceTrackedSlots(
            cur,
            step.offset,
            step.length,
            []
          );

          rebindInlineParents(removed, null);
          elementSlots.set(step.target, next);
        }
        shiftElement(
          step.target,
          step.offset,
          step.offset + step.length,
          -step.length
        );
        break;
      }
      case 'format_text': {
        const end = step.offset + step.length;

        for (const s of active) {
          if (s.elementId !== step.target) continue;
          if (step.offset < s.cEnd && end > s.cStart) {
            throw new EditorLensError(
              'non-interference',
              `Write would format protected text in element "${step.target}".`
            );
          }
        }
        break;
      }
      case 'wrap_inline': {
        const wrapId = (step.node as Readonly<{ id?: unknown }>).id;
        const idStr = typeof wrapId === 'string' ? wrapId : '';
        const cur = elementSlots.get(step.target);

        if (cur) {
          const { next, removed } = spliceTrackedSlots(
            cur,
            step.offset,
            step.length,
            [{ id: idStr, kind: 'inline' }]
          );

          elementSlots.set(step.target, next);
          if (idStr.length > 0) {
            inlineToParent.set(idStr, step.target);
            elementSlots.set(idStr, removed);
            rebindInlineParents(removed, idStr);
          }
        }
        shiftElement(
          step.target,
          step.offset,
          step.offset + step.length,
          1 - step.length
        );
        break;
      }
      case 'unwrap_inline': {
        const cur = elementSlots.get(step.parent);
        const offset = cur ? findInlineSlotOffset(cur, step.id) : null;

        if (cur && offset !== null) {
          const inner = elementSlots.get(step.id) ?? [];
          const innerLen = trackedSlotsLength(inner);
          const { next } = spliceTrackedSlots(cur, offset, 1, inner);

          elementSlots.set(step.parent, next);
          rebindInlineParents(inner, step.parent);
          inlineToParent.delete(step.id);
          elementSlots.delete(step.id);
          shiftElement(step.parent, offset, offset + 1, innerLen - 1);
        }
        break;
      }
      case 'insert_node': {
        if ('id' in step.to && 'offset' in step.to) {
          const rawId = (step.node as Readonly<{ id?: unknown }>).id;
          const idStr = typeof rawId === 'string' ? rawId : '';
          const cur = elementSlots.get(step.to.id);

          if (cur) {
            const { next } = spliceTrackedSlots(cur, step.to.offset, 0, [
              { id: idStr, kind: 'inline' },
            ]);

            elementSlots.set(step.to.id, next);
          }
          if (idStr.length > 0) {
            inlineToParent.set(idStr, step.to.id);
          }
          if (ElementApi.isElement(step.node)) {
            indexNodes([step.node]);
          }
          shiftElement(step.to.id, step.to.offset, step.to.offset, 1);
        } else if (ElementApi.isElement(step.node)) {
          indexNodes([step.node]);
        }
        break;
      }
      case 'move_node': {
        const srcParent = inlineToParent.get(step.id);

        if (srcParent !== undefined) {
          const srcCur = elementSlots.get(srcParent);
          const srcOffset = srcCur
            ? findInlineSlotOffset(srcCur, step.id)
            : null;

          if (srcCur && srcOffset !== null) {
            const { next } = spliceTrackedSlots(srcCur, srcOffset, 1, []);

            elementSlots.set(srcParent, next);
            inlineToParent.delete(step.id);
            shiftElement(srcParent, srcOffset, srcOffset + 1, -1);
          }
        }
        if ('id' in step.to && 'offset' in step.to) {
          const dstCur = elementSlots.get(step.to.id);

          if (dstCur) {
            const { next } = spliceTrackedSlots(dstCur, step.to.offset, 0, [
              { id: step.id, kind: 'inline' },
            ]);

            elementSlots.set(step.to.id, next);
          }
          inlineToParent.set(step.id, step.to.id);
          shiftElement(step.to.id, step.to.offset, step.to.offset, 1);
        }
        break;
      }
      case 'split_node': {
        const cur = elementSlots.get(step.id);

        if (cur) {
          const totalLen = trackedSlotsLength(cur);
          const { next: left, removed: right } = spliceTrackedSlots(
            cur,
            step.at,
            Math.max(0, totalLen - step.at),
            []
          );

          elementSlots.set(step.id, left);
          elementSlots.set(step.newId, right);
          rebindInlineParents(right, step.newId);
        }
        for (const s of active) {
          if (s.elementId !== step.id) continue;
          if (s.cEnd <= step.at) continue;
          if (s.cStart >= step.at) {
            s.elementId = step.newId;
            s.cStart -= step.at;
            s.cEnd -= step.at;
          } else {
            throw new EditorLensError(
              'non-interference',
              `Write would split protected text in element "${step.id}".`
            );
          }
        }
        break;
      }
      case 'join_nodes': {
        const targetSlots = elementSlots.get(step.target) ?? [];
        const sourceSlots = elementSlots.get(step.source) ?? [];
        const targetLen = trackedSlotsLength(targetSlots);

        elementSlots.set(
          step.target,
          normalizeTrackedSlots([...targetSlots, ...sourceSlots])
        );
        rebindInlineParents(sourceSlots, step.target);
        elementSlots.delete(step.source);
        for (const s of active) {
          if (s.elementId !== step.source) continue;
          s.elementId = step.target;
          s.cStart += targetLen;
          s.cEnd += targetLen;
        }
        break;
      }
      case 'remove_node': {
        for (const s of active) {
          if (s.elementId === step.id) {
            throw new EditorLensError(
              'non-interference',
              `Write would remove protected text element "${step.id}".`
            );
          }
        }
        const srcParent = inlineToParent.get(step.id);

        if (srcParent !== undefined) {
          const srcCur = elementSlots.get(srcParent);
          const srcOffset = srcCur
            ? findInlineSlotOffset(srcCur, step.id)
            : null;

          if (srcCur && srcOffset !== null) {
            const { next } = spliceTrackedSlots(srcCur, srcOffset, 1, []);

            elementSlots.set(srcParent, next);
            inlineToParent.delete(step.id);
            elementSlots.delete(step.id);
            shiftElement(srcParent, srcOffset, srcOffset + 1, -1);
          }
        }
        break;
      }
      default: {
        break;
      }
    }
  }

  const out = new Map<string, TrackedProtectedSlice[]>();

  for (const s of active) {
    const list = out.get(s.elementId) ?? [];

    list.push(Object.freeze({ ...s }));
    out.set(s.elementId, list);
  }

  return out;
};

/**
 * Complement Provenance Postcondition:
 * Verify that every protected canonical text slice from `before` survived byte-identically
 * at its tracked canonical offset in `after` AND remains completely covered by `after`'s
 * active text masks (blocking contextual regex boundary unmasking and chosen-plaintext
 * duplicate-word substitution).
 */
export const verifyProtectedTextSlicesPreserved = (
  beforeSlicesByElement: ReadonlyMap<string, readonly TrackedProtectedSlice[]>,
  findAfterElementById: (id: string) => Element | null,
  afterMasksByElement: ReadonlyMap<string, ElementTextMaskStack>,
  splitTargets?: ReadonlyMap<string, readonly string[]>,
  tracking?: Readonly<{
    beforeDoc: Readonly<{
      children: readonly Descendant[];
      roots?: Readonly<Record<string, readonly Descendant[]>>;
    }>;
    liftedSteps: readonly V4Step[];
  }>
): void => {
  if (tracking && tracking.liftedSteps.length > 0) {
    const expectedByElement = advanceTrackedSlicesAcrossSteps(
      beforeSlicesByElement,
      tracking.liftedSteps,
      tracking.beforeDoc
    );

    for (const [elId, expectedSlices] of expectedByElement) {
      const el = findAfterElementById(elId);

      if (!el || !isTextBearingChildren(el.children)) {
        throw new EditorLensError(
          'non-interference',
          `Write would delete or unmask protected text in element "${elId}".`
        );
      }
      const stack = afterMasksByElement.get(elId);

      if (!stack || stack.length === 0) {
        throw new EditorLensError(
          'non-interference',
          `Write would unmask protected text in element "${elId}".`
        );
      }
      const covered = canonicalCoveredIntervalsOfStack(stack);
      const stream = buildTypedTextStream(el.children);

      for (const slice of expectedSlices) {
        if (slice.cStart < 0 || slice.cEnd > stream.length) {
          throw new EditorLensError(
            'non-interference',
            `Write displaced protected text in element "${elId}".`
          );
        }
        const isCovered = covered.some(
          (iv) => iv.cStart <= slice.cStart && iv.cEnd >= slice.cEnd
        );

        if (!isCovered) {
          throw new EditorLensError(
            'non-interference',
            `Write would unmask protected text in element "${elId}".`
          );
        }
        const actual = sliceTypedUnits(stream.units, slice.cStart, slice.cEnd);

        if (!unitsEqual(slice.canonicalUnits, actual.slice)) {
          throw new EditorLensError(
            'non-interference',
            `Write would mutate protected text in element "${elId}".`
          );
        }
      }
    }

    return;
  }

  for (const [elementId, slices] of beforeSlicesByElement) {
    const candidateIds = [elementId, ...(splitTargets?.get(elementId) ?? [])];
    const candidates: Array<{
      covered: ReadonlyArray<Readonly<{ cEnd: number; cStart: number }>>;
      stream: Readonly<{
        length: number;
        text: string;
        units: readonly TextMaskStreamUnit[];
      }>;
    }> = [];

    for (const candId of candidateIds) {
      const el = findAfterElementById(candId);

      if (!el || !isTextBearingChildren(el.children)) continue;
      const stack = afterMasksByElement.get(candId);

      if (!stack || stack.length === 0) continue;
      candidates.push({
        covered: canonicalCoveredIntervalsOfStack(stack),
        stream: buildTypedTextStream(el.children),
      });
    }

    if (candidates.length === 0) {
      throw new EditorLensError(
        'non-interference',
        `Write would delete or unmask protected text in element "${elementId}".`
      );
    }

    const cursors = candidates.map(() => 0);

    for (const slice of slices) {
      const sliceLen = slice.cEnd - slice.cStart;
      let matched = false;

      for (let cIdx = 0; cIdx < candidates.length; cIdx += 1) {
        const cand = getDefined(candidates[cIdx]);
        const startFrom = getDefined(cursors[cIdx]);

        for (const iv of cand.covered) {
          if (iv.cEnd - iv.cStart < sliceLen) continue;
          const searchStart = Math.max(iv.cStart, startFrom);

          for (let pos = searchStart; pos + sliceLen <= iv.cEnd; pos += 1) {
            const candidateSlice = sliceTypedUnits(
              cand.stream.units,
              pos,
              pos + sliceLen
            );

            if (unitsEqual(slice.canonicalUnits, candidateSlice.slice)) {
              cursors[cIdx] = pos + sliceLen;
              matched = true;
              break;
            }
          }
          if (matched) break;
        }
        if (matched) break;
      }

      if (!matched) {
        throw new EditorLensError(
          'non-interference',
          `Write would mutate, delete, or unmask protected text in element "${elementId}".`
        );
      }
    }
  }
};

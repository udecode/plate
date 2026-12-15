import {
  cloneValue,
  type DocumentValue,
  getNodeAtDoc,
  isSafeObjectKey,
  isTextNode,
  mapPoint,
  pathEquals,
  pathIsAncestor,
  type Step,
} from '../core';
import { buildLeafProposedSegments, type SuggestionRecord } from './projection';

const MAX_SEEDED_SUG_SEQ = 1_000_000_000_000;

export function stepAffectsPositions(step: Step): boolean {
  return (
    step.kind === 'spliceChildren' ||
    step.kind === 'spliceText' ||
    step.kind === 'moveNode' ||
    step.kind === 'splitNode' ||
    step.kind === 'joinNodes' ||
    step.kind === 'rootOp'
  );
}

/** Seeds the next numeric suggestion sequence past hydrated IDs without overflowing MAX_SAFE_INTEGER. */
export function seedNextSuggestionId(value: DocumentValue): number {
  const col =
    value.records && Object.hasOwn(value.records, 'suggestions')
      ? value.records.suggestions
      : undefined;
  if (!col) return 1;
  let maxSeq = 0;
  const extract = (id: string): void => {
    const match = /_(\d+)$/.exec(id);
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > maxSeq && n < MAX_SEEDED_SUG_SEQ) {
        maxSeq = n;
      }
    }
  };
  for (const key of Object.keys(col)) {
    if (!isSafeObjectKey(key)) continue;
    extract(key);
    const rec = col[key] as { id?: unknown } | undefined;
    if (rec && typeof rec.id === 'string') extract(rec.id);
  }
  return maxSeq + 1;
}

function remapSuggestionAcrossSteps(
  sug: SuggestionRecord,
  steps: readonly Step[],
  afterValue: DocumentValue
): SuggestionRecord | null {
  let startPoint = { offset: sug.offset, path: sug.path };
  let endPoint =
    sug.kind === 'delete'
      ? { offset: sug.offset + sug.text.length, path: sug.path }
      : null;
  let { root } = sug;

  for (const step of steps) {
    if (!stepAffectsPositions(step)) continue;

    // Prevent absorbing text inserted strictly inside an existing delete suggestion.
    if (
      endPoint &&
      step.kind === 'spliceText' &&
      step.root === root &&
      pathEquals(step.path, startPoint.path) &&
      pathEquals(startPoint.path, endPoint.path) &&
      step.insert.length > 0 &&
      step.offset > startPoint.offset &&
      step.offset < endPoint.offset
    ) {
      endPoint = { offset: step.offset, path: startPoint.path };
      continue;
    }

    // Handle splitNode touching a delete suggestion on the same leaf cleanly.
    if (
      endPoint &&
      step.kind === 'splitNode' &&
      step.root === root &&
      pathEquals(step.path, startPoint.path) &&
      pathEquals(startPoint.path, endPoint.path)
    ) {
      if (step.position === startPoint.offset) {
        const rightPath = step.path.slice();
        rightPath[rightPath.length - 1] += 1;
        startPoint = { offset: 0, path: rightPath };
        endPoint = {
          offset: endPoint.offset - step.position,
          path: rightPath,
        };
        continue;
      }
      if (
        step.position > startPoint.offset &&
        step.position < endPoint.offset
      ) {
        endPoint = { offset: step.position, path: startPoint.path };
        continue;
      }
    }

    const movedCrossRoot =
      step.kind === 'moveNode' &&
      step.fromRoot === root &&
      step.fromRoot !== step.toRoot &&
      (pathEquals(startPoint.path, step.from) ||
        pathIsAncestor(step.from, startPoint.path));

    const nextStart = mapPoint(startPoint, step, root);
    if (!nextStart) return null;
    startPoint = nextStart;

    if (endPoint) {
      const nextEnd = mapPoint(endPoint, step, root);
      if (!nextEnd) return null;
      endPoint = nextEnd;
    }

    if (movedCrossRoot && step.kind === 'moveNode') {
      root = step.toRoot;
    }
  }

  const targetLeaf = getNodeAtDoc(afterValue, startPoint.path, root);
  if (!targetLeaf || !isTextNode(targetLeaf)) return null;

  const clampedOffset = Math.max(
    0,
    Math.min(startPoint.offset, targetLeaf.text.length)
  );
  let nextText = sug.text;
  if (sug.kind === 'delete' && endPoint) {
    const clampedEnd = pathEquals(startPoint.path, endPoint.path)
      ? Math.max(
          clampedOffset,
          Math.min(endPoint.offset, targetLeaf.text.length)
        )
      : targetLeaf.text.length;
    nextText = targetLeaf.text.slice(clampedOffset, clampedEnd);
    if (nextText.length === 0) return null;
  }

  if (
    pathEquals(sug.path, startPoint.path) &&
    sug.offset === clampedOffset &&
    sug.root === root &&
    sug.text === nextText
  ) {
    return sug;
  }

  return {
    authorId: sug.authorId,
    createdAt: sug.createdAt,
    id: sug.id,
    kind: sug.kind,
    offset: clampedOffset,
    path: startPoint.path.slice(),
    ...(root !== undefined ? { root } : {}),
    text: nextText,
  };
}

export function buildRemapRecordSteps(
  suggestions: readonly SuggestionRecord[],
  steps: readonly Step[],
  afterValue: DocumentValue,
  skipIds?: ReadonlySet<string>
): Step[] {
  const out: Step[] = [];
  for (const sug of suggestions) {
    if (skipIds?.has(sug.id)) continue;
    const remapped = remapSuggestionAcrossSteps(sug, steps, afterValue);
    if (remapped === sug) continue;
    out.push({
      collection: 'suggestions',
      id: sug.id,
      kind: 'recordOp',
      next: remapped ?? undefined,
      prev: cloneValue(sug),
    });
  }
  return out;
}

/**
 * Resolves a proposed-view insertion at `propOffset` using the unified segment
 * table shared with rendering.
 */
export function resolveProposedInsertTarget(
  baseText: string,
  propOffset: number,
  leafSuggestions: readonly SuggestionRecord[]
):
  | { readonly baseOffset: number; readonly kind: 'base' }
  | {
      readonly innerOffset: number;
      readonly kind: 'inside-insert';
      readonly target: SuggestionRecord;
    } {
  const segments = buildLeafProposedSegments(baseText, leafSuggestions);
  const clamped = Math.max(0, propOffset);

  for (const seg of segments) {
    if (
      seg.kind === 'insert' &&
      clamped >= seg.propStart &&
      clamped <= seg.propEnd
    ) {
      return {
        innerOffset: clamped - seg.propStart,
        kind: 'inside-insert',
        target: seg.sug,
      };
    }
    if (
      seg.kind === 'base' &&
      clamped >= seg.propStart &&
      clamped <= seg.propEnd
    ) {
      return {
        baseOffset: seg.baseStart + (clamped - seg.propStart),
        kind: 'base',
      };
    }
  }

  const last = segments.at(-1);
  if (!last) return { baseOffset: 0, kind: 'base' };
  if (last.kind === 'insert') {
    return {
      innerOffset: last.text.length,
      kind: 'inside-insert',
      target: last.sug,
    };
  }
  return { baseOffset: last.baseEnd, kind: 'base' };
}

export type ProposedDeletePlanOp =
  | {
      readonly baseEnd: number;
      readonly baseStart: number;
      readonly kind: 'delete-base';
    }
  | {
      readonly kind: 'shrink-insert';
      readonly nextText: string;
      readonly target: SuggestionRecord;
    };

/**
 * Decomposes a proposed-view range delete `[propOffset, propOffset + length)`
 * across arbitrary insert and surviving-base segment boundaries.
 */
export function planProposedDeleteOps(
  baseText: string,
  propOffset: number,
  length: number,
  leafSuggestions: readonly SuggestionRecord[]
): ProposedDeletePlanOp[] {
  if (length <= 0) return [];
  const delStart = Math.max(0, propOffset);
  const delEnd = delStart + length;
  const segments = buildLeafProposedSegments(baseText, leafSuggestions);
  const ops: ProposedDeletePlanOp[] = [];

  for (const seg of segments) {
    if (seg.propEnd <= delStart) continue;
    if (seg.propStart >= delEnd) break;
    const ovStart = Math.max(delStart, seg.propStart);
    const ovEnd = Math.min(delEnd, seg.propEnd);
    if (ovEnd <= ovStart) continue;

    if (seg.kind === 'insert') {
      const localStart = ovStart - seg.propStart;
      const localEnd = ovEnd - seg.propStart;
      const nextText =
        seg.sug.text.slice(0, localStart) + seg.sug.text.slice(localEnd);
      ops.push({ kind: 'shrink-insert', nextText, target: seg.sug });
    } else {
      ops.push({
        baseEnd: seg.baseStart + (ovEnd - seg.propStart),
        baseStart: seg.baseStart + (ovStart - seg.propStart),
        kind: 'delete-base',
      });
    }
  }
  return ops;
}

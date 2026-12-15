import {
  type DocumentValue,
  getNodeAtDoc,
  isSafeObjectKey,
  isTextNode,
  mapPoint,
  pathEquals,
  pathIsAncestor,
  type Step,
} from '../core';
import { compareSuggestionIds, type SuggestionRecord } from './projection';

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

/** Seeds the next numeric suggestion sequence past any hydrated suggestion IDs. */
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
      if (Number.isSafeInteger(n) && n > maxSeq) maxSeq = n;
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

export function remapSuggestionAcrossSteps(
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

    // Preserve left surviving slice when splitNode splits a leaf inside a delete suggestion.
    if (
      endPoint &&
      step.kind === 'splitNode' &&
      step.root === root &&
      pathEquals(step.path, startPoint.path) &&
      pathEquals(startPoint.path, endPoint.path) &&
      step.position > startPoint.offset &&
      step.position < endPoint.offset
    ) {
      endPoint = { offset: step.position, path: startPoint.path };
      continue;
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

/**
 * Maps a proposed-view character offset on `(root, path)` back into accepted-base
 * coordinates, or identifies an existing pending insert when editing strictly inside it.
 */
export function resolveProposedOffsetToBase(
  propOffset: number,
  baseLength: number,
  leafSuggestions: readonly SuggestionRecord[]
):
  | { readonly baseOffset: number; readonly kind: 'base' }
  | {
      readonly innerOffset: number;
      readonly kind: 'inside-insert';
      readonly target: SuggestionRecord;
    } {
  const ordered = [...leafSuggestions].sort(
    (a, b) =>
      a.offset - b.offset ||
      (a.kind === b.kind ? 0 : a.kind === 'delete' ? -1 : 1) ||
      a.createdAt - b.createdAt ||
      compareSuggestionIds(a.id, b.id)
  );
  let baseCursor = 0;
  let propCursor = 0;

  for (const sug of ordered) {
    const gap = Math.max(0, sug.offset - baseCursor);
    if (propOffset <= propCursor + gap) {
      return {
        baseOffset: Math.max(
          0,
          Math.min(baseLength, baseCursor + (propOffset - propCursor))
        ),
        kind: 'base',
      };
    }
    baseCursor += gap;
    propCursor += gap;

    if (sug.kind === 'insert') {
      const endProp = propCursor + sug.text.length;
      if (propOffset > propCursor && propOffset < endProp) {
        return {
          innerOffset: propOffset - propCursor,
          kind: 'inside-insert',
          target: sug,
        };
      }
      if (propOffset === endProp) {
        return { baseOffset: sug.offset, kind: 'base' };
      }
      propCursor = endProp;
    } else {
      baseCursor = Math.min(baseLength, baseCursor + sug.text.length);
    }
  }

  return {
    baseOffset: Math.max(
      0,
      Math.min(baseLength, baseCursor + (propOffset - propCursor))
    ),
    kind: 'base',
  };
}

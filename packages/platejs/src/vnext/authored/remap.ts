import {
  type DocumentValue,
  getNodeAtDoc,
  isSafeObjectKey,
  isTextNode,
  mapPoint,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Step,
} from '../core';
import {
  AUTHORED_EVENTS_COLLECTION,
  compareSuggestionIds,
  LEGACY_SUGGESTIONS_COLLECTION,
  type SuggestionRecord,
} from './projection';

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
  if (!value.records) return 1;
  let maxSeq = 0;
  const extract = (id: string): void => {
    const match = /_(\d+)$/.exec(id);
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > maxSeq) maxSeq = n;
    }
  };
  for (const colName of [
    AUTHORED_EVENTS_COLLECTION,
    LEGACY_SUGGESTIONS_COLLECTION,
  ]) {
    if (!Object.hasOwn(value.records, colName)) continue;
    const col = value.records[colName];
    if (!col) continue;
    for (const key of Object.keys(col)) {
      if (!isSafeObjectKey(key)) continue;
      extract(key);
      const rec = col[key] as { id?: unknown } | undefined;
      if (rec && typeof rec.id === 'string') extract(rec.id);
    }
  }
  return maxSeq + 1;
}

function compareInsertOrder(a: SuggestionRecord, b: SuggestionRecord): number {
  return a.createdAt - b.createdAt || compareSuggestionIds(a.id, b.id);
}

interface DeleteFragment {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
}

function nextSiblingPath(path: Path): Path {
  const next = path.slice();
  next[next.length - 1] += 1;
  return next;
}

/**
 * Remaps a suggestion across canonical steps, returning 0, 1, or multiple
 * surviving suggestions (splitting pending deletions into two fragments when
 * an interior insertion or leaf split divides them).
 */
export function remapSuggestionAcrossSteps(
  sug: SuggestionRecord,
  steps: readonly Step[],
  afterValue: DocumentValue,
  acceptedInsert?: SuggestionRecord
): readonly SuggestionRecord[] {
  if (sug.kind === 'insert') {
    let point: Point = { offset: sug.offset, path: sug.path };
    let { root } = sug;

    for (const step of steps) {
      if (!stepAffectsPositions(step)) continue;

      if (
        acceptedInsert &&
        step.kind === 'spliceText' &&
        step.root === root &&
        pathEquals(step.path, point.path) &&
        step.removed.length === 0 &&
        step.insert.length > 0 &&
        point.offset === step.offset &&
        compareInsertOrder(sug, acceptedInsert) < 0
      ) {
        // Left-affinity for inserts ordered BEFORE an accepted same-offset insert.
        continue;
      }

      const movedCrossRoot =
        step.kind === 'moveNode' &&
        step.fromRoot === root &&
        step.fromRoot !== step.toRoot &&
        (pathEquals(point.path, step.from) ||
          pathIsAncestor(step.from, point.path));

      const nextPoint = mapPoint(point, step, root);
      if (!nextPoint) return [];
      point = nextPoint;
      if (movedCrossRoot && step.kind === 'moveNode') {
        root = step.toRoot;
      }
    }

    const targetLeaf = getNodeAtDoc(afterValue, point.path, root);
    if (!targetLeaf || !isTextNode(targetLeaf)) return [];
    const clampedOffset = Math.max(
      0,
      Math.min(point.offset, targetLeaf.text.length)
    );
    if (
      pathEquals(sug.path, point.path) &&
      sug.offset === clampedOffset &&
      sug.root === root
    ) {
      return [sug];
    }
    return [
      {
        authorId: sug.authorId,
        createdAt: sug.createdAt,
        id: sug.id,
        kind: 'insert',
        offset: clampedOffset,
        path: point.path.slice(),
        ...(root !== undefined ? { root } : {}),
        text: sug.text,
      },
    ];
  }

  let fragments: DeleteFragment[] = [
    {
      end: { offset: sug.offset + sug.text.length, path: sug.path },
      ...(sug.root !== undefined ? { root: sug.root } : {}),
      start: { offset: sug.offset, path: sug.path },
    },
  ];

  for (const step of steps) {
    if (!stepAffectsPositions(step)) continue;
    const nextFragments: DeleteFragment[] = [];

    for (const frag of fragments) {
      const { end, root, start } = frag;

      if (
        step.kind === 'spliceText' &&
        step.root === root &&
        pathEquals(step.path, start.path) &&
        pathEquals(start.path, end.path)
      ) {
        const s0 = step.offset;
        const remLen = step.removed.length;
        const sEnd = s0 + remLen;
        const insLen = step.insert.length;

        if (remLen === 0) {
          if (s0 <= start.offset) {
            nextFragments.push({
              end: { offset: end.offset + insLen, path: end.path },
              ...(root !== undefined ? { root } : {}),
              start: { offset: start.offset + insLen, path: start.path },
            });
          } else if (s0 >= end.offset) {
            // Exclusive end affinity: text inserted right after a delete is never absorbed.
            nextFragments.push(frag);
          } else {
            // Split around strictly interior insertion so both halves remain deleted.
            nextFragments.push(
              {
                end: { offset: s0, path: start.path },
                ...(root !== undefined ? { root } : {}),
                start,
              },
              {
                end: { offset: end.offset + insLen, path: end.path },
                ...(root !== undefined ? { root } : {}),
                start: { offset: s0 + insLen, path: start.path },
              }
            );
          }
          continue;
        }

        // Deletion or replacement overlapping/adjacent to the pending delete range.
        const leftEnd = Math.min(end.offset, s0);
        const rightStart = Math.max(start.offset, sEnd);
        const hasLeft = start.offset < leftEnd;
        const hasRight = rightStart < end.offset;
        const delta = insLen - remLen;

        if (hasLeft && hasRight && insLen === 0) {
          nextFragments.push({
            end: { offset: end.offset + delta, path: end.path },
            ...(root !== undefined ? { root } : {}),
            start,
          });
        } else {
          if (hasLeft) {
            nextFragments.push({
              end: { offset: leftEnd, path: start.path },
              ...(root !== undefined ? { root } : {}),
              start,
            });
          }
          if (hasRight) {
            nextFragments.push({
              end: { offset: end.offset + delta, path: end.path },
              ...(root !== undefined ? { root } : {}),
              start: { offset: rightStart + delta, path: start.path },
            });
          }
        }
        continue;
      }

      if (
        step.kind === 'splitNode' &&
        step.root === root &&
        pathEquals(step.path, start.path) &&
        pathEquals(start.path, end.path)
      ) {
        const rightPath = nextSiblingPath(start.path);
        if (step.position <= start.offset) {
          nextFragments.push({
            end: { offset: end.offset - step.position, path: rightPath },
            ...(root !== undefined ? { root } : {}),
            start: { offset: start.offset - step.position, path: rightPath },
          });
        } else if (step.position >= end.offset) {
          nextFragments.push(frag);
        } else {
          nextFragments.push(
            {
              end: { offset: step.position, path: start.path },
              ...(root !== undefined ? { root } : {}),
              start,
            },
            {
              end: { offset: end.offset - step.position, path: rightPath },
              ...(root !== undefined ? { root } : {}),
              start: { offset: 0, path: rightPath },
            }
          );
        }
        continue;
      }

      const movedCrossRoot =
        step.kind === 'moveNode' &&
        step.fromRoot === root &&
        step.fromRoot !== step.toRoot &&
        (pathEquals(start.path, step.from) ||
          pathIsAncestor(step.from, start.path));

      const nextStart = mapPoint(start, step, root);
      const nextEnd = mapPoint(end, step, root);
      if (!nextStart || !nextEnd) continue;
      const nextRoot =
        movedCrossRoot && step.kind === 'moveNode' ? step.toRoot : root;
      nextFragments.push({
        end: nextEnd,
        ...(nextRoot !== undefined ? { root: nextRoot } : {}),
        start: nextStart,
      });
    }

    fragments = nextFragments;
    if (fragments.length === 0) return [];
  }

  const surviving: SuggestionRecord[] = [];
  for (const frag of fragments) {
    const targetLeaf = getNodeAtDoc(afterValue, frag.start.path, frag.root);
    if (!targetLeaf || !isTextNode(targetLeaf)) continue;
    const clampedStart = Math.max(
      0,
      Math.min(frag.start.offset, targetLeaf.text.length)
    );
    const clampedEnd = pathEquals(frag.start.path, frag.end.path)
      ? Math.max(
          clampedStart,
          Math.min(frag.end.offset, targetLeaf.text.length)
        )
      : targetLeaf.text.length;
    const nextText = targetLeaf.text.slice(clampedStart, clampedEnd);
    if (nextText.length === 0) continue;

    const fragId =
      surviving.length === 0 ? sug.id : `${sug.id}__f${surviving.length}`;
    surviving.push({
      authorId: sug.authorId,
      createdAt: sug.createdAt,
      id: fragId,
      kind: 'delete',
      offset: clampedStart,
      path: frag.start.path.slice(),
      ...(frag.root !== undefined ? { root: frag.root } : {}),
      text: nextText,
    });
  }

  if (
    surviving.length === 1 &&
    pathEquals(sug.path, surviving[0].path) &&
    sug.offset === surviving[0].offset &&
    sug.root === surviving[0].root &&
    sug.text === surviving[0].text
  ) {
    return [sug];
  }
  return surviving;
}

export type ProposedViewSegment =
  | Readonly<{
      baseEnd: number;
      baseStart: number;
      kind: 'base';
      propEnd: number;
      propStart: number;
    }>
  | Readonly<{
      baseOffset: number;
      kind: 'insert';
      propEnd: number;
      propStart: number;
      sug: SuggestionRecord;
    }>;

/**
 * Builds the exact ordered segment table of a leaf's proposed-view text,
 * merging overlapping delete suggestions before projecting offsets.
 */
export function buildProposedSegments(
  baseLength: number,
  leafSuggestions: readonly SuggestionRecord[]
): ProposedViewSegment[] {
  const rawDeletes: Array<{ end: number; start: number }> = [];
  const inserts: SuggestionRecord[] = [];

  for (const sug of leafSuggestions) {
    const start = Math.max(0, Math.min(sug.offset, baseLength));
    if (sug.kind === 'delete') {
      const end = Math.max(
        start,
        Math.min(start + sug.text.length, baseLength)
      );
      if (end > start) rawDeletes.push({ end, start });
    } else if (sug.text.length > 0) {
      inserts.push(sug);
    }
  }

  rawDeletes.sort((a, b) => a.start - b.start || a.end - b.end);
  const deletes: Array<{ end: number; start: number }> = [];
  for (const del of rawDeletes) {
    const prev = deletes.at(-1);
    if (prev && del.start <= prev.end) {
      if (del.end > prev.end) prev.end = del.end;
    } else {
      deletes.push(del);
    }
  }

  inserts.sort(
    (a, b) =>
      a.offset - b.offset ||
      a.createdAt - b.createdAt ||
      compareSuggestionIds(a.id, b.id)
  );

  const segments: ProposedViewSegment[] = [];
  let pos = 0;
  let propPos = 0;
  let delIdx = 0;
  let insIdx = 0;

  while (pos <= baseLength) {
    while (insIdx < inserts.length) {
      const insOffset = Math.max(
        0,
        Math.min(inserts[insIdx].offset, baseLength)
      );
      if (insOffset !== pos) break;
      const sug = inserts[insIdx];
      segments.push({
        baseOffset: insOffset,
        kind: 'insert',
        propEnd: propPos + sug.text.length,
        propStart: propPos,
        sug,
      });
      propPos += sug.text.length;
      insIdx += 1;
    }
    if (pos === baseLength) break;

    while (delIdx < deletes.length && deletes[delIdx].end <= pos) {
      delIdx += 1;
    }

    const activeDel = deletes[delIdx];
    const nextIns =
      insIdx < inserts.length
        ? Math.max(0, Math.min(inserts[insIdx].offset, baseLength))
        : baseLength;

    if (activeDel && activeDel.start <= pos && pos < activeDel.end) {
      pos = Math.min(activeDel.end, nextIns);
    } else {
      const nextDelStart = activeDel ? activeDel.start : baseLength;
      const stop = Math.min(baseLength, nextIns, nextDelStart);
      const end = stop > pos ? stop : pos + 1;
      const len = end - pos;
      segments.push({
        baseEnd: end,
        baseStart: pos,
        kind: 'base',
        propEnd: propPos + len,
        propStart: propPos,
      });
      pos = end;
      propPos += len;
    }
  }

  return segments;
}

/**
 * Maps a proposed-view character offset on `(root, path)` back into accepted-base
 * coordinates, or identifies an existing pending insert when editing inside it.
 */
export function resolveProposedOffsetToBase(
  propOffset: number,
  baseLength: number,
  leafSuggestions: readonly SuggestionRecord[],
  affinity: 'delete' | 'insert' = 'insert'
):
  | { readonly baseOffset: number; readonly kind: 'base' }
  | {
      readonly innerOffset: number;
      readonly kind: 'inside-insert';
      readonly target: SuggestionRecord;
    } {
  const segments = buildProposedSegments(baseLength, leafSuggestions);
  const clampedProp = Math.max(0, propOffset);

  for (const seg of segments) {
    if (seg.kind === 'insert') {
      if (
        affinity === 'delete'
          ? clampedProp >= seg.propStart && clampedProp < seg.propEnd
          : clampedProp > seg.propStart && clampedProp < seg.propEnd
      ) {
        return {
          innerOffset: clampedProp - seg.propStart,
          kind: 'inside-insert',
          target: seg.sug,
        };
      }
      if (clampedProp === seg.propStart && affinity === 'insert') {
        return { baseOffset: seg.baseOffset, kind: 'base' };
      }
      if (clampedProp === seg.propEnd) {
        return { baseOffset: seg.baseOffset, kind: 'base' };
      }
    } else if (clampedProp >= seg.propStart && clampedProp <= seg.propEnd) {
      return {
        baseOffset: seg.baseStart + (clampedProp - seg.propStart),
        kind: 'base',
      };
    }
  }

  return {
    baseOffset: Math.max(0, Math.min(baseLength, clampedProp)),
    kind: 'base',
  };
}

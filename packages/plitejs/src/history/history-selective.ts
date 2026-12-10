import {
  DocumentChange,
  type EditorDocumentValue,
  type HistoryMissingParentPolicy,
  type HistoryRevertTarget,
  type Value,
} from '..';
import {
  deduplicateRestoredSteps,
  evaluateStepLiveness,
} from '../causal/step-closure';
import { canonicalDocumentDigest } from '../core/canonical-digest';
import {
  bindV4DocumentChange,
  createInternalDocumentChange,
  createV4DocumentChange,
  documentChangeBetween,
  getInternalDocumentChangeRecords,
  getV4Steps,
  isInternalTextOnlyDocumentChange,
  isSameLazyDocumentValue,
  peekAttachedV4Steps,
  peekLazyInverseSource,
  valueRootIndex,
} from '../core/change/document-change';
import { jsonEqual } from '../core/change/json';
import { visitRootNames } from '../core/change/lazy-root';
import type { DocumentSetPropertyResolver } from '../core/change/root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../core/change/tokens';
import { applyV4Steps } from '../core/change/v4/apply';
import { extractV4Between } from '../core/change/v4/extract';
import { rebaseV4Changes } from '../core/change/v4/rebase';
import type { V4Step } from '../core/change/v4/types';
import {
  deriveValue,
  getRecordText,
  getValueRecords,
} from '../core/record-store';
import { readNamedRootChildren } from '../internal/root-location';
import type { Batch } from './history';
import {
  type HistoryDeleteBoundary,
  type HistoryEntryRefusal,
  historyStepId,
  stepAttributionOf,
} from './history-step-id';

const extractElementPlainText = (node: JsonElementNode): string => {
  let out = '';

  for (const child of node.children) {
    if (isTextNode(child)) {
      out += child.text;
    } else if (isElementNode(child)) {
      out += '\uFFFC';
    }
  }

  return out;
};

const findElementById = (
  doc: JsonEditorValue,
  targetId: string
): JsonElementNode | null => {
  const walk = (nodes: readonly JsonNode[]): JsonElementNode | null => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.id === targetId) return node;
      const nested = walk(node.children);

      if (nested) return nested;
    }

    return null;
  };

  const inMain = walk(doc.children);

  if (inMain) return inMain;
  if (doc.roots) {
    for (const root of visitRootNames(doc.roots)) {
      const children = readNamedRootChildren(doc.roots, root);

      if (!children) continue;
      const found = walk(children);

      if (found) return found;
    }
  }

  return null;
};

export const extractDeleteBoundaries = (
  base: JsonEditorValue,
  change: DocumentChange,
  isSetValued: DocumentSetPropertyResolver
): readonly HistoryDeleteBoundary[] | undefined => {
  if (change.empty || !isInternalTextOnlyDocumentChange(change)) {
    return undefined;
  }

  const lazy = peekLazyInverseSource(change);

  if (lazy && isSameLazyDocumentValue(lazy.after, base)) {
    const forwardSteps = peekAttachedV4Steps(lazy.forward);

    if (forwardSteps !== null) {
      if (
        forwardSteps.length === 0 ||
        !forwardSteps.some((step) => step.op === 'delete_text')
      ) {
        return undefined;
      }

      if (forwardSteps.length === 1) {
        const [step] = forwardSteps;

        if (step.op === 'delete_text' && step.length > 0) {
          let targetNode: JsonElementNode | null = null;

          lazy.forward.iterChangedRanges((root, fromA) => {
            if (targetNode) return;
            const index = valueRootIndex(lazy.before, root ?? 'main');

            for (const entry of index.openContextAt(fromA)) {
              if (entry.kind !== 'element') continue;
              const candidate = index.node(entry.path);

              if (isElementNode(candidate) && candidate.id === step.target) {
                targetNode = candidate;
                break;
              }
            }
          });
          const foundTarget = targetNode as JsonElementNode | null;

          if (
            foundTarget &&
            foundTarget.children.length === 1 &&
            isTextNode(foundTarget.children[0])
          ) {
            const fullText = foundTarget.children[0].text;
            let canonicalOffset = step.offset;

            // Match extractV4Between's prefix-maximal diff offset so peer
            // restore deduplication aligns on repeated characters (e.g. "aab").
            while (
              canonicalOffset + step.length < fullText.length &&
              fullText[canonicalOffset] ===
                fullText[canonicalOffset + step.length]
            ) {
              canonicalOffset += 1;
            }

            const deletedText = fullText.slice(
              canonicalOffset,
              canonicalOffset + step.length
            );

            if (deletedText.length === step.length) {
              return Object.freeze([
                Object.freeze({
                  adjacentAfter: '',
                  adjacentBefore: '',
                  offset: canonicalOffset,
                  target: step.target,
                  text: deletedText,
                }),
              ]);
            }
          }
        }
      }
    }
  }

  let steps: readonly V4Step[];

  try {
    steps = extractV4Between(base, change.apply(base), { isSetValued });
  } catch {
    return undefined;
  }
  if (steps.length === 0 || !steps.every((step) => step.op === 'insert_text')) {
    return undefined;
  }

  const boundaries: HistoryDeleteBoundary[] = [];

  for (const step of steps) {
    if (step.op === 'insert_text' && step.text.length > 0) {
      boundaries.push(
        Object.freeze({
          adjacentAfter: '',
          adjacentBefore: '',
          offset: step.offset,
          target: step.target,
          text: step.text,
        })
      );
    }
  }

  return boundaries.length > 0 ? Object.freeze(boundaries) : undefined;
};

const advanceDeleteBoundaries = (
  boundaries: readonly HistoryDeleteBoundary[] | undefined,
  base: JsonEditorValue,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver
): readonly HistoryDeleteBoundary[] | undefined => {
  if (!boundaries || boundaries.length === 0 || edit.empty) {
    return boundaries;
  }

  let editSteps: readonly V4Step[];

  try {
    editSteps = extractV4Between(base, editAfter, { isSetValued });
  } catch {
    return boundaries;
  }
  if (editSteps.length === 0) return boundaries;

  const next = boundaries.map((b) => ({
    ...b,
    peerDeletesAtJunction: b.peerDeletesAtJunction
      ? [...b.peerDeletesAtJunction]
      : [],
  }));
  let currentDoc = base;

  for (const step of editSteps) {
    if (step.op === 'delete_text') {
      const elem = findElementById(currentDoc, step.target);
      const deletedText = elem
        ? extractElementPlainText(elem).slice(
            step.offset,
            step.offset + step.length
          )
        : '';
      const delEnd = step.offset + step.length;

      for (const b of next) {
        if (b.target !== step.target) continue;
        if (delEnd === b.offset) {
          b.adjacentBefore = deletedText + b.adjacentBefore;
          b.offset = step.offset;
          if (deletedText.length > 0) b.peerDeletesAtJunction.push(deletedText);
        } else if (step.offset === b.offset) {
          b.adjacentAfter += deletedText;
          if (deletedText.length > 0) b.peerDeletesAtJunction.push(deletedText);
        } else if (delEnd < b.offset) {
          b.offset -= step.length;
        } else if (step.offset < b.offset && delEnd > b.offset) {
          const leftLen = b.offset - step.offset;
          const leftDel = deletedText.slice(0, leftLen);
          const rightDel = deletedText.slice(leftLen);

          b.adjacentBefore = leftDel + b.adjacentBefore;
          b.adjacentAfter += rightDel;
          b.offset = step.offset;
          if (deletedText.length > 0) b.peerDeletesAtJunction.push(deletedText);
        }
      }
      try {
        currentDoc = applyV4Steps(currentDoc, [step]);
      } catch {
        break;
      }
    } else if (step.op === 'insert_text') {
      for (const b of next) {
        if (b.target !== step.target) continue;
        if (step.offset < b.offset) {
          b.offset += step.text.length;
        } else if (step.offset === b.offset) {
          b.junctionSpan = (b.junctionSpan ?? 0) + step.text.length;
        } else if (step.offset <= b.offset + (b.junctionSpan ?? 0)) {
          b.junctionSpan = (b.junctionSpan ?? 0) + step.text.length;
        }
      }
      try {
        currentDoc = applyV4Steps(currentDoc, [step]);
      } catch {
        break;
      }
    }
  }

  return Object.freeze(
    next.map((b) =>
      Object.freeze({
        ...b,
        ...(b.peerDeletesAtJunction.length > 0
          ? { peerDeletesAtJunction: Object.freeze(b.peerDeletesAtJunction) }
          : { peerDeletesAtJunction: undefined }),
      })
    )
  );
};

const longestSuffixPrefixOverlap = (left: string, right: string): number => {
  const max = Math.min(left.length, right.length);

  for (let len = max; len >= 1; len -= 1) {
    if (left.endsWith(right.slice(0, len))) return len;
  }

  return 0;
};

type PeerTextRestoreDedupResult = Readonly<{
  a: DocumentChange;
  b: DocumentChange;
  boundaries: readonly HistoryDeleteBoundary[] | undefined;
}>;

/**
 * Deduplicates overlapping peer text-delete restores without dropping genuine
 * concurrent inserts from a third peer (such as a teammate retyping identical
 * text when `isRestore` is false and no adjacent peer deletion matches).
 */
const tryDeduplicatePeerTextRestore = (
  base: JsonEditorValue,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  step: DocumentChange,
  stepAfter: JsonEditorValue,
  boundaries: readonly HistoryDeleteBoundary[] | undefined,
  isRestore: boolean,
  otherWriter: boolean,
  isSetValued: DocumentSetPropertyResolver
): PeerTextRestoreDedupResult | null => {
  if (!boundaries || boundaries.length === 0) return null;
  if (!isRestore && !otherWriter) return null;
  if (
    !isInternalTextOnlyDocumentChange(edit) ||
    !isInternalTextOnlyDocumentChange(step)
  ) {
    return null;
  }

  let editSteps: readonly V4Step[];
  let stepSteps: readonly V4Step[];

  try {
    editSteps = extractV4Between(base, editAfter, { isSetValued });
    stepSteps = extractV4Between(base, stepAfter, { isSetValued });
  } catch {
    return null;
  }

  if (editSteps.length === 0 || stepSteps.length === 0) {
    return null;
  }
  if (!editSteps.every((s) => s.op === 'insert_text')) return null;
  if (!stepSteps.every((s) => s.op === 'insert_text')) return null;

  const nextStepSteps: V4Step[] = [];
  const nextBoundaries: HistoryDeleteBoundary[] = [];
  let dedupedAny = false;
  const boundaryByTargetAndText = new Map<string, HistoryDeleteBoundary>();
  const boundaryByTarget = new Map<string, HistoryDeleteBoundary>();

  for (const item of boundaries) {
    const exactKey = `${item.target}\0${item.text}`;

    if (!boundaryByTargetAndText.has(exactKey)) {
      boundaryByTargetAndText.set(exactKey, item);
    }
    if (!boundaryByTarget.has(item.target)) {
      boundaryByTarget.set(item.target, item);
    }
  }

  const editByTarget = new Map<
    string,
    Extract<V4Step, { op: 'insert_text' }>
  >();

  for (const editStep of editSteps) {
    if (editStep.op === 'insert_text' && !editByTarget.has(editStep.target)) {
      editByTarget.set(editStep.target, editStep);
    }
  }

  for (const stepInsert of stepSteps) {
    if (stepInsert.op !== 'insert_text') {
      nextStepSteps.push(stepInsert);
      continue;
    }

    const boundary =
      boundaryByTargetAndText.get(`${stepInsert.target}\0${stepInsert.text}`) ??
      boundaryByTarget.get(stepInsert.target);
    const matchingEdit = editByTarget.get(stepInsert.target);

    if (!boundary || !matchingEdit) {
      nextStepSteps.push(stepInsert);
      if (boundary) nextBoundaries.push(boundary);
      continue;
    }

    const editText = matchingEdit.text;
    const myText = stepInsert.text;
    const adjBefore = boundary.adjacentBefore;
    const adjAfter = boundary.adjacentAfter;
    const junctionStart = boundary.offset;
    const junctionEnd = boundary.offset + (boundary.junctionSpan ?? 0);
    const inJunction =
      matchingEdit.offset >= junctionStart &&
      matchingEdit.offset <= junctionEnd;
    let handled = false;

    // Case 1: Proven adjacent deletion match (both sides deleted overlapping spans)
    if (
      inJunction &&
      adjBefore.length > 0 &&
      adjAfter.length > 0 &&
      editText === adjBefore + myText + adjAfter
    ) {
      dedupedAny = true;
      handled = true;
    }
    if (
      !handled &&
      inJunction &&
      adjBefore.length > 0 &&
      editText.startsWith(adjBefore)
    ) {
      const overlap = editText.slice(adjBefore.length);

      if (overlap.length > 0 && myText.startsWith(overlap)) {
        const remainder = myText.slice(overlap.length);

        dedupedAny = true;
        handled = true;
        if (remainder.length > 0) {
          const nextOffset = matchingEdit.offset + editText.length;

          nextStepSteps.push({
            ...stepInsert,
            offset: nextOffset,
            text: remainder,
          });
          nextBoundaries.push(
            Object.freeze({
              adjacentAfter: adjAfter,
              adjacentBefore: '',
              offset: nextOffset,
              target: stepInsert.target,
              text: remainder,
            })
          );
        }
      }
    }
    if (
      !handled &&
      inJunction &&
      adjAfter.length > 0 &&
      editText.endsWith(adjAfter)
    ) {
      const overlap = editText.slice(0, editText.length - adjAfter.length);

      if (overlap.length > 0 && myText.endsWith(overlap)) {
        const remainder = myText.slice(0, myText.length - overlap.length);

        dedupedAny = true;
        handled = true;
        if (remainder.length > 0) {
          const nextOffset = matchingEdit.offset;

          nextStepSteps.push({
            ...stepInsert,
            offset: nextOffset,
            text: remainder,
          });
          nextBoundaries.push(
            Object.freeze({
              adjacentAfter: '',
              adjacentBefore: adjBefore,
              offset: nextOffset,
              target: stepInsert.target,
              text: remainder,
            })
          );
        }
      }
    }

    // Case 2: Explicit peer restore (`origin: 'history-undo' | 'history-revert'`)
    // Handles identical-range deletes and strictly contained deletes where
    // `adjacentBefore` and `adjacentAfter` are both empty. Both overlapping
    // deletes collapse to the same junction interval `[offset, offset + junctionSpan]`,
    // which rejects disjoint deletes of identical text elsewhere in the block.
    // Skip when the peer deleted that exact text at our junction (e.g. adjacent
    // duplicate words/chars): the peer is restoring its own delete, not ours.
    const peerDeletedSameAtJunction =
      boundary.peerDeletesAtJunction?.includes(editText) === true;

    if (!handled && isRestore && !peerDeletedSameAtJunction && inJunction) {
      if (editText === myText) {
        dedupedAny = true;
        handled = true;
      } else if (myText.includes(editText) && editText.length > 0) {
        const idx = myText.indexOf(editText);
        const prefix = myText.slice(0, idx);
        const suffix = myText.slice(idx + editText.length);

        dedupedAny = true;
        handled = true;
        let suffixOffset = matchingEdit.offset + editText.length;

        if (prefix.length > 0) {
          nextStepSteps.push({
            ...stepInsert,
            offset: matchingEdit.offset,
            text: prefix,
          });
          nextBoundaries.push(
            Object.freeze({
              adjacentAfter: '',
              adjacentBefore: adjBefore,
              offset: matchingEdit.offset,
              target: stepInsert.target,
              text: prefix,
            })
          );
          suffixOffset += prefix.length;
        }
        if (suffix.length > 0) {
          nextStepSteps.push({
            ...stepInsert,
            offset: suffixOffset,
            text: suffix,
          });
          nextBoundaries.push(
            Object.freeze({
              adjacentAfter: adjAfter,
              adjacentBefore: '',
              offset: suffixOffset,
              target: stepInsert.target,
              text: suffix,
            })
          );
        }
      } else if (editText.includes(myText) && myText.length > 0) {
        dedupedAny = true;
        handled = true;
      } else {
        const rightOverlap = longestSuffixPrefixOverlap(editText, myText);
        const leftOverlap = longestSuffixPrefixOverlap(myText, editText);

        if (rightOverlap > 0 && rightOverlap >= leftOverlap) {
          const remainder = myText.slice(rightOverlap);

          dedupedAny = true;
          handled = true;
          if (remainder.length > 0) {
            const nextOffset = matchingEdit.offset + editText.length;

            nextStepSteps.push({
              ...stepInsert,
              offset: nextOffset,
              text: remainder,
            });
            nextBoundaries.push(
              Object.freeze({
                adjacentAfter: adjAfter,
                adjacentBefore: '',
                offset: nextOffset,
                target: stepInsert.target,
                text: remainder,
              })
            );
          }
        } else if (leftOverlap > 0) {
          const remainder = myText.slice(0, myText.length - leftOverlap);

          dedupedAny = true;
          handled = true;
          if (remainder.length > 0) {
            nextStepSteps.push({
              ...stepInsert,
              offset: matchingEdit.offset,
              text: remainder,
            });
            nextBoundaries.push(
              Object.freeze({
                adjacentAfter: '',
                adjacentBefore: adjBefore,
                offset: matchingEdit.offset,
                target: stepInsert.target,
                text: remainder,
              })
            );
          }
        }
      }
    }

    if (!handled) {
      nextStepSteps.push(stepInsert);
      nextBoundaries.push(boundary);
    }
  }

  if (!dedupedAny) return null;

  try {
    const b =
      nextStepSteps.length === 0
        ? DocumentChange.empty
        : bindV4DocumentChange(
            createV4DocumentChange(nextStepSteps, {
              records: getInternalDocumentChangeRecords(step),
            }),
            editAfter
          );
    const mergedAfter = b.empty ? editAfter : b.apply(editAfter);
    const a = documentChangeBetween(stepAfter, mergedAfter, { isSetValued });

    return {
      a,
      b,
      boundaries:
        nextBoundaries.length > 0 ? Object.freeze(nextBoundaries) : undefined,
    };
  } catch {
    return null;
  }
};

export type SelectiveEntryLike<V extends Value = Value> = Readonly<{
  base: EditorDocumentValue<V>;
  batch: Batch<V>;
  identity: object;
  origin?: Readonly<{ outside?: DocumentChange | null }> | null;
  replay: Readonly<{
    change: DocumentChange;
    record: () => Readonly<{ after: EditorDocumentValue<V> }>;
  }>;
}>;

export const matchesRevertTarget = <V extends Value>(
  entry: SelectiveEntryLike<V>,
  target: HistoryRevertTarget
): boolean => {
  const attr = stepAttributionOf(entry.identity);

  switch (target.kind) {
    case 'author': {
      return attr?.author === target.author;
    }
    case 'origin': {
      return attr?.origin === target.origin;
    }
    case 'txId': {
      return attr?.txId === target.txId;
    }
    case 'stepIds': {
      return target.stepIds.includes(historyStepId(entry.identity));
    }
    default: {
      return false;
    }
  }
};

export type SelectiveRebaseOutcome =
  | Readonly<{
      change: DocumentChange;
      missingParents: readonly string[];
      ok: true;
    }>
  | Readonly<{
      missingParents: readonly string[];
      ok: false;
      reason: 'deleted-parent' | 'root-content-diverged' | 'rebase-failed';
    }>;

export const stepsOfChange = (
  base: JsonEditorValue,
  change: DocumentChange,
  isSetValued: DocumentSetPropertyResolver
): readonly V4Step[] | null => {
  if (change.empty) return [];
  const attached = getV4Steps(change);

  if (attached) return attached;
  try {
    return extractV4Between(base, change.apply(base), { isSetValued });
  } catch {
    return null;
  }
};

const rebaseStepsOverForward = (
  stepBase: JsonEditorValue,
  forwardAfter: JsonEditorValue,
  forwardSteps: readonly V4Step[],
  candidateSteps: readonly V4Step[],
  mode: HistoryMissingParentPolicy
):
  | Readonly<{
      missingParents: readonly string[];
      ok: true;
      steps: readonly V4Step[];
    }>
  | Readonly<{
      missingParents: readonly string[];
      ok: false;
      reason: 'deleted-parent' | 'root-content-diverged' | 'rebase-failed';
    }> => {
  if (candidateSteps.length === 0) {
    return { missingParents: [], ok: true, steps: [] };
  }
  if (forwardSteps.length === 0) {
    return { missingParents: [], ok: true, steps: candidateSteps };
  }

  const res = rebaseV4Changes(stepBase, forwardSteps, candidateSteps, {
    computeAfter: false,
    deduplicateEqualRestores: true,
    formatConflictWinner: 'a',
    insertTieBreak: 'b',
  });

  if (res.ok) {
    return { missingParents: [], ok: true, steps: res.bPrime };
  }

  if (res.reason === 'root-content-diverged') {
    return {
      missingParents: [],
      ok: false,
      reason: 'root-content-diverged',
    };
  }

  if (res.reason === 'target-deleted' || res.reason === 'root-conflict') {
    const liveness = evaluateStepLiveness(forwardAfter, candidateSteps, mode);

    if (!liveness.ok) {
      return {
        missingParents: liveness.missingParents,
        ok: false,
        reason: 'deleted-parent',
      };
    }

    if (liveness.appliedSteps.length === 0) {
      return {
        missingParents: liveness.missingParents,
        ok: true,
        steps: [],
      };
    }

    // Rebase the surviving live subset across `forwardSteps` so offsets stay exact.
    const retry = rebaseV4Changes(
      stepBase,
      forwardSteps,
      liveness.appliedSteps,
      {
        computeAfter: false,
        deduplicateEqualRestores: true,
        formatConflictWinner: 'a',
        insertTieBreak: 'b',
      }
    );

    if (retry.ok) {
      return {
        missingParents: liveness.missingParents,
        ok: true,
        steps: retry.bPrime,
      };
    }

    // Fall back to step-by-step rebase for the surviving subset so independent
    // steps on other blocks still land cleanly when one step collides.
    const out: V4Step[] = [];
    const missing = new Set<string>(liveness.missingParents);

    for (const single of liveness.appliedSteps) {
      const singleRes = rebaseV4Changes(stepBase, forwardSteps, [single], {
        computeAfter: false,
        deduplicateEqualRestores: true,
        formatConflictWinner: 'a',
        insertTieBreak: 'b',
      });

      if (singleRes.ok) {
        out.push(...singleRes.bPrime);
      } else if (
        singleRes.reason === 'target-deleted' ||
        singleRes.reason === 'root-conflict'
      ) {
        const singleLive = evaluateStepLiveness(forwardAfter, [single], 'skip');

        if (singleLive.ok) {
          for (const m of singleLive.missingParents) missing.add(m);
        }
      } else {
        return {
          missingParents: [...missing],
          ok: false,
          reason:
            singleRes.reason === 'root-content-diverged'
              ? 'root-content-diverged'
              : 'rebase-failed',
        };
      }
    }

    return { missingParents: [...missing], ok: true, steps: out };
  }

  return {
    missingParents: [],
    ok: false,
    reason: 'rebase-failed',
  };
};

const detectDeletedParentRefusal = (
  beforeDoc: JsonEditorValue,
  change: DocumentChange,
  afterDoc: JsonEditorValue,
  mappedChange: DocumentChange,
  isSetValued: DocumentSetPropertyResolver,
  isRestore = false,
  hasSessionEffect = false
): Readonly<{
  missingParents: readonly string[];
  reason: 'deleted-parent' | 'root-content-diverged';
}> | null => {
  if (
    change.empty ||
    (!hasSessionEffect && isInternalTextOnlyDocumentChange(change))
  ) {
    return null;
  }
  let steps: readonly V4Step[];

  try {
    steps = extractV4Between(beforeDoc, change.apply(beforeDoc), {
      isSetValued,
    });
  } catch {
    return null;
  }
  if (steps.length === 0) return null;

  if (isRestore) {
    const dedup = deduplicateRestoredSteps(afterDoc, steps);

    if (!dedup.ok) {
      return Object.freeze({
        missingParents: Object.freeze([]),
        reason: 'root-content-diverged',
      });
    }
  }

  if (hasSessionEffect && mappedChange.empty) {
    const liveness = evaluateStepLiveness(afterDoc, steps, 'block');

    if (!liveness.ok && liveness.missingParents.length > 0) {
      return Object.freeze({
        missingParents: liveness.missingParents,
        reason: 'deleted-parent',
      });
    }
  }

  const parentInserts = steps.filter(
    (s) => s.op === 'insert_node' && 'id' in s.to
  );

  if (parentInserts.length === 0) return null;

  let droppedParentInserts = parentInserts;

  if (!mappedChange.empty) {
    let mappedSteps: readonly V4Step[];

    try {
      mappedSteps = extractV4Between(afterDoc, mappedChange.apply(afterDoc), {
        isSetValued,
      });
    } catch {
      return null;
    }

    const survivingIds = new Set<string>();

    for (const ms of mappedSteps) {
      if (
        ms.op === 'insert_node' &&
        isElementNode(ms.node) &&
        typeof ms.node.id === 'string' &&
        ms.node.id.length > 0
      ) {
        survivingIds.add(ms.node.id);
      }
    }

    droppedParentInserts = parentInserts.filter(
      (s) =>
        !(
          s.op === 'insert_node' &&
          isElementNode(s.node) &&
          typeof s.node.id === 'string' &&
          survivingIds.has(s.node.id)
        )
    );
    if (droppedParentInserts.length === 0) return null;
  }

  const liveness = evaluateStepLiveness(
    afterDoc,
    droppedParentInserts,
    'block'
  );

  if (!liveness.ok && liveness.missingParents.length > 0) {
    return Object.freeze({
      missingParents: liveness.missingParents,
      reason: 'deleted-parent',
    });
  }

  return null;
};

export const mapSelectiveHistoryMapping = <
  V extends Value,
  R extends Readonly<{
    change: DocumentChange;
    direction: 'redo' | 'undo';
    record: () => Readonly<{ after: EditorDocumentValue<V> }>;
  }>,
  K,
>(
  params: Readonly<{
    batchBase: EditorDocumentValue<V>;
    batchEffectsCount: number;
    currentBoundaries: readonly HistoryDeleteBoundary[] | undefined;
    hasSessionEffect?: boolean;
    isRestore: boolean;
    isSetValued: DocumentSetPropertyResolver;
    mapDefault: () => Readonly<{
      keptWrap: K | null;
      projected: boolean;
      readBack: boolean;
      replay: R;
      rest: DocumentChange;
    }>;
    mappingAfter: EditorDocumentValue<V>;
    mappingChange: DocumentChange;
    nextBase: EditorDocumentValue<V>;
    otherWriter: boolean;
    previousRefusal: HistoryEntryRefusal | undefined;
    recordDedupReplay: (
      after: EditorDocumentValue<V>,
      change: DocumentChange,
      dedupedAfter: EditorDocumentValue<V>
    ) => R;
    replayChange: DocumentChange;
    replayDirection: 'redo' | 'undo';
  }>
): Readonly<{
  mapped: Readonly<{
    keptWrap: K | null;
    projected: boolean;
    readBack: boolean;
    replay: R;
    rest: DocumentChange;
  }>;
  nextBoundaries: readonly HistoryDeleteBoundary[] | undefined;
  nextRefusal: HistoryEntryRefusal | undefined;
}> => {
  const {
    batchBase,
    batchEffectsCount,
    currentBoundaries,
    hasSessionEffect = false,
    isRestore,
    isSetValued,
    mapDefault,
    mappingAfter,
    mappingChange,
    nextBase,
    otherWriter,
    previousRefusal,
    recordDedupReplay,
    replayChange,
    replayDirection,
  } = params;
  let nextBoundaries = currentBoundaries;
  const deduped =
    replayDirection === 'undo' && currentBoundaries
      ? tryDeduplicatePeerTextRestore(
          batchBase,
          mappingChange,
          mappingAfter,
          replayChange,
          nextBase,
          currentBoundaries,
          isRestore,
          otherWriter,
          isSetValued
        )
      : null;

  let mapped: Readonly<{
    keptWrap: K | null;
    projected: boolean;
    readBack: boolean;
    replay: R;
    rest: DocumentChange;
  }>;

  let nextRefusal: HistoryEntryRefusal | undefined = previousRefusal;
  const isForeignRootDeleteConflict =
    !deduped &&
    !isRestore &&
    replayDirection === 'undo' &&
    replayChange.deleteRoots.size > 0 &&
    [...replayChange.deleteRoots].some(
      (root) =>
        !mappingChange.deleteRoots.has(root) &&
        !mappingChange.createRoots.has(root) &&
        !jsonEqual(
          readNamedRootChildren(batchBase.roots, root),
          readNamedRootChildren(mappingAfter.roots, root)
        )
    );

  if (deduped) {
    nextBoundaries = deduped.boundaries;
    const dedupedAfter = deduped.b.empty
      ? mappingAfter
      : deduped.b.apply(mappingAfter);

    mapped = {
      keptWrap: null,
      projected: false,
      readBack: false,
      replay: recordDedupReplay(mappingAfter, deduped.b, dedupedAfter),
      rest: deduped.a,
    };
  } else if (isForeignRootDeleteConflict) {
    mapped = {
      keptWrap: null,
      projected: false,
      readBack: false,
      replay: recordDedupReplay(
        mappingAfter,
        DocumentChange.empty,
        mappingAfter
      ),
      rest: DocumentChange.empty,
    };
    nextRefusal ??= Object.freeze({
      missingParents: Object.freeze([]),
      reason: 'root-content-diverged',
      salvagedBase: batchBase,
      salvagedChange: replayChange,
    });
  } else {
    if (replayDirection === 'undo' && currentBoundaries && !isRestore) {
      nextBoundaries = advanceDeleteBoundaries(
        currentBoundaries,
        batchBase,
        mappingChange,
        mappingAfter,
        isSetValued
      );
    }
    mapped = mapDefault();
  }

  if (
    !deduped &&
    !isForeignRootDeleteConflict &&
    !replayChange.empty &&
    (batchEffectsCount === 0 || hasSessionEffect) &&
    !isInternalTextOnlyDocumentChange(mappingChange)
  ) {
    const detected = detectDeletedParentRefusal(
      batchBase,
      replayChange,
      mappingAfter,
      mapped.replay.change,
      isSetValued,
      isRestore && replayDirection === 'undo',
      hasSessionEffect
    );

    if (detected) {
      if (!nextRefusal) {
        nextRefusal = Object.freeze({
          missingParents: detected.missingParents,
          reason: detected.reason,
          salvagedBase: batchBase,
          salvagedChange: replayChange,
        });
      } else {
        const merged = [
          ...new Set([
            ...nextRefusal.missingParents,
            ...detected.missingParents,
          ]),
        ];

        if (merged.length > nextRefusal.missingParents.length) {
          nextRefusal = Object.freeze({
            ...nextRefusal,
            missingParents: Object.freeze(merged),
          });
        }
      }
    }
  }

  return { mapped, nextBoundaries, nextRefusal };
};

type ImmutableRecordOps = ReadonlyMap<
  string,
  ReadonlyMap<string, string | null>
>;

const deletesAuthoredVerdict = (records: ImmutableRecordOps): boolean => {
  const ops = records.get('authored-verdicts');

  if (!ops) return false;
  for (const value of ops.values()) {
    if (value === null) return true;
  }

  return false;
};

/**
 * Returns true when a history change drops an authored verdict record with zero
 * surviving tree steps left to restore its pending review marks.
 */
export const hasOrphanedVerdictDrop = (
  base: EditorDocumentValue,
  change: DocumentChange,
  isSetValued: DocumentSetPropertyResolver
): boolean => {
  if (!deletesAuthoredVerdict(getInternalDocumentChangeRecords(change))) {
    return false;
  }

  return (stepsOfChange(base, change, isSetValued)?.length ?? 0) === 0;
};

export const filterRebasedImmutableRecords = (
  entryRecords: ImmutableRecordOps,
  currentDoc: JsonEditorValue,
  interveningRecords: ReadonlyArray<ImmutableRecordOps | undefined>,
  baseDoc?: JsonEditorValue,
  outside?: DocumentChange | null
): ImmutableRecordOps => {
  if (entryRecords.size === 0) return entryRecords;

  const currentStore = getValueRecords(currentDoc);
  const baseStore = baseDoc ? getValueRecords(baseDoc) : null;
  const outsideOps = outside ? getInternalDocumentChangeRecords(outside) : null;
  const filtered = new Map<string, Map<string, string | null>>();

  for (const [set, ops] of entryRecords) {
    const outsideSet = outsideOps?.get(set);
    const kept = new Map<string, string | null>();

    for (const [id, json] of ops) {
      if (outsideSet?.has(id)) continue;

      let shadowed = false;

      for (const forward of interveningRecords) {
        if (forward?.get(set)?.has(id)) {
          shadowed = true;
          break;
        }
      }
      if (shadowed) continue;

      const currentJson = getRecordText(currentStore, set, id);

      if (baseStore && getRecordText(baseStore, set, id) !== currentJson) {
        continue;
      }

      if (json === null) {
        if (currentJson === undefined) continue;
      } else if (currentJson === json) {
        continue;
      } else if (!baseStore && currentJson !== undefined) {
        // Without a base snapshot, an existing different immutable record value
        // cannot be safely overwritten without EditorRecordConflictError.
        continue;
      }

      kept.set(id, json);
    }

    if (kept.size > 0) filtered.set(set, kept);
  }

  return filtered;
};

export type SelectiveForwardStep<V extends Value = Value> = Readonly<{
  after: EditorDocumentValue<V>;
  base: EditorDocumentValue<V>;
  records?: ImmutableRecordOps;
  steps: readonly V4Step[];
}>;

export const buildInitialSelectiveForwards = <V extends Value>(
  entries: ReadonlyArray<SelectiveEntryLike<V>>,
  maxIndex: number,
  isSetValued: DocumentSetPropertyResolver
): Array<SelectiveForwardStep<V> | null> | null => {
  const forwards: Array<SelectiveForwardStep<V> | null> = [];
  const limit = Math.min(maxIndex, entries.length - 1);

  for (let j = 0; j <= limit; j += 1) {
    const entry = entries[j];
    const stepBase = entry.replay.record().after;
    const forwardAfter = entry.base;
    let forwardChange: DocumentChange;

    try {
      forwardChange = entry.batch.change.invert(entry.base);
    } catch {
      forwardChange = documentChangeBetween(stepBase, forwardAfter, {
        isSetValued,
      });
    }
    const forwardSteps = stepsOfChange(stepBase, forwardChange, isSetValued);

    if (forwardSteps === null) return null;
    const forwardRecords = getInternalDocumentChangeRecords(forwardChange);

    forwards.push({
      after: forwardAfter,
      base: stepBase,
      ...(forwardRecords.size > 0 ? { records: forwardRecords } : {}),
      steps: forwardSteps,
    });
  }

  return forwards;
};

const restoreOmittedImmutableRecords = <V extends Value>(
  base: EditorDocumentValue<V>,
  after: EditorDocumentValue<V>,
  rawRecords: ImmutableRecordOps,
  appliedRecords: ImmutableRecordOps
): EditorDocumentValue<V> => {
  if (rawRecords.size === 0) return after;

  const baseStore = getValueRecords(base);
  const restoreOps = new Map<string, Map<string, string | null>>();

  for (const [set, ops] of rawRecords) {
    const keptSet = appliedRecords.get(set);

    for (const [id] of ops) {
      if (keptSet?.has(id)) continue;
      let setOps = restoreOps.get(set);

      if (!setOps) {
        setOps = new Map();
        restoreOps.set(set, setOps);
      }
      setOps.set(id, getRecordText(baseStore, set, id) ?? null);
    }
  }

  return restoreOps.size > 0 ? deriveValue(after, {}, restoreOps) : after;
};

/**
 * Cancels a reverted entry at `matchedIndex` out of the forward chain using an
 * OT diamond across `matchedIndex - 1 .. 0` and any `extraForwards`, keeping
 * every newer entry in exact pre-reverted coordinates. Returns `false` without
 * mutating when any diamond step cannot commute cleanly to `expectedSimDoc`.
 */
export const cancelSelectiveForwardDiamond = <V extends Value>(
  effectiveForwards: Array<SelectiveForwardStep<V> | null>,
  extraForwards: Array<SelectiveForwardStep<V>>,
  matchedIndex: number,
  entry: SelectiveEntryLike<V>,
  expectedSimDoc: EditorDocumentValue<V>,
  isSetValued: DocumentSetPropertyResolver,
  keptEntryChange: DocumentChange = entry.batch.change,
  appliedRecords: ImmutableRecordOps = getInternalDocumentChangeRecords(
    keptEntryChange
  )
): boolean => {
  const initialCancelSteps = stepsOfChange(
    entry.base,
    keptEntryChange,
    isSetValued
  );

  if (initialCancelSteps === null) return false;

  const baseAfter =
    keptEntryChange === entry.batch.change
      ? entry.replay.record().after
      : keptEntryChange.empty
        ? entry.base
        : keptEntryChange.apply(entry.base);
  let cancelAfter = restoreOmittedImmutableRecords(
    entry.base,
    baseAfter,
    getInternalDocumentChangeRecords(keptEntryChange),
    appliedRecords
  );
  let cancelSteps: readonly V4Step[] = initialCancelSteps;

  const updatedForwards = new Map<number, SelectiveForwardStep<V>>();
  const updatedExtras: Array<SelectiveForwardStep<V>> = [];

  const stepDiamond = (
    fwd: SelectiveForwardStep<V>
  ): SelectiveForwardStep<V> | null => {
    const res = rebaseV4Changes(fwd.base, fwd.steps, cancelSteps, {
      deduplicateEqualRestores: true,
      formatConflictWinner: 'a',
      insertTieBreak: 'b',
    });

    if (!res.ok) return null;

    let nextAfter = res.after as EditorDocumentValue<V>;

    if (fwd.records && fwd.records.size > 0) {
      const recordChange = createInternalDocumentChange(new Map(), {
        records: fwd.records,
      });

      try {
        nextAfter = recordChange.apply(nextAfter);
      } catch {
        return null;
      }
    }
    if (appliedRecords.size > 0) {
      nextAfter = deriveValue(nextAfter, {}, appliedRecords);
    }

    const nextFwd: SelectiveForwardStep<V> = {
      after: nextAfter,
      base: cancelAfter,
      ...(fwd.records && fwd.records.size > 0 ? { records: fwd.records } : {}),
      steps: res.aPrime,
    };

    cancelAfter = nextAfter;
    cancelSteps = res.bPrime;

    return nextFwd;
  };

  for (let k = matchedIndex - 1; k >= 0; k -= 1) {
    const fwd = effectiveForwards[k];

    if (!fwd) continue;
    const nextFwd = stepDiamond(fwd);

    if (!nextFwd) return false;
    updatedForwards.set(k, nextFwd);
  }

  for (const extra of extraForwards) {
    const nextExtra = stepDiamond(extra);

    if (!nextExtra) return false;
    updatedExtras.push(nextExtra);
  }

  if (
    canonicalDocumentDigest(cancelAfter) !==
    canonicalDocumentDigest(expectedSimDoc)
  ) {
    return false;
  }

  effectiveForwards[matchedIndex] = null;
  for (const [k, nextFwd] of updatedForwards) {
    effectiveForwards[k] = nextFwd;
  }
  extraForwards.splice(0, extraForwards.length, ...updatedExtras);

  return true;
};

export const rebaseSalvagedRefusalChange = <V extends Value>(
  salvagedBase: EditorDocumentValue<V>,
  salvagedChange: DocumentChange,
  currentDoc: EditorDocumentValue<V>,
  isSetValued: DocumentSetPropertyResolver,
  mode: HistoryMissingParentPolicy
): SelectiveRebaseOutcome => {
  const initialSteps = stepsOfChange(salvagedBase, salvagedChange, isSetValued);

  if (initialSteps === null) {
    return { missingParents: [], ok: false, reason: 'rebase-failed' };
  }

  const dedup = deduplicateRestoredSteps(currentDoc, initialSteps);

  if (!dedup.ok) {
    return {
      missingParents: dedup.conflictingIds,
      ok: false,
      reason: 'root-content-diverged',
    };
  }

  const liveness = evaluateStepLiveness(currentDoc, dedup.steps, mode);

  if (!liveness.ok) {
    return {
      missingParents: liveness.missingParents,
      ok: false,
      reason: 'deleted-parent',
    };
  }

  const salvagedRecords = filterRebasedImmutableRecords(
    getInternalDocumentChangeRecords(salvagedChange),
    currentDoc,
    []
  );

  if (liveness.appliedSteps.length === 0) {
    if (salvagedRecords.size === 0) {
      return {
        change: DocumentChange.empty,
        missingParents: [...liveness.missingParents],
        ok: true,
      };
    }
    if (
      liveness.missingParents.length > 0 ||
      deletesAuthoredVerdict(salvagedRecords)
    ) {
      return {
        missingParents: [...liveness.missingParents],
        ok: false,
        reason: 'deleted-parent',
      };
    }
  }

  try {
    const change = bindV4DocumentChange(
      createV4DocumentChange(liveness.appliedSteps, {
        records: salvagedRecords,
      }),
      currentDoc
    );

    return {
      change,
      missingParents: [...liveness.missingParents],
      ok: true,
    };
  } catch {
    return {
      missingParents: [...liveness.missingParents],
      ok: false,
      reason: 'rebase-failed',
    };
  }
};

/**
 * Rebases an interior (or head) history entry at `targetIndex` forward across
 * newer entries `targetIndex - 1 .. 0` (plus any extra intervening changes
 * already planned in a multi-entry revert) onto `currentDoc`.
 */
export const rebaseSelectiveEntryToHead = <V extends Value>(
  entries: ReadonlyArray<SelectiveEntryLike<V>>,
  targetIndex: number,
  currentDoc: EditorDocumentValue<V>,
  isSetValued: DocumentSetPropertyResolver,
  mode: HistoryMissingParentPolicy,
  extraForwardChanges: ReadonlyArray<SelectiveForwardStep<V>> = [],
  effectiveForwards?: ReadonlyArray<SelectiveForwardStep<V> | null>,
  hasPreservedRefusal = false
): SelectiveRebaseOutcome => {
  const entry = entries[targetIndex];
  const initialSteps = stepsOfChange(
    entry.base,
    entry.batch.change,
    isSetValued
  );

  if (initialSteps === null) {
    return { missingParents: [], ok: false, reason: 'rebase-failed' };
  }

  let steps: readonly V4Step[] = initialSteps;
  const allMissing = new Set<string>();
  const interveningRecords: Array<ImmutableRecordOps | undefined> = [];

  for (let j = targetIndex - 1; j >= 0; j -= 1) {
    let stepBase: EditorDocumentValue<V>;
    let forwardAfter: EditorDocumentValue<V>;
    let forwardSteps: readonly V4Step[] | null;

    if (effectiveForwards) {
      const fwd = effectiveForwards[j];

      if (!fwd) continue;
      stepBase = fwd.base;
      forwardAfter = fwd.after;
      forwardSteps = fwd.steps;
      if (fwd.records && fwd.records.size > 0) {
        interveningRecords.push(fwd.records);
      }
    } else {
      const newer = entries[j];

      stepBase = newer.replay.record().after;
      forwardAfter = newer.base;
      let forwardChange: DocumentChange;

      try {
        forwardChange = newer.batch.change.invert(newer.base);
      } catch {
        forwardChange = documentChangeBetween(stepBase, forwardAfter, {
          isSetValued,
        });
      }
      forwardSteps = stepsOfChange(stepBase, forwardChange, isSetValued);
      const newerRecords = getInternalDocumentChangeRecords(forwardChange);

      if (newerRecords.size > 0) interveningRecords.push(newerRecords);
    }

    if (forwardSteps === null) {
      return { missingParents: [], ok: false, reason: 'rebase-failed' };
    }

    const rebased = rebaseStepsOverForward(
      stepBase,
      forwardAfter,
      forwardSteps,
      steps,
      mode
    );

    if (!rebased.ok) return rebased;
    for (const m of rebased.missingParents) allMissing.add(m);
    ({ steps } = rebased);
  }

  for (const extra of extraForwardChanges) {
    if (extra.records && extra.records.size > 0) {
      interveningRecords.push(extra.records);
    }
    const rebased = rebaseStepsOverForward(
      extra.base,
      extra.after,
      extra.steps,
      steps,
      mode
    );

    if (!rebased.ok) return rebased;
    for (const m of rebased.missingParents) allMissing.add(m);
    ({ steps } = rebased);
  }

  const dedup = deduplicateRestoredSteps(currentDoc, steps);

  if (!dedup.ok) {
    return {
      missingParents: dedup.conflictingIds,
      ok: false,
      reason: 'root-content-diverged',
    };
  }

  const liveness = evaluateStepLiveness(currentDoc, dedup.steps, mode);

  if (!liveness.ok) {
    return {
      missingParents: liveness.missingParents,
      ok: false,
      reason: 'deleted-parent',
    };
  }

  for (const m of liveness.missingParents) allMissing.add(m);

  const rebasedRecords = filterRebasedImmutableRecords(
    getInternalDocumentChangeRecords(entry.batch.change),
    currentDoc,
    interveningRecords,
    entry.base,
    entry.origin?.outside
  );

  // Never apply orphaned immutable records when a mixed entry's tree steps were
  // dropped by missing parents, or when an authored verdict drop has zero tree
  // steps left to restore its pending marks.
  if (liveness.appliedSteps.length === 0) {
    if (rebasedRecords.size === 0) {
      return {
        change: DocumentChange.empty,
        missingParents: [...allMissing],
        ok: true,
      };
    }
    if (
      allMissing.size > 0 ||
      hasPreservedRefusal ||
      deletesAuthoredVerdict(rebasedRecords)
    ) {
      return {
        missingParents: [...allMissing],
        ok: false,
        reason: 'deleted-parent',
      };
    }
  }

  try {
    const change = bindV4DocumentChange(
      createV4DocumentChange(liveness.appliedSteps, {
        records: rebasedRecords,
      }),
      currentDoc
    );

    return {
      change,
      missingParents: [...allMissing],
      ok: true,
    };
  } catch {
    return {
      missingParents: [...allMissing],
      ok: false,
      reason: 'rebase-failed',
    };
  }
};

/**
 * Rebases an authored decision's `unsettle` (D1 -> D_unsettled) and optional
 * `rest` (D_unsettled -> D0) forward across intervening entries onto
 * `currentDoc`, transforming each intervening forward step over `unsettle` so
 * `rest` is always rebased in `D_unsettled` coordinates.
 */
export const rebaseSelectiveUnsettleAndRest = <V extends Value>(
  entries: ReadonlyArray<SelectiveEntryLike<V>>,
  targetIndex: number,
  rawUnsettle: DocumentChange,
  rawRest: DocumentChange | undefined,
  currentDoc: EditorDocumentValue<V>,
  isSetValued: DocumentSetPropertyResolver,
  mode: HistoryMissingParentPolicy
): Readonly<{ rest?: DocumentChange; unsettle?: DocumentChange }> => {
  const targetEntry = entries[targetIndex];
  const unsettleEntries = entries.map((entry, idx) =>
    idx === targetIndex
      ? { ...entry, batch: { ...entry.batch, change: rawUnsettle } }
      : entry
  );
  const unsettleOutcome = rebaseSelectiveEntryToHead(
    unsettleEntries,
    targetIndex,
    currentDoc,
    isSetValued,
    mode
  );

  if (!unsettleOutcome.ok) return {};
  if (!rawRest) return { unsettle: unsettleOutcome.change };

  const unsettleSteps0 = stepsOfChange(
    targetEntry.base,
    rawUnsettle,
    isSetValued
  );

  if (unsettleSteps0 === null) return { unsettle: unsettleOutcome.change };

  try {
    let curUnsettleSteps = unsettleSteps0;
    let curUnsettledDoc = rawUnsettle.apply(targetEntry.base);
    const initialRestSteps = stepsOfChange(
      curUnsettledDoc,
      rawRest,
      isSetValued
    );

    if (initialRestSteps === null) return { unsettle: unsettleOutcome.change };

    const unsettledForwards: Array<SelectiveForwardStep<V>> = [];

    for (let j = targetIndex - 1; j >= 0; j -= 1) {
      const newer = entries[j];
      const stepBase = newer.replay.record().after;
      const forwardAfter = newer.base;
      let forwardChange: DocumentChange;

      try {
        forwardChange = newer.batch.change.invert(newer.base);
      } catch {
        forwardChange = documentChangeBetween(stepBase, forwardAfter, {
          isSetValued,
        });
      }
      const forwardSteps = stepsOfChange(stepBase, forwardChange, isSetValued);

      if (forwardSteps === null) return { unsettle: unsettleOutcome.change };

      if (forwardSteps.length === 0) continue;
      if (curUnsettleSteps.length === 0) {
        const nextUnsettled =
          createV4DocumentChange(forwardSteps).apply(curUnsettledDoc);

        unsettledForwards.push({
          after: nextUnsettled,
          base: curUnsettledDoc,
          steps: forwardSteps,
        });
        curUnsettledDoc = nextUnsettled;
        continue;
      }

      const diamond = rebaseV4Changes(
        stepBase,
        forwardSteps,
        curUnsettleSteps,
        {
          computeAfter: false,
          deduplicateEqualRestores: true,
          formatConflictWinner: 'a',
          insertTieBreak: 'b',
        }
      );

      if (!diamond.ok) return { unsettle: unsettleOutcome.change };

      const nextUnsettled =
        diamond.aPrime.length === 0
          ? curUnsettledDoc
          : createV4DocumentChange(diamond.aPrime).apply(curUnsettledDoc);

      unsettledForwards.push({
        after: nextUnsettled,
        base: curUnsettledDoc,
        steps: diamond.aPrime,
      });
      curUnsettledDoc = nextUnsettled;
      curUnsettleSteps = diamond.bPrime;
    }

    const finalUnsettledDoc = unsettleOutcome.change.apply(currentDoc);
    let restSteps: readonly V4Step[] = initialRestSteps;

    for (const fwd of unsettledForwards) {
      const rebased = rebaseStepsOverForward(
        fwd.base,
        fwd.after,
        fwd.steps,
        restSteps,
        mode
      );

      if (!rebased.ok) return { unsettle: unsettleOutcome.change };
      ({ steps: restSteps } = rebased);
    }

    const dedup = deduplicateRestoredSteps(finalUnsettledDoc, restSteps);

    if (!dedup.ok) return { unsettle: unsettleOutcome.change };

    const liveness = evaluateStepLiveness(finalUnsettledDoc, dedup.steps, mode);

    if (!liveness.ok) return { unsettle: unsettleOutcome.change };

    const restRecords = filterRebasedImmutableRecords(
      getInternalDocumentChangeRecords(rawRest),
      finalUnsettledDoc,
      []
    );
    const restChange =
      liveness.appliedSteps.length === 0 && restRecords.size === 0
        ? DocumentChange.empty
        : bindV4DocumentChange(
            createV4DocumentChange(liveness.appliedSteps, {
              records: restRecords,
            }),
            finalUnsettledDoc
          );

    return { rest: restChange, unsettle: unsettleOutcome.change };
  } catch {
    return { unsettle: unsettleOutcome.change };
  }
};

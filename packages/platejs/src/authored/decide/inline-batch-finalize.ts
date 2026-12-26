import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type Transaction,
} from '../../core';
import { DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import { getAuthoredEntries, getMarkChangeId } from '../node-helpers';
import {
  countDocElements,
  isPlainRecord,
  readVerdictOutcomeFromMap,
} from '../verdict-helpers';
import type { DecideBatchContext } from './inline-batch-remove';
import { walkDocPostOrder, walkDocPreOrder } from './inline-helpers';
import { mergeNeighborsInTx } from './merge-neighbors';

export function runDecidePhase3And4(
  ctx: DecideBatchContext,
  tx: Transaction,
  rejectedInsertions: ReadonlySet<string>,
  replacementKey: (id: string, path: Path, root?: string) => string
): void {
  const {
    actionForMark,
    appliedVerdictOutcomes,
    editor,
    matchesMark,
    recordAppliedMark,
  } = ctx;

  type LiftHit = {
    readonly path: Path;
    readonly root?: string;
  };
  const shouldLift = (node: Descendant) =>
    isElementNode(node) &&
    getAuthoredEntries(node).some(
      (mark) =>
        (mark.kind === 'unwrap' && actionForMark(mark) === 'accept') ||
        (mark.kind === 'wrap' && actionForMark(mark) === 'reject')
    );
  // Nested wrappers can require each other in the schema. Lift them together.
  const liftChildren = (node: Descendant): Descendant[] => {
    if (!isElementNode(node) || !shouldLift(node)) return [node];
    for (const mark of getAuthoredEntries(node)) {
      if (matchesMark(mark)) recordAppliedMark(mark);
    }
    return node.children.flatMap(liftChildren);
  };
  const findNextLiftTarget = (doc: DocumentValue): LiftHit | null => {
    let hit: LiftHit | null = null;
    walkDocPreOrder(doc, (node, path, root) => {
      if (!hit && shouldLift(node)) hit = { path, root };
      return hit !== null;
    });
    return hit;
  };
  const phase3Budget = countDocElements(tx.getValue()) + 16;
  for (let guard = 0; guard < phase3Budget; guard += 1) {
    const docBefore = tx.getValue();
    const liftTarget = findNextLiftTarget(docBefore);
    if (!liftTarget) break;
    const { path, root } = liftTarget;
    const target = getNodeAtDoc(docBefore, path, root);
    if (!target || !isElementNode(target)) {
      throw DECIDE_NON_PROGRESS_ABORT;
    }
    const stepsBefore = tx.steps.length;
    const parentPath = path.slice(0, -1);
    const idx = path.at(-1) ?? 0;
    const children = liftChildren(target);
    tx.removeNodes(parentPath, idx, 1, root);
    if (children.length > 0) {
      tx.insertNodes(parentPath, idx, children, root);
    }
    if (parentPath.length > 0) {
      mergeNeighborsInTx(editor, tx, parentPath, Math.max(0, idx - 1), root);
    }
    if (tx.steps.length === stepsBefore && tx.getValue() === docBefore) {
      throw DECIDE_NON_PROGRESS_ABORT;
    }
  }
  if (findNextLiftTarget(tx.getValue()) !== null) {
    throw DECIDE_NON_PROGRESS_ABORT;
  }

  // Phase 4: Property/format resolution and stripping all remaining matched marks
  // (including accept insert, reject delete, accept split/end, reject join, accept wrap/reserve, reject unwrap, format/update).
  const remainingUpdates: Array<{
    readonly isText: boolean;
    readonly patch: Record<string, unknown>;
    readonly path: Path;
    readonly root?: string;
  }> = [];
  const docVerdicts = tx.getValue().records?.['authored-verdicts'];
  walkDocPostOrder(tx.getValue(), (node, path, root) => {
    const entries = getAuthoredEntries(node);
    if (entries.length === 0) return;
    const matched = entries.filter(matchesMark);
    if (matched.length === 0) return;
    for (const m of matched) recordAppliedMark(m);

    const rejectedMatched: Array<{
      readonly mark: Record<string, unknown>;
      readonly origIdx: number;
    }> = [];
    const acceptedMatched: Array<Record<string, unknown>> = [];
    for (let ei = 0; ei < entries.length; ei += 1) {
      const act = actionForMark(entries[ei]);
      if (act === 'reject') {
        rejectedMatched.push({ mark: entries[ei], origIdx: ei });
      } else if (act === 'accept') {
        acceptedMatched.push(entries[ei]);
      }
    }
    if (
      rejectedMatched.length === 0 &&
      acceptedMatched.length === matched.length &&
      docVerdicts &&
      typeof docVerdicts === 'object' &&
      acceptedMatched.every(
        (m) =>
          (m.kind === 'format' || m.kind === 'update') &&
          m.key !== 'columnWidths' &&
          m.key !== 'colSizes' &&
          typeof m.after === 'string' &&
          readVerdictOutcomeFromMap(
            docVerdicts as Readonly<Record<string, unknown>>,
            m.after
          ) === 'rejected'
      )
    ) {
      return;
    }

    const remainingIndexed: Array<{
      readonly origIdx: number;
      mark: Record<string, unknown>;
    }> = [];
    for (let ei = 0; ei < entries.length; ei += 1) {
      if (!matchesMark(entries[ei])) {
        remainingIndexed.push({
          mark: { ...entries[ei] },
          origIdx: ei,
        });
      }
    }
    const patch: Record<string, unknown> = {};

    const touchesPropKey = (m: Record<string, unknown>, key: string): boolean =>
      (m.kind === 'format' || m.kind === 'update') &&
      (m.key === key || (isPlainRecord(m.prev) && Object.hasOwn(m.prev, key)));

    const relinkNextSurvivingBefore = (
      rejectedIdx: number,
      key: string,
      hasInheritedBefore: boolean,
      inheritedBefore: unknown
    ): void => {
      for (const item of remainingIndexed) {
        if (item.origIdx <= rejectedIdx) continue;
        if (!touchesPropKey(item.mark, key)) continue;
        if (item.mark.key === key) {
          if (hasInheritedBefore) {
            item.mark.before = cloneValue(inheritedBefore);
          } else {
            delete item.mark.before;
          }
        }
        if (
          isPlainRecord(item.mark.prev) &&
          Object.hasOwn(item.mark.prev, key)
        ) {
          const nextPrev = { ...item.mark.prev };
          if (hasInheritedBefore) {
            nextPrev[key] = cloneValue(inheritedBefore);
          } else {
            delete nextPrev[key];
          }
          item.mark.prev = nextPrev;
        }
        break;
      }
    };

    if (rejectedMatched.length > 0) {
      for (let i = rejectedMatched.length - 1; i >= 0; i -= 1) {
        const { mark: m, origIdx } = rejectedMatched[i];
        if (!m || (m.kind !== 'format' && m.kind !== 'update')) {
          continue;
        }
        if (
          typeof m.key === 'string' &&
          isSafeObjectKey(m.key) &&
          m.key !== 'children' &&
          m.key !== 'text'
        ) {
          const { key } = m;
          const hasBefore = Object.hasOwn(m, 'before');
          const hasPrevKey =
            isPlainRecord(m.prev) && Object.hasOwn(m.prev, key);
          const inheritedVal = hasBefore
            ? m.before
            : hasPrevKey
              ? (m.prev as Record<string, unknown>)[key]
              : undefined;
          relinkNextSurvivingBefore(
            origIdx,
            key,
            hasBefore || hasPrevKey,
            inheritedVal
          );
          const remainingForKey = remainingIndexed
            .map((r) => r.mark)
            .filter((r) => touchesPropKey(r, key));
          if (remainingForKey.length > 0) {
            const latest = remainingForKey.at(-1);
            if (latest && isPlainRecord(latest.write)) {
              patch[key] =
                latest.write.kind === 'set'
                  ? cloneValue(latest.write.value)
                  : undefined;
            }
          } else if (hasBefore) {
            patch[key] = cloneValue(m.before);
          } else if (hasPrevKey) {
            patch[key] = cloneValue((m.prev as Record<string, unknown>)[key]);
          } else {
            patch[key] = undefined;
          }
        } else if (isPlainRecord(m.prev)) {
          for (const k of Object.keys(m.prev)) {
            if (!isSafeObjectKey(k) || k === 'children' || k === 'text') {
              continue;
            }
            relinkNextSurvivingBefore(origIdx, k, true, m.prev[k]);
            const remainingForKey = remainingIndexed
              .map((r) => r.mark)
              .filter((r) => touchesPropKey(r, k));
            if (remainingForKey.length === 0) {
              patch[k] = cloneValue(m.prev[k]);
            }
          }
        }
      }
    }
    if (acceptedMatched.length > 0) {
      // Accept: apply deferred format writes (such as columnWidths after Delete column).
      for (const m of acceptedMatched) {
        if (
          (m.kind === 'format' || m.kind === 'update') &&
          (m.key === 'columnWidths' || m.key === 'colSizes') &&
          isPlainRecord(m.write)
        ) {
          patch[m.key] =
            m.write.kind === 'set' ? cloneValue(m.write.value) : undefined;
        }
      }
    }

    const nextRemaining = remainingIndexed.map((r) => r.mark);
    // Retain the deletion half of a rejected replacement for later decisions.
    for (const { mark } of rejectedMatched) {
      if (
        mark.kind === 'delete' &&
        mark.move === undefined &&
        isTextNode(node) &&
        rejectedInsertions.has(
          replacementKey(getMarkChangeId(mark) ?? '', path, root)
        )
      ) {
        nextRemaining.push({ ...mark, kind: 'held' });
      }
    }
    patch.authored = nextRemaining.length > 0 ? nextRemaining : undefined;

    remainingUpdates.push({
      isText: isTextNode(node),
      patch,
      path,
      root,
    });
  });

  const touchedContainers = new Map<
    string,
    { readonly path: Path; readonly root?: string }
  >();
  const recordContainer = (path: Path, root?: string) => {
    if (path.length === 0) return;
    const key = `${root ?? ''}:${path.join(',')}`;
    if (!touchedContainers.has(key)) {
      touchedContainers.set(key, { path, root });
    }
  };

  for (const upd of remainingUpdates) {
    tx.setNodeProps(upd.path, upd.patch, upd.root);
    if (!upd.isText) {
      recordContainer(upd.path, upd.root);
    }
    if (upd.path.length > 1) {
      recordContainer(upd.path.slice(0, -1), upd.root);
    }
  }

  const sortedContainers = [...touchedContainers.values()].sort(
    (a, b) => b.path.length - a.path.length
  );
  for (const container of sortedContainers) {
    for (let guard = 0; guard < 256; guard += 1) {
      const parent = getNodeAtDoc(
        tx.getValue(),
        container.path,
        container.root
      );
      if (!parent || !isElementNode(parent) || parent.children.length < 2) {
        break;
      }
      const beforeLen = parent.children.length;
      for (let idx = parent.children.length - 2; idx >= 0; idx -= 1) {
        mergeNeighborsInTx(editor, tx, container.path, idx, container.root);
      }
      const afterParent = getNodeAtDoc(
        tx.getValue(),
        container.path,
        container.root
      );
      if (
        !afterParent ||
        !isElementNode(afterParent) ||
        afterParent.children.length >= beforeLen
      ) {
        break;
      }
    }
  }
  if (ctx.intent === 'decide') {
    for (const [vid, batchOutcome] of appliedVerdictOutcomes) {
      const recordKey = `${vid}:${batchOutcome}`;
      tx.setRecord('authored-verdicts', recordKey, {
        change: vid,
        changeId: vid,
        outcome: batchOutcome,
      });
    }
  }
}

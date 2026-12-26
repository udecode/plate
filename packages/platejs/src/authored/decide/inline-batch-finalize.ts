import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Transaction,
} from '../../core';
import { DECIDE_NON_PROGRESS_ABORT } from '../contracts';
import {
  getAuthoredEntries,
  getMarkChangeId,
  isFormatMark,
  isSafePropKey,
  readMarkBeforeValue,
  toAuthoredProp,
} from '../node-helpers';
import {
  getDocVerdicts,
  isPlainRecord,
  readVerdictOutcomeFromMap,
} from '../verdict-helpers';
import type { DecideBatchContext } from './inline-batch-remove';
import {
  runDecideFixpoint,
  walkDocPostOrder,
  walkDocPreOrder,
} from './inline-helpers';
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
  const findNextLiftTarget = (
    doc: DocumentValue
  ): { readonly path: Path; readonly root?: string } | null => {
    let hit: { readonly path: Path; readonly root?: string } | null = null;
    walkDocPreOrder(doc, (node, path, root) => {
      if (!hit && shouldLift(node)) hit = { path, root };
      return hit !== null;
    });
    return hit;
  };
  runDecideFixpoint(tx, findNextLiftTarget, ({ path, root }, docBefore) => {
    const target = getNodeAtDoc(docBefore, path, root);
    if (!isElementNode(target)) throw DECIDE_NON_PROGRESS_ABORT;
    const parentPath = path.slice(0, -1);
    const idx = path.at(-1) ?? 0;
    const children = liftChildren(target);
    tx.removeNodes(parentPath, idx, 1, root);
    if (children.length > 0) tx.insertNodes(parentPath, idx, children, root);
    if (parentPath.length > 0) {
      mergeNeighborsInTx(editor, tx, parentPath, Math.max(0, idx - 1), root);
    }
  });

  const remainingUpdates: Array<{
    readonly isText: boolean;
    readonly patch: Record<string, unknown>;
    readonly path: Path;
    readonly root?: string;
  }> = [];
  const docVerdicts = getDocVerdicts(tx.getValue().records);
  walkDocPostOrder(tx.getValue(), (node, path, root) => {
    const entries = getAuthoredEntries(node);
    const matched = entries.filter(matchesMark);
    if (matched.length === 0) return;
    for (const m of matched) recordAppliedMark(m);

    const rejectedMatched: Array<{
      readonly mark: Record<string, unknown>;
      readonly origIdx: number;
    }> = [];
    const acceptedMatched: Array<Record<string, unknown>> = [];
    const remainingIndexed: Array<{
      readonly origIdx: number;
      mark: Record<string, unknown>;
    }> = [];
    for (let ei = 0; ei < entries.length; ei += 1) {
      const entry = entries[ei];
      const act = actionForMark(entry);
      if (act === 'reject') rejectedMatched.push({ mark: entry, origIdx: ei });
      else if (act === 'accept') acceptedMatched.push(entry);
      else remainingIndexed.push({ mark: { ...entry }, origIdx: ei });
    }
    if (
      rejectedMatched.length === 0 &&
      acceptedMatched.length === matched.length &&
      docVerdicts &&
      acceptedMatched.every(
        (m) =>
          isFormatMark(m) &&
          m.key !== 'columnWidths' &&
          m.key !== 'colSizes' &&
          typeof m.after === 'string' &&
          readVerdictOutcomeFromMap(docVerdicts, m.after) === 'rejected'
      )
    ) {
      return;
    }

    const patch: Record<string, unknown> = {};
    const touchesPropKey = (m: Record<string, unknown>, key: string): boolean =>
      isFormatMark(m) &&
      (m.key === key || (isPlainRecord(m.prev) && Object.hasOwn(m.prev, key)));

    const revertKey = (
      rejectedIdx: number,
      key: string,
      hasBefore: boolean,
      beforeVal: unknown,
      applyLatestWrite: boolean
    ): void => {
      for (const item of remainingIndexed) {
        if (item.origIdx <= rejectedIdx || !touchesPropKey(item.mark, key)) {
          continue;
        }
        if (item.mark.key === key) {
          if (hasBefore) item.mark.before = cloneValue(beforeVal);
          else delete item.mark.before;
        }
        if (
          isPlainRecord(item.mark.prev) &&
          Object.hasOwn(item.mark.prev, key)
        ) {
          const nextPrev = { ...item.mark.prev };
          if (hasBefore) nextPrev[key] = cloneValue(beforeVal);
          else delete nextPrev[key];
          item.mark.prev = nextPrev;
        }
        break;
      }
      const remainingForKey = remainingIndexed
        .map((r) => r.mark)
        .filter((r) => touchesPropKey(r, key));
      if (remainingForKey.length > 0) {
        if (applyLatestWrite) {
          const latest = remainingForKey.at(-1);
          if (latest && isPlainRecord(latest.write)) {
            patch[key] =
              latest.write.kind === 'set'
                ? cloneValue(latest.write.value)
                : undefined;
          }
        }
      } else {
        patch[key] = hasBefore ? cloneValue(beforeVal) : undefined;
      }
    };

    for (let i = rejectedMatched.length - 1; i >= 0; i -= 1) {
      const { mark: m, origIdx } = rejectedMatched[i];
      if (!m || !isFormatMark(m)) continue;
      if (typeof m.key === 'string' && isSafePropKey(m.key)) {
        const { has, value } = readMarkBeforeValue(m, m.key);
        revertKey(origIdx, m.key, has, value, true);
      } else if (isPlainRecord(m.prev)) {
        for (const k of Object.keys(m.prev)) {
          if (isSafePropKey(k)) revertKey(origIdx, k, true, m.prev[k], false);
        }
      }
    }
    for (const m of acceptedMatched) {
      if (
        isFormatMark(m) &&
        (m.key === 'columnWidths' || m.key === 'colSizes') &&
        isPlainRecord(m.write)
      ) {
        patch[m.key] =
          m.write.kind === 'set' ? cloneValue(m.write.value) : undefined;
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
    patch.authored = toAuthoredProp(nextRemaining);
    remainingUpdates.push({ isText: isTextNode(node), patch, path, root });
  });

  const touchedContainers = new Map<
    string,
    { readonly path: Path; readonly root?: string }
  >();
  const recordContainer = (path: Path, root?: string) => {
    if (path.length === 0) return;
    const key = `${root ?? ''}:${path.join(',')}`;
    if (!touchedContainers.has(key)) touchedContainers.set(key, { path, root });
  };

  for (const upd of remainingUpdates) {
    tx.setNodeProps(upd.path, upd.patch, upd.root);
    if (!upd.isText) recordContainer(upd.path, upd.root);
    if (upd.path.length > 1) recordContainer(upd.path.slice(0, -1), upd.root);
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
      if (!isElementNode(parent) || parent.children.length < 2) break;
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
        !isElementNode(afterParent) ||
        afterParent.children.length >= beforeLen
      ) {
        break;
      }
    }
  }
  if (ctx.intent === 'decide') {
    for (const [vid, batchOutcome] of appliedVerdictOutcomes) {
      tx.setRecord('authored-verdicts', `${vid}:${batchOutcome}`, {
        change: vid,
        changeId: vid,
        outcome: batchOutcome,
      });
    }
  }
}

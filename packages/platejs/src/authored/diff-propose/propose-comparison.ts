import type { Editor } from '../../core';
import { valueGet } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { authoredPropose } from '../api';
import type { AuthoredComparisonImportResult } from '../types';
import { createApplyComparisonOp, updateComparisonIndexMap } from './apply-op';
import { type ComparisonDocInput, planComparisonOps } from './compare-ops';

export function proposeAuthoredComparison(
  editor: Editor,
  input: Readonly<{
    comparison?: unknown;
    data?: Readonly<Record<string, unknown>>;
    granularity?: 'block' | 'document';
    groupIds?: readonly string[];
  }>
): AuthoredComparisonImportResult {
  const cmp = input?.comparison as ComparisonDocInput | undefined;
  const beforeDoc = cmp?.before?.document;
  const afterDoc = cmp?.after?.document;
  if (!beforeDoc || !afterDoc) {
    return { conflicts: [], importedCount: 0, status: 'unchanged' };
  }
  const { indexMaps, ops } = planComparisonOps(
    beforeDoc,
    afterDoc,
    valueGet(editor)
  );
  if (ops.length === 0) {
    return { conflicts: [], importedCount: 0, status: 'unchanged' };
  }
  const applyOpInTx = createApplyComparisonOp(editor, indexMaps);
  let importedCount = 0;
  if (input.granularity === 'block') {
    const ids: string[] = [];
    let refused = false;
    for (const op of ops) {
      let opChangeId = '';
      let opDelta = 0;
      const committed = editor.tx(
        (tx) => {
          opChangeId = authoredPropose(
            tx,
            input.data ? { data: input.data } : undefined
          );
          opDelta = applyOpInTx(tx, op);
        },
        { merge: false, origin: 'authored:comparison', save: true }
      );
      if (committed !== null) {
        updateComparisonIndexMap(indexMaps, op, opDelta);
        importedCount += 1;
        if (opChangeId) ids.push(opChangeId);
      } else if (
        EDITOR_INTERNALS.get(editor)?.getLastRefusal?.() !== undefined
      ) {
        refused = true;
      }
    }
    if (importedCount === 0) {
      if (refused) return { status: 'blocked', reason: 'dependency' };
      return {
        conflicts: [],
        ids: [],
        importedCount: 0,
        status: 'unchanged',
      };
    }
    return {
      conflicts: [],
      ids,
      importedCount,
      status: 'applied',
    };
  }

  let docChangeId = '';
  const committed = editor.tx(
    (tx) => {
      docChangeId = authoredPropose(
        tx,
        input.data ? { data: input.data } : undefined
      );
      for (const op of ops) {
        const opDelta = applyOpInTx(tx, op);
        updateComparisonIndexMap(indexMaps, op, opDelta);
        importedCount += 1;
      }
    },
    { origin: 'authored:comparison', save: true }
  );

  if (committed === null || importedCount === 0) {
    return {
      conflicts: [],
      ids: [],
      importedCount: 0,
      status: 'unchanged',
    };
  }
  return {
    conflicts: [],
    ids: docChangeId ? [docChangeId] : [],
    importedCount,
    status: 'applied',
  };
}

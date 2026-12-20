import { chunkedGet, getDocMainChunks } from '../chunk-list';
import { assertSafeObjectKey, sameValue } from '../clone';
import type { Editor } from '../editor-types';
import {
  assertEnvelopeSchema,
  validateSharedStateRecords,
} from '../persistence';
import { isObj, nonEmptyString } from '../plugin-utils';
import { getTxDraft } from '../tx';
import {
  assertOpen,
  setMeta,
  createRoot,
  deleteRecord,
  deleteRoot,
  getValue,
  setRecord,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { EMPTY_META, diffRecordMaps } from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type Path,
  type Selection,
  isElementNode,
} from '../types';

export const nodesEqual = (
  a: Descendant | undefined,
  b: Descendant | undefined
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (!isElementNode(a) || !isElementNode(b)) {
    return sameValue(a, b);
  }
  if (a.type !== b.type || a.children.length !== b.children.length) {
    return false;
  }
  const ignoreId = b.id === undefined;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  for (const k of aKeys) {
    if (k === 'children' || (ignoreId && k === 'id')) continue;
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }
  for (const k of bKeys) {
    if (k === 'children' || (ignoreId && k === 'id')) continue;
    if (!Object.hasOwn(a, k)) return false;
  }
  for (let i = 0; i < a.children.length; i += 1) {
    if (!nodesEqual(a.children[i], b.children[i])) return false;
  }
  return true;
};

const getDiffNodeId = (draft: TxDraft, n: Descendant): string | null => {
  if (!isElementNode(n)) return null;
  const id = nonEmptyString(n.id);
  if (id) return id;
  const shapeId = nonEmptyString(n.shapeId);
  return shapeId ? `shapeId:${shapeId}` : null;
};

const patchElementInPlace = (
  draft: TxDraft,
  path: Path,
  prevEl: ElementNode,
  nextEl: ElementNode,
  root: string
): void => {
  const ignoreId = nextEl.id === undefined;
  const propPatch: Record<string, unknown> = {};
  let hasPropPatch = false;
  const prevRec = prevEl as Readonly<Record<string, unknown>>;
  const nextRec = nextEl as Readonly<Record<string, unknown>>;
  for (const k of Object.keys(prevRec)) {
    if (k === 'children' || (ignoreId && k === 'id')) continue;
    if (!Object.hasOwn(nextRec, k)) {
      propPatch[k] = undefined;
      hasPropPatch = true;
    }
  }
  for (const k of Object.keys(nextRec)) {
    if (k === 'children' || (ignoreId && k === 'id')) continue;
    if (!Object.hasOwn(prevRec, k) || !sameValue(prevRec[k], nextRec[k])) {
      propPatch[k] = nextRec[k];
      hasPropPatch = true;
    }
  }
  if (hasPropPatch) {
    draft.txHandle.setNodeProps(path, propPatch, root);
  }
  diffChildList(
    draft,
    path,
    (i) => prevEl.children[i],
    prevEl.children.length,
    nextEl.children,
    root,
    true
  );
};

export const diffChildList = (
  draft: TxDraft,
  parentPath: Path,
  getPrev: (index: number) => Descendant | undefined,
  prevLen: number,
  nextList: readonly Descendant[],
  root: string | undefined,
  allowInPlacePatch: boolean
): void => {
  const nextLen = nextList.length;
  let prefix = 0;
  const minLen = Math.min(prevLen, nextLen);
  while (prefix < minLen && nodesEqual(getPrev(prefix), nextList[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    nodesEqual(getPrev(prevLen - 1 - suffix), nextList[nextLen - 1 - suffix])
  ) {
    suffix += 1;
  }
  const removeCount = prevLen - prefix - suffix;
  const insertSlice = nextList.slice(prefix, nextLen - suffix);
  if (removeCount === 0 && insertSlice.length === 0) return;
  let handledWithMoves = false;
  if (
    removeCount > 0 &&
    insertSlice.length > 0 &&
    removeCount <= 512 &&
    insertSlice.length <= 512
  ) {
    const oldSpan: Descendant[] = [];
    for (let i = 0; i < removeCount; i += 1) {
      const node = getPrev(prefix + i);
      if (node !== undefined) oldSpan.push(node);
    }
    const usedOld = new Set<number>();
    const matchForInsert = new Array<number>(insertSlice.length).fill(-1);
    const matchNeedsPatch = new Set<number>();
    const matchSpan = (mode: 'exact' | 'content' | 'patch') => {
      for (
        let j = 0;
        j < insertSlice.length && usedOld.size < oldSpan.length;
        j += 1
      ) {
        if (matchForInsert[j] !== -1) continue;
        const target = insertSlice[j];
        const id = mode === 'content' ? null : getDiffNodeId(draft, target);
        if (mode !== 'content' && id === null) continue;
        for (let i = 0; i < oldSpan.length; i += 1) {
          if (usedOld.has(i)) continue;
          const prev = oldSpan[i];
          if (id !== null && getDiffNodeId(draft, prev) !== id) continue;
          if (mode === 'patch') matchNeedsPatch.add(j);
          else if (!nodesEqual(prev, target)) continue;
          usedOld.add(i);
          matchForInsert[j] = i;
          break;
        }
      }
    };
    matchSpan('exact');
    matchSpan('content');
    if (allowInPlacePatch && root !== undefined) {
      matchSpan('patch');
      if (oldSpan.length === insertSlice.length) {
        for (let j = 0; j < insertSlice.length; j += 1) {
          if (matchForInsert[j] !== -1 || usedOld.has(j)) continue;
          const cand = oldSpan[j];
          const target = insertSlice[j];
          if (!isElementNode(cand) || !isElementNode(target)) continue;
          const candId = getDiffNodeId(draft, cand);
          const targetId = getDiffNodeId(draft, target);
          if (candId !== null && targetId !== null && candId !== targetId) {
            continue;
          }
          usedOld.add(j);
          matchForInsert[j] = j;
          matchNeedsPatch.add(j);
        }
      }
    }
    if (usedOld.size) {
      handledWithMoves = true;
      const liveIds: number[] = [];
      for (let i = 0; i < oldSpan.length; i += 1) liveIds.push(i);
      let k = liveIds.length - 1;
      while (k >= 0) {
        if (!usedOld.has(liveIds[k])) {
          let runStart = k;
          while (runStart > 0 && !usedOld.has(liveIds[runStart - 1])) {
            runStart -= 1;
          }
          const runLen = k - runStart + 1;
          draft.txHandle.removeNodes(
            parentPath,
            prefix + runStart,
            runLen,
            root
          );
          liveIds.splice(runStart, runLen);
          k = runStart - 1;
        } else {
          k -= 1;
        }
      }
      for (let j = 0; j < insertSlice.length; j += 1) {
        const matchedOldId = matchForInsert[j];
        if (matchedOldId !== -1) {
          const curPos = liveIds.indexOf(matchedOldId);
          if (curPos !== -1 && curPos !== j) {
            draft.txHandle.moveNode(
              [...parentPath, prefix + curPos],
              [...parentPath, prefix + j],
              root,
              root
            );
            const [moved] = liveIds.splice(curPos, 1);
            liveIds.splice(j, 0, moved);
          }
        } else {
          draft.txHandle.insertNodes(
            parentPath,
            prefix + j,
            [insertSlice[j]],
            root
          );
          liveIds.splice(j, 0, -1);
        }
      }
      if (allowInPlacePatch && root !== undefined) {
        for (let j = 0; j < insertSlice.length; j += 1) {
          if (!matchNeedsPatch.has(j)) continue;
          const matchedOldId = matchForInsert[j];
          if (matchedOldId === -1) continue;
          patchElementInPlace(
            draft,
            [...parentPath, prefix + j],
            oldSpan[matchedOldId] as ElementNode,
            insertSlice[j] as ElementNode,
            root
          );
        }
      }
    }
  }
  if (!handledWithMoves) {
    if (removeCount > 0) {
      draft.txHandle.removeNodes(parentPath, prefix, removeCount, root);
    }
    if (insertSlice.length > 0) {
      draft.txHandle.insertNodes(parentPath, prefix, insertSlice, root);
    }
  }
};

export const valueGet = (tx: Transaction) => getValue(getTxDraft(tx));

export const valueRepair = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  draft.repairRequested = true;
};

export const valueReplace = (
  tx: Transaction,
  input: Parameters<Transaction['value']['replace']>[0]
) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  const next = 'document' in input ? input.document : input;
  if ('document' in input) {
    assertEnvelopeSchema(input, draft.activeSchema.identity());
    draft.activeSchema.assertDocument(next, { unknown: 'preserve' });
  }
  if ('records' in next) validateSharedStateRecords(next.records);
  const standalone = draft.recordedSteps.length === 0;
  draft.valueReplaced = true;
  const doc = Array.isArray(next) ? null : (next as DocumentValue);
  draft.replacing = !!doc && !!draft.params.ids;
  const nextDoc = doc && draft.params.ids ? draft.params.ids.fill(doc) : doc;
  const nextChildren = nextDoc
    ? nextDoc.children
    : (next as readonly Descendant[]);
  const prevChunks = getDocMainChunks(draft.curValue);
  diffChildList(
    draft,
    [],
    (i) => chunkedGet(prevChunks, i),
    prevChunks.length,
    nextChildren,
    undefined,
    false
  );
  if (!nextDoc) {
    if (standalone) draft.replacementEnd = draft.recordedSteps.length;
    return;
  }

  for (const rName of Object.keys(nextDoc.roots ?? {})) {
    assertSafeObjectKey(rName, 'root name');
  }
  const prevRoots = draft.curValue.roots ?? {};
  const nextRoots = nextDoc.roots ?? {};
  for (const rName of Object.keys(prevRoots)) {
    if (!Object.hasOwn(nextRoots, rName)) deleteRoot(draft, rName);
  }
  for (const rName of Object.keys(nextRoots)) {
    const nextRootNodes = Object.hasOwn(nextRoots, rName)
      ? nextRoots[rName]
      : undefined;
    if (nextRootNodes === undefined) continue;
    if (!Object.hasOwn(prevRoots, rName)) {
      createRoot(draft, rName, nextRootNodes);
      continue;
    }
    const prevRootNodes = prevRoots[rName];
    if (prevRootNodes === nextRootNodes) continue;
    diffChildList(
      draft,
      [],
      (i) => prevRootNodes[i],
      prevRootNodes.length,
      nextRootNodes,
      rName,
      true
    );
  }
  const prevRecs = draft.curValue.records ?? {};
  const nextRecs = nextDoc.records ?? {};
  const retained =
    !('document' in input) &&
    !('records' in next) &&
    !tx.tags.has?.('collaboration-snapshot')
      ? (draft.params.editor as Editor | undefined)?.kit.schemaConfig?.records
      : undefined;
  for (const col of new Set([
    ...Object.keys(prevRecs),
    ...Object.keys(nextRecs),
  ])) {
    if (
      isObj(retained) &&
      (retained as Record<string, { onReplace?: string }>)[col]?.onReplace ===
        'retain'
    ) {
      continue;
    }
    diffRecordMaps(
      Object.hasOwn(prevRecs, col) ? prevRecs[col] : undefined,
      Object.hasOwn(nextRecs, col) ? nextRecs[col] : undefined,
      (id) => deleteRecord(draft, col, id),
      (id, val) => setRecord(draft, col, id, val)
    );
  }
  draft.replacing = false;
  draft.params.ids?.replace(draft.curValue);
  const rawMeta = (nextDoc as { metadata?: unknown }).metadata;
  const metaPatch: Record<string, unknown> = {};
  diffRecordMaps(
    draft.curValue.meta ?? EMPTY_META,
    {
      ...(isObj(rawMeta) ? rawMeta : {}),
      ...(nextDoc.meta && typeof nextDoc.meta === 'object' ? nextDoc.meta : {}),
    },
    (k) => {
      metaPatch[k] = undefined;
    },
    (k, v) => {
      metaPatch[k] = v;
    }
  );
  if (Object.keys(metaPatch).length > 0) setMeta(draft, metaPatch);
  const { selection } = input as {
    readonly selection?: Selection | null;
  };
  if (selection !== undefined) tx.setSelection(selection);
  if (standalone) draft.replacementEnd = draft.recordedSteps.length;
};

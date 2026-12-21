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
  createRoot,
  deleteRecord,
  deleteRoot,
  getValue,
  setMeta,
  setRecord,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { diffRecordMaps, EMPTY_META } from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Path,
  type Selection,
} from '../types';

const skipProp = (target: ElementNode, k: string) =>
  k === 'children' || (target.id === undefined && k === 'id');

export const nodesEqual = (
  a: Descendant | undefined,
  b: Descendant | undefined
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  if (!isElementNode(a) || !isElementNode(b)) return sameValue(a, b);
  return (
    a.type === b.type &&
    a.children.length === b.children.length &&
    Object.keys(a).every(
      (k) => skipProp(b, k) || (Object.hasOwn(b, k) && sameValue(a[k], b[k]))
    ) &&
    Object.keys(b).every((k) => skipProp(b, k) || Object.hasOwn(a, k)) &&
    a.children.every((c, i) => nodesEqual(c, b.children[i]))
  );
};

const getDiffNodeId = (n: Descendant): string | null =>
  !isElementNode(n)
    ? null
    : (nonEmptyString(n.id) ??
      (nonEmptyString(n.shapeId)
        ? `shapeId:${nonEmptyString(n.shapeId)}`
        : null));

const collectPatch = (
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  skip?: (k: string) => boolean
) => {
  const patch: Record<string, unknown> = {};
  diffRecordMaps(
    prev,
    next,
    (k) => {
      if (!skip?.(k)) patch[k] = undefined;
    },
    (k, v) => {
      if (!skip?.(k)) patch[k] = v;
    }
  );
  return Object.keys(patch).length ? patch : null;
};

const patchElementInPlace = (
  draft: TxDraft,
  path: Path,
  prevEl: ElementNode,
  nextEl: ElementNode,
  root: string
): void => {
  const patch = collectPatch(prevEl, nextEl, (k) => skipProp(nextEl, k));
  if (patch) draft.txHandle.setNodeProps(path, patch, root);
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
  const tx = draft.txHandle;
  const nextLen = nextList.length;
  const minLen = Math.min(prevLen, nextLen);
  let prefix = 0;
  while (prefix < minLen && nodesEqual(getPrev(prefix), nextList[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    nodesEqual(getPrev(prevLen - 1 - suffix), nextList[nextLen - 1 - suffix])
  ) {
    suffix += 1;
  }
  const removeCount = prevLen - prefix - suffix;
  const insertSlice = nextList.slice(prefix, nextLen - suffix);
  if (!removeCount && !insertSlice.length) return;
  if (
    removeCount > 0 &&
    insertSlice.length > 0 &&
    removeCount <= 512 &&
    insertSlice.length <= 512
  ) {
    const oldSpan = Array.from({ length: removeCount }, (_, i) =>
      getPrev(prefix + i)
    ).filter((n): n is Descendant => n !== undefined);
    const usedOld = new Set<number>();
    const matchForInsert = new Array<number>(insertSlice.length).fill(-1);
    const matchNeedsPatch = new Set<number>();
    const matchSpan = (mode: 'content' | 'exact' | 'patch') => {
      for (
        let j = 0;
        j < insertSlice.length && usedOld.size < oldSpan.length;
        j += 1
      ) {
        if (matchForInsert[j] !== -1) continue;
        const target = insertSlice[j];
        const id = mode === 'content' ? null : getDiffNodeId(target);
        if (mode !== 'content' && id === null) continue;
        for (let i = 0; i < oldSpan.length; i += 1) {
          if (usedOld.has(i)) continue;
          const prev = oldSpan[i];
          if (id !== null && getDiffNodeId(prev) !== id) continue;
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
          const a = getDiffNodeId(cand);
          const b = getDiffNodeId(target);
          if (a !== null && b !== null && a !== b) continue;
          usedOld.add(j);
          matchForInsert[j] = j;
          matchNeedsPatch.add(j);
        }
      }
    }
    if (usedOld.size) {
      const liveIds = oldSpan.map((_, i) => i);
      for (let k = liveIds.length - 1; k >= 0;) {
        if (usedOld.has(liveIds[k])) {
          k -= 1;
          continue;
        }
        let s = k;
        while (s > 0 && !usedOld.has(liveIds[s - 1])) s -= 1;
        tx.removeNodes(parentPath, prefix + s, k - s + 1, root);
        liveIds.splice(s, k - s + 1);
        k = s - 1;
      }
      insertSlice.forEach((node, j) => {
        const m = matchForInsert[j];
        if (m !== -1) {
          const cur = liveIds.indexOf(m);
          if (cur !== -1 && cur !== j) {
            tx.moveNode(
              [...parentPath, prefix + cur],
              [...parentPath, prefix + j],
              root,
              root
            );
            liveIds.splice(j, 0, liveIds.splice(cur, 1)[0]);
          }
        } else {
          tx.insertNodes(parentPath, prefix + j, [node], root);
          liveIds.splice(j, 0, -1);
        }
      });
      if (allowInPlacePatch && root !== undefined) {
        for (const j of matchNeedsPatch) {
          const m = matchForInsert[j];
          if (m !== -1) {
            patchElementInPlace(
              draft,
              [...parentPath, prefix + j],
              oldSpan[m] as ElementNode,
              insertSlice[j] as ElementNode,
              root
            );
          }
        }
      }
      return;
    }
  }
  if (removeCount > 0) tx.removeNodes(parentPath, prefix, removeCount, root);
  if (insertSlice.length) tx.insertNodes(parentPath, prefix, insertSlice, root);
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
  draft.replacing = Boolean(doc && draft.params.ids);
  const nextDoc = doc && draft.params.ids ? draft.params.ids.fill(doc) : doc;
  const prevChunks = getDocMainChunks(draft.curValue);
  diffChildList(
    draft,
    [],
    (i) => chunkedGet(prevChunks, i),
    prevChunks.length,
    nextDoc ? nextDoc.children : (next as readonly Descendant[]),
    undefined,
    false
  );
  if (!nextDoc) {
    if (standalone) draft.replacementEnd = draft.recordedSteps.length;
    return;
  }
  const prevRoots = draft.curValue.roots ?? {};
  const nextRoots = nextDoc.roots ?? {};
  for (const rName of Object.keys(nextRoots)) {
    assertSafeObjectKey(rName, 'root name');
  }
  for (const rName of Object.keys(prevRoots)) {
    if (!Object.hasOwn(nextRoots, rName)) deleteRoot(draft, rName);
  }
  for (const [rName, nextRootNodes] of Object.entries(nextRoots)) {
    if (nextRootNodes === undefined) continue;
    if (!Object.hasOwn(prevRoots, rName)) {
      createRoot(draft, rName, nextRootNodes);
    } else if (prevRoots[rName] !== nextRootNodes) {
      const prevRootNodes = prevRoots[rName];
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
  const metaPatch = collectPatch(draft.curValue.meta ?? EMPTY_META, {
    ...(isObj(rawMeta) ? rawMeta : {}),
    ...(isObj(nextDoc.meta) ? nextDoc.meta : {}),
  });
  if (metaPatch) setMeta(draft, metaPatch);
  const { selection } = input as { readonly selection?: Selection | null };
  if (selection !== undefined) tx.setSelection(selection);
  if (standalone) draft.replacementEnd = draft.recordedSteps.length;
};

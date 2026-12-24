import { chunkedGet, getDocMainChunks } from '../chunk-list';
import { assertSafeObjectKey } from '../clone';
import { schemaFacet } from '../facets';
import {
  assertEnvelopeSchema,
  validateSharedStateRecords,
} from '../persistence';
import { isObj, nonEmptyString } from '../plugin-utils';
import {
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  assertOpen,
  createRoot,
  deleteRecord,
  deleteRoot,
  setMeta,
  setRecord,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import {
  collectRecordPatch as collectPatch,
  diffRecordMaps,
  EMPTY_META,
} from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Path,
  type Selection,
} from '../types';
import { nodesEqual, skipProp, sliceTransformHooks } from './slice-hooks';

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
    const idHooks = sliceTransformHooks(draft)
      .map((h) => h.diffNodeId)
      .filter((fn): fn is (el: ElementNode) => string | null => Boolean(fn));
    const nodeId = (n: Descendant): string | null => {
      if (!isElementNode(n)) return null;
      const direct = nonEmptyString(n.id);
      if (direct) return direct;
      for (const fn of idHooks) {
        const custom = fn(n);
        if (custom) return custom;
      }
      return null;
    };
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
        const id = mode === 'content' ? null : nodeId(target);
        if (mode !== 'content' && id === null) continue;
        for (let i = 0; i < oldSpan.length; i += 1) {
          if (usedOld.has(i) || (id !== null && nodeId(oldSpan[i]) !== id)) {
            continue;
          }
          if (mode === 'patch') matchNeedsPatch.add(j);
          else if (!nodesEqual(oldSpan[i], target)) continue;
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
          const cand = oldSpan[j];
          const target = insertSlice[j];
          if (
            matchForInsert[j] !== -1 ||
            usedOld.has(j) ||
            !isElementNode(cand) ||
            !isElementNode(target)
          ) {
            continue;
          }
          const [a, b] = [nodeId(cand), nodeId(target)];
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
            const path = [...parentPath, prefix + j];
            const prevEl = oldSpan[m] as ElementNode;
            const nextEl = insertSlice[j] as ElementNode;
            const patch = collectPatch(prevEl, nextEl, (k) =>
              skipProp(nextEl, k)
            );
            if (patch) tx.setNodeProps(path, patch, root);
            diffChildList(
              draft,
              path,
              (i) => prevEl.children[i],
              prevEl.children.length,
              nextEl.children,
              root,
              true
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

/** Repairs the document value against schema constraints in a transaction. */
export const valueRepair = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  draft.repairRequested = true;
};

/** Replaces the root document children (and optional named roots) in a transaction. */
export const valueReplace = (
  tx: Transaction,
  input:
    | DocumentValue
    | readonly Descendant[]
    | {
        readonly document: DocumentValue;
        readonly schema?: unknown;
        readonly selection?: Selection | null;
      }
) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  const intercepted = runVerbInterceptor(draft, valueReplace, [
    draft.txHandle,
    input,
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  const rawTx = draft.txHandle;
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
  const retained: Record<string, { onReplace?: string }> | undefined =
    !('document' in input) &&
    !('records' in next) &&
    !rawTx.tags.has?.('collaboration-snapshot')
      ? (() => {
          const out: Record<string, { onReplace?: string }> = {};
          for (const item of draft.params.plugins?.getFacet(schemaFacet) ??
            []) {
            if (item.kind === 'raw' && isObj(item.schema)) {
              const rawRecs = item.schema.records;
              if (isObj(rawRecs)) Object.assign(out, rawRecs);
            }
          }
          return out;
        })()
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
  if (selection !== undefined) rawTx.setSelection(selection);
  if (standalone) draft.replacementEnd = draft.recordedSteps.length;
};

import { getOwn, isSafeObjectKey } from './clone';
import { asObject, failErr, isString } from './plugin-utils';
import { deleteRoot } from './tx-operations';
import type { TxDraft } from './tx-types';
import {
  findLockedUnknownChildRootNode,
  isUnknownPreserveSchema,
  readRootSafe,
} from './tx-utils';
import { type Descendant, type ElementNode, isElementNode } from './types';

const { entries: objEntries, hasOwn } = Object;

export const isSharedChildRootSlot = (
  draft: TxDraft,
  elType: string,
  slot: string
) =>
  asObject(getOwn(draft.activeSchema.getElementContentRoots(elType), slot))
    ?.ownership === 'shared';

const walkCR = (
  nodes: readonly Descendant[],
  fn: (r: string, n: ElementNode, s: string) => void
): void => {
  for (const n of nodes) {
    if (!isElementNode(n)) continue;
    if (n.childRoots) {
      for (const [s, r] of objEntries(n.childRoots)) {
        if (isString(r)) fn(r, n, s);
      }
    }
    if (n.children.length) walkCR(n.children, fn);
  }
};

export const collectExclusiveChildRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  out: Set<string>
): void =>
  walkCR(nodes, (r, n, s) => {
    if (isSafeObjectKey(r) && !isSharedChildRootSlot(draft, n.type, s)) {
      out.add(r);
    }
  });

const gcOrphanedChildRoots = (draft: TxDraft): void => {
  while (draft.removedChildRootCandidates?.size && draft.curValue.roots) {
    const cands = draft.removedChildRootCandidates;
    const refs = new Set<string>();
    walkCR(draft.curValue.children, (r) => refs.add(r));
    for (const [o, list] of objEntries(draft.curValue.roots)) {
      if (Array.isArray(list)) walkCR(list, (r) => r !== o && refs.add(r));
    }
    const del: string[] = [];
    for (const c of cands) {
      if (!hasOwn(draft.curValue.roots, c)) cands.delete(c);
      else if (!refs.has(c)) del.push(c);
    }
    if (!del.length) break;
    for (const rn of del) {
      const prev = readRootSafe(draft.curValue.roots, rn);
      if (prev) collectExclusiveChildRoots(draft, prev, cands);
      cands.delete(rn);
      deleteRoot(draft, rn);
    }
  }
};

export const CHILD_ROOTS_RUNNER = {
  checkRemoved(draft: TxDraft, removed: readonly Descendant[]) {
    if (isUnknownPreserveSchema(draft.activeSchema)) {
      const locked = findLockedUnknownChildRootNode(
        removed,
        draft.activeSchema
      );
      if (locked) failErr(`Cannot delete preserved unknown "${locked.type}"`);
    }
  },
  collect(draft: TxDraft, removed: readonly Descendant[]) {
    if (draft.curValue.roots) {
      collectExclusiveChildRoots(
        draft,
        removed,
        (draft.removedChildRootCandidates ??= new Set())
      );
    }
  },
  gc: gcOrphanedChildRoots,
};

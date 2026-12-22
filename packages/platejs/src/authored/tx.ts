import { isObj, nonEmptyString } from '../core/plugin-utils';
import { defineTxExtension } from '../core/surfaces';
import { getTxDraft } from '../core/tx-internal';
import { assertOpen } from '../core/tx-operations';
import type { Transaction } from '../core/tx-types';
import { type Descendant, isElementNode } from '../core/types';

const authoredPropose = (
  tx: Transaction,
  opts?: Readonly<Record<string, unknown>>
) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  (draft.txTags ??= new Set<string>()).add('authored:propose');
  const id = nonEmptyString(opts?.id);
  if (id) return id;
  const used = new Set<string>();
  const sugs = draft.curValue.records?.suggestions;
  if (isObj(sugs)) {
    for (const k of Object.keys(sugs)) used.add(k);
  }
  const collectIds = (nodes: readonly Descendant[]): void => {
    for (const n of nodes) {
      const marks = (n as { readonly authored?: unknown }).authored;
      if (Array.isArray(marks)) {
        for (const m of marks) {
          if (!isObj(m)) continue;
          const rec = m;
          for (const field of ['change', 'groupId', 'id']) {
            const val = nonEmptyString(rec[field]);
            if (val) used.add(val);
          }
        }
      }
      if (isElementNode(n) && n.children.length > 0) {
        collectIds(n.children);
      }
    }
  };
  collectIds(draft.curValue.children);
  if (draft.curValue.roots) {
    for (const rNodes of Object.values(draft.curValue.roots)) {
      if (Array.isArray(rNodes)) collectIds(rNodes);
    }
  }
  const rawActor = nonEmptyString(opts?.authorId)
    ?.replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 16);
  const prefix = rawActor ? `authored_${rawActor}_` : 'authored_';
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const nonce =
      globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 12) ??
      `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const candidate = `${prefix}${nonce}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};

function authoredSurface(tx: Transaction) {
  return { propose: authoredPropose.bind(null, tx) };
}

export const AuthoredTx =
  /*#__PURE__*/
  defineTxExtension('authored', authoredSurface);

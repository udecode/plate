import { isSafeObjectKey } from '../clone';
import { isString } from '../plugin-utils';
import { allocateElementId } from '../session';
import { createRoot, isSharedChildRootSlot } from '../tx-operations';
import type { TxDraft } from '../tx-types';
import { readRootSafe, reserveRootKey } from '../tx-utils';
import { type Descendant, isElementNode } from '../types';
import {
  applyCopyPropertyPolicies,
  mapChildRootRefs,
  sliceTransformHooks,
} from './slice-hooks';

export { sliceTransformHooks } from './slice-hooks';

export const copyWithRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  fork?: Map<string, string>
): Descendant[] => {
  const used = new Set([
    ...Object.keys(draft.curValue.roots ?? {}),
    ...(fork?.values() ?? []),
  ]);
  const copies: Array<readonly [string, Descendant[]]> = [];
  const retained = fork
    ? undefined
    : new Set(nodes.filter(isElementNode).map((n) => n.listId));
  const nestedLists = new Map<string, string>();
  const copyList = (list: readonly Descendant[]): Descendant[] =>
    mapChildRootRefs(
      list,
      (ref, node, slot) => {
        if (
          !isSafeObjectKey(ref) ||
          isSharedChildRootSlot(draft, node.type, slot)
        ) {
          return undefined;
        }
        const source = readRootSafe(draft.curValue.roots, ref);
        if (!source) return undefined;
        let key = fork?.get(ref);
        if (!key) {
          key = reserveRootKey(used, ref);
          fork?.set(ref, key);
          let children = applyCopyPropertyPolicies(draft, copyList(source));
          if (!fork) {
            for (const hook of sliceTransformHooks(draft)) {
              if (hook.onCopyRoot) children = hook.onCopyRoot(children);
            }
          }
          copies.push([key, children]);
        }
        return key;
      },
      (copy) => {
        if (retained && isString(copy.listId) && !retained.has(copy.listId)) {
          const id =
            nestedLists.get(copy.listId) ?? `list_${allocateElementId()}`;
          nestedLists.set(copy.listId, id);
          return { ...copy, listId: id };
        }
        return copy;
      }
    );
  const result = applyCopyPropertyPolicies(draft, copyList(nodes));
  for (const [key, children] of copies) createRoot(draft, key, children);
  return result;
};

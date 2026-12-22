import { cloneValue, sameValue } from '../clone';
import type { Editor } from '../editor-types';
import { isObj, isString } from '../plugin-utils';
import { applyCopyPropertyPoliciesRich } from '../plugins-rich';
import type { Transaction, TxDraft } from '../tx-types';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type Path,
} from '../types';

export type SliceTransformHook = {
  readonly afterDuplicate?: (ctx: {
    readonly cloned: readonly Descendant[];
    readonly editor: Editor;
    readonly index: number;
    readonly nodes: readonly Descendant[];
    readonly parentPath: Path;
    readonly root: string | undefined;
    readonly tx: Transaction;
  }) => void;
  readonly beforeDuplicate?: (ctx: {
    readonly editor: Editor;
    readonly nodes: readonly Descendant[];
    readonly parentPath: Path;
    readonly root: string | undefined;
    readonly tx: Transaction;
  }) => Path | false | undefined;
  readonly diffNodeId?: (node: ElementNode) => string | null;
  readonly onCopyRoot?: (items: Descendant[]) => Descendant[];
  readonly onMaxLengthTrim?: (
    pairs: ReadonlyArray<readonly [Descendant, readonly Descendant[]]>,
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
  readonly rootKeyPrefix?: (
    key: string,
    nodes: readonly Descendant[],
    allocateId: () => string
  ) => string | undefined;
};

export function sliceTransformHooks(
  draft: TxDraft
): readonly SliceTransformHook[] {
  const out: SliceTransformHook[] = [];
  for (const { handle } of draft.params.kit?.pluginsOrdered ?? []) {
    const contribs = handle.spec.contributions;
    if (!Array.isArray(contribs)) continue;
    for (const item of contribs) {
      if (
        isObj(item) &&
        (isObj(item.point) || typeof item.point === 'function') &&
        (item.point as { readonly id?: unknown }).id === 'slice.transform' &&
        isObj(item.value)
      ) {
        out.push(item.value);
      }
    }
  }
  return out;
}

export const syncProp = (
  dst: Record<string, unknown>,
  src: Record<string, unknown>,
  k: string
) => {
  if (src[k] !== undefined) dst[k] = src[k];
  else delete dst[k];
};

export const mapChildRootRefs = (
  list: readonly Descendant[],
  resolveRef: (
    ref: string,
    node: ElementNode,
    slot: string
  ) => string | undefined,
  transformEl?: (node: ElementNode) => ElementNode
): Descendant[] =>
  list.map((item) => {
    if (!isElementNode(item)) return transformEl ? cloneValue(item) : item;
    const node = transformEl ? transformEl(cloneValue(item)) : item;
    let nextCr: Record<string, string | undefined> | undefined;
    if (isObj(node.childRoots)) {
      for (const [slot, ref] of Object.entries(node.childRoots)) {
        const mapped = isString(ref) ? resolveRef(ref, node, slot) : undefined;
        if (mapped !== undefined) {
          (nextCr ??= { ...node.childRoots })[slot] = mapped;
        }
      }
    }
    const nextChildren = mapChildRootRefs(
      node.children,
      resolveRef,
      transformEl
    );
    return transformEl || nextCr || nextChildren !== node.children
      ? {
          ...node,
          ...(nextCr ? { childRoots: nextCr } : {}),
          children: nextChildren,
        }
      : node;
  });

export function applyCopyPropertyPolicies(
  d: TxDraft,
  list: readonly Descendant[]
): Descendant[] {
  return d.activeSchema.hasPropertyValidators
    ? applyCopyPropertyPoliciesRich(d, list)
    : (list as Descendant[]);
}

export const skipProp = (target: ElementNode, k: string) =>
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

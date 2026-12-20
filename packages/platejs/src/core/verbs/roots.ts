import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathIsAncestor,
} from '../clone';
import { isString, isFunction, asObject } from '../plugin-utils';
import { resolveSelectionRoot, trySelectionRoot } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import {
  assertOpen,
  getNode,
  setNodeProps,
  createRoot,
  deleteRoot,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import { readRootSafe, visitAllRootRefs } from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type Path,
  type Point,
  isElementNode,
} from '../types';
import { resolveLocationPath } from './nodes';
import { setSelection } from './selection';
import { copyWithRoots } from './slice';
import { diffChildList } from './value';

export const applyCopyPropertyPolicies = (
  draft: TxDraft,
  list: readonly Descendant[]
): Descendant[] =>
  list.map((node) => {
    if (!isElementNode(node)) return node;
    const copy = { ...node };
    const def = draft.activeSchema.element(node.type) as
      | import('../schema').NodeSchema
      | undefined;
    if (def?.properties) {
      for (const [key, raw] of Object.entries(def.properties)) {
        const rec = asObject(raw);
        if (!rec || !isSafeObjectKey(key)) continue;
        const lifecycle = asObject(rec.lifecycle);
        const val = asObject(rec.value);
        const valOpts = asObject(val?.opts);
        const recOpts = asObject(rec.opts);
        const copyMode =
          rec.copy ??
          lifecycle?.copy ??
          val?.copy ??
          valOpts?.copy ??
          recOpts?.copy;
        if (copyMode !== 'drop') continue;
        const gen = isFunction(rec.generate)
          ? rec.generate
          : isFunction(val?.generate)
            ? val.generate
            : isFunction(valOpts?.generate)
              ? valOpts.generate
              : isFunction(recOpts?.generate)
                ? recOpts.generate
                : undefined;
        if (gen) copy[key] = gen();
        else delete copy[key];
      }
    }
    for (const key of Object.keys(node)) {
      if (
        key === 'type' ||
        key === 'children' ||
        (def?.properties && Object.hasOwn(def.properties, key))
      ) {
        continue;
      }
      if (
        draft.activeSchema.property({
          key,
          type: node.type,
          placement: 'element',
        })?.lifecycle?.copy === 'drop'
      ) {
        delete copy[key];
      }
    }
    copy.children = applyCopyPropertyPolicies(draft, node.children);
    return copy;
  });

export const rootsCreate = (
  tx: Transaction,
  name: string,
  children?: readonly Descendant[]
) => createRoot(getTxDraft(tx), name, children);

export const rootsDelete = (tx: Transaction, name: string) =>
  deleteRoot(getTxDraft(tx), name);

export const rootsFork = (
  tx: Transaction,
  newRoot: string,
  options: Readonly<{
    readonly at: Path | Descendant | import('../types').NodeKey | string;
    readonly root?: string;
    readonly slot: string;
  }>
) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  assertSafeObjectKey(newRoot, 'root name');
  if (
    newRoot === 'main' ||
    readRootSafe(draft.curValue.roots, newRoot) !== undefined
  ) {
    throw new Error(`Root "${newRoot}" exists`);
  }

  const loc = resolveLocationPath(
    draft,
    options.at,
    normalizeRoot(options.root)
  );
  const ownerPath = loc?.path;
  const ownerRoot = loc?.root;
  const ownerNode = ownerPath ? getNode(draft, ownerPath, ownerRoot) : null;
  if (!ownerPath || !isElementNode(ownerNode)) {
    throw new Error(`Invalid target for root slot "${options.slot}"`);
  }

  const existingChildRoots =
    ownerNode.childRoots && typeof ownerNode.childRoots === 'object'
      ? (ownerNode.childRoots as Readonly<Record<string, string>>)
      : undefined;
  const oldRoot =
    existingChildRoots && Object.hasOwn(existingChildRoots, options.slot)
      ? existingChildRoots[options.slot]
      : undefined;
  if (!isString(oldRoot) || !isSafeObjectKey(oldRoot)) {
    throw new Error(`No root in slot "${options.slot}"`);
  }

  const sourceChildren = readRootSafe(draft.curValue.roots, oldRoot);
  if (sourceChildren === undefined) {
    throw new Error(`Missing root "${oldRoot}"`);
  }

  let seenOwner = false;
  const hasOtherHolder = visitAllRootRefs(
    draft.curValue.children,
    draft.curValue.roots,
    (ref, node, slot, owner) => {
      if (ref !== oldRoot) return false;
      if (
        seenOwner ||
        node !== ownerNode ||
        slot !== options.slot ||
        owner !== ownerRoot
      ) {
        return true;
      }
      seenOwner = true;
      return false;
    }
  );
  const rootRemap = new Map<string, string>([[oldRoot, newRoot]]);
  const prevSel = draft.curSel;
  const forkedContent = hasOtherHolder
    ? copyWithRoots(draft, sourceChildren, rootRemap)
    : cloneValue(sourceChildren as Descendant[]);
  createRoot(draft, newRoot, forkedContent);

  setNodeProps(
    draft,
    ownerPath,
    {
      childRoots: {
        ...existingChildRoots,
        [options.slot]: newRoot,
      },
    },
    ownerRoot
  );

  if (!hasOtherHolder) {
    deleteRoot(draft, oldRoot);
  }

  const focusedCopy = (
    draft.params.editor as
      | {
          readonly __focusedContentRootCopy?: {
            readonly ownerPath?: readonly number[];
            readonly ownerRoot?: string;
            readonly slot?: string;
          } | null;
        }
      | undefined
  )?.__focusedContentRootCopy;
  if (hasOtherHolder && focusedCopy) {
    const copyRoot = normalizeRoot(focusedCopy.ownerRoot);
    const path = focusedCopy.ownerPath;
    const matches =
      copyRoot === ownerRoot &&
      Array.isArray(path) &&
      (pathIsAncestor(ownerPath, path) ||
        (pathCompare(path, ownerPath) === 0 &&
          (focusedCopy.slot === undefined ||
            focusedCopy.slot === options.slot)));
    if (!matches && !(copyRoot !== undefined && rootRemap.has(copyRoot))) {
      return;
    }
  }
  if (!prevSel || prevSel.kind === 'record') return;
  const multi = prevSel.kind === 'multi-range';
  const selRoot = normalizeRoot(
    prevSel.root ??
      (multi
        ? trySelectionRoot(prevSel.ranges[0])
        : prevSel.kind === 'text'
          ? trySelectionRoot(prevSel)
          : undefined)
  );
  const root = selRoot && rootRemap.get(selRoot);
  if (!root) return;
  const remap = (range: { anchor: Point; focus: Point }) => ({
    anchor: { ...range.anchor, root },
    focus: { ...range.focus, root },
  });
  if (multi) {
    try {
      if (
        prevSel.ranges.some(
          (r) =>
            normalizeRoot(resolveSelectionRoot(r) ?? prevSel.root) !== selRoot
        )
      ) {
        return;
      }
    } catch {
      return;
    }
    setSelection(draft, {
      ...prevSel,
      ranges: prevSel.ranges.map(remap),
      root,
    });
  } else if (prevSel.kind === 'text') {
    setSelection(draft, { ...prevSel, ...remap(prevSel), root });
  } else if (prevSel.kind === 'node' || prevSel.kind === 'grid') {
    setSelection(draft, { ...prevSel, root });
  }
};

export const rootsReplace = (
  tx: Transaction,
  name: string,
  children: DocumentValue | readonly Descendant[]
) => {
  const draft = getTxDraft(tx);
  const nextKids = Array.isArray(children)
    ? children
    : (children as DocumentValue).children;
  const existing = readRootSafe(draft.curValue.roots, name);
  if (existing !== undefined) {
    if (existing !== nextKids) {
      diffChildList(
        draft,
        [],
        (i) => existing[i],
        existing.length,
        nextKids,
        name,
        true
      );
    }
    return;
  }
  tx.createRoot(name, nextKids);
};

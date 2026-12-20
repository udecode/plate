import { pathCompare } from '../clone';
import type { Editor } from '../editor-types';
import { isNumber, isString } from '../plugin-utils';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { INVALID_ROOT, isRangeLike } from '../tx-delete';
import {
  getNode,
  getRootChildren,
  getDefaultBlockType,
  resolveTxTarget,
  matchingTextSelection,
} from '../tx-operations';
import type { NodeLocation, Transaction } from '../tx-types';
import { dedupeNodeSelectionPaths } from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
  isElementNode,
  isTextNode,
} from '../types';
import {
  resolveLocationPath,
  nodeSelectionAt,
  nodesBlocks,
  nodesGet,
} from './nodes';
import { pointsStart } from './points';
import { selectEdge, selectionSet } from './selection';
import { copyWithRoots } from './slice';

export const blocksDuplicate = (
  tx: Transaction,
  opts?: {
    readonly to?: Path;
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const curSelRoot = explicitRootOf(draft.curSel);
  const atRec =
    opts?.at && typeof opts.at === 'object' && !Array.isArray(opts.at)
      ? (opts.at as {
          readonly anchor?: { readonly path?: Path };
          readonly kind?: unknown;
          readonly path?: Path;
          readonly paths?: readonly Path[];
          readonly root?: string;
        })
      : undefined;
  let root = normalizeRoot(opts?.root ?? atRec?.root ?? curSelRoot);
  let targetPaths: readonly Path[] = [];
  if (Array.isArray(opts?.at) && opts.at.length > 0) {
    targetPaths = [opts.at as Path];
  } else if (isString(opts?.at)) {
    const found = resolveLocationPath(draft, opts.at, opts.root);
    if (found?.path.length) {
      ({ root } = found);
      targetPaths = [found.path];
    }
  } else if (
    atRec?.kind === 'node' &&
    Array.isArray(atRec.paths) &&
    atRec.paths.length > 0
  ) {
    targetPaths = atRec.paths;
  } else if (Array.isArray(atRec?.path) && atRec.path.length > 0) {
    targetPaths = [atRec.path.slice()];
  } else if (
    Array.isArray(atRec?.anchor?.path) &&
    atRec.anchor.path.length > 0
  ) {
    targetPaths = [[atRec.anchor.path[0]]];
  } else if (draft.curSel?.kind === 'node' && draft.curSel.paths.length > 0) {
    targetPaths = draft.curSel.paths;
  } else if (
    draft.curSel?.kind === 'text' &&
    draft.curSel.anchor.path.length > 0
  ) {
    targetPaths = [[draft.curSel.anchor.path[0]]];
  }
  const dedupedPaths = dedupeNodeSelectionPaths(targetPaths);
  const nodesToDup: Descendant[] = [];
  for (const p of dedupedPaths) {
    const n = getNode(draft, p, root);
    if (n) nodesToDup.push(n);
  }
  if (nodesToDup.length === 0) return false;
  const lastPath = dedupedPaths.at(-1);
  if (!lastPath) return false;
  const parentPath = (opts?.to ?? lastPath).slice(0, -1);
  const index = opts?.to?.at(-1) ?? (lastPath.at(-1) ?? 0) + 1;

  if (
    root &&
    !parentPath.length &&
    nodesToDup.every((n) => isString(n.shapeId))
  ) {
    const owner = draft.params.editor as Editor | undefined;
    const board = owner?.kit.pluginsByKey.get('board');
    if (board && owner) {
      const ids = nodesToDup.map((n) => String(n.shapeId));
      const reader = owner.plugin(board.handle).read as {
        slice: (ids: string[]) => unknown;
      };
      const slice = reader.slice(ids);
      if (slice) {
        const ops = tx.plugin(board.handle) as {
          insertCopy: (
            slice: unknown,
            opts: { board: string }
          ) => string[] | undefined;
        };
        const at = getRootChildren(draft, root).length;
        return ops.insertCopy(slice, { board: root })?.length ? [at] : false;
      }
    }
  }
  const clonedNodes = copyWithRoots(draft, nodesToDup);
  tx.insertNodes(parentPath, index, clonedNodes, root);
  const editor = draft.params.editor as
    | import('../editor-types').Editor
    | undefined;
  const ink = editor?.kit.pluginsByKey.get('ink');
  if (ink && !root) {
    const inserted = clonedNodes.map((_, offset) =>
      getNode(draft, [...parentPath, index + offset], root)
    );
    tx.plugin(ink.handle).duplicateBlocks?.(nodesToDup, inserted);
  }
  const insertedPath: Path = [...parentPath, index];
  if (opts?.select) selectEdge(draft, insertedPath, root, false);
  return insertedPath;
};

export const blocksInsert = (
  tx: Transaction,
  nodes: Descendant | readonly Descendant[],
  opts?: {
    readonly after?: Path | NodeKey | string;
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly before?: Path | NodeKey | string;
    readonly replaceEmpty?: boolean;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const list = Array.isArray(nodes) ? nodes : [nodes];
  if (list.length === 0) return false;
  const ref = opts?.after ?? opts?.before ?? opts?.at;
  const resolvedRoot = resolveTxTarget(
    draft,
    opts?.root ??
      (Array.isArray(ref) &&
      draft.curSel?.kind === 'text' &&
      opts?.at === undefined
        ? draft.curSel.root
        : undefined),
    ref
  );
  if (resolvedRoot === INVALID_ROOT) return false;
  const loc =
    ref === undefined
      ? undefined
      : resolveLocationPath(draft, ref, resolvedRoot);
  if (ref !== undefined && !loc) return false;
  const root = loc?.root ?? resolvedRoot;
  if (isRangeLike(ref) && !getNode(draft, ref.focus.path, root)) return false;
  const implicit =
    ref === undefined && matchingTextSelection(draft, opts?.root, root);
  let path = loc?.path ?? (implicit ? implicit.anchor.path : undefined);
  if (path && opts?.at === undefined) {
    const node = getNode(draft, path, root);
    if (!node) return false;
    if (isTextNode(node)) path = path.slice(0, -1);
  }
  const parentPath = path?.slice(0, -1) ?? [];
  const current = path ? getNode(draft, path, root) : null;
  const candidate = list[0];
  const empty =
    current &&
    isElementNode(current) &&
    current.children.every((c) => isTextNode(c) && !c.text);
  const after = opts?.before === undefined && opts?.at === undefined;
  const replace = after && (opts?.replaceEmpty ?? Boolean(implicit));
  const same =
    empty &&
    list.length === 1 &&
    isElementNode(candidate) &&
    current.type === candidate.type &&
    current.listType === candidate.listType;
  if (
    path &&
    same &&
    replace &&
    opts?.reuse !== false &&
    opts?.replaceEmpty === true &&
    !draft.activeSchema.isVoid(current)
  ) {
    const { children: _children, type: _type, ...props } = candidate;
    if (Object.keys(props).length) {
      tx.setNodeProps(path, props, root);
    }
    if (opts.select) {
      const pt = pointsStart(tx, path, root);
      if (pt) selectionSet(tx, { kind: 'text', anchor: pt, focus: pt, root });
    }
    return path;
  }
  const replacedEmpty = Boolean(
    replace &&
    empty &&
    current.type === 'paragraph' &&
    (!current.listType || opts?.reuse !== false)
  );
  const index = path
    ? (path.at(-1) ?? 0) + (after && !replacedEmpty ? 1 : 0)
    : getRootChildren(draft, root).length;
  if (parentPath.length) {
    const parent = getNode(draft, parentPath, root);
    if (
      !parent ||
      !isElementNode(parent) ||
      !draft.activeSchema.canPlace(list, { parent, replace: replacedEmpty })
    ) {
      return false;
    }
  }
  const hadSelInReplaced = Boolean(
    replacedEmpty &&
    draft.curSel?.kind === 'text' &&
    draft.curSel.anchor.path.length > 0 &&
    pathCompare(draft.curSel.anchor.path.slice(0, parentPath.length + 1), [
      ...parentPath,
      index,
    ]) === 0
  );
  if (replacedEmpty) {
    tx.removeNodes(parentPath, index, 1, root);
  }
  tx.insertNodes(parentPath, index, list, root);
  const insertedPath: Path = [...parentPath, index];
  if (opts?.select || hadSelInReplaced) {
    selectEdge(draft, insertedPath, root, false);
  }
  return insertedPath;
};

export const blocksReset = (
  tx: Transaction,
  opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }
) => {
  const draft = getTxDraft(tx);
  let root = normalizeRoot(
    opts?.root ?? explicitRootOf(opts?.at) ?? explicitRootOf(draft.curSel)
  );
  let at = opts?.at;
  const selection = nodeSelectionAt(draft, at);
  let matched: Array<readonly [ElementNode, Path]>;
  if (selection && (at !== undefined || selection.paths.length)) {
    const seen = new Set<string>();
    matched = [];
    for (const path of selection.paths) {
      for (const entry of nodesBlocks(tx, {
        at: path,
        mode: 'lowest',
        root,
      })) {
        const key = entry[1].join(',');
        if (!seen.has(key)) {
          seen.add(key);
          matched.push(entry);
        }
      }
    }
  } else {
    if (isString(at) || isNumber(at)) {
      const loc = resolveLocationPath(draft, at, root);
      if (!loc) return false;
      ({ root, path: at } = loc);
    }
    matched = nodesBlocks(tx, {
      at: at as NodeLocation,
      mode: 'lowest',
      root,
    });
  }
  if (matched.length === 0) return false;
  const defaultType = getDefaultBlockType(draft);
  const unsetKeys: string[] =
    opts?.unset === undefined
      ? []
      : Array.isArray(opts.unset)
        ? opts.unset.filter((k): k is string => isString(k))
        : isString(opts.unset)
          ? [opts.unset]
          : [];
  const getRequiredPrefixSlot = (path: Path) => {
    const idx = path.at(-1);
    if (idx === undefined) return undefined;
    if (path.length === 1) {
      return draft.activeSchema.rootConstraint?.prefix[idx];
    }
    const parent = getNode(draft, path.slice(0, -1), root);
    if (!isElementNode(parent)) return undefined;
    return draft.activeSchema.nodes.get(parent.type)?.contentPrefix?.[idx];
  };
  for (const [, path] of matched) {
    if (getRequiredPrefixSlot(path)) continue;
    if (path.length > 1) {
      const parent = getNode(draft, path.slice(0, -1), root);
      if (
        parent &&
        isElementNode(parent) &&
        !draft.activeSchema.allowsElementType(parent.type, defaultType)
      ) {
        return false;
      }
    }
  }
  for (const [node, path] of matched) {
    const prefixSlot = getRequiredPrefixSlot(path);
    const targetType = prefixSlot ? prefixSlot.type : defaultType;
    const patch: Record<string, unknown> = {};
    if (node.type !== targetType) {
      patch.type = targetType;
    }
    if (prefixSlot) {
      for (const [pk, pv] of Object.entries(prefixSlot.properties)) {
        if ((node as Record<string, unknown>)[pk] !== pv) {
          patch[pk] = pv;
        }
      }
    }
    for (const k of unsetKeys) {
      if (
        k !== 'type' &&
        k !== 'children' &&
        !(prefixSlot && Object.hasOwn(prefixSlot.properties, k)) &&
        Object.hasOwn(node, k)
      ) {
        patch[k] = undefined;
      }
    }
    if (Object.keys(patch).length > 0) {
      tx.setNodeProps(path, patch, root);
    }
  }
  return true;
};

export const blocksSet = (
  tx: Transaction,
  props: Readonly<Record<string, unknown>>,
  opts?: {
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly root?: string;
  }
) => {
  const draft = getTxDraft(tx);
  const root = normalizeRoot(opts?.root ?? explicitRootOf(draft.curSel));
  if (Array.isArray(opts?.at)) {
    tx.setNodeProps(opts.at, props, root);
    return true;
  }
  if (isString(opts?.at)) {
    const found = nodesGet(tx, opts.at, { root });
    if (found) {
      tx.setNodeProps(found[1], props, root);
      return true;
    }
  }
  const targets: Path[] = [];
  const sel =
    opts?.at && typeof opts.at === 'object' && 'anchor' in opts.at
      ? (opts.at as Selection)
      : draft.curSel;
  if (sel?.kind === 'node' && sel.paths.length > 0) {
    for (const p of sel.paths) targets.push(p);
  } else if (sel?.kind === 'text') {
    const matchedBlocks = nodesBlocks(tx, {
      at: sel,
      match: opts?.match as
        | ((node: ElementNode, path: Path) => boolean)
        | undefined,
      mode: 'lowest',
      root,
    });
    for (const [, p] of matchedBlocks) {
      targets.push(p);
    }
  }
  if (targets.length === 0) return false;
  for (const p of targets) {
    tx.setNodeProps(p, props, root);
  }
  return true;
};

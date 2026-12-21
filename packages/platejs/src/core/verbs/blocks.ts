import { pathCompare } from '../clone';
import type { Editor } from '../editor-types';
import { isNumber, isString } from '../plugin-utils';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { INVALID_ROOT, isRangeLike } from '../tx-delete';
import {
  getDefaultBlockType,
  getNode,
  getRootChildren,
  matchingTextSelection,
  resolveTxTarget,
} from '../tx-operations';
import type { NodeLocation, Transaction } from '../tx-types';
import { dedupeNodeSelectionPaths } from '../tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection,
} from '../types';
import {
  nodeSelectionAt,
  nodesBlocks,
  nodesGet,
  resolveLocationPath,
} from './nodes';
import { selectEdge } from './selection';
import { copyWithRoots } from './slice';

export const blocksDuplicate = (
  tx: Transaction,
  opts?: {
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly root?: string;
    readonly select?: boolean;
    readonly to?: Path;
    readonly [key: string]: unknown;
  }
) => {
  const draft = getTxDraft(tx);
  const src = opts?.at ?? draft.curSel;
  let root = normalizeRoot(opts?.root ?? explicitRootOf(src));
  const nodeSel = nodeSelectionAt(draft, src);
  let targetPaths: readonly Path[] = [];
  if (nodeSel?.paths.length) targetPaths = nodeSel.paths;
  else if (Array.isArray(src)) {
    if (src.length) targetPaths = [src];
  } else if (isString(src)) {
    const found = resolveLocationPath(draft, src, opts?.root);
    if (found?.path.length) {
      targetPaths = [found.path];
      ({ root } = found);
    }
  } else if (src && typeof src === 'object') {
    const r = src as { anchor?: { path?: Path }; path?: Path };
    if (r.path?.length) targetPaths = [r.path.slice()];
    else if (r.anchor?.path?.length) targetPaths = [[r.anchor.path[0]]];
  }
  const deduped = dedupeNodeSelectionPaths(targetPaths);
  const nodesToDup = deduped.flatMap((p) => {
    const n = getNode(draft, p, root);
    return n ? [n] : [];
  });
  const lastPath = deduped.at(-1);
  if (!nodesToDup.length || !lastPath) return false;
  const parentPath = (opts?.to ?? lastPath).slice(0, -1);
  const index = opts?.to?.at(-1) ?? (lastPath.at(-1) ?? 0) + 1;
  const editor = draft.params.editor as Editor | undefined;

  if (
    root &&
    !parentPath.length &&
    nodesToDup.every((n) => isString(n.shapeId))
  ) {
    const board = editor?.kit.pluginsByKey.get('board');
    if (board && editor) {
      const slice = editor
        .plugin(board.handle)
        .read.slice(nodesToDup.map((n) => String(n.shapeId)));
      if (slice) {
        const at = getRootChildren(draft, root).length;
        return tx.plugin(board.handle).insertCopy(slice, {
          board: root,
        })?.length
          ? [at]
          : false;
      }
    }
  }
  const cloned = copyWithRoots(draft, nodesToDup);
  tx.insertNodes(parentPath, index, cloned, root);
  const ink = !root ? editor?.kit.pluginsByKey.get('ink') : undefined;
  if (ink) {
    tx.plugin(ink.handle).duplicateBlocks?.(
      nodesToDup,
      cloned.map((_, i) => getNode(draft, [...parentPath, index + i], root))
    );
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
  if (!list.length) return false;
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
    isElementNode(current) &&
    current.children.every((c) => isTextNode(c) && !c.text);
  const after = opts?.before === undefined && opts?.at === undefined;
  const replace = after && (opts?.replaceEmpty ?? Boolean(implicit));
  if (
    path &&
    empty &&
    list.length === 1 &&
    isElementNode(candidate) &&
    current.type === candidate.type &&
    current.listType === candidate.listType &&
    replace &&
    opts?.reuse !== false &&
    opts?.replaceEmpty === true &&
    !draft.activeSchema.isVoid(current)
  ) {
    const { children: _c, type: _t, ...props } = candidate;
    if (Object.keys(props).length) tx.setNodeProps(path, props, root);
    if (opts.select) selectEdge(draft, path, root, false);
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
  if (replacedEmpty) tx.removeNodes(parentPath, index, 1, root);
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
      for (const entry of nodesBlocks(tx, { at: path, mode: 'lowest', root })) {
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
      ({ path: at, root } = loc);
    }
    matched = nodesBlocks(tx, { at: at as NodeLocation, mode: 'lowest', root });
  }
  if (!matched.length) return false;
  const defaultType = getDefaultBlockType(draft);
  const unsetKeys =
    opts?.unset === undefined
      ? []
      : (Array.isArray(opts.unset) ? opts.unset : [opts.unset]).filter(
          isString
        );
  const prefixSlot = (path: Path) => {
    const idx = path.at(-1);
    if (idx === undefined) return undefined;
    if (path.length === 1) {
      return draft.activeSchema.rootConstraint?.prefix[idx];
    }
    const parent = getNode(draft, path.slice(0, -1), root);
    return isElementNode(parent)
      ? draft.activeSchema.nodes.get(parent.type)?.contentPrefix?.[idx]
      : undefined;
  };
  for (const [, path] of matched) {
    if (prefixSlot(path) || path.length <= 1) continue;
    const parent = getNode(draft, path.slice(0, -1), root);
    if (
      isElementNode(parent) &&
      !draft.activeSchema.allowsElementType(parent.type, defaultType)
    ) {
      return false;
    }
  }
  for (const [node, path] of matched) {
    const slot = prefixSlot(path);
    const targetType = slot ? slot.type : defaultType;
    const patch: Record<string, unknown> = {};
    if (node.type !== targetType) patch.type = targetType;
    if (slot) {
      for (const [pk, pv] of Object.entries(slot.properties)) {
        if ((node as Record<string, unknown>)[pk] !== pv) patch[pk] = pv;
      }
    }
    for (const k of unsetKeys) {
      if (
        k !== 'type' &&
        k !== 'children' &&
        !(slot && Object.hasOwn(slot.properties, k)) &&
        Object.hasOwn(node, k)
      ) {
        patch[k] = undefined;
      }
    }
    if (Object.keys(patch).length) tx.setNodeProps(path, patch, root);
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
  const at = opts?.at;
  const direct = Array.isArray(at)
    ? at
    : isString(at)
      ? nodesGet(tx, at, { root })?.[1]
      : undefined;
  if (direct) {
    tx.setNodeProps(direct, props, root);
    return true;
  }
  const sel = isRangeLike(at) ? (at as Selection) : draft.curSel;
  const targets =
    sel?.kind === 'node'
      ? sel.paths
      : sel?.kind === 'text'
        ? nodesBlocks(tx, {
            at: sel,
            match: opts?.match as any,
            mode: 'lowest',
            root,
          }).map(([, p]) => p)
        : [];
  if (!targets.length) return false;
  for (const p of targets) tx.setNodeProps(p, props, root);
  return true;
};

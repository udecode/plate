import { chunkedGet, getDocMainChunks } from './chunk-list';
import { cloneValue } from './clone';
import { mapDirtyTargetsAcrossStep } from './commit-pipeline';
import { isString } from './plugin-utils';
import { mintRawPath, rawChild, type RawPath } from './scope-coords';
import { TABLE_BOUNDARY_TYPES } from './selected-cells';
import { advanceTarget } from './step-mapping';
import { normalizeRoot } from './step-validate';
import {
  getNode,
  getRootChildren,
  childrenAt,
  findEdgeTextPoint,
  insertNodes,
} from './tx-operations';
import { setCollapsedSelection } from './tx-selection';
import type { TxDraft } from './tx-types';
import {
  type Descendant,
  type ElementNode,
  type Path,
  isElementNode,
  isTextNode,
} from './types';

const pathKey = (root: string | undefined, path: Path) =>
  `${root ?? ''}:${path.join(',')}`;

const parentOf = (path: Path) => path.slice(0, -1);

export const createDefaultChildForElement = (
  draft: TxDraft,
  parentType: string
): Descendant => {
  const candidate = draft.activeSchema.createDefaultChild(parentType) as
    | Descendant
    | undefined;
  return candidate && (isTextNode(candidate) || isElementNode(candidate))
    ? candidate
    : { text: '' };
};

const repairEmptyElementAt = (
  draft: TxDraft,
  parentPath: RawPath,
  root?: string,
  forceSelection = false
): void => {
  if (parentPath.length === 0) return;
  const normRoot = normalizeRoot(root);
  const parent = getNode(draft, parentPath, normRoot);
  if (
    !parent ||
    !isElementNode(parent) ||
    draft.activeSchema.isVoid(parent.type) ||
    draft.activeSchema.nodes.get(parent.type)?.contentMin === 0 ||
    parent.children.length > 0
  ) {
    return;
  }
  const defaultChild = createDefaultChildForElement(draft, parent.type);
  insertNodes(draft, parentPath, 0, [defaultChild], normRoot);
  if (forceSelection || draft.curSel === null) {
    const childPath = rawChild(parentPath, 0);
    const startPt = findEdgeTextPoint(draft, childPath, false, normRoot) ?? {
      offset: 0,
      path: childPath,
    };
    setCollapsedSelection(draft, startPt, normRoot);
  }
};

export const repairEmptyElements = (draft: TxDraft): void => {
  const targets = new Map<
    string,
    readonly [Path, string | undefined, boolean]
  >();
  for (let i = 0; i < draft.recordedSteps.length; i += 1) {
    const step = draft.recordedSteps[i];
    const moved = step.kind === 'moveNode';
    if (moved || (step.kind === 'spliceChildren' && step.removed.length > 0)) {
      const path = moved ? parentOf(step.from) : step.path;
      if (!path.length) continue;
      const origRoot = normalizeRoot(moved ? step.fromRoot : step.root);
      const forceSel =
        draft.pendingEmptyRepairForceSel?.has(pathKey(origRoot, path)) ?? false;
      const mapped: [Path, string | undefined] = [path, origRoot];
      let retained = true;
      for (let j = i + 1; retained && j < draft.recordedSteps.length; j += 1) {
        retained = advanceTarget(mapped, draft.recordedSteps[j]);
      }
      const [mappedPath, mappedRoot] = mapped;
      if (!retained || !mappedPath.length) continue;
      const key = pathKey(mappedRoot, mappedPath);
      if (!targets.has(key)) {
        targets.set(key, [mappedPath, mappedRoot, forceSel]);
      }
    }
  }
  draft.pendingEmptyRepairForceSel?.clear();
  for (const [parentPath, root, forceSel] of targets.values()) {
    repairEmptyElementAt(draft, mintRawPath(parentPath), root, forceSel);
  }
};

export const isInline = (draft: TxDraft, node: unknown): node is ElementNode =>
  isElementNode(node) && draft.activeSchema.isInline(node.type);

const repairInlineBoundariesAt = (
  draft: TxDraft,
  parentPath: RawPath,
  root: string | undefined,
  recurse: boolean
): void => {
  const normRoot = normalizeRoot(root);
  const repairNode = (path: RawPath): void => {
    const live = path.length ? getNode(draft, path, normRoot) : null;
    if (
      path.length &&
      (!isElementNode(live) || draft.activeSchema.isVoid(live.type))
    ) {
      return;
    }
    const initial = isElementNode(live)
      ? live.children
      : getRootChildren(draft, normRoot);
    if (recurse) {
      for (let i = 0; i < initial.length; i += 1) {
        const child = initial[i];
        if (isElementNode(child) && !draft.activeSchema.isVoid(child.type)) {
          repairNode(rawChild(path, i));
        }
      }
    }
    if (!path.length || !initial.length) return;
    const children = recurse ? childrenAt(draft, path, normRoot) : initial;
    // Inserting right to left keeps the unvisited sibling indices stable.
    for (let i = children.length - 1; i >= 0; i -= 1) {
      if (!isInline(draft, children[i])) continue;
      if (i === children.length - 1) {
        insertNodes(draft, path, i + 1, [{ text: '' }], normRoot);
      }
      if (!isTextNode(children[i - 1])) {
        insertNodes(draft, path, i, [{ text: '' }], normRoot);
      }
    }
  };

  repairNode(parentPath);
};

export const repairInlineBoundaries = (draft: TxDraft): void => {
  if (!draft.recordedSteps.length) return;
  type InlineTarget = [path: Path, root: string | undefined, recurse: boolean];
  const targets: InlineTarget[] = [];
  const push = (path: Path, root: string | undefined, recurse = false) => {
    targets.push([path, normalizeRoot(root), recurse]);
  };
  for (const step of draft.recordedSteps) {
    mapDirtyTargetsAcrossStep(targets, step, false);
    if (step.kind === 'spliceChildren') {
      if (step.path.length) push(step.path, step.root);
      for (let j = 0; j < step.insert.length; j += 1) {
        const ins = step.insert[j];
        if (isElementNode(ins) && !draft.activeSchema.isVoid(ins.type)) {
          push([...step.path, step.index + j], step.root, true);
        }
      }
    } else if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
      const { path, root } = step;
      const split = step.kind === 'splitNode';
      const parent = parentOf(path);
      if (path.length > 1) push(parent, root);
      if (split) push(path, root);
      const idx = path.at(-1);
      if (idx !== undefined && (split || idx > 0)) {
        push([...parent, idx + (split ? 1 : -1)], root);
      }
    } else if (step.kind === 'moveNode') {
      if (step.from.length > 1) push(parentOf(step.from), step.fromRoot);
      if (step.to.length > 1) push(parentOf(step.to), step.toRoot);
      push(step.to, step.toRoot, true);
    } else if (step.kind === 'rootOp' && step.op === 'create') {
      push([], step.root, true);
    }
  }
  if (!targets.length) return;
  const byKey = new Map<string, InlineTarget>();
  for (const t of targets) {
    const key = pathKey(t[1], t[0]);
    const prev = byKey.get(key);
    if (!prev || (t[2] && !prev[2])) byKey.set(key, t);
  }
  for (const t of [...byKey.values()].sort(
    (a, b) => b[0].length - a[0].length
  )) {
    repairInlineBoundariesAt(draft, mintRawPath(t[0]), t[1], t[2]);
  }
};

export const repairRootPrefix = (draft: TxDraft): void => {
  const constraint = draft.activeSchema.rootConstraint;
  if (!constraint?.prefix.length) return;
  const hasMainChange = draft.recordedSteps.some(
    (s) =>
      s.kind !== 'setSelection' &&
      s.kind !== 'setMeta' &&
      s.kind !== 'recordOp' &&
      s.kind !== 'setLeafMarks' &&
      s.kind !== 'spliceText' &&
      (!('root' in s) || !s.root || s.root === 'main')
  );
  if (!hasMainChange) return;

  const makeBlock = (
    type: string,
    props?: Readonly<Record<string, unknown>>
  ): ElementNode => ({
    ...(props ? cloneValue(props) : {}),
    children: [createDefaultChildForElement(draft, type)],
    type,
  });

  const beforeChunks = getDocMainChunks(draft.params.beforeValue);
  const getVacatedId = (slotIdx: number): string | undefined => {
    const prev =
      slotIdx < beforeChunks.length ? chunkedGet(beforeChunks, slotIdx) : null;
    if (!prev || !isElementNode(prev) || !isString(prev.id) || !prev.id) {
      return undefined;
    }
    const curChunks = getDocMainChunks(draft.curValue);
    for (let j = 0; j < curChunks.length; j += 1) {
      const n = chunkedGet(curChunks, j);
      if (isElementNode(n) && n.id === prev.id) return undefined;
    }
    return prev.id;
  };
  const lockedType = (type: string) =>
    draft.activeSchema.isVoid(type) ||
    type === 'grid' ||
    type === 'table_grid' ||
    TABLE_BOUNDARY_TYPES.has(type);

  for (let i = 0; i < constraint.prefix.length; i += 1) {
    const slot = constraint.prefix[i];
    if (!slot) continue;
    const chunks = getDocMainChunks(draft.curValue);
    const child = i < chunks.length ? chunkedGet(chunks, i) : undefined;
    if (
      isElementNode(child) &&
      child.type === slot.type &&
      !Object.entries(slot.properties).some(([k, v]) => !Object.is(child[k], v))
    ) {
      continue;
    }
    const removed = draft.recordedSteps.some(
      (s) =>
        s.kind === 'spliceChildren' &&
        !s.path.length &&
        (!s.root || s.root === 'main') &&
        s.index <= i &&
        s.removed.length > s.insert.length
    );
    const vacatedId = getVacatedId(i);
    if (
      !removed &&
      vacatedId === undefined &&
      isElementNode(child) &&
      !lockedType(child.type) &&
      !lockedType(slot.type)
    ) {
      draft.txHandle.setNodeProps([i], { ...slot.properties, type: slot.type });
    } else {
      draft.txHandle.insertNodes([], i, [
        makeBlock(
          slot.type,
          vacatedId !== undefined
            ? { ...slot.properties, id: vacatedId }
            : slot.properties
        ),
      ]);
    }
  }

  if (constraint.remainderMin > 0) {
    const targetLen = constraint.prefix.length + constraint.remainderMin;
    const curLen = getDocMainChunks(draft.curValue).length;
    if (curLen < targetLen) {
      const def = constraint.remainderDefault ?? { type: 'paragraph' };
      const extra: ElementNode[] = [];
      for (let k = curLen; k < targetLen; k += 1) {
        extra.push(makeBlock(def.type, def.properties));
      }
      draft.txHandle.insertNodes([], curLen, extra);
    }
  }
};

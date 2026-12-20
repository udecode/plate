import { chunkedGet, getDocMainChunks } from './chunk-list';
import { cloneValue, pathStartsWith } from './clone';
import { isString } from './plugin-utils';
import { mapPath } from './step-mapping';
import { normalizeRoot } from './step-validate';
import {
  getNode,
  getRootChildren,
  childrenAt,
  findEdgeTextPoint,
  insertNodes,
} from './tx-operations';
import type { TxDraft } from './tx-types';
import {
  type Descendant,
  type ElementNode,
  type Path,
  isElementNode,
  isTextNode,
} from './types';
import { isTableElementType } from './verbs/delete';
import { setCollapsedSelection } from './verbs/selection';

export const createDefaultChildForElement = (
  draft: TxDraft,
  parentType: string
): Descendant => {
  const def = draft.activeSchema.element(parentType) as
    | { readonly content?: string; readonly defaultChild?: string }
    | undefined;
  if (def?.defaultChild || def?.content) {
    const candidate = draft.activeSchema.createDefaultChild(parentType) as
      | Descendant
      | undefined;
    if (candidate && (isTextNode(candidate) || isElementNode(candidate))) {
      return candidate;
    }
  }
  return { text: '' };
};

const repairEmptyElementAt = (
  draft: TxDraft,
  parentPath: Path,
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
    parent.children.length > 0
  ) {
    return;
  }
  const defaultChild = createDefaultChildForElement(draft, parent.type);
  insertNodes(draft, parentPath, 0, [defaultChild], normRoot);
  if (forceSelection || draft.curSel === null) {
    const childPath: Path = [...parentPath, 0];
    const startPt = findEdgeTextPoint(draft, childPath, false, normRoot) ?? {
      offset: 0,
      path: childPath,
    };
    setCollapsedSelection(draft, startPt, normRoot);
  }
};

export const repairEmptyElements = (draft: TxDraft): void => {
  const seen = new Set<string>();
  const targets: Array<readonly [Path, string | undefined, boolean]> = [];
  for (let i = 0; i < draft.recordedSteps.length; i += 1) {
    const step = draft.recordedSteps[i];
    const moved = step.kind === 'moveNode';
    if (moved || (step.kind === 'spliceChildren' && step.removed.length > 0)) {
      const path = moved ? step.from.slice(0, -1) : step.path;
      if (!path.length) continue;
      const origRoot = normalizeRoot(moved ? step.fromRoot : step.root);
      const origKey = `${origRoot ?? ''}:${path.join(',')}`;
      const forceSel = draft.pendingEmptyRepairForceSel.has(origKey);
      let mappedPath: Path | null = path;
      let mappedRoot: string | undefined = origRoot;
      for (let j = i + 1; j < draft.recordedSteps.length; j += 1) {
        const nextStep = draft.recordedSteps[j];
        if (nextStep.kind === 'moveNode') {
          const fromRoot = normalizeRoot(nextStep.fromRoot);
          const toRoot = normalizeRoot(nextStep.toRoot);
          if (
            fromRoot === mappedRoot &&
            pathStartsWith(mappedPath, nextStep.from)
          ) {
            mappedPath = [
              ...nextStep.to,
              ...mappedPath.slice(nextStep.from.length),
            ];
            mappedRoot = toRoot;
            continue;
          }
        }
        mappedPath = mapPath(mappedPath, nextStep, mappedRoot);
        if (mappedPath === null) break;
      }
      if (mappedPath === null || mappedPath.length === 0) continue;
      const key = `${mappedRoot ?? ''}:${mappedPath.join(',')}`;
      if (!seen.has(key)) {
        seen.add(key);
        targets.push([mappedPath, mappedRoot, forceSel]);
      }
    }
  }
  draft.pendingEmptyRepairForceSel.clear();
  for (const [parentPath, root, forceSel] of targets) {
    repairEmptyElementAt(draft, parentPath, root, forceSel);
  }
};

export const isInline = (draft: TxDraft, node: unknown): node is ElementNode =>
  isElementNode(node) && draft.activeSchema.isInline(node.type);

const repairInlineBoundariesAt = (
  draft: TxDraft,
  parentPath: Path,
  root: string | undefined,
  recurse: boolean
): void => {
  const normRoot = normalizeRoot(root);
  const repairNode = (path: Path): void => {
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
          repairNode([...path, i]);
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
  const stepCount = draft.recordedSteps.length;
  if (stepCount === 0) return;
  const firstStructural = draft.recordedSteps.findIndex(
    ({ kind }) =>
      kind === 'spliceChildren' ||
      kind === 'splitNode' ||
      kind === 'joinNodes' ||
      kind === 'moveNode' ||
      kind === 'rootOp'
  );
  if (firstStructural === -1) return;

  type InlineTarget = {
    path: Path;
    recurse: boolean;
    root: string | undefined;
  };
  const targets: InlineTarget[] = [];
  const pushTarget = (
    path: Path,
    root: string | undefined,
    recurse: boolean
  ): void => {
    targets.push({ path, recurse, root: normalizeRoot(root) });
  };

  for (let i = firstStructural; i < stepCount; i += 1) {
    const step = draft.recordedSteps[i];
    for (let t = targets.length - 1; t >= 0; t -= 1) {
      const cur = targets[t];
      if (cur.path.length === 0) {
        if (
          step.kind === 'rootOp' &&
          normalizeRoot(step.root) === cur.root &&
          step.op === 'delete'
        ) {
          targets.splice(t, 1);
        }
        continue;
      }
      const mapped = mapPath(cur.path, step, cur.root);
      if (mapped === null) {
        targets.splice(t, 1);
      } else {
        cur.path = mapped;
        if (
          step.kind === 'moveNode' &&
          normalizeRoot(step.fromRoot) === cur.root &&
          pathStartsWith(cur.path, step.to)
        ) {
          cur.root = normalizeRoot(step.toRoot);
        }
      }
    }

    switch (step.kind) {
      case 'spliceChildren': {
        const r = normalizeRoot(step.root);
        if (step.path.length > 0) {
          pushTarget(step.path, r, false);
        }
        for (let j = 0; j < step.insert.length; j += 1) {
          const ins = step.insert[j];
          if (isElementNode(ins) && !draft.activeSchema.isVoid(ins.type)) {
            pushTarget([...step.path, step.index + j], r, true);
          }
        }
        break;
      }
      case 'splitNode':
      case 'joinNodes': {
        const { path, root } = step;
        if (path.length > 1) pushTarget(path.slice(0, -1), root, false);
        const split = step.kind === 'splitNode';
        if (split) pushTarget(path, root, false);
        const index = path.at(-1);
        if (index !== undefined && (split || index > 0)) {
          const sibling = path.slice();
          sibling[path.length - 1] = index + (split ? 1 : -1);
          pushTarget(sibling, root, false);
        }
        break;
      }
      case 'moveNode': {
        if (step.from.length > 1) {
          pushTarget(step.from.slice(0, -1), step.fromRoot, false);
        }
        if (step.to.length > 1) {
          pushTarget(step.to.slice(0, -1), step.toRoot, false);
        }
        pushTarget(step.to, step.toRoot, true);
        break;
      }
      case 'rootOp': {
        if (step.op === 'create') {
          pushTarget([], step.root, true);
        }
        break;
      }
      default: {
        break;
      }
    }
  }

  const byKey = new Map<string, InlineTarget>();
  for (const target of targets) {
    const key = `${target.root ?? ''}:${target.path.join(',')}`;
    const prev = byKey.get(key);
    if (!prev || (target.recurse && !prev.recurse)) {
      byKey.set(key, target);
    }
  }
  const ordered = [...byKey.values()].sort(
    (a, b) => b.path.length - a.path.length
  );
  for (const target of ordered) {
    repairInlineBoundariesAt(draft, target.path, target.root, target.recurse);
  }
};

export const repairRootPrefix = (draft: TxDraft): void => {
  const constraint = draft.activeSchema.rootConstraint;
  if (!constraint || constraint.prefix.length === 0) return;
  const hasMainRootChange = draft.recordedSteps.some(
    (s) =>
      s.kind !== 'setSelection' &&
      s.kind !== 'setMeta' &&
      s.kind !== 'recordOp' &&
      s.kind !== 'setLeafMarks' &&
      s.kind !== 'spliceText' &&
      (!('root' in s) || s.root === undefined || s.root === 'main')
  );
  if (!hasMainRootChange) return;

  const makeFreshBlock = (
    type: string,
    props?: Readonly<Record<string, unknown>>
  ): ElementNode => {
    const child = createDefaultChildForElement(draft, type);
    return {
      ...(props ? cloneValue(props) : {}),
      children: [child],
      type,
    };
  };

  const beforeChunks = getDocMainChunks(draft.params.beforeValue);
  const getVacatedSlotId = (slotIdx: number): string | undefined => {
    if (slotIdx >= beforeChunks.length) return undefined;
    const prev = chunkedGet(beforeChunks, slotIdx);
    if (
      !prev ||
      !isElementNode(prev) ||
      !isString(prev.id) ||
      prev.id.length === 0
    ) {
      return undefined;
    }
    const curChunks = getDocMainChunks(draft.curValue);
    for (let j = 0; j < curChunks.length; j += 1) {
      const n = chunkedGet(curChunks, j);
      if (isElementNode(n) && n.id === prev.id) {
        return undefined;
      }
    }
    return prev.id;
  };

  const isNonConvertibleBlock = (type: string): boolean =>
    draft.activeSchema.isVoid(type) ||
    type === 'grid' ||
    isTableElementType(draft, type);

  for (let i = 0; i < constraint.prefix.length; i += 1) {
    const slot = constraint.prefix[i];
    if (!slot) continue;
    const chunks = getDocMainChunks(draft.curValue);
    const child = i < chunks.length ? chunkedGet(chunks, i) : undefined;
    let matchesSlot = Boolean(isElementNode(child) && child.type === slot.type);
    if (matchesSlot && isElementNode(child)) {
      for (const [k, v] of Object.entries(slot.properties)) {
        if (!Object.is((child as Record<string, unknown>)[k], v)) {
          matchesSlot = false;
          break;
        }
      }
    }
    if (!matchesSlot) {
      const slotWasRemoved = draft.recordedSteps.some(
        (s) =>
          s.kind === 'spliceChildren' &&
          s.path.length === 0 &&
          (!s.root || s.root === 'main') &&
          s.index <= i &&
          s.removed.length > s.insert.length
      );
      const vacatedId = getVacatedSlotId(i);
      if (
        !slotWasRemoved &&
        vacatedId === undefined &&
        child &&
        isElementNode(child) &&
        !isNonConvertibleBlock(child.type) &&
        !isNonConvertibleBlock(slot.type)
      ) {
        draft.txHandle.setNodeProps([i], {
          ...slot.properties,
          type: slot.type,
        });
      } else {
        const nextProps =
          vacatedId !== undefined
            ? { ...slot.properties, id: vacatedId }
            : slot.properties;
        draft.txHandle.insertNodes([], i, [
          makeFreshBlock(slot.type, nextProps),
        ]);
      }
    }
  }

  if (constraint.remainderMin > 0) {
    const targetLen = constraint.prefix.length + constraint.remainderMin;
    const curLen = getDocMainChunks(draft.curValue).length;
    if (curLen < targetLen) {
      const def = constraint.remainderDefault ?? { type: 'paragraph' };
      const extra: ElementNode[] = [];
      for (let k = curLen; k < targetLen; k += 1) {
        extra.push(makeFreshBlock(def.type, def.properties));
      }
      draft.txHandle.insertNodes([], curLen, extra);
    }
  }
};

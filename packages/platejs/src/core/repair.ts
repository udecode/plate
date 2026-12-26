import { chunkedGet, getDocMainChunks } from './chunk-list';
import { cloneValue } from './clone';
import { mapDirtyTargetsAcrossStep, scopedPathKey } from './commit-pipeline';
import { isString } from './plugin-utils';
import { mintRawPath, rawChild, type RawPath } from './scope-coords';
import { advanceTarget } from './step-mapping';
import { normalizeRoot } from './step-validate';
import {
  childrenAt,
  findEdgeTextPoint,
  getNode,
  getRootChildren,
  insertNodes,
} from './tx-operations';
import { setCollapsedSelection } from './tx-selection';
import type { TxDraft } from './tx-types';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from './types';

const parentOf = (path: Path) => path.slice(0, -1);

export const createDefaultChildForElement = (
  draft: TxDraft,
  parentType: string
): Descendant => {
  const c = draft.activeSchema.createDefaultChild(parentType) as
    | Descendant
    | undefined;
  return c && (isTextNode(c) || isElementNode(c)) ? c : { text: '' };
};

export const repairEmptyElements = (draft: TxDraft): void => {
  const targets = new Map<
    string,
    readonly [Path, string | undefined, boolean]
  >();
  const steps = draft.recordedSteps;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const moved = step.kind === 'moveNode';
    if (!moved && (step.kind !== 'spliceChildren' || !step.removed.length)) {
      continue;
    }
    const path = moved ? parentOf(step.from) : step.path;
    if (!path.length) continue;
    const origRoot = normalizeRoot(moved ? step.fromRoot : step.root);
    const forceSel =
      draft.pendingEmptyRepairForceSel?.has(scopedPathKey(origRoot, path)) ??
      false;
    const mapped: [Path, string | undefined] = [path, origRoot];
    let ok = true;
    for (let j = i + 1; ok && j < steps.length; j += 1) {
      ok = advanceTarget(mapped, steps[j]);
    }
    if (!ok || !mapped[0].length) continue;
    const key = scopedPathKey(mapped[1], mapped[0]);
    if (!targets.has(key)) targets.set(key, [mapped[0], mapped[1], forceSel]);
  }
  draft.pendingEmptyRepairForceSel?.clear();
  for (const [parentPath, root, forceSel] of targets.values()) {
    const rp = mintRawPath(parentPath);
    const normRoot = normalizeRoot(root);
    const parent = getNode(draft, rp, normRoot);
    if (
      !isElementNode(parent) ||
      draft.activeSchema.isVoid(parent.type) ||
      draft.activeSchema.nodes.get(parent.type)?.contentMin === 0 ||
      parent.children.length
    ) {
      continue;
    }
    insertNodes(
      draft,
      rp,
      0,
      [createDefaultChildForElement(draft, parent.type)],
      normRoot
    );
    if (forceSel || draft.curSel === null) {
      const childPath = rawChild(rp, 0);
      setCollapsedSelection(
        draft,
        findEdgeTextPoint(draft, childPath, false, normRoot) ?? {
          offset: 0,
          path: childPath,
        },
        normRoot
      );
    }
  }
};

export const isInline = (draft: TxDraft, node: unknown): node is ElementNode =>
  isElementNode(node) && draft.activeSchema.isInline(node.type);

export const repairInlineBoundaries = (draft: TxDraft): void => {
  if (!draft.recordedSteps.length) return;
  type InlineTarget = [path: Path, root: string | undefined, recurse: boolean];
  const targets: InlineTarget[] = [];
  const push = (path: Path, root: string | undefined, recurse = false) =>
    targets.push([path, normalizeRoot(root), recurse]);
  for (const step of draft.recordedSteps) {
    mapDirtyTargetsAcrossStep(targets, step, false);
    if (step.kind === 'spliceChildren') {
      if (step.path.length) push(step.path, step.root);
      step.insert.forEach((ins, j) => {
        if (isElementNode(ins) && !draft.activeSchema.isVoid(ins.type)) {
          push([...step.path, step.index + j], step.root, true);
        }
      });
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
  const byKey = new Map<string, InlineTarget>();
  for (const t of targets) {
    const key = scopedPathKey(t[1], t[0]);
    if (!byKey.get(key)?.[2]) byKey.set(key, t);
  }
  const repairNode = (
    path: RawPath,
    normRoot: string | undefined,
    recurse: boolean
  ): void => {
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
      initial.forEach((child, i) => {
        if (isElementNode(child) && !draft.activeSchema.isVoid(child.type)) {
          repairNode(rawChild(path, i), normRoot, true);
        }
      });
    }
    if (!path.length || !initial.length) return;
    const children = recurse ? childrenAt(draft, path, normRoot) : initial;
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
  for (const t of [...byKey.values()].sort(
    (a, b) => b[0].length - a[0].length
  )) {
    repairNode(mintRawPath(t[0]), normalizeRoot(t[1]), t[2]);
  }
};

const TABLE_LOCKED_RE =
  /^(?:grid|t[dh]|tr|table(?:_grid|-(?:cell|header|row)|(?:Cell|Header(?:Cell)?|Row))?)$/;

export const repairRootPrefix = (draft: TxDraft): void => {
  const constraint = draft.activeSchema.rootConstraint;
  if (
    !constraint?.prefix.length ||
    !draft.recordedSteps.some(
      (s) =>
        !/^(?:recordOp|setLeafMarks|setMeta|setSelection|spliceText)$/.test(
          s.kind ?? ''
        ) &&
        (!('root' in s) || !s.root || s.root === 'main')
    )
  ) {
    return;
  }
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
    const prev = chunkedGet(beforeChunks, slotIdx);
    if (!isElementNode(prev) || !isString(prev.id) || !prev.id) {
      return undefined;
    }
    const curChunks = getDocMainChunks(draft.curValue);
    for (let j = 0; j < curChunks.length; j += 1) {
      const n = chunkedGet(curChunks, j);
      if (isElementNode(n) && n.id === prev.id) return undefined;
    }
    return prev.id;
  };
  const locked = (type: string) =>
    draft.activeSchema.isVoid(type) || TABLE_LOCKED_RE.test(type);
  constraint.prefix.forEach((slot, i) => {
    if (!slot) return;
    const child = chunkedGet(getDocMainChunks(draft.curValue), i);
    if (
      isElementNode(child) &&
      child.type === slot.type &&
      !Object.entries(slot.properties).some(([k, v]) => !Object.is(child[k], v))
    ) {
      return;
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
      !locked(child.type) &&
      !locked(slot.type)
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
  });
  const targetLen = constraint.prefix.length + constraint.remainderMin;
  const curLen = getDocMainChunks(draft.curValue).length;
  if (constraint.remainderMin > 0 && curLen < targetLen) {
    const def = constraint.remainderDefault ?? { type: 'paragraph' };
    draft.txHandle.insertNodes(
      [],
      curLen,
      Array.from({ length: targetLen - curLen }, () =>
        makeBlock(def.type, def.properties)
      )
    );
  }
};

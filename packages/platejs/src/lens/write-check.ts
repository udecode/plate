import {
  type Change,
  type EditorState,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type Step,
} from '../core';
import { selectionRoot } from '../core/tree-selection';
import {
  inlineRunEnd,
  isInlineFlowNode,
  isSafeObjectKey,
  mergeDisjointSpans,
} from './text-mask';
import type {
  EditorLensBlockContext,
  LensDefinition,
  LensWriteAdmission,
  RecordLensHandle,
} from './types';

function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!sameJson(a[i], b[i])) return false;
    }
    return true;
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(bRec, k) || !sameJson(aRec[k], bRec[k])) return false;
  }
  return true;
}

export function isRootAllowed(
  definition: LensDefinition<unknown>,
  rootName: string,
  prepared?: unknown
): boolean {
  try {
    if (typeof definition.roots === 'function') {
      return Boolean(definition.roots(rootName));
    }
    if (definition.roots && typeof definition.roots.allow === 'function') {
      return Boolean(definition.roots.allow(rootName, { prepared }));
    }
    return true;
  } catch {
    return false;
  }
}

export function findBlockParent(
  blocks: readonly NodeJSON[],
  id: string
): number {
  let index = -1;
  for (const [i, node] of blocks.entries()) {
    if (!isElementNode(node) || node.id !== id) continue;
    if (index >= 0) return -1;
    index = i;
  }
  return index;
}

export function computeSelectedIndices(
  definition: LensDefinition<unknown>,
  blocks: readonly NodeJSON[],
  root: string,
  prepared?: unknown
): Set<number> | null {
  const hasBlocks = definition.blocks !== undefined;
  const hasElementsWhere =
    definition.elements && typeof definition.elements.where === 'function';
  if (!hasBlocks && !hasElementsWhere) return null;
  try {
    let selected: Set<number> | null = null;
    if (typeof definition.blocks === 'function') {
      const pred = definition.blocks;
      selected = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (pred(blocks[i])) selected.add(i);
      }
    } else if (definition.blocks && typeof definition.blocks === 'object') {
      if (typeof definition.blocks.select === 'function') {
        const indices = definition.blocks.select(blocks, { prepared, root });
        selected = new Set<number>();
        for (const idx of indices) {
          if (Number.isInteger(idx) && idx >= 0 && idx < blocks.length) {
            selected.add(idx);
          }
        }
      } else if (typeof definition.blocks.where === 'function') {
        selected = new Set<number>();
        for (let i = 0; i < blocks.length; i += 1) {
          if (
            definition.blocks.where(blocks[i], {
              path: [i],
              prepared,
              root,
            })
          ) {
            selected.add(i);
          }
        }
      }
    }
    if (hasElementsWhere && definition.elements?.where) {
      const next = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (selected !== null && !selected.has(i)) continue;
        if (
          definition.elements.where(blocks[i], {
            path: [i],
            prepared,
            root,
          })
        ) {
          next.add(i);
        }
      }
      selected = next;
    }
    return selected;
  } catch {
    return new Set<number>();
  }
}

function collectRunText(nodes: readonly NodeJSON[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (isInlineFlowNode(node)) {
      out += collectRunText(node.children);
    }
  }
  return out;
}

export function blockHasMaskedText(
  definition: Pick<LensDefinition<unknown>, 'text'>,
  node: NodeJSON
): boolean {
  const maskFn = definition.text?.mask;
  if (!maskFn) return false;
  if (isTextNode(node)) {
    return (
      mergeDisjointSpans(maskFn(node.text), node.text.length, '').length > 0
    );
  }
  let i = 0;
  while (i < node.children.length) {
    const child = node.children[i];
    if (!isInlineFlowNode(child)) {
      if (blockHasMaskedText(definition, child)) return true;
      i += 1;
      continue;
    }
    const end = inlineRunEnd(node.children, i);
    const runText = collectRunText(node.children.slice(i, end));
    if (mergeDisjointSpans(maskFn(runText), runText.length, '').length > 0) {
      return true;
    }
    i = end;
  }
  return false;
}

function stepRoot(step: Step): string | undefined {
  switch (step.kind) {
    case 'replace':
    case 'wrap':
    case 'unwrap':
    case 'mark': {
      return selectionRoot(step.range);
    }
    case 'move': {
      return selectionRoot(step.range) ?? step.to.root;
    }
    case 'split':
    case 'join':
    case 'props': {
      return step.at.root;
    }
    case 'root': {
      return step.name;
    }
    default: {
      return undefined;
    }
  }
}

function checkRecordStep(
  definition: LensDefinition<unknown>,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  start: EditorState,
  step: Extract<Step, { kind: 'record' }>,
  lensName: string
): LensWriteAdmission {
  const { collection, id, value } = step;
  const isStateField =
    collection === 'shared-state' || collection === 'v4.registers';
  if (isStateField) {
    if (definition.stateFields === 'deny') {
      return { allow: false, reason: `lens-state-fields-denied:${lensName}` };
    }
    if (
      Array.isArray(definition.stateFields) &&
      !definition.stateFields.includes(id)
    ) {
      return { allow: false, reason: `lens-state-fields-denied:${lensName}` };
    }
    return { allow: true };
  }
  if (!definition.records) return { allow: true };
  const prev = start.doc.record(collection, id);
  if (typeof definition.records === 'function') {
    try {
      const okPrev =
        prev === undefined || Boolean(definition.records(collection, id, prev));
      const okNext =
        value === null || Boolean(definition.records(collection, id, value));
      if (!okPrev || !okNext) {
        return { allow: false, reason: `lens-record-denied:${lensName}` };
      }
      return { allow: true };
    } catch {
      return { allow: false, reason: `lens-record-denied:${lensName}` };
    }
  }
  const handle = setMap.get(collection);
  const defaultAccess = definition.records.defaultAccess ?? 'deny';
  if (!handle) {
    if (defaultAccess === 'allow') return { allow: true };
    return { allow: false, reason: `lens-record-denied:${lensName}` };
  }
  if (handle.readOnly) {
    return { allow: false, reason: `lens-record-read-only:${lensName}` };
  }
  if (handle.spec.where) {
    try {
      const okPrev = prev === undefined || Boolean(handle.spec.where(prev, id));
      const okNext = value === null || Boolean(handle.spec.where(value, id));
      if (!okPrev || !okNext) {
        return { allow: false, reason: `lens-record-denied:${lensName}` };
      }
    } catch {
      return { allow: false, reason: `lens-record-denied:${lensName}` };
    }
  }
  return { allow: true };
}

function checkRootBlocks(
  definition: LensDefinition<unknown>,
  beforeBlocks: readonly NodeJSON[],
  afterBlocks: readonly NodeJSON[],
  root: string,
  prepared: unknown,
  lensName: string
): LensWriteAdmission {
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;

  let oldList = beforeBlocks;
  let newList = afterBlocks;
  if (blocksSpec?.hoist !== undefined) {
    if (root !== 'main') {
      if (!sameJson(beforeBlocks, afterBlocks)) {
        return { allow: false, reason: `lens-root-denied:${lensName}` };
      }
      return { allow: true };
    }
    const oldIdx = findBlockParent(beforeBlocks, blocksSpec.hoist);
    const newIdx = findBlockParent(afterBlocks, blocksSpec.hoist);
    if (oldIdx < 0 || newIdx < 0 || oldIdx !== newIdx) {
      return { allow: false, reason: `lens-hoist-boundary:${lensName}` };
    }
    for (
      let i = 0;
      i < Math.max(beforeBlocks.length, afterBlocks.length);
      i += 1
    ) {
      if (i === oldIdx) continue;
      if (!sameJson(beforeBlocks[i], afterBlocks[i])) {
        return { allow: false, reason: `lens-outside-hoist:${lensName}` };
      }
    }
    const oldParent = beforeBlocks[oldIdx];
    const newParent = afterBlocks[newIdx];
    if (!isElementNode(oldParent) || !isElementNode(newParent)) {
      return { allow: false, reason: `lens-hoist-boundary:${lensName}` };
    }
    oldList = oldParent.children;
    newList = newParent.children;
  }

  const selectedBefore = computeSelectedIndices(
    definition,
    oldList,
    root,
    prepared
  );
  const selectedAfter = computeSelectedIndices(
    definition,
    newList,
    root,
    prepared
  );

  // Verify hidden blocks outside the lens were not modified or removed.
  if (selectedBefore !== null) {
    const hiddenBefore = oldList.filter((_, idx) => !selectedBefore.has(idx));
    const hiddenAfter =
      selectedAfter !== null
        ? newList.filter((_, idx) => !selectedAfter.has(idx))
        : [];
    if (!sameJson(hiddenBefore, hiddenAfter)) {
      return { allow: false, reason: `lens-hidden-block-write:${lensName}` };
    }
  }

  const visibleBefore =
    selectedBefore !== null
      ? oldList.filter((_, idx) => selectedBefore.has(idx))
      : oldList;
  const visibleAfter =
    selectedAfter !== null
      ? newList.filter((_, idx) => selectedAfter.has(idx))
      : newList;

  const maxLen = Math.max(visibleBefore.length, visibleAfter.length);
  for (let i = 0; i < maxLen; i += 1) {
    const prev = visibleBefore[i];
    const curr = visibleAfter[i];
    if (sameJson(prev, curr)) continue;
    const ctx: EditorLensBlockContext<unknown> = {
      path: [i],
      prepared,
      root,
    };
    if (prev && !curr) {
      if (blockHasMaskedText(definition, prev)) {
        return { allow: false, reason: `lens-masked-text-write:${lensName}` };
      }
      if (
        blocksSpec?.canRemove &&
        isElementNode(prev) &&
        !blocksSpec.canRemove(prev, ctx)
      ) {
        return { allow: false, reason: `lens-remove-denied:${lensName}` };
      }
      if (
        blocksSpec?.writable &&
        isElementNode(prev) &&
        !blocksSpec.writable(prev, ctx)
      ) {
        return { allow: false, reason: `lens-block-read-only:${lensName}` };
      }
    } else if (!prev && curr) {
      if (blocksSpec?.canInsert && !blocksSpec.canInsert(curr, ctx)) {
        return { allow: false, reason: `lens-insert-denied:${lensName}` };
      }
    } else if (prev && curr) {
      if (blockHasMaskedText(definition, prev)) {
        return { allow: false, reason: `lens-masked-text-write:${lensName}` };
      }
      if (
        blocksSpec?.writable &&
        isElementNode(prev) &&
        !blocksSpec.writable(prev, ctx)
      ) {
        return { allow: false, reason: `lens-block-read-only:${lensName}` };
      }
      if (
        blocksSpec?.canInsert &&
        (!isElementNode(prev) ||
          !isElementNode(curr) ||
          prev.type !== curr.type) &&
        !blocksSpec.canInsert(curr, ctx)
      ) {
        return { allow: false, reason: `lens-insert-denied:${lensName}` };
      }
    }
  }

  return { allow: true };
}

export function evaluateLensWriteAdmission(params: {
  readonly change: Change;
  readonly definition: LensDefinition<unknown>;
  readonly hasExplicitBlockGuards: boolean;
  readonly lensName: string;
  readonly next: EditorState;
  readonly setMap: ReadonlyMap<string, RecordLensHandle>;
  readonly start: EditorState;
}): LensWriteAdmission {
  const { change, definition, lensName, next, setMap, start } = params;
  if (definition.allowWrite) {
    const custom = definition.allowWrite({ change, next, start });
    if (!custom.allow) return custom;
  }

  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const blocksReadOnly = blocksSpec?.readOnly === true;

  const beforeDoc = start.doc.toJSON();
  const prepared =
    typeof definition.prepare === 'function'
      ? definition.prepare(beforeDoc)
      : undefined;

  const touchedRoots = new Set<string>();

  for (const step of change.steps) {
    if (step.kind === 'selection') continue;

    if (step.kind === 'meta') {
      if (definition.stateFields === 'deny') {
        return { allow: false, reason: `lens-meta-denied:${lensName}` };
      }
      if (Array.isArray(definition.stateFields) && step.value) {
        const allowed = new Set(definition.stateFields);
        for (const k of Object.keys(step.value)) {
          if (isSafeObjectKey(k) && !allowed.has(k)) {
            return { allow: false, reason: `lens-meta-denied:${lensName}` };
          }
        }
      }
      continue;
    }

    if (step.kind === 'record') {
      const recCheck = checkRecordStep(
        definition,
        setMap,
        start,
        step,
        lensName
      );
      if (!recCheck.allow) return recCheck;
      continue;
    }

    if (blocksReadOnly) {
      return { allow: false, reason: `lens-blocks-read-only:${lensName}` };
    }

    if (step.kind === 'root') {
      const rootsSpec =
        typeof definition.roots === 'object' && definition.roots !== null
          ? definition.roots
          : null;
      if (!isRootAllowed(definition, step.name, prepared)) {
        return { allow: false, reason: `lens-root-denied:${lensName}` };
      }
      if (step.children === null && rootsSpec?.allowDelete === false) {
        return { allow: false, reason: `lens-root-delete-denied:${lensName}` };
      }
      if (
        step.children !== null &&
        rootsSpec?.allowCreate === false &&
        !start.doc.roots().includes(step.name)
      ) {
        return { allow: false, reason: `lens-root-create-denied:${lensName}` };
      }
      touchedRoots.add(step.name);
      continue;
    }

    const rName = stepRoot(step) ?? 'main';
    if (!isRootAllowed(definition, rName, prepared)) {
      return { allow: false, reason: `lens-root-denied:${lensName}` };
    }
    touchedRoots.add(rName);
  }

  if (touchedRoots.size > 0) {
    const afterDoc = next.doc.toJSON();
    for (const rName of touchedRoots) {
      const beforeBlocks =
        rName === 'main'
          ? beforeDoc.children
          : beforeDoc.roots && Object.hasOwn(beforeDoc.roots, rName)
            ? beforeDoc.roots[rName]
            : [];
      const afterBlocks =
        rName === 'main'
          ? afterDoc.children
          : afterDoc.roots && Object.hasOwn(afterDoc.roots, rName)
            ? afterDoc.roots[rName]
            : [];
      const blockCheck = checkRootBlocks(
        definition,
        beforeBlocks,
        afterBlocks,
        rName,
        prepared,
        lensName
      );
      if (!blockCheck.allow) return blockCheck;
    }
  }

  return { allow: true };
}

import {
  applyStepsToValue,
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  mapSelection,
  type Point,
  type Selection,
  pathEquals,
  pathIsAncestor,
  sameValue,
  type Step,
  isRange,
  rangeIsBackward,
  rangeIsCollapsed,
  selectionRoot,
} from '../core';
import {
  lowerPatchRecordStep,
  RECORD_META_SET,
  SHARED_STATE_SET,
} from './v4-records';
import {
  applyPropDelta,
  assertDeletableRootKey,
  assertNonEmptyId,
  assertNonNegativeInt,
  assertSafeKey,
  assertSafePropKey,
  assertUniqueDocumentIds,
  collectAllElementIds,
  collectSubtreeIds,
  elementIdOf,
  elementPropsOf,
  fromRuns,
  isPlainObject,
  locateElementById,
  lowerInsertAtPlace,
  rootKeyArg,
  spliceChildrenStep,
  splitRunsAt,
  textMarksOf,
  type TextRun,
  toRuns,
  type V4ChangeJson,
  type V4Step,
} from './v4-types';

export * from './v4-types';

function boundaryJoinChildren(
  leftIn: readonly Descendant[],
  rightIn: readonly Descendant[]
): Descendant[] {
  const left = cloneValue([...leftIn]);
  const right = cloneValue([...rightIn]);
  const leftLast = left.at(-1);
  const rightFirst = right[0];
  if (
    leftLast &&
    rightFirst &&
    isTextNode(leftLast) &&
    isTextNode(rightFirst)
  ) {
    const lMarks = textMarksOf(leftLast);
    const rMarks = textMarksOf(rightFirst);
    if (
      leftLast.text.length === 0 &&
      left.length === 1 &&
      (right.length > 1 || rightFirst.text.length > 0)
    ) {
      return right;
    }
    if (rightFirst.text.length === 0 && right.length === 1) {
      return left;
    }
    if (rightFirst.text.length === 0 && right.length > 1) {
      return [...left, ...right.slice(1)];
    }
    if (
      leftLast.text.length === 0 &&
      left.length > 1 &&
      rightFirst.text.length > 0
    ) {
      return [...left.slice(0, -1), ...right];
    }
    if (sameValue(lMarks, rMarks)) {
      left[left.length - 1] = {
        ...lMarks,
        text: leftLast.text + rightFirst.text,
      };
      return [...left, ...right.slice(1)];
    }
  }
  return [...left, ...right];
}

function removeChildFromParent(
  doc: DocumentValue,
  loc: {
    readonly node: ElementNode;
    readonly path: readonly number[];
    readonly root: string;
  }
): Step {
  const idx = loc.path.at(-1);
  if (idx === undefined) throw new Error('Invalid node removal path');
  const parentPath = loc.path.slice(0, -1);
  if (parentPath.length > 0) {
    // Check if parent is text-bearing so adjacent equal-mark text leaves merge cleanly.
    const rootList =
      loc.root === 'main'
        ? doc.children
        : doc.roots && Object.hasOwn(doc.roots, loc.root)
          ? doc.roots[loc.root]
          : undefined;
    let parent: Descendant | undefined = rootList?.[parentPath[0]];
    for (
      let i = 1;
      i < parentPath.length && parent && isElementNode(parent);
      i += 1
    ) {
      parent = parent.children[parentPath[i]];
    }
    if (parent && isElementNode(parent) && parent.children.some(isTextNode)) {
      const remaining = [
        ...parent.children.slice(0, idx),
        ...parent.children.slice(idx + 1),
      ];
      const normalized = fromRuns(toRuns(remaining).runs);
      return spliceChildrenStep(
        parentPath,
        loc.root,
        parent.children,
        normalized
      );
    }
  }
  return {
    index: idx,
    insert: [],
    kind: 'spliceChildren',
    path: parentPath,
    removed: [cloneValue(loc.node)],
    ...rootKeyArg(loc.root),
  };
}

function lowerOneV4Step(doc: DocumentValue, step: V4Step): Step[] {
  if (!step || typeof step !== 'object' || typeof step.op !== 'string') {
    throw new Error('Invalid v4 step: expected object with op');
  }

  switch (step.op) {
    case 'insert_text': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      if (typeof step.text !== 'string') {
        throw new Error('Invalid v4 insert_text: text must be a string');
      }
      const loc = locateElementById(doc, target);
      if (!loc) throw new Error(`Missing v4 insert_text target "${target}"`);
      const stream = toRuns(loc.node.children);
      if (offset > stream.length) {
        throw new RangeError(
          `v4 insert_text offset ${offset} exceeds length ${stream.length} in "${target}"`
        );
      }
      const marks: Record<string, unknown> = {};
      if (step.marks !== undefined) {
        if (!isPlainObject(step.marks)) {
          throw new Error('Invalid v4 insert_text: marks must be an object');
        }
        for (const [k, v] of Object.entries(step.marks)) {
          const safeK = assertSafePropKey(k, 'mark key');
          if (v !== undefined) marks[safeK] = cloneValue(v);
        }
      }
      if (step.text.length === 0) return [];
      const { left, right } = splitRunsAt(stream.runs, offset);
      const nextChildren = fromRuns(
        [...left, { kind: 'text', marks, text: step.text }, ...right],
        stream.emptyLeafMarks
      );
      return [
        spliceChildrenStep(loc.path, loc.root, loc.node.children, nextChildren),
      ];
    }

    case 'delete_text': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      const length = assertNonNegativeInt(step.length, 'length');
      const loc = locateElementById(doc, target);
      if (!loc) throw new Error(`Missing v4 delete_text target "${target}"`);
      const stream = toRuns(loc.node.children);
      if (offset + length > stream.length) {
        throw new RangeError(
          `v4 delete_text range [${offset}, ${offset + length}) exceeds length ${stream.length} in "${target}"`
        );
      }
      if (length === 0) return [];
      const { left } = splitRunsAt(stream.runs, offset);
      const { right } = splitRunsAt(stream.runs, offset + length);
      const nextChildren = fromRuns([...left, ...right], stream.emptyLeafMarks);
      return [
        spliceChildrenStep(loc.path, loc.root, loc.node.children, nextChildren),
      ];
    }

    case 'format_text': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      const length = assertNonNegativeInt(step.length, 'length');
      const loc = locateElementById(doc, target);
      if (!loc) throw new Error(`Missing v4 format_text target "${target}"`);
      const stream = toRuns(loc.node.children);
      if (offset + length > stream.length) {
        throw new RangeError(
          `v4 format_text range [${offset}, ${offset + length}) exceeds length ${stream.length} in "${target}"`
        );
      }
      if (length === 0) {
        // Validate delta even on zero-length format; apply to single empty leaf when stream is empty.
        const nextEmptyMarks = applyPropDelta(
          stream.emptyLeafMarks ?? {},
          step,
          { allowReservedNodeKeys: false, keepEmptySet: false }
        );
        if (
          stream.length === 0 &&
          stream.emptyLeafMarks !== null &&
          !sameValue(stream.emptyLeafMarks, nextEmptyMarks)
        ) {
          return [
            spliceChildrenStep(loc.path, loc.root, loc.node.children, [
              { ...nextEmptyMarks, text: '' },
            ]),
          ];
        }
        return [];
      }
      const { left, right: afterStart } = splitRunsAt(stream.runs, offset);
      const { left: mid, right } = splitRunsAt(afterStart, length);
      const formattedMid: TextRun[] = mid.map((run) =>
        run.kind === 'text'
          ? {
              kind: 'text',
              marks: applyPropDelta(run.marks, step, {
                allowReservedNodeKeys: false,
                keepEmptySet: false,
              }),
              text: run.text,
            }
          : run
      );
      const nextChildren = fromRuns(
        [...left, ...formattedMid, ...right],
        stream.emptyLeafMarks
      );
      return [
        spliceChildrenStep(loc.path, loc.root, loc.node.children, nextChildren),
      ];
    }

    case 'insert_node': {
      if (!isElementNode(step.node)) {
        throw new Error('Invalid v4 insert_node: expected element node');
      }
      const inserted = cloneValue(step.node);
      const existingIds = collectAllElementIds(doc);
      const newIds = collectSubtreeIds(inserted);
      for (const id of newIds) {
        if (existingIds.has(id)) {
          throw new Error(`Duplicate v4 element id "${id}" on insert_node`);
        }
      }
      return [lowerInsertAtPlace(doc, step.to, inserted)];
    }

    case 'remove_node': {
      const id = assertNonEmptyId(step.id, 'remove_node id');
      const loc = locateElementById(doc, id);
      if (!loc) throw new Error(`Missing v4 remove_node target "${id}"`);
      return [removeChildFromParent(doc, loc)];
    }

    case 'move_node': {
      const id = assertNonEmptyId(step.id, 'move_node id');
      const loc = locateElementById(doc, id);
      if (!loc) throw new Error(`Missing v4 move_node target "${id}"`);
      if ('id' in step.to) {
        const destLoc = locateElementById(doc, step.to.id);
        if (!destLoc) {
          throw new Error(`Missing v4 move_node destination "${step.to.id}"`);
        }
        if (
          destLoc.root === loc.root &&
          (pathEquals(destLoc.path, loc.path) ||
            pathIsAncestor(loc.path, destLoc.path))
        ) {
          throw new Error(
            `Cannot move v4 node "${id}" into itself or its descendant "${step.to.id}"`
          );
        }
      }
      const removeStep = removeChildFromParent(doc, loc);
      const afterRemove = applyStepsToValue(doc, [removeStep]);
      const insertStep = lowerInsertAtPlace(
        afterRemove,
        step.to,
        cloneValue(loc.node)
      );
      return [removeStep, insertStep];
    }

    case 'split_node': {
      const id = assertNonEmptyId(step.id, 'split_node id');
      const newId = assertNonEmptyId(step.newId, 'split_node newId');
      const at = assertNonNegativeInt(step.at, 'split_node at');
      const loc = locateElementById(doc, id);
      if (!loc) throw new Error(`Missing v4 split_node target "${id}"`);
      if (collectAllElementIds(doc).has(newId)) {
        throw new Error(`Duplicate v4 split_node newId "${newId}"`);
      }
      const baseProps = elementPropsOf(loc.node);
      const rightProps: Record<string, unknown> = { ...baseProps, id: newId };
      if (step.props) {
        if (!isPlainObject(step.props)) {
          throw new Error('Invalid v4 split_node: props must be an object');
        }
        for (const [k, v] of Object.entries(step.props)) {
          const safeK = assertSafePropKey(k, 'split_node prop');
          if (safeK === 'id') {
            throw new Error(
              'Cannot overwrite reserved element property "id" in split_node props'
            );
          }
          if (safeK === 'type' && (typeof v !== 'string' || v.length === 0)) {
            throw new Error(
              'Cannot set split_node "type" to an empty or non-string value'
            );
          }
          if (v === undefined) delete rightProps[safeK];
          else rightProps[safeK] = cloneValue(v);
        }
      }
      rightProps.id = newId;
      const isTextBearing = loc.node.children.some(isTextNode);
      let leftChildren: Descendant[];
      let rightChildren: Descendant[];
      if (isTextBearing) {
        const stream = toRuns(loc.node.children);
        if (at > stream.length) {
          throw new RangeError(
            `v4 split_node offset ${at} exceeds length ${stream.length} in "${id}"`
          );
        }
        const { left, right } = splitRunsAt(stream.runs, at);
        leftChildren = fromRuns(left, stream.emptyLeafMarks);
        rightChildren = fromRuns(right, stream.emptyLeafMarks);
      } else {
        if (at > loc.node.children.length) {
          throw new RangeError(
            `v4 split_node index ${at} exceeds child count ${loc.node.children.length} in "${id}"`
          );
        }
        leftChildren = cloneValue([...loc.node.children.slice(0, at)]);
        rightChildren = cloneValue([...loc.node.children.slice(at)]);
      }
      const leftNode: ElementNode = {
        ...baseProps,
        children: leftChildren,
        type: loc.node.type,
      };
      const rightNode: ElementNode = {
        ...rightProps,
        children: rightChildren,
        type:
          typeof rightProps.type === 'string' ? rightProps.type : loc.node.type,
      };
      const idx = loc.path.at(-1);
      if (idx === undefined) throw new Error('Invalid split_node path');
      return [
        {
          index: idx,
          insert: [leftNode, rightNode],
          kind: 'spliceChildren',
          path: loc.path.slice(0, -1),
          removed: [cloneValue(loc.node)],
          ...rootKeyArg(loc.root),
        },
      ];
    }

    case 'join_nodes': {
      const targetId = assertNonEmptyId(step.target, 'join_nodes target');
      const sourceId = assertNonEmptyId(step.source, 'join_nodes source');
      if (targetId === sourceId) {
        throw new Error(`Cannot join v4 node "${targetId}" with itself`);
      }
      const targetLoc = locateElementById(doc, targetId);
      const sourceLoc = locateElementById(doc, sourceId);
      if (!targetLoc) {
        throw new Error(`Missing v4 join_nodes target "${targetId}"`);
      }
      if (!sourceLoc) {
        throw new Error(`Missing v4 join_nodes source "${sourceId}"`);
      }
      if (
        targetLoc.root === sourceLoc.root &&
        (pathIsAncestor(targetLoc.path, sourceLoc.path) ||
          pathIsAncestor(sourceLoc.path, targetLoc.path))
      ) {
        throw new Error(
          `Cannot join v4 ancestor/descendant nodes "${targetId}" and "${sourceId}"`
        );
      }

      const targetIdx = targetLoc.path.at(-1);
      const srcIdx = sourceLoc.path.at(-1);
      if (targetIdx === undefined || srcIdx === undefined) {
        throw new Error('Invalid join_nodes path');
      }
      if (
        targetLoc.root !== sourceLoc.root ||
        targetLoc.path.length !== sourceLoc.path.length ||
        !targetLoc.path
          .slice(0, -1)
          .every((seg, idx) => seg === sourceLoc.path[idx]) ||
        srcIdx !== targetIdx + 1
      ) {
        throw new Error(
          `Cannot join non-adjacent v4 nodes "${targetId}" and "${sourceId}"`
        );
      }
      const removeSrc: Step = {
        index: srcIdx,
        insert: [],
        kind: 'spliceChildren',
        path: sourceLoc.path.slice(0, -1),
        removed: [cloneValue(sourceLoc.node)],
        ...rootKeyArg(sourceLoc.root),
      };
      const afterRemove = applyStepsToValue(doc, [removeSrc]);
      const updatedTarget = locateElementById(afterRemove, targetId);
      if (!updatedTarget) {
        throw new Error(`Target "${targetId}" vanished during join_nodes`);
      }

      const isTextBearing =
        updatedTarget.node.children.some(isTextNode) &&
        sourceLoc.node.children.some(isTextNode);
      const mergedChildren = isTextBearing
        ? boundaryJoinChildren(
            updatedTarget.node.children,
            sourceLoc.node.children
          )
        : cloneValue([
            ...updatedTarget.node.children,
            ...sourceLoc.node.children,
          ]);
      return [
        removeSrc,
        spliceChildrenStep(
          updatedTarget.path,
          updatedTarget.root,
          updatedTarget.node.children,
          mergedChildren
        ),
      ];
    }

    case 'set_props': {
      const id = assertNonEmptyId(step.id, 'set_props id');
      const loc = locateElementById(doc, id);
      if (!loc) throw new Error(`Missing v4 set_props target "${id}"`);
      const prevProps = elementPropsOf(loc.node);
      const nextProps = applyPropDelta(prevProps, step, {
        allowReservedNodeKeys: false,
        forbidIdAndType: true,
        keepEmptySet: false,
      });
      const changedPrev: Record<string, unknown> = {};
      const changedNext: Record<string, unknown> = {};
      const keys = new Set([
        ...Object.keys(prevProps),
        ...Object.keys(nextProps),
      ]);
      for (const k of keys) {
        if (!sameValue(prevProps[k], nextProps[k])) {
          changedPrev[k] = prevProps[k];
          changedNext[k] = nextProps[k];
        }
      }
      if (Object.keys(changedNext).length === 0) return [];
      return [
        {
          kind: 'setProps',
          next: changedNext,
          path: loc.path,
          prev: changedPrev,
          ...rootKeyArg(loc.root),
        },
      ];
    }

    case 'wrap_inline': {
      const target = assertNonEmptyId(step.target, 'wrap_inline target');
      const offset = assertNonNegativeInt(step.offset, 'wrap_inline offset');
      const length = assertNonNegativeInt(step.length, 'wrap_inline length');
      if (!isElementNode(step.node)) {
        throw new Error('Invalid v4 wrap_inline: expected element node');
      }
      const loc = locateElementById(doc, target);
      if (!loc) throw new Error(`Missing v4 wrap_inline target "${target}"`);
      const stream = toRuns(loc.node.children);
      if (offset + length > stream.length) {
        throw new RangeError(
          `v4 wrap_inline range [${offset}, ${offset + length}) exceeds length ${stream.length}`
        );
      }
      const wrapper = cloneValue(step.node);
      const existingIds = collectAllElementIds(doc);
      const newIds = collectSubtreeIds(wrapper);
      for (const id of newIds) {
        if (existingIds.has(id)) {
          throw new Error(`Duplicate v4 element id "${id}" on wrap_inline`);
        }
      }
      const { left, right: afterStart } = splitRunsAt(stream.runs, offset);
      const { left: wrappedRuns, right } = splitRunsAt(afterStart, length);
      const wrappedNode: ElementNode = {
        ...elementPropsOf(wrapper),
        children: fromRuns(wrappedRuns),
        type: wrapper.type,
      };
      const nextChildren = fromRuns(
        [...left, { kind: 'inline', node: wrappedNode }, ...right],
        stream.emptyLeafMarks
      );
      return [
        spliceChildrenStep(loc.path, loc.root, loc.node.children, nextChildren),
      ];
    }

    case 'unwrap_inline': {
      const parentId = assertNonEmptyId(step.parent, 'unwrap_inline parent');
      const id = assertNonEmptyId(step.id, 'unwrap_inline id');
      const parentLoc = locateElementById(doc, parentId);
      if (!parentLoc) {
        throw new Error(`Missing v4 unwrap_inline parent "${parentId}"`);
      }
      const stream = toRuns(parentLoc.node.children);
      const idx = stream.runs.findIndex(
        (r) => r.kind === 'inline' && elementIdOf(r.node) === id
      );
      if (idx === -1) {
        throw new Error(
          `Missing inline child "${id}" in parent "${parentId}" on unwrap_inline`
        );
      }
      const targetRun = stream.runs[idx];
      if (targetRun.kind !== 'inline') return [];
      const innerRuns = toRuns(targetRun.node.children).runs;
      const nextRuns = [
        ...stream.runs.slice(0, idx),
        ...innerRuns,
        ...stream.runs.slice(idx + 1),
      ];
      return [
        spliceChildrenStep(
          parentLoc.path,
          parentLoc.root,
          parentLoc.node.children,
          fromRuns(nextRuns, stream.emptyLeafMarks)
        ),
      ];
    }

    case 'create_root': {
      const root = assertSafeKey(step.root, 'root');
      if (root === 'main') {
        throw new Error('Cannot create primary root "main"');
      }
      if (doc.roots && Object.hasOwn(doc.roots, root)) {
        throw new Error(`Root "${root}" already exists`);
      }
      return [{ kind: 'rootOp', next: [], op: 'create', root }];
    }

    case 'delete_root': {
      const root = assertDeletableRootKey(step.root, 'root');
      if (root === 'main') {
        throw new Error('Cannot delete primary root "main"');
      }
      if (!doc.roots || !Object.hasOwn(doc.roots, root)) {
        throw new Error(`Missing v4 root "${root}"`);
      }
      return [
        {
          kind: 'rootOp',
          op: 'delete',
          prev: cloneValue(doc.roots[root]),
          root,
        },
      ];
    }

    case 'patch_record': {
      return lowerPatchRecordStep(doc, step);
    }

    default: {
      throw new Error(
        `Unsupported v4 step op "${String((step as { op?: unknown }).op)}"`
      );
    }
  }
}

function lowerV4StepsInternal(
  baseDoc: DocumentValue,
  v4Steps: ReadonlyArray<Record<string, unknown>>,
  onLower?: (op: V4Step, step: Step) => void
): { readonly document: DocumentValue; readonly steps: Step[] } {
  let curDoc: DocumentValue = cloneValue(baseDoc);
  assertUniqueDocumentIds(curDoc);
  const out: Step[] = [];

  for (const raw of v4Steps) {
    const op = raw as V4Step;
    const lowered = lowerOneV4Step(curDoc, op);
    if (lowered.length > 0) {
      curDoc = applyStepsToValue(curDoc, lowered);
      if (onLower) for (const step of lowered) onLower(op, step);
      out.push(...lowered);
    }
  }
  return { document: curDoc, steps: out };
}

// Text operations replace the entire run list. Map through the operation's
// original offset before resolving the new leaf, including mark boundaries.
function mapPendingStep(
  selection: Selection,
  op: V4Step,
  step: Step,
  inward: boolean
): Selection | null {
  if (
    !isRange(selection) ||
    step.kind !== 'spliceChildren' ||
    (op.op !== 'insert_text' &&
      op.op !== 'delete_text' &&
      op.op !== 'format_text')
  ) {
    return mapSelection(selection, step, -1);
  }

  if ((selectionRoot(selection) ?? 'main') !== (step.root ?? 'main')) {
    return selection;
  }
  const width = (node: Descendant) => (isTextNode(node) ? node.text.length : 1);
  const map = (point: Point, forward: boolean): Point | null => {
    if (!pathEquals(point.path.slice(0, -1), step.path)) return point;
    const index = point.path.at(-1) ?? 0;
    let { offset } = point;
    for (let i = 0; i < index; i++) offset += width(step.removed[i]);
    if (
      op.op === 'insert_text' &&
      (offset > op.offset || (forward && offset === op.offset))
    ) {
      offset += op.text.length;
    } else if (op.op === 'delete_text' && offset > op.offset) {
      offset = Math.max(op.offset, offset - op.length);
    }
    for (const [i, node] of step.insert.entries()) {
      const length = width(node);
      if (
        isTextNode(node) &&
        (offset < length ||
          (offset === length && (!forward || !isTextNode(step.insert[i + 1]))))
      ) {
        return { ...point, offset, path: [...step.path, i] };
      }
      offset -= length;
    }
    return null;
  };
  const backward = rangeIsBackward(selection);
  const expanded = inward && !rangeIsCollapsed(selection);
  const anchor = map(selection.anchor, expanded && !backward);
  const focus = map(selection.focus, expanded && backward);
  return anchor && focus ? { ...selection, anchor, focus } : null;
}

export function replayPendingV4(
  base: DocumentValue,
  changes: readonly V4ChangeJson[] = [],
  steps: readonly V4Step[] = []
) {
  const mappings: Array<{ op: V4Step; step: Step }> = [];
  let document = base;
  const replay = (ops: readonly V4Step[]) => {
    if (!ops.length) return;
    ({ document } = lowerV4StepsInternal(document, ops, (op, step) =>
      mappings.push({ op, step })
    ));
  };
  for (const change of changes) {
    replay(change.steps ?? []);
    if (change.records) {
      document = applyV4ChangeJsonToDocument(document, {
        ...change,
        steps: [],
      });
    }
  }
  replay(steps);
  return {
    document,
    map: (selection: Selection | null, inward: boolean) => {
      let current = selection;
      for (const { op, step } of mappings) {
        if (!current) break;
        current = mapPendingStep(current, op, step, inward);
      }
      return current;
    },
  };
}

/**
 * Single run-based v4 -> vNext lowering engine.
 * Lowers all 14 real v4 ops accurately against `baseDoc` into canonical vNext Steps.
 */
export function migrateSyncLogV54ToVNext(
  v4Steps: ReadonlyArray<Record<string, unknown>>,
  baseDoc?: DocumentValue
): Step[] {
  if (!baseDoc) {
    throw new Error(
      'migrateSyncLogV54ToVNext requires baseDoc to resolve v4 node IDs accurately'
    );
  }
  return lowerV4StepsInternal(baseDoc, v4Steps).steps;
}

/**
 * Replays serialized v4 document-change steps accurately by lowering them
 * through the single v4 -> vNext lowering engine in a single pass.
 */
export function applyV4StepsToDocument(
  doc: DocumentValue,
  steps: readonly V4Step[]
): DocumentValue {
  return lowerV4StepsInternal(doc, steps).document;
}

/** Lowers a full serialized v4 ChangeJson (steps + record envelope patches) to vNext Steps and the next document. */
export function lowerV4ChangeJson(
  doc: DocumentValue,
  change: V4ChangeJson
): { readonly document: DocumentValue; readonly steps: Step[] } {
  const stepResult = lowerV4StepsInternal(doc, change.steps ?? []);
  let curDoc = stepResult.document;
  const allSteps: Step[] = [...stepResult.steps];
  if (!change.records) return { document: curDoc, steps: allSteps };

  const extraSteps: V4Step[] = [];
  const rawRecordOps: Step[] = [];
  for (const [recordSet, ops] of Object.entries(change.records)) {
    assertSafeKey(recordSet, 'change.records recordSet');
    const isDirectRecordSet =
      recordSet === RECORD_META_SET ||
      recordSet === SHARED_STATE_SET ||
      recordSet.startsWith('authored-');
    if (ops.put) {
      for (const [id, record] of Object.entries(ops.put)) {
        assertSafeKey(id, 'change.records put id');
        if (isDirectRecordSet) {
          const prev =
            curDoc.records && Object.hasOwn(curDoc.records, recordSet)
              ? curDoc.records[recordSet][id]
              : undefined;
          rawRecordOps.push({
            collection: recordSet,
            id,
            kind: 'recordOp',
            next: cloneValue(record),
            prev: cloneValue(prev),
          });
        } else {
          extraSteps.push({
            action: 'put',
            id,
            op: 'patch_record',
            record,
            recordSet,
            writeId: 'v4-lowering',
          });
        }
      }
    }
    if (ops.patch) {
      for (const [id, delta] of Object.entries(ops.patch)) {
        assertSafeKey(id, 'change.records patch id');
        if (isDirectRecordSet) {
          const prev =
            curDoc.records && Object.hasOwn(curDoc.records, recordSet)
              ? curDoc.records[recordSet][id]
              : undefined;
          if (isPlainObject(prev)) {
            const nextRec = applyPropDelta(prev, delta, {
              allowReservedNodeKeys: true,
              keepEmptySet: true,
            });
            rawRecordOps.push({
              collection: recordSet,
              id,
              kind: 'recordOp',
              next: nextRec,
              prev: cloneValue(prev),
            });
          }
        } else {
          extraSteps.push({
            action: 'patch',
            delta,
            id,
            op: 'patch_record',
            recordSet,
            writeId: 'v4-lowering',
          });
        }
      }
    }
    if (ops.drop) {
      for (const id of ops.drop) {
        assertSafeKey(id, 'change.records drop id');
        if (isDirectRecordSet) {
          const prev =
            curDoc.records && Object.hasOwn(curDoc.records, recordSet)
              ? curDoc.records[recordSet][id]
              : undefined;
          if (prev !== undefined) {
            rawRecordOps.push({
              collection: recordSet,
              id,
              kind: 'recordOp',
              next: undefined,
              prev: cloneValue(prev),
            });
          }
        } else {
          extraSteps.push({
            action: 'drop',
            id,
            op: 'patch_record',
            recordSet,
            writeId: 'v4-lowering',
          });
        }
      }
    }
  }
  if (rawRecordOps.length > 0) {
    curDoc = applyStepsToValue(curDoc, rawRecordOps);
    allSteps.push(...rawRecordOps);
  }
  if (extraSteps.length > 0) {
    const extraResult = lowerV4StepsInternal(curDoc, extraSteps);
    curDoc = extraResult.document;
    allSteps.push(...extraResult.steps);
  }
  return { document: curDoc, steps: allSteps };
}

/** Replays a full serialized v4 ChangeJson (steps + record envelope patches). */
export function applyV4ChangeJsonToDocument(
  doc: DocumentValue,
  change: V4ChangeJson
): DocumentValue {
  return lowerV4ChangeJson(doc, change).document;
}

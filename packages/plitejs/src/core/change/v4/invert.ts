import { getDefined } from '../../../internal/get-defined';
import { readNamedRootChildren } from '../../../internal/root-location';
import { getValueRecords } from '../../record-store';
import { DocumentIndex, rootIndexOf } from '../document-index';
import { cloneJson, jsonEqual, type JsonRecord } from '../json';
import { lazyRootOf } from '../lazy-root';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  nodeProps,
} from '../tokens';
import {
  applyV4StepToState,
  createMutableV4State,
  elementStreamLength,
  indexSubtree,
  isTextBearingElement,
  type MutableV4State,
  toV4TextStream,
} from './apply';
import { getValueIdLookup, type ValueIdLookup } from './lower';
import { invertV4RecordSteps } from './record-steps';
import {
  invertPropDelta,
  isEmptyPropDelta,
  type V4Place,
  type V4RecordStep,
  type V4Step,
} from './types';

const inlineOffsetInParent = (
  parent: JsonElementNode,
  childId: string
): number => {
  const stream = toV4TextStream(parent.children);
  const index = stream.units.findIndex(
    (unit) => unit.kind === 'inline' && unit.node.id === childId
  );

  if (index === -1) {
    throw new Error(`Missing inline child "${childId}" in parent.`);
  }

  return index;
};

const placeOfLocated = (state: MutableV4State, id: string): V4Place => {
  const loc = state.idMap.get(id);

  if (!loc) {
    throw new Error(`Missing element "${id}" while inverting v4 step.`);
  }
  if (loc.parent === null) {
    return { index: loc.index, root: loc.root };
  }
  if (isTextBearingElement(loc.parent)) {
    return {
      id: loc.parent.id as string,
      offset: inlineOffsetInParent(loc.parent, id),
    };
  }

  return { id: loc.parent.id as string, index: loc.index };
};

const invertOneStep = (state: MutableV4State, step: V4Step): V4Step[] => {
  switch (step.op) {
    case 'insert_text': {
      if (step.text.length === 0) return [];

      const loc = state.idMap.get(step.target);
      const only =
        loc && loc.node.children.length === 1 ? loc.node.children[0] : null;
      const emptyLeafMarks =
        only && !isElementNode(only) && only.text.length === 0
          ? (() => {
              const { text: _t, ...rest } = only;

              return rest as JsonRecord;
            })()
          : null;

      return [
        {
          length: step.text.length,
          offset: step.offset,
          op: 'delete_text',
          target: step.target,
        },
        ...(emptyLeafMarks && Object.keys(emptyLeafMarks).length > 0
          ? [
              {
                length: 0,
                offset: 0,
                op: 'format_text' as const,
                set: cloneJson(emptyLeafMarks),
                target: step.target,
              },
            ]
          : []),
      ];
    }

    case 'delete_text': {
      const loc = state.idMap.get(step.target);

      if (!loc) {
        throw new Error(`Missing v4 delete_text target "${step.target}".`);
      }

      const end = step.offset + step.length;
      const restoreSteps: V4Step[] = [];
      let cursor = 0;

      for (const child of loc.node.children) {
        if (cursor >= end) break;
        if (isElementNode(child)) {
          if (cursor >= step.offset) {
            restoreSteps.push({
              node: cloneJson(child),
              op: 'insert_node',
              to: { id: step.target, offset: cursor },
            });
          }
          cursor += 1;
        } else {
          const runEnd = cursor + child.text.length;

          if (runEnd > step.offset && cursor < end) {
            const sliceStart = Math.max(0, step.offset - cursor);
            const sliceEnd = Math.min(child.text.length, end - cursor);
            const text = child.text.slice(sliceStart, sliceEnd);

            if (text.length > 0) {
              const { text: _t, ...marks } = child;

              restoreSteps.push({
                ...(Object.keys(marks).length > 0
                  ? { marks: cloneJson(marks) }
                  : {}),
                offset: cursor + sliceStart,
                op: 'insert_text',
                target: step.target,
                text,
              });
            }
          }
          cursor = runEnd;
        }
      }

      return restoreSteps;
    }

    case 'format_text': {
      const loc = state.idMap.get(step.target);

      if (!loc) {
        throw new Error(`Missing v4 format_text target "${step.target}".`);
      }

      if (step.length === 0) {
        let emptyLeafMarks: JsonRecord | null = null;
        let cursor = 0;

        for (const child of loc.node.children) {
          if (!isElementNode(child) && child.text.length === 0) {
            if (cursor === step.offset) {
              const { text: _t, ...rest } = child;

              emptyLeafMarks = rest;
              break;
            }
            continue;
          }
          cursor += isElementNode(child) ? 1 : child.text.length;
        }
        if (emptyLeafMarks === null) return [];

        const inv = invertPropDelta(emptyLeafMarks, step);

        return isEmptyPropDelta(inv)
          ? []
          : [
              {
                ...inv,
                length: 0,
                offset: step.offset,
                op: 'format_text',
                target: step.target,
              },
            ];
      }

      const end = step.offset + step.length;
      const inverseSteps: V4Step[] = [];
      let cursor = 0;

      for (const child of loc.node.children) {
        if (cursor >= end) break;
        if (isElementNode(child)) {
          cursor += 1;
          continue;
        }
        const runEnd = cursor + child.text.length;

        if (runEnd > step.offset && cursor < end) {
          const from = Math.max(cursor, step.offset);
          const to = Math.min(runEnd, end);

          if (to > from) {
            const { text: _t, ...marks } = child;
            const inv = invertPropDelta(marks, step);

            if (!isEmptyPropDelta(inv)) {
              const prev = inverseSteps.at(-1);

              if (
                prev &&
                prev.op === 'format_text' &&
                prev.offset + prev.length === from &&
                jsonEqual(
                  {
                    add: prev.add,
                    remove: prev.remove,
                    set: prev.set,
                    unset: prev.unset,
                  },
                  {
                    add: inv.add,
                    remove: inv.remove,
                    set: inv.set,
                    unset: inv.unset,
                  }
                )
              ) {
                inverseSteps[inverseSteps.length - 1] = {
                  ...prev,
                  length: prev.length + (to - from),
                };
              } else {
                inverseSteps.push({
                  ...inv,
                  length: to - from,
                  offset: from,
                  op: 'format_text',
                  target: step.target,
                });
              }
            }
          }
        }
        cursor = runEnd;
      }

      return inverseSteps;
    }

    case 'insert_node': {
      if (typeof step.node.id !== 'string' || step.node.id.length === 0) {
        throw new Error(
          'Cannot invert v4 insert_node without a non-empty node id.'
        );
      }

      return [{ id: step.node.id, op: 'remove_node' }];
    }

    case 'remove_node': {
      const loc = state.idMap.get(step.id);

      if (!loc) {
        throw new Error(`Missing v4 remove_node target "${step.id}".`);
      }

      return [
        {
          node: cloneJson(loc.node),
          op: 'insert_node',
          to: placeOfLocated(state, step.id),
        },
      ];
    }

    case 'move_node': {
      const oldPlace = placeOfLocated(state, step.id);

      return [{ id: step.id, op: 'move_node', to: oldPlace }];
    }

    case 'split_node': {
      if (step.id.length === 0 || step.newId.length === 0) {
        throw new Error(
          'Cannot invert v4 split_node without non-empty id and newId.'
        );
      }

      return [{ op: 'join_nodes', source: step.newId, target: step.id }];
    }

    case 'join_nodes': {
      const targetLoc = state.idMap.get(step.target);
      const sourceLoc = state.idMap.get(step.source);

      if (!targetLoc || !sourceLoc) {
        throw new Error(
          `Missing v4 join_nodes target "${step.target}" or source "${step.source}".`
        );
      }

      const at = isTextBearingElement(targetLoc.node)
        ? elementStreamLength(targetLoc.node)
        : targetLoc.node.children.length;
      const sourceProps = nodeProps(sourceLoc.node);
      const targetProps = nodeProps(targetLoc.node);
      const propsDiff: JsonRecord = {};

      for (const [key, value] of Object.entries(sourceProps)) {
        if (key === 'id') continue;
        if (!jsonEqual(targetProps[key], value)) {
          propsDiff[key] = cloneJson(value);
        }
      }

      const steps: V4Step[] = [
        {
          at,
          id: step.target,
          newId: step.source,
          op: 'split_node',
          ...(Object.keys(propsDiff).length > 0 ? { props: propsDiff } : {}),
        },
      ];
      const extraKeysOnTarget = Object.keys(targetProps).filter(
        (key) => key !== 'id' && !Object.hasOwn(sourceProps, key)
      );

      if (extraKeysOnTarget.length > 0) {
        steps.push({
          id: step.source,
          op: 'set_props',
          unset: extraKeysOnTarget.sort(),
        });
      }

      return steps;
    }

    case 'set_props': {
      const loc = state.idMap.get(step.id);

      if (!loc) {
        throw new Error(`Missing v4 set_props target "${step.id}".`);
      }

      const inv = invertPropDelta(nodeProps(loc.node), step);

      return isEmptyPropDelta(inv)
        ? []
        : [{ ...inv, id: step.id, op: 'set_props' }];
    }

    case 'wrap_inline': {
      if (typeof step.node.id !== 'string' || step.node.id.length === 0) {
        throw new Error(
          'Cannot invert v4 wrap_inline without a non-empty node id.'
        );
      }

      return [
        {
          id: step.node.id,
          op: 'unwrap_inline',
          parent: step.target,
        },
      ];
    }

    case 'unwrap_inline': {
      const loc = state.idMap.get(step.id);
      const parentLoc = state.idMap.get(step.parent);

      if (!loc || !parentLoc) {
        throw new Error(
          `Missing v4 unwrap_inline "${step.id}" or parent "${step.parent}".`
        );
      }

      const offset = inlineOffsetInParent(parentLoc.node, step.id);
      const length = elementStreamLength(loc.node);
      const shell: JsonElementNode = {
        ...cloneJson(nodeProps(loc.node)),
        children: [],
      };

      return [
        {
          length,
          node: shell,
          offset,
          op: 'wrap_inline',
          target: step.parent,
        },
      ];
    }

    case 'create_root': {
      return [{ op: 'delete_root', root: step.root }];
    }

    case 'delete_root': {
      const nodes = readNamedRootChildren(state.roots, step.root);

      if (!nodes) {
        throw new Error(`Missing v4 delete_root "${step.root}".`);
      }

      const steps: V4Step[] = [{ op: 'create_root', root: step.root }];

      nodes.forEach((node, index) => {
        if (!isElementNode(node)) {
          throw new Error(
            `Cannot invert delete_root "${step.root}" containing non-element top-level node.`
          );
        }
        steps.push({
          node: cloneJson(node),
          op: 'insert_node',
          to: { index, root: step.root },
        });
      });

      return steps;
    }

    case 'patch_record': {
      return [];
    }
  }
  return [];
};

const indexForRoot = (value: JsonEditorValue, root: string): DocumentIndex => {
  if (root === 'main') {
    return lazyRootOf(value, 'children') ?? rootIndexOf(value, 'children');
  }

  const { roots } = value;

  if (!roots || !Object.hasOwn(roots, root)) {
    return DocumentIndex.fromValue([]);
  }

  return lazyRootOf(roots, root) ?? rootIndexOf(roots, root);
};

const isContextFreeStep = (step: V4Step): boolean =>
  (step.op === 'insert_text' && step.offset > 0) ||
  (step.op === 'insert_node' &&
    typeof step.node.id === 'string' &&
    step.node.id.length > 0) ||
  (step.op === 'split_node' && step.id.length > 0 && step.newId.length > 0) ||
  (step.op === 'wrap_inline' &&
    typeof step.node.id === 'string' &&
    step.node.id.length > 0) ||
  step.op === 'create_root';

const invertContextFreeStep = (step: V4Step): V4Step[] => {
  switch (step.op) {
    case 'insert_text': {
      return step.text.length === 0
        ? []
        : [
            {
              length: step.text.length,
              offset: step.offset,
              op: 'delete_text',
              target: step.target,
            },
          ];
    }
    case 'insert_node': {
      if (typeof step.node.id !== 'string' || step.node.id.length === 0) {
        throw new Error(
          'Cannot invert v4 insert_node without a non-empty node id.'
        );
      }

      return [{ id: step.node.id, op: 'remove_node' }];
    }
    case 'split_node': {
      if (step.id.length === 0 || step.newId.length === 0) {
        throw new Error(
          'Cannot invert v4 split_node without non-empty id and newId.'
        );
      }

      return [{ op: 'join_nodes', source: step.newId, target: step.id }];
    }
    case 'wrap_inline': {
      if (typeof step.node.id !== 'string' || step.node.id.length === 0) {
        throw new Error(
          'Cannot invert v4 wrap_inline without a non-empty node id.'
        );
      }

      return [
        {
          id: step.node.id,
          op: 'unwrap_inline',
          parent: step.target,
        },
      ];
    }
    case 'create_root': {
      return [{ op: 'delete_root', root: step.root }];
    }
    default: {
      return [];
    }
  }
};

const referencedIdsOfStep = (step: V4Step): readonly string[] => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text':
    case 'wrap_inline': {
      return [step.target];
    }
    case 'insert_node': {
      return 'id' in step.to ? [step.to.id] : [];
    }
    case 'remove_node':
    case 'split_node':
    case 'set_props': {
      return [step.id];
    }
    case 'move_node': {
      return 'id' in step.to ? [step.id, step.to.id] : [step.id];
    }
    case 'join_nodes': {
      return [step.target, step.source];
    }
    case 'unwrap_inline': {
      return [step.id, step.parent];
    }
    case 'create_root':
    case 'delete_root':
    case 'patch_record': {
      return [];
    }
  }
  return [];
};

const invertV4StepsSparsely = (
  before: JsonEditorValue,
  steps: readonly V4Step[],
  explicitLookup?: ValueIdLookup
): readonly V4Step[] | null => {
  if (steps.every(isContextFreeStep)) {
    const result: V4Step[] = [];

    for (let i = steps.length - 1; i >= 0; i -= 1) {
      result.push(...invertContextFreeStep(getDefined(steps[i])));
    }

    return result;
  }

  if (steps.some((step) => step.op === 'delete_root')) return null;

  const valueLookup = getValueIdLookup(before);
  const lookup: ValueIdLookup | undefined =
    explicitLookup && valueLookup
      ? (id) => explicitLookup(id) ?? valueLookup(id)
      : (explicitLookup ?? valueLookup);

  if (!lookup) return null;

  const baseRecords = getValueRecords(before);
  const state: MutableV4State = {
    children: [],
    dirtyRoots: new Set(['main']),
    idMap: new Map(),
    records: baseRecords,
    roots: {},
    rootsTopologyChanged: true,
    sourceRecords: baseRecords,
  };
  const loadedTopBlocks = new Set<string>();
  const originalTopIndex = new Map<string, number>();
  const rootShifted = new Set<string>();

  const ensureRootList = (root: string) => {
    if (root === 'main') return state.children;
    let list = readNamedRootChildren(state.roots, root);

    if (!list) {
      list = [];
      state.roots[root] = list;
      state.dirtyRoots.add(root);
    }

    return list;
  };

  const loadById = (id: string): boolean => {
    if (state.idMap.has(id)) return true;

    const loc = lookup(id);

    if (!loc || loc.path.length === 0) return false;

    const topIndex = getDefined(loc.path[0]);
    const blockKey = `${loc.root}:${topIndex}`;

    if (!loadedTopBlocks.has(blockKey)) {
      loadedTopBlocks.add(blockKey);
      const rawTopNode = indexForRoot(before, loc.root).node([topIndex]);
      const topNode = steps.length === 1 ? rawTopNode : cloneJson(rawTopNode);
      const list = ensureRootList(loc.root);
      const slot = list.length;

      list.push(topNode);
      if (isElementNode(topNode)) {
        const topId =
          typeof topNode.id === 'string' && topNode.id.length > 0
            ? topNode.id
            : null;

        if (topId) {
          originalTopIndex.set(topId, topIndex);
          state.idMap.set(topId, {
            index: slot,
            node: topNode,
            parent: null,
            parentId: null,
            root: loc.root,
          });
        }
        indexSubtree(state.idMap, loc.root, topNode, topNode.children, topId);
      }
    }

    return state.idMap.has(id);
  };

  type TopShift = { at: number; delta: number };
  const topShiftsByRoot = new Map<string, TopShift[]>();
  const resolveCurrentTopIndex = (root: string, origIdx: number): number => {
    const shifts = topShiftsByRoot.get(root);

    if (!shifts) return origIdx;

    let cur = origIdx;

    for (const shift of shifts) {
      if (shift.delta < 0) {
        if (shift.at < cur) cur += shift.delta;
      } else if (shift.at <= cur) {
        cur += shift.delta;
      }
    }

    return cur;
  };
  const recordTopShift = (root: string, at: number, delta: number): boolean => {
    let shifts = topShiftsByRoot.get(root);

    if (!shifts) {
      shifts = [{ at, delta }];
      topShiftsByRoot.set(root, shifts);
      return true;
    }

    const last = shifts.at(-1);

    if (last && last.at === at && last.delta < 0 && delta < 0) {
      last.delta += delta;
      return true;
    }
    if (shifts.length >= 64) {
      rootShifted.add(root);
      return false;
    }
    shifts.push({ at, delta });
    return true;
  };

  const perStepInverses: V4Step[][] = [];

  if (steps.length > 1) {
    const initialBlocks: Array<{ root: string; topIndex: number; id: string }> =
      [];
    const seenKeys = new Set<string>();

    for (const step of steps) {
      for (const id of referencedIdsOfStep(step)) {
        const loc = lookup(id);

        if (!loc || loc.path.length === 0) continue;
        const topIndex = getDefined(loc.path[0]);
        const key = `${loc.root}:${topIndex}`;

        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          initialBlocks.push({ id, root: loc.root, topIndex });
        }
      }
    }
    initialBlocks.sort((left, right) =>
      left.root === right.root
        ? left.topIndex - right.topIndex
        : left.root.localeCompare(right.root)
    );
    for (const block of initialBlocks) {
      loadById(block.id);
    }
  }

  try {
    for (const step of steps) {
      for (const id of referencedIdsOfStep(step)) {
        if (!loadById(id)) return null;
      }

      let inverse: V4Step[];

      if (step.op === 'remove_node' || step.op === 'move_node') {
        const loc = state.idMap.get(step.id);

        if (!loc) return null;
        if (loc.parent === null) {
          if (rootShifted.has(loc.root)) return null;
          const origIdx = originalTopIndex.get(step.id);

          if (origIdx === undefined) return null;
          const curIdx = resolveCurrentTopIndex(loc.root, origIdx);
          inverse =
            step.op === 'remove_node'
              ? [
                  {
                    node: cloneJson(loc.node),
                    op: 'insert_node',
                    to: { index: curIdx, root: loc.root },
                  },
                ]
              : [
                  {
                    id: step.id,
                    op: 'move_node',
                    to: { index: curIdx, root: loc.root },
                  },
                ];
        } else {
          inverse = invertOneStep(state, step);
        }
      } else {
        inverse = invertOneStep(state, step);
      }

      perStepInverses.push(inverse);

      if (steps.length === 1) break;

      if (step.op === 'insert_node' && 'root' in step.to) {
        rootShifted.add(step.to.root);
        const list = ensureRootList(step.to.root);

        applyV4StepToState(state, {
          ...step,
          to: {
            index: Math.min(step.to.index, list.length),
            root: step.to.root,
          },
        });
      } else if (step.op === 'move_node' && 'root' in step.to) {
        const srcLoc = state.idMap.get(step.id);

        if (srcLoc?.parent === null) rootShifted.add(srcLoc.root);
        rootShifted.add(step.to.root);
        const list = ensureRootList(step.to.root);
        const sameRoot =
          srcLoc?.parent === null && srcLoc.root === step.to.root;
        const maxIndex = sameRoot ? Math.max(0, list.length - 1) : list.length;

        applyV4StepToState(state, {
          ...step,
          to: {
            index: Math.min(step.to.index, maxIndex),
            root: step.to.root,
          },
        });
      } else {
        if (step.op === 'remove_node') {
          const loc = state.idMap.get(step.id);

          if (loc?.parent === null) {
            const origIdx = originalTopIndex.get(step.id);

            if (origIdx === undefined || rootShifted.has(loc.root)) {
              rootShifted.add(loc.root);
            } else {
              recordTopShift(
                loc.root,
                resolveCurrentTopIndex(loc.root, origIdx),
                -1
              );
            }
          }
        } else if (step.op === 'move_node') {
          const loc = state.idMap.get(step.id);

          if (loc?.parent === null) rootShifted.add(loc.root);
        } else if (step.op === 'split_node') {
          const loc = state.idMap.get(step.id);

          if (loc?.parent === null) rootShifted.add(loc.root);
        } else if (step.op === 'join_nodes') {
          const loc = state.idMap.get(step.source);

          if (loc?.parent === null) rootShifted.add(loc.root);
        }
        applyV4StepToState(state, step);
      }
    }
  } catch {
    return null;
  }

  return flattenInverses(steps, perStepInverses);
};

const subtreeContainsId = (
  node: JsonElementNode,
  targetId: string
): boolean => {
  if (node.id === targetId) return true;

  for (const child of node.children) {
    if (isElementNode(child) && subtreeContainsId(child, targetId)) return true;
  }

  return false;
};

const flattenInverses = (
  steps: readonly V4Step[],
  perStepInverses: ReadonlyArray<readonly V4Step[]>
): V4Step[] => {
  const result: V4Step[] = [];
  let i = perStepInverses.length - 1;

  while (i >= 0) {
    if (i > 0) {
      const curFwd = getDefined(steps[i]);
      const prevFwd = getDefined(steps[i - 1]);
      const curInv = getDefined(perStepInverses[i]);
      const prevInv = getDefined(perStepInverses[i - 1]);
      const curInvStep = curInv[0];
      const prevInvStep = prevInv[0];

      if (
        curFwd.op === 'insert_node' &&
        prevFwd.op === 'remove_node' &&
        'index' in curFwd.to &&
        curInv.length === 1 &&
        prevInv.length === 1 &&
        curInvStep?.op === 'remove_node' &&
        prevInvStep?.op === 'insert_node' &&
        jsonEqual(curFwd.to, prevInvStep.to) &&
        !subtreeContainsId(prevInvStep.node, curInvStep.id) &&
        !(
          typeof prevInvStep.node.id === 'string' &&
          subtreeContainsId(curFwd.node, prevInvStep.node.id)
        )
      ) {
        result.push(prevInvStep, curInvStep);
        i -= 2;
        continue;
      }
      if (
        prevFwd.op === 'insert_node' &&
        curFwd.op === 'remove_node' &&
        'index' in prevFwd.to &&
        curInv.length === 1 &&
        prevInv.length === 1 &&
        prevInvStep?.op === 'remove_node' &&
        curInvStep?.op === 'insert_node' &&
        'index' in curInvStep.to &&
        (curInvStep.to.index === prevFwd.to.index + 1 ||
          curInvStep.to.index === prevFwd.to.index - 1) &&
        (('root' in prevFwd.to &&
          'root' in curInvStep.to &&
          prevFwd.to.root === curInvStep.to.root) ||
          ('id' in prevFwd.to &&
            'id' in curInvStep.to &&
            prevFwd.to.id === curInvStep.to.id)) &&
        !subtreeContainsId(curInvStep.node, prevInvStep.id) &&
        !(
          typeof curInvStep.node.id === 'string' &&
          subtreeContainsId(prevFwd.node, curInvStep.node.id)
        )
      ) {
        const to =
          curInvStep.to.index === prevFwd.to.index + 1
            ? prevFwd.to
            : curInvStep.to;

        result.push({ ...curInvStep, to }, prevInvStep);
        i -= 2;
        continue;
      }
      if (curFwd.op === 'move_node' && 'id' in curFwd.to) {
        const wrapperId = curFwd.to.id;
        let wrapStart = i;

        while (wrapStart > 0) {
          const candidate = getDefined(steps[wrapStart]);

          if (
            candidate.op === 'move_node' &&
            'id' in candidate.to &&
            candidate.to.id === wrapperId
          ) {
            wrapStart -= 1;
            continue;
          }
          break;
        }

        const insertFwd = getDefined(steps[wrapStart]);
        const insertInv = getDefined(perStepInverses[wrapStart]);
        const insertInvStep = insertInv[0];

        if (
          wrapStart < i &&
          insertFwd.op === 'insert_node' &&
          'index' in insertFwd.to &&
          insertFwd.node.id === wrapperId &&
          insertInv.length === 1 &&
          insertInvStep?.op === 'remove_node' &&
          insertInvStep.id === wrapperId
        ) {
          const wrapperTo = insertFwd.to;
          const shiftedMoves: V4Step[] = [];
          let validWrapInverse = true;

          for (
            let stepIdx = i, moved = 0;
            stepIdx > wrapStart;
            stepIdx -= 1, moved += 1
          ) {
            const moveInv = getDefined(perStepInverses[stepIdx]);
            const moveInvStep = moveInv[0];

            if (
              moveInv.length !== 1 ||
              moveInvStep?.op !== 'move_node' ||
              !('index' in moveInvStep.to) ||
              moveInvStep.id === wrapperId ||
              !(
                ('root' in wrapperTo &&
                  'root' in moveInvStep.to &&
                  wrapperTo.root === moveInvStep.to.root) ||
                ('id' in wrapperTo &&
                  'id' in moveInvStep.to &&
                  wrapperTo.id === moveInvStep.to.id)
              ) ||
              moveInvStep.to.index < wrapperTo.index + 1 ||
              moveInvStep.to.index > wrapperTo.index + 1 + moved
            ) {
              validWrapInverse = false;
              break;
            }

            shiftedMoves.push({
              ...moveInvStep,
              to:
                'root' in moveInvStep.to
                  ? {
                      index: moveInvStep.to.index - 1,
                      root: moveInvStep.to.root,
                    }
                  : {
                      id: moveInvStep.to.id,
                      index: moveInvStep.to.index - 1,
                    },
            });
          }

          if (validWrapInverse) {
            result.push(...shiftedMoves, insertInvStep);
            i = wrapStart - 1;
            continue;
          }
        }
      }
    }

    result.push(...getDefined(perStepInverses[i]));
    i -= 1;
  }

  return result;
};

export { invertV4RecordSteps };

/**
 * Invert V4 steps using only the O(1) sparse path (without reading the whole
 * document). Returns `null` if any step requires full mutable state.
 */
export const invertV4StepsIfSparse = (
  before: JsonEditorValue,
  steps: readonly V4Step[],
  options?: Readonly<{
    lookup?: ValueIdLookup;
    mintWriteId?: () => string;
  }>
): readonly V4Step[] | null => {
  if (steps.length === 0) return [];

  const recordSteps: V4RecordStep[] = [];
  const docSteps: V4Step[] = [];

  for (const step of steps) {
    if (step.op === 'patch_record') recordSteps.push(step);
    else docSteps.push(step);
  }

  const sparse =
    docSteps.length === 0
      ? []
      : invertV4StepsSparsely(before, docSteps, options?.lookup);

  if (sparse === null) return null;

  const invertedRegisters = invertV4RecordSteps(
    getValueRecords(before),
    recordSteps,
    options?.mintWriteId
  );

  if (docSteps.length === 0) return invertedRegisters;

  return invertedRegisters.length > 0
    ? [...sparse, ...invertedRegisters]
    : sparse;
};

export const invertV4Steps = (
  before: JsonEditorValue,
  steps: readonly V4Step[],
  options?: Readonly<{
    lookup?: ValueIdLookup;
    mintWriteId?: () => string;
  }>
): readonly V4Step[] => {
  if (steps.length === 0) return [];

  const recordSteps: V4RecordStep[] = [];
  const docSteps: V4Step[] = [];

  for (const step of steps) {
    if (step.op === 'patch_record') recordSteps.push(step);
    else docSteps.push(step);
  }

  const invertedRegisters = invertV4RecordSteps(
    getValueRecords(before),
    recordSteps,
    options?.mintWriteId
  );

  if (docSteps.length === 0) return invertedRegisters;

  const sparse = invertV4StepsSparsely(before, docSteps, options?.lookup);

  if (sparse !== null) {
    return invertedRegisters.length > 0
      ? [...sparse, ...invertedRegisters]
      : sparse;
  }

  const state = createMutableV4State(before);
  const perStepInverses: V4Step[][] = [];

  for (const step of docSteps) {
    const inverse = invertOneStep(state, step);

    applyV4StepToState(state, step);
    perStepInverses.push(inverse);
  }

  const invertedDoc = flattenInverses(docSteps, perStepInverses);

  return invertedRegisters.length > 0
    ? [...invertedDoc, ...invertedRegisters]
    : invertedDoc;
};

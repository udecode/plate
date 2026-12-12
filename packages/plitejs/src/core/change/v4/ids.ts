import { cloneJson } from '../json';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../tokens';
import type { V4Place, V4Step } from './types';

export const collectElementIds = (
  nodes: readonly JsonNode[],
  into = new Set<string>()
): Set<string> => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id === 'string' && node.id.length > 0) into.add(node.id);
    collectElementIds(node.children, into);
  }

  return into;
};

export const collectAllValueElementIds = (
  value: JsonEditorValue,
  into = new Set<string>()
): Set<string> => {
  collectElementIds(value.children, into);
  if (value.roots) {
    for (const nodes of Object.values(value.roots)) {
      collectElementIds(nodes, into);
    }
  }

  return into;
};

const remapElementNodeIds = (
  node: JsonElementNode,
  idMap: ReadonlyMap<string, string>
): JsonElementNode => {
  let changed = false;
  const nextId =
    typeof node.id === 'string' && idMap.has(node.id)
      ? idMap.get(node.id)
      : node.id;

  if (nextId !== node.id) changed = true;

  const children: JsonNode[] = [];

  for (const child of node.children) {
    if (isElementNode(child)) {
      const mapped = remapElementNodeIds(child, idMap);

      if (mapped !== child) changed = true;
      children.push(mapped);
    } else {
      children.push(child);
    }
  }

  if (!changed) return node;

  return {
    ...cloneJson(node),
    ...(nextId !== undefined ? { id: nextId } : {}),
    children,
  };
};

const remapPlaceId = (
  place: V4Place,
  idMap: ReadonlyMap<string, string>
): V4Place => {
  if ('root' in place) return place;
  const mapped = idMap.get(place.id);

  return mapped === undefined ? place : { ...place, id: mapped };
};

const remapV4StepIds = (
  step: V4Step,
  idMap: ReadonlyMap<string, string>
): V4Step => {
  if (idMap.size === 0) return step;

  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text': {
      const target = idMap.get(step.target);

      return target === undefined ? step : { ...step, target };
    }
    case 'insert_node': {
      const node = remapElementNodeIds(step.node, idMap);
      const to = remapPlaceId(step.to, idMap);

      return node === step.node && to === step.to
        ? step
        : { ...step, node, to };
    }
    case 'remove_node':
    case 'set_props': {
      const id = idMap.get(step.id);

      return id === undefined ? step : { ...step, id };
    }
    case 'move_node': {
      const id = idMap.get(step.id) ?? step.id;
      const to = remapPlaceId(step.to, idMap);

      return id === step.id && to === step.to ? step : { ...step, id, to };
    }
    case 'split_node': {
      const id = idMap.get(step.id) ?? step.id;
      const newId = idMap.get(step.newId) ?? step.newId;

      return id === step.id && newId === step.newId
        ? step
        : { ...step, id, newId };
    }
    case 'join_nodes': {
      const source = idMap.get(step.source) ?? step.source;
      const target = idMap.get(step.target) ?? step.target;

      return source === step.source && target === step.target
        ? step
        : { ...step, source, target };
    }
    case 'wrap_inline': {
      const target = idMap.get(step.target) ?? step.target;
      const node = remapElementNodeIds(step.node, idMap);

      return target === step.target && node === step.node
        ? step
        : { ...step, node, target };
    }
    case 'unwrap_inline': {
      const id = idMap.get(step.id) ?? step.id;
      const parent = idMap.get(step.parent) ?? step.parent;

      return id === step.id && parent === step.parent
        ? step
        : { ...step, id, parent };
    }
    case 'create_root':
    case 'delete_root':
    case 'patch_record': {
      return step;
    }
    default: {
      return step;
    }
  }
};

export const remapV4StepsIds = (
  steps: readonly V4Step[],
  idMap: ReadonlyMap<string, string>
): readonly V4Step[] =>
  idMap.size === 0 ? steps : steps.map((step) => remapV4StepIds(step, idMap));

/**
 * Remint element IDs introduced by `steps` when `forceAll` is true (e.g., for
 * sync-room actor scope admission) or when an introduced ID collides with an
 * active element in `occupiedIds`. Remapping proceeds step-by-step in causal
 * order so an earlier `remove_node(X)` is never rewritten to the fresh ID of a
 * later `insert_node(X)`.
 */
const collectSubtreeDescendants = (
  nodes: readonly JsonNode[],
  descendantsById: Map<string, Set<string>>
): readonly string[] => {
  const allIds: string[] = [];

  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const childIds = collectSubtreeDescendants(node.children, descendantsById);

    if (typeof node.id === 'string' && node.id.length > 0) {
      allIds.push(node.id);
      if (childIds.length > 0) {
        let bucket = descendantsById.get(node.id);

        if (!bucket) {
          bucket = new Set();
          descendantsById.set(node.id, bucket);
        }
        for (const cid of childIds) bucket.add(cid);
      }
    }
    for (const cid of childIds) allIds.push(cid);
  }

  return allIds;
};

export const remintIntroducedV4Steps = (
  steps: readonly V4Step[],
  occupiedIds: ReadonlySet<string>,
  nextId: () => string,
  options: Readonly<{ before?: JsonEditorValue; forceAll?: boolean }> = {}
): Readonly<{
  idMap: ReadonlyMap<string, string>;
  steps: readonly V4Step[];
}> => {
  const introduced = collectIntroducedIdsOfSteps(steps);

  if (introduced.size === 0) {
    return { idMap: new Map(), steps };
  }

  const activeOccupied = new Set(occupiedIds);
  const seen = new Set(occupiedIds);
  const descendantsById = new Map<string, Set<string>>();

  if (options.before) {
    collectSubtreeDescendants(options.before.children, descendantsById);
    if (options.before.roots) {
      for (const rootNodes of Object.values(options.before.roots)) {
        if (Array.isArray(rootNodes)) {
          collectSubtreeDescendants(rootNodes, descendantsById);
        }
      }
    }
  }

  const releaseSubtree = (rootId: string) => {
    activeOccupied.delete(rootId);
    const descendants = descendantsById.get(rootId);

    if (descendants) {
      for (const descId of descendants) {
        activeOccupied.delete(descId);
      }
    }
  };

  for (const id of introduced) seen.add(id);

  const idMap = new Map<string, string>();
  const liveRemap = new Map<string, string>();
  const drawFresh = (): string => {
    for (let attempt = 0; attempt < seen.size + 16; attempt += 1) {
      const candidate = nextId();

      if (
        typeof candidate === 'string' &&
        candidate.length > 0 &&
        !seen.has(candidate)
      ) {
        seen.add(candidate);

        return candidate;
      }
    }

    throw new Error(
      'Branch merge element ID generator did not produce a fresh unique ID.'
    );
  };

  const remappedSteps: V4Step[] = [];

  for (const step of steps) {
    if (step.op === 'remove_node') {
      const remapped = remapV4StepIds(step, liveRemap);

      remappedSteps.push(remapped);
      const removedId = remapped.op === 'remove_node' ? remapped.id : step.id;

      releaseSubtree(removedId);
      liveRemap.delete(step.id);
      continue;
    }

    if (step.op === 'insert_node') {
      const to = remapPlaceId(step.to, liveRemap);
      const stepIds = new Set<string>();

      collectElementIds([step.node], stepIds);
      const stepLocalRemap = new Map<string, string>();

      for (const id of stepIds) {
        if (options.forceAll || activeOccupied.has(id)) {
          const fresh = drawFresh();

          stepLocalRemap.set(id, fresh);
          liveRemap.set(id, fresh);
          idMap.set(id, fresh);
          activeOccupied.add(fresh);
        } else {
          activeOccupied.add(id);
        }
      }

      const node = remapElementNodeIds(step.node, stepLocalRemap);

      collectSubtreeDescendants([node], descendantsById);
      remappedSteps.push(
        node === step.node && to === step.to ? step : { ...step, node, to }
      );
      continue;
    }

    if (step.op === 'split_node') {
      const id = liveRemap.get(step.id) ?? step.id;
      let { newId } = step;

      if (options.forceAll || activeOccupied.has(newId)) {
        const fresh = drawFresh();

        liveRemap.set(newId, fresh);
        idMap.set(newId, fresh);
        newId = fresh;
      }
      activeOccupied.add(newId);
      remappedSteps.push(
        id === step.id && newId === step.newId ? step : { ...step, id, newId }
      );
      continue;
    }

    if (step.op === 'wrap_inline') {
      const target = liveRemap.get(step.target) ?? step.target;
      const stepIds = new Set<string>();

      collectElementIds([step.node], stepIds);
      const stepLocalRemap = new Map<string, string>();

      for (const id of stepIds) {
        if (options.forceAll || activeOccupied.has(id)) {
          const fresh = drawFresh();

          stepLocalRemap.set(id, fresh);
          liveRemap.set(id, fresh);
          idMap.set(id, fresh);
          activeOccupied.add(fresh);
        } else {
          activeOccupied.add(id);
        }
      }

      const node = remapElementNodeIds(step.node, stepLocalRemap);

      remappedSteps.push(
        target === step.target && node === step.node
          ? step
          : { ...step, node, target }
      );
      continue;
    }

    remappedSteps.push(remapV4StepIds(step, liveRemap));
  }

  return {
    idMap,
    steps: idMap.size === 0 ? steps : remappedSteps,
  };
};

export const collectIntroducedIdsOfSteps = (
  steps: readonly V4Step[]
): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    switch (step.op) {
      case 'insert_node':
      case 'wrap_inline': {
        collectElementIds([step.node], ids);
        break;
      }
      case 'split_node': {
        ids.add(step.newId);
        break;
      }
      default: {
        break;
      }
    }
  }

  return ids;
};

export const touchedIdsOfSteps = (steps: readonly V4Step[]): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        ids.add(step.target);
        break;
      }
      case 'insert_node': {
        if ('id' in step.to) ids.add(step.to.id);
        collectElementIds([step.node], ids);
        break;
      }
      case 'remove_node':
      case 'set_props': {
        ids.add(step.id);
        break;
      }
      case 'move_node': {
        ids.add(step.id);
        if ('id' in step.to) ids.add(step.to.id);
        break;
      }
      case 'split_node': {
        ids.add(step.id);
        ids.add(step.newId);
        break;
      }
      case 'join_nodes': {
        ids.add(step.source);
        ids.add(step.target);
        break;
      }
      case 'wrap_inline': {
        ids.add(step.target);
        collectElementIds([step.node], ids);
        break;
      }
      case 'unwrap_inline': {
        ids.add(step.id);
        ids.add(step.parent);
        break;
      }
      case 'create_root':
      case 'delete_root':
      case 'patch_record': {
        break;
      }
    }
  }

  return ids;
};

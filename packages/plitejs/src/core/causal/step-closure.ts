import { readNamedRootChildren } from '../../internal/root-location';
import { canonicalJsonString } from '../canonical-digest';
import { cloneJson, jsonEqual } from '../change/json';
import { visitRootNames } from '../change/lazy-root';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../change/tokens';
import type { V4Place, V4Step } from '../change/v4/types';

const remapNodeIds = (
  node: JsonNode,
  idMap: ReadonlyMap<string, string>
): JsonNode => {
  if (!isElementNode(node)) return node;

  let changed = false;
  let nextId = node.id;

  if (typeof node.id === 'string') {
    const mapped = idMap.get(node.id);

    if (mapped !== undefined && mapped !== node.id) {
      nextId = mapped;
      changed = true;
    }
  }

  let nextChildren: JsonNode[] | null = null;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    const mappedChild = remapNodeIds(child, idMap);

    if (mappedChild !== child) {
      if (!nextChildren) nextChildren = [...node.children];
      nextChildren[i] = mappedChild;
      changed = true;
    }
  }

  if (!changed) return node;

  return {
    ...node,
    ...(nextId !== undefined ? { id: nextId } : {}),
    ...(nextChildren ? { children: nextChildren } : {}),
  };
};

const remapPlace = (
  place: V4Place,
  idMap: ReadonlyMap<string, string>
): V4Place => {
  if ('id' in place) {
    const mapped = idMap.get(place.id);

    return mapped && mapped !== place.id ? { ...place, id: mapped } : place;
  }

  return place;
};

/**
 * Rewrites element ID references across a list of `V4Step`s according to a
 * causal ancestor remint map so descendant entries stay bound to their
 * reminted elements across concurrent ID collisions.
 */
export const remapV4StepsIds = (
  steps: readonly V4Step[],
  idMap: ReadonlyMap<string, string>
): readonly V4Step[] => {
  if (idMap.size === 0 || steps.length === 0) return steps;

  const mapId = (id: string): string => idMap.get(id) ?? id;

  return steps.map((step): V4Step => {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        const target = mapId(step.target);

        return target === step.target ? step : { ...step, target };
      }
      case 'insert_node': {
        const to = remapPlace(step.to, idMap);
        const node = remapNodeIds(step.node, idMap) as JsonElementNode;

        return to === step.to && node === step.node
          ? step
          : { ...step, node, to };
      }
      case 'remove_node':
      case 'set_props': {
        const id = mapId(step.id);

        return id === step.id ? step : { ...step, id };
      }
      case 'move_node': {
        const id = mapId(step.id);
        const to = remapPlace(step.to, idMap);

        return id === step.id && to === step.to ? step : { ...step, id, to };
      }
      case 'split_node': {
        const id = mapId(step.id);
        const newId = mapId(step.newId);

        return id === step.id && newId === step.newId
          ? step
          : { ...step, id, newId };
      }
      case 'join_nodes': {
        const target = mapId(step.target);
        const source = mapId(step.source);

        return target === step.target && source === step.source
          ? step
          : { ...step, source, target };
      }
      case 'wrap_inline': {
        const target = mapId(step.target);
        const node = remapNodeIds(step.node, idMap) as JsonElementNode;

        return target === step.target && node === step.node
          ? step
          : { ...step, node, target };
      }
      case 'unwrap_inline': {
        const id = mapId(step.id);
        const parent = mapId(step.parent);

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
  });
};

type LiveNodeInfo = {
  children: string[];
  node: JsonElementNode;
  parent: string | null;
  root: string;
};

const indexDocumentTree = (
  doc: JsonEditorValue
): {
  nodes: Map<string, LiveNodeInfo>;
  rootChildren: Map<string, string[]>;
  roots: Set<string>;
} => {
  const nodes = new Map<string, LiveNodeInfo>();
  const rootChildren = new Map<string, string[]>();
  const roots = new Set<string>(['main']);

  const walk = (
    list: readonly JsonNode[],
    root: string,
    parent: string | null
  ): string[] => {
    const childIds: string[] = [];

    for (const item of list) {
      if (!isElementNode(item)) continue;
      if (typeof item.id === 'string' && item.id.length > 0) {
        childIds.push(item.id);
        const nested = walk(item.children, root, item.id);

        nodes.set(item.id, {
          children: nested,
          node: item,
          parent,
          root,
        });
      } else {
        walk(item.children, root, parent);
      }
    }

    return childIds;
  };

  rootChildren.set('main', walk(doc.children, 'main', null));
  if (doc.roots) {
    for (const rootName of visitRootNames(doc.roots)) {
      const children = readNamedRootChildren(doc.roots, rootName);

      if (children) {
        roots.add(rootName);
        rootChildren.set(rootName, walk(children, rootName, null));
      }
    }
  }

  return { nodes, rootChildren, roots };
};

const extractRootReferences = (node: JsonNode, into: Set<string>): void => {
  if (!isElementNode(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'children' || key === 'id' || key === 'type') continue;
    if (typeof value === 'string' && value.length > 0) {
      into.add(value);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const nested of Object.values(value)) {
        if (typeof nested === 'string' && nested.length > 0) {
          into.add(nested);
        }
      }
    }
  }
  for (const child of node.children) extractRootReferences(child, into);
};

export type StepLivenessResult =
  | Readonly<{
      appliedSteps: readonly V4Step[];
      missingParents: readonly string[];
      ok: true;
      skippedIndices: readonly number[];
    }>
  | Readonly<{
      missingParents: readonly string[];
      ok: false;
      reason: 'deleted-parent';
    }>;

/**
 * Runs a stateful forward simulation over `steps` against `doc`, validating
 * target/parent/root liveness, move acyclicity, join adjacency, and
 * cascading skips for introduced IDs and owned named roots.
 */
export const evaluateStepLiveness = (
  doc: JsonEditorValue,
  steps: readonly V4Step[],
  mode: 'block' | 'skip'
): StepLivenessResult => {
  const { nodes, rootChildren, roots } = indexDocumentTree(doc);
  const skippedRootRefs = new Set<string>();
  const missingParents: string[] = [];
  const missingSet = new Set<string>();
  const appliedSteps: V4Step[] = [];
  const skippedIndices: number[] = [];

  const recordMissing = (id: string): void => {
    if (!missingSet.has(id)) {
      missingSet.add(id);
      missingParents.push(id);
    }
  };

  const removeSubtreeFromIndex = (id: string): void => {
    const info = nodes.get(id);

    if (!info) return;
    for (const childId of [...info.children]) {
      removeSubtreeFromIndex(childId);
    }
    if (info.parent !== null) {
      const parentInfo = nodes.get(info.parent);

      if (parentInfo) {
        parentInfo.children = parentInfo.children.filter((cid) => cid !== id);
      }
    } else {
      const list = rootChildren.get(info.root);

      if (list) {
        rootChildren.set(
          info.root,
          list.filter((cid) => cid !== id)
        );
      }
    }
    nodes.delete(id);
  };

  const isAncestorOf = (ancestorId: string, nodeId: string): boolean => {
    let cursor: string | null = nodeId;
    const seen = new Set<string>();

    while (cursor !== null) {
      if (cursor === ancestorId) return true;
      if (seen.has(cursor)) return false;
      seen.add(cursor);
      cursor = nodes.get(cursor)?.parent ?? null;
    }

    return false;
  };

  const registerInsertedSubtree = (
    node: JsonNode,
    root: string,
    parent: string | null,
    insertIndex?: number
  ): void => {
    if (!isElementNode(node)) return;
    if (typeof node.id !== 'string' || node.id.length === 0) return;
    const childIds: string[] = [];

    for (const child of node.children) {
      if (
        isElementNode(child) &&
        typeof child.id === 'string' &&
        child.id.length > 0
      ) {
        childIds.push(child.id);
      }
      registerInsertedSubtree(child, root, node.id);
    }
    nodes.set(node.id, { children: childIds, node, parent, root });
    if (parent !== null) {
      const pInfo = nodes.get(parent);

      if (pInfo && !pInfo.children.includes(node.id)) {
        if (insertIndex !== undefined) {
          const clamped = Math.max(
            0,
            Math.min(insertIndex, pInfo.children.length)
          );

          pInfo.children.splice(clamped, 0, node.id);
        } else {
          pInfo.children.push(node.id);
        }
      }
    } else {
      const list = rootChildren.get(root) ?? [];

      if (!list.includes(node.id)) {
        if (insertIndex !== undefined) {
          const clamped = Math.max(0, Math.min(insertIndex, list.length));

          list.splice(clamped, 0, node.id);
        } else {
          list.push(node.id);
        }
        rootChildren.set(root, list);
      }
    }
  };

  const resolvePlaceTarget = (
    place: V4Place
  ): { missing: string | null; parent: string | null; root: string } => {
    if ('root' in place) {
      if (!roots.has(place.root)) {
        return {
          missing: `root:${place.root}`,
          parent: null,
          root: place.root,
        };
      }

      return { missing: null, parent: null, root: place.root };
    }

    const parentInfo = nodes.get(place.id);

    if (!parentInfo) {
      return { missing: place.id, parent: place.id, root: 'main' };
    }

    return { missing: null, parent: place.id, root: parentInfo.root };
  };

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    let missing: string | null = null;

    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        if (!nodes.has(step.target)) {
          missing = step.target;
        }
        break;
      }
      case 'insert_node': {
        const dest = resolvePlaceTarget(step.to);

        if (dest.missing !== null) {
          ({ missing } = dest);
          extractRootReferences(step.node, skippedRootRefs);
        } else {
          registerInsertedSubtree(
            step.node,
            dest.root,
            dest.parent,
            'index' in step.to ? step.to.index : undefined
          );
        }
        break;
      }
      case 'remove_node': {
        if (!nodes.has(step.id)) {
          missing = step.id;
        } else {
          removeSubtreeFromIndex(step.id);
        }
        break;
      }
      case 'set_props': {
        if (!nodes.has(step.id)) {
          missing = step.id;
        }
        break;
      }
      case 'move_node': {
        const dest = resolvePlaceTarget(step.to);

        if (!nodes.has(step.id)) {
          missing = step.id;
        } else if (dest.missing !== null) {
          ({ missing } = dest);
        } else if (dest.parent !== null && isAncestorOf(step.id, dest.parent)) {
          missing = dest.parent;
        } else {
          const prev = nodes.get(step.id);

          if (!prev) {
            missing = step.id;
            break;
          }

          if (prev.parent !== null) {
            const prevParent = nodes.get(prev.parent);

            if (prevParent) {
              prevParent.children = prevParent.children.filter(
                (cid) => cid !== step.id
              );
            }
          } else {
            const list = rootChildren.get(prev.root);

            if (list) {
              rootChildren.set(
                prev.root,
                list.filter((cid) => cid !== step.id)
              );
            }
          }
          prev.parent = dest.parent;
          const updateSubtreeRoot = (
            nodeId: string,
            nextRoot: string
          ): void => {
            const target = nodes.get(nodeId);

            if (!target) return;
            target.root = nextRoot;
            for (const cid of target.children) updateSubtreeRoot(cid, nextRoot);
          };

          updateSubtreeRoot(step.id, dest.root);
          if (dest.parent !== null) {
            const destChildren = nodes.get(dest.parent)?.children;

            if (destChildren) {
              if ('index' in step.to) {
                const clamped = Math.max(
                  0,
                  Math.min(step.to.index, destChildren.length)
                );

                destChildren.splice(clamped, 0, step.id);
              } else {
                destChildren.push(step.id);
              }
            }
          } else {
            const list = rootChildren.get(dest.root) ?? [];

            if ('index' in step.to) {
              const clamped = Math.max(0, Math.min(step.to.index, list.length));

              list.splice(clamped, 0, step.id);
            } else {
              list.push(step.id);
            }
            rootChildren.set(dest.root, list);
          }
        }
        break;
      }
      case 'split_node': {
        const info = nodes.get(step.id);

        if (!info) {
          missing = step.id;
        } else {
          nodes.set(step.newId, {
            children: [],
            node: info.node,
            parent: info.parent,
            root: info.root,
          });
          const siblings =
            info.parent !== null
              ? nodes.get(info.parent)?.children
              : rootChildren.get(info.root);

          if (siblings) {
            const idx = siblings.indexOf(step.id);

            if (idx !== -1) {
              siblings.splice(idx + 1, 0, step.newId);
            } else {
              siblings.push(step.newId);
            }
          }
        }
        break;
      }
      case 'join_nodes': {
        const targetInfo = nodes.get(step.target);
        const sourceInfo = nodes.get(step.source);
        const siblings =
          targetInfo && targetInfo.parent !== null
            ? nodes.get(targetInfo.parent)?.children
            : targetInfo
              ? rootChildren.get(targetInfo.root)
              : undefined;
        const targetIdx = siblings ? siblings.indexOf(step.target) : -1;
        const sourceIdx = siblings ? siblings.indexOf(step.source) : -1;

        if (!targetInfo) {
          missing = step.target;
        } else if (!sourceInfo) {
          missing = step.source;
        } else if (
          targetInfo.root !== sourceInfo.root ||
          targetInfo.parent !== sourceInfo.parent ||
          targetIdx < 0 ||
          sourceIdx !== targetIdx + 1
        ) {
          missing = step.source;
        } else {
          for (const childId of sourceInfo.children) {
            const childInfo = nodes.get(childId);

            if (childInfo) {
              childInfo.parent = step.target;
              targetInfo.children.push(childId);
            }
          }
          if (siblings) {
            siblings.splice(sourceIdx, 1);
          }
          nodes.delete(step.source);
        }
        break;
      }
      case 'wrap_inline': {
        const info = nodes.get(step.target);
        const wrapId =
          typeof step.node.id === 'string' && step.node.id.length > 0
            ? step.node.id
            : null;

        if (!info) {
          missing = step.target;
        } else if (wrapId) {
          nodes.set(wrapId, {
            children: [],
            node: step.node,
            parent: step.target,
            root: info.root,
          });
          info.children.push(wrapId);
        }
        break;
      }
      case 'unwrap_inline': {
        const info = nodes.get(step.id);
        const parentInfo = nodes.get(step.parent);

        if (!info || !parentInfo) {
          missing = !info ? step.id : step.parent;
        } else {
          const idx = parentInfo.children.indexOf(step.id);

          for (const childId of info.children) {
            const childInfo = nodes.get(childId);

            if (childInfo) {
              childInfo.parent = step.parent;
            }
          }
          if (idx !== -1) {
            parentInfo.children.splice(idx, 1, ...info.children);
          } else {
            parentInfo.children.push(...info.children);
          }
          nodes.delete(step.id);
        }
        break;
      }
      case 'create_root': {
        if (skippedRootRefs.has(step.root)) {
          missing = `root:${step.root}`;
        } else {
          roots.add(step.root);
          rootChildren.set(step.root, []);
        }
        break;
      }
      case 'delete_root': {
        if (!roots.has(step.root)) {
          missing = `root:${step.root}`;
        } else {
          for (const childId of [...(rootChildren.get(step.root) ?? [])]) {
            removeSubtreeFromIndex(childId);
          }
          roots.delete(step.root);
          rootChildren.delete(step.root);
        }
        break;
      }
      case 'patch_record': {
        break;
      }
    }

    if (missing !== null) {
      recordMissing(missing);
      skippedIndices.push(i);
    } else {
      appliedSteps.push(step);
    }
  }

  if (skippedRootRefs.size > 0 && appliedSteps.length > 0) {
    const appliedRootRefs = new Set<string>();

    for (const s of appliedSteps) {
      if (s.op === 'insert_node') {
        extractRootReferences(s.node, appliedRootRefs);
      }
    }

    const filteredApplied: V4Step[] = [];

    for (const s of appliedSteps) {
      if (
        s.op === 'create_root' &&
        skippedRootRefs.has(s.root) &&
        !appliedRootRefs.has(s.root)
      ) {
        recordMissing(`root:${s.root}`);
        continue;
      }
      filteredApplied.push(s);
    }
    if (filteredApplied.length !== appliedSteps.length) {
      // Re-evaluate liveness on the pruned steps so any step targeting a
      // dropped root or its children is also removed before execution.
      const rechecked = evaluateStepLiveness(doc, filteredApplied, mode);

      if (!rechecked.ok) {
        for (const m of rechecked.missingParents) recordMissing(m);

        return Object.freeze({
          missingParents: Object.freeze(missingParents),
          ok: false,
          reason: 'deleted-parent',
        });
      }
      for (const m of rechecked.missingParents) recordMissing(m);
      appliedSteps.length = 0;
      appliedSteps.push(...rechecked.appliedSteps);
    }
  }

  if (mode === 'block' && missingParents.length > 0) {
    return Object.freeze({
      missingParents: Object.freeze(missingParents),
      ok: false,
      reason: 'deleted-parent',
    });
  }

  return Object.freeze({
    appliedSteps: Object.freeze(appliedSteps),
    missingParents: Object.freeze(missingParents),
    ok: true,
    skippedIndices: Object.freeze(skippedIndices),
  });
};

export type RestoreDedupResult =
  | Readonly<{
      dedupedCount: number;
      ok: true;
      steps: readonly V4Step[];
    }>
  | Readonly<{
      conflictingIds: readonly string[];
      ok: false;
      reason: 'root-content-diverged';
    }>;

/**
 * Deduplicates restore `insert_node` and `create_root` steps against elements
 * and named roots already live in `doc`.
 *
 * Equal canonical subtrees and already-live roots are treated as `satisfied`
 * (dropped cleanly); diverged content on a live element ID fails closed with
 * `root-content-diverged` so concurrent edits inside the restored subtree are
 * never silently lost.
 */
export const deduplicateRestoredSteps = (
  doc: JsonEditorValue,
  steps: readonly V4Step[]
): RestoreDedupResult => {
  const { nodes, rootChildren, roots } = indexDocumentTree(doc);
  const kept: V4Step[] = [];
  const conflicting: string[] = [];
  let dedupedCount = 0;

  const unlinkFromParent = (id: string, info: LiveNodeInfo): void => {
    if (info.parent !== null) {
      const parentInfo = nodes.get(info.parent);

      if (parentInfo) {
        parentInfo.children = parentInfo.children.filter((cid) => cid !== id);
      }
    } else {
      const list = rootChildren.get(info.root);

      if (list) {
        rootChildren.set(
          info.root,
          list.filter((cid) => cid !== id)
        );
      }
    }
  };

  const removeSubtree = (id: string): void => {
    const info = nodes.get(id);

    if (!info) return;
    unlinkFromParent(id, info);
    for (const cid of [...info.children]) removeSubtree(cid);
    nodes.delete(id);
  };

  const updateSubtreeRoot = (id: string, nextRoot: string): void => {
    const info = nodes.get(id);

    if (!info) return;
    info.root = nextRoot;
    for (const cid of info.children) updateSubtreeRoot(cid, nextRoot);
  };

  const addSubtree = (
    node: JsonNode,
    root: string,
    parent: string | null,
    insertIndex?: number
  ): void => {
    if (!isElementNode(node)) return;
    const id =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

    if (id !== null) {
      nodes.set(id, { children: [], node, parent, root });
      if (parent !== null) {
        const destChildren = nodes.get(parent)?.children;

        if (destChildren) {
          if (insertIndex !== undefined) {
            const clamped = Math.max(
              0,
              Math.min(insertIndex, destChildren.length)
            );

            destChildren.splice(clamped, 0, id);
          } else {
            destChildren.push(id);
          }
        }
      } else {
        const list = rootChildren.get(root) ?? [];

        if (insertIndex !== undefined) {
          const clamped = Math.max(0, Math.min(insertIndex, list.length));

          list.splice(clamped, 0, id);
        } else {
          list.push(id);
        }
        rootChildren.set(root, list);
      }
    }
    for (const child of node.children) addSubtree(child, root, id ?? parent);
  };

  for (const step of steps) {
    if (
      step.op === 'insert_node' &&
      isElementNode(step.node) &&
      typeof step.node.id === 'string' &&
      step.node.id.length > 0
    ) {
      const live = nodes.get(step.node.id);

      if (live) {
        if (canonicalJsonString(live.node) === canonicalJsonString(step.node)) {
          dedupedCount += 1;
          continue;
        }
        conflicting.push(step.node.id);
        continue;
      }
      const rootName =
        'root' in step.to
          ? step.to.root
          : (nodes.get(step.to.id)?.root ?? 'main');
      const parentId = 'id' in step.to ? step.to.id : null;

      addSubtree(
        step.node,
        rootName,
        parentId,
        'index' in step.to ? step.to.index : undefined
      );
    } else if (step.op === 'remove_node') {
      removeSubtree(step.id);
    } else if (step.op === 'move_node') {
      const info = nodes.get(step.id);

      if (info) {
        unlinkFromParent(step.id, info);
        const destRoot =
          'root' in step.to
            ? step.to.root
            : (nodes.get(step.to.id)?.root ?? info.root);
        const destParent = 'id' in step.to ? step.to.id : null;

        info.parent = destParent;
        updateSubtreeRoot(step.id, destRoot);
        if (destParent !== null) {
          const destChildren = nodes.get(destParent)?.children;

          if (destChildren) {
            if ('index' in step.to) {
              const clamped = Math.max(
                0,
                Math.min(step.to.index, destChildren.length)
              );

              destChildren.splice(clamped, 0, step.id);
            } else {
              destChildren.push(step.id);
            }
          }
        } else {
          const list = rootChildren.get(destRoot) ?? [];

          if ('index' in step.to) {
            const clamped = Math.max(0, Math.min(step.to.index, list.length));

            list.splice(clamped, 0, step.id);
          } else {
            list.push(step.id);
          }
          rootChildren.set(destRoot, list);
        }
      }
    } else if (step.op === 'join_nodes') {
      const targetInfo = nodes.get(step.target);
      const sourceInfo = nodes.get(step.source);

      if (targetInfo && sourceInfo) {
        for (const cid of sourceInfo.children) {
          const childInfo = nodes.get(cid);

          if (childInfo) childInfo.parent = step.target;
          targetInfo.children.push(cid);
        }
        unlinkFromParent(step.source, sourceInfo);
        nodes.delete(step.source);
      }
    } else if (step.op === 'split_node') {
      const info = nodes.get(step.id);

      if (info) {
        nodes.set(step.newId, {
          children: [],
          node: info.node,
          parent: info.parent,
          root: info.root,
        });
        const siblings =
          info.parent !== null
            ? nodes.get(info.parent)?.children
            : rootChildren.get(info.root);

        if (siblings) {
          const idx = siblings.indexOf(step.id);

          if (idx !== -1) siblings.splice(idx + 1, 0, step.newId);
          else siblings.push(step.newId);
        }
      }
    } else if (step.op === 'unwrap_inline') {
      const info = nodes.get(step.id);

      if (info) {
        const parentInfo =
          info.parent !== null ? nodes.get(info.parent) : undefined;

        for (const cid of info.children) {
          const childInfo = nodes.get(cid);

          if (childInfo) childInfo.parent = info.parent;
        }
        if (parentInfo) {
          const idx = parentInfo.children.indexOf(step.id);

          if (idx !== -1) {
            parentInfo.children.splice(idx, 1, ...info.children);
          } else {
            parentInfo.children.push(...info.children);
          }
        }
        nodes.delete(step.id);
      }
    } else if (step.op === 'create_root') {
      if (roots.has(step.root)) {
        dedupedCount += 1;
        continue;
      }
      roots.add(step.root);
      rootChildren.set(step.root, []);
    } else if (step.op === 'delete_root') {
      for (const cid of [...(rootChildren.get(step.root) ?? [])]) {
        removeSubtree(cid);
      }
      roots.delete(step.root);
      rootChildren.delete(step.root);
    }

    kept.push(step);
  }

  if (conflicting.length > 0) {
    return Object.freeze({
      conflictingIds: Object.freeze(conflicting),
      ok: false,
      reason: 'root-content-diverged',
    });
  }

  return Object.freeze({
    dedupedCount,
    ok: true,
    steps: Object.freeze(kept),
  });
};

export type BlameAttribution<TOpId = unknown> = Readonly<{
  author?: string;
  opId: TOpId | null;
  origin?: string;
  timestamp?: number;
}>;

export type BlameTextSpan<TOpId = unknown> = Readonly<{
  author?: string;
  end: number;
  opId: TOpId | null;
  origin?: string;
  start: number;
  text: string;
  timestamp?: number;
}>;

export type BlameBlockEntry<TOpId = unknown> = Readonly<{
  author?: string;
  elementId: string;
  opId: TOpId | null;
  origin?: string;
  root: string;
  spans: ReadonlyArray<BlameTextSpan<TOpId>>;
  timestamp?: number;
}>;

export type AppliedOpTraceEntry<TOpId = unknown> = Readonly<{
  attribution: BlameAttribution<TOpId>;
  steps: readonly V4Step[];
}>;

type CharCell<TOpId> = {
  attribution: BlameAttribution<TOpId>;
  ch: string;
};

const extractPlainText = (node: JsonElementNode): string => {
  let out = '';

  for (const child of node.children) {
    if (isTextNode(child)) {
      out += child.text;
    } else if (isElementNode(child)) {
      out += '\uFFFC';
    }
  }

  return out;
};

const isTextBearing = (node: JsonElementNode): boolean =>
  node.children.length > 0 &&
  node.children.every((child) => isTextNode(child) || isElementNode(child));

const sameAttribution = <TOpId>(
  a: BlameAttribution<TOpId>,
  b: BlameAttribution<TOpId>
): boolean =>
  jsonEqual(a.opId, b.opId) &&
  a.author === b.author &&
  a.origin === b.origin &&
  a.timestamp === b.timestamp;

/**
 * Computes forensic block and UTF-16 character-run blame in a single transient
 * forward pass over applied V4 steps starting from `baseDoc`, keeping zero
 * permanent per-character tombstones in memory.
 */
export const computeDocumentBlame = <TOpId>(
  baseDoc: JsonEditorValue,
  finalDoc: JsonEditorValue,
  trace: ReadonlyArray<AppliedOpTraceEntry<TOpId>>
): ReadonlyArray<BlameBlockEntry<TOpId>> => {
  const baseAttr: BlameAttribution<TOpId> = Object.freeze({ opId: null });
  const blockAttr = new Map<string, BlameAttribution<TOpId>>();
  const textCells = new Map<string, Array<CharCell<TOpId>>>();

  const seedNodes = (
    nodes: readonly JsonNode[],
    attribution: BlameAttribution<TOpId>
  ): void => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        blockAttr.set(node.id, attribution);
        if (node.children.some((c) => isTextNode(c))) {
          const text = extractPlainText(node);
          const cells: Array<CharCell<TOpId>> = [];

          for (const ch of text.split('')) {
            cells.push({ attribution, ch });
          }
          textCells.set(node.id, cells);
        }
      }
      seedNodes(node.children, attribution);
    }
  };

  seedNodes(baseDoc.children, baseAttr);
  if (baseDoc.roots) {
    for (const rootName of visitRootNames(baseDoc.roots)) {
      const children = readNamedRootChildren(baseDoc.roots, rootName);

      if (children) seedNodes(children, baseAttr);
    }
  }

  for (const item of trace) {
    const { attribution, steps } = item;

    for (const step of steps) {
      switch (step.op) {
        case 'insert_text': {
          const cells = textCells.get(step.target) ?? [];
          const inserted: Array<CharCell<TOpId>> = [];

          for (const ch of step.text.split('')) {
            inserted.push({ attribution, ch });
          }
          const clampedOffset = Math.max(
            0,
            Math.min(step.offset, cells.length)
          );

          cells.splice(clampedOffset, 0, ...inserted);
          textCells.set(step.target, cells);
          break;
        }
        case 'delete_text': {
          const cells = textCells.get(step.target);

          if (cells) {
            const start = Math.max(0, Math.min(step.offset, cells.length));

            cells.splice(start, step.length);
          }
          break;
        }
        case 'insert_node': {
          seedNodes([step.node], attribution);
          break;
        }
        case 'remove_node': {
          blockAttr.delete(step.id);
          textCells.delete(step.id);
          break;
        }
        case 'split_node': {
          const targetCells = textCells.get(step.id);
          const parentAttr = blockAttr.get(step.id) ?? attribution;

          blockAttr.set(step.newId, attribution);
          if (targetCells) {
            const cut = Math.max(0, Math.min(step.at, targetCells.length));
            const rightCells = targetCells.splice(cut);

            textCells.set(step.newId, rightCells);
          } else {
            textCells.set(step.newId, []);
          }
          if (!blockAttr.has(step.id)) {
            blockAttr.set(step.id, parentAttr);
          }
          break;
        }
        case 'join_nodes': {
          const targetCells = textCells.get(step.target);
          const sourceCells = textCells.get(step.source);

          if (targetCells && sourceCells) {
            targetCells.push(...sourceCells);
          }
          blockAttr.delete(step.source);
          textCells.delete(step.source);
          break;
        }
        case 'wrap_inline': {
          const wrapId =
            typeof step.node.id === 'string' && step.node.id.length > 0
              ? step.node.id
              : null;

          if (wrapId) {
            blockAttr.set(wrapId, attribution);
            const targetCells = textCells.get(step.target);

            if (targetCells) {
              const start = Math.max(
                0,
                Math.min(step.offset, targetCells.length)
              );
              const wrapped = targetCells.splice(start, step.length, {
                attribution,
                ch: '\uFFFC',
              });

              textCells.set(wrapId, wrapped);
            }
          }
          break;
        }
        case 'unwrap_inline': {
          blockAttr.delete(step.id);
          textCells.delete(step.id);
          break;
        }
        default: {
          break;
        }
      }
    }
  }

  const blocks: Array<BlameBlockEntry<TOpId>> = [];
  const collectFinalBlocks = (
    nodes: readonly JsonNode[],
    root: string
  ): void => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        const attr = blockAttr.get(node.id) ?? baseAttr;
        const spans: Array<BlameTextSpan<TOpId>> = [];

        if (node.children.some((c) => isTextNode(c)) && isTextBearing(node)) {
          const actualText = extractPlainText(node);
          const tracked = textCells.get(node.id);

          if (tracked && tracked.length === actualText.length) {
            let i = 0;

            while (i < tracked.length) {
              const start = i;
              const cellAttr = tracked[i].attribution;
              let runText = tracked[i].ch;

              i += 1;
              while (
                i < tracked.length &&
                sameAttribution(tracked[i].attribution, cellAttr)
              ) {
                runText += tracked[i].ch;
                i += 1;
              }
              spans.push(
                Object.freeze({
                  ...(cellAttr.author !== undefined
                    ? { author: cellAttr.author }
                    : {}),
                  end: i,
                  opId: cellAttr.opId,
                  ...(cellAttr.origin !== undefined
                    ? { origin: cellAttr.origin }
                    : {}),
                  start,
                  text: runText,
                  ...(cellAttr.timestamp !== undefined
                    ? { timestamp: cellAttr.timestamp }
                    : {}),
                })
              );
            }
          } else if (actualText.length > 0) {
            spans.push(
              Object.freeze({
                ...(attr.author !== undefined ? { author: attr.author } : {}),
                end: actualText.length,
                opId: attr.opId,
                ...(attr.origin !== undefined ? { origin: attr.origin } : {}),
                start: 0,
                text: actualText,
                ...(attr.timestamp !== undefined
                  ? { timestamp: attr.timestamp }
                  : {}),
              })
            );
          }
        }

        blocks.push(
          Object.freeze({
            ...(attr.author !== undefined ? { author: attr.author } : {}),
            elementId: node.id,
            opId: attr.opId,
            ...(attr.origin !== undefined ? { origin: attr.origin } : {}),
            root,
            spans: Object.freeze(spans),
            ...(attr.timestamp !== undefined
              ? { timestamp: attr.timestamp }
              : {}),
          })
        );
      }
      collectFinalBlocks(node.children, root);
    }
  };

  collectFinalBlocks(finalDoc.children, 'main');
  if (finalDoc.roots) {
    for (const rootName of visitRootNames(finalDoc.roots)) {
      const children = readNamedRootChildren(finalDoc.roots, rootName);

      if (children) collectFinalBlocks(children, rootName);
    }
  }

  return Object.freeze(blocks);
};

export { cloneJson };

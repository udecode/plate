import type { Path } from '../../../interfaces/path';
import {
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../../../internal/root-location';
import { countCoreWork } from '../../work';
import type { DocumentIndex } from '../document-index';
import { lazyRootOf, visitRootNames } from '../lazy-root';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  type JsonPoint,
} from '../tokens';
import { elementStreamLength, isTextBearingElement } from './apply';
import { getValueIdLookup } from './lower';
import type { V4Step } from './types';

export type V4StreamPoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

export type MapV4PointOptions = Readonly<{
  deletion?: 'drop' | 'nearest';
  insertAssociation: -1 | 1;
  splitAssociation: -1 | 1;
}>;

type MapV4StreamPointsResult = Readonly<{
  points: ReadonlyArray<V4StreamPoint | null>;
  rangeDeleted: boolean;
}>;

type MutableCursor = {
  id: string;
  offset: number;
  root: string;
};

type StructuralState = {
  blockChildren: Map<string, string[]>;
  inlineChildren: Map<string, Map<string, number>>;
  isTextBearing: Set<string>;
  lengths: Map<string, number>;
  parentOf: Map<string, string | null>;
  rootOf: Map<string, string>;
};

const isStructuralStep = (step: V4Step): boolean =>
  step.op === 'insert_node' ||
  step.op === 'remove_node' ||
  step.op === 'move_node' ||
  step.op === 'wrap_inline' ||
  step.op === 'unwrap_inline' ||
  step.op === 'delete_root';

const elementIdOf = (node: JsonElementNode): string | null =>
  typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

const getOrCreateInlineMap = (
  state: StructuralState,
  parentId: string
): Map<string, number> => {
  let map = state.inlineChildren.get(parentId);

  if (!map) {
    map = new Map();
    state.inlineChildren.set(parentId, map);
  }

  return map;
};

const indexElementSubtree = (
  state: StructuralState,
  node: JsonElementNode,
  root: string,
  parentId: string | null
) => {
  countCoreWork('v4PointMapIndexedNodes');
  const id = elementIdOf(node);

  if (id !== null) {
    state.parentOf.set(id, parentId);
    state.rootOf.set(id, root);

    if (isTextBearingElement(node)) {
      state.isTextBearing.add(id);
      state.lengths.set(id, elementStreamLength(node));

      let cursor = 0;

      for (const child of node.children) {
        if (isElementNode(child)) {
          const childId = elementIdOf(child);

          if (childId !== null) {
            getOrCreateInlineMap(state, id).set(childId, cursor);
          }
          indexElementSubtree(state, child, root, id);
          cursor += 1;
        } else {
          cursor += child.text.length;
        }
      }

      return;
    }

    const childIds: string[] = [];

    for (const child of node.children) {
      if (!isElementNode(child)) continue;

      const childId = elementIdOf(child);

      if (childId !== null) childIds.push(childId);
      indexElementSubtree(state, child, root, id);
    }
    state.blockChildren.set(id, childIds);
    return;
  }

  for (const child of node.children) {
    if (isElementNode(child)) {
      indexElementSubtree(state, child, root, parentId);
    }
  }
};

const buildStructuralState = (
  value: JsonEditorValue | undefined
): StructuralState => {
  const state: StructuralState = {
    blockChildren: new Map(),
    inlineChildren: new Map(),
    isTextBearing: new Set(),
    lengths: new Map(),
    parentOf: new Map(),
    rootOf: new Map(),
  };

  if (!value) return state;

  for (const child of value.children) {
    if (isElementNode(child)) {
      indexElementSubtree(state, child, MAIN_ROOT_KEY, null);
    }
  }
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (!nodes) continue;
      for (const child of nodes) {
        if (isElementNode(child)) {
          indexElementSubtree(state, child, root, null);
        }
      }
    }
  }

  return state;
};

const hasAncestor = (
  state: StructuralState,
  nodeId: string,
  ancestorId: string
): boolean => {
  let cursor = state.parentOf.get(nodeId) ?? null;

  while (cursor !== null) {
    if (cursor === ancestorId) return true;
    cursor = state.parentOf.get(cursor) ?? null;
  }

  return false;
};

const collectDescendantIds = (
  state: StructuralState,
  rootId: string,
  out = new Set<string>()
): Set<string> => {
  out.add(rootId);

  const inlines = state.inlineChildren.get(rootId);

  if (inlines) {
    for (const childId of inlines.keys()) {
      collectDescendantIds(state, childId, out);
    }
  }

  const blocks = state.blockChildren.get(rootId);

  if (blocks) {
    for (const childId of blocks) {
      collectDescendantIds(state, childId, out);
    }
  }

  return out;
};

const deleteSubtree = (state: StructuralState, rootId: string) => {
  const ids = collectDescendantIds(state, rootId);

  for (const id of ids) {
    state.parentOf.delete(id);
    state.rootOf.delete(id);
    state.lengths.delete(id);
    state.isTextBearing.delete(id);
    state.inlineChildren.delete(id);
    state.blockChildren.delete(id);
  }
};

const updateSubtreeRoot = (
  state: StructuralState,
  rootId: string,
  nextRoot: string
) => {
  const ids = collectDescendantIds(state, rootId);

  for (const id of ids) {
    state.rootOf.set(id, nextRoot);
  }
};

const findElementLength = (
  value: JsonEditorValue,
  targetId: string
): number | undefined => {
  const lookup = getValueIdLookup(value);

  if (lookup) {
    const hit = lookup(targetId);

    if (!hit) return undefined;

    const index =
      hit.root === MAIN_ROOT_KEY
        ? lazyRootOf(value, 'children')
        : lazyRootOf(value.roots, hit.root);

    if (index) {
      const node = index.find(hit.path);

      return node && isElementNode(node) && isTextBearingElement(node)
        ? elementStreamLength(node)
        : undefined;
    }

    const children = readDocumentRootChildren(value, hit.root);

    if (!children) return undefined;

    let list: readonly JsonNode[] = children;
    let current: JsonNode | undefined;

    for (const idx of hit.path) {
      current = list[idx];
      if (!current || !isElementNode(current)) {
        current = undefined;
        break;
      }
      list = current.children;
    }

    return current && isElementNode(current) && isTextBearingElement(current)
      ? elementStreamLength(current)
      : undefined;
  }

  const search = (nodes: readonly JsonNode[]): number | undefined => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.id === targetId) {
        return isTextBearingElement(node)
          ? elementStreamLength(node)
          : undefined;
      }

      const nested = search(node.children);

      if (nested !== undefined) return nested;
    }

    return undefined;
  };

  const mainHit = search(value.children);

  if (mainHit !== undefined) return mainHit;

  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (!nodes) continue;

      const hit = search(nodes);

      if (hit !== undefined) return hit;
    }
  }

  return undefined;
};

const detachFromParent = (
  state: StructuralState,
  id: string,
  cursors: Array<MutableCursor | null>
) => {
  const oldParent = state.parentOf.get(id) ?? null;

  if (oldParent === null) return;

  const parentInlines = state.inlineChildren.get(oldParent);
  const oldOffset = parentInlines?.get(id);

  if (oldOffset !== undefined && parentInlines) {
    parentInlines.delete(id);
    for (const [siblingId, siblingOffset] of parentInlines) {
      if (siblingOffset > oldOffset) {
        parentInlines.set(siblingId, siblingOffset - 1);
      }
    }

    const prevLen = state.lengths.get(oldParent);

    if (prevLen !== undefined) {
      state.lengths.set(oldParent, Math.max(0, prevLen - 1));
    }

    for (const cursor of cursors) {
      if (cursor && cursor.id === oldParent && cursor.offset > oldOffset) {
        cursor.offset -= 1;
      }
    }

    return;
  }

  const blocks = state.blockChildren.get(oldParent);

  if (blocks) {
    const idx = blocks.indexOf(id);

    if (idx !== -1) blocks.splice(idx, 1);
  }
};

const toPublicStreamPoint = (
  cursor: MutableCursor | null,
  hadRoot: boolean
): V4StreamPoint | null => {
  if (!cursor) return null;

  return {
    id: cursor.id,
    offset: cursor.offset,
    ...(hadRoot || cursor.root !== MAIN_ROOT_KEY ? { root: cursor.root } : {}),
  };
};

const isInlineElementInDoc = (
  value: JsonEditorValue,
  targetId: string
): boolean => {
  const lookup = getValueIdLookup(value);

  if (lookup) {
    const hit = lookup(targetId);

    if (!hit || hit.path.length <= 1) return false;

    const parentPath = hit.path.slice(0, -1);
    const index =
      hit.root === MAIN_ROOT_KEY
        ? lazyRootOf(value, 'children')
        : lazyRootOf(value.roots, hit.root);

    if (index) {
      const parent = index.find(parentPath);

      return Boolean(
        parent && isElementNode(parent) && isTextBearingElement(parent)
      );
    }

    const children = readDocumentRootChildren(value, hit.root);

    if (!children) return false;

    let list: readonly JsonNode[] = children;
    let parent: JsonNode | undefined;

    for (const idx of parentPath) {
      parent = list[idx];
      if (!parent || !isElementNode(parent)) return false;
      list = parent.children;
    }

    return Boolean(
      parent && isElementNode(parent) && isTextBearingElement(parent)
    );
  }

  const search = (
    nodes: readonly JsonNode[],
    parentIsTextBearing: boolean
  ): boolean | undefined => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.id === targetId) return parentIsTextBearing;

      const nested = search(node.children, isTextBearingElement(node));

      if (nested !== undefined) return nested;
    }

    return undefined;
  };

  const mainHit = search(value.children, false);

  if (mainHit !== undefined) return mainHit;

  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (!nodes) continue;

      const hit = search(nodes, false);

      if (hit !== undefined) return hit;
    }
  }

  return false;
};

const needsStructuralState = (
  steps: readonly V4Step[],
  cursors: ReadonlyArray<MutableCursor | null>,
  beforeDoc: JsonEditorValue | undefined
): boolean => {
  if (steps.some(isStructuralStep)) return true;
  if (!beforeDoc) return false;

  for (const step of steps) {
    if (step.op === 'split_node' && isInlineElementInDoc(beforeDoc, step.id)) {
      return true;
    }
    if (
      step.op === 'join_nodes' &&
      isInlineElementInDoc(beforeDoc, step.source)
    ) {
      return true;
    }
    if (
      step.op === 'delete_text' &&
      cursors.some(
        (cursor) =>
          cursor !== null &&
          cursor.id !== step.target &&
          isInlineElementInDoc(beforeDoc, cursor.id)
      )
    ) {
      return true;
    }
  }

  return false;
};

/**
 * Map one or more ID-addressed text-stream points through a v4 step batch in a
 * single pass. Uses a fast evolving-length path when no structural/inline ops
 * appear and tracks inline offsets plus parent/root ancestry otherwise.
 */
export const mapV4StreamPoints = (
  steps: readonly V4Step[],
  points: readonly V4StreamPoint[],
  options: readonly MapV4PointOptions[],
  beforeDoc?: JsonEditorValue,
  lookupBeforeLength?: (targetId: string) => number | undefined
): MapV4StreamPointsResult => {
  if (points.length === 0) {
    return { points: [], rangeDeleted: false };
  }
  if (steps.length === 0) {
    return { points: [...points], rangeDeleted: false };
  }

  const hadExplicitRoot = points.map((pt) => pt.root !== undefined);
  const cursors: Array<MutableCursor | null> = points.map((pt) => ({
    id: pt.id,
    offset: pt.offset,
    root: pt.root ?? MAIN_ROOT_KEY,
  }));

  const structural = needsStructuralState(steps, cursors, beforeDoc);
  const needsLengths =
    structural ||
    steps.some((step) => step.op === 'split_node' || step.op === 'join_nodes');

  let state: StructuralState | null = null;
  const lengths = new Map<string, number>();

  if (structural) {
    state = buildStructuralState(beforeDoc);
    for (const cursor of cursors) {
      if (!cursor) continue;

      const knownRoot = state.rootOf.get(cursor.id);

      if (knownRoot !== undefined) cursor.root = knownRoot;
    }
  }

  const getLength = (targetId: string): number | undefined => {
    if (state) return state.lengths.get(targetId);
    if (!needsLengths) return undefined;
    if (lengths.has(targetId)) return lengths.get(targetId);

    const hintedLen = lookupBeforeLength?.(targetId);

    if (hintedLen !== undefined) {
      lengths.set(targetId, hintedLen);

      return hintedLen;
    }

    if (!beforeDoc) return undefined;

    const len = findElementLength(beforeDoc, targetId);

    if (len !== undefined) lengths.set(targetId, len);

    return len;
  };

  const setLength = (targetId: string, value: number) => {
    if (state) {
      state.lengths.set(targetId, value);
    } else if (needsLengths) {
      lengths.set(targetId, value);
    }
  };

  const deleteLength = (targetId: string) => {
    if (state) {
      state.lengths.delete(targetId);
    } else {
      lengths.delete(targetId);
    }
  };

  let rangeDeleted = false;
  const trackExpandedRange =
    points.length === 2 &&
    (points[0].id !== points[1].id || points[0].offset !== points[1].offset);

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text': {
        const insertLen = step.text.length;

        if (insertLen === 0) break;

        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor || cursor.id !== step.target) continue;

          const shifts =
            options[i].insertAssociation === 1
              ? step.offset <= cursor.offset
              : step.offset < cursor.offset;

          if (shifts) cursor.offset += insertLen;
        }

        const prevLen = getLength(step.target);

        if (prevLen !== undefined) {
          setLength(step.target, prevLen + insertLen);
        }

        if (state) {
          const inlines = state.inlineChildren.get(step.target);

          if (inlines) {
            for (const [childId, childOffset] of inlines) {
              if (childOffset >= step.offset) {
                inlines.set(childId, childOffset + insertLen);
              }
            }
          }
        }
        break;
      }

      case 'delete_text': {
        if (step.length === 0) break;

        const delEnd = step.offset + step.length;

        if (trackExpandedRange && !rangeDeleted) {
          const first = cursors[0];
          const second = cursors[1];

          if (
            first &&
            second &&
            first.id === step.target &&
            second.id === step.target
          ) {
            const lo = Math.min(first.offset, second.offset);
            const hi = Math.max(first.offset, second.offset);

            if (lo < hi && step.offset <= lo && delEnd >= hi) {
              rangeDeleted = true;
            }
          }
        }

        if (state) {
          const inlines = state.inlineChildren.get(step.target);

          if (inlines) {
            const removedInlines: string[] = [];

            for (const [childId, childOffset] of inlines) {
              if (childOffset >= step.offset && childOffset < delEnd) {
                removedInlines.push(childId);
              } else if (childOffset >= delEnd) {
                inlines.set(childId, childOffset - step.length);
              }
            }

            for (const removedId of removedInlines) {
              inlines.delete(removedId);
              for (let i = 0; i < cursors.length; i += 1) {
                const cursor = cursors[i];

                if (
                  cursor &&
                  (cursor.id === removedId ||
                    hasAncestor(state, cursor.id, removedId))
                ) {
                  cursors[i] = null;
                }
              }
              deleteSubtree(state, removedId);
            }
          }
        }

        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor || cursor.id !== step.target) continue;

          if (cursor.offset >= delEnd) {
            cursor.offset -= step.length;
          } else if (cursor.offset > step.offset) {
            if (options[i].deletion === 'drop') {
              cursors[i] = null;
            } else {
              cursor.offset = step.offset;
            }
          }
        }

        const prevLen = getLength(step.target);

        if (prevLen !== undefined) {
          setLength(step.target, Math.max(0, prevLen - step.length));
        }
        break;
      }

      case 'split_node': {
        const prevLen = getLength(step.id);

        if (prevLen !== undefined) {
          setLength(step.id, step.at);
          setLength(step.newId, Math.max(0, prevLen - step.at));
        }

        if (state) {
          const parentId = state.parentOf.get(step.id) ?? null;
          const root = state.rootOf.get(step.id) ?? MAIN_ROOT_KEY;

          state.parentOf.set(step.newId, parentId);
          state.rootOf.set(step.newId, root);

          if (parentId !== null) {
            const parentInlines = state.inlineChildren.get(parentId);
            const inlineOffset = parentInlines?.get(step.id);

            if (inlineOffset !== undefined && parentInlines) {
              for (const [siblingId, siblingOffset] of parentInlines) {
                if (siblingOffset > inlineOffset) {
                  parentInlines.set(siblingId, siblingOffset + 1);
                }
              }
              parentInlines.set(step.newId, inlineOffset + 1);

              const prevParentLen = state.lengths.get(parentId);

              if (prevParentLen !== undefined) {
                state.lengths.set(parentId, prevParentLen + 1);
              }
              for (const cursor of cursors) {
                if (
                  cursor &&
                  cursor.id === parentId &&
                  cursor.offset > inlineOffset
                ) {
                  cursor.offset += 1;
                }
              }
            } else {
              const siblings = state.blockChildren.get(parentId);

              if (siblings) {
                const idx = siblings.indexOf(step.id);

                if (idx !== -1) siblings.splice(idx + 1, 0, step.newId);
              }
            }
          }

          if (state.isTextBearing.has(step.id)) {
            state.isTextBearing.add(step.newId);
            const leftInlines = state.inlineChildren.get(step.id);

            if (leftInlines) {
              for (const [childId, childOffset] of [...leftInlines]) {
                if (childOffset >= step.at) {
                  leftInlines.delete(childId);
                  getOrCreateInlineMap(state, step.newId).set(
                    childId,
                    childOffset - step.at
                  );
                  state.parentOf.set(childId, step.newId);
                }
              }
            }
          } else {
            const leftBlocks = state.blockChildren.get(step.id);

            if (leftBlocks) {
              const moved = leftBlocks.splice(step.at);

              state.blockChildren.set(step.newId, moved);
              for (const childId of moved) {
                state.parentOf.set(childId, step.newId);
              }
            }
          }
        }

        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor || cursor.id !== step.id) continue;

          const movesRight =
            options[i].splitAssociation === 1
              ? cursor.offset >= step.at
              : cursor.offset > step.at;

          if (movesRight) {
            cursor.id = step.newId;
            cursor.offset -= step.at;
          }
        }
        break;
      }

      case 'join_nodes': {
        const leftLen = getLength(step.target);
        const rightLen = getLength(step.source);

        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor || cursor.id !== step.source) continue;

          if (leftLen === undefined) {
            cursors[i] = null;
            continue;
          }

          cursor.id = step.target;
          cursor.offset += leftLen;
        }

        if (leftLen !== undefined && rightLen !== undefined) {
          setLength(step.target, leftLen + rightLen);
        }
        deleteLength(step.source);

        if (state) {
          if (
            state.isTextBearing.has(step.target) &&
            state.isTextBearing.has(step.source)
          ) {
            const sourceInlines = state.inlineChildren.get(step.source);

            if (sourceInlines && leftLen !== undefined) {
              const targetInlines = getOrCreateInlineMap(state, step.target);

              for (const [childId, childOffset] of sourceInlines) {
                targetInlines.set(childId, childOffset + leftLen);
                state.parentOf.set(childId, step.target);
              }
            }
          } else {
            const sourceBlocks = state.blockChildren.get(step.source);

            if (sourceBlocks) {
              const targetBlocks = state.blockChildren.get(step.target) ?? [];

              for (const childId of sourceBlocks) {
                targetBlocks.push(childId);
                state.parentOf.set(childId, step.target);
              }
              state.blockChildren.set(step.target, targetBlocks);
            }
          }

          detachFromParent(state, step.source, cursors);

          state.parentOf.delete(step.source);
          state.rootOf.delete(step.source);
          state.isTextBearing.delete(step.source);
          state.inlineChildren.delete(step.source);
          state.blockChildren.delete(step.source);
        }
        break;
      }

      case 'insert_node': {
        if ('offset' in step.to) {
          const { id: targetId, offset: insertOffset } = step.to;

          for (let i = 0; i < cursors.length; i += 1) {
            const cursor = cursors[i];

            if (!cursor || cursor.id !== targetId) continue;

            const shifts =
              options[i].insertAssociation === 1
                ? insertOffset <= cursor.offset
                : insertOffset < cursor.offset;

            if (shifts) cursor.offset += 1;
          }

          const prevLen = getLength(targetId);

          if (prevLen !== undefined) setLength(targetId, prevLen + 1);

          if (state) {
            const inlines = getOrCreateInlineMap(state, targetId);

            for (const [childId, childOffset] of inlines) {
              if (childOffset >= insertOffset) {
                inlines.set(childId, childOffset + 1);
              }
            }

            const insertedId = elementIdOf(step.node);
            const root = state.rootOf.get(targetId) ?? MAIN_ROOT_KEY;

            if (insertedId !== null) {
              inlines.set(insertedId, insertOffset);
            }
            indexElementSubtree(state, step.node, root, targetId);
          }
        } else if (state) {
          if ('root' in step.to) {
            indexElementSubtree(state, step.node, step.to.root, null);
          } else {
            const destId = step.to.id;
            const root = state.rootOf.get(destId) ?? MAIN_ROOT_KEY;
            const insertedId = elementIdOf(step.node);

            if (insertedId !== null) {
              const blocks = state.blockChildren.get(destId) ?? [];

              blocks.splice(step.to.index, 0, insertedId);
              state.blockChildren.set(destId, blocks);
            }
            indexElementSubtree(state, step.node, root, destId);
          }
        }
        break;
      }

      case 'remove_node': {
        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor) continue;
          if (
            cursor.id === step.id ||
            (state !== null && hasAncestor(state, cursor.id, step.id))
          ) {
            cursors[i] = null;
          }
        }

        if (state) {
          detachFromParent(state, step.id, cursors);
          deleteSubtree(state, step.id);
        } else {
          deleteLength(step.id);
        }
        break;
      }

      case 'move_node': {
        if (!state) break;

        detachFromParent(state, step.id, cursors);

        let nextParent: string | null;
        let nextRoot: string;

        if ('root' in step.to) {
          nextParent = null;
          nextRoot = step.to.root;
        } else if ('offset' in step.to) {
          const { id: targetId, offset: insertOffset } = step.to;

          nextParent = targetId;
          nextRoot = state.rootOf.get(targetId) ?? MAIN_ROOT_KEY;

          for (let i = 0; i < cursors.length; i += 1) {
            const cursor = cursors[i];

            if (!cursor || cursor.id !== targetId) continue;

            const shifts =
              options[i].insertAssociation === 1
                ? insertOffset <= cursor.offset
                : insertOffset < cursor.offset;

            if (shifts) cursor.offset += 1;
          }

          const inlines = getOrCreateInlineMap(state, targetId);

          for (const [childId, childOffset] of inlines) {
            if (childOffset >= insertOffset) {
              inlines.set(childId, childOffset + 1);
            }
          }
          inlines.set(step.id, insertOffset);

          const prevLen = state.lengths.get(targetId);

          if (prevLen !== undefined) state.lengths.set(targetId, prevLen + 1);
        } else {
          nextParent = step.to.id;
          nextRoot = state.rootOf.get(step.to.id) ?? MAIN_ROOT_KEY;
          const blocks = state.blockChildren.get(step.to.id) ?? [];

          blocks.splice(step.to.index, 0, step.id);
          state.blockChildren.set(step.to.id, blocks);
        }

        const prevRoot = state.rootOf.get(step.id) ?? MAIN_ROOT_KEY;

        state.parentOf.set(step.id, nextParent);
        if (nextRoot !== prevRoot) {
          updateSubtreeRoot(state, step.id, nextRoot);
          for (const cursor of cursors) {
            if (
              cursor &&
              (cursor.id === step.id || hasAncestor(state, cursor.id, step.id))
            ) {
              cursor.root = nextRoot;
            }
          }
        }
        break;
      }

      case 'wrap_inline': {
        if (!state) break;

        const wrapperId = elementIdOf(step.node);
        const end = step.offset + step.length;

        if (wrapperId === null) {
          for (let i = 0; i < cursors.length; i += 1) {
            if (cursors[i]?.id === step.target) cursors[i] = null;
          }
          break;
        }

        const targetRoot = state.rootOf.get(step.target) ?? MAIN_ROOT_KEY;
        const prevLen = state.lengths.get(step.target);

        state.parentOf.set(wrapperId, step.target);
        state.rootOf.set(wrapperId, targetRoot);
        state.isTextBearing.add(wrapperId);
        state.lengths.set(wrapperId, step.length);

        const targetInlines = getOrCreateInlineMap(state, step.target);
        const movedToWrapper: Array<readonly [string, number]> = [];

        for (const [childId, childOffset] of [...targetInlines]) {
          if (childOffset >= step.offset && childOffset < end) {
            targetInlines.delete(childId);
            movedToWrapper.push([childId, childOffset - step.offset] as const);
          } else if (childOffset >= end) {
            targetInlines.set(childId, childOffset - step.length + 1);
          }
        }

        if (movedToWrapper.length > 0) {
          const wrapperInlines = getOrCreateInlineMap(state, wrapperId);

          for (const [childId, childOffset] of movedToWrapper) {
            wrapperInlines.set(childId, childOffset);
            state.parentOf.set(childId, wrapperId);
          }
        }
        targetInlines.set(wrapperId, step.offset);

        if (prevLen !== undefined) {
          state.lengths.set(
            step.target,
            Math.max(0, prevLen - step.length + 1)
          );
        }

        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor || cursor.id !== step.target) continue;

          if (cursor.offset < step.offset) continue;
          if (cursor.offset > end) {
            cursor.offset = cursor.offset - step.length + 1;
            continue;
          }
          if (cursor.offset > step.offset && cursor.offset < end) {
            cursor.id = wrapperId;
            cursor.offset -= step.offset;
            continue;
          }
          if (step.length === 0) {
            if (options[i].insertAssociation === 1) {
              cursor.offset = step.offset + 1;
            }
            continue;
          }
          if (cursor.offset === step.offset) {
            if (options[i].insertAssociation === 1) {
              cursor.id = wrapperId;
              cursor.offset = 0;
            }
          } else if (options[i].insertAssociation === -1) {
            cursor.id = wrapperId;
            cursor.offset = step.length;
          } else {
            cursor.offset = step.offset + 1;
          }
        }
        break;
      }

      case 'unwrap_inline': {
        if (!state) break;

        const parentInlines = state.inlineChildren.get(step.parent);
        const inlineOffset = parentInlines?.get(step.id);
        const innerLen = state.lengths.get(step.id);

        if (inlineOffset === undefined || innerLen === undefined) {
          for (let i = 0; i < cursors.length; i += 1) {
            const cursor = cursors[i];

            if (
              cursor &&
              (cursor.id === step.id || cursor.id === step.parent)
            ) {
              cursors[i] = null;
            }
          }
          break;
        }

        const delta = innerLen - 1;
        const prevParentLen = state.lengths.get(step.parent);

        parentInlines?.delete(step.id);
        if (parentInlines) {
          for (const [childId, childOffset] of parentInlines) {
            if (childOffset > inlineOffset) {
              parentInlines.set(childId, childOffset + delta);
            }
          }
        }

        const innerInlines = state.inlineChildren.get(step.id);

        if (innerInlines) {
          const targetInlines = getOrCreateInlineMap(state, step.parent);

          for (const [childId, childOffset] of innerInlines) {
            targetInlines.set(childId, childOffset + inlineOffset);
            state.parentOf.set(childId, step.parent);
          }
        }

        if (prevParentLen !== undefined) {
          state.lengths.set(step.parent, Math.max(0, prevParentLen + delta));
        }

        for (const cursor of cursors) {
          if (!cursor) continue;
          if (cursor.id === step.id) {
            cursor.id = step.parent;
            cursor.offset += inlineOffset;
          } else if (
            cursor.id === step.parent &&
            cursor.offset > inlineOffset
          ) {
            cursor.offset += delta;
          }
        }

        state.parentOf.delete(step.id);
        state.rootOf.delete(step.id);
        state.lengths.delete(step.id);
        state.isTextBearing.delete(step.id);
        state.inlineChildren.delete(step.id);
        state.blockChildren.delete(step.id);
        break;
      }

      case 'delete_root': {
        for (let i = 0; i < cursors.length; i += 1) {
          const cursor = cursors[i];

          if (!cursor) continue;

          const cursorRoot = state?.rootOf.get(cursor.id) ?? cursor.root;

          if (cursorRoot === step.root) {
            cursors[i] = null;
          }
        }

        if (state) {
          for (const [id, root] of [...state.rootOf]) {
            if (root !== step.root) continue;
            state.parentOf.delete(id);
            state.rootOf.delete(id);
            state.lengths.delete(id);
            state.isTextBearing.delete(id);
            state.inlineChildren.delete(id);
            state.blockChildren.delete(id);
          }
        }
        break;
      }

      default: {
        break;
      }
    }
  }

  return {
    points: cursors.map((cursor, index) =>
      toPublicStreamPoint(cursor, hadExplicitRoot[index])
    ),
    rangeDeleted,
  };
};

export const mapV4StreamPoint = (
  steps: readonly V4Step[],
  point: V4StreamPoint,
  options: MapV4PointOptions,
  beforeDoc?: JsonEditorValue
): V4StreamPoint | null =>
  mapV4StreamPoints(steps, [point], [options], beforeDoc).points[0] ?? null;

const locateV4StreamPointInHost = (
  hostNode: JsonNode | undefined,
  root: string,
  leafIndex: number,
  initialOffset: number
): V4StreamPoint | null => {
  if (
    !hostNode ||
    !isElementNode(hostNode) ||
    !isTextBearingElement(hostNode) ||
    typeof hostNode.id !== 'string' ||
    hostNode.id.length === 0
  ) {
    return null;
  }

  let offset = initialOffset;

  for (let i = 0; i < leafIndex; i += 1) {
    const child = hostNode.children[i];

    if (!child) return null;
    offset += isTextNode(child) ? child.text.length : 1;
  }

  return {
    id: hostNode.id,
    offset,
    ...(root === MAIN_ROOT_KEY ? {} : { root }),
  };
};

/** Locate a `JsonPoint` in `source` as an ID-addressed v4 text-stream point. */
export const locateV4StreamPointInIndex = (
  source: DocumentIndex,
  root: string,
  point: JsonPoint
): V4StreamPoint | null => {
  if (point.path.length < 2) return null;

  const hostPath = point.path.slice(0, -1);
  const leafIndex = point.path.at(-1);

  if (leafIndex === undefined) return null;

  let hostNode: JsonNode;

  try {
    hostNode = source.node(hostPath);
  } catch {
    return null;
  }

  return locateV4StreamPointInHost(hostNode, root, leafIndex, point.offset);
};

/** Locate a `JsonPoint` in `value` as an ID-addressed v4 text-stream point. */
const locateV4StreamPoint = (
  value: JsonEditorValue,
  root: string,
  point: JsonPoint
): V4StreamPoint | null => {
  const lazyIndex =
    root === MAIN_ROOT_KEY
      ? lazyRootOf(value, 'children')
      : lazyRootOf(value.roots, root);

  if (lazyIndex) {
    return locateV4StreamPointInIndex(lazyIndex, root, point);
  }

  const children = readDocumentRootChildren(value, root);

  if (!children || point.path.length < 2) return null;

  const hostPath = point.path.slice(0, -1);
  const leafIndex = point.path.at(-1);

  if (leafIndex === undefined) return null;

  let list: readonly JsonNode[] = children;
  let hostNode: JsonNode | undefined;

  for (const index of hostPath) {
    hostNode = list[index];
    if (!hostNode || !isElementNode(hostNode)) return null;
    list = hostNode.children;
  }

  return locateV4StreamPointInHost(hostNode, root, leafIndex, point.offset);
};

/** Resolve a stream offset inside a text-bearing element to a leaf `JsonPoint`. */
export const resolveStreamOffsetInHost = (
  hostNode: JsonElementNode,
  hostPath: Path,
  offset: number
): JsonPoint | null => {
  if (!isTextBearingElement(hostNode)) return null;

  let cursor = 0;
  let lastTextIndex = -1;
  let lastTextLength = 0;

  for (let i = 0; i < hostNode.children.length; i += 1) {
    const child = hostNode.children[i];

    if (isTextNode(child)) {
      const end = cursor + child.text.length;

      if (offset >= cursor && offset <= end) {
        return {
          offset: offset - cursor,
          path: [...hostPath, i],
        };
      }
      lastTextIndex = i;
      lastTextLength = child.text.length;
      cursor = end;
    } else {
      cursor += 1;
    }
  }

  if (lastTextIndex !== -1) {
    return {
      offset: lastTextLength,
      path: [...hostPath, lastTextIndex],
    };
  }

  return null;
};

const findElementPathInList = (
  nodes: readonly JsonNode[],
  targetId: string,
  prefix: Path
): Readonly<{ node: JsonElementNode; path: Path }> | null => {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];

    if (!child || !isElementNode(child)) continue;

    const path = [...prefix, i];

    if (child.id === targetId) return { node: child, path };

    const nested = findElementPathInList(child.children, targetId, path);

    if (nested) return nested;
  }

  return null;
};

/**
 * Search top-level changed slices of a `DocumentIndex` for an element by id
 * without materializing untouched blocks.
 */
export const findElementInIndexRanges = (
  index: DocumentIndex,
  ranges: ReadonlyArray<readonly [number, number]>,
  targetId: string
): Readonly<{ node: JsonElementNode; path: Path }> | null => {
  for (const [from, to] of ranges) {
    for (let i = from; i < to; i += 1) {
      const child = index.child(i);

      if (!child || !isElementNode(child)) continue;

      const path = [i];

      if (child.id === targetId) return { node: child, path };

      const nested = findElementPathInList(child.children, targetId, path);

      if (nested) return nested;
    }
  }

  return null;
};

/** Resolve a mapped `V4StreamPoint` back to a `JsonPoint` in `after` for `root`. */
export const resolveV4StreamPoint = (
  after: JsonEditorValue,
  root: string,
  point: V4StreamPoint,
  pathHint?: Path,
  findElement?: (
    targetId: string
  ) => Readonly<{ node: JsonElementNode; path: Path }> | null
): JsonPoint | null => {
  const targetRoot = point.root ?? root;

  if (targetRoot !== root) return null;

  const lazyIndex =
    root === MAIN_ROOT_KEY
      ? lazyRootOf(after, 'children')
      : lazyRootOf(after.roots, root);

  if (lazyIndex) {
    if (pathHint && pathHint.length > 0) {
      const hinted = lazyIndex.find(pathHint);

      if (hinted && isElementNode(hinted) && hinted.id === point.id) {
        return resolveStreamOffsetInHost(hinted, pathHint, point.offset);
      }
    }

    const lookup = getValueIdLookup(after);

    if (lookup) {
      const hit = lookup(point.id);

      if (!hit || hit.root !== root) return null;

      const node = lazyIndex.find(hit.path);

      if (!node || !isElementNode(node)) return null;

      return resolveStreamOffsetInHost(node, hit.path, point.offset);
    }

    if (findElement) {
      const found = findElement(point.id);

      if (found) {
        return resolveStreamOffsetInHost(found.node, found.path, point.offset);
      }
    }
  }

  const children = readDocumentRootChildren(after, root);

  if (!children) return null;

  if (pathHint && pathHint.length > 0) {
    let list: readonly JsonNode[] = children;
    let current: JsonNode | undefined;

    for (const index of pathHint) {
      current = list[index];
      if (!current || !isElementNode(current)) {
        current = undefined;
        break;
      }
      list = current.children;
    }

    if (current && isElementNode(current) && current.id === point.id) {
      return resolveStreamOffsetInHost(current, pathHint, point.offset);
    }
  }

  const hit = findElementPathInList(children, point.id, []);

  if (!hit) return null;

  return resolveStreamOffsetInHost(hit.node, hit.path, point.offset);
};

/** Convenience helper mapping a `JsonPoint` through v4 steps from `before` to `after`. */
export const mapV4Point = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  steps: readonly V4Step[],
  point: JsonPoint,
  root: string,
  options: MapV4PointOptions
): JsonPoint | null => {
  const located = locateV4StreamPoint(before, root, point);

  if (!located) return null;

  const mapped = mapV4StreamPoint(steps, located, options, before);

  if (!mapped) return null;

  return resolveV4StreamPoint(
    after,
    root,
    mapped,
    mapped.id === located.id ? point.path.slice(0, -1) : undefined
  );
};

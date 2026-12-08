import type { Element } from '../interfaces/element';
import {
  DocumentChange,
  type DocumentChangeJson,
} from './change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from './change/tokens';
import { getValueIdLookup, type ValueIdLookup } from './change/v4/lower';
import type { V4Step } from './change/v4/types';

/** Deterministic per-turn mutation ceiling enforced before committing or settling a change. */
export type MutationBudget = Readonly<{
  /** Max UTF-8 bytes of the serialized canonical `DocumentChangeJson` (non-negative safe integer). */
  maxBytes?: number;
  /** Max canonical operations (`steps.length` + raw `records` writes; non-negative safe integer). */
  maxOps?: number;
  /** Max distinct blocks touched by the change (non-negative safe integer). */
  maxTouchedBlocks?: number;
}>;

/** Measured footprint of one canonical `DocumentChange`. */
export type MutationBudgetUsage = Readonly<{
  bytes: number;
  ops: number;
  touchedBlocks: number;
}>;

/** Which budget limit was exceeded first (deterministic order: `bytes` -> `ops` -> `touchedBlocks`). */
export type MutationBudgetLimit = 'bytes' | 'ops' | 'touchedBlocks';

/** Structured detail returned when a mutation exceeds a `MutationBudget`. */
export type MutationBudgetViolation = Readonly<{
  exceeded: MutationBudgetLimit;
  limit: number;
  usage: MutationBudgetUsage;
}>;

/** Deterministic outcome of `evaluateMutationBudget`. */
export type MutationBudgetResult =
  | Readonly<{ ok: true; usage: MutationBudgetUsage }>
  | (MutationBudgetViolation & Readonly<{ ok: false }>);

/** Minimal inline-classification contract satisfied by `EditorSchema`. */
export type MutationBudgetSchema = Readonly<{
  isInline: (element: Element) => boolean;
}>;

/** Context options for `measureMutationBudget` and `evaluateMutationBudget`. */
export type MeasureMutationBudgetOptions = Readonly<{
  after?: JsonEditorValue;
  before?: JsonEditorValue;
  schema?: MutationBudgetSchema;
}>;

/** Internal/shared footprint carrying both exact touched blocks and ancestor-expanded reservation targets. */
export type MutationBudgetFootprint = Readonly<{
  blockIds: ReadonlySet<string>;
  blockIdsWithAncestors: ReadonlySet<string>;
  usage: MutationBudgetUsage;
}>;

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_USAGE: MutationBudgetUsage = Object.freeze({
  bytes: 0,
  ops: 0,
  touchedBlocks: 0,
});
const EMPTY_FOOTPRINT: MutationBudgetFootprint = Object.freeze({
  blockIds: EMPTY_SET,
  blockIdsWithAncestors: EMPTY_SET,
  usage: EMPTY_USAGE,
});

const textEncoder = new TextEncoder();

const utf8ByteLength = (text: string): number =>
  textEncoder.encode(text).length;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value) as unknown;

  return proto === Object.prototype || proto === null;
};

/**
 * Validates and freezes a `MutationBudget`. Throws `TypeError` on malformed shapes
 * and `RangeError` on negative or non-integer limits.
 */
export const validateMutationBudget = (
  budget: MutationBudget
): MutationBudget => {
  if (
    !isPlainObject(budget) ||
    Object.getOwnPropertySymbols(budget).length > 0
  ) {
    throw new TypeError('MutationBudget must be a plain object.');
  }

  for (const key of Object.keys(budget)) {
    if (key !== 'maxBytes' && key !== 'maxOps' && key !== 'maxTouchedBlocks') {
      throw new TypeError(`Unknown MutationBudget key "${key}".`);
    }
  }

  const checkLimit = (
    name: 'maxBytes' | 'maxOps' | 'maxTouchedBlocks',
    value: unknown
  ): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'number') {
      throw new TypeError(`MutationBudget.${name} must be a number.`);
    }
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(
        `MutationBudget.${name} must be a non-negative safe integer.`
      );
    }

    return value;
  };

  const maxBytes = checkLimit('maxBytes', budget.maxBytes);
  const maxOps = checkLimit('maxOps', budget.maxOps);
  const maxTouchedBlocks = checkLimit(
    'maxTouchedBlocks',
    budget.maxTouchedBlocks
  );

  return Object.freeze({
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(maxOps === undefined ? {} : { maxOps }),
    ...(maxTouchedBlocks === undefined ? {} : { maxTouchedBlocks }),
  });
};

/**
 * Composes two optional `MutationBudget` objects by taking the stricter limit for
 * each defined cap.
 */
export const tightestMutationBudget = (
  left: MutationBudget | undefined,
  right: MutationBudget | undefined
): MutationBudget | undefined => {
  const validLeft =
    left === undefined ? undefined : validateMutationBudget(left);
  const validRight =
    right === undefined ? undefined : validateMutationBudget(right);

  if (validLeft === undefined) return validRight;
  if (validRight === undefined) return validLeft;

  const minDefined = (
    a: number | undefined,
    b: number | undefined
  ): number | undefined => {
    if (a === undefined) return b;
    if (b === undefined) return a;

    return Math.min(a, b);
  };

  const maxBytes = minDefined(validLeft.maxBytes, validRight.maxBytes);
  const maxOps = minDefined(validLeft.maxOps, validRight.maxOps);
  const maxTouchedBlocks = minDefined(
    validLeft.maxTouchedBlocks,
    validRight.maxTouchedBlocks
  );

  return Object.freeze({
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(maxOps === undefined ? {} : { maxOps }),
    ...(maxTouchedBlocks === undefined ? {} : { maxTouchedBlocks }),
  });
};

/** Maps a `MutationBudgetLimit` to the canonical wire refusal code. */
export const mutationBudgetRefusalCode = (
  exceeded: MutationBudgetLimit
): 'budget-blocks' | 'budget-bytes' | 'budget-ops' => {
  if (exceeded === 'bytes') return 'budget-bytes';
  if (exceeded === 'ops') return 'budget-ops';

  return 'budget-blocks';
};

type DynamicNodeEntry = {
  children: JsonNode[];
  isInline: boolean;
  parentId: string | null;
};

const readRootChildren = (
  doc: JsonEditorValue,
  root: string
): readonly JsonNode[] | undefined => {
  if (root === 'main') return doc.children;

  return doc.roots && Object.hasOwn(doc.roots, root)
    ? doc.roots[root]
    : undefined;
};

const readElementAtPath = (
  doc: JsonEditorValue,
  root: string,
  path: readonly number[]
): { ancestors: readonly JsonElementNode[]; node: JsonElementNode } | null => {
  const rootChildren = readRootChildren(doc, root);

  if (!rootChildren || path.length === 0) return null;

  let currentList: readonly JsonNode[] = rootChildren;
  const ancestors: JsonElementNode[] = [];
  let current: JsonElementNode | null = null;

  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];
    const item = idx === undefined ? undefined : currentList[idx];

    if (!item || !isElementNode(item)) return null;
    if (i < path.length - 1) {
      ancestors.push(item);
      currentList = item.children;
    } else {
      current = item;
    }
  }

  return current ? { ancestors, node: current } : null;
};

const buildFallbackLookup = (doc: JsonEditorValue): ValueIdLookup => {
  const map = new Map<string, { path: readonly number[]; root: string }>();
  const walk = (
    root: string,
    nodes: readonly JsonNode[],
    prefix: readonly number[]
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!node || !isElementNode(node)) continue;
      const path = [...prefix, i];

      if (typeof node.id === 'string' && node.id.length > 0) {
        map.set(node.id, { path, root });
      }
      walk(root, node.children, path);
    }
  };

  walk('main', doc.children, []);
  if (doc.roots) {
    for (const root of Object.keys(doc.roots)) {
      if (!Object.hasOwn(doc.roots, root)) continue;
      const nodes = doc.roots[root];

      if (nodes) walk(root, nodes, []);
    }
  }

  return (id) => map.get(id) ?? null;
};

/**
 * Computes the exact deterministic footprint (`bytes`, `ops`, `touchedBlocks`,
 * and touched block IDs with and without ancestors) for one `DocumentChange`.
 */
export const collectMutationFootprint = (
  changeOrJson: DocumentChange | DocumentChangeJson,
  options?: MeasureMutationBudgetOptions
): MutationBudgetFootprint => {
  const json: DocumentChangeJson =
    changeOrJson instanceof DocumentChange
      ? changeOrJson.toJSON()
      : changeOrJson;
  const steps: readonly V4Step[] = json.steps ?? [];

  let recordOps = 0;

  if (json.records && typeof json.records === 'object') {
    for (const setOps of Object.values(json.records)) {
      if (setOps && typeof setOps === 'object') {
        recordOps += Object.keys(setOps).length;
      }
    }
  }

  const ops = steps.length + recordOps;

  if (ops === 0) {
    return EMPTY_FOOTPRINT;
  }

  const bytes = utf8ByteLength(JSON.stringify(json));
  const blockIds = new Set<string>();
  const blockIdsWithAncestors = new Set<string>();

  const schema = options?.schema;
  const before = options?.before;
  const after = options?.after;

  const isInline = (node: JsonNode): boolean =>
    isElementNode(node)
      ? schema
        ? schema.isInline(node as unknown as Element)
        : false
      : true;

  let cachedLookup: ValueIdLookup | undefined;
  const resolveBefore = (
    id: string
  ): {
    ancestors: readonly JsonElementNode[];
    node: JsonElementNode;
  } | null => {
    if (!before) return null;
    if (cachedLookup === undefined) {
      cachedLookup = getValueIdLookup(before) ?? buildFallbackLookup(before);
    }
    const loc = cachedLookup(id);

    if (!loc) return null;

    return readElementAtPath(before, loc.root, loc.path);
  };

  // Tracks elements inserted, split, or reparented by earlier steps in this change.
  const dynamicNodes = new Map<string, DynamicNodeEntry>();

  const materializeDynamic = (id: string): DynamicNodeEntry | null => {
    const existing = dynamicNodes.get(id);

    if (existing) return existing;

    const found = resolveBefore(id);

    if (!found) return null;

    const parent = found.ancestors.at(-1);
    const parentId =
      parent && typeof parent.id === 'string' && parent.id.length > 0
        ? parent.id
        : null;
    const entry: DynamicNodeEntry = {
      children: [...found.node.children],
      isInline: isInline(found.node),
      parentId,
    };

    dynamicNodes.set(id, entry);

    return entry;
  };

  const registerInsertedSubtree = (
    node: JsonElementNode,
    parentId: string | null
  ) => {
    const nodeInline = isInline(node);
    const id =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

    if (id !== null) {
      dynamicNodes.set(id, {
        children: [...node.children],
        isInline: nodeInline,
        parentId,
      });
    }

    const nextParent = id ?? parentId;

    for (const child of node.children) {
      if (isElementNode(child)) {
        registerInsertedSubtree(child, nextParent);
      }
    }
  };

  const collectAncestorBlockIds = (id: string): string[] => {
    const result: string[] = [];
    const seen = new Set<string>();
    let currentId: string | null = id;

    while (currentId !== null && !seen.has(currentId)) {
      seen.add(currentId);
      const dyn = dynamicNodes.get(currentId);

      if (dyn) {
        if (!dyn.isInline) result.push(currentId);
        currentId = dyn.parentId;
        continue;
      }

      const found = resolveBefore(currentId);

      if (!found) {
        result.push(currentId);
        break;
      }
      if (!isInline(found.node)) {
        result.push(currentId);
      }
      for (let i = found.ancestors.length - 1; i >= 0; i -= 1) {
        const ancestor = found.ancestors[i];

        if (!ancestor) continue;
        const ancestorId =
          typeof ancestor.id === 'string' && ancestor.id.length > 0
            ? ancestor.id
            : null;

        if (ancestorId === null || seen.has(ancestorId)) continue;
        seen.add(ancestorId);
        if (!isInline(ancestor)) {
          result.push(ancestorId);
        }
        const ancestorDyn = dynamicNodes.get(ancestorId);

        if (ancestorDyn) {
          currentId = ancestorDyn.parentId;
          break;
        }
        currentId = null;
      }
      if (found.ancestors.length === 0) break;
    }

    return result;
  };

  const addOwningBlock = (id: string) => {
    const chain = collectAncestorBlockIds(id);

    if (chain.length === 0) {
      blockIds.add(id);
      blockIdsWithAncestors.add(id);

      return;
    }
    const firstBlock = chain[0];

    if (firstBlock !== undefined) {
      blockIds.add(firstBlock);
    }
    for (const ancestorId of chain) {
      blockIdsWithAncestors.add(ancestorId);
    }
  };

  const addAncestorsOnly = (id: string) => {
    for (const ancestorId of collectAncestorBlockIds(id)) {
      blockIdsWithAncestors.add(ancestorId);
    }
  };

  const addElementSubtreeBlocks = (node: JsonNode) => {
    if (!isElementNode(node)) return;

    const id =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

    if (id !== null && !isInline(node)) {
      blockIds.add(id);
      blockIdsWithAncestors.add(id);
    }
    for (const child of node.children) {
      addElementSubtreeBlocks(child);
    }
  };

  const addSubtreeBlocksById = (id: string) => {
    const visited = new Set<string>();
    const visit = (nodeId: string) => {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);

      const dyn = dynamicNodes.get(nodeId);

      if (dyn) {
        if (!dyn.isInline) {
          blockIds.add(nodeId);
          blockIdsWithAncestors.add(nodeId);
        }
        for (const child of dyn.children) {
          if (isElementNode(child)) {
            if (typeof child.id === 'string' && child.id.length > 0) {
              visit(child.id);
            } else {
              addElementSubtreeBlocks(child);
            }
          }
        }

        return;
      }

      const found = resolveBefore(nodeId);

      if (!found) {
        blockIds.add(nodeId);
        blockIdsWithAncestors.add(nodeId);

        return;
      }
      if (!isInline(found.node)) {
        blockIds.add(nodeId);
        blockIdsWithAncestors.add(nodeId);
      }
      for (const child of found.node.children) {
        if (isElementNode(child)) {
          if (typeof child.id === 'string' && child.id.length > 0) {
            visit(child.id);
          } else {
            addElementSubtreeBlocks(child);
          }
        }
      }
    };

    visit(id);
  };

  const hasBlockChildren = (children: readonly JsonNode[]): boolean =>
    children.some((child) => isElementNode(child) && !isInline(child));

  for (const step of steps) {
    switch (step.op) {
      case 'insert_text':
      case 'delete_text':
      case 'format_text': {
        addOwningBlock(step.target);
        break;
      }
      case 'set_props': {
        addOwningBlock(step.id);
        break;
      }
      case 'wrap_inline': {
        addOwningBlock(step.target);
        registerInsertedSubtree(step.node, step.target);
        break;
      }
      case 'unwrap_inline': {
        addOwningBlock(step.parent);
        addOwningBlock(step.id);
        break;
      }
      case 'insert_node': {
        const parentId = 'id' in step.to ? step.to.id : null;
        const nodeIsInline = isInline(step.node) || 'offset' in step.to;

        registerInsertedSubtree(step.node, parentId);
        if (parentId !== null) {
          const parentEntry = materializeDynamic(parentId);

          if (parentEntry && 'index' in step.to) {
            const idx = Math.max(
              0,
              Math.min(step.to.index, parentEntry.children.length)
            );

            parentEntry.children.splice(idx, 0, step.node);
          }
        }
        if (nodeIsInline) {
          if (parentId !== null) addOwningBlock(parentId);
        } else {
          if (parentId !== null) addAncestorsOnly(parentId);
          addElementSubtreeBlocks(step.node);
        }
        break;
      }
      case 'remove_node': {
        addOwningBlock(step.id);
        addSubtreeBlocksById(step.id);
        const entry = materializeDynamic(step.id);

        if (entry?.parentId) {
          const parentEntry = materializeDynamic(entry.parentId);

          if (parentEntry) {
            parentEntry.children = parentEntry.children.filter(
              (child) => !(isElementNode(child) && child.id === step.id)
            );
          }
        }
        break;
      }
      case 'move_node': {
        addOwningBlock(step.id);
        addSubtreeBlocksById(step.id);
        const entry = materializeDynamic(step.id);
        const oldParentId = entry?.parentId ?? null;
        const nextParentId = 'id' in step.to ? step.to.id : null;

        if (nextParentId !== null) {
          if (entry?.isInline || 'offset' in step.to) {
            addOwningBlock(nextParentId);
          } else {
            addAncestorsOnly(nextParentId);
          }
        }
        let movedNode: JsonNode | undefined;

        if (oldParentId !== null) {
          const oldParent = materializeDynamic(oldParentId);

          if (oldParent) {
            const oldIndex = oldParent.children.findIndex(
              (child) => isElementNode(child) && child.id === step.id
            );

            if (oldIndex !== -1) {
              movedNode = oldParent.children[oldIndex];
              oldParent.children.splice(oldIndex, 1);
            }
          }
        }
        if (movedNode === undefined) {
          const found = resolveBefore(step.id);

          movedNode = found?.node ?? {
            children: entry ? entry.children : [],
            id: step.id,
            type: '',
          };
        }
        if (nextParentId !== null) {
          const nextParent = materializeDynamic(nextParentId);

          if (nextParent && 'index' in step.to) {
            const idx = Math.max(
              0,
              Math.min(step.to.index, nextParent.children.length)
            );

            nextParent.children.splice(idx, 0, movedNode);
          }
        }
        if (entry) {
          entry.parentId = nextParentId;
        }
        break;
      }
      case 'split_node': {
        addOwningBlock(step.id);
        const source = materializeDynamic(step.id);

        if (source) {
          if (hasBlockChildren(source.children)) {
            const splitAt = Math.max(
              0,
              Math.min(step.at, source.children.length)
            );
            const tail = source.children.slice(splitAt);

            source.children = source.children.slice(0, splitAt);
            dynamicNodes.set(step.newId, {
              children: tail,
              isInline: source.isInline,
              parentId: source.parentId,
            });
            for (const child of tail) {
              if (isElementNode(child)) {
                if (typeof child.id === 'string' && child.id.length > 0) {
                  const childDyn = materializeDynamic(child.id);

                  if (childDyn) childDyn.parentId = step.newId;
                  addSubtreeBlocksById(child.id);
                } else {
                  addElementSubtreeBlocks(child);
                }
              }
            }
          } else {
            dynamicNodes.set(step.newId, {
              children: [],
              isInline: source.isInline,
              parentId: source.parentId,
            });
          }
          if (source.parentId !== null) {
            const parent = materializeDynamic(source.parentId);

            if (parent) {
              const sourceIdx = parent.children.findIndex(
                (child) => isElementNode(child) && child.id === step.id
              );
              const splitSibling: JsonElementNode = {
                children: dynamicNodes.get(step.newId)?.children ?? [],
                id: step.newId,
                type: '',
              };

              if (sourceIdx !== -1) {
                parent.children.splice(sourceIdx + 1, 0, splitSibling);
              } else {
                parent.children.push(splitSibling);
              }
            }
          }
        }
        addOwningBlock(step.newId);
        break;
      }
      case 'join_nodes': {
        addOwningBlock(step.target);
        addOwningBlock(step.source);
        const source = materializeDynamic(step.source);
        const target = materializeDynamic(step.target);

        if (source && hasBlockChildren(source.children)) {
          for (const child of source.children) {
            if (isElementNode(child)) {
              if (typeof child.id === 'string' && child.id.length > 0) {
                const childDyn = materializeDynamic(child.id);

                if (childDyn) childDyn.parentId = step.target;
                addSubtreeBlocksById(child.id);
              } else {
                addElementSubtreeBlocks(child);
              }
            }
          }
          if (target) {
            target.children.push(...source.children);
          }
          source.children = [];
        }
        break;
      }
      case 'create_root': {
        const created = after ? readRootChildren(after, step.root) : undefined;

        if (created) {
          for (const node of created) addElementSubtreeBlocks(node);
        }
        break;
      }
      case 'delete_root': {
        const deleted = before
          ? readRootChildren(before, step.root)
          : undefined;

        if (deleted) {
          for (const node of deleted) addElementSubtreeBlocks(node);
        }
        break;
      }
      case 'patch_record': {
        break;
      }
    }
  }

  return Object.freeze({
    blockIds,
    blockIdsWithAncestors,
    usage: Object.freeze({
      bytes,
      ops,
      touchedBlocks: blockIds.size,
    }),
  });
};

/** Measures `bytes`, `ops`, and `touchedBlocks` for one canonical `DocumentChange`. */
export const measureMutationBudget = (
  changeOrJson: DocumentChange | DocumentChangeJson,
  options?: MeasureMutationBudgetOptions
): MutationBudgetUsage => collectMutationFootprint(changeOrJson, options).usage;

/** Evaluates one `DocumentChange` against a `MutationBudget` in deterministic order (`bytes` -> `ops` -> `touchedBlocks`). */
export const evaluateMutationBudget = (
  changeOrJson: DocumentChange | DocumentChangeJson,
  budget: MutationBudget,
  options?: MeasureMutationBudgetOptions
): MutationBudgetResult => {
  const valid = validateMutationBudget(budget);
  const usage = measureMutationBudget(changeOrJson, options);

  if (valid.maxBytes !== undefined && usage.bytes > valid.maxBytes) {
    return Object.freeze({
      exceeded: 'bytes',
      limit: valid.maxBytes,
      ok: false,
      usage,
    });
  }
  if (valid.maxOps !== undefined && usage.ops > valid.maxOps) {
    return Object.freeze({
      exceeded: 'ops',
      limit: valid.maxOps,
      ok: false,
      usage,
    });
  }
  if (
    valid.maxTouchedBlocks !== undefined &&
    usage.touchedBlocks > valid.maxTouchedBlocks
  ) {
    return Object.freeze({
      exceeded: 'touchedBlocks',
      limit: valid.maxTouchedBlocks,
      ok: false,
      usage,
    });
  }

  return Object.freeze({ ok: true, usage });
};

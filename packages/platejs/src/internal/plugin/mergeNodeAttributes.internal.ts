import { clsx } from 'clsx';

import type { GetInjectNodePropsReturnType } from '../../lib/plugin';
import type { UnknownObject } from '../../lib/types/UnknownObject';

type NodeRefCleanup = () => void;
type NodeRefCallback = (node: unknown) => NodeRefCleanup | void;
type NodeRefObject = { current: unknown };
type NodeRef = NodeRefCallback | NodeRefObject;

const COMPOSED_NODE_REF_CACHE = new WeakMap<
  NodeRef,
  WeakMap<NodeRef, NodeRefCallback>
>();

const isNodeRef = (value: unknown): value is NodeRef =>
  typeof value === 'function' ||
  (typeof value === 'object' && value !== null && 'current' in value);

const assignNodeRef = (ref: NodeRef, node: unknown) => {
  if (typeof ref === 'function') return ref(node);

  ref.current = node;
};

const composeNodeRefs = (first: NodeRef, second: NodeRef): NodeRefCallback => {
  let secondMap = COMPOSED_NODE_REF_CACHE.get(first);

  if (!secondMap) {
    secondMap = new WeakMap();
    COMPOSED_NODE_REF_CACHE.set(first, secondMap);
  }

  const cached = secondMap.get(second);

  if (cached) return cached;

  const composed: NodeRefCallback = (node) => {
    const firstCleanup = assignNodeRef(first, node);
    const secondCleanup = assignNodeRef(second, node);

    return typeof firstCleanup === 'function' ||
      typeof secondCleanup === 'function'
      ? () => {
          if (typeof firstCleanup === 'function') firstCleanup();
          else assignNodeRef(first, null);
          if (typeof secondCleanup === 'function') secondCleanup();
          else assignNodeRef(second, null);
        }
      : undefined;
  };

  secondMap.set(second, composed);

  return composed;
};

const isStyleObject = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const mergeStyleObjects = (
  base: unknown,
  next: unknown
): Record<string, unknown> | undefined => {
  const hasBase = isStyleObject(base);
  const hasNext = isStyleObject(next);

  if (!hasBase && !hasNext) return undefined;

  const merged: Record<string, unknown> = {};

  if (hasBase) {
    for (const [key, value] of Object.entries(base)) {
      if (value !== undefined) merged[key] = value;
    }
  }
  if (hasNext) {
    for (const [key, value] of Object.entries(next)) {
      if (value !== undefined) merged[key] = value;
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
};

/**
 * Merge node HTML attributes without letting `undefined` values delete earlier
 * host attributes such as Plite's `ref` or `data-editor-*` markers.
 */
export const mergeNodeAttributes = <T extends UnknownObject>(
  base: T | undefined,
  next: UnknownObject | undefined
): T & GetInjectNodePropsReturnType => {
  if (!next) {
    return (base ? { ...base } : {}) as T & GetInjectNodePropsReturnType;
  }

  const merged: UnknownObject = base ? { ...base } : {};

  for (const [key, value] of Object.entries(next)) {
    if (key === 'className' || key === 'style' || value === undefined) continue;
    if (
      key === 'ref' &&
      isNodeRef(merged.ref) &&
      isNodeRef(value) &&
      merged.ref !== value
    ) {
      merged.ref = composeNodeRefs(merged.ref, value);
      continue;
    }
    merged[key] = value;
  }

  const className =
    clsx(
      base?.className as string | undefined,
      next.className as string | undefined
    ) || undefined;

  if (className) merged.className = className;
  else delete merged.className;

  const style = mergeStyleObjects(base?.style, next.style);

  if (style) merged.style = style;
  else delete merged.style;

  return merged as T & GetInjectNodePropsReturnType;
};

/** Remove `undefined` attribute entries and empty `style` objects before JSX spread. */
export const finalizeNodeAttributes = <T extends UnknownObject>(
  attributes: T
): T => {
  for (const key of Object.keys(attributes)) {
    if (attributes[key] === undefined) {
      delete attributes[key];
    }
  }

  if (
    isStyleObject(attributes.style) &&
    Object.keys(attributes.style).length === 0
  ) {
    delete attributes.style;
  }

  return attributes;
};

/** True when a schema mark property holds an active value, including numeric `0`. */
export const isMarkActive = (
  node: Readonly<Record<string, unknown>>,
  key: string
): boolean =>
  Object.hasOwn(node, key) &&
  node[key] !== false &&
  node[key] !== undefined &&
  node[key] !== null;

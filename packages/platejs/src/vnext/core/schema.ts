import { cloneValue, getNodeAt, pathCompare, pathEquals } from './clone';
import type { Descendant, ElementNode, Path, Point } from './types';
import { isElementNode, isTextNode } from './types';

/** Schema descriptor declaring content rules, inline, void, properties, and allowed marks. */
export interface NodeSchema {
  readonly content?: string;
  readonly contentRoots?: readonly string[];
  readonly defaultChild?: string;
  readonly group?: string;
  readonly inline?: boolean;
  readonly marks?: readonly string[] | '_';
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly type: string;
  readonly void?: boolean;
}

/** Compiled lookup table for inline and void node classifications. */
export interface CompiledSchema {
  readonly allowsElementType: (
    parentType: string,
    childType: string
  ) => boolean;
  readonly canInsert: (parentType: string, childType: string) => boolean;
  readonly canPlace: (nodes: any, options?: Record<string, unknown>) => boolean;
  readonly canWrap: (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: any
  ) => boolean;
  readonly createDefaultChild: (...args: any[]) => any;
  readonly element: (...args: any[]) => any;
  readonly getVocabulary: (...args: any[]) => any;
  readonly hasPropertyValidators?: boolean;
  readonly identity: any;
  readonly isBlock: (node: ElementNode | string) => boolean;
  readonly isBlockContent: (...args: any[]) => boolean;
  readonly isInline: (type: ElementNode | string) => boolean;
  readonly isVoid: (type: ElementNode | string) => boolean;
  readonly nodes: ReadonlyMap<string, NodeSchema>;
  readonly property: (...args: any[]) => any;
  readonly validateNodeProps?: (node: ElementNode) => boolean;
  readonly [key: string]: unknown;
}

interface ParsedContentRule {
  readonly allowAllElements: boolean;
  readonly allowBlocks: boolean;
  readonly allowInline: boolean;
  readonly allowNone: boolean;
  readonly allowText: boolean;
  readonly explicitTokens: ReadonlySet<string>;
  readonly firstConcreteToken: string | null;
}

function parseContentExpression(content: string): ParsedContentRule {
  const trimmed = content.trim();
  if (trimmed.length === 0 || trimmed === 'none') {
    return {
      allowAllElements: false,
      allowBlocks: false,
      allowInline: false,
      allowNone: true,
      allowText: false,
      explicitTokens: new Set(),
      firstConcreteToken: null,
    };
  }
  const rawTokens = trimmed
    .replaceAll(/[()|+?*]/g, ' ')
    .replaceAll(/\{\s*\d+\s*(?:,\s*\d*\s*)?\}/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0);

  let allowBlocks = false;
  let allowInline = false;
  let allowText = false;
  const explicitTokens = new Set<string>();
  let firstConcreteToken: string | null = null;

  for (const tok of rawTokens) {
    if (tok === 'text') {
      allowText = true;
    } else if (tok === 'inline') {
      allowInline = true;
      allowText = true;
    } else if (tok === 'block') {
      allowBlocks = true;
    } else {
      explicitTokens.add(tok);
      if (firstConcreteToken === null) firstConcreteToken = tok;
    }
  }

  return {
    allowAllElements: false,
    allowBlocks,
    allowInline,
    allowNone: false,
    allowText,
    explicitTokens,
    firstConcreteToken,
  };
}

function validatePropertyValue(descriptor: unknown, value: unknown): boolean {
  if (!descriptor || typeof descriptor !== 'object') return true;
  const desc = descriptor as Record<string, unknown>;
  const opts =
    desc.opts && typeof desc.opts === 'object'
      ? (desc.opts as Record<string, unknown>)
      : desc;
  const required = opts.required === true || desc.required === true;
  if (value === undefined) {
    return !required;
  }
  const kind = typeof desc.kind === 'string' ? desc.kind : undefined;
  if (kind === 'string' && typeof value !== 'string') return false;
  if (
    kind === 'number' &&
    (typeof value !== 'number' || !Number.isFinite(value))
  ) {
    return false;
  }
  if (kind === 'boolean' && typeof value !== 'boolean') return false;
  if (kind === 'array' && !Array.isArray(value)) return false;
  if (
    kind === 'object' &&
    (typeof value !== 'object' || value === null || Array.isArray(value))
  ) {
    return false;
  }
  if (
    kind === 'enum' &&
    Array.isArray(desc.values) &&
    !desc.values.includes(value)
  ) {
    return false;
  }
  const validateFn =
    typeof desc.opts === 'function'
      ? (desc.opts as (v: unknown) => boolean)
      : typeof opts.validate === 'function'
        ? (opts.validate as (v: unknown) => boolean)
        : typeof desc.validate === 'function'
          ? (desc.validate as (v: unknown) => boolean)
          : null;
  if (validateFn && !validateFn(value)) return false;
  return true;
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(defs: readonly NodeSchema[]): CompiledSchema {
  const map = new Map<string, NodeSchema>();
  const contentRules = new Map<string, ParsedContentRule>();
  const propertyMaps = new Map<string, Readonly<Record<string, unknown>>>();
  const groupMembers = new Map<string, Set<string>>();

  for (const def of defs) {
    map.set(def.type, def);
    if (typeof def.content === 'string') {
      contentRules.set(def.type, parseContentExpression(def.content));
    }
    if (def.properties && Object.keys(def.properties).length > 0) {
      propertyMaps.set(def.type, def.properties);
    }
    if (typeof def.group === 'string') {
      for (const g of def.group.split(/\s+/)) {
        if (!g) continue;
        let set = groupMembers.get(g);
        if (!set) {
          set = new Set();
          groupMembers.set(g, set);
        }
        set.add(def.type);
      }
    }
  }

  const typeOf = (input: ElementNode | string): string =>
    typeof input === 'string' ? input : input.type;

  const isInline = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.inline === true;

  const isVoid = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.void === true;

  const isBlock = (input: ElementNode | string): boolean => !isInline(input);

  const allowsElementType = (
    parentType: string,
    childType: string
  ): boolean => {
    const parentDef = map.get(parentType);
    if (!parentDef) return true;
    if (parentDef.void === true) return false;
    const rule = contentRules.get(parentType);
    if (!rule) return true;
    if (rule.allowNone) return false;
    if (rule.allowAllElements) return true;
    if (childType === 'text') return rule.allowText;

    const childDef = map.get(childType);
    const childIsInline = childDef?.inline === true;
    if (rule.allowBlocks && !childIsInline) return true;
    if (rule.allowInline && childIsInline) return true;
    if (rule.explicitTokens.has(childType)) return true;
    if (childDef?.group) {
      for (const g of childDef.group.split(/\s+/)) {
        if (rule.explicitTokens.has(g)) return true;
      }
    }
    return false;
  };

  const canInsert = (parentType: string, childType: string): boolean =>
    allowsElementType(parentType, childType);

  const canPlace = (
    nodes: unknown,
    options?: Record<string, unknown>
  ): boolean => {
    const parentRaw = options?.parentType ?? options?.parent;
    const parentType =
      typeof parentRaw === 'string'
        ? parentRaw
        : parentRaw &&
            typeof parentRaw === 'object' &&
            'type' in parentRaw &&
            typeof (parentRaw as { type?: unknown }).type === 'string'
          ? (parentRaw as { type: string }).type
          : undefined;
    if (!parentType) return true;
    const list = Array.isArray(nodes) ? nodes : [nodes];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (isTextNode(item as Descendant)) {
        const rule = contentRules.get(parentType);
        if (rule && !rule.allowText && !rule.allowInline) return false;
        continue;
      }
      if (
        'type' in item &&
        typeof (item as ElementNode).type === 'string' &&
        !allowsElementType(parentType, (item as ElementNode).type)
      ) {
        return false;
      }
    }
    return true;
  };

  const canWrap = (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: unknown
  ): boolean => {
    const wType =
      typeof wrapperType === 'string'
        ? wrapperType
        : wrapperType && typeof wrapperType.type === 'string'
          ? wrapperType.type
          : '';
    if (!wType) return false;
    if (isVoid(wType)) return false;
    if (childType === undefined) return !isInline(wType);
    const items = Array.isArray(childType) ? childType : [childType];
    for (const item of items) {
      const cType =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object' && typeof item.type === 'string'
            ? item.type
            : '';
      if (cType && !allowsElementType(wType, cType)) return false;
    }
    return true;
  };

  const isBlockContent = (input?: ElementNode | string): boolean => {
    if (input === undefined) return true;
    const t = typeOf(input);
    const def = map.get(t);
    if (!def) return true;
    if (def.void === true) return false;
    const rule = contentRules.get(t);
    if (!rule) return !isInline(t);
    return (
      rule.allowBlocks ||
      Array.from(rule.explicitTokens).some((tok) => {
        const memberDef = map.get(tok);
        return memberDef ? memberDef.inline !== true : tok !== 'inline';
      })
    );
  };

  const createDefaultChild = (parentType?: string | ElementNode) => {
    const pType =
      typeof parentType === 'string'
        ? parentType
        : parentType && typeof parentType.type === 'string'
          ? parentType.type
          : undefined;
    if (pType) {
      const def = map.get(pType);
      if (def?.defaultChild) {
        return { children: [{ text: '' }], type: def.defaultChild };
      }
      const rule = contentRules.get(pType);
      if (rule) {
        if (
          rule.allowText &&
          !rule.allowBlocks &&
          rule.explicitTokens.size === 0
        ) {
          return { text: '' };
        }
        if (rule.firstConcreteToken) {
          const groupSet = groupMembers.get(rule.firstConcreteToken);
          const concreteType = groupSet
            ? (groupSet.values().next().value ?? rule.firstConcreteToken)
            : rule.firstConcreteToken;
          return { children: [{ text: '' }], type: concreteType };
        }
      }
    }
    return { children: [{ text: '' }], type: 'paragraph' };
  };

  const property = (nodeTypeOrName: string, propName?: string): unknown => {
    if (propName !== undefined) {
      const props = propertyMaps.get(nodeTypeOrName);
      return props && Object.hasOwn(props, propName)
        ? props[propName]
        : undefined;
    }
    for (const props of propertyMaps.values()) {
      if (Object.hasOwn(props, nodeTypeOrName)) {
        return props[nodeTypeOrName];
      }
    }
    return undefined;
  };

  const vocabulary = Object.freeze({
    elements: Object.freeze(Array.from(map.keys())),
    groups: Object.freeze(
      Object.fromEntries(
        Array.from(groupMembers.entries()).map(([k, v]) => [
          k,
          Object.freeze(Array.from(v)),
        ])
      )
    ),
    nodes: map,
  });

  const hasPropertyValidators = propertyMaps.size > 0;
  const validateNodeProps = (node: ElementNode): boolean => {
    if (!hasPropertyValidators) return true;
    const props = propertyMaps.get(node.type);
    if (!props) return true;
    const rec = node as Readonly<Record<string, unknown>>;
    for (const [k, desc] of Object.entries(props)) {
      const val = Object.hasOwn(rec, k) ? rec[k] : undefined;
      if (!validatePropertyValue(desc, val)) return false;
    }
    return true;
  };

  return {
    allowsElementType,
    canInsert,
    canPlace,
    canWrap,
    createDefaultChild,
    element: (type: string) => map.get(type),
    getVocabulary: () => vocabulary,
    hasPropertyValidators,
    identity: {
      elements: vocabulary.elements,
      fingerprint: vocabulary.elements.join(','),
    },
    isBlock,
    isBlockContent,
    isInline,
    isVoid,
    nodes: map,
    property,
    validateNodeProps,
  };
}

/** Extracted document fragment with open start and end depths for clipboard ops. */
export interface Slice {
  readonly fragment: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
}

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  if (cmp !== 0) return cmp;
  if (a.offset < b.offset) return -1;
  if (a.offset > b.offset) return 1;
  return 0;
}

function sliceNodesRange(
  nodes: readonly Descendant[],
  prefix: Path,
  from: Point | null,
  to: Point | null
): Descendant[] {
  if (nodes.length === 0) return [];
  const depth = prefix.length;
  const startIdx = from ? from.path[depth] : 0;
  const endIdx = to ? to.path[depth] : nodes.length - 1;
  if (startIdx === undefined || endIdx === undefined) return [];

  const out: Descendant[] = [];
  const lo = Math.max(0, startIdx);
  const hi = Math.min(nodes.length - 1, endIdx);

  for (let i = lo; i <= hi; i += 1) {
    const node = nodes[i];
    const curPath = [...prefix, i];
    const isStart = from !== null && i === startIdx;
    const isEnd = to !== null && i === endIdx;

    if (isTextNode(node)) {
      const startOff =
        isStart && pathEquals(curPath, from.path) ? from.offset : 0;
      const endOff =
        isEnd && pathEquals(curPath, to.path) ? to.offset : node.text.length;
      out.push({
        ...cloneValue(node),
        text: node.text.slice(startOff, endOff),
      });
      continue;
    }

    if (!isStart && !isEnd) {
      out.push(cloneValue(node));
      continue;
    }

    // Pass null on unbounded edge so nested subtrees (blockquote > p, inline links) stay completely intact.
    const subFrom: Point | null =
      isStart && from.path.length > curPath.length ? from : null;
    const subTo: Point | null =
      isEnd && to.path.length > curPath.length ? to : null;

    const slicedChildren = sliceNodesRange(
      node.children,
      curPath,
      subFrom,
      subTo
    );
    out.push({
      ...cloneValue(node),
      children: slicedChildren.length > 0 ? slicedChildren : [{ text: '' }],
    });
  }

  return out;
}

/** Extracts a normalized document Slice between two document points. */
export function extractSlice(
  children: readonly Descendant[],
  start: Point,
  end: Point
): Slice {
  const [from, to] =
    comparePoints(start, end) <= 0 ? [start, end] : [end, start];

  // Single-leaf fast lane
  if (pathEquals(from.path, to.path)) {
    const leaf = getNodeAt(children, from.path);
    if (leaf && isTextNode(leaf)) {
      return {
        fragment: [
          {
            ...cloneValue(leaf),
            text: leaf.text.slice(from.offset, to.offset),
          },
        ],
        openEnd: 0,
        openStart: 0,
      };
    }
  }

  const fragment = sliceNodesRange(children, [], from, to);
  let lcaDepth = 0;
  while (
    lcaDepth < from.path.length - 1 &&
    lcaDepth < to.path.length - 1 &&
    from.path[lcaDepth] === to.path[lcaDepth]
  ) {
    lcaDepth += 1;
  }
  const openStart = Math.max(0, from.path.length - lcaDepth - 1);
  const openEnd = Math.max(0, to.path.length - lcaDepth - 1);
  return {
    fragment,
    openEnd,
    openStart,
  };
}

function normalizeElementChildren(
  nodes: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] {
  const out: Descendant[] = [];
  for (let j = 0; j < nodes.length; j += 1) {
    const child = nodes[j];
    if (isTextNode(child)) {
      out.push(child);
      continue;
    }
    const normalizedChild = schema?.isVoid(child.type)
      ? {
          ...child,
          children:
            child.children.length === 1 && isTextNode(child.children[0])
              ? child.children
              : [{ text: '' }],
        }
      : {
          ...child,
          children: normalizeElementChildren(child.children, schema),
        };
    if (schema?.isInline(child.type)) {
      if (out.length === 0 || !isTextNode(out.at(-1))) {
        out.push({ text: '' });
      }
      out.push(normalizedChild);
      if (j + 1 >= nodes.length || !isTextNode(nodes[j + 1])) {
        out.push({ text: '' });
      }
    } else {
      out.push(normalizedChild);
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

// Ensures every element recursively has at least one child leaf and inline/void invariants hold.
/** Ensures elements maintain non-empty leaves and inline boundary text nodes. */
export function normalizeChildren(
  children: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] {
  if (children.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  return normalizeElementChildren(children, schema);
}

/** Clamps a descendant path to the first child leaf of an enclosing void node. */
export function clampPathToVoid(
  children: readonly Descendant[],
  path: Path,
  schema: CompiledSchema
): Path {
  for (let depth = 1; depth <= path.length; depth += 1) {
    const sub = path.slice(0, depth);
    const node = getNodeAt(children, sub);
    if (node && isElementNode(node) && schema.isVoid(node.type)) {
      return [...sub, 0];
    }
  }
  return path;
}

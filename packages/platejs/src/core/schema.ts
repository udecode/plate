import {
  hasSameLeafMarks,
  cloneValue,
  comparePoints,
  getNodeAt,
  pathEquals,
} from './clone';
import {
  asObject,
  asString,
  failErr,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from './plugin-utils';
import { fnv1a64Hex } from './schema-targets';
import { isNonNegativeSafeInt } from './step-validate';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Point,
} from './types';
import { isElementNode, isTextNode } from './types';

export { compileSchema } from './validate';

/** Error thrown when a document or plugin violates schema validation rules. */
export class EditorSchemaValidationError extends Error {
  readonly diagnostics: readonly unknown[];
  constructor(message: string, diagnostics: readonly unknown[] = []) {
    super(message);
    this.diagnostics = diagnostics;
    this.name = 'EditorSchemaValidationError';
  }
}

export function schemaError(message: string): never {
  throw new EditorSchemaValidationError(message);
}

export function assertValidRootKey(key: string) {
  if (key.includes('*')) {
    schemaError(`Root key "${key}" must not contain wildcard "*".`);
  }
}

/** Optional schema identity configuration passed to `createEditor`. */
export interface SchemaIdentityConfig {
  readonly fingerprint?: string;
  readonly id?: string;
  readonly kind?: 'anonymous' | 'derived' | 'named';
  readonly version?: number;
  readonly [key: string]: unknown;
}

/** Schema identity descriptor returned by `schema.identity()`. */
export type SchemaIdentity =
  | Readonly<{
      readonly elements?: readonly string[];
      readonly fingerprint: string;
      readonly id: string;
      readonly kind: 'named';
      readonly version: number;
    }>
  | Readonly<{
      readonly elements?: readonly string[];
      readonly fingerprint?: string;
      readonly id?: string;
      readonly kind: 'anonymous' | 'derived';
      readonly version?: number;
    }>;

/** Callable schema identity preserving property access for backwards compatibility. */
export type CompiledSchemaIdentity = (() => SchemaIdentity) & SchemaIdentity;

/** Schema descriptor declaring content rules, inline, void, properties, and allowed marks. */
export interface NodeSchema {
  readonly blockContent?: boolean;
  readonly content?: string;
  readonly contentMax?: number;
  readonly contentMin?: number;
  readonly contentPrefix?: readonly CompiledRootPrefixSlot[];
  readonly contentRoots?: readonly string[] | Readonly<Record<string, unknown>>;
  readonly defaultChild?: string;
  readonly excludedChildren?: readonly string[];
  readonly group?: string;
  readonly groups?: readonly string[];
  readonly inline?: boolean;
  readonly isolating?: boolean;
  readonly markableVoid?: boolean;
  readonly marks?: readonly string[] | '_';
  readonly object?: boolean;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly readOnly?: boolean;
  readonly selectable?: boolean;
  readonly structure?: Readonly<Record<string, unknown>>;
  readonly slice?: {
    readonly endMatter?: boolean;
    readonly plainText?: boolean;
    readonly preserveContext?: boolean;
    readonly replaceWhenCovered?: boolean;
  };
  readonly type: string;
  readonly void?: boolean;
}

/** Required prefix slot declared via `schema.content.prefix(...)`. */
export interface CompiledRootPrefixSlot {
  readonly properties: Readonly<Record<string, unknown>>;
  readonly type: string;
}

/** Parsed root prefix layout constraint attached to `CompiledSchema`. */
export interface CompiledRootConstraint {
  readonly prefix: readonly CompiledRootPrefixSlot[];
  readonly remainderDefault?: Readonly<{
    readonly properties?: Readonly<Record<string, unknown>>;
    readonly type: string;
  }>;
  readonly remainderMin: number;
  readonly repair?: (draft: import('./tx-types').TxDraft) => void;
}

/** Compiled lookup table for inline and void node classifications. */
export interface CompiledSchema {
  readonly allowsElementType: (
    parentType: string,
    childType: string
  ) => boolean;
  readonly applyNodePropertyDefaults?: <T extends Descendant>(node: T) => T;
  readonly assertDocument: (
    doc: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => DocumentValue;
  readonly assertFragment: (nodes: readonly Descendant[]) => void;
  readonly create: (
    type: string | { readonly key: string },
    props?: Readonly<Record<string, unknown>>
  ) => ElementNode;
  readonly inlineRepair?: InlineRepairHooks;
  readonly isElementTypeInGroup: (type: string, group: string) => boolean;
  readonly canInsert: (
    parentType: string,
    childType: string,
    root?: string
  ) => boolean;
  readonly canPlace: (nodes: any, options?: Record<string, unknown>) => boolean;
  readonly canWrap: (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: any
  ) => boolean;
  readonly createDefaultChild: (...args: any[]) => any;
  readonly element: (...args: any[]) => any;
  readonly findForbiddenContentRootType?: (
    ownerType: string,
    slot: string,
    nodes: readonly Descendant[],
    parentDepth?: number
  ) => string | null;
  readonly getElementBehavior: (type: ElementNode | string) => {
    readonly atom: boolean;
    readonly voidKind?: 'inline' | 'block' | 'markable-inline';
    readonly markableVoid?: boolean;
    readonly inline: boolean;
    readonly readOnly: boolean;
    readonly selectable: boolean;
    readonly void: boolean;
  };
  readonly getElementContentRoots: {
    (element: ElementNode): Readonly<Record<string, string>>;
    (type: string): Readonly<Record<string, unknown>>;
    (type: ElementNode | string): Readonly<Record<string, unknown>>;
  };
  readonly getElementSlicePolicy?: (type: ElementNode | string) => {
    readonly endMatter: boolean;
    readonly plainText: boolean;
    readonly preserveContext: boolean;
    readonly replaceWhenCovered: boolean;
  };
  readonly getVocabulary: (...args: any[]) => any;
  readonly hasPropertyDefaults?: boolean;
  readonly hasPropertyValidators?: boolean;
  readonly identity: CompiledSchemaIdentity;
  readonly isBlock: (node: ElementNode | string) => boolean;
  readonly isBlockContent: (...args: any[]) => boolean;
  readonly isInline: (type: ElementNode | string) => boolean;
  readonly isObject: (type: ElementNode | string) => boolean;
  readonly isVoid: (type: ElementNode | string) => boolean;
  readonly nodes: ReadonlyMap<string, NodeSchema>;
  readonly property: (...args: any[]) => any;
  readonly hasNamedRoots?: boolean;
  readonly rootConstraint?: CompiledRootConstraint;
  readonly rootMax?: number;
  readonly rootMin?: number;
  readonly validateRecord?: (collection: string, value: unknown) => void;
  readonly validateNodeProps?: (
    node: ElementNode,
    report?: (property: string) => void
  ) => boolean;
  readonly [key: string]: unknown;
}

export const resolveTypeName = (v: unknown) =>
  asString(v) ?? asString(asObject(v)?.type);

export const fnv1a64SchemaHex = (input: string) =>
  `fnv1a64:${fnv1a64Hex(input)}`;
export const isNamedSchemaConfig = (
  config?: SchemaIdentityConfig
): config is SchemaIdentityConfig & { id: string } =>
  isObj(config) && !!nonEmptyString(config.id);
export const schemaVersion = (config: SchemaIdentityConfig) =>
  typeof config.version === 'number' ? config.version : 1;

/** Computes a deterministic `fnv1a64:...` schema fingerprint shared across core and migrations. */
export function computeSchemaFingerprint(
  elements: readonly string[],
  schemaConfig?: SchemaIdentityConfig
): string {
  const sorted = [...new Set(elements)].sort();
  const named = isNamedSchemaConfig(schemaConfig);
  const id = named
    ? `${schemaConfig.id}@${schemaVersion(schemaConfig)}`
    : 'derived';
  let rootKey = '';
  if (schemaConfig?.root !== undefined) {
    try {
      rootKey = `|root:${JSON.stringify(schemaConfig.root)}`;
    } catch {
      rootKey = '|root:custom';
    }
  }
  let canonical = `${id}:${sorted.join(',')}${rootKey}`;
  if (!named && Array.isArray(schemaConfig?.properties)) {
    const marks = schemaConfig.properties
      .filter((p) => p?.placement === 'text' && isString(p.key))
      .map((p): string => p.key)
      .sort();
    if (marks.length) canonical += `|marks:${JSON.stringify(marks)}`;
  }
  return fnv1a64SchemaHex(canonical);
}

export function validateRecordSets(
  records: DocumentValue['records'],
  validate: CompiledSchema['validateRecord']
) {
  if (!records || !validate) return;
  for (const [col, rows] of Object.entries(records)) {
    if (!isPlainObj(rows)) {
      schemaError('Expected record set.');
    }
    for (const row of Object.values(rows)) validate(col, row);
  }
}

export type StorageContractBuilder = (
  nodes: ReadonlyMap<string, NodeSchema>,
  config: SchemaIdentityConfig,
  flatTextBlocks?: boolean
) => string | undefined;

export const STORAGE_CONTRACT_BUILDER =
  /*#__PURE__*/
  Symbol('platejs.storageContract');

export const ROOT_PREFIX_REPAIR =
  /*#__PURE__*/
  Symbol('platejs.rootPrefixRepair');

export interface InlineRepairHooks {
  readonly normalize: typeof normalizeElementChildren;
  readonly repair: (draft: import('./tx-types').TxDraft) => void;
}

export const INLINE_REPAIR_HOOKS =
  /*#__PURE__*/
  Symbol('platejs.inlineRepairHooks');

export const EXCLUDED_CONTENT_TYPES =
  /*#__PURE__*/
  Symbol('platejs.excludedContentTypes');

/** Extracted document fragment with open start and end depths for clipboard ops. */
export interface Slice {
  readonly fragment: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
}

function sliceNodesRange(
  nodes: readonly Descendant[],
  depth: number,
  from: Point | null,
  to: Point | null
): Descendant[] {
  const startIdx = from ? from.path[depth] : 0;
  const endIdx = to ? to.path[depth] : nodes.length - 1;
  if (startIdx === undefined || endIdx === undefined) return [];
  const out: Descendant[] = [];
  for (
    let i = Math.max(0, startIdx), hi = Math.min(nodes.length - 1, endIdx);
    i <= hi;
    i += 1
  ) {
    const node = nodes[i];
    const nextDepth = depth + 1;
    const isStart = from !== null && i === startIdx;
    const isEnd = to !== null && i === endIdx;
    if (isTextNode(node)) {
      out.push({
        ...cloneValue(node),
        text: node.text.slice(
          isStart && from.path.length === nextDepth ? from.offset : 0,
          isEnd && to.path.length === nextDepth ? to.offset : node.text.length
        ),
      });
    } else if (!isStart && !isEnd) {
      out.push(cloneValue(node));
    } else {
      const sliced = sliceNodesRange(
        node.children,
        nextDepth,
        isStart && from.path.length > nextDepth ? from : null,
        isEnd && to.path.length > nextDepth ? to : null
      );
      out.push({
        ...cloneValue(node),
        children: sliced.length ? sliced : [{ text: '' }],
      });
    }
  }
  return out;
}

function getPreserveContextBarrierDepth(
  children: readonly Descendant[],
  path: Path,
  schema: CompiledSchema
): number | null {
  for (let d = 0; d < path.length - 1; d += 1) {
    const anc = getNodeAt(children, path.slice(0, d + 1));
    if (
      isElementNode(anc) &&
      (schema.isVoid(anc.type) ||
        schema.getElementSlicePolicy?.(anc.type)?.preserveContext === true)
    ) {
      return d;
    }
  }
  return null;
}

/** Extracts a normalized document Slice between two document points. */
export function extractSlice(
  children: readonly Descendant[],
  start: Point,
  end: Point,
  schema?: CompiledSchema
): Slice {
  const [from, to] =
    comparePoints(start, end) <= 0 ? [start, end] : [end, start];
  if (pathEquals(from.path, to.path)) {
    const leaf = getNodeAt(children, from.path);
    if (isTextNode(leaf)) {
      const barrier = schema
        ? getPreserveContextBarrierDepth(children, from.path, schema)
        : null;
      if (barrier !== null) {
        return {
          fragment: sliceNodesRange(children, 0, from, to),
          openEnd: barrier,
          openStart: barrier,
        };
      }
      let sliced: Descendant = {
        ...cloneValue(leaf),
        text: leaf.text.slice(from.offset, to.offset),
      };
      if (from.path.length >= 3 && schema) {
        for (let d = from.path.length - 2; d >= 1; d -= 1) {
          const anc = getNodeAt(children, from.path.slice(0, d + 1));
          if (!isElementNode(anc) || !schema.isInline(anc.type)) break;
          const { children: _c, ...rest } = anc;
          sliced = { ...cloneValue(rest), children: [sliced] };
        }
      }
      return { fragment: [sliced], openEnd: 0, openStart: 0 };
    }
  }
  const fragment = sliceNodesRange(children, 0, from, to);
  let lca = 0;
  while (
    lca < from.path.length - 1 &&
    lca < to.path.length - 1 &&
    from.path[lca] === to.path[lca]
  ) {
    lca += 1;
  }
  const openDepth = (path: Path) => {
    const depth = Math.max(0, path.length - lca - 1);
    return Math.min(
      depth,
      (schema
        ? getPreserveContextBarrierDepth(children, path, schema)
        : null) ?? depth
    );
  };
  return {
    fragment,
    openEnd: openDepth(to.path),
    openStart: openDepth(from.path),
  };
}

export function normalizeElementChildren(
  nodes: readonly Descendant[],
  schema?: CompiledSchema,
  preserveEmpty = false
): Descendant[] {
  if (!nodes.length) {
    return preserveEmpty ? (nodes as Descendant[]) : [{ text: '' }];
  }
  let out: Descendant[] | undefined;
  let needText = false;
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (!child) {
      out ??= nodes.slice(0, i);
      continue;
    }
    const prev = out ? out.at(-1) : nodes[i - 1];
    if (isElementNode(child)) {
      const inline = Boolean(schema?.isInline(child.type));
      if ((needText || inline) && !isTextNode(prev)) {
        (out ??= nodes.slice(0, i)).push({ text: '' });
      }
      needText = inline;
      const { children } = child;
      const nextChildren = schema?.isVoid(child.type)
        ? preserveEmpty || (children.length === 1 && isTextNode(children[0]))
          ? children
          : [{ text: '' }]
        : preserveEmpty && !children.length
          ? children
          : normalizeElementChildren(children, schema, preserveEmpty);
      const next =
        nextChildren === children
          ? child
          : { ...child, children: nextChildren };
      if (next !== child) out ??= nodes.slice(0, i);
      out?.push(next);
    } else {
      needText = false;
      if (
        isTextNode(child) &&
        isTextNode(prev) &&
        hasSameLeafMarks(prev, child)
      ) {
        out ??= nodes.slice(0, i);
        out[out.length - 1] = { ...prev, text: prev.text + child.text };
      } else {
        out?.push(child);
      }
    }
  }
  if (needText) (out ??= nodes.slice()).push({ text: '' });
  const res = out ?? (preserveEmpty ? (nodes as Descendant[]) : nodes.slice());
  return !preserveEmpty && !res.length ? [{ text: '' }] : res;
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

/** Recursively fills missing element properties that have explicit schema defaults. */
export function applyTreePropertyDefaults(
  nodes: readonly Descendant[],
  schema: CompiledSchema
): readonly Descendant[] {
  const apply = schema.hasPropertyDefaults
    ? schema.applyNodePropertyDefaults
    : undefined;
  return !nodes.length || !apply
    ? nodes
    : mapElements(nodes, (n) => {
        const children = applyTreePropertyDefaults(n.children, schema);
        return apply(children === n.children ? n : { ...n, children });
      });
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

export function findElement<T>(
  nodes: readonly Descendant[],
  visit: (node: ElementNode) => T | null
): T | null {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    const match = visit(node);
    if (match !== null) return match;
    if (node.children.length) {
      const nested = findElement(node.children, visit);
      if (nested !== null) return nested;
    }
  }
  return null;
}

export const contentLimit = (v: unknown) =>
  isNonNegativeSafeInt(v) ? v : undefined;

export const contentToken = (rule: Record<string, unknown>) =>
  rule.kind === 'inline' || rule.kind === 'text'
    ? rule.kind
    : rule.kind === 'type' || rule.kind === 'group'
      ? asString(rule[rule.kind])
      : undefined;

export function contentExpression(rule: Record<string, unknown>) {
  if (rule.kind === 'openBlocks') return 'block+';
  if (
    (rule.kind === 'types' || rule.kind === 'elements') &&
    Array.isArray(rule.types)
  ) {
    const types = rule.types.filter(nonEmptyString);
    return types.length ? types.join(' | ') : undefined;
  }
  return contentToken(rule);
}

export function contentPrefix(slots: readonly unknown[], root = false) {
  const prefix = [];
  for (const raw of slots) {
    const slot = asObject(raw);
    if (!slot) continue;
    const el = asObject(slot.element);
    const type =
      nonEmptyString(slot.type) ??
      nonEmptyString(slot.element) ??
      asString(el?.type) ??
      (root ? undefined : asString(el?.key));
    if (!type) continue;
    const properties = Object.freeze({
      ...(root && Array.isArray(slot.properties)
        ? undefined
        : asObject(slot.properties)),
    });
    if (
      root &&
      type === 'heading' &&
      'level' in properties &&
      ![1, 2, 3, 4, 5, 6].includes(Number(properties.level))
    ) {
      failErr('Invalid heading level in schema prefix');
    }
    prefix.push(Object.freeze({ properties, type }));
  }
  return Object.freeze(prefix);
}

export function mapElements(
  nodes: readonly Descendant[],
  transform: (node: ElementNode) => ElementNode
): readonly Descendant[] {
  let out: Descendant[] | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const next = transform(node);
    if (next !== node) (out ??= nodes.slice())[i] = next;
  }
  return out ?? nodes;
}

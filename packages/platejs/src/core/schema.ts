import {
  cloneValue,
  comparePoints,
  getNodeAt,
  hasSameLeafMarks,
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

const FNV_OFFSET = 0xcb_f2_9c_e4_84_22_23_25n;
const FNV_PRIME = 0x1_00_00_00_01_b3n;
const FNV_MASK = 0xff_ff_ff_ff_ff_ff_ff_ffn;

function fnv1a64Hex(input: string): string {
  let h = FNV_OFFSET;
  for (let i = 0; i < input.length; i += 1) {
    h = ((h ^ BigInt(input.charCodeAt(i))) * FNV_PRIME) & FNV_MASK;
  }
  return h.toString(16).padStart(16, '0');
}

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
    readonly isolating: boolean;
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
  /** Says whether loading refuses a child of a parent that has its children checked. */
  readonly refusesChild: (
    parentType: string,
    childType: string,
    allowsUnknown: boolean
  ) => boolean;
  readonly hasContentRoots?: boolean;
  readonly hasNamedRoots?: boolean;
  readonly rootConstraint?: CompiledRootConstraint;
  readonly rootMax?: number;
  readonly rootMin?: number;
  readonly validateRecord?: (collection: string, value: unknown) => void;
  readonly validateNodeProps?: (
    node: Descendant,
    report?: (property: string) => void,
    parentType?: string,
    checksTarget?: boolean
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
  isObj(config) && Boolean(nonEmptyString(config.id));
/** How loading a document treats types that the schema does not declare. */
export const loadOptions = (
  schema: CompiledSchema,
  pluginKeys: ReadonlySet<string>
) =>
  schema.unknown === 'reject'
    ? { strictParagraph: true, unknown: 'reject' }
    : {
        unknown:
          !schema.unknown && pluginKeys.has('override') ? 'reject' : 'preserve',
      };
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
    if (!isPlainObj(rows)) schemaError('Expected record set.');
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

export interface SchemaBorderResult {
  readonly aliases: ReadonlyMap<string, string>;
  readonly authoringError?: string;
  readonly fillMissingContentRoots?: (
    doc: DocumentValue | readonly Descendant[],
    schema: CompiledSchema
  ) => DocumentValue | readonly Descendant[];
  readonly normalizeInitialRecords?: (
    doc: DocumentValue,
    unknownRecords?: 'omit' | 'reject'
  ) => DocumentValue;
  readonly schema: CompiledSchema;
  readonly schemaConfig?: SchemaIdentityConfig;
  readonly validateCommitSteps?: (
    afterValue: DocumentValue,
    steps: ReadonlyArray<import('./types').Step>,
    origin: string | undefined,
    isHistoryReplay: boolean,
    isTrustedRemote: boolean
  ) => Error | null;
  readonly validateStepsProps?: (
    steps: ReadonlyArray<import('./types').Step>,
    afterValue: DocumentValue,
    report?: (property: string) => void
  ) => boolean;
}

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
  const s = from ? from.path[depth] : 0;
  const e = to ? to.path[depth] : nodes.length - 1;
  if (s === undefined || e === undefined) return [];
  const out: Descendant[] = [];
  for (
    let i = Math.max(0, s), hi = Math.min(nodes.length - 1, e);
    i <= hi;
    i += 1
  ) {
    const n = nodes[i];
    const nd = depth + 1;
    const isS = from !== null && i === s;
    const isE = to !== null && i === e;
    if (isTextNode(n)) {
      out.push({
        ...cloneValue(n),
        text: n.text.slice(
          isS && from.path.length === nd ? from.offset : 0,
          isE && to.path.length === nd ? to.offset : n.text.length
        ),
      });
    } else if (!isS && !isE) {
      out.push(cloneValue(n));
    } else {
      const sliced = sliceNodesRange(
        n.children,
        nd,
        isS && from.path.length > nd ? from : null,
        isE && to.path.length > nd ? to : null
      );
      out.push({
        ...cloneValue(n),
        children: sliced.length ? sliced : [{ text: '' }],
      });
    }
  }
  return out;
}

function barrierDepth(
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
      const b = schema ? barrierDepth(children, from.path, schema) : null;
      if (b !== null) {
        return {
          fragment: sliceNodesRange(children, 0, from, to),
          openEnd: b,
          openStart: b,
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
  const openDepth = (p: Path) => {
    const d = Math.max(0, p.length - lca - 1);
    return Math.min(
      d,
      (schema ? barrierDepth(children, p, schema) : null) ?? d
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
    const ch = nodes[i];
    if (!ch) {
      out ??= nodes.slice(0, i);
      continue;
    }
    const prev = out ? out.at(-1) : nodes[i - 1];
    if (isElementNode(ch)) {
      const inl = Boolean(schema?.isInline(ch.type));
      if ((needText || inl) && !isTextNode(prev)) {
        (out ??= nodes.slice(0, i)).push({ text: '' });
      }
      needText = inl;
      const { children } = ch;
      const nc = schema?.isVoid(ch.type)
        ? preserveEmpty || (children.length === 1 && isTextNode(children[0]))
          ? children
          : [{ text: '' }]
        : preserveEmpty && !children.length
          ? children
          : normalizeElementChildren(children, schema, preserveEmpty);
      const nx = nc === children ? ch : { ...ch, children: nc };
      if (nx !== ch) out ??= nodes.slice(0, i);
      out?.push(nx);
    } else {
      needText = false;
      if (isTextNode(ch) && isTextNode(prev) && hasSameLeafMarks(prev, ch)) {
        out ??= nodes.slice(0, i);
        out[out.length - 1] = { ...prev, text: prev.text + ch.text };
      } else out?.push(ch);
    }
  }
  if (needText) (out ??= nodes.slice()).push({ text: '' });
  const res = out ?? (preserveEmpty ? (nodes as Descendant[]) : nodes.slice());
  return !preserveEmpty && !res.length ? [{ text: '' }] : res;
}

/** Ensures elements maintain non-empty leaves and inline boundary text nodes. */
export const normalizeChildren = (
  children: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] =>
  children.length
    ? normalizeElementChildren(children, schema)
    : [{ children: [{ text: '' }], type: 'paragraph' }];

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

/**
 * Drops what the schema refuses from the properties of a new node. It returns the
 * name of a property that the schema asks for, because nobody can make one up.
 */
export function dropRefusedProperties(
  schema: CompiledSchema,
  node: Record<string, unknown>,
  parentType: string | undefined,
  onDrop: (property: string) => void
): string | undefined {
  for (;;) {
    let refused: string | undefined;
    schema.validateNodeProps?.(
      node as unknown as Descendant,
      (property) => {
        refused = property;
      },
      parentType,
      true
    );
    if (refused === undefined) return undefined;
    if (
      node[refused] === undefined ||
      refused === 'children' ||
      refused === 'text' ||
      refused === 'type'
    ) {
      return refused;
    }
    onDrop(refused);
    delete node[refused];
  }
}

/** Clamps a descendant path to the first child leaf of an enclosing void node. */
export function clampPathToVoid(
  children: readonly Descendant[],
  path: Path,
  schema: CompiledSchema
): Path {
  for (let d = 1; d <= path.length; d += 1) {
    const sub = path.slice(0, d);
    const n = getNodeAt(children, sub);
    if (n && isElementNode(n) && schema.isVoid(n.type)) return [...sub, 0];
  }
  return path;
}

export function findElement<T>(
  nodes: readonly Descendant[],
  visit: (node: ElementNode) => T | null
): T | null {
  for (const n of nodes) {
    if (!isElementNode(n)) continue;
    const hit =
      visit(n) ?? (n.children.length ? findElement(n.children, visit) : null);
    if (hit !== null) return hit;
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
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!isElementNode(n)) continue;
    const nx = transform(n);
    if (nx !== n) (out ??= nodes.slice())[i] = nx;
  }
  return out ?? nodes;
}

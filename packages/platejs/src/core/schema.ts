import {
  hasSameLeafMarks,
  cloneValue,
  comparePoints,
  getNodeAt,
  pathEquals,
} from './clone';
import {
  isString,
  asArr,
  asObject,
  asString,
  getOrInit,
  isObj,
  nonEmptyString,
} from './plugin-utils';
import { fnv1a64Hex } from './schema-targets';
import { getRichSchemaCompiler } from './service-registry';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Point,
} from './types';
import { isElementNode, isTextNode } from './types';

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

/** Optional schema identity configuration passed to `createKit` / `createEditor`. */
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

export const makeCanWrap =
  (
    allows: (parentType: string, childType: string) => boolean,
    isVoid: (type: ElementNode | string) => boolean,
    isInline: (type: ElementNode | string) => boolean
  ) =>
  (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: unknown
  ): boolean => {
    const w = resolveTypeName(wrapperType);
    return Boolean(
      w &&
      !isVoid(w) &&
      (childType === undefined
        ? !isInline(w)
        : asArr(childType).every((i) => {
            const c = resolveTypeName(i);
            return !c || allows(w, c);
          }))
    );
  };

export function parseValidationDoc(
  doc: unknown,
  options: Readonly<Record<string, unknown>> | undefined,
  schemaConfig: SchemaIdentityConfig | undefined,
  mapSize: number
): readonly [boolean, DocumentValue] {
  const candidate = Array.isArray(doc)
    ? { children: doc }
    : isObj(doc) && isObj(doc.document) && !Array.isArray(doc.children)
      ? doc.document
      : doc;
  if (
    !isObj(candidate) ||
    Array.isArray(candidate) ||
    !Array.isArray(candidate.children)
  ) {
    throw new Error('Invalid document: expected "children" array');
  }
  const policy = (v: unknown) => asObject(v)?.elements ?? v;
  const up = policy(schemaConfig?.unknown);
  return [
    options?.unknown !== 'reject' &&
      options?.unknownElements !== 'reject' &&
      up !== 'reject' &&
      (up === 'preserve' ||
        policy(options?.unknown) === 'preserve' ||
        options?.unknownElements === 'preserve' ||
        !mapSize),
    candidate as unknown as DocumentValue,
  ];
}

export const buildVocabulary = (
  map: ReadonlyMap<string, NodeSchema>,
  groupMembers: ReadonlyMap<string, ReadonlySet<string>>
) =>
  Object.freeze({
    elements: Object.freeze(
      map.has('paragraph') ? [...map.keys()] : ['paragraph', ...map.keys()]
    ),
    groups: Object.freeze(
      Object.fromEntries(
        [...groupMembers].map(([k, v]) => [k, Object.freeze([...v])])
      )
    ),
    nodes: map,
  });

export function buildSchemaIdentity(
  defs: readonly NodeSchema[],
  map: ReadonlyMap<string, NodeSchema>,
  vocabulary: { readonly elements: readonly string[] },
  schemaConfig?: SchemaIdentityConfig,
  buildStorageContract?: StorageContractBuilder
): CompiledSchemaIdentity {
  const hasNamedSchema = isNamed(schemaConfig);
  const contract =
    !hasNamedSchema && schemaConfig && buildStorageContract
      ? buildStorageContract(
          map,
          schemaConfig,
          defs.every((d) => Object.keys(d).every((k) => k === 'type'))
        )
      : undefined;
  let computedFingerprint =
    nonEmptyString(schemaConfig?.fingerprint) ??
    (contract ? fnv1a64SchemaHex(contract) : undefined);
  if (!computedFingerprint) {
    const base = computeSchemaFingerprint(vocabulary.elements, schemaConfig);
    const objects = defs
      .filter((d) => d.object === true)
      .map((d) => d.type)
      .sort();
    computedFingerprint = objects.length
      ? fnv1a64SchemaHex(`${base}|obj:${objects.join(',')}`)
      : base;
  }
  const identityValue: SchemaIdentity = Object.freeze(
    hasNamedSchema
      ? {
          fingerprint: computedFingerprint,
          id: schemaConfig.id,
          kind: 'named' as const,
          version: schemaVersion(schemaConfig),
        }
      : {
          elements: vocabulary.elements,
          fingerprint: computedFingerprint,
          id: 'default',
          kind: 'derived' as const,
          version: 1,
        }
  );
  return Object.assign(() => identityValue, identityValue);
}

export interface BaseSchemaContext {
  readonly addGroup: (group: string, type: string) => void;
  readonly baseSchema: CompiledSchema;
  readonly buildStorageContract?: StorageContractBuilder;
  readonly defs: readonly NodeSchema[];
  readonly getElementBehavior: CompiledSchema['getElementBehavior'];
  readonly getElementContentRoots: CompiledSchema['getElementContentRoots'];
  readonly groupMembers: Map<string, Set<string>>;
  readonly groupsByType: Map<string, string[]>;
  readonly isInline: CompiledSchema['isInline'];
  readonly isVoid: CompiledSchema['isVoid'];
  readonly map: Map<string, NodeSchema>;
  readonly resolveElementLookupKey: (input: unknown) => string | undefined;
  readonly schemaConfig?: SchemaIdentityConfig;
  readonly structuralTypes: Set<string>;
  readonly typeOf: (input: ElementNode | string) => string;
}

const fnv1a64SchemaHex = (input: string) => `fnv1a64:${fnv1a64Hex(input)}`;
const isNamed = (
  config?: SchemaIdentityConfig
): config is SchemaIdentityConfig & { id: string } =>
  isObj(config) && !!nonEmptyString(config.id);
const schemaVersion = (config: SchemaIdentityConfig) =>
  typeof config.version === 'number' ? config.version : 1;

/** Computes a deterministic `fnv1a64:...` schema fingerprint shared across core and migrations. */
export function computeSchemaFingerprint(
  elements: readonly string[],
  schemaConfig?: SchemaIdentityConfig
): string {
  const sorted = [...new Set(elements)].sort();
  const named = isNamed(schemaConfig);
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
    if (!isObj(rows) || Array.isArray(rows)) {
      schemaError('Expected record set.');
    }
    for (const row of Object.values(rows)) validate(col, row);
  }
}

const STRUCTURAL_BLOCKS =
  /*#__PURE__*/
  (() =>
    new Set(
      'column summary tableCell tableHeader tableRow td th tr'.split(' ')
    ))();

type StorageContractBuilder = (
  nodes: ReadonlyMap<string, NodeSchema>,
  config: SchemaIdentityConfig,
  flatTextBlocks?: boolean
) => string | undefined;

let registeredStorageContract: StorageContractBuilder | undefined;

/** Registers the Revision 4 set-root storage contract builder when schema authoring helpers are used. */
export function registerStorageContractBuilder(
  fn: StorageContractBuilder
): void {
  registeredStorageContract = fn;
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(
  defs: readonly NodeSchema[],
  schemaConfig?: SchemaIdentityConfig,
  aliases?: ReadonlyMap<string, string>,
  buildStorageContract:
    | StorageContractBuilder
    | undefined = registeredStorageContract
): CompiledSchema {
  const { freeze } = Object;
  const map = new Map<string, NodeSchema>();
  const groupMembers = new Map<string, Set<string>>();
  const groupsByType = new Map<string, string[]>();
  const structuralTypes = new Set<string>();
  const addGroup = (g: string, t: string) => {
    const set = getOrInit(groupMembers, g, () => new Set());
    if (!set.has(t)) {
      set.add(t);
      getOrInit(groupsByType, t, () => []).push(g);
    }
  };

  for (const rawDef of defs) {
    const raw = rawDef as NodeSchema & {
      readonly isInline?: boolean;
      readonly isVoid?: boolean;
    };
    const def: NodeSchema =
      raw.isVoid !== undefined || raw.isInline !== undefined
        ? {
            ...rawDef,
            inline: rawDef.inline ?? raw.isInline,
            void: rawDef.void ?? raw.isVoid,
          }
        : rawDef;
    map.set(def.type, def);
    const isStructural =
      def.blockContent === false ||
      (def.blockContent !== true && STRUCTURAL_BLOCKS.has(def.type));
    if (isStructural) structuralTypes.add(def.type);
    if (def.inline === true) addGroup('inline', def.type);
    else {
      addGroup('block', def.type);
      if (!isStructural) addGroup('core:block-content', def.type);
      if (def.void !== true && !def.content) addGroup('textBlock', def.type);
    }
    for (const g of [
      ...(isString(def.group) ? def.group.split(/\s+/) : []),
      ...asArr(def.groups),
    ]) {
      if (isString(g) && g) addGroup(g, def.type);
    }
  }
  if (!map.has('paragraph')) {
    for (const g of ['block', 'core:block-content', 'textBlock']) {
      addGroup(g, 'paragraph');
    }
  }

  const typeOf = (input: ElementNode | string): string =>
    isString(input) ? input : input.type;
  const hasFlag =
    (k: 'inline' | 'object' | 'void') => (input: ElementNode | string) =>
      map.get(typeOf(input))?.[k] === true;
  const isInline = hasFlag('inline');
  const isObject = hasFlag('object');
  const isVoid = hasFlag('void');
  const isBlock = (input: ElementNode | string) => !isInline(input);
  const allowsElementType = (parentType: string, childType: string): boolean =>
    parentType === 'root'
      ? !structuralTypes.has(childType)
      : map.get(parentType)?.void !== true;
  const isBlockContent = (input?: ElementNode | string): boolean => {
    if (input === undefined) return true;
    const t = typeOf(input);
    const def = map.get(t);
    return (
      !def || (def.blockContent !== false && def.void !== true && !isInline(t))
    );
  };
  const vocabulary = buildVocabulary(map, groupMembers);

  function getElementContentRoots(
    input: ElementNode
  ): Readonly<Record<string, string>>;
  function getElementContentRoots(
    input: string
  ): Readonly<Record<string, unknown>>;
  function getElementContentRoots(
    input: ElementNode | string
  ): Readonly<Record<string, unknown>>;
  function getElementContentRoots(
    input: ElementNode | string
  ): Readonly<Record<string, unknown>> {
    const cr = map.get(typeOf(input))?.contentRoots;
    const out: Record<string, unknown> = Array.isArray(cr)
      ? Object.fromEntries(cr.map((s) => [s, s]))
      : isObj(cr)
        ? { ...cr }
        : {};
    if (isObj(input) && isObj(input.childRoots)) {
      for (const [slot, rootName] of Object.entries(input.childRoots)) {
        if (rootName !== undefined) out[slot] = rootName;
      }
    }
    return out;
  }

  const getElementBehavior = (input: ElementNode | string) => {
    const d = map.get(typeOf(input));
    const v = d?.void === true;
    const inline = d?.inline === true;
    const markableVoid = d?.markableVoid === true;
    return {
      atom: v,
      inline,
      markableVoid,
      readOnly: d?.readOnly === true,
      selectable: d?.selectable !== false,
      void: v,
      voidKind: v
        ? markableVoid
          ? ('markable-inline' as const)
          : inline
            ? ('inline' as const)
            : ('block' as const)
        : undefined,
    };
  };

  const getElementSlicePolicy = (input: ElementNode | string) => {
    const s = map.get(typeOf(input))?.slice;
    const preserveContext = s?.preserveContext === true;
    return {
      endMatter: s?.endMatter === true,
      plainText: s?.plainText === true,
      preserveContext,
      replaceWhenCovered: s?.replaceWhenCovered ?? !preserveContext,
    };
  };

  const rich = getRichSchemaCompiler();
  const identity = rich
    ? (undefined as unknown as CompiledSchemaIdentity)
    : buildSchemaIdentity(
        defs,
        map,
        vocabulary,
        schemaConfig,
        buildStorageContract
      );

  const resolveElementLookupKey = (input: unknown): string | undefined => {
    const direct = resolveTypeName(input);
    if (isString(input) || (direct && map.has(direct))) return direct;
    if (!isObj(input)) return undefined;
    const key = asString(input.key);
    const spec = asObject(input.spec);
    return (
      (key !== undefined ? aliases?.get(key) : undefined) ??
      asString(asObject(spec?.node)?.type) ??
      asString(asObject(asObject(spec?.schema)?.element)?.type) ??
      (resolveElementLookupKey(input.handle) || key)
    );
  };

  const rawRoot = asObject(schemaConfig?.root);
  const numLimit = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0
      ? Math.floor(v)
      : undefined;
  const rootMax = numLimit(rawRoot?.max);
  const rootMin = rawRoot ? (numLimit(rawRoot.min) ?? 0) : undefined;
  const elementInfoCache = new Map<string, Record<string, unknown>>();
  const validateBasic = (
    doc: unknown,
    options?: Readonly<Record<string, unknown>>,
    fragment = false
  ): DocumentValue => {
    const [allowUnknown, validDoc] = parseValidationDoc(
      doc,
      options,
      schemaConfig,
      map.size
    );
    const walk = (nodes: readonly Descendant[], parentType: string) => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        const def = map.get(n.type);
        if (!allowUnknown && n.type !== 'paragraph' && !def) {
          schemaError(`Unknown element type "${n.type}"`);
        }
        if (
          parentType === 'root' &&
          def &&
          !allowsElementType('root', n.type)
        ) {
          schemaError(`Root cannot contain "${n.type}".`);
        }
        if (n.children.length) walk(n.children, n.type);
      }
    };
    walk(validDoc.children, fragment ? 'fragment' : 'root');
    if (isObj(validDoc.roots)) {
      for (const [k, rNodes] of Object.entries(validDoc.roots)) {
        assertValidRootKey(k);
        if (Array.isArray(rNodes)) walk(rNodes, 'root');
      }
    }
    return validDoc;
  };

  const baseSchema: CompiledSchema = {
    allowsElementType,
    applyNodePropertyDefaults: (n) => n,
    assertDocument: validateBasic,
    assertFragment: (nodes) => {
      validateBasic(nodes, undefined, true);
    },
    canInsert: allowsElementType,
    canPlace: (nodes, options) => {
      const parentType = resolveTypeName(
        options?.parentType ?? options?.parent
      );
      return (
        !parentType ||
        asArr(nodes).every((item) => {
          if (isTextNode(item)) return true;
          const type = resolveTypeName(item);
          return (
            !(type || isString(item)) ||
            allowsElementType(parentType, type ?? '')
          );
        })
      );
    },
    canWrap: makeCanWrap(allowsElementType, isVoid, isInline),
    create: (input, props = {}) => {
      const type = resolveElementLookupKey(input);
      if (!type || (!map.has(type) && type !== 'paragraph')) {
        schemaError('Unknown element type');
      }
      return { ...props, children: [{ text: '' }], type };
    },
    createDefaultChild: (parentType?: string | ElementNode) => {
      const parent = resolveTypeName(parentType);
      const def = parent ? map.get(parent) : undefined;
      const type =
        !parent || parent === 'root'
          ? 'paragraph'
          : def?.defaultChild === 'text'
            ? ''
            : def?.defaultChild ||
              (def?.content?.includes('block') ? 'paragraph' : '');
      return type ? { children: [{ text: '' }], type } : { text: '' };
    },
    element: (typeOrPlugin: unknown) => {
      const type = resolveElementLookupKey(typeOrPlugin);
      const def = type ? map.get(type) : undefined;
      return type && def
        ? getOrInit(elementInfoCache, type, () =>
            freeze({
              ...def,
              behavior: getElementBehavior(type),
              content: freeze({
                allowedElementTypes: freeze(
                  [...map.keys()].filter((t) => allowsElementType(type, t))
                ),
                allowsText: !isBlockContent(type),
              }),
              groups: freeze(groupsByType.get(type) ?? []),
            })
          )
        : undefined;
    },
    getElementBehavior,
    getElementContentRoots,
    getElementSlicePolicy,
    getVocabulary: () => vocabulary,
    hasPropertyDefaults: false,
    hasPropertyValidators: false,
    identity,
    isBlock,
    isBlockContent,
    isElementTypeInGroup: (type, group) =>
      groupMembers.get(group)?.has(type) ?? false,
    isInline,
    isObject,
    isVoid,
    nodes: map,
    property: () => undefined,
    ...(schemaConfig?.roots ? { hasNamedRoots: true } : {}),
    ...(rootMax !== undefined ? { rootMax } : {}),
    ...(rootMin !== undefined ? { rootMin } : {}),
    ...(schemaConfig?.unknown !== undefined
      ? { unknown: schemaConfig.unknown }
      : {}),
    validateNodeProps: () => true,
    validateRecord: () => {},
  };

  return rich
    ? rich({
        addGroup,
        baseSchema,
        buildStorageContract,
        defs,
        getElementBehavior,
        getElementContentRoots,
        groupMembers,
        groupsByType,
        isInline,
        isVoid,
        map,
        resolveElementLookupKey,
        schemaConfig,
        structuralTypes,
        typeOf,
      })
    : baseSchema;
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
  if (
    !nodes.length ||
    !schema.hasPropertyDefaults ||
    !schema.applyNodePropertyDefaults
  ) {
    return nodes;
  }
  const applyDefaults = schema.applyNodePropertyDefaults;
  let out: Descendant[] | undefined;
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!isElementNode(n)) continue;
    const children = applyTreePropertyDefaults(n.children, schema);
    const next = applyDefaults(
      children === n.children ? n : { ...n, children }
    );
    if (next !== n) (out ??= nodes.slice())[i] = next;
  }
  return out ?? nodes;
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
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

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
      throw new Error('Invalid heading level in schema prefix');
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

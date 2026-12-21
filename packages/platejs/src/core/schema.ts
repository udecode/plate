import {
  hasSameLeafMarks,
  cloneValue,
  comparePoints,
  getNodeAt,
  getOwn,
  pathEquals,
} from './clone';
import {
  extractExcludedContentTypes,
  parseContentExpression,
  type ParsedContentRule,
} from './content-expression';
import {
  isString,
  isFunction,
  asArr,
  asObject,
  asString,
  getOrInit,
  isObj,
  nonEmptyString,
} from './plugin-utils';
import {
  contentExpression,
  contentLimit,
  contentPrefix,
  findElement,
  mapElements,
} from './schema-content';
import { fnv1a64Hex } from './schema-targets';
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

function schemaError(message: string): never {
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

const resolveTypeName = (v: unknown) =>
  asString(v) ?? asString(asObject(v)?.type);

const propDesc = (raw: Record<string, unknown>) =>
  raw.placement === 'element' || raw.placement === 'text'
    ? (asObject(raw.value) ?? raw)
    : raw;

function validatePropertyValue(descriptor: unknown, value: unknown): boolean {
  if (!isObj(descriptor)) return true;
  const desc = propDesc(descriptor);
  const opts = asObject(desc.opts) ?? desc;
  if (value === undefined) {
    return !(opts.required === true || desc.required === true);
  }
  const { kind } = desc;
  if (
    (kind === 'string' && !isString(value)) ||
    (kind === 'number' && !Number.isFinite(value)) ||
    (kind === 'boolean' && typeof value !== 'boolean') ||
    (kind === 'array' && !Array.isArray(value)) ||
    (kind === 'object' && (!isObj(value) || Array.isArray(value))) ||
    (kind === 'enum' &&
      Array.isArray(desc.values) &&
      !desc.values.includes(value))
  ) {
    return false;
  }
  const fn = [desc.opts, opts.validate, desc.validate].find(isFunction) as
    | ((v: unknown) => unknown)
    | undefined;
  return !fn || Boolean(fn(value));
}

function extractPropertyDefault(raw: unknown) {
  if (!isObj(raw)) return undefined;
  const desc = propDesc(raw);
  for (const src of [desc, asObject(desc.opts), raw]) {
    const v = getOwn(src, 'default');
    if (v !== undefined) return v;
  }
  return undefined;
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
  const contentRules = new Map<string, ParsedContentRule>();
  const propertyMaps = new Map<string, Readonly<Record<string, unknown>>>();
  const textPropsByKey = new Map<string, Array<Record<string, unknown>>>();
  const elPropsByKey = new Map<string, Array<Record<string, unknown>>>();
  const groupMembers = new Map<string, Set<string>>();
  const structuralTypes = new Set<string>();
  const addGroup = (g: string, t: string) =>
    getOrInit(groupMembers, g, () => new Set()).add(t);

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
    const parsedRule = isString(def.content)
      ? parseContentExpression(def.content)
      : undefined;
    if (
      parsedRule ||
      def.contentMin !== undefined ||
      def.contentMax !== undefined
    ) {
      const rule = parsedRule ?? parseContentExpression('block inline');
      contentRules.set(def.type, {
        ...rule,
        max: def.contentMax ?? rule.max,
        min: def.contentMin ?? rule.min,
      });
    }
    if (def.properties && Object.keys(def.properties).length) {
      propertyMaps.set(def.type, def.properties);
    }
    const isStructural =
      def.blockContent === false ||
      (def.blockContent !== true && STRUCTURAL_BLOCKS.has(def.type));
    if (isStructural) structuralTypes.add(def.type);
    if (def.inline === true) addGroup('inline', def.type);
    else {
      addGroup('block', def.type);
      if (!isStructural) addGroup('core:block-content', def.type);
      if (
        def.void !== true &&
        (!parsedRule ||
          ((parsedRule.allowText || parsedRule.allowInline) &&
            !parsedRule.allowBlocks &&
            !parsedRule.explicitTokens.size))
      ) {
        addGroup('textBlock', def.type);
      }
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

  const rawRoot = asObject(schemaConfig?.root);
  const extractRuleExpr = (raw: unknown): ParsedContentRule | null => {
    if (isString(raw)) return parseContentExpression(raw);
    if (!isObj(raw) || asArr(raw.prefix).length) return null;
    const expr = contentExpression(asObject(raw.allowed) ?? raw);
    return expr === undefined ? null : parseContentExpression(expr);
  };
  const rootContentRule = extractRuleExpr(rawRoot);
  const namedRootContentRules = new Map<string, ParsedContentRule>();
  for (const [key, spec] of Object.entries(
    asObject(schemaConfig?.roots) ?? {}
  )) {
    const content = asObject(spec)?.content;
    const rule = extractRuleExpr(content === undefined ? spec : content);
    if (rule) namedRootContentRules.set(key, rule);
  }

  const matchesContentRule = (
    rule: ParsedContentRule,
    childType: string
  ): boolean => {
    if (childType === 'text') return rule.allowText;
    const childDef = map.get(childType);
    const childInline = childDef?.inline === true;
    return (
      rule.explicitTokens.has(childType) ||
      (rule.allowBlocks && !childInline && !structuralTypes.has(childType)) ||
      (rule.allowInline && childInline) ||
      Boolean(
        childDef?.group?.split(/\s+/).some((g) => rule.explicitTokens.has(g))
      )
    );
  };

  const allowsElementType = (
    parentType: string,
    childType: string
  ): boolean => {
    if (parentType === 'root') {
      return rootContentRule
        ? matchesContentRule(rootContentRule, childType)
        : !structuralTypes.has(childType);
    }
    const def = map.get(parentType);
    if (!def) return true;
    if (def.void === true || def.excludedChildren?.includes(childType)) {
      return false;
    }
    if (def.contentPrefix?.some((slot) => slot.type === childType)) return true;
    const rule = contentRules.get(parentType);
    return !rule || matchesContentRule(rule, childType);
  };

  const matchesTargetExpr = (
    t: unknown,
    elType: string,
    parentType?: string
  ): boolean => {
    if (!isObj(t)) return true;
    const inner = () => t.inner ?? t.target ?? t.rule;
    switch (t.kind) {
      case 'type': {
        return t.type === elType;
      }
      case 'types':
      case 'elements': {
        return Array.isArray(t.types) && t.types.includes(elType);
      }
      case 'group': {
        return (
          isString(t.group) && Boolean(groupMembers.get(t.group)?.has(elType))
        );
      }
      case 'not': {
        return !matchesTargetExpr(inner(), elType, parentType);
      }
      case 'and':
      case 'or':
      case 'any': {
        const list = Array.isArray(t.targets) ? t.targets : asArr(t.rules);
        return list[t.kind === 'and' ? 'every' : 'some']((sub) =>
          matchesTargetExpr(sub, elType, parentType)
        );
      }
      case 'parent': {
        const sub = inner();
        if (parentType !== undefined) {
          return parentType !== 'root' && matchesTargetExpr(sub, parentType);
        }
        for (const p of map.keys()) {
          if (allowsElementType(p, elType) && matchesTargetExpr(sub, p)) {
            return true;
          }
        }
        return false;
      }
      default: {
        return true;
      }
    }
  };

  const schemaLevelProps = asArr(schemaConfig?.properties);
  if (schemaLevelProps.length) {
    for (const prop of schemaLevelProps) {
      if (!isObj(prop) || !isString(prop.key)) continue;
      const { key, placement, target } = prop;
      if (placement === 'text') {
        getOrInit(textPropsByKey, key, () => []).push(prop);
      }
      if (placement !== 'element') continue;
      getOrInit(elPropsByKey, key, () => []).push(prop);
      for (const [type, def] of map) {
        if (!matchesTargetExpr(target, type)) continue;
        const properties = { ...propertyMaps.get(type), [key]: prop };
        propertyMaps.set(type, properties);
        map.set(type, { ...def, properties });
      }
    }
    for (const { properties, type } of defs) {
      if (!properties) continue;
      for (const [key, desc] of Object.entries(properties)) {
        elPropsByKey
          .get(key)
          ?.push({ ...asObject(desc), target: { kind: 'type', type } });
      }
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
  const canInsert = (parentType: string, childType: string, root?: string) => {
    const rule =
      parentType === 'root' && root
        ? namedRootContentRules.get(root)
        : undefined;
    return rule
      ? matchesContentRule(rule, childType)
      : allowsElementType(parentType, childType);
  };

  const canPlace = (
    nodes: unknown,
    options?: Record<string, unknown>
  ): boolean => {
    const parentType = resolveTypeName(options?.parentType ?? options?.parent);
    if (!parentType) return true;
    const items = asArr(nodes);
    const rule = contentRules.get(parentType);
    const parentNode = isElementNode(options?.parent) ? options.parent : null;
    if (rule && parentNode) {
      const next =
        parentNode.children.length - (options?.replace ? 1 : 0) + items.length;
      if (
        (rule.max !== undefined && next > rule.max) ||
        (rule.min !== undefined &&
          next < parentNode.children.length &&
          next < rule.min)
      ) {
        return false;
      }
    }
    return items.every((item) => {
      if (isTextNode(item)) return !rule || rule.allowText || rule.allowInline;
      const type = resolveTypeName(item);
      return (
        !(type || isString(item)) || allowsElementType(parentType, type ?? '')
      );
    });
  };

  const canWrap = (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: unknown
  ): boolean => {
    const wType = resolveTypeName(wrapperType);
    if (!wType || isVoid(wType)) return false;
    return childType === undefined
      ? !isInline(wType)
      : asArr(childType).every((item) => {
          const cType = resolveTypeName(item);
          return !cType || allowsElementType(wType, cType);
        });
  };

  const isBlockContent = (input?: ElementNode | string): boolean => {
    if (input === undefined) return true;
    const t = typeOf(input);
    const def = map.get(t);
    if (!def) return true;
    if (def.blockContent === false || def.void === true) return false;
    const rule = contentRules.get(t);
    return !rule
      ? !isInline(t)
      : rule.allowBlocks ||
          [...rule.explicitTokens].some((tok) => {
            const entry = map.get(tok);
            return entry ? entry.inline !== true : tok !== 'inline';
          });
  };

  const createDefaultChild = (parentType?: string | ElementNode) => {
    const parent = resolveTypeName(parentType);
    let type = parent && map.get(parent)?.defaultChild;
    if (!type && parent) {
      const rule = contentRules.get(parent);
      if (rule?.allowText && !rule.allowBlocks && !rule.explicitTokens.size) {
        return { text: '' };
      }
      const token = rule?.firstConcreteToken;
      if (token) type = groupMembers.get(token)?.values().next().value ?? token;
    }
    return { children: [{ text: '' }], type: type || 'paragraph' };
  };

  const property = (
    nodeTypeOrName:
      | string
      | Readonly<{
          readonly key?: string;
          readonly placement?: string;
          readonly type?: string;
        }>,
    propName?: string
  ): unknown => {
    if (isString(nodeTypeOrName) && propName !== undefined) {
      return getOwn(propertyMaps.get(nodeTypeOrName), propName);
    }
    const query = isString(nodeTypeOrName) ? undefined : nodeTypeOrName;
    const key = isString(nodeTypeOrName)
      ? nodeTypeOrName
      : nonEmptyString(query?.key);
    if (key === undefined) return undefined;
    if (query?.placement !== 'element') {
      if (query?.placement === 'text' || textPropsByKey.has(key)) {
        return textPropsByKey.get(key)?.at(-1);
      }
    } else if (isString(query.type)) {
      const targetType = query.type;
      return (
        getOwn(propertyMaps.get(targetType), key) ??
        elPropsByKey
          .get(key)
          ?.find((prop) => matchesTargetExpr(prop.target, targetType)) ??
        null
      );
    }
    for (const props of propertyMaps.values()) {
      const v = getOwn(props, key);
      if (v !== undefined) return v;
    }
    return undefined;
  };

  const vocabulary = freeze({
    elements: freeze(
      map.has('paragraph') ? [...map.keys()] : ['paragraph', ...map.keys()]
    ),
    groups: freeze(
      Object.fromEntries([...groupMembers].map(([k, v]) => [k, freeze([...v])]))
    ),
    nodes: map,
  });

  const propertyDefaults = new Map<
    string,
    ReadonlyArray<readonly [string, unknown]>
  >();
  for (const [elType, props] of propertyMaps) {
    const entries: Array<readonly [string, unknown]> = [];
    for (const [k, desc] of Object.entries(props)) {
      if (k === 'type' || k === 'children') continue;
      const extracted = extractPropertyDefault(desc);
      if (extracted !== undefined) entries.push([k, extracted]);
    }
    if (entries.length) propertyDefaults.set(elType, entries);
  }
  const hasPropertyDefaults = propertyDefaults.size > 0;
  const applyNodePropertyDefaults = <T extends Descendant>(node: T): T => {
    if (!hasPropertyDefaults || !isElementNode(node)) return node;
    const defaults = propertyDefaults.get(node.type);
    if (!defaults) return node;
    let patch: Record<string, unknown> | null = null;
    for (const [k, rawDefault] of defaults) {
      if (getOwn(node, k) === undefined) {
        patch ??= { ...node };
        patch[k] = cloneValue(
          isFunction(rawDefault) ? rawDefault() : rawDefault
        );
      }
    }
    return (patch ?? node) as T;
  };

  const hasPropertyValidators = propertyMaps.size > 0;
  const findInvalidNodeProperty = (
    node: ElementNode,
    parentType?: string
  ): string | null => {
    if (!hasPropertyValidators) return null;
    const props = propertyMaps.get(node.type);
    if (!props) return null;
    for (const [k, desc] of Object.entries(props)) {
      const val = getOwn(node, k);
      const decls = elPropsByKey.get(k);
      if (decls) {
        const matches = decls.filter((p) =>
          matchesTargetExpr(p.target, node.type, parentType)
        );
        if (
          matches.length &&
          !matches.some((p) => validatePropertyValue(p, val))
        ) {
          return k;
        }
      } else if (!validatePropertyValue(desc, val)) return k;
    }
    return null;
  };
  const validateNodeProps = (
    node: ElementNode,
    report?: (property: string) => void
  ): boolean => {
    const bad = findInvalidNodeProperty(node);
    if (bad !== null) report?.(bad);
    return bad === null;
  };

  const validateRecord = (collection: string, value: unknown) => {
    const sets = schemaConfig?.records;
    if (
      !isObj(sets) ||
      !Object.hasOwn(sets, collection) ||
      value === undefined
    ) {
      return;
    }
    const set = (
      sets as Record<
        string,
        { spec?: { fields?: Record<string, unknown>; unknownFields?: string } }
      >
    )[collection]?.spec;
    const fields = set?.fields;
    if (!fields) return;
    if (!isObj(value) || Array.isArray(value)) {
      schemaError('Expected record object.');
    }
    for (const [key, field] of Object.entries(fields)) {
      if (!validatePropertyValue(field, value[key])) {
        schemaError(`Invalid record field "${collection}.${key}".`);
      }
    }
    if (
      set.unknownFields === 'reject' &&
      Object.keys(value).some((key) => !Object.hasOwn(fields, key))
    ) {
      schemaError('Unknown record field.');
    }
  };

  const validate = (
    doc: unknown,
    options?: Readonly<Record<string, unknown>>,
    fragment = false
  ): DocumentValue => {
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
    const validDoc = candidate as unknown as DocumentValue;
    const policy = (v: unknown) => asObject(v)?.elements ?? v;
    const unknownPolicy = policy(schemaConfig?.unknown);
    const allowUnknown =
      options?.unknown !== 'reject' &&
      options?.unknownElements !== 'reject' &&
      unknownPolicy !== 'reject' &&
      (unknownPolicy === 'preserve' ||
        policy(options?.unknown) === 'preserve' ||
        options?.unknownElements === 'preserve' ||
        !map.size);
    const ownedRootRules = new Map<string, ParsedContentRule>();
    const checkNodes = (
      nodes: readonly Descendant[],
      parentType: string,
      rootRule?: ParsedContentRule
    ): void => {
      for (const n of nodes) {
        if (!isElementNode(n)) {
          for (const [key, decls] of textPropsByKey) {
            if (!Object.hasOwn(n, key)) continue;
            const matching = decls.filter((p) =>
              matchesTargetExpr(p.target, parentType)
            );
            if (
              matching.length &&
              !matching.some((p) => validatePropertyValue(p, n[key]))
            ) {
              schemaError(
                `Invalid text property "${key}". Expected ${(matching[0].value as { kind?: string })?.kind ?? 'a valid value'}.`
              );
            }
          }
          continue;
        }
        const { type, children } = n;
        const def = map.get(type);
        if (
          n.childRoots &&
          isObj(def?.contentRoots) &&
          !Array.isArray(def.contentRoots)
        ) {
          for (const [slot, root] of Object.entries(n.childRoots)) {
            const desc = root ? getOwn(def.contentRoots, slot) : undefined;
            const c = desc ? extractRuleExpr(asObject(desc)?.content) : null;
            if (root && c) ownedRootRules.set(root, c);
          }
        }
        if (!allowUnknown && type !== 'paragraph' && !def) {
          schemaError(`Unknown element type "${type}"`);
        }
        if (
          parentType === 'root' &&
          def &&
          (rootRule
            ? !matchesContentRule(rootRule, type)
            : !allowsElementType('root', type))
        ) {
          schemaError(`Root cannot contain "${type}".`);
        }
        for (const [propKey, decls] of elPropsByKey) {
          if (
            getOwn(n, propKey) !== undefined &&
            !decls.some((p) => matchesTargetExpr(p.target, type, parentType))
          ) {
            schemaError(
              `Element property "${propKey}" cannot target element "${type}".`
            );
          }
        }
        const badProp = findInvalidNodeProperty(n, parentType);
        if (badProp !== null) {
          const kind = (
            propertyMaps.get(type)?.[badProp] as
              | { value?: { kind?: string } }
              | undefined
          )?.value?.kind;
          schemaError(
            `Editor element property "${badProp}" fails custom property validation.${kind ? ` Expected ${kind}.` : ''}`
          );
        }
        const prefix = def?.contentPrefix ?? [];
        const rule = contentRules.get(type);
        const min = prefix.length + (rule?.min ?? 0);
        if (children.length < min) {
          schemaError(`"${type}" requires at least ${min} children.`);
        }
        if (
          rule?.max !== undefined &&
          children.length > prefix.length + rule.max
        ) {
          schemaError(
            `"${type}" allows at most ${prefix.length + rule.max} children.`
          );
        }
        if (
          fragment ||
          def?.slice?.plainText ||
          prefix.length ||
          def?.excludedChildren ||
          def?.contentMin !== undefined
        ) {
          for (const [i, child] of children.entries()) {
            const childType = isElementNode(child) ? child.type : 'text';
            if (
              allowUnknown &&
              (def?.contentMin === undefined || rule?.allowInline) &&
              i >= prefix.length &&
              !def?.excludedChildren?.includes(childType) &&
              isElementNode(child) &&
              !map.has(childType)
            ) {
              continue;
            }
            const slot = prefix[i];
            if (
              slot
                ? slot.type !== childType
                : def?.excludedChildren?.includes(childType) ||
                  (rule && !matchesContentRule(rule, childType))
            ) {
              schemaError(`"${type}" cannot contain "${childType}" at ${i}.`);
            }
          }
        }
        if (children.length) checkNodes(children, type);
      }
    };
    checkNodes(validDoc.children, fragment ? 'fragment' : 'root');
    if (isObj(validDoc.roots)) {
      for (const [rKey, rNodes] of Object.entries(validDoc.roots)) {
        assertValidRootKey(rKey);
        if (Array.isArray(rNodes)) {
          checkNodes(
            rNodes,
            'root',
            ownedRootRules.get(rKey) ?? namedRootContentRules.get(rKey)
          );
        }
      }
    }
    validateRecordSets(validDoc.records, validateRecord);
    return validDoc;
  };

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
  const identityValue: SchemaIdentity = freeze(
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
  const identity: CompiledSchemaIdentity = Object.assign(
    () => identityValue,
    identityValue
  );

  const findForbiddenContentRootType = (
    ownerType: string,
    slot: string,
    nodes: readonly Descendant[],
    parentDepth = 0
  ): string | null => {
    const cr = map.get(ownerType)?.contentRoots;
    const slotSpec =
      isObj(cr) && !Array.isArray(cr) ? asObject(cr[slot]) : null;
    if (!slotSpec) return null;
    const { content } = slotSpec;
    const constraint = parentDepth === 0 ? extractRuleExpr(content) : null;
    if (constraint) {
      for (const node of nodes) {
        if (isElementNode(node) && !matchesContentRule(constraint, node.type)) {
          return node.type;
        }
      }
    }
    const excluded = extractExcludedContentTypes(content);
    return excluded.size
      ? findElement(nodes, (node) =>
          excluded.has(node.type) ? node.type : null
        )
      : null;
  };

  let rootConstraint: CompiledRootConstraint | undefined;
  const prefixSlots =
    rawRoot && Array.isArray(rawRoot.prefix) && rawRoot.prefix.length
      ? contentPrefix(rawRoot.prefix, true)
      : [];
  if (prefixSlots.length) {
    const rem = Array.isArray(rawRoot?.remainder)
      ? undefined
      : asObject(rawRoot?.remainder);
    const rawDef = rem?.default;
    let remainderDefault: CompiledRootConstraint['remainderDefault'];
    if (isObj(rawDef) && !Array.isArray(rawDef) && isString(rawDef.type)) {
      const { type, ...props } = rawDef;
      remainderDefault = freeze({
        ...(Object.keys(props).length ? { properties: freeze(props) } : {}),
        type,
      });
    } else {
      const allowed = asObject(rem?.allowed);
      const type =
        nonEmptyString(rawDef) ??
        (allowed?.kind === 'type'
          ? asString(allowed.type)
          : allowed?.kind === 'types' || allowed?.kind === 'elements'
            ? asString(asArr(allowed.types)[0])
            : undefined);
      if (type !== undefined) remainderDefault = freeze({ type });
    }
    rootConstraint = freeze({
      prefix: freeze(prefixSlots),
      ...(remainderDefault ? { remainderDefault } : {}),
      remainderMin: contentLimit(rem?.min) || 0,
    });
  }

  const rootMax = contentLimit(rawRoot?.max);
  const explicitMin = contentLimit(rawRoot?.min) ?? 0;
  const rootMin = rootConstraint
    ? Math.max(
        explicitMin,
        rootConstraint.prefix.length + rootConstraint.remainderMin
      )
    : rawRoot
      ? explicitMin
      : undefined;

  const elementInfoCache = new Map<string, Record<string, unknown>>();
  const resolveElementLookupKey = (input: unknown): string | undefined => {
    if (isString(input)) return input;
    if (!isObj(input)) return undefined;
    if (isString(input.type) && map.has(input.type)) return input.type;
    const key = asString(input.key);
    const spec = input.spec as
      | { node?: { type?: unknown }; schema?: { element?: { type?: unknown } } }
      | undefined;
    return (
      (key !== undefined ? aliases?.get(key) : undefined) ??
      asString(spec?.node?.type) ??
      asString(spec?.schema?.element?.type) ??
      (resolveElementLookupKey(input.handle) || key)
    );
  };
  const getElementInfo = (typeOrPlugin: unknown) => {
    const type = resolveElementLookupKey(typeOrPlugin);
    const def = type ? map.get(type) : undefined;
    if (!type || !def) return undefined;
    return getOrInit(elementInfoCache, type, () =>
      freeze({
        ...def,
        behavior: getElementBehavior(type),
        content: freeze({
          allowedElementTypes: freeze([
            ...(def.defaultChild === 'paragraph' && !map.has('paragraph')
              ? ['paragraph']
              : []),
            ...[...map.keys()].filter((t) => allowsElementType(type, t)),
          ]),
          allowsText:
            contentRules.get(type)?.allowText ?? !isBlockContent(type),
          ...(def.defaultChild ? { default: { type: def.defaultChild } } : {}),
          ...(def.content !== undefined ? { expression: def.content } : {}),
          ...(def.contentMax !== undefined ? { max: def.contentMax } : {}),
          ...(def.contentMin !== undefined ? { min: def.contentMin } : {}),
        }),
        groups: freeze(
          [...groupMembers]
            .filter(([, members]) => members.has(type))
            .map(([g]) => g)
        ),
      })
    );
  };

  const createElement = (
    type: string,
    props: Readonly<Record<string, unknown>>,
    ancestors: readonly string[]
  ): ElementNode => {
    if (ancestors.includes(type)) {
      schemaError(`Recursive default child "${type}".`);
    }
    const def = map.get(type);
    const rule = contentRules.get(type);
    const next = [...ancestors, type];
    const children: Descendant[] = (def?.contentPrefix ?? []).map((slot) =>
      createElement(slot.type, slot.properties, next)
    );
    for (let i = 0; i < (rule?.min ?? (children.length ? 0 : 1)); i++) {
      const child =
        rule || def?.defaultChild ? createDefaultChild(type) : { text: '' };
      children.push(
        isElementNode(child) ? createElement(child.type, {}, next) : child
      );
    }
    return applyNodePropertyDefaults({ ...props, children, type });
  };

  return {
    allowsElementType,
    applyNodePropertyDefaults,
    assertDocument: validate,
    assertFragment: (nodes) => {
      validate(nodes, undefined, true);
    },
    canInsert,
    canPlace,
    canWrap,
    create: (input, props = {}) => {
      const type = resolveElementLookupKey(input);
      if (!type || (!map.has(type) && type !== 'paragraph')) {
        schemaError('Unknown element type');
      }
      return createElement(type, props, []);
    },
    createDefaultChild,
    element: getElementInfo,
    findForbiddenContentRootType,
    getElementBehavior,
    getElementContentRoots,
    getElementSlicePolicy,
    getVocabulary: () => vocabulary,
    hasPropertyDefaults,
    hasPropertyValidators,
    identity,
    isBlock,
    isBlockContent,
    isElementTypeInGroup: (type, group) =>
      groupMembers.get(group)?.has(type) ?? false,
    isInline,
    isObject,
    isVoid,
    nodes: map,
    property,
    ...(schemaConfig?.roots ? { hasNamedRoots: true } : {}),
    ...(rootConstraint ? { rootConstraint } : {}),
    ...(rootMax !== undefined ? { rootMax } : {}),
    ...(rootMin !== undefined ? { rootMin } : {}),
    ...(schemaConfig?.unknown !== undefined
      ? { unknown: schemaConfig.unknown }
      : {}),
    validateNodeProps,
    validateRecord,
  };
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
  const lo = Math.max(0, startIdx);
  const hi = Math.min(nodes.length - 1, endIdx);

  for (let i = lo; i <= hi; i += 1) {
    const node = nodes[i];
    const nextDepth = depth + 1;
    const isStart = from !== null && i === startIdx;
    const isEnd = to !== null && i === endIdx;

    if (isTextNode(node)) {
      const startOff =
        isStart && from.path.length === nextDepth ? from.offset : 0;
      const endOff =
        isEnd && to.path.length === nextDepth ? to.offset : node.text.length;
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
      isStart && from.path.length > nextDepth ? from : null;
    const subTo: Point | null = isEnd && to.path.length > nextDepth ? to : null;

    const slicedChildren = sliceNodesRange(
      node.children,
      nextDepth,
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

function getPreserveContextBarrierDepth(
  children: readonly Descendant[],
  path: Path,
  schema: CompiledSchema
): number | null {
  for (let d = 0; d < path.length - 1; d += 1) {
    const anc = getNodeAt(children, path.slice(0, d + 1));
    if (!anc || !isElementNode(anc)) continue;
    const policy = schema.getElementSlicePolicy?.(anc.type);
    const rawSlice = (schema.element(anc.type) as NodeSchema | undefined)
      ?.slice;
    if (
      schema.isVoid(anc.type) ||
      policy?.preserveContext === true ||
      rawSlice?.preserveContext === true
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

  // Single-leaf fast lane (skip when an ancestor declares slice.preserveContext)
  if (pathEquals(from.path, to.path)) {
    const leaf = getNodeAt(children, from.path);
    if (leaf && isTextNode(leaf)) {
      const barrier = schema
        ? getPreserveContextBarrierDepth(children, from.path, schema)
        : null;
      if (barrier === null) {
        let sliced: Descendant = {
          ...cloneValue(leaf),
          text: leaf.text.slice(from.offset, to.offset),
        };
        if (from.path.length >= 3 && schema) {
          for (let d = from.path.length - 2; d >= 1; d -= 1) {
            const anc = getNodeAt(children, from.path.slice(0, d + 1));
            if (anc && isElementNode(anc) && schema.isInline(anc.type)) {
              const { children: _children, ...rest } = anc;
              sliced = {
                ...cloneValue(rest),
                children: [sliced],
              };
            } else {
              break;
            }
          }
        }
        return {
          fragment: [sliced],
          openEnd: 0,
          openStart: 0,
        };
      }
      return {
        fragment: sliceNodesRange(children, 0, from, to),
        openEnd: barrier,
        openStart: barrier,
      };
    }
  }

  const fragment = sliceNodesRange(children, 0, from, to);
  let lcaDepth = 0;
  while (
    lcaDepth < from.path.length - 1 &&
    lcaDepth < to.path.length - 1 &&
    from.path[lcaDepth] === to.path[lcaDepth]
  ) {
    lcaDepth += 1;
  }
  const openDepth = (path: Path) => {
    const depth = Math.max(0, path.length - lcaDepth - 1);
    const barrier = schema
      ? getPreserveContextBarrierDepth(children, path, schema)
      : null;
    return Math.min(depth, barrier ?? depth);
  };
  const openStart = openDepth(from.path);
  return { fragment, openEnd: openDepth(to.path), openStart };
}

function normalizeElementChildren(
  nodes: readonly Descendant[],
  schema?: CompiledSchema
): Descendant[] {
  const out: Descendant[] = [];
  for (let j = 0; j < nodes.length; j += 1) {
    const child = nodes[j];
    if (isTextNode(child)) {
      const prev = out.at(-1);
      if (prev && isTextNode(prev) && hasSameLeafMarks(prev, child)) {
        out[out.length - 1] = { ...prev, text: prev.text + child.text };
      } else {
        out.push(child);
      }
      continue;
    }
    const { children } = child;
    const normalized = schema?.isVoid(child.type)
      ? children.length === 1 && isTextNode(children[0])
        ? children
        : [{ text: '' }]
      : normalizeElementChildren(children, schema);
    const inline = schema?.isInline(child.type);
    if (inline && !isTextNode(out.at(-1))) out.push({ text: '' });
    out.push({ ...child, children: normalized });
    if (inline && !isTextNode(nodes[j + 1])) out.push({ text: '' });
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
  return mapElements(nodes, (node) => {
    const children = applyTreePropertyDefaults(node.children, schema);
    return applyDefaults(
      children === node.children ? node : { ...node, children }
    );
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

import {
  hasSameLeafMarks,
  cloneValue,
  getNodeAt,
  pathCompare,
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
} from './schema-content';
import { setRootStorageContract } from './set-root-storage';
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

function propertyDescriptor(raw: Record<string, unknown>) {
  return raw.placement === 'element' || raw.placement === 'text'
    ? (asObject(raw.value) ?? raw)
    : raw;
}

function validatePropertyValue(descriptor: unknown, value: unknown): boolean {
  if (!isObj(descriptor)) return true;
  const desc = propertyDescriptor(descriptor);
  const opts = asObject(desc.opts) ?? desc;
  if (value === undefined) {
    return !(opts.required === true || desc.required === true);
  }
  const kind = isString(desc.kind) ? desc.kind : undefined;
  if (
    (kind === 'string' && !isString(value)) ||
    (kind === 'number' &&
      (typeof value !== 'number' || !Number.isFinite(value))) ||
    (kind === 'boolean' && typeof value !== 'boolean') ||
    (kind === 'array' && !Array.isArray(value)) ||
    (kind === 'object' &&
      (typeof value !== 'object' || value === null || Array.isArray(value))) ||
    (kind === 'enum' &&
      Array.isArray(desc.values) &&
      !desc.values.includes(value))
  ) {
    return false;
  }
  const validateFn = isFunction(desc.opts)
    ? desc.opts
    : isFunction(opts.validate)
      ? opts.validate
      : isFunction(desc.validate)
        ? desc.validate
        : null;
  return !validateFn || Boolean((validateFn as (v: unknown) => boolean)(value));
}

function extractPropertyDefault(raw: unknown) {
  if (!isObj(raw)) return undefined;
  const desc = propertyDescriptor(raw);
  for (const source of [desc, asObject(desc.opts), raw]) {
    if (
      source &&
      Object.hasOwn(source, 'default') &&
      source.default !== undefined
    ) {
      return source.default;
    }
  }
  return undefined;
}

const SCHEMA_FNV_OFFSET_BASIS = 0xcb_f2_9c_e4_84_22_23_25n;
const SCHEMA_FNV_PRIME = 0x1_00_00_00_01_b3n;
const SCHEMA_FNV_MASK = 0xff_ff_ff_ff_ff_ff_ff_ffn;

function fnv1a64SchemaHex(input: string): string {
  let hash = SCHEMA_FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * SCHEMA_FNV_PRIME) & SCHEMA_FNV_MASK;
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

function isNamed(
  config?: SchemaIdentityConfig
): config is SchemaIdentityConfig & { id: string } {
  return isObj(config) && !!nonEmptyString(config.id);
}

const schemaVersion = (config: SchemaIdentityConfig) =>
  typeof config.version === 'number' ? config.version : 1;

/** Computes a deterministic `fnv1a64:...` schema fingerprint shared across core and migrations. */
export function computeSchemaFingerprint(
  elements: readonly string[],
  schemaConfig?: SchemaIdentityConfig
): string {
  const sortedElements = [...new Set(elements)].sort();
  const hasNamed = isNamed(schemaConfig);
  const identity = hasNamed
    ? `${schemaConfig.id}@${schemaVersion(schemaConfig)}`
    : 'derived';
  let rootKey = '';
  if (
    schemaConfig &&
    'root' in schemaConfig &&
    schemaConfig.root !== undefined
  ) {
    try {
      rootKey = `|root:${JSON.stringify(schemaConfig.root)}`;
    } catch {
      rootKey = '|root:custom';
    }
  }
  let canonical = `${identity}:${sortedElements.join(',')}${rootKey}`;
  if (!hasNamed && Array.isArray(schemaConfig?.properties)) {
    const marks = schemaConfig.properties
      .filter((prop) => prop?.placement === 'text' && isString(prop.key))
      .map((prop): string => prop.key)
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
  for (const [collection, rows] of Object.entries(records)) {
    if (!isObj(rows) || Array.isArray(rows)) {
      schemaError('Expected record set.');
    }
    for (const row of Object.values(rows)) validate(collection, row);
  }
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(
  defs: readonly NodeSchema[],
  schemaConfig?: SchemaIdentityConfig,
  aliases?: ReadonlyMap<string, string>
): CompiledSchema {
  const map = new Map<string, NodeSchema>();
  const contentRules = new Map<string, ParsedContentRule>();
  const propertyMaps = new Map<string, Readonly<Record<string, unknown>>>();
  const textPropertyMap = new Map<string, Readonly<Record<string, unknown>>>();
  const groupMembers = new Map<string, Set<string>>();
  const schemaElementPropsByKey = new Map<
    string,
    Array<Record<string, unknown>>
  >();

  const addGroupMember = (groupName: string, elType: string): void => {
    getOrInit(groupMembers, groupName, () => new Set()).add(elType);
  };

  const structuralBlocks = new Set(
    'column summary tableCell tableHeader tableRow td th tr'.split(' ')
  );
  const structuralTypes = new Set<string>();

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
      parsedRule !== undefined ||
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
    if (def.properties && Object.keys(def.properties).length > 0) {
      propertyMaps.set(def.type, def.properties);
    }
    const isStructural =
      def.blockContent === false ||
      (def.blockContent !== true && structuralBlocks.has(def.type));
    if (isStructural) {
      structuralTypes.add(def.type);
    }
    if (def.inline === true) {
      addGroupMember('inline', def.type);
    } else {
      addGroupMember('block', def.type);
      if (!isStructural) {
        addGroupMember('core:block-content', def.type);
      }
      if (
        def.void !== true &&
        (!parsedRule ||
          ((parsedRule.allowText || parsedRule.allowInline) &&
            !parsedRule.allowBlocks &&
            parsedRule.explicitTokens.size === 0))
      ) {
        addGroupMember('textBlock', def.type);
      }
    }
    if (isString(def.group)) {
      for (const g of def.group.split(/\s+/)) {
        if (g) addGroupMember(g, def.type);
      }
    }
    if (Array.isArray(def.groups)) {
      for (const g of def.groups) {
        if (isString(g) && g) addGroupMember(g, def.type);
      }
    }
  }

  if (!map.has('paragraph')) {
    addGroupMember('block', 'paragraph');
    addGroupMember('core:block-content', 'paragraph');
    addGroupMember('textBlock', 'paragraph');
  }

  const rawRoot = asObject(schemaConfig?.root);
  const extractRuleExpr = (raw: unknown): ParsedContentRule | null => {
    if (isString(raw)) return parseContentExpression(raw);
    if (!isObj(raw) || asArr(raw.prefix).length) return null;
    const expression = contentExpression(asObject(raw.allowed) ?? raw);
    return expression === undefined ? null : parseContentExpression(expression);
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
    const childIsInline = childDef?.inline === true;
    const childIsStructural = structuralTypes.has(childType);
    if (rule.explicitTokens.has(childType)) return true;
    if (rule.allowBlocks && !childIsInline && !childIsStructural) return true;
    if (rule.allowInline && childIsInline) return true;
    if (childDef?.group) {
      for (const g of childDef.group.split(/\s+/)) {
        if (rule.explicitTokens.has(g)) return true;
      }
    }
    return false;
  };

  const allowsElementType = (
    parentType: string,
    childType: string
  ): boolean => {
    const childIsStructural = structuralTypes.has(childType);
    if (parentType === 'root') {
      if (!rootContentRule) {
        return !childIsStructural;
      }
      return matchesContentRule(rootContentRule, childType);
    }
    const parentDef = map.get(parentType);
    if (!parentDef) return true;
    if (
      parentDef.void === true ||
      parentDef.excludedChildren?.includes(childType)
    ) {
      return false;
    }
    if (parentDef.contentPrefix?.some((slot) => slot.type === childType)) {
      return true;
    }
    const rule = contentRules.get(parentType);
    if (!rule) return true;
    return matchesContentRule(rule, childType);
  };

  const matchesTargetExpr = (
    t: unknown,
    elType: string,
    parentType?: string
  ): boolean => {
    if (!isObj(t)) return true;
    const rec = t;
    switch (rec.kind) {
      case 'type': {
        return isString(rec.type) && rec.type === elType;
      }
      case 'types':
      case 'elements': {
        return Array.isArray(rec.types) && rec.types.includes(elType);
      }
      case 'group': {
        if (!isString(rec.group)) return false;
        const members = groupMembers.get(rec.group);
        return Boolean(members?.has(elType));
      }
      case 'not': {
        return !matchesTargetExpr(
          rec.inner ?? rec.target ?? rec.rule,
          elType,
          parentType
        );
      }
      case 'and':
      case 'or':
      case 'any': {
        const list = Array.isArray(rec.targets)
          ? rec.targets
          : asArr(rec.rules);
        return list[rec.kind === 'and' ? 'every' : 'some']((sub) =>
          matchesTargetExpr(sub, elType, parentType)
        );
      }
      case 'parent': {
        const inner = rec.inner ?? rec.target ?? rec.rule;
        if (parentType !== undefined) {
          return parentType === 'root'
            ? false
            : matchesTargetExpr(inner, parentType);
        }
        for (const candParent of map.keys()) {
          if (
            allowsElementType(candParent, elType) &&
            matchesTargetExpr(inner, candParent)
          ) {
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
      if (placement === 'text') textPropertyMap.set(key, prop);
      if (placement !== 'element') continue;
      getOrInit(schemaElementPropsByKey, key, () => []).push(prop);
      for (const [type, def] of map) {
        if (!matchesTargetExpr(target, type)) continue;
        const properties = { ...propertyMaps.get(type), [key]: prop };
        propertyMaps.set(type, properties);
        map.set(type, { ...def, properties });
      }
    }
    // A targeted property can share its key with a node's own declaration.
    // Keep both validators, each scoped to the types that declared it.
    for (const { properties, type } of defs) {
      if (!properties) continue;
      for (const [key, descriptor] of Object.entries(properties)) {
        schemaElementPropsByKey.get(key)?.push({
          ...asObject(descriptor),
          target: { kind: 'type', type },
        });
      }
    }
  }

  const typeOf = (input: ElementNode | string): string =>
    isString(input) ? input : input.type;

  const isInline = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.inline === true;

  const isObject = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.object === true;

  const isVoid = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.void === true;

  const isBlock = (input: ElementNode | string): boolean => !isInline(input);

  const canInsert = (
    parentType: string,
    childType: string,
    root?: string
  ): boolean => {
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
    const items = Array.isArray(nodes) ? nodes : [nodes];
    const rule = contentRules.get(parentType);
    const parentNode = isElementNode(options?.parent) ? options.parent : null;
    if (rule && parentNode) {
      const nextCount =
        parentNode.children.length - (options?.replace ? 1 : 0) + items.length;
      if (rule.max !== undefined && nextCount > rule.max) return false;
      if (
        rule.min !== undefined &&
        nextCount < parentNode.children.length &&
        nextCount < rule.min
      ) {
        return false;
      }
    }
    for (const item of items) {
      if (isTextNode(item)) {
        if (rule && !rule.allowText && !rule.allowInline) return false;
      } else {
        const type = resolveTypeName(item);
        if (
          (type || isString(item)) &&
          !allowsElementType(parentType, type ?? '')
        ) {
          return false;
        }
      }
    }
    return true;
  };

  const canWrap = (
    wrapperType: string | ElementNode | Record<string, unknown>,
    childType?: unknown
  ): boolean => {
    const wType = resolveTypeName(wrapperType);
    if (!wType || isVoid(wType)) return false;
    if (childType === undefined) return !isInline(wType);
    for (const item of Array.isArray(childType) ? childType : [childType]) {
      const cType = resolveTypeName(item);
      if (cType && !allowsElementType(wType, cType)) return false;
    }
    return true;
  };

  const isBlockContent = (input?: ElementNode | string): boolean => {
    if (input === undefined) return true;
    const t = typeOf(input);
    const def = map.get(t);
    if (!def) return true;
    if (def.blockContent === false) return false;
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
      const props = propertyMaps.get(nodeTypeOrName);
      return props && Object.hasOwn(props, propName)
        ? props[propName]
        : undefined;
    }
    const query = isString(nodeTypeOrName) ? undefined : nodeTypeOrName;
    const key = isString(nodeTypeOrName)
      ? nodeTypeOrName
      : nonEmptyString(query?.key);
    if (key === undefined) return undefined;
    if (query?.placement !== 'element') {
      if (query?.placement === 'text' || textPropertyMap.has(key)) {
        return textPropertyMap.get(key);
      }
    } else if (isString(query.type)) {
      const { type } = query;
      const props = propertyMaps.get(type);
      if (props && Object.hasOwn(props, key)) return props[key];
      return (
        schemaElementPropsByKey
          .get(key)
          ?.find((prop) => matchesTargetExpr(prop.target, type)) ?? null
      );
    }
    for (const props of propertyMaps.values()) {
      if (Object.hasOwn(props, key)) return props[key];
    }
    return undefined;
  };

  const vocabulary = Object.freeze({
    elements: Object.freeze(
      map.has('paragraph')
        ? Array.from(map.keys())
        : ['paragraph', ...map.keys()]
    ),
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
    if (entries.length > 0) {
      propertyDefaults.set(elType, entries);
    }
  }
  const hasPropertyDefaults = propertyDefaults.size > 0;
  const applyNodePropertyDefaults = <T extends Descendant>(node: T): T => {
    if (!hasPropertyDefaults || !isElementNode(node)) return node;
    const defaults = propertyDefaults.get(node.type);
    if (!defaults) return node;
    const rec = node as Readonly<Record<string, unknown>>;
    let patch: Record<string, unknown> | null = null;
    for (const [k, rawDefault] of defaults) {
      if (!Object.hasOwn(rec, k) || rec[k] === undefined) {
        if (!patch) patch = { ...rec };
        const val = isFunction(rawDefault) ? rawDefault() : rawDefault;
        patch[k] =
          val !== null && typeof val === 'object' ? cloneValue(val) : val;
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
    const rec = node as Readonly<Record<string, unknown>>;
    for (const [k, desc] of Object.entries(props)) {
      const val = Object.hasOwn(rec, k) ? rec[k] : undefined;
      const declarations = schemaElementPropsByKey.get(k);
      if (declarations) {
        const matches = declarations.filter((prop) =>
          matchesTargetExpr(prop.target, node.type, parentType)
        );
        if (
          matches.length &&
          !matches.some((prop) => validatePropertyValue(prop, val))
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
    const invalidKey = findInvalidNodeProperty(node);
    if (invalidKey === null) return true;
    report?.(invalidKey);
    return false;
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
        {
          spec?: { fields?: Record<string, unknown>; unknownFields?: string };
        }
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
      !candidate ||
      typeof candidate !== 'object' ||
      Array.isArray(candidate) ||
      !Array.isArray((candidate as DocumentValue).children)
    ) {
      throw new Error(
        'Invalid document: expected an object with a "children" array'
      );
    }
    const validDoc = candidate as DocumentValue;
    const policy = (value: unknown) => asObject(value)?.elements ?? value;
    const unknownPolicy = policy(schemaConfig?.unknown);
    const allowUnknownElements =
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
          for (const [key, desc] of textPropertyMap) {
            if (
              Object.hasOwn(n, key) &&
              matchesTargetExpr(desc.target, parentType) &&
              !validatePropertyValue(desc, n[key]) &&
              !schemaLevelProps.some(
                (prop) =>
                  isObj(prop) &&
                  prop.key === key &&
                  prop.placement === 'text' &&
                  matchesTargetExpr(prop.target, parentType) &&
                  validatePropertyValue(prop, n[key])
              )
            ) {
              schemaError(
                `Invalid text property "${key}". Expected ${(desc.value as { kind?: string })?.kind ?? 'a valid value'}.`
              );
            }
          }
          continue;
        }
        const { type, children } = n;
        const def = map.get(type);
        if (n.childRoots) {
          const slots = def?.contentRoots;
          if (slots && !Array.isArray(slots)) {
            for (const [slot, root] of Object.entries(n.childRoots)) {
              if (!root || !Object.hasOwn(slots, slot)) continue;
              const descriptor = (
                slots as Record<string, { content?: unknown }>
              )[slot];
              const constraint = extractRuleExpr(descriptor.content);
              if (constraint) ownedRootRules.set(root, constraint);
            }
          }
        }
        if (!allowUnknownElements && type !== 'paragraph' && !def) {
          schemaError(`Unknown element type "${type}"`);
        }
        if (
          parentType === 'root' &&
          def &&
          (rootRule
            ? !matchesContentRule(rootRule, type)
            : !allowsElementType('root', type))
        ) {
          schemaError(`Root cannot contain element "${type}".`);
        }
        if (schemaElementPropsByKey.size) {
          for (const [propKey, declarations] of schemaElementPropsByKey) {
            if (!Object.hasOwn(n, propKey) || n[propKey] === undefined) {
              continue;
            }
            if (
              !declarations.some((prop) =>
                matchesTargetExpr(prop.target, type, parentType)
              )
            ) {
              schemaError(
                `Element property "${propKey}" cannot target element "${type}".`
              );
            }
          }
        }
        if (hasPropertyValidators) {
          const invalidProp = findInvalidNodeProperty(n, parentType);
          if (invalidProp !== null) {
            const descriptor = propertyMaps.get(type)?.[invalidProp] as
              | { value?: { kind?: string } }
              | undefined;
            const kind = descriptor?.value?.kind;
            schemaError(
              `Editor element property "${invalidProp}" fails custom property validation.${
                kind ? ` Expected ${kind}.` : ''
              }`
            );
          }
        }

        const prefix = def?.contentPrefix ?? [];
        const rule = contentRules.get(type);
        const min = prefix.length + (rule?.min ?? 0);
        if (children.length < min) {
          schemaError(`Element "${type}" requires at least ${min} children.`);
        }
        if (
          rule?.max !== undefined &&
          children.length > prefix.length + rule.max
        ) {
          schemaError(
            `Element "${type}" allows at most ${prefix.length + rule.max} children.`
          );
        }
        if (
          fragment ||
          def?.slice?.plainText ||
          prefix.length ||
          def?.excludedChildren ||
          def?.contentMin !== undefined
        ) {
          for (const [index, child] of children.entries()) {
            const childType = isElementNode(child) ? child.type : 'text';
            if (
              allowUnknownElements &&
              (def?.contentMin === undefined || rule?.allowInline) &&
              index >= prefix.length &&
              !def?.excludedChildren?.includes(childType) &&
              isElementNode(child) &&
              !map.has(childType)
            ) {
              continue;
            }
            const slot = prefix[index];
            if (
              slot
                ? slot.type !== childType
                : def?.excludedChildren?.includes(childType) ||
                  (rule && !matchesContentRule(rule, childType))
            ) {
              schemaError(
                `Element "${type}" cannot contain "${childType}" at index ${index}.`
              );
            }
          }
        }
        if (children.length) checkNodes(children, type);
      }
    };
    checkNodes(validDoc.children, fragment ? 'fragment' : 'root');
    if (isObj(validDoc.roots)) {
      for (const [rKey, rNodes] of Object.entries(validDoc.roots)) {
        if (rKey.includes('*')) {
          schemaError(`Root key "${rKey}" must not contain wildcard "*".`);
        }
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
    const t = typeOf(input);
    const def = map.get(t);
    return {
      atom: def?.void === true,
      markableVoid: def?.markableVoid === true,
      voidKind: def?.void
        ? def.markableVoid
          ? ('markable-inline' as const)
          : def.inline
            ? ('inline' as const)
            : ('block' as const)
        : undefined,
      inline: def?.inline === true,
      readOnly: def?.readOnly === true,
      selectable: def?.selectable !== false,
      void: def?.void === true,
    };
  };

  const getElementSlicePolicy = (input: ElementNode | string) => {
    const t = typeOf(input);
    const def = map.get(t);
    const slice = def?.slice;
    const preserveContext = slice?.preserveContext === true;
    return {
      endMatter: slice?.endMatter === true,
      plainText: slice?.plainText === true,
      preserveContext,
      replaceWhenCovered: slice?.replaceWhenCovered ?? !preserveContext,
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
    const t = typeOf(input);
    const def = map.get(t);
    const out: Record<string, unknown> = {};
    if (def?.contentRoots) {
      if (Array.isArray(def.contentRoots)) {
        for (const slot of def.contentRoots) {
          out[slot] = slot;
        }
      } else if (typeof def.contentRoots === 'object') {
        Object.assign(out, def.contentRoots);
      }
    }
    if (
      typeof input === 'object' &&
      input !== null &&
      input.childRoots &&
      typeof input.childRoots === 'object'
    ) {
      for (const [slot, rootName] of Object.entries(input.childRoots)) {
        if (rootName !== undefined) {
          out[slot] = rootName;
        }
      }
    }
    return out;
  }

  const hasNamedSchema = isNamed(schemaConfig);
  const contract =
    !hasNamedSchema && schemaConfig
      ? setRootStorageContract(
          map,
          schemaConfig,
          defs.every((def) => Object.keys(def).every((key) => key === 'type'))
        )
      : undefined;
  const fingerprint = () => {
    const explicit = nonEmptyString(schemaConfig?.fingerprint);
    if (explicit) return explicit;
    if (contract) return fnv1a64SchemaHex(contract);
    const base = computeSchemaFingerprint(vocabulary.elements, schemaConfig);
    const objects = defs
      .filter((d) => d.object === true)
      .map((d) => d.type)
      .sort();
    return objects.length
      ? fnv1a64SchemaHex(`${base}|obj:${objects.join(',')}`)
      : base;
  };
  const computedFingerprint = fingerprint();
  const identityValue: SchemaIdentity = hasNamedSchema
    ? Object.freeze({
        fingerprint: computedFingerprint,
        id: schemaConfig.id,
        kind: 'named' as const,
        version: schemaVersion(schemaConfig),
      })
    : Object.freeze({
        elements: vocabulary.elements,
        fingerprint: computedFingerprint,
        id: 'default',
        kind: 'derived' as const,
        version: 1,
      });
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
    const def = map.get(ownerType);
    const cr = def?.contentRoots;
    if (!isObj(cr) || Array.isArray(cr)) return null;
    const slotSpec = (cr as Record<string, unknown>)[slot];
    if (!isObj(slotSpec)) return null;
    const { content } = slotSpec;
    // Slot content applies to direct children. Explicit exclusions cover the full subtree.
    const constraint = parentDepth === 0 ? extractRuleExpr(content) : null;
    if (constraint) {
      for (const node of nodes) {
        if (isElementNode(node) && !matchesContentRule(constraint, node.type)) {
          return node.type;
        }
      }
    }
    const excluded = extractExcludedContentTypes(content);
    if (excluded.size === 0) return null;
    const scan = (list: readonly Descendant[]): string | null => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        if (excluded.has(n.type)) return n.type;
        if (n.children.length > 0) {
          const hit = scan(n.children);
          if (hit) return hit;
        }
      }
      return null;
    };
    return scan(nodes);
  };

  let rootConstraint: CompiledRootConstraint | undefined;
  if (rawRoot && Array.isArray(rawRoot.prefix) && rawRoot.prefix.length) {
    const prefixSlots = contentPrefix(rawRoot.prefix, true);
    if (prefixSlots.length) {
      const rem = Array.isArray(rawRoot.remainder)
        ? undefined
        : asObject(rawRoot.remainder);
      const remMin = contentLimit(rem?.min) || 0;
      let remainderDefault: CompiledRootConstraint['remainderDefault'];
      const rawDef = rem?.default;
      if (isObj(rawDef) && !Array.isArray(rawDef) && isString(rawDef.type)) {
        const { type, ...props } = rawDef;
        remainderDefault = Object.freeze({
          ...(Object.keys(props).length
            ? { properties: Object.freeze(props) }
            : {}),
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
        if (type !== undefined) remainderDefault = Object.freeze({ type });
      }
      rootConstraint = Object.freeze({
        prefix: Object.freeze(prefixSlots),
        ...(remainderDefault ? { remainderDefault } : {}),
        remainderMin: remMin,
      });
    }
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
    const key = asString(input.key);
    if (isString(input.type) && map.has(input.type)) {
      return input.type;
    }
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
    if (!type) return undefined;
    const def = map.get(type);
    if (!def) return undefined;
    let cached = elementInfoCache.get(type);
    if (!cached) {
      const groups: string[] = [];
      for (const [gName, members] of groupMembers) {
        if (members.has(type)) groups.push(gName);
      }
      const allowedElementTypes: string[] = [];
      if (def.defaultChild === 'paragraph' && !map.has('paragraph')) {
        allowedElementTypes.push('paragraph');
      }
      for (const candType of map.keys()) {
        if (allowsElementType(type, candType)) {
          allowedElementTypes.push(candType);
        }
      }
      cached = Object.freeze({
        ...def,
        behavior: getElementBehavior(type),
        content: Object.freeze({
          allowsText:
            contentRules.get(type)?.allowText ?? !isBlockContent(type),
          allowedElementTypes: Object.freeze(allowedElementTypes),
          ...(def.defaultChild ? { default: { type: def.defaultChild } } : {}),
          ...(def.content !== undefined ? { expression: def.content } : {}),
          ...(def.contentMax !== undefined ? { max: def.contentMax } : {}),
          ...(def.contentMin !== undefined ? { min: def.contentMin } : {}),
        }),
        groups: Object.freeze(groups),
      });
      elementInfoCache.set(type, cached);
    }
    return cached;
  };

  const createElement = (
    type: string,
    props: Readonly<Record<string, unknown>>,
    ancestors: readonly string[]
  ): ElementNode => {
    if (ancestors.includes(type)) {
      schemaError(`Recursive default child for "${type}".`);
    }
    const def = map.get(type);
    const rule = contentRules.get(type);
    const next = [...ancestors, type];
    const children: Descendant[] = (def?.contentPrefix ?? []).map((slot) =>
      createElement(slot.type, slot.properties, next)
    );
    const count = rule?.min ?? (children.length ? 0 : 1);
    for (let i = 0; i < count; i++) {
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
    create: (input, props = {}) => {
      const type = resolveElementLookupKey(input);
      if (!type || (!map.has(type) && type !== 'paragraph')) {
        schemaError('Unknown element type');
      }
      return createElement(type, props, []);
    },
    isElementTypeInGroup: (type, group) =>
      groupMembers.get(group)?.has(type) ?? false,
    canInsert,
    canPlace,
    canWrap,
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
    validateRecord,
    validateNodeProps,
  };
}

/** Extracted document fragment with open start and end depths for clipboard ops. */
export interface Slice {
  readonly fragment: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
}

const comparePoints = (a: Point, b: Point): number =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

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
  let changed = false;
  const next = new Array<Descendant>(nodes.length);
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) {
      next[i] = node;
      continue;
    }
    const nextChildren = applyTreePropertyDefaults(node.children, schema);
    const withChildren =
      nextChildren !== node.children
        ? ({ ...node, children: nextChildren } as ElementNode)
        : node;
    const defaulted = schema.applyNodePropertyDefaults(withChildren);
    if (defaulted !== node) changed = true;
    next[i] = defaulted;
  }
  return changed ? next : nodes;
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

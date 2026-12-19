import { cloneValue, getNodeAt, pathCompare, pathEquals } from './clone';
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
  constructor(message: string) {
    super(message);
    this.name = 'EditorSchemaValidationError';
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
  readonly group?: string;
  readonly groups?: readonly string[];
  readonly inline?: boolean;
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
  readonly canInsert: (parentType: string, childType: string) => boolean;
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
    nodes: readonly Descendant[]
  ) => string | null;
  readonly getElementBehavior: (type: ElementNode | string) => {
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
  readonly rootConstraint?: CompiledRootConstraint;
  readonly rootMax?: number;
  readonly rootMin?: number;
  readonly validateNodeProps?: (node: ElementNode) => boolean;
  readonly [key: string]: unknown;
}

interface ParsedContentRule {
  readonly allowBlocks: boolean;
  readonly allowInline: boolean;
  readonly allowText: boolean;
  readonly explicitTokens: ReadonlySet<string>;
  readonly firstConcreteToken: string | null;
  readonly max?: number;
  readonly min?: number;
}

const resolveTypeName = (v: unknown): string | undefined =>
  typeof v === 'string'
    ? v
    : v &&
        typeof v === 'object' &&
        typeof (v as { readonly type?: unknown }).type === 'string'
      ? (v as { readonly type: string }).type
      : undefined;

function parseContentExpression(content: string): ParsedContentRule {
  const trimmed = content.trim();
  const explicitTokens = new Set<string>();
  let allowBlocks = false;
  let allowInline = false;
  let allowText = false;
  let firstConcreteToken: string | null = null;
  let min: number | undefined;
  let max: number | undefined;

  const rangeMatch = /\{\s*(\d+)\s*(?:,\s*(\d*)\s*)?\}\s*$/.exec(trimmed);
  if (rangeMatch) {
    min = Number(rangeMatch[1]);
    if (rangeMatch[2] === undefined) {
      max = min;
    } else if (rangeMatch[2].length > 0) {
      max = Number(rangeMatch[2]);
    }
  }

  if (trimmed && trimmed !== 'none') {
    for (const tok of trimmed
      .replaceAll(/[()|+?*]/g, ' ')
      .replaceAll(/\{\s*\d+\s*(?:,\s*\d*\s*)?\}/g, ' ')
      .split(/\s+/)) {
      if (!tok) continue;
      if (tok === 'text') allowText = true;
      else if (tok === 'inline') {
        allowInline = true;
        allowText = true;
      } else if (tok === 'block') allowBlocks = true;
      else {
        explicitTokens.add(tok);
        firstConcreteToken ??= tok;
      }
    }
  }

  return {
    allowBlocks,
    allowInline,
    allowText,
    explicitTokens,
    firstConcreteToken,
    ...(max !== undefined ? { max } : {}),
    ...(min !== undefined ? { min } : {}),
  };
}

function validatePropertyValue(descriptor: unknown, value: unknown): boolean {
  if (!descriptor || typeof descriptor !== 'object') return true;
  const raw = descriptor as Record<string, unknown>;
  const desc =
    raw.placement === 'element' && raw.value && typeof raw.value === 'object'
      ? (raw.value as Record<string, unknown>)
      : raw;
  const opts =
    desc.opts && typeof desc.opts === 'object'
      ? (desc.opts as Record<string, unknown>)
      : desc;
  if (value === undefined) {
    return !(opts.required === true || desc.required === true);
  }
  const kind = typeof desc.kind === 'string' ? desc.kind : undefined;
  if (
    (kind === 'string' && typeof value !== 'string') ||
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
  const validateFn =
    typeof desc.opts === 'function'
      ? desc.opts
      : typeof opts.validate === 'function'
        ? opts.validate
        : typeof desc.validate === 'function'
          ? desc.validate
          : null;
  return !validateFn || Boolean((validateFn as (v: unknown) => boolean)(value));
}

function extractPropertyDefault(descriptor: unknown): {
  readonly hasDefault: boolean;
  readonly value: unknown;
} {
  if (!descriptor || typeof descriptor !== 'object') {
    return { hasDefault: false, value: undefined };
  }
  const raw = descriptor as Record<string, unknown>;
  const desc =
    raw.placement === 'element' && raw.value && typeof raw.value === 'object'
      ? (raw.value as Record<string, unknown>)
      : raw;
  const opts =
    desc.opts && typeof desc.opts === 'object'
      ? (desc.opts as Record<string, unknown>)
      : undefined;
  if (Object.hasOwn(desc, 'default') && desc.default !== undefined) {
    return { hasDefault: true, value: desc.default };
  }
  if (opts && Object.hasOwn(opts, 'default') && opts.default !== undefined) {
    return { hasDefault: true, value: opts.default };
  }
  if (Object.hasOwn(raw, 'default') && raw.default !== undefined) {
    return { hasDefault: true, value: raw.default };
  }
  return { hasDefault: false, value: undefined };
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

/** Computes a deterministic `fnv1a64:...` schema fingerprint shared across core and migrations. */
export function computeSchemaFingerprint(
  elements: readonly string[],
  schemaConfig?: SchemaIdentityConfig
): string {
  const sortedElements = [...new Set(elements)].sort();
  const hasNamed =
    schemaConfig !== undefined &&
    schemaConfig !== null &&
    typeof schemaConfig === 'object' &&
    typeof schemaConfig.id === 'string' &&
    schemaConfig.id.length > 0;
  const namedVersion =
    hasNamed && typeof schemaConfig.version === 'number'
      ? schemaConfig.version
      : 1;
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
  const canonical = hasNamed
    ? `${schemaConfig.id}@${namedVersion}:${sortedElements.join(',')}${rootKey}`
    : `derived:${sortedElements.join(',')}${rootKey}`;
  return fnv1a64SchemaHex(canonical);
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(
  defs: readonly NodeSchema[],
  schemaConfig?: SchemaIdentityConfig
): CompiledSchema {
  const map = new Map<string, NodeSchema>();
  const contentRules = new Map<string, ParsedContentRule>();
  const propertyMaps = new Map<string, Readonly<Record<string, unknown>>>();
  const textPropertyMap = new Map<string, Readonly<Record<string, unknown>>>();
  const groupMembers = new Map<string, Set<string>>();
  const schemaElementPropsByKey = new Map<string, Record<string, unknown>>();

  const addGroupMember = (groupName: string, elType: string): void => {
    let set = groupMembers.get(groupName);
    if (!set) {
      set = new Set();
      groupMembers.set(groupName, set);
    }
    set.add(elType);
  };

  const STRUCTURAL_SUBBLOCK_TYPES = new Set([
    'column',
    'summary',
    'tableCell',
    'tableHeader',
    'tableRow',
    'td',
    'th',
    'tr',
  ]);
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
    const parsedRule =
      typeof def.content === 'string'
        ? parseContentExpression(def.content)
        : undefined;
    if (
      parsedRule !== undefined ||
      def.contentMin !== undefined ||
      def.contentMax !== undefined
    ) {
      const baseRule: ParsedContentRule = parsedRule ?? {
        allowBlocks: true,
        allowInline: true,
        allowText: true,
        explicitTokens: new Set<string>(),
        firstConcreteToken: null,
      };
      const min = def.contentMin ?? baseRule.min;
      const max = def.contentMax ?? baseRule.max;
      contentRules.set(def.type, {
        ...baseRule,
        ...(max !== undefined ? { max } : {}),
        ...(min !== undefined ? { min } : {}),
      });
    }
    if (def.properties && Object.keys(def.properties).length > 0) {
      propertyMaps.set(def.type, def.properties);
    }
    const isStructural =
      def.blockContent === false ||
      (def.blockContent !== true && STRUCTURAL_SUBBLOCK_TYPES.has(def.type));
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
    if (typeof def.group === 'string') {
      for (const g of def.group.split(/\s+/)) {
        if (g) addGroupMember(g, def.type);
      }
    }
    if (Array.isArray(def.groups)) {
      for (const g of def.groups) {
        if (typeof g === 'string' && g) addGroupMember(g, def.type);
      }
    }
  }

  const rawRootSpec =
    schemaConfig &&
    typeof schemaConfig === 'object' &&
    'root' in schemaConfig &&
    schemaConfig.root &&
    typeof schemaConfig.root === 'object'
      ? (schemaConfig.root as Record<string, unknown>)
      : undefined;

  const extractRuleExpr = (raw: unknown): ParsedContentRule | null => {
    if (typeof raw === 'string') return parseContentExpression(raw);
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.prefix) && rec.prefix.length > 0) {
      return null;
    }
    const allowed =
      rec.allowed && typeof rec.allowed === 'object'
        ? (rec.allowed as Record<string, unknown>)
        : rec;
    if (allowed.kind === 'openBlocks') {
      return parseContentExpression('block+');
    }
    if (allowed.kind === 'text') {
      return parseContentExpression('text');
    }
    if (allowed.kind === 'inline') {
      return parseContentExpression('inline');
    }
    if (allowed.kind === 'type' && typeof allowed.type === 'string') {
      return parseContentExpression(allowed.type);
    }
    if (
      (allowed.kind === 'types' || allowed.kind === 'elements') &&
      Array.isArray(allowed.types)
    ) {
      const types = allowed.types.filter(
        (t): t is string => typeof t === 'string' && t.length > 0
      );
      if (types.length > 0) return parseContentExpression(types.join(' | '));
    }
    if (allowed.kind === 'group' && typeof allowed.group === 'string') {
      return parseContentExpression(allowed.group);
    }
    return null;
  };
  const rootContentRule = extractRuleExpr(rawRootSpec);
  const rawRootsSpec =
    schemaConfig &&
    typeof schemaConfig === 'object' &&
    'roots' in schemaConfig &&
    schemaConfig.roots &&
    typeof schemaConfig.roots === 'object'
      ? (schemaConfig.roots as Record<string, unknown>)
      : undefined;
  const namedRootContentRules = new Map<string, ParsedContentRule>();
  if (rawRootsSpec) {
    for (const rKey of Object.keys(rawRootsSpec)) {
      if (!Object.hasOwn(rawRootsSpec, rKey)) continue;
      const spec = rawRootsSpec[rKey];
      const rule = extractRuleExpr(
        spec &&
          typeof spec === 'object' &&
          'content' in spec &&
          (spec as { readonly content?: unknown }).content !== undefined
          ? (spec as { readonly content?: unknown }).content
          : spec
      );
      if (rule) namedRootContentRules.set(rKey, rule);
    }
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
    if (parentDef.void === true) return false;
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
    if (!t || typeof t !== 'object') return true;
    const rec = t as Record<string, unknown>;
    switch (rec.kind) {
      case 'all':
      case 'anyElement': {
        return true;
      }
      case 'type': {
        return typeof rec.type === 'string' && rec.type === elType;
      }
      case 'types':
      case 'elements': {
        return Array.isArray(rec.types) && rec.types.includes(elType);
      }
      case 'group': {
        if (typeof rec.group !== 'string') return false;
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
      case 'and': {
        const list = Array.isArray(rec.targets)
          ? rec.targets
          : Array.isArray(rec.rules)
            ? rec.rules
            : [];
        return list.every((sub) => matchesTargetExpr(sub, elType, parentType));
      }
      case 'or':
      case 'any': {
        const list = Array.isArray(rec.targets)
          ? rec.targets
          : Array.isArray(rec.rules)
            ? rec.rules
            : [];
        return list.some((sub) => matchesTargetExpr(sub, elType, parentType));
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

  const schemaLevelProps = Array.isArray(schemaConfig?.properties)
    ? (schemaConfig.properties as readonly unknown[])
    : undefined;
  if (schemaLevelProps && schemaLevelProps.length > 0) {
    for (const rawProp of schemaLevelProps) {
      if (!rawProp || typeof rawProp !== 'object') continue;
      const propRec = rawProp as Record<string, unknown>;
      if (propRec.placement === 'text' && typeof propRec.key === 'string') {
        textPropertyMap.set(propRec.key, propRec);
        continue;
      }
      if (propRec.placement !== 'element' || typeof propRec.key !== 'string') {
        continue;
      }
      schemaElementPropsByKey.set(propRec.key, propRec);
      const targetSpec = propRec.target;
      for (const elType of map.keys()) {
        if (!matchesTargetExpr(targetSpec, elType)) continue;
        const existing = propertyMaps.get(elType) ?? {};
        const merged = { ...existing, [propRec.key]: propRec };
        propertyMaps.set(elType, merged);
        const def = map.get(elType);
        if (def) {
          map.set(elType, { ...def, properties: merged });
        }
      }
    }
  }

  const typeOf = (input: ElementNode | string): string =>
    typeof input === 'string' ? input : input.type;

  const isInline = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.inline === true;

  const isObject = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.object === true;

  const isVoid = (input: ElementNode | string): boolean =>
    map.get(typeOf(input))?.void === true;

  const isBlock = (input: ElementNode | string): boolean => !isInline(input);

  const canInsert = (parentType: string, childType: string): boolean =>
    allowsElementType(parentType, childType);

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
      if (typeof item === 'string') {
        if (!allowsElementType(parentType, item)) return false;
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      if (isTextNode(item as Descendant)) {
        if (rule && !rule.allowText && !rule.allowInline) return false;
        continue;
      }
      const itemType = resolveTypeName(item);
      if (itemType && !allowsElementType(parentType, itemType)) return false;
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
    const pType = resolveTypeName(parentType);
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

  const property = (
    nodeTypeOrName:
      | string
      | Readonly<{ readonly key?: string; readonly placement?: string }>,
    propName?: string
  ): unknown => {
    if (nodeTypeOrName && typeof nodeTypeOrName === 'object') {
      const key =
        typeof nodeTypeOrName.key === 'string' ? nodeTypeOrName.key : undefined;
      if (!key) return undefined;
      if (nodeTypeOrName.placement === 'text') {
        return textPropertyMap.get(key);
      }
      if (nodeTypeOrName.placement === 'element') {
        for (const props of propertyMaps.values()) {
          if (Object.hasOwn(props, key)) return props[key];
        }
        return undefined;
      }
      if (textPropertyMap.has(key)) return textPropertyMap.get(key);
      for (const props of propertyMaps.values()) {
        if (Object.hasOwn(props, key)) return props[key];
      }
      return undefined;
    }
    if (propName !== undefined) {
      const props = propertyMaps.get(nodeTypeOrName);
      return props && Object.hasOwn(props, propName)
        ? props[propName]
        : undefined;
    }
    if (textPropertyMap.has(nodeTypeOrName)) {
      return textPropertyMap.get(nodeTypeOrName);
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

  const propertyDefaults = new Map<
    string,
    ReadonlyArray<readonly [string, unknown]>
  >();
  for (const [elType, props] of propertyMaps) {
    const entries: Array<readonly [string, unknown]> = [];
    for (const [k, desc] of Object.entries(props)) {
      if (k === 'type' || k === 'children') continue;
      const extracted = extractPropertyDefault(desc);
      if (extracted.hasDefault) {
        entries.push([k, extracted.value]);
      }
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
        const val =
          typeof rawDefault === 'function'
            ? (rawDefault as () => unknown)()
            : rawDefault;
        patch[k] =
          val !== null && typeof val === 'object' ? cloneValue(val) : val;
      }
    }
    return (patch ?? node) as T;
  };

  const hasPropertyValidators = propertyMaps.size > 0;
  const findInvalidNodeProperty = (node: ElementNode): string | null => {
    if (!hasPropertyValidators) return null;
    const props = propertyMaps.get(node.type);
    if (!props) return null;
    const rec = node as Readonly<Record<string, unknown>>;
    for (const [k, desc] of Object.entries(props)) {
      const val = Object.hasOwn(rec, k) ? rec[k] : undefined;
      if (!validatePropertyValue(desc, val)) return k;
    }
    return null;
  };
  const validateNodeProps = (node: ElementNode): boolean =>
    findInvalidNodeProperty(node) === null;

  const assertDocument = (
    doc: unknown,
    options?: Readonly<Record<string, unknown>>
  ): DocumentValue => {
    const candidate = Array.isArray(doc)
      ? ({ children: doc } as DocumentValue)
      : doc &&
          typeof doc === 'object' &&
          'document' in doc &&
          (doc as { document?: unknown }).document &&
          typeof (doc as { document?: unknown }).document === 'object' &&
          !Array.isArray((doc as { children?: unknown }).children)
        ? (doc as { document: DocumentValue }).document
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
    const preservesUnknownElements = (policy: unknown): boolean =>
      policy === 'preserve' ||
      (policy !== null &&
        typeof policy === 'object' &&
        (policy as { readonly elements?: unknown }).elements === 'preserve');
    const rejectsUnknownElements =
      options?.unknown === 'reject' ||
      options?.unknownElements === 'reject' ||
      schemaConfig?.unknown === 'reject' ||
      (schemaConfig?.unknown !== null &&
        typeof schemaConfig?.unknown === 'object' &&
        (schemaConfig.unknown as { readonly elements?: unknown }).elements ===
          'reject');
    const allowUnknownElements =
      !rejectsUnknownElements &&
      (preservesUnknownElements(schemaConfig?.unknown) ||
        preservesUnknownElements(options?.unknown) ||
        options?.unknownElements === 'preserve' ||
        map.size === 0);
    const isAllowedElementType = (type: string): boolean =>
      allowUnknownElements || type === 'paragraph' || map.has(type);
    const checkNodes = (
      nodes: readonly Descendant[],
      parentType: string,
      rootRule?: ParsedContentRule
    ): void => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (!isAllowedElementType(n.type)) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${n.type}"`
          );
        }
        if (
          parentType === 'root' &&
          map.has(n.type) &&
          (rootRule
            ? !matchesContentRule(rootRule, n.type)
            : !allowsElementType('root', n.type))
        ) {
          throw new EditorSchemaValidationError(
            `Root cannot contain element "${n.type}".`
          );
        }
        if (schemaElementPropsByKey.size > 0) {
          const rec = n as Readonly<Record<string, unknown>>;
          for (const [propKey, propRec] of schemaElementPropsByKey) {
            if (!Object.hasOwn(rec, propKey) || rec[propKey] === undefined) {
              continue;
            }
            if (
              propRec.target !== undefined &&
              !matchesTargetExpr(propRec.target, n.type, parentType)
            ) {
              throw new EditorSchemaValidationError(
                `Element property "${propKey}" cannot target element "${n.type}".`
              );
            }
          }
        }
        if (hasPropertyValidators) {
          const invalidProp = findInvalidNodeProperty(n);
          if (invalidProp !== null) {
            throw new EditorSchemaValidationError(
              `Editor element property "${invalidProp}" fails custom property validation.`
            );
          }
        }
        if (n.children.length > 0) checkNodes(n.children, n.type);
      }
    };
    checkNodes(validDoc.children, 'root');
    if (validDoc.roots && typeof validDoc.roots === 'object') {
      for (const rKey of Object.keys(validDoc.roots)) {
        if (!Object.hasOwn(validDoc.roots, rKey)) continue;
        if (rKey.includes('*')) {
          throw new EditorSchemaValidationError(
            `Root key "${rKey}" must not contain wildcard "*".`
          );
        }
        const rNodes = validDoc.roots[rKey];
        if (Array.isArray(rNodes)) {
          checkNodes(rNodes, 'root', namedRootContentRules.get(rKey));
        }
      }
    }
    return validDoc;
  };

  const getElementBehavior = (input: ElementNode | string) => {
    const t = typeOf(input);
    const def = map.get(t);
    return {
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

  const hasNamedSchema =
    schemaConfig !== undefined &&
    schemaConfig !== null &&
    typeof schemaConfig === 'object' &&
    typeof schemaConfig.id === 'string' &&
    schemaConfig.id.length > 0;
  const namedVersion =
    hasNamedSchema && typeof schemaConfig.version === 'number'
      ? schemaConfig.version
      : 1;
  const objectElements = defs
    .filter((d) => d.object === true)
    .map((d) => d.type)
    .sort();
  const baseComputedFingerprint = computeSchemaFingerprint(
    vocabulary.elements,
    schemaConfig
  );
  const computedFingerprint =
    typeof schemaConfig?.fingerprint === 'string' &&
    schemaConfig.fingerprint.length > 0
      ? schemaConfig.fingerprint
      : objectElements.length > 0
        ? fnv1a64SchemaHex(
            `${baseComputedFingerprint}|obj:${objectElements.join(',')}`
          )
        : baseComputedFingerprint;
  const identityValue: SchemaIdentity = hasNamedSchema
    ? Object.freeze({
        fingerprint: computedFingerprint,
        id: schemaConfig.id,
        kind: 'named' as const,
        version: namedVersion,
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

  const extractExcludedContentTypes = (spec: unknown): Set<string> => {
    const excluded = new Set<string>();
    const collectNegated = (rule: unknown): void => {
      if (!rule || typeof rule !== 'object') return;
      const r = rule as Record<string, unknown>;
      if (r.allowed !== undefined) {
        collectNegated(r.allowed);
        return;
      }
      if (r.kind === 'type' && typeof r.type === 'string') {
        excluded.add(r.type);
      } else if (
        (r.kind === 'types' || r.kind === 'elements') &&
        Array.isArray(r.types)
      ) {
        for (const t of r.types) {
          if (typeof t === 'string') excluded.add(t);
        }
      } else if (
        (r.kind === 'any' || r.kind === 'all') &&
        Array.isArray(r.rules)
      ) {
        for (const sub of r.rules) collectNegated(sub);
      }
    };
    const visit = (rule: unknown): void => {
      if (!rule || typeof rule !== 'object') return;
      const r = rule as Record<string, unknown>;
      if (r.allowed !== undefined) {
        visit(r.allowed);
        return;
      }
      if (r.kind === 'not' && r.rule !== undefined) {
        collectNegated(r.rule);
      } else if (r.kind === 'all' && Array.isArray(r.rules)) {
        for (const sub of r.rules) visit(sub);
      }
    };
    visit(spec);
    return excluded;
  };

  const findForbiddenContentRootType = (
    ownerType: string,
    slot: string,
    nodes: readonly Descendant[]
  ): string | null => {
    const def = map.get(ownerType);
    const cr = def?.contentRoots;
    if (!cr || Array.isArray(cr) || typeof cr !== 'object') return null;
    const slotSpec = (cr as Record<string, unknown>)[slot];
    if (!slotSpec || typeof slotSpec !== 'object') return null;
    const excluded = extractExcludedContentTypes(
      (slotSpec as Record<string, unknown>).content
    );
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
  const rawRoot =
    schemaConfig &&
    typeof schemaConfig === 'object' &&
    'root' in schemaConfig &&
    schemaConfig.root &&
    typeof schemaConfig.root === 'object'
      ? (schemaConfig.root as Record<string, unknown>)
      : undefined;
  if (rawRoot && Array.isArray(rawRoot.prefix) && rawRoot.prefix.length > 0) {
    const prefixSlots: CompiledRootPrefixSlot[] = [];
    for (const rawSlot of rawRoot.prefix) {
      if (!rawSlot || typeof rawSlot !== 'object') continue;
      const slotRec = rawSlot as Record<string, unknown>;
      const slotType =
        (typeof slotRec.type === 'string' && slotRec.type.length > 0
          ? slotRec.type
          : undefined) ??
        resolveTypeName(slotRec.element) ??
        (typeof slotRec.element === 'string' && slotRec.element.length > 0
          ? slotRec.element
          : undefined);
      if (!slotType) continue;
      const slotProps =
        slotRec.properties &&
        typeof slotRec.properties === 'object' &&
        !Array.isArray(slotRec.properties)
          ? Object.freeze({
              ...(slotRec.properties as Record<string, unknown>),
            })
          : Object.freeze({});
      prefixSlots.push(
        Object.freeze({ properties: slotProps, type: slotType })
      );
    }
    if (prefixSlots.length > 0) {
      const rem =
        rawRoot.remainder &&
        typeof rawRoot.remainder === 'object' &&
        !Array.isArray(rawRoot.remainder)
          ? (rawRoot.remainder as Record<string, unknown>)
          : undefined;
      const remMin =
        typeof rem?.min === 'number' &&
        Number.isSafeInteger(rem.min) &&
        rem.min > 0
          ? rem.min
          : 0;
      let remainderDefault: CompiledRootConstraint['remainderDefault'];
      const rawDef = rem?.default;
      if (typeof rawDef === 'string' && rawDef.length > 0) {
        remainderDefault = Object.freeze({ type: rawDef });
      } else if (
        rawDef &&
        typeof rawDef === 'object' &&
        !Array.isArray(rawDef) &&
        typeof (rawDef as Record<string, unknown>).type === 'string'
      ) {
        const { type: defType, ...restProps } = rawDef as Record<
          string,
          unknown
        >;
        remainderDefault = Object.freeze({
          ...(Object.keys(restProps).length > 0
            ? { properties: Object.freeze(restProps) }
            : {}),
          type: defType as string,
        });
      } else if (rem?.allowed && typeof rem.allowed === 'object') {
        const allowed = rem.allowed as Record<string, unknown>;
        if (allowed.kind === 'type' && typeof allowed.type === 'string') {
          remainderDefault = Object.freeze({ type: allowed.type });
        } else if (
          (allowed.kind === 'types' || allowed.kind === 'elements') &&
          Array.isArray(allowed.types) &&
          typeof allowed.types[0] === 'string'
        ) {
          remainderDefault = Object.freeze({ type: allowed.types[0] });
        }
      }
      rootConstraint = Object.freeze({
        prefix: Object.freeze(prefixSlots),
        ...(remainderDefault ? { remainderDefault } : {}),
        remainderMin: remMin,
      });
    }
  }

  let rootMin: number | undefined;
  let rootMax: number | undefined;
  if (rawRoot) {
    const explicitMin =
      typeof rawRoot.min === 'number' &&
      Number.isSafeInteger(rawRoot.min) &&
      rawRoot.min >= 0
        ? rawRoot.min
        : undefined;
    const explicitMax =
      typeof rawRoot.max === 'number' &&
      Number.isSafeInteger(rawRoot.max) &&
      rawRoot.max >= 0
        ? rawRoot.max
        : undefined;
    if (explicitMax !== undefined) {
      rootMax = explicitMax;
    }
    if (rootConstraint) {
      const constraintMin =
        rootConstraint.prefix.length + rootConstraint.remainderMin;
      rootMin =
        explicitMin !== undefined
          ? Math.max(explicitMin, constraintMin)
          : constraintMin;
    } else {
      rootMin = explicitMin ?? 0;
    }
  }

  const elementInfoCache = new Map<string, Record<string, unknown>>();
  const resolveElementLookupKey = (input: unknown): string | undefined => {
    if (typeof input === 'string') return input;
    if (!input || typeof input !== 'object') return undefined;
    const rec = input as Record<string, unknown>;
    if (typeof rec.type === 'string' && map.has(rec.type)) return rec.type;
    const spec = rec.spec as Record<string, unknown> | undefined;
    const specNode = spec?.node as Record<string, unknown> | undefined;
    if (typeof specNode?.type === 'string') return specNode.type;
    const specSchema = spec?.schema as Record<string, unknown> | undefined;
    const specEl = specSchema?.element as Record<string, unknown> | undefined;
    if (typeof specEl?.type === 'string') return specEl.type;
    const handle = rec.handle as Record<string, unknown> | undefined;
    if (handle) {
      const inner = resolveElementLookupKey(handle);
      if (inner) return inner;
    }
    if (typeof rec.key === 'string') return rec.key;
    return undefined;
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
      for (const candType of map.keys()) {
        if (allowsElementType(type, candType)) {
          allowedElementTypes.push(candType);
        }
      }
      cached = Object.freeze({
        ...def,
        content: Object.freeze({
          allowedElementTypes: Object.freeze(allowedElementTypes),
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

  return {
    allowsElementType,
    applyNodePropertyDefaults,
    assertDocument,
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
    ...(rootConstraint ? { rootConstraint } : {}),
    ...(rootMax !== undefined ? { rootMax } : {}),
    ...(rootMin !== undefined ? { rootMin } : {}),
    ...(schemaConfig?.unknown !== undefined
      ? { unknown: schemaConfig.unknown }
      : {}),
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
        fragment: sliceNodesRange(children, [], from, to),
        openEnd: barrier,
        openStart: barrier,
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
  const rawOpenStart = Math.max(0, from.path.length - lcaDepth - 1);
  const rawOpenEnd = Math.max(0, to.path.length - lcaDepth - 1);
  const startBarrier = schema
    ? getPreserveContextBarrierDepth(children, from.path, schema)
    : null;
  const endBarrier = schema
    ? getPreserveContextBarrierDepth(children, to.path, schema)
    : null;
  const openStart =
    startBarrier !== null ? Math.min(rawOpenStart, startBarrier) : rawOpenStart;
  const openEnd =
    endBarrier !== null ? Math.min(rawOpenEnd, endBarrier) : rawOpenEnd;
  return {
    fragment,
    openEnd,
    openStart,
  };
}

function hasSameTextMarks(a: Descendant, b: Descendant): boolean {
  if (!isTextNode(a) || !isTextNode(b)) return false;
  let aCount = 0;
  for (const k of Object.keys(a)) {
    if (k === 'text' || a[k] === undefined) continue;
    aCount += 1;
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  for (const k of Object.keys(b)) {
    if (k !== 'text' && b[k] !== undefined) aCount -= 1;
  }
  return aCount === 0;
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
      if (prev && isTextNode(prev) && hasSameTextMarks(prev, child)) {
        out[out.length - 1] = { ...prev, text: prev.text + child.text };
      } else {
        out.push(child);
      }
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

/** Recursively fills missing element properties that have explicit schema defaults. */
export function applyTreePropertyDefaults(
  nodes: readonly Descendant[],
  schema: CompiledSchema
): readonly Descendant[] {
  if (!schema.hasPropertyDefaults || !schema.applyNodePropertyDefaults) {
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
    const nextChildren =
      node.children.length > 0
        ? applyTreePropertyDefaults(node.children, schema)
        : node.children;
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

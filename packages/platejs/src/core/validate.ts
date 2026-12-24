import { cloneValue, getOwn, isSafeObjectKey } from './clone';
import { findRootOwner } from './commit-pipeline';
import {
  extractExcludedContentTypes,
  parseContentExpression,
  type ParsedContentRule,
} from './content-expression';
import type { SchemaContribution } from './facets';
import {
  asArr,
  asObject,
  asString,
  failErr,
  getOrInit,
  isFunction,
  isObj,
  isString,
  nonEmptyString,
  parsePairs,
} from './plugin-utils';
import {
  assertValidRootKey,
  buildSchemaIdentity,
  buildVocabulary,
  type CompiledRootConstraint,
  type CompiledSchema,
  contentExpression,
  contentLimit,
  contentPrefix,
  EditorSchemaValidationError,
  findElement,
  makeCanWrap,
  type NodeSchema,
  parseValidationDoc,
  resolveTypeName,
  type SchemaIdentityConfig,
  schemaError,
  STORAGE_CONTRACT_BUILDER,
  type StorageContractBuilder,
  validateRecordSets,
} from './schema';
import { targetResolvers } from './schema-targets';
import type { TxDraft } from './tx-types';
import type { Descendant, DocumentValue, ElementNode, Step } from './types';
import { isElementNode, isTextNode } from './types';

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && !Array.isArray(v);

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
    (kind === 'object' && !isPlainObj(value)) ||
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

const TARGET_LOWER_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.targetLower');

export function normalizePropertiesList(
  rawProps: unknown,
  explicitPlacement = false
): readonly unknown[] | undefined {
  if (!explicitPlacement && Array.isArray(rawProps)) return rawProps;
  if (!isObj(rawProps)) return undefined;
  const list: unknown[] = [];
  for (const [propKey, desc] of Object.entries(rawProps)) {
    if (!isObj(desc) || (explicitPlacement && !desc.placement)) continue;
    list.push(
      desc.placement === 'element' || desc.placement === 'text'
        ? isString(desc.key) && desc.key.length
          ? desc
          : { ...desc, key: propKey }
        : { key: propKey, placement: 'element', value: desc }
    );
  }
  return list.length ? list : undefined;
}

export interface CompiledSchemaInputs {
  readonly aliases: ReadonlyMap<string, string>;
  readonly defs: readonly NodeSchema[];
  readonly recordSetNames: ReadonlySet<string>;
  readonly recordSetPrefixes: readonly string[];
  readonly schemaConfig?: SchemaIdentityConfig;
}

export function collectSchemaContributions(
  items: readonly SchemaContribution[],
  explicitSchema?: SchemaIdentityConfig,
  pluginKeys?: ReadonlySet<string>,
  pluginOptions?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  pluginDefs?: ReadonlyMap<string, unknown>
): CompiledSchemaInputs {
  const defs: NodeSchema[] = [];
  const aliases = new Map<string, string>();
  const nodeTypeOwners = new Map<string, string>();
  const recordSetNames = new Set<string>(['shared-state', 'record-meta']);
  const recordSetPrefixes: string[] = [];
  const mergedDraft: Record<string, unknown> = { ...explicitSchema };
  let hasMergedConfig = explicitSchema !== undefined;
  const recordSets: Record<string, unknown> = Object.create(null);
  const owners = new Map<string, string>();

  const claimOwner = (id: string, pluginKey: string, label: string) => {
    const prev = owners.get(id);
    if (prev && prev !== pluginKey) {
      failErr(`Duplicate ${label} from "${prev}" and "${pluginKey}".`);
    }
    owners.set(id, pluginKey);
  };

  const unwrapPluginDef = (source: unknown): unknown => {
    if (!isObj(source)) return source;
    if (isObj(source.definition)) return source.definition;
    const inner = asObject(source.base) ?? asObject(source.handle);
    return inner ? unwrapPluginDef(inner) : source;
  };

  const checkPluginSource = (
    source: unknown,
    label: string
  ): string | undefined => {
    const sk = isObj(source) ? asString(source.key) : undefined;
    if (sk && pluginKeys && !pluginKeys.has(sk) && sk !== 'paragraph') {
      failErr(`Schema ${label} missing plugin "${sk}".`);
    }
    if (sk && pluginDefs && isObj(source)) {
      const inst = pluginDefs.get(sk);
      const cand = unwrapPluginDef(source);
      if (inst && cand && inst !== cand) {
        failErr(`Schema ${label} family mismatch "${sk}".`);
      }
    }
    return sk;
  };

  const overrides = new Map<string, string>();
  for (const ov of asArr(mergedDraft.overrides)) {
    const args = asObject(ov)?.args;
    if (!Array.isArray(args)) continue;
    const [source, patch] = args;
    const sourceKey = checkPluginSource(source, 'override');
    const elType = asObject(asObject(patch)?.element)?.type;
    if (sourceKey && isString(elType)) overrides.set(sourceKey, elType);
  }

  const resolveAlias = (k: string) => overrides.get(k) ?? aliases.get(k);
  const lowerTarget = (target: unknown): unknown => {
    if (!isObj(target)) return target;
    const fn =
      targetResolvers.get(target) ??
      (
        target as Record<
          PropertyKey,
          | ((resolve: (source: unknown) => string | undefined) => object)
          | undefined
        >
      )[TARGET_LOWER_SYMBOL];
    if (isFunction(fn)) {
      return fn((source) => {
        const sk = checkPluginSource(source, 'relationship');
        return sk ? resolveAlias(sk) : undefined;
      });
    }
    if (Array.isArray(target.targets)) {
      return { ...target, targets: target.targets.map(lowerTarget) };
    }
    if (Array.isArray(target.rules)) {
      return { ...target, rules: target.rules.map(lowerTarget) };
    }
    if (isObj(target.target)) {
      const lowered = lowerTarget(target.target);
      return {
        ...target,
        ...(isObj(target.inner) ? { inner: lowered } : {}),
        target: lowered,
      };
    }
    return target;
  };

  if (mergedDraft.properties !== undefined) {
    mergedDraft.properties = normalizePropertiesList(mergedDraft.properties);
  }

  const registerNode = (node: NodeSchema, pluginKey: string) => {
    const rename = overrides.get(pluginKey);
    const resolved = rename ? { ...node, type: rename } : node;
    const prevOwner = nodeTypeOwners.get(resolved.type);
    if (prevOwner !== undefined && prevOwner !== pluginKey) {
      failErr(
        `Duplicate node type "${resolved.type}" ("${prevOwner}" / "${pluginKey}")`
      );
    }
    nodeTypeOwners.set(resolved.type, pluginKey);
    aliases.set(pluginKey, resolved.type);
    defs.push(resolved);
  };

  const pushProp = (entry: Record<string, unknown>, prepend = false) => {
    const cur = asArr(mergedDraft.properties);
    mergedDraft.properties = prepend ? [entry, ...cur] : [...cur, entry];
    hasMergedConfig = true;
  };

  for (const item of items) {
    if (item.kind === 'node') {
      registerNode(item.node, item.pluginKey ?? item.node.type);
    } else if (item.kind === 'mark') {
      const m = item.schema ?? {};
      pushProp({
        key: asString(m.key) || item.key,
        lifecycle: {
          inclusive: m.inclusive !== false,
          split: asString(m.split) ?? 'preserve',
          typeChange: asString(m.typeChange) ?? 'preserve-if-allowed',
        },
        placement: 'text',
        value: asObject(m.property) ?? (m.kind ? m : { kind: 'boolean' }),
      });
    } else if (item.kind === 'property') {
      pushProp(
        {
          ...item.property,
          key: item.key,
          placement: item.placement ?? 'element',
        },
        true
      );
    } else if (item.kind === 'recordSet') {
      for (const n of item.names ?? []) recordSetNames.add(n);
      for (const p of item.prefixes ?? []) recordSetPrefixes.push(p);
    } else if (item.kind === 'raw') {
      const rawItem = item as {
        readonly applyRaw?: (it: any, ctx: any) => void;
        readonly storageContractBuilder?: StorageContractBuilder;
      };
      if (
        rawItem.storageContractBuilder &&
        !(mergedDraft as Record<PropertyKey, unknown>)[STORAGE_CONTRACT_BUILDER]
      ) {
        (mergedDraft as Record<PropertyKey, unknown>)[
          STORAGE_CONTRACT_BUILDER
        ] = rawItem.storageContractBuilder;
      }
      rawItem.applyRaw?.(item, {
        aliases,
        claimOwner,
        markMerged: () => {
          hasMergedConfig = true;
        },
        mergedDraft,
        nodeTypeOwners,
        overrides,
        pluginKeys,
        pluginOptions,
        recordSetNames,
        recordSets,
        registerNode,
      });
    }
  }

  if (isObj(mergedDraft.root)) {
    const rawDef = asObject(mergedDraft.root.default);
    const rawDefType = asString(rawDef?.type);
    const resolvedDefType = rawDefType
      ? (resolveAlias(rawDefType) ?? rawDefType)
      : undefined;
    mergedDraft.root = {
      ...mergedDraft.root,
      allowed: lowerTarget(mergedDraft.root.allowed),
      ...(rawDef && resolvedDefType && resolvedDefType !== rawDefType
        ? { default: { ...rawDef, type: resolvedDefType } }
        : {}),
    };
  }
  if (Array.isArray(mergedDraft.properties)) {
    mergedDraft.properties = mergedDraft.properties.map((prop) =>
      prop?.target ? { ...prop, target: lowerTarget(prop.target) } : prop
    );
  }
  if (Object.keys(recordSets).length) {
    mergedDraft.records = {
      ...recordSets,
      ...asObject(mergedDraft.records),
    };
    hasMergedConfig = true;
  }
  const explicitRecs = asObject(mergedDraft.records);
  if (explicitRecs) {
    for (const k of Object.keys(explicitRecs)) recordSetNames.add(k);
  }

  return {
    aliases,
    defs,
    recordSetNames,
    recordSetPrefixes,
    ...(hasMergedConfig ? { schemaConfig: mergedDraft } : {}),
  };
}

export function compileValidatedSchema(
  addGroup: (group: string, type: string) => void,
  baseSchema: CompiledSchema,
  buildStorageContract: StorageContractBuilder | undefined,
  defs: readonly NodeSchema[],
  groupMembers: Map<string, Set<string>>,
  groupsByType: Map<string, string[]>,
  map: Map<string, NodeSchema>,
  resolveElementLookupKey: (input: unknown) => string | undefined,
  schemaConfig: SchemaIdentityConfig | undefined,
  structuralTypes: Set<string>,
  typeOf: (input: ElementNode | string) => string
): CompiledSchema {
  const { freeze } = Object;
  const { getElementBehavior, getElementContentRoots, isInline, isVoid } =
    baseSchema;

  const contentRules = new Map<string, ParsedContentRule>();
  const propertyMaps = new Map<string, Readonly<Record<string, unknown>>>();
  const textPropsByKey = new Map<string, Array<Record<string, unknown>>>();
  const elPropsByKey = new Map<string, Array<Record<string, unknown>>>();

  const resolveRuleTokens = (rule: ParsedContentRule): ParsedContentRule => {
    if (!rule.explicitTokens.size) return rule;
    let changed = false;
    const nextTokens = new Set<string>();
    for (const token of rule.explicitTokens) {
      const resolved = groupMembers.has(token)
        ? token
        : (resolveElementLookupKey(token) ?? token);
      if (resolved !== token) changed = true;
      nextTokens.add(resolved);
    }
    return changed ? { ...rule, explicitTokens: nextTokens } : rule;
  };

  for (const def of map.values()) {
    const parsedRule = isString(def.content)
      ? resolveRuleTokens(parseContentExpression(def.content))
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
    if (
      !def.inline &&
      !def.void &&
      parsedRule &&
      (parsedRule.allowText || parsedRule.allowInline) &&
      !parsedRule.allowBlocks &&
      !parsedRule.explicitTokens.size
    ) {
      addGroup('textBlock', def.type);
    }
  }
  const vocabulary = buildVocabulary(map, groupMembers);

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
        return parentType !== undefined
          ? parentType !== 'root' && matchesTargetExpr(sub, parentType)
          : [...map.keys()].some(
              (p) => allowsElementType(p, elType) && matchesTargetExpr(sub, p)
            );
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
    const parent = isElementNode(options?.parent) ? options.parent : null;
    if (rule && parent) {
      const len = parent.children.length;
      const next = len - (options?.replace ? 1 : 0) + items.length;
      if (
        (rule.max !== undefined && next > rule.max) ||
        (rule.min !== undefined && next < len && next < rule.min)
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

  const canWrap = makeCanWrap(allowsElementType, isVoid, isInline);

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

  const resolveDefaultChildType = (parent: string): string | null => {
    const def = map.get(parent);
    if (def?.defaultChild === 'text') return null;
    let type = def?.defaultChild;
    if (!type) {
      const rule = contentRules.get(parent);
      if (!rule || (rule.allowText && !rule.allowBlocks)) return null;
      const token = rule.firstConcreteToken;
      if (token) type = groupMembers.get(token)?.values().next().value ?? token;
    }
    return type || 'paragraph';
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

  const propertyDefaults = new Map<
    string,
    ReadonlyArray<readonly [string, unknown]>
  >();
  for (const [elType, props] of propertyMaps) {
    const entries = Object.entries(props).flatMap(([k, desc]) => {
      const v =
        k === 'type' || k === 'children'
          ? undefined
          : extractPropertyDefault(desc);
      return v !== undefined ? ([[k, v]] as const) : [];
    });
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

  const hasPropertyValidators = propertyMaps.size > 0 || elPropsByKey.size > 0;
  const matchesTargetedDecls = (
    decls: ReadonlyArray<Record<string, unknown>>,
    val: unknown,
    elType: string,
    parentType?: string
  ): Record<string, unknown> | null => {
    const matches = decls.filter((p) =>
      matchesTargetExpr(p.target, elType, parentType)
    );
    return matches.length && !matches.some((p) => validatePropertyValue(p, val))
      ? matches[0]
      : null;
  };
  const findInvalidNodeProperty = (
    node: ElementNode,
    parentType?: string,
    checkTargets = false
  ): {
    readonly kind?: string;
    readonly prop: string;
    readonly target?: boolean;
  } | null => {
    if (checkTargets) {
      for (const [k, decls] of elPropsByKey) {
        if (
          getOwn(node, k) !== undefined &&
          !decls.some((p) => matchesTargetExpr(p.target, node.type, parentType))
        ) {
          return { prop: k, target: true };
        }
      }
    }
    const props = hasPropertyValidators
      ? propertyMaps.get(node.type)
      : undefined;
    if (!props) return null;
    for (const [k, desc] of Object.entries(props)) {
      const val = getOwn(node, k);
      const decls = elPropsByKey.get(k);
      if (
        decls
          ? matchesTargetedDecls(decls, val, node.type, parentType) !== null
          : !validatePropertyValue(desc, val)
      ) {
        return {
          kind: (desc as { value?: { kind?: string } } | undefined)?.value
            ?.kind,
          prop: k,
        };
      }
    }
    return null;
  };
  const validateNodeProps = (
    node: ElementNode,
    report?: (property: string) => void
  ): boolean => {
    const bad = findInvalidNodeProperty(node);
    if (bad) report?.(bad.prop);
    return !bad;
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
    if (!isPlainObj(value)) schemaError('Expected record object.');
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
    const [allowUnknown, validDoc] = parseValidationDoc(
      doc,
      options,
      schemaConfig,
      map.size
    );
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
            const bad = matchesTargetedDecls(decls, n[key], parentType);
            if (bad) {
              schemaError(
                `Invalid text property "${key}". Expected ${(bad.value as { kind?: string })?.kind ?? 'a valid value'}.`
              );
            }
          }
          continue;
        }
        const { type, children } = n;
        const def = map.get(type);
        if (n.childRoots) {
          const rootsSpec = getElementContentRoots(type);
          for (const [slot, root] of Object.entries(n.childRoots)) {
            const c = root
              ? extractRuleExpr(asObject(getOwn(rootsSpec, slot))?.content)
              : null;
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
        const badProp = findInvalidNodeProperty(n, parentType, true);
        if (badProp) {
          schemaError(
            badProp.target
              ? `Element property "${badProp.prop}" cannot target element "${type}".`
              : `Editor element property "${badProp.prop}" fails custom property validation.${badProp.kind ? ` Expected ${badProp.kind}.` : ''}`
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
        const excluded = def?.excludedChildren;
        if (
          fragment ||
          def?.slice?.plainText ||
          prefix.length ||
          excluded ||
          def?.contentMin !== undefined
        ) {
          for (const [i, child] of children.entries()) {
            const childType = isElementNode(child) ? child.type : 'text';
            const isExcl = excluded?.includes(childType);
            if (
              allowUnknown &&
              (def?.contentMin === undefined || rule?.allowInline) &&
              i >= prefix.length &&
              !isExcl &&
              isElementNode(child) &&
              !map.has(childType)
            ) {
              continue;
            }
            const slot = prefix[i];
            if (
              slot
                ? slot.type !== childType
                : isExcl || (rule && !matchesContentRule(rule, childType))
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

  const findForbiddenContentRootType = (
    ownerType: string,
    slot: string,
    nodes: readonly Descendant[],
    parentDepth = 0
  ): string | null => {
    const slotSpec = asObject(getOwn(getElementContentRoots(ownerType), slot));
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

  const rawPrefix = asArr(rawRoot?.prefix);
  const prefixSlots = rawPrefix.length ? contentPrefix(rawPrefix, true) : [];
  const rem =
    prefixSlots.length && !Array.isArray(rawRoot?.remainder)
      ? asObject(rawRoot?.remainder)
      : undefined;
  const rawDef = rem?.default;
  const allowed = asObject(rem?.allowed);
  const defObj =
    isPlainObj(rawDef) && isString(rawDef.type)
      ? (rawDef as Record<string, unknown> & { readonly type: string })
      : null;
  const defType =
    defObj?.type ??
    nonEmptyString(rawDef) ??
    (allowed?.kind === 'type'
      ? asString(allowed.type)
      : allowed?.kind === 'types' || allowed?.kind === 'elements'
        ? asString(asArr(allowed.types)[0])
        : undefined);
  const { type: _t, ...defProps } = defObj ?? {};
  const rootConstraint: CompiledRootConstraint | undefined = prefixSlots.length
    ? freeze({
        prefix: freeze(prefixSlots),
        ...(defType !== undefined && {
          remainderDefault: freeze(
            Object.keys(defProps).length
              ? { properties: freeze(defProps), type: defType }
              : { type: defType }
          ),
        }),
        remainderMin: contentLimit(rem?.min) || 0,
      })
    : undefined;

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
          ...(def.defaultChild && { default: { type: def.defaultChild } }),
          ...(def.content !== undefined && { expression: def.content }),
          ...(def.contentMax !== undefined && { max: def.contentMax }),
          ...(def.contentMin !== undefined && { min: def.contentMin }),
        }),
        groups: freeze(groupsByType.get(type) ?? []),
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
      const childType = resolveDefaultChildType(type);
      children.push(
        childType ? createElement(childType, {}, next) : { text: '' }
      );
    }
    return applyNodePropertyDefaults({ ...props, children, type });
  };

  const createDefaultChild = (parentType?: string | ElementNode) => {
    const parent = resolveTypeName(parentType);
    const childType =
      !parent || parent === 'root'
        ? 'paragraph'
        : resolveDefaultChildType(parent);
    if (!childType) return { text: '' };
    if (
      parent &&
      parent !== 'root' &&
      map.has(childType) &&
      childType !== parent
    ) {
      try {
        return createElement(childType, {}, [parent]);
      } catch {
        // fallback to plain element below
      }
    }
    return { children: [{ text: '' }], type: childType };
  };

  const readBuilder = (x: unknown) =>
    isObj(x)
      ? ((x as Record<PropertyKey, unknown>)[STORAGE_CONTRACT_BUILDER] as
          | StorageContractBuilder
          | undefined)
      : undefined;
  const resolvedBuilder =
    buildStorageContract ??
    readBuilder(schemaConfig) ??
    asArr(schemaConfig?.properties).reduce<StorageContractBuilder | undefined>(
      (acc, p) => acc ?? readBuilder(p),
      undefined
    );

  const identity = buildSchemaIdentity(
    defs,
    map,
    vocabulary,
    schemaConfig,
    resolvedBuilder
  );

  return {
    ...baseSchema,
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
    getVocabulary: () => vocabulary,
    hasPropertyDefaults,
    hasPropertyValidators,
    identity,
    isBlockContent,
    property,
    ...(rootConstraint ? { rootConstraint } : {}),
    ...(rootMax !== undefined ? { rootMax } : {}),
    ...(rootMin !== undefined ? { rootMin } : {}),
    validateNodeProps,
    validateRecord,
  };
}

const EXTRA_SCHEMA_ALIASES =
  /*#__PURE__*/
  parsePairs(
    'a:link|code_line:codeBlock|codeLine:codeBlock|footnoteReference:footnote|hr:horizontalRule|image:img|img:image|p:paragraph|tableCell:td th|tableHeaderCell:th td|tableRow:tr|td:tableCell|th:tableHeaderCell tableCell td|tr:tableRow',
    '|'
  );

function hasNamedSchemaAlias(schema: CompiledSchema, type: string): boolean {
  if (/^h[1-6]$/.test(type)) return Boolean(schema.element('heading'));
  if (
    getOwn(EXTRA_SCHEMA_ALIASES, type)
      ?.split(' ')
      .some((a) => schema.element(a))
  ) {
    return true;
  }
  const alt = type.includes('_')
    ? type.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    : type.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return alt !== type && Boolean(schema.element(alt));
}

export function normalizeInitialRecords(
  doc: DocumentValue,
  exact: ReadonlySet<string>,
  prefixes: readonly string[],
  unknownRecords?: 'omit' | 'reject'
): DocumentValue {
  const { records } = doc;
  const keys = isObj(records) ? Object.keys(records) : [];
  if (!keys.length) return doc;
  if (!unknownRecords && exact.size <= 2 && !prefixes.length) return doc;
  const invalid = keys.filter(
    (n) => !exact.has(n) && !prefixes.some((p) => n.startsWith(p))
  );
  if (!invalid.length) return doc;
  if (unknownRecords !== 'omit') {
    failErr(`Undeclared record set "${invalid[0]}" in editor schema.`);
  }
  if (invalid.length === keys.length) {
    const { records: _dropped, ...rest } = doc;
    return rest;
  }
  const kept = { ...(records as Record<string, unknown>) };
  for (const n of invalid) delete kept[n];
  return { ...doc, records: kept as DocumentValue['records'] };
}

export function validateCommitSchemaSteps(
  schema: CompiledSchema,
  schemaConfig: SchemaIdentityConfig | undefined,
  afterValue: DocumentValue,
  steps: readonly Step[],
  origin: string | undefined,
  isHistoryReplay: boolean,
  isTrustedRemote = false
): Error | null {
  const schemaIdentity = schema.identity();
  const checkNamed =
    schemaIdentity.kind === 'named' &&
    !isTrustedRemote &&
    origin !== 'migrations:load' &&
    !isHistoryReplay;
  const findForbidden = schema.findForbiddenContentRootType;
  const roots = schemaConfig?.roots;
  const undeclaredType = ({ type }: ElementNode) =>
    type === 'paragraph' ||
    type === 'p' ||
    schema.element(type) ||
    hasNamedSchemaAlias(schema, type)
      ? null
      : type;
  for (const step of steps) {
    if (
      findForbidden &&
      roots &&
      step.kind === 'rootOp' &&
      step.op === 'create' &&
      !Object.hasOwn(roots, step.root) &&
      !findRootOwner(afterValue, step.root)
    ) {
      return new Error(`Unowned content root ${step.root}`);
    }
    if (step.kind === 'spliceChildren' && step.insert.length) {
      if (checkNamed) {
        const undeclared = findElement(step.insert, undeclaredType);
        if (undeclared !== null) {
          return new Error(
            `Undeclared element type "${undeclared}" is not permitted in named schema "${schemaIdentity.id}".`
          );
        }
      }
      if (findForbidden && isString(step.root)) {
        const owner = findRootOwner(afterValue, step.root);
        const badType =
          owner &&
          findForbidden(
            owner.ownerType,
            owner.slot,
            step.insert,
            step.path.length
          );
        if (badType) {
          return new EditorSchemaValidationError(
            `Content root "${owner.slot}" of "${owner.ownerType}" cannot contain "${badType}"`
          );
        }
      }
    }
  }
  return null;
}

const pickPolicy = (r: Record<string, unknown>, k: string) => {
  const v = asObject(r.value);
  return (
    r[k] ??
    asObject(r.lifecycle)?.[k] ??
    v?.[k] ??
    asObject(v?.opts)?.[k] ??
    asObject(r.opts)?.[k]
  );
};

export function applyCopyPropertyPolicies(
  d: TxDraft,
  list: readonly Descendant[]
): Descendant[] {
  return list.map((node) => {
    if (!isElementNode(node)) return node;
    const copy = { ...node };
    const props = (
      d.activeSchema.element(node.type) as
        | { properties?: Record<string, unknown> }
        | undefined
    )?.properties;
    for (const k of new Set([
      ...Object.keys(props ?? {}),
      ...Object.keys(node),
    ])) {
      if (k === 'type' || k === 'children') continue;
      if (props && Object.hasOwn(props, k)) {
        const rec = asObject(props[k]);
        if (!rec || !isSafeObjectKey(k) || pickPolicy(rec, 'copy') !== 'drop') {
          continue;
        }
        const gen = pickPolicy(rec, 'generate');
        if (isFunction(gen)) copy[k] = gen();
        else delete copy[k];
      } else if (
        d.activeSchema.property({
          key: k,
          placement: 'element',
          type: node.type,
        })?.lifecycle?.copy === 'drop'
      ) {
        delete copy[k];
      }
    }
    copy.children = applyCopyPropertyPolicies(d, node.children);
    return copy;
  });
}

export function fillMissingContentRoots(
  doc: DocumentValue | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | readonly Descendant[] {
  const emptyPara = (): readonly Descendant[] => [
    { children: [{ text: '' }], type: 'paragraph' },
  ];
  const baseDoc: DocumentValue = Array.isArray(doc)
    ? { children: doc as readonly Descendant[] }
    : isObj(doc) && 'children' in doc
      ? (doc as DocumentValue)
      : { children: emptyPara() };
  const existingRoots = baseDoc.roots ?? {};
  const missingRoots: Record<string, readonly Descendant[]> = {};
  const scan = (nodes: readonly Descendant[]) =>
    findElement(nodes, (node) => {
      if (!isObj(node.childRoots)) return null;
      const declared = schema.getElementContentRoots(node.type);
      for (const [slot, key] of Object.entries(node.childRoots)) {
        if (
          isString(key) &&
          isSafeObjectKey(key) &&
          Object.hasOwn(declared, slot) &&
          !Object.hasOwn(existingRoots, key) &&
          !Object.hasOwn(missingRoots, key)
        ) {
          missingRoots[key] = emptyPara();
        }
      }
      return null;
    });
  scan(baseDoc.children);
  for (const nodes of Object.values(existingRoots)) scan(nodes);
  return Object.keys(missingRoots).length
    ? { ...baseDoc, roots: { ...existingRoots, ...missingRoots } }
    : doc;
}

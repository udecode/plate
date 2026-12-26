import { cloneValue, getOwn, isSafeObjectKey } from './clone';
import {
  findRootOwner,
  getDocRootNodes,
  mapDirtyTargetsAcrossStep,
  nextSiblingPath,
  visitAllRootRefs,
} from './commit-pipeline';
import {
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
  isPlainObj,
  isString,
  nonEmptyString,
  parsePairs,
} from './plugin-utils';
import { words } from './render-values';
import {
  assertValidRootKey,
  type CompiledRootConstraint,
  type CompiledSchema,
  type CompiledSchemaIdentity,
  computeSchemaFingerprint,
  contentExpression,
  contentLimit,
  EditorSchemaValidationError,
  EXCLUDED_CONTENT_TYPES,
  findElement,
  fnv1a64SchemaHex,
  INLINE_REPAIR_HOOKS,
  type InlineRepairHooks,
  isNamedSchemaConfig,
  type NodeSchema,
  resolveTypeName,
  ROOT_PREFIX_REPAIR,
  type SchemaIdentity,
  type SchemaIdentityConfig,
  schemaError,
  schemaVersion,
  STORAGE_CONTRACT_BUILDER,
  type StorageContractBuilder,
  validateRecordSets,
} from './schema';
import { TARGET_LOWER_SYMBOL, targetResolvers } from './schema-targets';
import { getNodeAtDoc } from './steps';
import type { TxDraft } from './tx-types';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';

const {
  entries: objEntries,
  freeze,
  fromEntries,
  hasOwn,
  keys: objKeys,
} = Object;

const STRUCTURAL_BLOCKS =
  /*#__PURE__*/
  words('column summary tableCell tableHeader tableRow td th tr');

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
  const fn = isFunction(desc.opts)
    ? desc.opts
    : isFunction(opts.validate)
      ? opts.validate
      : isFunction(desc.validate)
        ? desc.validate
        : undefined;
  return !fn || Boolean(fn(value));
}

function extractPropertyDefault(raw: unknown) {
  if (!isObj(raw)) return undefined;
  const desc = propDesc(raw);
  return (
    getOwn(desc, 'default') ??
    getOwn(asObject(desc.opts), 'default') ??
    getOwn(raw, 'default')
  );
}

export function normalizePropertiesList(
  rawProps: unknown,
  explicitPlacement = false
): readonly unknown[] | undefined {
  if (!explicitPlacement && Array.isArray(rawProps)) return rawProps;
  if (!isObj(rawProps)) return undefined;
  const list: unknown[] = [];
  for (const [key, desc] of objEntries(rawProps)) {
    if (!isObj(desc) || (explicitPlacement && !desc.placement)) continue;
    list.push(
      desc.placement === 'element' || desc.placement === 'text'
        ? nonEmptyString(desc.key)
          ? desc
          : { ...desc, key }
        : { key, placement: 'element', value: desc }
    );
  }
  return list.length ? list : undefined;
}

export const normalizeMarkProperty = (
  m: Readonly<Record<string, unknown>>,
  fallbackKey: string
) => ({
  key: asString(m.key) || fallbackKey,
  lifecycle: {
    inclusive: m.inclusive !== false,
    split: asString(m.split) ?? 'preserve',
    typeChange: asString(m.typeChange) ?? 'preserve-if-allowed',
  },
  placement: 'text' as const,
  value: asObject(m.property) ?? (m.kind ? m : { kind: 'boolean' }),
});

export interface CompiledSchemaInputs {
  readonly aliases: ReadonlyMap<string, string>;
  readonly defs: readonly NodeSchema[];
  readonly inlineRepair?: InlineRepairHooks;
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
  let inlineRepair: InlineRepairHooks | undefined;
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
  const checkPluginSource = (source: unknown, label: string) => {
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
    const sk = checkPluginSource(args[0], 'override');
    const elType = asObject(asObject(args[1])?.element)?.type;
    if (sk && isString(elType)) overrides.set(sk, elType);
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
      return fn((s) => {
        const sk = checkPluginSource(s, 'relationship');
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
        ...(isObj(target.inner) && { inner: lowered }),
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
    inlineRepair ??= (
      item as unknown as Record<PropertyKey, InlineRepairHooks | undefined>
    )[INLINE_REPAIR_HOOKS];
    if (item.kind === 'node') {
      registerNode(item.node, item.pluginKey ?? item.node.type);
    } else if (item.kind === 'mark') {
      pushProp(normalizeMarkProperty(item.schema ?? {}, item.key));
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
  if (objKeys(recordSets).length) {
    mergedDraft.records = {
      ...recordSets,
      ...asObject(mergedDraft.records),
    };
    hasMergedConfig = true;
  }
  for (const k of objKeys(asObject(mergedDraft.records) ?? {})) {
    recordSetNames.add(k);
  }

  return {
    aliases,
    defs,
    ...(inlineRepair && { inlineRepair }),
    recordSetNames,
    recordSetPrefixes,
    ...(hasMergedConfig ? { schemaConfig: mergedDraft } : {}),
  };
}

/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(
  defs: readonly NodeSchema[],
  schemaConfig?: SchemaIdentityConfig,
  aliases?: ReadonlyMap<string, string>,
  buildStorageContract?: StorageContractBuilder,
  inlineRepair?: InlineRepairHooks
): CompiledSchema {
  const map = new Map<string, NodeSchema>();
  const groupMembers = new Map<string, Set<string>>();
  const groupsByType = new Map<string, string[]>();
  const structuralTypes = new Set<string>();
  let hasInline = false;
  const addGroup = (g: string, t: string) => {
    const set = getOrInit(groupMembers, g, () => new Set());
    if (!set.has(t)) {
      set.add(t);
      getOrInit(groupsByType, t, () => []).push(g);
    }
  };

  for (const def of defs) {
    map.set(def.type, def);
    const isStructural =
      def.blockContent === false ||
      (def.blockContent !== true && STRUCTURAL_BLOCKS.has(def.type));
    if (isStructural) structuralTypes.add(def.type);
    if (def.inline === true) {
      hasInline = true;
      addGroup('inline', def.type);
    } else {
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

  const getElementContentRoots = ((
    input: ElementNode | string
  ): Readonly<Record<string, unknown>> => {
    const cr = map.get(typeOf(input))?.contentRoots;
    const out: Record<string, unknown> = Array.isArray(cr)
      ? fromEntries(cr.map((s) => [s, s]))
      : isObj(cr)
        ? { ...cr }
        : {};
    if (isObj(input) && isObj(input.childRoots)) {
      for (const [slot, rootName] of objEntries(input.childRoots)) {
        if (rootName !== undefined) out[slot] = rootName;
      }
    }
    return out;
  }) as CompiledSchema['getElementContentRoots'];

  const getElementBehavior: CompiledSchema['getElementBehavior'] = (input) => {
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
          ? 'markable-inline'
          : inline
            ? 'inline'
            : 'block'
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

  const resolveElementLookupKey = (input: unknown): string | undefined => {
    const direct = resolveTypeName(input);
    if (isString(input)) {
      return map.has(input) ? input : (aliases?.get(input) ?? input);
    }
    if (direct && map.has(direct)) return direct;
    if (!isObj(input)) return undefined;
    const key = asString(input.key);
    return (
      (key !== undefined ? aliases?.get(key) : undefined) ??
      (resolveElementLookupKey(input.handle) || key)
    );
  };

  const contentRules = new Map<string, ParsedContentRule>();
  const propertyMaps = new Map<string, Readonly<Record<string, unknown>>>();
  const textPropsByKey = new Map<string, Array<Record<string, unknown>>>();
  const elPropsByKey = new Map<string, Array<Record<string, unknown>>>();

  for (const def of map.values()) {
    let parsedRule = isString(def.content)
      ? parseContentExpression(def.content)
      : undefined;
    if (parsedRule?.explicitTokens.size) {
      parsedRule = {
        ...parsedRule,
        explicitTokens: new Set(
          [...parsedRule.explicitTokens].map((t) =>
            groupMembers.has(t) ? t : (resolveElementLookupKey(t) ?? t)
          )
        ),
      };
    }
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
    if (def.properties && objKeys(def.properties).length) {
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
  const vocabulary = freeze({
    elements: freeze(
      map.has('paragraph') ? [...map.keys()] : ['paragraph', ...map.keys()]
    ),
    groups: freeze(
      fromEntries([...groupMembers].map(([k, v]) => [k, freeze([...v])]))
    ),
    nodes: map,
  });

  const rawRoot = asObject(schemaConfig?.root);
  const extractRuleExpr = (raw: unknown): ParsedContentRule | null => {
    if (isString(raw)) return parseContentExpression(raw);
    if (!isObj(raw) || asArr(raw.prefix).length) return null;
    const expr = contentExpression(asObject(raw.allowed) ?? raw);
    return expr === undefined ? null : parseContentExpression(expr);
  };
  const rootContentRule = extractRuleExpr(rawRoot);
  const namedRootContentRules = new Map<string, ParsedContentRule>();
  for (const [key, spec] of objEntries(asObject(schemaConfig?.roots) ?? {})) {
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
    const { kind } = t;
    const inner = () => t.inner ?? t.target ?? t.rule;
    if (kind === 'type') return t.type === elType;
    if (kind === 'types' || kind === 'elements') {
      return Array.isArray(t.types) && t.types.includes(elType);
    }
    if (kind === 'group') {
      return (
        isString(t.group) && Boolean(groupMembers.get(t.group)?.has(elType))
      );
    }
    if (kind === 'not') return !matchesTargetExpr(inner(), elType, parentType);
    if (kind === 'and' || kind === 'or' || kind === 'any') {
      return (Array.isArray(t.targets) ? t.targets : asArr(t.rules))[
        kind === 'and' ? 'every' : 'some'
      ]((sub) => matchesTargetExpr(sub, elType, parentType));
    }
    if (kind === 'parent') {
      const sub = inner();
      return parentType !== undefined
        ? parentType !== 'root' && matchesTargetExpr(sub, parentType)
        : [...map.keys()].some(
            (p) => allowsElementType(p, elType) && matchesTargetExpr(sub, p)
          );
    }
    return true;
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
      for (const [key, desc] of objEntries(properties)) {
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

  const canWrap = (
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
            return !c || allowsElementType(w, c);
          }))
    );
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
    if (isString(nodeTypeOrName)) {
      if (propName !== undefined) {
        return getOwn(propertyMaps.get(nodeTypeOrName), propName);
      }
      if (textPropsByKey.has(nodeTypeOrName)) {
        return textPropsByKey.get(nodeTypeOrName)?.at(-1);
      }
    }
    const q = isString(nodeTypeOrName) ? undefined : nodeTypeOrName;
    const key = isString(nodeTypeOrName)
      ? nodeTypeOrName
      : nonEmptyString(q?.key);
    if (key === undefined) return undefined;
    if (
      q?.placement === 'text' ||
      (q?.placement !== 'element' && textPropsByKey.has(key))
    ) {
      return textPropsByKey.get(key)?.at(-1);
    }
    const qType = q?.type;
    if (q?.placement === 'element' && isString(qType)) {
      return (
        getOwn(propertyMaps.get(qType), key) ??
        elPropsByKey
          .get(key)
          ?.find((p) => matchesTargetExpr(p.target, qType)) ??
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
    const entries = objEntries(props).flatMap(([k, desc]) => {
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
    for (const [k, desc] of objEntries(props)) {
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
    const sets = asObject(schemaConfig?.records);
    if (!sets || !hasOwn(sets, collection) || value === undefined) return;
    const set = asObject(asObject(sets[collection])?.spec);
    const fields = asObject(set?.fields);
    if (!fields) return;
    if (!isPlainObj(value)) schemaError('Expected record object.');
    for (const [key, field] of objEntries(fields)) {
      if (!validatePropertyValue(field, value[key])) {
        schemaError(`Invalid record field "${collection}.${key}".`);
      }
    }
    if (
      set?.unknownFields === 'reject' &&
      objKeys(value).some((key) => !hasOwn(fields, key))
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
    if (!isPlainObj(candidate) || !Array.isArray(candidate.children)) {
      failErr('Invalid document: expected "children" array');
    }
    const policy = (v: unknown) => asObject(v)?.elements ?? v;
    const up = policy(schemaConfig?.unknown);
    const allowUnknown =
      options?.unknown !== 'reject' &&
      options?.unknownElements !== 'reject' &&
      up !== 'reject' &&
      (up === 'preserve' ||
        policy(options?.unknown) === 'preserve' ||
        options?.unknownElements === 'preserve' ||
        !map.size);
    const strictParagraph = options?.strictParagraph === true;
    const validDoc = candidate as unknown as DocumentValue;
    const ownedRootRules = new Map<string, ParsedContentRule>();
    const pathStack: number[] = [];
    const checkNodes = (
      nodes: readonly Descendant[],
      parentType: string,
      rootRule?: ParsedContentRule,
      rootKey: string | null = null
    ): void => {
      for (let idx = 0; idx < nodes.length; idx += 1) {
        const n = nodes[idx];
        if (!isElementNode(n)) {
          for (const [key, decls] of textPropsByKey) {
            if (!hasOwn(n, key)) continue;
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
          for (const [slot, root] of objEntries(n.childRoots)) {
            const c = root
              ? extractRuleExpr(asObject(getOwn(rootsSpec, slot))?.content)
              : null;
            if (root && c) ownedRootRules.set(root, c);
          }
        }
        if (
          !allowUnknown &&
          (strictParagraph || type !== 'paragraph') &&
          !def
        ) {
          const path = [...pathStack, idx];
          const hint =
            type === 'p'
              ? ' Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).'
              : type === 'paragraph'
                ? ' Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.'
                : '';
          const message = `Unknown editor element type "${type}" at [${path.join(',')}].${hint}`;
          throw new EditorSchemaValidationError(
            `Persisted document does not match current schema: ${message}`,
            [
              {
                code: 'unknown-element',
                message,
                nodeType: type,
                path,
                root: rootKey,
              },
            ]
          );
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
        if (children.length) {
          pathStack.push(idx);
          checkNodes(children, type, undefined, rootKey);
          pathStack.pop();
        }
      }
    };
    checkNodes(validDoc.children, fragment ? 'fragment' : 'root');
    if (isObj(validDoc.roots)) {
      for (const [rKey, rNodes] of objEntries(validDoc.roots)) {
        assertValidRootKey(rKey);
        if (Array.isArray(rNodes)) {
          checkNodes(
            rNodes,
            'root',
            ownedRootRules.get(rKey) ?? namedRootContentRules.get(rKey),
            rKey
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
    const excluded = isObj(content)
      ? ((content as Record<PropertyKey, unknown>)[EXCLUDED_CONTENT_TYPES] as
          | ReadonlySet<string>
          | undefined)
      : undefined;
    return excluded?.size
      ? findElement(nodes, (node) =>
          excluded.has(node.type) ? node.type : null
        )
      : null;
  };

  const rootConstraint = rawRoot
    ? (
        (rawRoot as Record<PropertyKey, unknown>)[ROOT_PREFIX_REPAIR] as
          | ((
              raw: Record<string, unknown>
            ) => CompiledRootConstraint | undefined)
          | undefined
      )?.(rawRoot)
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
    const next = [...ancestors, type];
    const children: Descendant[] = (def?.contentPrefix ?? []).map((slot) =>
      createElement(slot.type, slot.properties, next)
    );
    const min = contentRules.get(type)?.min ?? (children.length ? 0 : 1);
    for (let i = 0; i < min; i++) {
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
        // Fall back to a plain leaf element if default child creation recurses.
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
    asArr(schemaConfig?.properties).map(readBuilder).find(Boolean);

  const hasNamedSchema = isNamedSchemaConfig(schemaConfig);
  const contract =
    !hasNamedSchema && schemaConfig && resolvedBuilder
      ? resolvedBuilder(
          map,
          schemaConfig,
          defs.every((d) => objKeys(d).every((k) => k === 'type'))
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
    ...(schemaConfig?.roots ? { hasNamedRoots: true } : {}),
    hasPropertyDefaults,
    hasPropertyValidators,
    identity,
    ...(hasInline && inlineRepair && { inlineRepair }),
    isBlock,
    isBlockContent,
    isElementTypeInGroup: (type: string, group: string) =>
      groupMembers.get(group)?.has(type) ?? false,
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
    validateRecord,
  };
}

const EXTRA_SCHEMA_ALIASES =
  /*#__PURE__*/
  parsePairs(
    'a:link|codeLine:codeBlock|footnoteReference:footnote|hr:horizontalRule|image:img|img:image|p:paragraph|tableCell:td th|tableHeaderCell:th td|tableRow:tr|td:tableCell|th:tableHeaderCell tableCell td|tr:tableRow',
    '|'
  );

function hasNamedSchemaAlias(schema: CompiledSchema, type: string): boolean {
  if (/^h[1-6]$/.test(type)) return Boolean(schema.element('heading'));
  const alt = type.includes('_')
    ? type.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    : type.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  const extra =
    getOwn(EXTRA_SCHEMA_ALIASES, type) ?? getOwn(EXTRA_SCHEMA_ALIASES, alt);
  if (extra?.split(' ').some((a) => schema.element(a))) return true;
  return alt !== type && Boolean(schema.element(alt));
}

export function normalizeInitialRecords(
  doc: DocumentValue,
  exact: ReadonlySet<string>,
  prefixes: readonly string[],
  unknownRecords?: 'omit' | 'reject'
): DocumentValue {
  const { records } = doc;
  const keys = isObj(records) ? objKeys(records) : [];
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
      !hasOwn(roots, step.root) &&
      !findRootOwner(afterValue, step.root)
    ) {
      return new Error(`Unowned content root ${step.root}`);
    }
    if (step.kind !== 'spliceChildren' || !step.insert.length) continue;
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
    for (const k of new Set([...objKeys(props ?? {}), ...objKeys(node)])) {
      if (k === 'type' || k === 'children') continue;
      if (props && hasOwn(props, k)) {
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
  visitAllRootRefs(baseDoc.children, existingRoots, (key, node, slot) => {
    if (
      isSafeObjectKey(key) &&
      hasOwn(schema.getElementContentRoots(node.type), slot) &&
      !hasOwn(existingRoots, key) &&
      !hasOwn(missingRoots, key)
    ) {
      missingRoots[key] = emptyPara();
    }
    return false;
  });
  return objKeys(missingRoots).length
    ? { ...baseDoc, roots: { ...existingRoots, ...missingRoots } }
    : doc;
}

export function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema,
  report?: (property: string) => void
): boolean {
  const validator = schema.hasPropertyValidators
    ? schema.validateNodeProps
    : undefined;
  if (!validator) return true;
  const dirty: Array<[Path, string | undefined, boolean]> = [];
  for (const s of steps) {
    const movedSub = mapDirtyTargetsAcrossStep(dirty, s);
    if (s.kind === 'setProps') dirty.push([s.path, s.root, false]);
    else if (s.kind === 'spliceChildren') {
      for (let j = 0; j < s.insert.length; j += 1) {
        dirty.push([[...s.path, s.index + j], s.root, true]);
      }
    } else if (s.kind === 'splitNode') {
      dirty.push([nextSiblingPath(s.path), s.root, false]);
    } else if (s.kind === 'moveNode' && (s.fromRoot !== s.toRoot || movedSub)) {
      dirty.push([s.to, s.toRoot, true]);
    } else if (s.kind === 'rootOp' && s.op === 'create') {
      dirty.push([[], s.root, true]);
    }
  }
  const seen = new Set<ElementNode>();
  const invalid = (node: ElementNode) =>
    seen.has(node)
      ? null
      : (seen.add(node), validator(node, report) ? null : node);
  for (const [path, root, subtree] of dirty) {
    if (!path.length) {
      if (findElement(getDocRootNodes(afterValue, root), invalid)) return false;
    } else {
      const node = getNodeAtDoc(afterValue, path, root);
      if (
        isElementNode(node) &&
        (invalid(node) || (subtree && findElement(node.children, invalid)))
      ) {
        return false;
      }
    }
  }
  return true;
}

import type { EditorJsonValue } from '../core';
import {
  computeSchemaPropertyId,
  type SchemaPropertyKey,
  type SchemaTarget,
} from '../core/schema-targets';
import type {
  EditorSchemaContractProperty,
  EditorSchemaContractPropertyDescriptor,
} from './types';

export interface RawPluginElementDraft {
  readonly pluginName: string;
  readonly rawElement: Record<string, unknown> | null;
  readonly rawNode: Record<string, unknown> | null;
  readonly type: string;
}

export interface ElementMeta {
  readonly groups: readonly string[];
  readonly inline: boolean;
  readonly isVoid: boolean;
  readonly voidKind: 'block' | 'inline' | null;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const stringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];

export function resolveSourceElementType(source: unknown): string {
  if (typeof source === 'string') return source;
  if (!isRecord(source)) return '';
  if (source.__configured === true && isRecord(source.handle)) {
    return resolveSourceElementType(source.handle);
  }
  const spec = isRecord(source.spec) ? source.spec : null;
  const specSchema = spec && isRecord(spec.schema) ? spec.schema : null;
  const specElement =
    specSchema && isRecord(specSchema.element) ? specSchema.element : null;
  if (typeof specElement?.type === 'string') return specElement.type;
  const specNode = spec && isRecord(spec.node) ? spec.node : null;
  if (typeof specNode?.type === 'string') return specNode.type;
  const directNode = isRecord(source.node) ? source.node : null;
  if (typeof directNode?.type === 'string') return directNode.type;
  if (typeof source.type === 'string') return source.type;
  if (typeof source.key === 'string') return source.key;
  if (typeof source.name === 'string') return source.name;
  return '';
}

function normalizeSchemaTarget(raw: unknown): SchemaTarget | null {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return null;
  switch (raw.kind) {
    case 'all': {
      return null;
    }
    case 'type': {
      return typeof raw.type === 'string'
        ? { kind: 'type', type: raw.type }
        : null;
    }
    case 'types': {
      return Array.isArray(raw.types)
        ? { kind: 'types', types: stringArray(raw.types) }
        : null;
    }
    case 'group': {
      return typeof raw.group === 'string'
        ? { group: raw.group, kind: 'group' }
        : null;
    }
    case 'root': {
      return {
        kind: 'root',
        root: typeof raw.root === 'string' ? raw.root : 'main',
      };
    }
    case 'parent':
    case 'not': {
      const inner = normalizeSchemaTarget(raw.target ?? raw.inner);
      return inner ? { kind: raw.kind, target: inner } : null;
    }
    case 'and':
    case 'or': {
      const list = Array.isArray(raw.targets)
        ? raw.targets
            .map(normalizeSchemaTarget)
            .filter((t): t is SchemaTarget => t !== null)
        : [];
      return list.length > 0 ? { kind: raw.kind, targets: list } : null;
    }
    default: {
      return null;
    }
  }
}

export function canTargetMatchElement(
  target: SchemaTarget | null,
  elementType: string,
  elementGroups: ReadonlySet<string>
): boolean {
  if (!target) return true;
  switch (target.kind) {
    case 'type': {
      return target.type === elementType;
    }
    case 'types': {
      return target.types.includes(elementType);
    }
    case 'group': {
      return elementGroups.has(target.group);
    }
    case 'root':
    case 'parent': {
      return true;
    }
    case 'not': {
      const inner = target.target;
      if (inner.kind === 'type') return inner.type !== elementType;
      if (inner.kind === 'types') return !inner.types.includes(elementType);
      if (inner.kind === 'group') return !elementGroups.has(inner.group);
      return true;
    }
    case 'and': {
      return target.targets.every((child) =>
        canTargetMatchElement(child, elementType, elementGroups)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        canTargetMatchElement(child, elementType, elementGroups)
      );
    }
    default: {
      return true;
    }
  }
}

function normalizePropertyKey(
  rawKey: unknown,
  fallbackKey: string
): SchemaPropertyKey {
  if (typeof rawKey === 'string' && rawKey.length > 0) return rawKey;
  if (isRecord(rawKey) && typeof rawKey.prefix === 'string') {
    return { kind: 'prefix', prefix: rawKey.prefix };
  }
  return fallbackKey;
}

function normalizePropertyDescriptor(
  raw: unknown
): EditorSchemaContractPropertyDescriptor {
  if (!isRecord(raw)) {
    return { kind: 'json', omitDefault: false, required: false };
  }
  const opts = isRecord(raw.opts) ? raw.opts : null;
  const kind = typeof raw.kind === 'string' ? raw.kind : 'json';
  const defaultValue =
    'default' in raw
      ? raw.default
      : opts && 'default' in opts
        ? opts.default
        : undefined;
  const generated = Boolean(
    raw.generated === true ||
    typeof raw.generate === 'function' ||
    (opts && typeof opts.generate === 'function')
  );
  const omitDefault = Boolean(raw.omitDefault ?? opts?.omitDefault ?? false);
  const required = Boolean(raw.required ?? opts?.required ?? false);
  const validationVersion =
    typeof raw.validationVersion === 'number'
      ? raw.validationVersion
      : typeof opts?.validationVersion === 'number'
        ? opts.validationVersion
        : kind !== 'enum' &&
            (typeof raw.validate === 'function' ||
              typeof opts?.validate === 'function')
          ? 1
          : undefined;
  const item =
    kind === 'set' && raw.item !== undefined
      ? normalizePropertyDescriptor(raw.item)
      : undefined;
  const values = Array.isArray(raw.values) ? [...raw.values] : undefined;

  return {
    ...(defaultValue !== undefined
      ? { default: defaultValue as EditorJsonValue }
      : {}),
    ...(generated ? { generated: true } : {}),
    ...(item ? { item } : {}),
    kind,
    omitDefault,
    required,
    ...(validationVersion !== undefined ? { validationVersion } : {}),
    ...(values ? { values: values as readonly EditorJsonValue[] } : {}),
  };
}

export function collectContractProperties({
  applicationOwner,
  applicationProperties,
  effectiveSchemas,
  elementDrafts,
  elementMetaMap,
  pluginOrder,
}: {
  readonly applicationProperties?: Readonly<Record<string, unknown>>;
  readonly applicationOwner: string;
  readonly effectiveSchemas: ReadonlyMap<string, Record<string, unknown>>;
  readonly elementDrafts: readonly RawPluginElementDraft[];
  readonly elementMetaMap: ReadonlyMap<string, ElementMeta>;
  readonly pluginOrder: ReadonlySet<string>;
}) {
  const propertiesById: EditorSchemaContractProperty[] = [];
  const seenPropertyIds = new Set<string>();
  const elementPropertyIds = new Map<string, string[]>();
  const elementMaterializedIds = new Map<string, string[]>();
  const pluginPropertyKey = new Map<string, string>();

  const registerProperty = (prop: EditorSchemaContractProperty): void => {
    if (seenPropertyIds.has(prop.id)) return;
    seenPropertyIds.add(prop.id);
    propertiesById.push(prop);
  };

  const attachElementProperty = (
    elType: string,
    prop: EditorSchemaContractProperty
  ): void => {
    const ids = elementPropertyIds.get(elType) ?? [];
    if (!ids.includes(prop.id)) ids.push(prop.id);
    elementPropertyIds.set(elType, ids);

    if (
      prop.descriptor.default !== undefined ||
      prop.descriptor.generated === true
    ) {
      const mat = elementMaterializedIds.get(elType) ?? [];
      if (!mat.includes(prop.id)) mat.push(prop.id);
      elementMaterializedIds.set(elType, mat);
    }
  };

  const collectPropertiesRecord = (
    rawProperties: Readonly<Record<string, unknown>>,
    owner: string,
    matchPluginKey?: string
  ): void => {
    for (const [localId, rawProp] of Object.entries(rawProperties)) {
      if (!isRecord(rawProp)) continue;
      const placement: 'element' | 'text' =
        rawProp.placement === 'text' ? 'text' : 'element';
      const key = normalizePropertyKey(rawProp.key, localId);
      if (
        matchPluginKey !== undefined &&
        typeof key === 'string' &&
        key === matchPluginKey
      ) {
        pluginPropertyKey.set(matchPluginKey, key);
      }
      const target = normalizeSchemaTarget(rawProp.target);
      const descriptor = normalizePropertyDescriptor(rawProp.value ?? rawProp);
      const role =
        typeof rawProp.role === 'string'
          ? rawProp.role
          : placement === 'text'
            ? 'content'
            : undefined;
      const id = computeSchemaPropertyId({ key, placement, target });
      const prop: EditorSchemaContractProperty = {
        descriptor,
        exclusiveGroupIds: stringArray(rawProp.exclusiveGroupIds),
        id,
        key,
        lifecycle: isRecord(rawProp.lifecycle) ? rawProp.lifecycle : {},
        owner,
        placement,
        ...(role !== undefined ? { role } : {}),
        target,
      };
      registerProperty(prop);
      if (placement === 'element') {
        for (const draft of elementDrafts) {
          const groupSet = new Set(elementMetaMap.get(draft.type)?.groups);
          if (canTargetMatchElement(target, draft.type, groupSet)) {
            attachElementProperty(draft.type, prop);
          }
        }
      }
    }
  };

  for (const draft of elementDrafts) {
    const rawProps = isRecord(draft.rawElement?.properties)
      ? draft.rawElement.properties
      : isRecord(draft.rawNode?.properties)
        ? draft.rawNode.properties
        : null;
    if (!rawProps) continue;

    for (const [propKey, rawDesc] of Object.entries(rawProps)) {
      if (propKey === draft.pluginName) {
        pluginPropertyKey.set(draft.pluginName, propKey);
      }
      const target: SchemaTarget = { kind: 'type', type: draft.type };
      const descriptor = normalizePropertyDescriptor(
        isRecord(rawDesc) &&
          rawDesc.placement === 'element' &&
          isRecord(rawDesc.value)
          ? rawDesc.value
          : rawDesc
      );
      const prop: EditorSchemaContractProperty = {
        descriptor,
        exclusiveGroupIds: [],
        id: computeSchemaPropertyId({
          key: propKey,
          placement: 'element',
          target,
        }),
        key: propKey,
        lifecycle: {},
        owner: draft.pluginName,
        placement: 'element',
        target,
      };
      registerProperty(prop);
      attachElementProperty(draft.type, prop);
    }
  }

  for (const pluginKey of pluginOrder) {
    const effSchema = effectiveSchemas.get(pluginKey);
    if (!effSchema) continue;

    if (isRecord(effSchema.mark)) {
      const { mark } = effSchema;
      const key =
        typeof mark.key === 'string' && mark.key ? mark.key : pluginKey;
      pluginPropertyKey.set(pluginKey, key);
      const descriptor = normalizePropertyDescriptor(
        mark.property ?? (mark.kind ? mark : { kind: 'boolean' })
      );
      registerProperty({
        descriptor,
        exclusiveGroupIds: [],
        id: computeSchemaPropertyId({ key, placement: 'text', target: null }),
        key,
        lifecycle: {},
        owner: pluginKey,
        placement: 'text',
        role: 'content',
        target: null,
      });
    }

    if (isRecord(effSchema.properties)) {
      collectPropertiesRecord(effSchema.properties, pluginKey, pluginKey);
    }
  }

  if (applicationProperties) {
    collectPropertiesRecord(applicationProperties, applicationOwner);
  }

  return {
    elementMaterializedIds,
    elementPropertyIds,
    pluginPropertyKey,
    propertiesById,
  };
}

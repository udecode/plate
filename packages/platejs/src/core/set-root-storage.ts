import { parseContentExpression } from './content-expression';
import { getOrInit } from './plugin-utils';
import type { NodeSchema, SchemaIdentityConfig } from './schema';
import {
  canonicalTargetKey,
  computeSchemaPropertyId,
  type SchemaTarget,
} from './schema-targets';

type Slot = {
  content?: {
    allowed?: { kind: string; types?: string[] };
    min?: number;
    max?: number;
  };
  ownership?: string;
  structure?: { kind: string };
};
type Descriptor = {
  default?: unknown;
  generate?: unknown;
  kind?: string;
  omitDefault?: boolean;
  required?: boolean;
  validate?: unknown;
  validationVersion?: number;
  values?: string[];
};
type Property = Descriptor & {
  key?: string;
  placement?: string;
  role?: string;
  target?: SchemaTarget;
  typeChange?: string;
  unique?: boolean;
  value?: Descriptor;
};

const content = (
  allowedElementTypes: string[],
  allowsText: boolean,
  defaultChild: string | undefined,
  min = 1,
  max: number | null = null
) => ({
  allowedElementTypes,
  allowsText,
  allowsUnknownElements: false,
  defaultPlan: allowsText
    ? { kind: 'text' }
    : defaultChild
      ? { kind: 'element', type: defaultChild }
      : null,
  max,
  min,
});

function storageProperty(key: string, target: SchemaTarget, prop: Property) {
  const desc = prop.value ?? prop;
  const id = computeSchemaPropertyId({ key, placement: 'element', target });
  const generated = typeof desc.generate === 'function';
  const policy = generated ? 'drop' : 'preserve';
  return {
    descriptor: {
      default: desc.default,
      ...(generated ? { generated: true } : {}),
      kind: desc.kind,
      omitDefault: desc.omitDefault ?? false,
      required: desc.required ?? false,
      validationVersion:
        desc.validationVersion ??
        (desc.validate && desc.kind !== 'enum' ? 1 : undefined),
      values: desc.values?.slice().sort(),
    },
    exclusiveGroupIds: [],
    id,
    key: { exact: key },
    lifecycle: {
      copy: policy,
      inclusive: null,
      split: policy,
      typeChange: prop.typeChange ?? 'drop',
      ...(prop.unique ? { unique: true } : {}),
    },
    merge: 'replace',
    placement: 'element',
    role: prop.role ?? 'content',
    target: canonicalTargetKey(target),
  };
}

// Revision 4 stored the same element shape for flat text blocks and sets.
// Field order is part of the fingerprint.
export function setRootStorageContract(
  nodes: ReadonlyMap<string, NodeSchema>,
  config: SchemaIdentityConfig,
  flatTextBlocks = false
): string | undefined {
  if (
    config.root ||
    config.roots ||
    config.unknown ||
    !Array.isArray(config.properties) ||
    !config.properties.every(
      (prop) => prop.placement === 'element' && prop.target?.kind === 'types'
    )
  ) {
    return undefined;
  }
  const members = new Set<string>();
  const slots = new Map<string, Map<string, Slot>>();
  for (const [type, node] of nodes) {
    if (
      node.inline ||
      node.contentPrefix ||
      node.excludedChildren ||
      node.slice ||
      node.readOnly ||
      node.selectable === false
    ) {
      return undefined;
    }
    if (!node.contentRoots) continue;
    const entries = new Map(
      Object.entries(node.contentRoots) as Array<[string, Slot]>
    );
    for (const slot of entries.values()) {
      const allowed = slot.content?.allowed;
      if (
        slot.structure?.kind !== 'set' ||
        allowed?.kind !== 'types' ||
        !allowed.types
      ) {
        return undefined;
      }
      for (const child of allowed.types) members.add(child);
    }
    slots.set(type, entries);
  }
  if (!slots.size && (!flatTextBlocks || !config.properties.length)) {
    return undefined;
  }
  const types = [...new Set(['paragraph', ...nodes.keys()])].sort();
  const top = types.filter((type) => !members.has(type));
  const declarations = [];
  const propertyIdsByType = new Map<string, string[]>();
  if (!slots.size) {
    for (const prop of config.properties) {
      if (
        typeof prop.key !== 'string' ||
        !Array.isArray(prop.target.types) ||
        prop.value?.kind !== 'enum' ||
        !Array.isArray(prop.value.values) ||
        prop.value.default !== undefined ||
        prop.value.required ||
        !prop.typeChange
      ) {
        return undefined;
      }
      const targets = types.filter((type) => prop.target.types.includes(type));
      const declaration = storageProperty(
        prop.key,
        { kind: 'types', types: targets },
        {
          kind: 'enum',
          typeChange: prop.typeChange,
          values: prop.value.values,
        }
      );
      declarations.push(declaration);
      for (const type of targets) {
        getOrInit(propertyIdsByType, type, () => []).push(declaration.id);
      }
    }
  }
  const properties = new Map<string, ReturnType<typeof storageProperty>>();
  const elements: Array<{
    groups: string[];
    type: string;
    [key: string]: unknown;
  }> = [];
  for (const type of types) {
    const node: NodeSchema = (slots.size ? nodes.get(type) : undefined) ?? {
      type,
    };
    const propertyIds = propertyIdsByType.get(type) ?? [];
    const materializedPropertyIds: string[] = [];
    for (const [key, raw] of Object.entries(node.properties ?? {})) {
      const prop = raw as Property;
      const desc = prop.value ?? prop;
      if (!desc.kind) return undefined;
      const target = prop.target ?? { kind: 'type' as const, type };
      const declaration = storageProperty(key, target, prop);
      propertyIds.push(declaration.id);
      if (declaration.descriptor.generated || desc.default !== undefined) {
        materializedPropertyIds.push(declaration.id);
      }
      properties.set(declaration.id, declaration);
    }
    const atom = !!node.void;
    const object = !!node.object;
    const rule = parseContentExpression(node.content ?? 'text');
    if (rule.allowBlocks) return undefined;
    const allowed = rule.explicitTokens.size
      ? types.filter((child) => rule.explicitTokens.has(child))
      : [];
    const text = rule.allowText || rule.allowInline;
    const groups = [
      'all',
      'block',
      ...(members.has(type) ? [] : ['core:block-content']),
      'element',
      ...(!atom && text ? ['textBlock'] : []),
    ];
    elements.push({
      behavior: {
        atom,
        editableIsland: false,
        inline: false,
        isolating: object,
        markableVoid: false,
        object,
        readOnly: false,
        selectable: true,
        void: atom,
        voidKind: atom ? 'block' : null,
      },
      construction: {
        materializedPropertyIds: materializedPropertyIds.sort(),
        propertyIds: propertyIds.sort(),
      },
      content: content(
        allowed,
        text,
        node.defaultChild,
        node.contentMin ?? rule.min,
        atom ? 1 : (node.contentMax ?? rule.max)
      ),
      contentRoots: [...(slots.get(type) ?? [])].map(([slot, def]) => ({
        content: content(
          def.content?.allowed?.types?.slice().sort() ?? [],
          false,
          undefined,
          def.content?.min,
          def.content?.max
        ),
        ownership: def.ownership,
        slot,
        structure: def.structure,
      })),
      groups,
      slice: { preserveContext: false, replaceWhenCovered: true },
      type,
    });
  }
  return JSON.stringify({
    elements,
    groups: [
      'all',
      'block',
      'core:block-content',
      'element',
      'inline',
      'text',
      'textBlock',
    ].map((group) => ({
      group,
      members: elements
        .filter((el) => el.groups.includes(group))
        .map((el) => el.type),
    })),
    properties: (slots.size ? [...properties.values()] : declarations).sort(
      (a, b) => a.id.localeCompare(b.id)
    ),
    root: content(top, false, 'paragraph'),
    roots: [],
    storageRevision: 4,
    unknown: 'reject',
  });
}

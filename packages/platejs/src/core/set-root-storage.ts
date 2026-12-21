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
    max?: number;
    min?: number;
  };
  ownership?: string;
  structure?: { kind: string };
};
type Desc = {
  default?: unknown;
  generate?: unknown;
  kind?: string;
  omitDefault?: boolean;
  required?: boolean;
  validate?: unknown;
  validationVersion?: number;
  values?: string[];
};
type Prop = Desc & {
  key?: string;
  placement?: string;
  role?: string;
  target?: SchemaTarget;
  typeChange?: string;
  unique?: boolean;
  value?: Desc;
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

function storageProperty(key: string, target: SchemaTarget, prop: Prop) {
  const d = prop.value ?? prop;
  const generated = typeof d.generate === 'function';
  const policy = generated ? 'drop' : 'preserve';
  return {
    descriptor: {
      default: d.default,
      ...(generated ? { generated: true } : {}),
      kind: d.kind,
      omitDefault: d.omitDefault ?? false,
      required: d.required ?? false,
      validationVersion:
        d.validationVersion ??
        (d.validate && d.kind !== 'enum' ? 1 : undefined),
      values: d.values?.slice().sort(),
    },
    exclusiveGroupIds: [],
    id: computeSchemaPropertyId({ key, placement: 'element', target }),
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

const GROUPS =
  /*#__PURE__*/
  (() =>
    'all block core:block-content element inline text textBlock'.split(' '))();

// Field order is part of the Revision 4 storage fingerprint.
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
      (p) => p.placement === 'element' && p.target?.kind === 'types'
    )
  ) {
    return undefined;
  }
  const members = new Set<string>();
  const slots = new Map<string, Map<string, Slot>>();
  for (const [type, n] of nodes) {
    if (
      n.inline ||
      n.contentPrefix ||
      n.excludedChildren ||
      n.slice ||
      n.readOnly ||
      n.selectable === false
    ) {
      return undefined;
    }
    if (!n.contentRoots) continue;
    const entries = new Map(
      Object.entries(n.contentRoots) as Array<[string, Slot]>
    );
    for (const s of entries.values()) {
      const a = s.content?.allowed;
      if (s.structure?.kind !== 'set' || a?.kind !== 'types' || !a.types) {
        return undefined;
      }
      for (const c of a.types) members.add(c);
    }
    slots.set(type, entries);
  }
  if (!slots.size && (!flatTextBlocks || !config.properties.length)) {
    return undefined;
  }
  const types = [...new Set(['paragraph', ...nodes.keys()])].sort();
  const declarations = [];
  const idsByType = new Map<string, string[]>();
  if (!slots.size) {
    for (const p of config.properties) {
      if (
        typeof p.key !== 'string' ||
        !Array.isArray(p.target.types) ||
        p.value?.kind !== 'enum' ||
        !Array.isArray(p.value.values) ||
        p.value.default !== undefined ||
        p.value.required ||
        !p.typeChange
      ) {
        return undefined;
      }
      const targets = types.filter((t) => p.target.types.includes(t));
      const decl = storageProperty(
        p.key,
        { kind: 'types', types: targets },
        { kind: 'enum', typeChange: p.typeChange, values: p.value.values }
      );
      declarations.push(decl);
      for (const t of targets) getOrInit(idsByType, t, () => []).push(decl.id);
    }
  }
  const props = new Map<string, ReturnType<typeof storageProperty>>();
  const elements: Array<{
    groups: string[];
    type: string;
    [k: string]: unknown;
  }> = [];
  for (const type of types) {
    const node: NodeSchema = (slots.size ? nodes.get(type) : undefined) ?? {
      type,
    };
    const propertyIds = idsByType.get(type) ?? [];
    const materializedPropertyIds: string[] = [];
    for (const [key, raw] of Object.entries(node.properties ?? {})) {
      const p = raw as Prop;
      const d = p.value ?? p;
      if (!d.kind) return undefined;
      const decl = storageProperty(key, p.target ?? { kind: 'type', type }, p);
      propertyIds.push(decl.id);
      if (decl.descriptor.generated || d.default !== undefined) {
        materializedPropertyIds.push(decl.id);
      }
      props.set(decl.id, decl);
    }
    const atom = !!node.void;
    const object = !!node.object;
    const rule = parseContentExpression(node.content ?? 'text');
    if (rule.allowBlocks) return undefined;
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
        rule.explicitTokens.size
          ? types.filter((c) => rule.explicitTokens.has(c))
          : [],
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
    groups: GROUPS.map((group) => ({
      group,
      members: elements
        .filter((el) => el.groups.includes(group))
        .map((el) => el.type),
    })),
    properties: (slots.size ? [...props.values()] : declarations).sort((a, b) =>
      a.id.localeCompare(b.id)
    ),
    root: content(
      types.filter((t) => !members.has(t)),
      false,
      'paragraph'
    ),
    roots: [],
    storageRevision: 4,
    unknown: 'reject',
  });
}

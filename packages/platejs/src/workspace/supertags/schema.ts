import {
  type ResolvedEffectiveDocSchema,
  type ResolvedSupertagField,
  type ResolvedSupertagSchema,
  type SupertagSchemaDefinition,
  type SupertagSchemaDiagnostic,
  type SupertagSchemaDiagnosticCode,
  type SupertagSchemaRegistry,
  type SupertagSchemaResolutionResult,
  type SupertagScalarValue,
  isForbiddenPropertyKey,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeSupertagIds,
} from './schema-types';

const RANK = { public: 0, internal: 1, restricted: 2 } as const;

interface Definition {
  readonly def: SupertagSchemaDefinition;
  readonly parents: readonly string[];
}
/** By lower-case key, because two fields that differ in case only are one field to SQL. */
type FieldMap = Map<string, ResolvedSupertagField>;

/** One order for the lists of all parents. Null when two of them disagree. */
const mergeC3 = (lists: ReadonlyArray<readonly string[]>): string[] | null => {
  const order: string[] = [];
  let left = lists.filter((list) => list.length > 0);
  while (left.length > 0) {
    const head = left
      .map(([first]) => first)
      .find((id) => left.every((list) => list.indexOf(id) <= 0));
    if (head === undefined) return null;
    order.push(head);
    left = left
      .map((list) => (list[0] === head ? list.slice(1) : list))
      .filter((list) => list.length > 0);
  }
  return order;
};

/** The security of two definitions of one field. Each part takes the stricter one. */
const strictest = (
  a: Pick<ResolvedSupertagField, 'locked' | 'required' | 'sensitivity'>,
  b: Pick<ResolvedSupertagField, 'locked' | 'required' | 'sensitivity'>
) => ({
  locked: a.locked || b.locked,
  required: a.required || b.required,
  sensitivity:
    RANK[a.sensitivity] >= RANK[b.sensitivity] ? a.sensitivity : b.sensitivity,
});

const sortedFields = (fields: FieldMap) =>
  [...fields.values()].sort((a, b) => a.key.localeCompare(b.key));
const fieldsByKey = (fields: readonly ResolvedSupertagField[]) =>
  Object.fromEntries(fields.map((field) => [field.key, field]));

/** Resolves the schemas of a registry. One that is broken goes in quarantine together with all that extend it. */
export const resolveSupertagRegistry = (
  registry: SupertagSchemaRegistry
): SupertagSchemaResolutionResult => {
  const diagnostics: SupertagSchemaDiagnostic[] = [];
  const quarantined = new Set<string>();
  const definitions = new Map<string, Definition>();
  const report = (
    code: SupertagSchemaDiagnosticCode,
    schemaId: string,
    message: string,
    fieldKey?: string
  ): void => {
    quarantined.add(schemaId);
    diagnostics.push({
      code,
      ...(fieldKey === undefined ? {} : { fieldKey }),
      message,
      schemaId,
    });
  };

  const checkFields = (id: string, def: SupertagSchemaDefinition): void => {
    const seen = new Set<string>();
    for (const field of def.fields ?? []) {
      const raw = field?.key ?? '';
      const key = normalizePropertyKey(raw);
      const at = `field key "${raw}" on supertag "#${id}".`;
      if (isForbiddenPropertyKey(raw)) {
        report('forbidden-key', id, `Forbidden ${at}`, String(raw));
      } else if (!key) {
        report('invalid-field-key', id, `Invalid ${at}`, String(raw));
      } else if (seen.has(key.toLowerCase())) {
        report(
          'duplicate-field-key',
          id,
          `Duplicate or case-colliding ${at}`,
          key
        );
      } else seen.add(key.toLowerCase());
    }
  };
  const readParents = (id: string, def: SupertagSchemaDefinition): string[] => {
    const parents = new Set<string>();
    for (const raw of def.extends ?? []) {
      const parent = normalizeSupertagId(raw);
      if (parent) parents.add(parent);
      else {
        report(
          'invalid-tag-id',
          id,
          `Invalid parent supertag id "${String(raw)}" on "#${id}".`
        );
      }
    }
    return [...parents];
  };
  for (const [entryKey, def] of Object.entries(registry.schemas ?? {})) {
    const raw = String(def?.id ?? entryKey);
    const id = normalizeSupertagId(raw);
    const expected = normalizeSupertagId(entryKey);
    if (!id) report('invalid-tag-id', raw, `Invalid supertag id "${raw}".`);
    else if (expected && expected !== id) {
      report(
        'invalid-tag-id',
        id,
        `Schema map key "${entryKey}" does not match normalized id "${id}".`
      );
    } else if (definitions.has(id)) {
      report(
        'duplicate-tag-id',
        id,
        `Duplicate normalized supertag id "${id}".`
      );
    } else {
      checkFields(id, def);
      definitions.set(id, { def, parents: readParents(id, def) });
    }
  }

  let cycle: readonly string[] | undefined;
  const orders = new Map<string, readonly string[]>();
  const path: string[] = [];
  /** The ancestors of a schema in C3 order, after the schema itself. Null puts it in quarantine. */
  const orderOf = (id: string): readonly string[] | null => {
    const definition = definitions.get(id);
    if (!definition || quarantined.has(id)) return null;
    const known = orders.get(id);
    if (known) return known;
    if (path.includes(id)) {
      const loop = [...path.slice(path.indexOf(id)), id];
      cycle ??= loop;
      report(
        'cycle',
        id,
        `Cyclic supertag inheritance detected: ${loop.join(' -> ')}.`
      );
      for (const member of loop) quarantined.add(member);
      return null;
    }
    path.push(id);
    const lists: Array<readonly string[]> = [];
    for (const parent of definition.parents) {
      if (!definitions.has(parent)) {
        report(
          'missing-parent',
          id,
          `Supertag "#${id}" extends unknown parent "#${parent}".`
        );
      }
      const list = orderOf(parent);
      if (list) lists.push(list);
      else quarantined.add(id);
    }
    path.pop();
    if (quarantined.has(id)) return null;
    const ancestors = mergeC3([...lists, definition.parents]);
    if (!ancestors) {
      report(
        'inconsistent-mro',
        id,
        `Inconsistent C3 MRO precedence order on supertag "#${id}".`
      );
      return null;
    }
    const order = [id, ...ancestors];
    orders.set(id, order);
    return order;
  };

  /** Goes from the base to the schema itself, so that each override is checked against what it inherits. */
  const inheritFields = (id: string, order: readonly string[]): FieldMap => {
    const fields: FieldMap = new Map();
    const conflict = (
      code: SupertagSchemaDiagnosticCode,
      key: string,
      message: string
    ) => report(code, id, message, key);
    for (const ancestor of [...order].reverse()) {
      for (const field of definitions.get(ancestor)?.def.fields ?? []) {
        const key = normalizePropertyKey(field.key);
        const incoming = {
          ...field,
          definedOn: ancestor,
          key,
          locked: Boolean(field.locked),
          required: Boolean(field.required),
          sensitivity: field.sensitivity ?? 'public',
        };
        const inherited = fields.get(key.toLowerCase());
        if (!inherited) fields.set(key.toLowerCase(), incoming);
        else if (inherited.key !== key) {
          conflict(
            'duplicate-field-key',
            key,
            `Field key "${key}" on "#${ancestor}" collides case-insensitively with "${inherited.key}" from "#${inherited.definedOn}".`
          );
        } else if (inherited.type !== field.type) {
          conflict(
            'field-type-conflict',
            key,
            `Field "${key}" type "${field.type}" on "#${ancestor}" conflicts with inherited type "${inherited.type}" from "#${inherited.definedOn}".`
          );
        } else if (
          (inherited.locked && field.locked === false) ||
          (inherited.required && field.required === false) ||
          (field.sensitivity !== undefined &&
            RANK[field.sensitivity] < RANK[inherited.sensitivity])
        ) {
          conflict(
            'security-weakening',
            key,
            `Supertag "#${ancestor}" weakens inherited security metadata for field "${key}" from "#${inherited.definedOn}".`
          );
        } else {
          fields.set(key.toLowerCase(), {
            ...inherited,
            ...field,
            ...strictest(inherited, incoming),
            definedOn: inherited.definedOn,
            key,
          });
        }
      }
    }
    return fields;
  };

  const ids = [...definitions.keys()].sort();
  for (const id of ids) orderOf(id);
  const resolved: Record<string, ResolvedSupertagSchema> = {};
  for (const id of ids) {
    const mro = orderOf(id);
    if (!mro) continue;
    const fields = inheritFields(id, mro);
    if (quarantined.has(id)) continue;
    resolved[id] = {
      ancestors: mro.slice(1),
      fields: fieldsByKey(sortedFields(fields)),
      id,
      locked: mro.some((ancestor) => definitions.get(ancestor)?.def.locked),
      mro,
    };
  }
  return {
    ...(cycle ? { cycle } : {}),
    diagnostics,
    ...(diagnostics.length > 0 ? { error: diagnostics[0].message } : {}),
    ok: diagnostics.length === 0,
    quarantinedIds: [...quarantined].sort(),
    resolved,
  };
};

const effectiveSchema = (
  supertags: readonly string[],
  { resolved }: SupertagSchemaResolutionResult
): ResolvedEffectiveDocSchema => {
  const ids = normalizeSupertagIds(supertags);
  const diagnostics: SupertagSchemaDiagnostic[] = [];
  const fields: FieldMap = new Map();
  for (const schemaId of ids) {
    for (const field of Object.values(resolved[schemaId]?.fields ?? {})) {
      const { key: fieldKey, type } = field;
      const other = fields.get(fieldKey.toLowerCase());
      if (other && other.key !== fieldKey) {
        diagnostics.push({
          code: 'duplicate-field-key',
          fieldKey,
          message: `Case-colliding fields "${other.key}" and "${fieldKey}" across attached supertags.`,
          schemaId,
        });
      } else if (other && other.type !== type) {
        diagnostics.push({
          code: 'field-type-conflict',
          fieldKey,
          message: `Field "${fieldKey}" has conflicting types "${other.type}" and "${type}" across attached supertags.`,
          schemaId,
        });
      } else {
        fields.set(
          fieldKey.toLowerCase(),
          other ? { ...other, ...strictest(other, field) } : field
        );
      }
    }
  }
  const sorted = sortedFields(fields);
  return {
    diagnostics,
    fields: fieldsByKey(sorted),
    locked: ids.some((id) => resolved[id]?.locked),
    lockedFields: sorted.filter(({ locked }) => locked).map(({ key }) => key),
    ok: diagnostics.length === 0,
    supertags: ids,
  };
};

/** The fields that the supertags of a document give it. Where two of them share a field, the stricter security wins. */
export const resolveEffectiveDocSchema = (
  supertags: readonly string[],
  registry: SupertagSchemaRegistry
): ResolvedEffectiveDocSchema =>
  effectiveSchema(supertags, resolveSupertagRegistry(registry));

/** The supertag itself and all that extend it, in order. */
export const expandSupertagDescendants = (
  registry: SupertagSchemaRegistry,
  tagId: string
): readonly string[] => {
  const target = normalizeSupertagId(tagId);
  if (!target) return [];
  const { resolved } = resolveSupertagRegistry(registry);
  const heirs = Object.values(resolved).filter(({ mro }) =>
    mro.includes(target)
  );
  return [...new Set([target, ...heirs.map(({ id }) => id)])].sort();
};

/** What a document has to offer to a view, a formula or a button. */
interface TaggedDocument {
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
}
/** Reads properties, with the defaults of their schemas. It resolves the registry once, so a query shares one reader. */
export const propertyReader = (registry?: SupertagSchemaRegistry) => {
  const resolution = registry && resolveSupertagRegistry(registry);
  const defaults = new Map<string, ResolvedEffectiveDocSchema['fields']>();
  return (
    { properties, supertags }: TaggedDocument,
    field: string
  ): Readonly<{ exists: boolean; value: SupertagScalarValue }> => {
    if (Object.hasOwn(properties, field)) {
      return { exists: true, value: properties[field] ?? null };
    }
    if (!resolution) return { exists: false, value: null };
    const key = supertags.join(' ');
    const fields =
      defaults.get(key) ?? effectiveSchema(supertags, resolution).fields;
    defaults.set(key, fields);
    const preset = Object.hasOwn(fields, field)
      ? fields[field].defaultValue
      : undefined;
    return { exists: preset !== undefined, value: preset ?? null };
  };
};

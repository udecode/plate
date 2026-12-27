import {
  INLINE_BRACKET_PROP_RE,
  INLINE_PROP_LINE_RE,
  INLINE_TAG_RE,
  type ResolvedEffectiveDocSchema,
  type ResolvedSupertagField,
  type ResolvedSupertagSchema,
  SENSITIVITY_RANK,
  SKIPPED_BLOCK_TYPES,
  type SupertagFieldSensitivity,
  type SupertagScalarValue,
  type SupertagSchemaDefinition,
  type SupertagSchemaDiagnostic,
  type SupertagSchemaRegistry,
  type SupertagSchemaResolutionResult,
  c3Merge,
  isForbiddenPropertyKey,
  isPlainObject,
  maxSensitivity,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeZero,
} from './supertags-01';

/** Evaluates resolve supertag registry in the workspace supertags schema, migration, and query engine. */
export const resolveSupertagRegistry = (
  registry: SupertagSchemaRegistry
): SupertagSchemaResolutionResult => {
  const diagnostics: SupertagSchemaDiagnostic[] = [];
  const quarantined = new Set<string>();
  const normalizedDefs = new Map<
    string,
    {
      readonly def: SupertagSchemaDefinition;
      readonly id: string;
      readonly parents: readonly string[];
    }
  >();

  const rawEntries = Object.entries(registry.schemas ?? {});
  for (const [entryKey, def] of rawEntries) {
    const candidateRaw = def?.id ?? entryKey;
    const id = normalizeSupertagId(candidateRaw);
    if (!id) {
      diagnostics.push({
        code: 'invalid-tag-id',
        message: `Invalid supertag id "${String(candidateRaw)}".`,
        schemaId: String(candidateRaw),
      });
      quarantined.add(String(candidateRaw));
      continue;
    }
    const normalizedEntryKey = normalizeSupertagId(entryKey);
    if (normalizedEntryKey && normalizedEntryKey !== id) {
      diagnostics.push({
        code: 'invalid-tag-id',
        message: `Schema map key "${entryKey}" does not match normalized id "${id}".`,
        schemaId: id,
      });
      quarantined.add(id);
      continue;
    }
    if (normalizedDefs.has(id)) {
      diagnostics.push({
        code: 'duplicate-tag-id',
        message: `Duplicate normalized supertag id "${id}".`,
        schemaId: id,
      });
      quarantined.add(id);
      continue;
    }

    const seenFieldLower = new Set<string>();
    let fieldInvalid = false;
    for (const field of def.fields ?? []) {
      const rawKey = field?.key ?? '';
      if (isForbiddenPropertyKey(rawKey)) {
        diagnostics.push({
          code: 'forbidden-key',
          fieldKey: String(rawKey),
          message: `Forbidden field key "${String(rawKey)}" on supertag "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      const key = normalizePropertyKey(rawKey);
      if (!key) {
        diagnostics.push({
          code: 'invalid-field-key',
          fieldKey: String(rawKey),
          message: `Invalid field key "${String(rawKey)}" on supertag "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      const lower = key.toLowerCase();
      if (seenFieldLower.has(lower)) {
        diagnostics.push({
          code: 'duplicate-field-key',
          fieldKey: key,
          message: `Duplicate or case-colliding field key "${key}" on supertag "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      seenFieldLower.add(lower);
    }

    const parents: string[] = [];
    for (const rawParent of def.extends ?? []) {
      const parentId = normalizeSupertagId(rawParent);
      if (!parentId) {
        diagnostics.push({
          code: 'invalid-tag-id',
          message: `Invalid parent supertag id "${String(rawParent)}" on "#${id}".`,
          schemaId: id,
        });
        fieldInvalid = true;
        continue;
      }
      if (!parents.includes(parentId)) parents.push(parentId);
    }

    normalizedDefs.set(id, { def, id, parents });
    if (fieldInvalid) quarantined.add(id);
  }

  let detectedCycle: readonly string[] | undefined;
  const mroCache = new Map<string, readonly string[]>();
  const visiting = new Set<string>();
  const stack: string[] = [];

  const computeMro = (id: string): readonly string[] | null => {
    if (quarantined.has(id)) return null;
    const cached = mroCache.get(id);
    if (cached) return cached;

    const entry = normalizedDefs.get(id);
    if (!entry) return null;

    if (visiting.has(id)) {
      const idx = stack.indexOf(id);
      const cyclePath = [...stack.slice(Math.max(0, idx)), id];
      if (!detectedCycle) detectedCycle = cyclePath;
      diagnostics.push({
        code: 'cycle',
        message: `Cyclic supertag inheritance detected: ${cyclePath.join(' -> ')}.`,
        schemaId: id,
      });
      for (const c of cyclePath) quarantined.add(c);
      return null;
    }

    visiting.add(id);
    stack.push(id);

    const parentMros: Array<readonly string[]> = [];
    let failed = false;
    for (const parentId of entry.parents) {
      if (!normalizedDefs.has(parentId)) {
        diagnostics.push({
          code: 'missing-parent',
          message: `Supertag "#${id}" extends unknown parent "#${parentId}".`,
          schemaId: id,
        });
        quarantined.add(id);
        failed = true;
        continue;
      }
      const pmro = computeMro(parentId);
      if (!pmro) {
        quarantined.add(id);
        failed = true;
        continue;
      }
      parentMros.push(pmro);
    }

    stack.pop();
    visiting.delete(id);

    if (failed) return null;

    const merged =
      entry.parents.length === 0
        ? [id]
        : (() => {
            const tail = c3Merge([...parentMros, entry.parents]);
            return tail ? [id, ...tail] : null;
          })();

    if (!merged) {
      diagnostics.push({
        code: 'inconsistent-mro',
        message: `Inconsistent C3 MRO precedence order on supertag "#${id}".`,
        schemaId: id,
      });
      quarantined.add(id);
      return null;
    }

    mroCache.set(id, merged);
    return merged;
  };

  for (const id of [...normalizedDefs.keys()].sort()) {
    computeMro(id);
  }

  const resolved: Record<string, ResolvedSupertagSchema> = {};

  for (const id of [...normalizedDefs.keys()].sort()) {
    if (quarantined.has(id)) continue;
    const mro = mroCache.get(id);
    if (!mro) continue;

    // Walk base-to-derived (reverse MRO) so parent invariants are checked against child overrides.
    const fieldsByLower = new Map<string, ResolvedSupertagField>();
    let schemaLocked = false;
    let schemaFailed = false;

    for (let i = mro.length - 1; i >= 0; i -= 1) {
      const ancestorId = mro[i];
      const ancestorEntry = normalizedDefs.get(ancestorId);
      if (!ancestorEntry) continue;
      if (ancestorEntry.def.locked) schemaLocked = true;

      for (const rawField of ancestorEntry.def.fields ?? []) {
        const key = normalizePropertyKey(rawField.key);
        if (!key) continue;
        const lower = key.toLowerCase();
        const incomingSensitivity: SupertagFieldSensitivity =
          rawField.sensitivity ?? 'public';
        const incomingLocked = Boolean(rawField.locked);
        const incomingRequired = Boolean(rawField.required);

        const existing = fieldsByLower.get(lower);
        if (!existing) {
          fieldsByLower.set(lower, {
            ...rawField,
            definedOn: ancestorId,
            key,
            locked: incomingLocked,
            required: incomingRequired,
            sensitivity: incomingSensitivity,
          });
          continue;
        }

        if (existing.key !== key) {
          diagnostics.push({
            code: 'duplicate-field-key',
            fieldKey: key,
            message: `Field key "${key}" on "#${ancestorId}" collides case-insensitively with "${existing.key}" from "#${existing.definedOn}".`,
            schemaId: id,
          });
          schemaFailed = true;
          continue;
        }

        if (existing.type !== rawField.type) {
          diagnostics.push({
            code: 'field-type-conflict',
            fieldKey: key,
            message: `Field "${key}" type "${rawField.type}" on "#${ancestorId}" conflicts with inherited type "${existing.type}" from "#${existing.definedOn}".`,
            schemaId: id,
          });
          schemaFailed = true;
          continue;
        }

        if (
          (existing.locked && rawField.locked === false) ||
          (existing.required && rawField.required === false) ||
          (rawField.sensitivity !== undefined &&
            SENSITIVITY_RANK[rawField.sensitivity] <
              SENSITIVITY_RANK[existing.sensitivity])
        ) {
          diagnostics.push({
            code: 'security-weakening',
            fieldKey: key,
            message: `Supertag "#${ancestorId}" weakens inherited security metadata for field "${key}" from "#${existing.definedOn}".`,
            schemaId: id,
          });
          schemaFailed = true;
          continue;
        }

        fieldsByLower.set(lower, {
          ...existing,
          ...rawField,
          definedOn: existing.definedOn,
          key: existing.key,
          locked: existing.locked || incomingLocked,
          required: existing.required || incomingRequired,
          sensitivity: maxSensitivity(
            existing.sensitivity,
            incomingSensitivity
          ),
        });
      }
    }

    if (schemaFailed) {
      quarantined.add(id);
      continue;
    }

    const fieldsRecord: Record<string, ResolvedSupertagField> = {};
    for (const field of [...fieldsByLower.values()].sort((a, b) =>
      a.key.localeCompare(b.key)
    )) {
      fieldsRecord[field.key] = field;
    }

    resolved[id] = {
      ancestors: mro.slice(1),
      fields: fieldsRecord,
      id,
      locked: schemaLocked,
      mro,
    };
  }

  const quarantinedIds = [...quarantined].sort();
  const ok = diagnostics.length === 0;
  return {
    ...(detectedCycle ? { cycle: detectedCycle } : {}),
    diagnostics,
    ...(ok
      ? {}
      : { error: diagnostics[0]?.message ?? 'Invalid supertag registry.' }),
    ok,
    quarantinedIds,
    resolved,
  };
};

/** Evaluates resolve effective doc schema in the workspace supertags schema, migration, and query engine. */
export const resolveEffectiveDocSchema = (
  supertags: readonly string[],
  registry: SupertagSchemaRegistry
): ResolvedEffectiveDocSchema => {
  const resolution = resolveSupertagRegistry(registry);
  const diagnostics: SupertagSchemaDiagnostic[] = [];
  const normalizedTags: string[] = [];
  const seenTags = new Set<string>();

  for (const raw of supertags) {
    const id = normalizeSupertagId(raw);
    if (!id || seenTags.has(id)) continue;
    seenTags.add(id);
    normalizedTags.push(id);
  }
  normalizedTags.sort();

  const fieldsByLower = new Map<string, ResolvedSupertagField>();
  let locked = false;

  for (const tagId of normalizedTags) {
    const schema = resolution.resolved[tagId];
    if (!schema) continue;
    if (schema.locked) locked = true;

    for (const field of Object.values(schema.fields)) {
      const lower = field.key.toLowerCase();
      const existing = fieldsByLower.get(lower);
      if (!existing) {
        fieldsByLower.set(lower, field);
        continue;
      }
      if (existing.key !== field.key) {
        diagnostics.push({
          code: 'duplicate-field-key',
          fieldKey: field.key,
          message: `Case-colliding fields "${existing.key}" and "${field.key}" across attached supertags.`,
          schemaId: tagId,
        });
        continue;
      }
      if (existing.type !== field.type) {
        diagnostics.push({
          code: 'field-type-conflict',
          fieldKey: field.key,
          message: `Field "${field.key}" has conflicting types "${existing.type}" and "${field.type}" across attached supertags.`,
          schemaId: tagId,
        });
        continue;
      }
      fieldsByLower.set(lower, {
        ...existing,
        locked: existing.locked || field.locked,
        required: existing.required || field.required,
        sensitivity: maxSensitivity(existing.sensitivity, field.sensitivity),
      });
    }
  }

  const fields: Record<string, ResolvedSupertagField> = {};
  const lockedFields: string[] = [];
  for (const field of [...fieldsByLower.values()].sort((a, b) =>
    a.key.localeCompare(b.key)
  )) {
    fields[field.key] = field;
    if (field.locked) lockedFields.push(field.key);
  }

  return {
    diagnostics,
    fields,
    locked,
    lockedFields,
    ok: diagnostics.length === 0,
    supertags: normalizedTags,
  };
};

/** Evaluates expand supertag descendants in the workspace supertags schema, migration, and query engine. */
export const expandSupertagDescendants = (
  registry: SupertagSchemaRegistry,
  tagId: string
): readonly string[] => {
  const target = normalizeSupertagId(tagId);
  if (!target) return [];
  const resolution = resolveSupertagRegistry(registry);
  const out = new Set<string>([target]);
  for (const schema of Object.values(resolution.resolved)) {
    if (schema.mro.includes(target)) {
      out.add(schema.id);
    }
  }
  return [...out].sort();
};

export const isUnacceptedInsertNode = (
  node: Record<string, unknown>
): boolean => {
  if (node.authoredInsert === true || node.suggestionInsert === true) {
    return true;
  }
  if (isPlainObject(node.authored) && node.authored.kind === 'insert') {
    return true;
  }
  for (const [key, val] of Object.entries(node)) {
    if (
      key.startsWith('suggestion_') &&
      isPlainObject(val) &&
      val.type === 'insert'
    ) {
      return true;
    }
  }
  return false;
};

export const parseScalarLiteral = (rawInput: string): SupertagScalarValue => {
  const raw = rawInput.trim();
  if (raw.length === 0 || raw === 'null' || raw === '~') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    const inner = raw.slice(1, -1);
    return raw.startsWith('"')
      ? inner
          .replaceAll('\\n', '\n')
          .replaceAll('\\"', '"')
          .replaceAll('\\\\', '\\')
      : inner.replaceAll("''", "'");
  }
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const body = raw.slice(1, -1).trim();
    if (body.length === 0) return [];
    return body
      .split(',')
      .map((item) => {
        const parsed = parseScalarLiteral(item);
        return parsed === null ? '' : String(parsed);
      })
      .filter((item) => item.length > 0);
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return normalizeZero(n);
  }
  return raw;
};

export const coerceScalarValue = (
  value: unknown
): SupertagScalarValue | undefined => {
  if (value === null) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? normalizeZero(value) : undefined;
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') items.push(item);
      else if (typeof item === 'number' && Number.isFinite(item)) {
        items.push(String(item));
      } else if (typeof item === 'boolean') {
        items.push(String(item));
      }
    }
    return items;
  }
  return undefined;
};

export const collectAcceptedTextFromElement = (
  node: Record<string, unknown>
): string => {
  if (isUnacceptedInsertNode(node)) return '';
  if (typeof node.type === 'string' && SKIPPED_BLOCK_TYPES.has(node.type)) {
    return '';
  }
  if (typeof node.text === 'string') {
    if (node.code === true) return '';
    return node.text;
  }
  if (!Array.isArray(node.children)) return '';
  let out = '';
  for (const child of node.children) {
    if (!isPlainObject(child)) continue;
    if (typeof child.type === 'string' && child.type === 'supertag') {
      continue;
    }
    out += collectAcceptedTextFromElement(child);
  }
  return out;
};

/** Evaluates extract inline properties from nodes in the workspace supertags schema, migration, and query engine. */
export const extractInlinePropertiesFromNodes = (
  nodes: readonly unknown[]
): Readonly<{
  properties: Readonly<Record<string, SupertagScalarValue>>;
  supertags: readonly string[];
}> => {
  const properties: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();

  const walk = (list: readonly unknown[]): void => {
    for (const rawNode of list) {
      if (!isPlainObject(rawNode)) continue;
      if (isUnacceptedInsertNode(rawNode)) continue;
      const nodeType = typeof rawNode.type === 'string' ? rawNode.type : '';
      if (nodeType && SKIPPED_BLOCK_TYPES.has(nodeType)) continue;

      if (nodeType === 'supertag') {
        const rawTag =
          typeof rawNode.tag === 'string'
            ? rawNode.tag
            : typeof rawNode.value === 'string'
              ? rawNode.value
              : '';
        const normalized = normalizeSupertagId(rawTag);
        if (normalized) tags.add(normalized);
        continue;
      }

      if (typeof rawNode.text === 'string') {
        if (rawNode.code === true) continue;
        INLINE_TAG_RE.lastIndex = 0;
        let match = INLINE_TAG_RE.exec(rawNode.text);
        while (match !== null) {
          const normalized = normalizeSupertagId(match[1] ?? '');
          if (normalized) tags.add(normalized);
          match = INLINE_TAG_RE.exec(rawNode.text);
        }
        continue;
      }

      if (Array.isArray(rawNode.children)) {
        const hasBlockChild = rawNode.children.some(
          (child) =>
            isPlainObject(child) &&
            Array.isArray(child.children) &&
            child.type !== 'supertag' &&
            child.type !== 'a' &&
            child.type !== 'link'
        );

        if (!hasBlockChild) {
          const lineText = collectAcceptedTextFromElement(rawNode);
          const lineMatch = INLINE_PROP_LINE_RE.exec(lineText);
          if (lineMatch) {
            const key = normalizePropertyKey(lineMatch[1] ?? '');
            if (key) {
              properties[key] = parseScalarLiteral(lineMatch[2] ?? '');
            }
          } else {
            INLINE_BRACKET_PROP_RE.lastIndex = 0;
            let bMatch = INLINE_BRACKET_PROP_RE.exec(lineText);
            while (bMatch !== null) {
              const key = normalizePropertyKey(bMatch[1] ?? '');
              if (key) {
                properties[key] = parseScalarLiteral(bMatch[2] ?? '');
              }
              bMatch = INLINE_BRACKET_PROP_RE.exec(lineText);
            }
          }
        }

        walk(rawNode.children);
      }
    }
  };

  walk(nodes);

  return {
    properties,
    supertags: [...tags].sort(),
  };
};

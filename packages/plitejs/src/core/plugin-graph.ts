import type {
  AnyEditor as Editor,
  EditorStateField,
  PluginInput,
  PluginReference,
  RegisteredPlugin,
} from '../interfaces/editor';
import type { InternalCompiledPluginPublicationEntry } from './editor-runtime';
import { getPluginCompartmentInput } from './plugin-compartment';
import {
  allocatePluginRecordStamp,
  assertNoUnsupportedSlots,
  createAuthoredPluginInput,
  getFoldedPluginMembers,
  getMatchingFoldedMemberName,
  getPluginLookupReferences,
  normalizePluginInput,
  PLUGIN_AUTHORED_DEFINITIONS,
  promoteKernelPluginDescriptor,
  type PluginEntry,
  type PluginRecord,
  type PluginState,
} from './plugin-definition';

/**
 * Return whether an plugin input installs a complete editor schema.
 *
 * @internal
 */
export const containsCompleteEditorSchema = (input: PluginInput): boolean => {
  const visiting = new Set<PluginReference>();
  const inspected = new Set<PluginReference>();

  const inspect = (candidate: PluginInput): boolean =>
    normalizePluginInput(candidate).some((plugin) => {
      promoteKernelPluginDescriptor(plugin);
      const definition = PLUGIN_AUTHORED_DEFINITIONS.get(plugin);

      if (!definition) {
        throw new Error(
          `Editor plugin "${plugin.name}" does not carry a raw authored definition.`
        );
      }
      if (definition.enabled === false || inspected.has(plugin)) return false;
      if (visiting.has(plugin)) {
        throw new Error(
          `Editor plugin "${plugin.name}" has a cyclic dependency.`
        );
      }

      visiting.add(plugin);
      const declaration = definition.schema;
      const ownsCompleteSchema =
        typeof declaration === 'object' &&
        declaration !== null &&
        Object.hasOwn(declaration, 'root');
      const ownsCompleteDependency = (definition.dependencies ?? []).some(
        (dependency) => inspect(dependency)
      );
      const compartmentInput = getPluginCompartmentInput(plugin);
      const ownsCompleteCompartmentInput = compartmentInput
        ? inspect(compartmentInput)
        : false;

      visiting.delete(plugin);
      inspected.add(plugin);

      return (
        ownsCompleteSchema ||
        ownsCompleteDependency ||
        ownsCompleteCompartmentInput
      );
    });

  return inspect(input);
};

export const expandPluginInput = (
  input: InternalCompiledPluginPublicationEntry,
  editor: Editor,
  entriesByReference: ReadonlyMap<
    PluginReference,
    InternalCompiledPluginPublicationEntry
  >,
  relation:
    | Readonly<{ kind: 'dependency' | 'slot'; owner: string }>
    | Readonly<{ kind: 'explicit' }> = { kind: 'explicit' },
  visiting = new Set<PluginReference>(),
  expanded = new Set<PluginReference>()
): PluginEntry[] =>
  [input].flatMap((publication) => {
    const { definition, descriptor, sources } = publication;
    const entry = {
      ...(publication.createPortal
        ? { createPortal: publication.createPortal }
        : {}),
      definition,
      descriptor,
      editor,
      explicit: relation.kind === 'explicit',
      requiredBy: new Set(
        relation.kind === 'dependency' ? [relation.owner] : []
      ),
      sources,
      slotOwners: new Set(relation.kind === 'slot' ? [relation.owner] : []),
    };
    if (definition.enabled === false) return [entry];
    if (visiting.has(descriptor)) {
      throw new Error(
        `Editor plugin "${descriptor.name}" has a cyclic dependency.`
      );
    }
    if (expanded.has(descriptor)) return [entry];

    visiting.add(descriptor);
    const dependencies = (definition.dependencies ?? []).flatMap(
      (dependency: PluginReference) => {
        const dependencyEntry =
          entriesByReference.get(dependency) ??
          createAuthoredPluginInput(dependency, editor);

        return dependencyEntry
          ? expandPluginInput(
              dependencyEntry,
              dependencyEntry.editor ?? editor,
              entriesByReference,
              { kind: 'dependency', owner: descriptor.name },
              visiting,
              expanded
            )
          : [];
      }
    );
    const compartmentInput = getPluginCompartmentInput(descriptor);

    if (!compartmentInput) {
      visiting.delete(descriptor);
      expanded.add(descriptor);

      return [...dependencies, entry];
    }
    const slotEntries = normalizePluginInput(compartmentInput).flatMap(
      (slotDescriptor) => {
        const slotEntry =
          entriesByReference.get(slotDescriptor) ??
          createAuthoredPluginInput(slotDescriptor, editor);

        return slotEntry
          ? expandPluginInput(
              slotEntry,
              slotEntry.editor ?? editor,
              entriesByReference,
              { kind: 'slot', owner: descriptor.name },
              visiting,
              expanded
            )
          : [];
      }
    );

    visiting.delete(descriptor);
    expanded.add(descriptor);

    return [...dependencies, entry, ...slotEntries];
  });

export const resolveLatestPluginEntries = (
  entriesInput: readonly PluginEntry[]
) => {
  const entries = new Map<string, PluginEntry | null>();
  const identities = new Map<string, PluginReference>();
  const fields = new Map<string, EditorStateField<any>>();

  for (const entry of entriesInput) {
    const { definition, descriptor } = entry;
    assertNoUnsupportedSlots(definition);

    if (!descriptor.name) {
      throw new Error(
        `Editor plugin must have a name (received keys: ${Object.keys(
          descriptor
        ).join(', ')}).`
      );
    }
    const knownIdentity = identities.get(descriptor.name);

    if (knownIdentity && knownIdentity !== descriptor) {
      throw new Error(
        `Editor plugin "${descriptor.name}" has multiple descriptor identities in the same configuration.`
      );
    }
    identities.set(descriptor.name, descriptor);
    const foldedMembers = getFoldedPluginMembers(definition);

    if (foldedMembers) {
      for (const member of foldedMembers) {
        const knownMemberIdentity = identities.get(member.descriptor.name);

        if (knownMemberIdentity && knownMemberIdentity !== member.descriptor) {
          throw new Error(
            `Editor plugin "${member.descriptor.name}" has multiple descriptor identities in the same configuration.`
          );
        }
        identities.set(member.descriptor.name, member.descriptor);
      }
    }

    if (definition.enabled === false) {
      entries.delete(descriptor.name);
      entries.set(descriptor.name, null);
      continue;
    }
    const registerField = (field: EditorStateField) => {
      const known = fields.get(field.key);

      if (known && known !== field) {
        throw new Error(
          `State field "${field.key}" conflicts with another descriptor identity in the same configuration.`
        );
      }
      fields.set(field.key, field);
    };

    for (const field of definition.stateFields ?? []) {
      registerField(field);
    }
    if (foldedMembers) {
      for (const member of foldedMembers) {
        for (const field of member.definition.stateFields ?? []) {
          registerField(field);
        }
      }
    }

    const known = entries.get(descriptor.name);
    const merged = known
      ? {
          ...known,
          explicit: known.explicit || entry.explicit,
          requiredBy: new Set([...known.requiredBy, ...entry.requiredBy]),
          slotOwners: new Set([...known.slotOwners, ...entry.slotOwners]),
        }
      : entry;

    entries.delete(descriptor.name);
    entries.set(descriptor.name, merged);
  }

  return {
    entries: [...entries.values()].filter(
      (entry): entry is PluginEntry => entry !== null
    ),
    replacedNames: [...entries.keys()],
  };
};

export const collectOwnedPluginNames = (
  state: PluginState,
  owners: readonly string[]
) => {
  const requested = new Set(owners);
  const names = new Set<string>();

  for (const owner of requested) {
    const record = state.records.get(owner);

    if (
      !record ||
      [...record.requiredBy, ...record.slotOwners].every((innerOwner) =>
        requested.has(innerOwner)
      )
    ) {
      names.add(owner);
    }
  }
  let changed = true;

  while (changed) {
    changed = false;

    for (const [name, record] of state.records) {
      if (names.has(name) || record.explicit) continue;
      const innerOwners = new Set([...record.requiredBy, ...record.slotOwners]);

      if (
        innerOwners.size > 0 &&
        [...innerOwners].every((owner) => names.has(owner))
      ) {
        names.add(name);
        changed = true;
      }
    }
  }

  return [...names];
};

export const areEqualPluginOwnerSets = (
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
) => left.size === right.size && [...left].every((name) => right.has(name));

export const isSameInstalledPlugin = (
  current: PluginRecord | undefined,
  installed: PluginRecord | undefined
) =>
  current !== undefined &&
  installed !== undefined &&
  current.stamp === installed.stamp;

export const getValidationStateWithoutReplacements = (
  state: PluginState,
  replacedNames: readonly string[]
) => {
  if (replacedNames.length === 0) {
    return state;
  }

  const records = new Map(state.records);

  for (const name of replacedNames) {
    records.delete(name);
  }

  return { ...state, records };
};

export const resolveAliasedPluginLookup = <T>(
  map: ReadonlyMap<PluginReference, T>,
  reference: PluginReference,
  aliases?: ReadonlyMap<PluginReference, PluginReference> | null
): T | undefined => {
  const direct = map.get(reference);

  if (direct !== undefined) return direct;
  const canonical = aliases?.get(reference);

  return canonical ? map.get(canonical) : undefined;
};

export const resolvePluginOrder = (
  state: PluginState,
  entries: readonly PluginEntry[],
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null
) => {
  const pending = new Map<string, PluginEntry>();
  const pendingByReference = new Map<PluginReference, PluginEntry>();
  const installedByReference = new Map<PluginReference, PluginRecord>();
  const installedFoldedNames = new Set<string>();
  const pendingFoldedNames = new Set<string>();
  const ordered: PluginEntry[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  for (const record of state.records.values()) {
    for (const reference of getPluginLookupReferences(record)) {
      installedByReference.set(reference, record);
    }
    const foldedMembers = getFoldedPluginMembers(record.definition);

    if (foldedMembers) {
      for (const member of foldedMembers) {
        installedFoldedNames.add(member.descriptor.name);
      }
    }
  }
  for (const entry of entries) {
    pending.set(entry.descriptor.name, entry);
    const foldedMembers = getFoldedPluginMembers(entry.definition);

    if (foldedMembers) {
      for (const member of foldedMembers) {
        pendingFoldedNames.add(member.descriptor.name);
      }
    }
    for (const reference of getPluginLookupReferences(entry)) {
      const known = pendingByReference.get(reference);
      if (known && known.descriptor !== entry.descriptor) {
        throw new Error(
          `Editor plugin source reference "${reference.name}" resolves to multiple descriptors.`
        );
      }
      pendingByReference.set(reference, entry);
    }
  }

  for (const entry of entries) {
    for (const conflict of entry.definition.conflicts ?? []) {
      const installedConflict = resolveAliasedPluginLookup(
        installedByReference,
        conflict,
        descriptorAliases
      );

      if (installedConflict) {
        const conflictName =
          getMatchingFoldedMemberName(
            installedConflict.definition,
            conflict,
            descriptorAliases
          ) ?? installedConflict.descriptor.name;

        throw new Error(
          `Editor plugin "${entry.descriptor.name}" conflicts with "${conflictName}".`
        );
      }
      const pendingConflict = resolveAliasedPluginLookup(
        pendingByReference,
        conflict,
        descriptorAliases
      );

      if (
        pendingConflict &&
        pendingConflict.descriptor.name !== entry.descriptor.name
      ) {
        const conflictName =
          getMatchingFoldedMemberName(
            pendingConflict.definition,
            conflict,
            descriptorAliases
          ) ?? pendingConflict.descriptor.name;

        throw new Error(
          `Editor plugin "${entry.descriptor.name}" conflicts with "${conflictName}".`
        );
      }
    }
  }
  for (const [installedName, record] of state.records) {
    for (const conflict of record.definition.conflicts ?? []) {
      const pendingConflict = resolveAliasedPluginLookup(
        pendingByReference,
        conflict,
        descriptorAliases
      );

      if (pendingConflict) {
        const conflictName =
          getMatchingFoldedMemberName(
            pendingConflict.definition,
            conflict,
            descriptorAliases
          ) ?? pendingConflict.descriptor.name;

        throw new Error(
          `Editor plugin "${conflictName}" conflicts with "${installedName}".`
        );
      }
    }
  }

  const visit = (entry: PluginEntry) => {
    const { descriptor } = entry;
    if (visited.has(descriptor.name)) {
      return;
    }

    if (visiting.has(descriptor.name)) {
      throw new Error(
        `Editor plugin "${descriptor.name}" has a cyclic dependency.`
      );
    }

    visiting.add(descriptor.name);

    for (const dependency of entry.definition.dependencies ?? []) {
      const pendingDependency = resolveAliasedPluginLookup(
        pendingByReference,
        dependency,
        descriptorAliases
      );

      if (pendingDependency) {
        visit(pendingDependency);
        continue;
      }

      const installedDependency = resolveAliasedPluginLookup(
        installedByReference,
        dependency,
        descriptorAliases
      );

      if (!installedDependency) {
        const sameName =
          pending.get(dependency.name) ??
          state.records.get(dependency.name) ??
          (pendingFoldedNames.has(dependency.name) ||
            installedFoldedNames.has(dependency.name));
        throw new Error(
          sameName
            ? `Editor plugin "${descriptor.name}" dependency "${dependency.name}" resolves to a different descriptor.`
            : `Editor plugin "${descriptor.name}" has missing dependency "${dependency.name}".`
        );
      }
    }

    visiting.delete(descriptor.name);
    visited.add(descriptor.name);
    ordered.push(entry);
  };

  for (const entry of entries) {
    visit(entry);
  }

  return ordered;
};

export const getRegisteredPlugin = (
  record: PluginRecord,
  records: ReadonlyMap<string, PluginRecord>,
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null
): RegisteredPlugin => {
  const requiredBy = new Set<PluginReference>();
  let recordRefs: Set<PluginReference> | undefined;

  for (const name of record.requiredBy) {
    const owner = records.get(name);

    if (!owner) continue;
    const foldedMembers = getFoldedPluginMembers(owner.definition);

    if (!foldedMembers) {
      requiredBy.add(owner.descriptor);
      continue;
    }
    recordRefs ??= new Set<PluginReference>([
      record.descriptor,
      ...record.sources,
    ]);
    for (const member of foldedMembers) {
      const dependsOnRecord = (member.definition.dependencies ?? []).some(
        (dep) => {
          if (recordRefs?.has(dep)) return true;
          const canonical = descriptorAliases?.get(dep);

          return canonical !== undefined && recordRefs?.has(canonical) === true;
        }
      );

      if (dependsOnRecord) {
        requiredBy.add(member.descriptor);
      }
    }
  }

  return {
    conflicts: Object.freeze([...(record.definition.conflicts ?? [])]),
    dependencies: Object.freeze([...(record.definition.dependencies ?? [])]),
    descriptor: record.descriptor,
    name: record.descriptor.name,
    order: record.order,
    requiredBy: Object.freeze(requiredBy),
  };
};

export const createPluginRecord = (entry: PluginEntry, order: number) =>
  ({
    activation: null,
    api: entry.definition.api === undefined ? Object.freeze({}) : null,
    ...(entry.createPortal ? { createPortal: entry.createPortal } : {}),
    definition: entry.definition,
    descriptor: entry.descriptor,
    editor: entry.editor,
    explicit: entry.explicit,
    order,
    requiredBy: Object.freeze(new Set(entry.requiredBy)),
    sources: entry.sources,
    slotOwners: Object.freeze(new Set(entry.slotOwners)),
    stamp: allocatePluginRecordStamp(),
  }) satisfies PluginRecord;

export const resolveAndValidatePluginGraph = (
  records: ReadonlyMap<string, PluginRecord>,
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null
) => {
  const ordered: PluginRecord[] = [];
  const recordsByReference = new Map<PluginReference, PluginRecord>();
  const foldedNames = new Set<string>();
  const visited = new Set<string>();
  const visiting = new Set<string>();

  for (const record of records.values()) {
    const foldedMembers = getFoldedPluginMembers(record.definition);

    if (foldedMembers) {
      for (const member of foldedMembers) {
        foldedNames.add(member.descriptor.name);
      }
    }
    for (const reference of getPluginLookupReferences(record)) {
      const known = recordsByReference.get(reference);

      if (known && known.descriptor !== record.descriptor) {
        throw new Error(
          `Editor plugin source reference "${reference.name}" resolves to multiple installed descriptors.`
        );
      }
      recordsByReference.set(reference, record);
    }
  }
  const visit = (record: PluginRecord) => {
    const { name } = record.descriptor;

    if (visited.has(name)) return;
    if (visiting.has(name)) {
      throw new Error(`Editor plugin "${name}" has a cyclic dependency.`);
    }

    visiting.add(name);
    for (const dependency of record.definition.dependencies ?? []) {
      const dependencyRecord = resolveAliasedPluginLookup(
        recordsByReference,
        dependency,
        descriptorAliases
      );

      if (dependencyRecord) visit(dependencyRecord);
    }
    visiting.delete(name);
    visited.add(name);
    ordered.push(record);
  };

  for (const record of [...records.values()].sort(
    (left, right) => left.order - right.order
  )) {
    visit(record);
  }
  for (const record of ordered) {
    const { definition, descriptor } = record;

    for (const dependency of definition.dependencies ?? []) {
      const installed = resolveAliasedPluginLookup(
        recordsByReference,
        dependency,
        descriptorAliases
      );

      if (!installed) {
        const sameName =
          records.get(dependency.name) ?? foldedNames.has(dependency.name);
        throw new Error(
          sameName
            ? `Editor plugin "${descriptor.name}" dependency "${dependency.name}" resolves to a different descriptor.`
            : `Editor plugin "${descriptor.name}" has missing dependency "${dependency.name}".`
        );
      }
    }
    for (const conflict of definition.conflicts ?? []) {
      const conflictRecord = resolveAliasedPluginLookup(
        recordsByReference,
        conflict,
        descriptorAliases
      );

      if (conflictRecord !== undefined) {
        const conflictName =
          getMatchingFoldedMemberName(
            conflictRecord.definition,
            conflict,
            descriptorAliases
          ) ?? conflict.name;

        throw new Error(
          `Editor plugin "${descriptor.name}" conflicts with "${conflictName}".`
        );
      }
    }
  }

  return ordered;
};

export const samePluginRecords = (
  left: ReadonlyMap<string, PluginRecord>,
  right: ReadonlyMap<string, PluginRecord>
) =>
  left.size === right.size &&
  [...left].every(([name, record]) => right.get(name) === record);

export const claimInstallRoots = (
  input: PluginInput,
  previousRecords: ReadonlyMap<string, PluginRecord>,
  nextRecords: ReadonlyMap<string, PluginRecord>,
  claimed: Set<string>
) =>
  normalizePluginInput(input).flatMap((descriptor) => {
    const { name } = descriptor;
    const next = nextRecords.get(name);

    if (
      !next?.explicit ||
      next.descriptor !== descriptor ||
      claimed.has(name)
    ) {
      return [];
    }
    claimed.add(name);
    const previous = previousRecords.get(name);

    return previous?.explicit && isSameInstalledPlugin(previous, next)
      ? []
      : [name];
  });

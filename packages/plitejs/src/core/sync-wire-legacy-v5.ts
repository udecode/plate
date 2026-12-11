import type { SchemaKeyPrefix, SchemaTarget } from '../interfaces/schema';
import { canonicalJson } from './schema-compiler/canonical';
import { sha256HexSync } from './sha256';
import {
  isPlainRecord,
  isSafeInt,
  isSafeJsonValue,
  isStringArray,
  isValidGridContract,
  isValidTargetAst,
  isValidWirePropertyKey,
  validateSyncWireContractShape,
} from './sync-wire-contract-shape';
import {
  buildCanonicalPool,
  type PreserveSyncWireContract,
  SYNC_WIRE_PREFIX,
  type WireContentProgram,
  type WirePropertyDescriptor,
  type WirePropertyEntry,
  type WirePropertyFlags,
} from './sync-wire-schema';

const MAX_CONTENT_PROGRAM_DEPTH = 16;
const MAX_DESCRIPTOR_DEPTH = 24;

const LEGACY_V5_PRESERVE_KEYS = new Set([
  'authored',
  'contentRoots',
  'declaredRecordSets',
  'elementGroups',
  'elements',
  'emptyTextKept',
  'exclusiveMarks',
  'grid',
  'lifecycle',
  'lineage',
  'plainRecordFields',
  'primaryRoot',
  'properties',
  'protocol',
  'records',
  'roots',
  'rules',
  'setValued',
  'unknown',
]);

const LEGACY_CONTENT_PROGRAM_KEYS = new Set([
  'allowedElementTypes',
  'allowsText',
  'allowsUnknownElements',
  'max',
  'min',
  'prefix',
  'remainder',
]);

const LEGACY_DESCRIPTOR_KEYS = new Set([
  'default',
  'generated',
  'item',
  'kind',
  'omitDefault',
  'required',
  'validationVersion',
  'values',
]);

type LegacyWireContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  max: number | null;
  min: number;
  prefix?: unknown;
  remainder?: LegacyWireContentProgram;
}>;

type LegacyPropertyRecord = Readonly<{
  descriptor: Record<string, unknown>;
  id: string;
  key: SchemaKeyPrefix | string;
  placement: 'element' | 'text';
  required: boolean;
  target: SchemaTarget | null;
}>;

type MutablePropertyFlags = {
  copy?: 'drop';
  exclusiveGroupIds?: readonly string[];
  merge?: 'set';
  role?: 'metadata';
  split?: 'drop';
  unique?: true;
};

type WorkingProperty = {
  descriptor: WirePropertyDescriptor;
  flags: MutablePropertyFlags;
  id: string;
  key: SchemaKeyPrefix | string;
  placement: 'element' | 'text';
  target: SchemaTarget | null;
};

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const isAuthoredPropertyKey = (key: SchemaKeyPrefix | string): boolean => {
  const name = typeof key === 'string' ? key : key.prefix;

  return name === 'authored' || name.startsWith('authored-');
};

const isLegacyContentProgram = (
  value: unknown,
  depth = 0
): value is LegacyWireContentProgram => {
  if (depth > MAX_CONTENT_PROGRAM_DEPTH || !isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!LEGACY_CONTENT_PROGRAM_KEYS.has(key)) return false;
  }
  if (!isStringArray(value.allowedElementTypes)) return false;
  if (
    typeof value.allowsText !== 'boolean' ||
    typeof value.allowsUnknownElements !== 'boolean'
  ) {
    return false;
  }
  if (!isSafeInt(value.min) || value.min < 0) return false;
  if (value.max !== null && (!isSafeInt(value.max) || value.max < 0)) {
    return false;
  }

  return (
    value.remainder === undefined ||
    isLegacyContentProgram(value.remainder, depth + 1)
  );
};

const compactLegacyDescriptor = (
  value: unknown,
  forceRequired = false,
  depth = 0
): WirePropertyDescriptor | null => {
  if (depth > MAX_DESCRIPTOR_DEPTH || !isPlainRecord(value)) return null;
  for (const key of Object.keys(value)) {
    if (!LEGACY_DESCRIPTOR_KEYS.has(key)) return null;
  }
  if (typeof value.kind !== 'string' || value.kind.length === 0) return null;
  if (value.generated !== undefined && typeof value.generated !== 'boolean') {
    return null;
  }
  if (
    value.omitDefault !== undefined &&
    typeof value.omitDefault !== 'boolean'
  ) {
    return null;
  }
  if (value.required !== undefined && typeof value.required !== 'boolean') {
    return null;
  }
  if (
    value.validationVersion !== undefined &&
    (!isSafeInt(value.validationVersion) || value.validationVersion < 1)
  ) {
    return null;
  }
  if (value.values !== undefined && !isStringArray(value.values)) return null;

  let item: WirePropertyDescriptor | undefined;

  if (value.item !== undefined) {
    const compactedItem = compactLegacyDescriptor(value.item, false, depth + 1);

    if (!compactedItem) return null;
    item = compactedItem;
  }

  const required = forceRequired || value.required === true;

  return {
    ...(Object.hasOwn(value, 'default')
      ? { default: canonicalJson(value.default) }
      : {}),
    ...(item !== undefined ? { item } : {}),
    ...(value.values !== undefined ? { values: value.values } : {}),
    kind: value.kind,
    ...(value.generated === true ? { generated: true } : {}),
    ...(value.omitDefault === true ? { omitDefault: true } : {}),
    ...(required ? { required: true } : {}),
    ...(value.validationVersion !== undefined
      ? { validationVersion: value.validationVersion }
      : {}),
  };
};

const collectLegacyContentTypeSets = (
  program: LegacyWireContentProgram,
  into: Array<readonly string[]>
) => {
  into.push([...program.allowedElementTypes].sort(compareStrings));
  if (program.remainder !== undefined) {
    collectLegacyContentTypeSets(program.remainder, into);
  }
};

const compactLegacyContentProgram = (
  program: LegacyWireContentProgram,
  typeSets: ReturnType<typeof buildCanonicalPool<readonly string[]>>
): WireContentProgram => ({
  allowedElementTypes: typeSets.indexOf(
    [...program.allowedElementTypes].sort(compareStrings)
  ),
  ...(program.allowsText ? { allowsText: true as const } : {}),
  ...(program.allowsUnknownElements
    ? { allowsUnknownElements: true as const }
    : {}),
  ...(program.max !== null ? { max: program.max } : {}),
  ...(program.min !== 0 ? { min: program.min } : {}),
  ...(program.prefix !== undefined
    ? { prefix: canonicalJson(program.prefix) }
    : {}),
  ...(program.remainder !== undefined
    ? {
        remainder: compactLegacyContentProgram(program.remainder, typeSets),
      }
    : {}),
});

const propertyTraitMatchKey = (
  placement: 'element' | 'text',
  key: SchemaKeyPrefix | string,
  descriptor: WirePropertyDescriptor,
  target: SchemaTarget | null
): string =>
  JSON.stringify(
    canonicalJson({
      descriptor,
      key,
      placement,
      target,
    })
  );

const exclusiveMatchKey = (
  placement: 'element' | 'text',
  key: SchemaKeyPrefix | string,
  target: SchemaTarget | null
): string => JSON.stringify(canonicalJson({ key, placement, target }));

const toWireFlags = (
  flags: MutablePropertyFlags
): WirePropertyFlags | undefined => {
  const out: {
    copy?: 'drop';
    exclusiveGroupIds?: readonly string[];
    merge?: 'set';
    role?: 'metadata';
    split?: 'drop';
    unique?: true;
  } = {};
  let hasAny = false;

  if (flags.copy === 'drop') {
    out.copy = 'drop';
    hasAny = true;
  }
  if (flags.exclusiveGroupIds && flags.exclusiveGroupIds.length > 0) {
    out.exclusiveGroupIds = [...new Set(flags.exclusiveGroupIds)].sort(
      compareStrings
    );
    hasAny = true;
  }
  if (flags.merge === 'set') {
    out.merge = 'set';
    hasAny = true;
  }
  if (flags.role === 'metadata') {
    out.role = 'metadata';
    hasAny = true;
  }
  if (flags.split === 'drop') {
    out.split = 'drop';
    hasAny = true;
  }
  if (flags.unique === true) {
    out.unique = true;
    hasAny = true;
  }

  return hasAny ? out : undefined;
};

/**
 * Validates a pre-compaction v5 `PreserveSyncWireContract` persisted before
 * pool compaction (`2b33e0bfe8`), verifies its SHA-256 fingerprint matches
 * `expectedSchema`, and converts it losslessly into the current compacted
 * `PreserveSyncWireContract` shape for directional wake promotion.
 *
 * Returns `null` if malformed, tampered, or mismatched with `expectedSchema`.
 *
 * @internal
 */
export const upgradeLegacyV5WireContract = (
  raw: unknown,
  expectedSchema: string
): PreserveSyncWireContract | null => {
  if (!isPlainRecord(raw)) return null;
  if (
    raw.protocol !== 5 ||
    !isSafeInt(raw.rules) ||
    raw.unknown !== 'preserve'
  ) {
    return null;
  }

  const rawKeys = Object.keys(raw);

  if (
    rawKeys.length !== LEGACY_V5_PRESERVE_KEYS.size ||
    !rawKeys.every((key) => LEGACY_V5_PRESERVE_KEYS.has(key))
  ) {
    return null;
  }
  if (!isSafeJsonValue(raw)) return null;

  const computedSchema = `${SYNC_WIRE_PREFIX}${sha256HexSync(
    JSON.stringify(canonicalJson(raw))
  )}`;

  if (computedSchema !== expectedSchema) return null;

  if (
    !isPlainRecord(raw.authored) ||
    !isStringArray(raw.authored.properties) ||
    !isStringArray(raw.authored.recordSets)
  ) {
    return null;
  }
  if (
    raw.lineage !== null &&
    (!isPlainRecord(raw.lineage) ||
      typeof raw.lineage.id !== 'string' ||
      !isSafeInt(raw.lineage.version))
  ) {
    return null;
  }
  if (!isLegacyContentProgram(raw.primaryRoot)) return null;
  if (
    !Array.isArray(raw.elements) ||
    !raw.elements.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isPlainRecord(entry[1]) &&
        typeof entry[1].contentMarks === 'boolean' &&
        typeof entry[1].inline === 'boolean' &&
        typeof entry[1].void === 'boolean' &&
        (entry[1].content === null || isLegacyContentProgram(entry[1].content))
    )
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.elementGroups) ||
    !raw.elementGroups.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isStringArray(entry[1])
    )
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.roots) ||
    !raw.roots.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isLegacyContentProgram(entry[1])
    )
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.contentRoots) ||
    !raw.contentRoots.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        Array.isArray(entry[1]) &&
        entry[1].every(
          (slotEntry) =>
            Array.isArray(slotEntry) &&
            slotEntry.length === 2 &&
            typeof slotEntry[0] === 'string' &&
            isPlainRecord(slotEntry[1]) &&
            typeof slotEntry[1].ownership === 'string' &&
            isLegacyContentProgram(slotEntry[1].content)
        )
    )
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.declaredRecordSets) ||
    !raw.declaredRecordSets.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        (entry[1] === 'document' || entry[1] === 'session')
    )
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.records) ||
    !raw.records.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isPlainRecord(entry[1])
    )
  ) {
    return null;
  }
  if (!isValidGridContract(raw.grid)) return null;
  if (
    !Array.isArray(raw.emptyTextKept) ||
    !Array.isArray(raw.lifecycle) ||
    !Array.isArray(raw.setValued) ||
    !Array.isArray(raw.exclusiveMarks) ||
    !Array.isArray(raw.properties) ||
    !Array.isArray(raw.plainRecordFields)
  ) {
    return null;
  }

  const workingProps: WorkingProperty[] = [];
  const propsByTraitKey = new Map<string, WorkingProperty[]>();
  const propsByExclusiveKey = new Map<string, WorkingProperty[]>();

  const registerWorkingProp = (prop: WorkingProperty) => {
    workingProps.push(prop);
    const traitKey = propertyTraitMatchKey(
      prop.placement,
      prop.key,
      prop.descriptor,
      prop.target
    );
    const list = propsByTraitKey.get(traitKey);

    if (list) list.push(prop);
    else propsByTraitKey.set(traitKey, [prop]);

    const exKey = exclusiveMatchKey(prop.placement, prop.key, prop.target);
    const exList = propsByExclusiveKey.get(exKey);

    if (exList) exList.push(prop);
    else propsByExclusiveKey.set(exKey, [prop]);
  };

  for (const entry of raw.properties) {
    if (
      !isPlainRecord(entry) ||
      typeof entry.id !== 'string' ||
      (entry.placement !== 'element' && entry.placement !== 'text') ||
      !isValidWirePropertyKey(entry.key) ||
      typeof entry.required !== 'boolean' ||
      !isPlainRecord(entry.descriptor) ||
      !isValidTargetAst(entry.target)
    ) {
      return null;
    }

    const legacyProp = entry as unknown as LegacyPropertyRecord;
    const descriptor = compactLegacyDescriptor(
      legacyProp.descriptor,
      legacyProp.required
    );

    if (!descriptor) return null;

    registerWorkingProp({
      descriptor,
      flags: {},
      id: legacyProp.id,
      key: legacyProp.key,
      placement: legacyProp.placement,
      target: legacyProp.target ?? null,
    });
  }

  let syntheticIndex = 0;
  const resolveOrCreateAuthoredProp = (
    placement: 'element' | 'text',
    key: SchemaKeyPrefix | string,
    descriptor: WirePropertyDescriptor,
    target: SchemaTarget | null
  ): WorkingProperty[] | null => {
    const traitKey = propertyTraitMatchKey(placement, key, descriptor, target);
    const matched = propsByTraitKey.get(traitKey);

    if (matched) return matched;
    if (!isAuthoredPropertyKey(key)) return null;

    const synthetic: WorkingProperty = {
      descriptor,
      flags: {},
      id: `__legacy_authored_${(syntheticIndex += 1)}`,
      key,
      placement,
      target,
    };

    registerWorkingProp(synthetic);

    return [synthetic];
  };

  for (const entry of raw.emptyTextKept) {
    if (
      !isPlainRecord(entry) ||
      !isValidWirePropertyKey(entry.key) ||
      !isValidTargetAst(entry.target) ||
      (entry.role !== 'content' && entry.role !== 'metadata') ||
      typeof entry.required !== 'boolean' ||
      typeof entry.generated !== 'boolean'
    ) {
      return null;
    }
    const descriptor = compactLegacyDescriptor(
      entry.descriptor,
      entry.required
    );

    if (!descriptor) return null;
    const targets = resolveOrCreateAuthoredProp(
      'text',
      entry.key,
      descriptor,
      (entry.target ?? null) as SchemaTarget | null
    );

    if (!targets) return null;
    if (entry.role === 'metadata') {
      for (const prop of targets) {
        prop.flags.role = 'metadata';
      }
    }
  }

  for (const entry of raw.lifecycle) {
    if (
      !isPlainRecord(entry) ||
      (entry.placement !== 'element' && entry.placement !== 'text') ||
      !isValidWirePropertyKey(entry.key) ||
      !isValidTargetAst(entry.target) ||
      (entry.copy !== 'preserve' && entry.copy !== 'drop') ||
      (entry.split !== 'preserve' && entry.split !== 'drop') ||
      typeof entry.unique !== 'boolean' ||
      typeof entry.required !== 'boolean' ||
      typeof entry.generated !== 'boolean' ||
      typeof entry.omitDefault !== 'boolean'
    ) {
      return null;
    }
    const descriptor = compactLegacyDescriptor(
      entry.descriptor,
      entry.required
    );

    if (!descriptor) return null;
    const targets = resolveOrCreateAuthoredProp(
      entry.placement,
      entry.key,
      descriptor,
      (entry.target ?? null) as SchemaTarget | null
    );

    if (!targets) return null;
    for (const prop of targets) {
      if (entry.copy === 'drop') prop.flags.copy = 'drop';
      if (entry.split === 'drop') prop.flags.split = 'drop';
      if (entry.unique) prop.flags.unique = true;
    }
  }

  for (const entry of raw.setValued) {
    if (
      !isPlainRecord(entry) ||
      (entry.placement !== 'element' && entry.placement !== 'text') ||
      !isValidWirePropertyKey(entry.key) ||
      !isValidTargetAst(entry.target)
    ) {
      return null;
    }
    const descriptor = compactLegacyDescriptor(entry.descriptor);

    if (!descriptor) return null;
    const targets = resolveOrCreateAuthoredProp(
      entry.placement,
      entry.key,
      descriptor,
      (entry.target ?? null) as SchemaTarget | null
    );

    if (!targets) return null;
    for (const prop of targets) {
      prop.flags.merge = 'set';
    }
  }

  for (const entry of raw.exclusiveMarks) {
    if (
      !isPlainRecord(entry) ||
      (entry.placement !== 'element' && entry.placement !== 'text') ||
      !isValidWirePropertyKey(entry.key) ||
      !isValidTargetAst(entry.target) ||
      !isStringArray(entry.exclusiveGroupIds) ||
      entry.exclusiveGroupIds.length === 0
    ) {
      return null;
    }
    const exKey = exclusiveMatchKey(
      entry.placement,
      entry.key,
      (entry.target ?? null) as SchemaTarget | null
    );
    const targets = propsByExclusiveKey.get(exKey);

    if (!targets) return null;
    for (const prop of targets) {
      prop.flags.exclusiveGroupIds = [
        ...(prop.flags.exclusiveGroupIds ?? []),
        ...entry.exclusiveGroupIds,
      ];
    }
  }

  const parsedPlainRecordFields: Array<
    readonly [string, ReadonlyArray<readonly [string, WirePropertyDescriptor]>]
  > = [];

  for (const entry of raw.plainRecordFields) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== 'string' ||
      !Array.isArray(entry[1])
    ) {
      return null;
    }
    const fields: Array<readonly [string, WirePropertyDescriptor]> = [];

    for (const field of entry[1]) {
      if (
        !Array.isArray(field) ||
        field.length !== 2 ||
        typeof field[0] !== 'string' ||
        !isPlainRecord(field[1]) ||
        typeof field[1].required !== 'boolean'
      ) {
        return null;
      }
      const desc = compactLegacyDescriptor(
        field[1].descriptor,
        field[1].required
      );

      if (!desc) return null;
      fields.push([field[0], desc]);
    }
    parsedPlainRecordFields.push([entry[0], fields]);
  }

  const rawElements = raw.elements as ReadonlyArray<
    readonly [
      string,
      Readonly<{
        content: LegacyWireContentProgram | null;
        contentMarks: boolean;
        inline: boolean;
        void: boolean;
      }>,
    ]
  >;
  const rawRoots = raw.roots as ReadonlyArray<
    readonly [string, LegacyWireContentProgram]
  >;
  const rawContentRoots = raw.contentRoots as ReadonlyArray<
    readonly [
      string,
      ReadonlyArray<
        readonly [
          string,
          Readonly<{
            content: LegacyWireContentProgram;
            ownership: string;
            structure?: unknown;
          }>,
        ]
      >,
    ]
  >;

  const rawTypeSets: Array<readonly string[]> = [];

  collectLegacyContentTypeSets(raw.primaryRoot, rawTypeSets);
  for (const [, el] of rawElements) {
    if (el.content !== null) {
      collectLegacyContentTypeSets(el.content, rawTypeSets);
    }
  }
  for (const [, root] of rawRoots) {
    collectLegacyContentTypeSets(root, rawTypeSets);
  }
  for (const [, slots] of rawContentRoots) {
    for (const [, slotSpec] of slots) {
      collectLegacyContentTypeSets(slotSpec.content, rawTypeSets);
    }
  }

  const rawDescriptors: WirePropertyDescriptor[] = [];
  const rawTargets: SchemaTarget[] = [];

  for (const prop of workingProps) {
    rawDescriptors.push(prop.descriptor);
    if (prop.target !== null) rawTargets.push(prop.target);
  }
  for (const [, fields] of parsedPlainRecordFields) {
    for (const [, desc] of fields) {
      rawDescriptors.push(desc);
    }
  }

  const typeSets = buildCanonicalPool(rawTypeSets);
  const descriptors = buildCanonicalPool(rawDescriptors);
  const targets = buildCanonicalPool(rawTargets);

  const compactedProperties: WirePropertyEntry[] = workingProps
    .sort((left, right) => compareStrings(left.id, right.id))
    .map((prop) => {
      const descIdx = descriptors.indexOf(prop.descriptor);
      const targetIdx =
        prop.target === null ? null : targets.indexOf(prop.target);
      const flags = toWireFlags(prop.flags);

      return flags
        ? ([
            prop.id,
            prop.placement,
            prop.key,
            descIdx,
            targetIdx,
            flags,
          ] as const)
        : ([prop.id, prop.placement, prop.key, descIdx, targetIdx] as const);
    });

  const compacted: PreserveSyncWireContract = {
    authored: raw.authored as PreserveSyncWireContract['authored'],
    contentRoots: rawContentRoots.map(
      ([type, slots]) =>
        [
          type,
          slots.map(
            ([slot, spec]) =>
              [
                slot,
                {
                  content: compactLegacyContentProgram(spec.content, typeSets),
                  ownership: spec.ownership,
                  ...(spec.structure !== undefined && spec.structure !== null
                    ? { structure: canonicalJson(spec.structure) }
                    : {}),
                },
              ] as const
          ),
        ] as const
    ),
    declaredRecordSets:
      raw.declaredRecordSets as PreserveSyncWireContract['declaredRecordSets'],
    descriptors: descriptors.values,
    elementGroups:
      raw.elementGroups as PreserveSyncWireContract['elementGroups'],
    elements: rawElements.map(
      ([type, el]) =>
        [
          type,
          {
            ...(el.content !== null
              ? { content: compactLegacyContentProgram(el.content, typeSets) }
              : {}),
            ...(el.contentMarks ? {} : { contentMarks: false as const }),
            ...(el.inline ? { inline: true as const } : {}),
            ...(el.void ? { void: true as const } : {}),
          },
        ] as const
    ),
    grid: raw.grid as PreserveSyncWireContract['grid'],
    lineage: raw.lineage as PreserveSyncWireContract['lineage'],
    plainRecordFields: parsedPlainRecordFields.map(
      ([name, fields]) =>
        [
          name,
          fields.map(
            ([fieldName, desc]) =>
              [fieldName, descriptors.indexOf(desc)] as const
          ),
        ] as const
    ),
    primaryRoot: compactLegacyContentProgram(raw.primaryRoot, typeSets),
    properties: compactedProperties,
    protocol: 5,
    records: raw.records as PreserveSyncWireContract['records'],
    roots: rawRoots.map(
      ([name, root]) =>
        [name, compactLegacyContentProgram(root, typeSets)] as const
    ),
    rules: raw.rules,
    targets: targets.values,
    typeSets: typeSets.values,
    unknown: 'preserve',
  };

  const validated = validateSyncWireContractShape(compacted);

  return validated && !('fullFingerprint' in validated) ? validated : null;
};

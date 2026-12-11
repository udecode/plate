import type {
  PreserveSyncWireContract,
  StrictSyncWireContract,
  SyncWireContract,
  WireContentProgram,
} from './sync-wire-schema';

const MAX_TARGET_AST_DEPTH = 32;
const MAX_CONTENT_PROGRAM_DEPTH = 16;
const MAX_JSON_DEPTH = 24;
const MAX_JSON_NODES = 16_384;

const PRESERVE_CONTRACT_KEYS = new Set([
  'authored',
  'contentRoots',
  'declaredRecordSets',
  'descriptors',
  'elementGroups',
  'elements',
  'grid',
  'lineage',
  'plainRecordFields',
  'primaryRoot',
  'properties',
  'protocol',
  'records',
  'roots',
  'rules',
  'targets',
  'typeSets',
  'unknown',
]);

const WIRE_CONTENT_PROGRAM_KEYS = new Set([
  'allowedElementTypes',
  'allowsText',
  'allowsUnknownElements',
  'max',
  'min',
  'prefix',
  'remainder',
]);

const WIRE_ELEMENT_SPEC_KEYS = new Set([
  'content',
  'contentMarks',
  'inline',
  'void',
]);

const WIRE_PROPERTY_FLAGS_KEYS = new Set([
  'copy',
  'exclusiveGroupIds',
  'merge',
  'role',
  'split',
  'unique',
]);

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

export const isSafeInt = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  !Object.is(value, -0);

export const isSafeJsonValue = (
  value: unknown,
  depth = 0,
  budget: { remaining: number } = { remaining: MAX_JSON_NODES }
): boolean => {
  if (depth > MAX_JSON_DEPTH || (budget.remaining -= 1) < 0) return false;
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && !Object.is(value, -0);
  }
  if (Array.isArray(value)) {
    return value.every((item) => isSafeJsonValue(item, depth + 1, budget));
  }
  if (!isPlainRecord(value)) return false;

  for (const entry of Object.values(value)) {
    if (entry !== undefined && !isSafeJsonValue(entry, depth + 1, budget)) {
      return false;
    }
  }

  return true;
};

export const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export const isPreserveSyncWireContract = (
  contract: SyncWireContract
): contract is PreserveSyncWireContract => !('fullFingerprint' in contract);

export const isValidTargetAst = (value: unknown, depth = 0): boolean => {
  if (value === null || value === undefined) return true;
  if (depth > MAX_TARGET_AST_DEPTH || !isPlainRecord(value)) return false;

  switch (value.kind) {
    case 'type': {
      return typeof value.type === 'string';
    }
    case 'types': {
      return isStringArray(value.types);
    }
    case 'group': {
      return typeof value.group === 'string';
    }
    case 'root': {
      return value.root === null || typeof value.root === 'string';
    }
    case 'parent':
    case 'not': {
      return (
        value.target !== null &&
        value.target !== undefined &&
        isValidTargetAst(value.target, depth + 1)
      );
    }
    case 'and':
    case 'or': {
      return (
        Array.isArray(value.targets) &&
        value.targets.length >= 2 &&
        value.targets.every(
          (c) => c !== null && c !== undefined && isValidTargetAst(c, depth + 1)
        )
      );
    }
    default: {
      return false;
    }
  }
};

const isPoolIndex = (value: unknown, length: number): value is number =>
  isSafeInt(value) && value >= 0 && value < length;

const isValidWireContentProgram = (
  value: unknown,
  typeSetsLength: number,
  depth = 0
): value is WireContentProgram => {
  if (depth > MAX_CONTENT_PROGRAM_DEPTH || !isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!WIRE_CONTENT_PROGRAM_KEYS.has(key)) return false;
  }
  if (!isPoolIndex(value.allowedElementTypes, typeSetsLength)) return false;
  if (value.allowsText !== undefined && value.allowsText !== true) return false;
  if (
    value.allowsUnknownElements !== undefined &&
    value.allowsUnknownElements !== true
  ) {
    return false;
  }
  if (value.min !== undefined && (!isSafeInt(value.min) || value.min < 1)) {
    return false;
  }
  if (value.max !== undefined && (!isSafeInt(value.max) || value.max < 0)) {
    return false;
  }

  return (
    value.remainder === undefined ||
    isValidWireContentProgram(value.remainder, typeSetsLength, depth + 1)
  );
};

const isValidWireElementSpec = (
  value: unknown,
  typeSetsLength: number
): boolean => {
  if (!isPlainRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!WIRE_ELEMENT_SPEC_KEYS.has(key)) return false;
  }
  if (value.contentMarks !== undefined && value.contentMarks !== false) {
    return false;
  }
  if (value.inline !== undefined && value.inline !== true) return false;
  if (value.void !== undefined && value.void !== true) return false;

  return (
    value.content === undefined ||
    isValidWireContentProgram(value.content, typeSetsLength)
  );
};

const isValidWireDescriptor = (value: unknown, depth = 0): boolean => {
  if (depth > MAX_JSON_DEPTH || !isPlainRecord(value)) return false;
  if (typeof value.kind !== 'string' || value.kind.length === 0) return false;
  if (value.generated !== undefined && value.generated !== true) return false;
  if (value.omitDefault !== undefined && value.omitDefault !== true) {
    return false;
  }
  if (value.required !== undefined && value.required !== true) return false;
  if (
    value.validationVersion !== undefined &&
    (!isSafeInt(value.validationVersion) || value.validationVersion < 1)
  ) {
    return false;
  }
  if (value.values !== undefined && !isStringArray(value.values)) return false;
  if (
    value.item !== undefined &&
    !isValidWireDescriptor(value.item, depth + 1)
  ) {
    return false;
  }

  return true;
};

export const isValidWirePropertyKey = (
  value: unknown
): value is string | Readonly<{ kind: 'prefix'; prefix: string }> =>
  typeof value === 'string' ||
  (isPlainRecord(value) &&
    value.kind === 'prefix' &&
    typeof value.prefix === 'string' &&
    value.prefix.length > 0 &&
    Object.keys(value).length === 2);

const isValidWirePropertyFlags = (value: unknown): boolean => {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);

  if (keys.length === 0) return false;
  for (const key of keys) {
    if (!WIRE_PROPERTY_FLAGS_KEYS.has(key)) return false;
  }
  if (value.copy !== undefined && value.copy !== 'drop') return false;
  if (
    value.exclusiveGroupIds !== undefined &&
    (!isStringArray(value.exclusiveGroupIds) ||
      value.exclusiveGroupIds.length === 0)
  ) {
    return false;
  }
  if (value.merge !== undefined && value.merge !== 'set') return false;
  if (value.role !== undefined && value.role !== 'metadata') return false;
  if (value.split !== undefined && value.split !== 'drop') return false;
  if (value.unique !== undefined && value.unique !== true) return false;

  return true;
};

export const isValidGridContract = (value: unknown): boolean => {
  if (value === null) return true;
  if (!isPlainRecord(value)) return false;
  if (
    !Array.isArray(value.cells) ||
    !Array.isArray(value.grids) ||
    !Array.isArray(value.rows)
  ) {
    return false;
  }
  const validPairList = (entries: readonly unknown[]) =>
    entries.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isPlainRecord(entry[1])
    );

  return (
    validPairList(value.cells) &&
    validPairList(value.grids) &&
    validPairList(value.rows)
  );
};

/**
 * Validates an untrusted wire-supplied `SyncWireContract` payload without
 * throwing. Returns `null` when malformed or outside bounds.
 *
 * @internal
 */
export const validateSyncWireContractShape = (
  raw: unknown
): SyncWireContract | null => {
  if (!isPlainRecord(raw)) return null;
  if (raw.protocol !== 5) return null;
  if (!isSafeInt(raw.rules)) {
    return null;
  }
  if (raw.unknown !== 'preserve' && raw.unknown !== 'reject') return null;

  if ('fullFingerprint' in raw) {
    if (
      typeof raw.fullFingerprint !== 'string' ||
      raw.fullFingerprint.length === 0 ||
      raw.fullFingerprint.length > 256
    ) {
      return null;
    }
    if (Object.keys(raw).length !== 4) return null;

    return raw as unknown as StrictSyncWireContract;
  }

  if (raw.unknown !== 'preserve') return null;
  const rawKeys = Object.keys(raw);

  if (
    rawKeys.length !== PRESERVE_CONTRACT_KEYS.size ||
    !rawKeys.every((key) => PRESERVE_CONTRACT_KEYS.has(key))
  ) {
    return null;
  }
  if (!isSafeJsonValue(raw)) return null;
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
  if (
    !Array.isArray(raw.typeSets) ||
    !raw.typeSets.every((entry) => isStringArray(entry))
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.descriptors) ||
    !raw.descriptors.every((entry) => isValidWireDescriptor(entry))
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.targets) ||
    !raw.targets.every(
      (entry) => isPlainRecord(entry) && isValidTargetAst(entry)
    )
  ) {
    return null;
  }

  const typeSetsLength = raw.typeSets.length;
  const descriptorsLength = raw.descriptors.length;
  const targetsLength = raw.targets.length;

  if (!isValidWireContentProgram(raw.primaryRoot, typeSetsLength)) return null;
  if (
    !Array.isArray(raw.elements) ||
    !raw.elements.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        isValidWireElementSpec(entry[1], typeSetsLength)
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
        isValidWireContentProgram(entry[1], typeSetsLength)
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
            isValidWireContentProgram(slotEntry[1].content, typeSetsLength)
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
    !Array.isArray(raw.properties) ||
    !raw.properties.every(
      (entry) =>
        Array.isArray(entry) &&
        (entry.length === 5 || entry.length === 6) &&
        typeof entry[0] === 'string' &&
        (entry[1] === 'element' || entry[1] === 'text') &&
        isValidWirePropertyKey(entry[2]) &&
        isPoolIndex(entry[3], descriptorsLength) &&
        (entry[4] === null || isPoolIndex(entry[4], targetsLength)) &&
        (entry.length === 5 || isValidWirePropertyFlags(entry[5]))
    )
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.plainRecordFields) ||
    !raw.plainRecordFields.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        Array.isArray(entry[1]) &&
        entry[1].every(
          (field) =>
            Array.isArray(field) &&
            field.length === 2 &&
            typeof field[0] === 'string' &&
            isPoolIndex(field[1], descriptorsLength)
        )
    )
  ) {
    return null;
  }

  return raw as unknown as PreserveSyncWireContract;
};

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

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const isSafeInt = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  !Object.is(value, -0);

const isSafeJsonValue = (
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

const isValidWireContentProgram = (
  value: unknown,
  depth = 0
): value is WireContentProgram => {
  if (depth > MAX_CONTENT_PROGRAM_DEPTH || !isPlainRecord(value)) return false;
  if (!isStringArray(value.allowedElementTypes)) return false;
  if (
    typeof value.allowsText !== 'boolean' ||
    typeof value.allowsUnknownElements !== 'boolean'
  ) {
    return false;
  }
  if (!isSafeInt(value.min)) return false;
  if (value.max !== null && !isSafeInt(value.max)) return false;

  return (
    value.remainder === undefined ||
    isValidWireContentProgram(value.remainder, depth + 1)
  );
};

const isValidGridContract = (value: unknown): boolean => {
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

const isValidPropertyEntryArray = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every(
    (entry) => isPlainRecord(entry) && isValidTargetAst(entry.target)
  );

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
  if (!isValidWireContentProgram(raw.primaryRoot)) return null;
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
        (entry[1].content === null ||
          isValidWireContentProgram(entry[1].content))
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
        isValidWireContentProgram(entry[1])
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
            isValidWireContentProgram(slotEntry[1].content)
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
    !isValidPropertyEntryArray(raw.emptyTextKept) ||
    !isValidPropertyEntryArray(raw.lifecycle) ||
    !isValidPropertyEntryArray(raw.setValued) ||
    !isValidPropertyEntryArray(raw.exclusiveMarks)
  ) {
    return null;
  }
  if (
    !Array.isArray(raw.properties) ||
    !raw.properties.every(
      (entry) =>
        isPlainRecord(entry) &&
        typeof entry.id === 'string' &&
        (entry.placement === 'element' || entry.placement === 'text') &&
        typeof entry.required === 'boolean' &&
        isPlainRecord(entry.descriptor) &&
        isValidTargetAst(entry.target)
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
            isPlainRecord(field[1]) &&
            typeof field[1].required === 'boolean' &&
            isPlainRecord(field[1].descriptor)
        )
    )
  ) {
    return null;
  }

  return raw as unknown as PreserveSyncWireContract;
};

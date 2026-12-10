import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { readSchemaIdentity } from '../document-shape';
import {
  type CompiledSchemaContentProgram,
  type CompiledSchemaElement,
  type CompiledSchemaElementBehavior,
  type EditorSchemaContractContentProgram,
  type EditorSchemaContractElement,
  type EditorSchemaContractElementBehavior,
  sortedStrings,
} from './types';

const SCHEMA_MISMATCH_BRAND = Symbol.for('editor.schema-mismatch-error');

/**
 * Create the canonical persisted-schema mismatch error branded for callers
 * (such as `plitejs/workspace`) that map schema mismatches without fragile
 * message matching.
 *
 * @internal
 */
export const createSchemaMismatchError = (
  expected: EditorSchemaIdentity,
  current: EditorSchemaIdentity,
  options?: Readonly<{ cause?: unknown }>
): Error => {
  const error = new Error(
    `Persisted document schema ${JSON.stringify(
      expected
    )} does not match current schema ${JSON.stringify(current)}.`,
    options?.cause === undefined ? undefined : { cause: options.cause }
  );

  Object.defineProperty(error, SCHEMA_MISMATCH_BRAND, {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false,
  });

  return error;
};

/** @internal */
export const isSchemaMismatchError = (error: unknown): error is Error =>
  error instanceof Error &&
  (error as Error & { readonly [SCHEMA_MISMATCH_BRAND]?: true })[
    SCHEMA_MISMATCH_BRAND
  ] === true;

const SCHEMA_IDENTITY_TOKENS = new WeakMap<object, number>();
let nextSchemaIdentityToken = 0;

/** @internal */
export const getSchemaIdentityToken = (identity: object): number => {
  let token = SCHEMA_IDENTITY_TOKENS.get(identity);

  if (token === undefined) {
    nextSchemaIdentityToken += 1;
    token = nextSchemaIdentityToken;
    SCHEMA_IDENTITY_TOKENS.set(identity, token);
  }

  return token;
};

/**
 * Exact equality for schema identities, including absent metadata.
 *
 * @internal
 */
export const areEditorSchemaIdentitiesEqual = (
  left: EditorSchemaIdentity | null,
  right: EditorSchemaIdentity | null
) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.kind === right.kind &&
    left.fingerprint === right.fingerprint &&
    (left.kind === 'derived' ||
      (right.kind === 'named' &&
        left.id === right.id &&
        left.version === right.version)));

/**
 * Admission check for persisted document envelopes at rest. Derived schemas
 * keep exact fingerprint equality; named schemas admit by lineage id and
 * version so lossless additive changes do not break stored documents.
 *
 * @internal
 */
export const isPersistedSchemaCompatible = (
  source: EditorSchemaIdentity | null,
  current: EditorSchemaIdentity | null
): boolean =>
  source !== null &&
  current !== null &&
  (areEditorSchemaIdentitiesEqual(source, current) ||
    (source.kind === 'named' &&
      current.kind === 'named' &&
      source.id === current.id &&
      source.version === current.version));

const ADDITIVE_COMPATIBLE_REPAIR_CODES = new Set([
  'create-root',
  'default-property',
  'generate-property',
  'insert-empty-text',
  'insert-required-content',
]);

/**
 * Whether any repair emitted while fitting a compatible same-version persisted
 * envelope is outside the lossless additive seeding allowlist.
 *
 * @internal
 */
export const hasIncompatiblePersistedRepair = (
  repairs: ReadonlyArray<{ code: string; impact: string }> | undefined
): boolean =>
  repairs?.some(
    (repair) =>
      repair.impact !== 'lossless' ||
      !ADDITIVE_COMPATIBLE_REPAIR_CODES.has(repair.code)
  ) ?? false;

const refuseSchemaIdentity = (): never => {
  throw new TypeError('Not a schema identity.');
};

/** @internal */
export const readEditorSchemaIdentity = (
  value: unknown
): EditorSchemaIdentity | undefined => {
  try {
    return readSchemaIdentity(value, refuseSchemaIdentity, 'schema');
  } catch {
    return undefined;
  }
};

export const canonicalJson = <TValue>(
  value: TValue,
  owner = 'Schema value',
  ancestors = new Set<object>()
): TValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value) && !Object.is(value, -0)) return value;

    throw new Error(`${owner} must contain only finite JSON numbers, not -0.`);
  }
  if (typeof value !== 'object') {
    throw new Error(`${owner} must be JSON data.`);
  }
  if (ancestors.has(value)) throw new Error(`${owner} cannot be cyclic.`);

  const prototype = Object.getPrototypeOf(value);

  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    throw new Error(`${owner} must use plain JSON objects.`);
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Object.freeze(
        Array.from(value, (item) => canonicalJson(item, owner, ancestors))
      ) as TValue;
    }

    return Object.freeze(
      Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [
            key,
            canonicalJson(
              (value as Readonly<Record<string, unknown>>)[key],
              owner,
              ancestors
            ),
          ])
      )
    ) as TValue;
  } finally {
    ancestors.delete(value);
  }
};

export const stableStringify = (value: unknown): string =>
  JSON.stringify(canonicalJson(value));

const omitDefaultBehaviorFlags = ({
  contentMarks,
  ownsExit,
  ...behavior
}: EditorSchemaContractElementBehavior): EditorSchemaContractElementBehavior =>
  Object.freeze({
    ...behavior,
    ...(contentMarks === false ? { contentMarks: false } : {}),
    ...(ownsExit ? { ownsExit } : {}),
  });

export const ownsExitByKind = (
  behavior: Readonly<{ object: boolean; void: boolean }>
) => behavior.void || behavior.object;

export const declaredContractBehavior = ({
  contentMarks,
  ownsExit,
  ...behavior
}: CompiledSchemaElementBehavior): EditorSchemaContractElementBehavior =>
  Object.freeze({
    ...behavior,
    ...(contentMarks ? {} : { contentMarks: false }),
    ...(ownsExit && !ownsExitByKind(behavior) ? { ownsExit } : {}),
  });

// Keep the reserved false bit in persisted fingerprints after removing the
// editable-island feature; ordinary element semantics did not change.
export const canonicalSchemaElementBehavior = (
  behavior: EditorSchemaContractElementBehavior
) => ({ ...omitDefaultBehaviorFlags(behavior), editableIsland: false });

/**
 * Exact 64-bit FNV-1a over JavaScript UTF-16 code units.
 *
 * @internal
 */
export const hashSchemaIdentityString = (value: string) => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index++) {
    low = (low ^ value.charCodeAt(index)) >>> 0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low
    .toString(16)
    .padStart(8, '0')}`;
};

export const canonicalContentProgram = (
  program: CompiledSchemaContentProgram | EditorSchemaContractContentProgram
): Readonly<Record<string, unknown>> => ({
  allowedElementTypes: sortedStrings(program.allowedElementTypes),
  allowsText: program.allowsText,
  allowsUnknownElements: program.allowsUnknownElements,
  defaultPlan: program.defaultPlan,
  max: program.max,
  min: program.min,
  ...(program.prefix ? { prefix: program.prefix } : {}),
  ...(program.remainder
    ? { remainder: canonicalContentProgram(program.remainder) }
    : {}),
});

// Paste flattening does not change valid document trees, so omit it from the persisted canonical fingerprint.
export const canonicalSlicePolicy = ({
  endMatter,
  plainText: _plainText,
  ...policy
}: CompiledSchemaElement['slice'] | EditorSchemaContractElement['slice']) =>
  Object.freeze({ ...policy, ...(endMatter ? { endMatter: true } : {}) });

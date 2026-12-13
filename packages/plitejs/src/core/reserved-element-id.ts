import type { CompiledSchemaProperty } from './schema-compiler';
import {
  createEditorSchemaValidationError,
  type EditorSchemaValidationLocation,
} from './schema-validation';

const RESERVED_ELEMENT_ID_PROPERTY_ID = 'core:reserved-id';
export const REPAIR_SCOPE = 'repair';

const ELEMENT_ID_SCOPE_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const ELEMENT_ID_SCOPE_LENGTH = 12;
const ELEMENT_ID_SCOPE_UNIFORM_LIMIT =
  256 - (256 % ELEMENT_ID_SCOPE_ALPHABET.length);

export type ElementIdMint = Readonly<{
  next: () => string;
  scope: string;
}>;

export const fillRandomBytes = (bytes: Uint8Array<ArrayBuffer>) => {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
    return;
  }
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
};

const randomElementIdScope = (length = ELEMENT_ID_SCOPE_LENGTH): string => {
  let scope = '';
  const bytes = new Uint8Array(24);

  while (scope.length < length) {
    fillRandomBytes(bytes);
    for (const byte of bytes) {
      if (byte >= ELEMENT_ID_SCOPE_UNIFORM_LIMIT) continue;
      scope += ELEMENT_ID_SCOPE_ALPHABET.charAt(
        byte % ELEMENT_ID_SCOPE_ALPHABET.length
      );
      if (scope.length === length) break;
    }
  }

  return scope;
};

let activeElementIdMintOverride: ElementIdMint | null = null;

export type ElementIdMintCheckpoint = Readonly<{
  override: ElementIdMint | null;
}>;

export const checkpointElementIdMint = (): ElementIdMintCheckpoint => ({
  override: activeElementIdMintOverride,
});

export const restoreElementIdMint = (
  checkpoint: ElementIdMintCheckpoint
): void => {
  activeElementIdMintOverride = checkpoint.override;
};

export const withElementIdMint = <T>(mint: ElementIdMint, run: () => T): T => {
  const previous = activeElementIdMintOverride;

  activeElementIdMintOverride = mint;
  try {
    return run();
  } finally {
    activeElementIdMintOverride = previous;
  }
};

let sessionElementIdPrefix: string | undefined;
let nextElementIdMintSeq = 0;

const nextElementIdScope = (): string => {
  if (sessionElementIdPrefix === undefined || nextElementIdMintSeq >= 46_656) {
    sessionElementIdPrefix = randomElementIdScope(9);
    nextElementIdMintSeq = 0;
  }
  const seq = nextElementIdMintSeq;

  nextElementIdMintSeq += 1;

  return `${sessionElementIdPrefix}${seq.toString(36).padStart(3, '0')}`;
};

// The scope is drawn on first use because every editor compiles a schema,
// including in a Next.js `cacheComponents` prerender, which fails on
// `crypto.getRandomValues` and `Math.random()`.
export const createElementIdMint = (): ElementIdMint => {
  let scope: string | undefined;
  let counter = 0;
  const scopeOf = () => {
    scope ??= nextElementIdScope();

    return scope;
  };

  const self: ElementIdMint = Object.freeze({
    next: () => {
      if (activeElementIdMintOverride && activeElementIdMintOverride !== self) {
        return activeElementIdMintOverride.next();
      }

      const value = `${scopeOf()}.${counter}`;

      counter += 1;

      return value;
    },
    get scope() {
      return activeElementIdMintOverride && activeElementIdMintOverride !== self
        ? activeElementIdMintOverride.scope
        : scopeOf();
    },
  });

  return self;
};

export type ScopedElementId = Readonly<{
  counter: number;
  scope: string;
}>;

export const parseScopedElementId = (id: string): ScopedElementId | null => {
  const dot = id.lastIndexOf('.');

  if (dot <= 0 || dot === id.length - 1) return null;

  const scope = id.slice(0, dot);
  const rawCounter = id.slice(dot + 1);

  if (rawCounter.length > 1 && rawCounter.charCodeAt(0) === 48) return null;

  for (let index = 0; index < rawCounter.length; index += 1) {
    const code = rawCounter.charCodeAt(index);

    if (code < 48 || code > 57) return null;
  }

  const counter = Number(rawCounter);

  if (!Number.isSafeInteger(counter) || counter < 0) return null;

  return { counter, scope };
};

const ELEMENT_ID_MINT_DRAWS = 8;

export const mintFreshReservedElementId = (
  generate: () => string | undefined,
  seen: Set<string>
): string => {
  const tried = new Set<string>();
  let staleDraws = 0;
  const maxDraws = seen.size + ELEMENT_ID_MINT_DRAWS;

  for (let attempt = 0; attempt < maxDraws; attempt += 1) {
    const candidate = generate();

    if (candidate === undefined) break;
    if (isValidElementId(candidate) && !seen.has(candidate)) {
      seen.add(candidate);

      return candidate;
    }
    if (!isValidElementId(candidate) || tried.has(candidate)) {
      staleDraws += 1;
      if (staleDraws >= ELEMENT_ID_MINT_DRAWS) break;
    } else {
      tried.add(candidate);
    }
  }

  throw new Error(
    'Element id generator did not produce a fresh non-empty string id.'
  );
};

export const isValidElementId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

export function assertValidElementId(
  value: unknown,
  location: EditorSchemaValidationLocation
): asserts value is string {
  if (!isValidElementId(value)) {
    throw createEditorSchemaValidationError(
      'invalid-property-value',
      'Element property "id" must be a non-empty string.',
      location
    );
  }
}

export const createReservedElementIdProperty = (
  mint: ElementIdMint
): CompiledSchemaProperty =>
  Object.freeze({
    descriptor: Object.freeze({
      generate: mint.next,
      kind: 'string' as const,
      omitDefault: false,
      required: false,
      validate: isValidElementId,
      validationVersion: 1,
    }),
    exclusiveGroupIds: Object.freeze([]),
    id: RESERVED_ELEMENT_ID_PROPERTY_ID,
    key: 'id',
    lifecycle: Object.freeze({
      copy: 'drop' as const,
      inclusive: null,
      split: 'drop' as const,
      typeChange: 'preserve-if-allowed' as const,
      unique: true as const,
    }),
    merge: 'replace' as const,
    owner: 'core',
    placement: 'element' as const,
    role: 'metadata' as const,
    target: null,
  });

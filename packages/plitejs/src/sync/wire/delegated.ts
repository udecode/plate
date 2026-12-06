import type {
  SyncAccess,
  SyncDelegatedActor,
} from '../../core/authored-runtime';
import { hasLoneSurrogate } from './json';

/** Maximum UTF-16 code-unit length allowed for a sync actor identifier. */
export const SYNC_MAX_ACTOR_LENGTH = 256;

/** Maximum number of delegated actor entries permitted on a single `SyncGrant`. */
export const SYNC_MAX_DELEGATED_ACTORS = 256;

/** Maximum UTF-16 code-unit length allowed for a delegated actor namespace prefix. */
export const SYNC_MAX_DELEGATED_PREFIX_LENGTH = 128;

/** Maximum serialized UTF-8 byte size allowed for `SyncGrant.meta`. */
export const SYNC_MAX_GRANT_META_BYTES = 1024;

/** Maximum serialized UTF-8 byte size allowed for a normalized `SyncGrant`. */
export const SYNC_MAX_GRANT_BYTES = 16 * 1024;

/**
 * Client-side delegated actor matcher passed to `sync({ delegatedActors })`.
 * Prefix entries must end with `:` or `/` and match strict proper extensions.
 */
export type SyncDelegatedActorMatcher =
  | string
  | Readonly<{
      prefix: string;
    }>;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value) as unknown;

  return proto === Object.prototype || proto === null;
};

export const isValidActor = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= SYNC_MAX_ACTOR_LENGTH &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

export const isValidDelegatedPrefix = (value: unknown): value is string => {
  if (
    typeof value !== 'string' ||
    value.length < 2 ||
    value.length > SYNC_MAX_DELEGATED_PREFIX_LENGTH ||
    value.includes('\0') ||
    hasLoneSurrogate(value)
  ) {
    return false;
  }

  const last = value.at(-1);

  return last === ':' || last === '/';
};

const matchesProperPrefix = (prefix: string, candidate: string): boolean =>
  candidate.length > prefix.length && candidate.startsWith(prefix);

export const isDelegatedActorWireEntry = (
  value: unknown
): value is SyncDelegatedActor => {
  if (typeof value === 'string') return isValidActor(value);
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return false;
  }

  const keys = Object.keys(value);

  for (const key of keys) {
    if (key !== 'actor' && key !== 'prefix' && key !== 'access') {
      return false;
    }
  }

  const hasActor = Object.hasOwn(value, 'actor');
  const hasPrefix = Object.hasOwn(value, 'prefix');

  if (hasActor === hasPrefix) return false;

  const { access } = value;

  if (access !== undefined && access !== 'edit' && access !== 'suggest') {
    return false;
  }

  return hasActor
    ? isValidActor(value.actor)
    : isValidDelegatedPrefix(value.prefix);
};

export const isOptionalDelegatedActorsWire = (
  value: unknown
): value is readonly SyncDelegatedActor[] | undefined =>
  value === undefined ||
  (Array.isArray(value) &&
    value.length <= SYNC_MAX_DELEGATED_ACTORS &&
    value.every(isDelegatedActorWireEntry));

export const normalizeDelegatedActorMatchers = (
  matchers: readonly SyncDelegatedActorMatcher[] | undefined
): readonly SyncDelegatedActorMatcher[] => {
  if (matchers === undefined) return Object.freeze([]);
  if (!Array.isArray(matchers)) {
    throw new TypeError(
      'sync({ delegatedActors }) must be an array of actor strings or { prefix } matchers.'
    );
  }

  const normalized: SyncDelegatedActorMatcher[] = [];
  const seenActors = new Set<string>();
  const seenPrefixes = new Set<string>();

  for (const entry of matchers) {
    if (typeof entry === 'string') {
      const rawActor: string = entry;

      if (rawActor.length === 0) continue;
      if (!isValidActor(entry)) {
        throw new TypeError(
          `Invalid delegated actor "${rawActor}" in sync({ delegatedActors }).`
        );
      }
      if (!seenActors.has(rawActor)) {
        seenActors.add(rawActor);
        normalized.push(rawActor);
      }
      continue;
    }

    if (
      !isPlainObject(entry) ||
      Object.getOwnPropertySymbols(entry).length > 0 ||
      Object.keys(entry).some((key) => key !== 'prefix') ||
      !isValidDelegatedPrefix(entry.prefix)
    ) {
      throw new TypeError(
        'sync({ delegatedActors }) prefix entries must be { prefix } ending with ":" or "/" (2..128 chars).'
      );
    }

    if (!seenPrefixes.has(entry.prefix)) {
      seenPrefixes.add(entry.prefix);
      normalized.push(Object.freeze({ prefix: entry.prefix }));
    }
  }

  return Object.freeze(normalized);
};

export const matchesDelegatedActorMatcher = (
  matchers: readonly SyncDelegatedActorMatcher[],
  parentActor: string,
  targetActor: string
): boolean => {
  if (
    matchers.length === 0 ||
    targetActor === parentActor ||
    !isValidActor(targetActor)
  ) {
    return false;
  }

  for (const entry of matchers) {
    if (typeof entry === 'string') {
      if (entry === targetActor) return true;
      continue;
    }
    if (matchesProperPrefix(entry.prefix, targetActor)) return true;
  }

  return false;
};

/**
 * Resolves the effective delegated access for `targetActor` under a grant's
 * `delegatedActors`. Exact `actor` matches override `prefix` matches; among
 * multiple matching prefixes, the longest prefix wins.
 */
export const resolveDelegatedActorAccess = (
  delegatedActors: readonly SyncDelegatedActor[] | undefined,
  parentAccess: SyncAccess,
  parentActor: string,
  targetActor: string
): 'edit' | 'suggest' | null => {
  if (
    parentAccess === 'read' ||
    !delegatedActors ||
    delegatedActors.length === 0 ||
    targetActor === parentActor ||
    !isValidActor(targetActor)
  ) {
    return null;
  }

  const clampAccess = (
    requested: 'edit' | 'suggest' | undefined
  ): 'edit' | 'suggest' =>
    requested === 'edit' && parentAccess === 'edit' ? 'edit' : 'suggest';

  let matchedPrefixLen = -1;
  let matchedPrefixAccess: 'edit' | 'suggest' | null = null;

  for (const entry of delegatedActors) {
    if (typeof entry === 'string') {
      if (entry === targetActor) return 'suggest';
      continue;
    }
    if ('actor' in entry) {
      if (entry.actor === targetActor) {
        return clampAccess(entry.access);
      }
      continue;
    }
    if (
      matchesProperPrefix(entry.prefix, targetActor) &&
      entry.prefix.length > matchedPrefixLen
    ) {
      matchedPrefixLen = entry.prefix.length;
      matchedPrefixAccess = clampAccess(entry.access);
    }
  }

  return matchedPrefixAccess;
};

export const sameDelegatedActors = (
  left: readonly SyncDelegatedActor[],
  right: readonly SyncDelegatedActor[]
): boolean => {
  if (left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];

    if (typeof a === 'string' && typeof b === 'string') {
      if (a !== b) return false;
      continue;
    }
    if (
      typeof a === 'object' &&
      a !== null &&
      typeof b === 'object' &&
      b !== null
    ) {
      if (a.access !== b.access) return false;
      if ('actor' in a && 'actor' in b) {
        if (a.actor !== b.actor) return false;
        continue;
      }
      if ('prefix' in a && 'prefix' in b) {
        if (a.prefix !== b.prefix) return false;
        continue;
      }

      return false;
    }

    return false;
  }

  return true;
};

import type {
  SyncDelegatedActor,
  SyncGrant,
} from '../../core/authored-runtime';
import { hasLoneSurrogate, readJsonMeta, utf8ByteLength } from '../wire/json';

export type {
  ChangeClaim,
  SyncAccess,
  SyncAtHead,
  SyncAuthored,
  SyncClaimsReader,
  SyncCover,
  SyncDelegatedActor,
  SyncGrant,
  SyncHead,
  SyncJudgeView,
  SyncStep,
  SyncTakeBack,
  SyncWriteCheck,
} from '../../core/authored-runtime';

const MAX_ACTOR_LENGTH = 256;
const MAX_DELEGATED_ACTORS = 32;
export const SYNC_MAX_GRANT_BYTES = 1024;
/** Maximum serialized UTF-8 byte size allowed for entry metadata on a sync submission. */
export const SYNC_MAX_ENTRY_META_BYTES = 4096;

const POLICY_CODE_PATTERN = /^[\u0021-\u007E]{1,64}$/;

const isValidActor = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_ACTOR_LENGTH &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

export const isValidPolicyCode = (value: unknown): value is string =>
  typeof value === 'string' && POLICY_CODE_PATTERN.test(value);

export { readJsonMeta } from '../wire/json';

export const readEntryMeta = (
  value: unknown
): Readonly<Record<string, unknown>> | null =>
  readJsonMeta(value, SYNC_MAX_ENTRY_META_BYTES);

export const delegatedAccessOf = (
  grant: SyncGrant,
  actor: string
): 'edit' | 'suggest' | null => {
  if (grant.access === 'read' || !grant.delegatedActors) return null;

  for (const entry of grant.delegatedActors) {
    if (typeof entry === 'string') {
      if (entry === actor) return 'suggest';
      continue;
    }
    if (entry.actor === actor) {
      return entry.access === 'edit' && grant.access === 'edit'
        ? 'edit'
        : 'suggest';
    }
  }

  return null;
};

export const delegatedActorNamesOf = (grant: SyncGrant): readonly string[] => {
  if (grant.access === 'read' || !grant.delegatedActors) return [];

  return grant.delegatedActors.map((entry) =>
    typeof entry === 'string' ? entry : entry.actor
  );
};

export const isGrantExpired = (grant: SyncGrant, now = Date.now()): boolean =>
  grant.expiresAt !== undefined && grant.expiresAt <= now;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value) as unknown;

  return proto === Object.prototype || proto === null;
};

export const readSyncGrant = (
  value: unknown,
  now?: number
): SyncGrant | null => {
  if (typeof value !== 'object' || value === null) return null;

  const { access, actor, decide, delegatedActors, expiresAt, meta } =
    value as Record<string, unknown>;

  if (
    (access !== 'read' && access !== 'edit' && access !== 'suggest') ||
    !isValidActor(actor) ||
    typeof decide !== 'boolean'
  ) {
    return null;
  }

  if (expiresAt !== undefined) {
    if (
      typeof expiresAt !== 'number' ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= 0
    ) {
      return null;
    }
    if (now !== undefined && expiresAt <= now) {
      return null;
    }
  }

  let normalizedMeta: Readonly<Record<string, unknown>> | undefined;

  if (meta !== undefined) {
    const parsedMeta = readJsonMeta(meta, SYNC_MAX_GRANT_BYTES);

    if (parsedMeta === null) return null;
    normalizedMeta = parsedMeta;
  }

  let normalized: SyncGrant;

  if (access === 'read') {
    if (decide) return null;
    if (
      delegatedActors !== undefined &&
      (!Array.isArray(delegatedActors) || delegatedActors.length > 0)
    ) {
      return null;
    }
    normalized = Object.freeze({
      access: 'read' as const,
      actor,
      decide: false as const,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(normalizedMeta !== undefined ? { meta: normalizedMeta } : {}),
    });
  } else {
    let delegates: readonly SyncDelegatedActor[] | undefined;

    if (delegatedActors !== undefined) {
      if (
        !Array.isArray(delegatedActors) ||
        delegatedActors.length > MAX_DELEGATED_ACTORS
      ) {
        return null;
      }

      const seen = new Set<string>();
      const list: SyncDelegatedActor[] = [];

      for (const entry of delegatedActors) {
        if (typeof entry === 'string') {
          if (!isValidActor(entry) || entry === actor || seen.has(entry)) {
            return null;
          }
          seen.add(entry);
          list.push(entry);
          continue;
        }
        if (!isPlainObject(entry)) return null;

        for (const key of Object.keys(entry)) {
          if (key !== 'actor' && key !== 'access') return null;
        }

        const entryActor = entry.actor;
        const entryAccess = entry.access;

        if (
          !isValidActor(entryActor) ||
          entryActor === actor ||
          seen.has(entryActor)
        ) {
          return null;
        }
        if (
          entryAccess !== undefined &&
          entryAccess !== 'suggest' &&
          entryAccess !== 'edit'
        ) {
          return null;
        }
        if (entryAccess === 'edit' && access !== 'edit') {
          return null;
        }
        seen.add(entryActor);
        list.push(
          Object.freeze({
            access: entryAccess ?? 'suggest',
            actor: entryActor,
          })
        );
      }
      if (list.length > 0) delegates = Object.freeze(list);
    }

    normalized = Object.freeze({
      access,
      actor,
      decide,
      ...(delegates ? { delegatedActors: delegates } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(normalizedMeta !== undefined ? { meta: normalizedMeta } : {}),
    });
  }

  if (utf8ByteLength(JSON.stringify(normalized)) > SYNC_MAX_GRANT_BYTES) {
    return null;
  }

  return normalized;
};
